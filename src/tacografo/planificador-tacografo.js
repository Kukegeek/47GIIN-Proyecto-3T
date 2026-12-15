/**
 * Planificador Dinámico de Tiempos Acumulados e Inserción Automática de Descansos (CE 561/2006)
 * Componente: M08-Tacografo-Taller; M01-Rutas | Tarea: TTTRUCKS-79 (Subtarea 3 de TTTRUCKS-76)
 *
 * Calcula el cronograma reglamentario de una ruta individual insertando automáticamente:
 *   - Pausas obligatorias de 45 min (`PAUSA_45M`) cada 4h 30m de conducción continua
 *   - Descansos diarios de 11h (`DESCANSO_DIARIO_11H`) — o reducidos de 9h (`DESCANSO_DIARIO_9H`)
 *     cuando el conductor habilita esa opción y dispone de cuota semanal — al agotar la jornada
 *     (hasta 10h por defecto con cuota de 10h, o 9h en régimen normal)
 *   - Control de conducción semanal disponible (56h) y bisemanal (90h)
 *   - Soporte completo de overrides manuales del conductor (lo que le queda en este tramo,
 *     diario, semanal, conducción de 10h y descansos reducidos de 9h)
 *   - Recálculo de ETAs de los hitos del itinerario e inserción de hitos virtuales de descanso
 *   - Persistencia transaccional directa en `reg_tacografo` sobre SQLite
 *
 * Módulo controlado por feature flag `FF_TTTRUCKS_79_PLANIFICADOR_TACOGRAFO`.
 */

import {
  REGLAS_CE_561_2006,
  CODIGOS_INFRACCION_CE561,
  crearEstadoConductorTacografo,
  actualizarEstadoConductorManual,
  calcularDisponibilidadConductor,
  obtenerDuracionDescansoDiario,
  aplicarConduccionAEstado,
  aplicarPausaAEstado,
  aplicarDescansoDiarioAEstado,
  formatearDuracionTacografo,
} from './motor-reglas-ce561.js';
import {
  crearLoteRegistrosTacografo,
  consultarAcumuladosConductor,
} from './reg-tacografo-crud.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-79 */
export const FEATURE_FLAG_TTTRUCKS_79 = Object.freeze({
  flag: 'FF_TTTRUCKS_79_PLANIFICADOR_TACOGRAFO',
  subtarea: 'TTTRUCKS-79',
  historia: 'TTTRUCKS-76',
  componente: 'M08-Tacografo-Taller;M01-Rutas',
  habilitadoPorDefecto: true,
});

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-79 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagPlanificadorTacografo(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_79.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_79.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_79.flag} (TTTRUCKS-79) deshabilitado.`
      );
    }
  }
  return true;
}

async function consultarDB(db, sql, params = []) {
  if (typeof db.consultar === 'function') return db.consultar(sql, params);
  if (typeof db.prepare === 'function') return db.prepare(sql).all(...params);
  throw new Error('Cliente de base de datos no compatible.');
}

async function ejecutarDB(db, sql) {
  if (typeof db.ejecutar === 'function') return db.ejecutar(sql);
  if (typeof db.exec === 'function') return db.exec(sql);
  throw new Error('Cliente de base de datos no compatible.');
}

function normalizarFechaSalidaMs(fechaSalida) {
  const fecha = fechaSalida
    ? fechaSalida instanceof Date
      ? fechaSalida
      : new Date(String(fechaSalida))
    : new Date();
  if (Number.isNaN(fecha.getTime())) {
    throw new RangeError(`fechaSalida inválida: '${fechaSalida}'.`);
  }
  return fecha.getTime();
}

/**
 * Interpola coordenadas aproximadas para un descanso insertado en el itinerario
 * según la fracción de conducción completada entre los hitos de la ruta.
 */
function interpolarCoordenadaDescanso(hitos, conduccionAcumuladaRutaSeg, duracionTotalConduccionSeg) {
  if (!Array.isArray(hitos) || hitos.length < 2 || duracionTotalConduccionSeg <= 0) {
    return { lat: hitos?.[0]?.lat ?? null, lon: hitos?.[0]?.lon ?? null, referencia: null };
  }

  const fraccion = Math.max(0, Math.min(1, conduccionAcumuladaRutaSeg / duracionTotalConduccionSeg));
  const idxFloat = fraccion * (hitos.length - 1);
  const idxBase = Math.min(hitos.length - 2, Math.floor(idxFloat));
  const t = idxFloat - idxBase;
  const a = hitos[idxBase];
  const b = hitos[idxBase + 1];

  const lat =
    a.lat != null && b.lat != null
      ? Number((Number(a.lat) + (Number(b.lat) - Number(a.lat)) * t).toFixed(5))
      : null;
  const lon =
    a.lon != null && b.lon != null
      ? Number((Number(a.lon) + (Number(b.lon) - Number(a.lon)) * t).toFixed(5))
      : null;

  const refA = a.poblacion || `Hito ${a.orden ?? idxBase + 1}`;
  const refB = b.poblacion || `Hito ${b.orden ?? idxBase + 2}`;
  return { lat, lon, referencia: `Entre ${refA} y ${refB}` };
}

/**
 * Proyecta los hitos originales de la ruta desplazando sus ETAs con el tiempo acumulado
 * de pausas y descansos insertados hasta cada punto del trayecto.
 */
function recalcularHitosConDescansos(hitos, bloques, fechaSalidaMs, duracionTotalConduccionSeg) {
  if (!Array.isArray(hitos) || hitos.length === 0) {
    return { hitosAjustados: [], hitosDescansoInsertados: [] };
  }

  // Calcular para cada segundo de conducción acumulada en qué timestamp real ocurre
  const segmentosConduccion = [];
  let condAcum = 0;
  for (const b of bloques) {
    if (b.tipo_actividad === 'CONDUCCION') {
      const inicioMs = new Date(b.inicio_utc).getTime();
      segmentosConduccion.push({
        condDesde: condAcum,
        condHasta: condAcum + b.duracion_segundos,
        inicioMs,
      });
      condAcum += b.duracion_segundos;
    }
  }

  const mapearConduccionATimestampMs = (segundosConduccion) => {
    if (segundosConduccion <= 0 || segmentosConduccion.length === 0) {
      return fechaSalidaMs;
    }
    for (const seg of segmentosConduccion) {
      if (segundosConduccion <= seg.condHasta) {
        return seg.inicioMs + (segundosConduccion - seg.condDesde) * 1000;
      }
    }
    const ultimo = segmentosConduccion[segmentosConduccion.length - 1];
    return ultimo.inicioMs + (ultimo.condHasta - ultimo.condDesde) * 1000;
  };

  // Estimar el offset de conducción original de cada hito desde sus ETAs (descontando estancias previas)
  const hitosAjustados = [];
  let estanciaAcumMin = 0;

  for (let i = 0; i < hitos.length; i += 1) {
    const h = hitos[i];
    let condHastaHitoSeg;
    if (h.eta_estimada || h.etaEstimada) {
      const etaOrigMs = new Date(h.eta_estimada || h.etaEstimada).getTime();
      const elapsedSeg = Math.max(0, Math.round((etaOrigMs - fechaSalidaMs) / 1000));
      condHastaHitoSeg = Math.max(0, elapsedSeg - estanciaAcumMin * 60);
    } else {
      condHastaHitoSeg =
        hitos.length > 1
          ? Math.round((duracionTotalConduccionSeg * i) / (hitos.length - 1))
          : 0;
    }

    const nuevaEtaMs = mapearConduccionATimestampMs(condHastaHitoSeg) + estanciaAcumMin * 60_000;
    hitosAjustados.push({
      ...h,
      eta_original: h.eta_estimada || h.etaEstimada || null,
      eta_con_tacografo: new Date(nuevaEtaMs).toISOString(),
    });

    if (i > 0 && i < hitos.length - 1) {
      estanciaAcumMin += Math.max(0, Number(h.tiempo_estancia_min ?? h.tiempoEstanciaMin ?? 0));
    }
  }

  // Crear hitos virtuales de descanso para mostrarlos en el itinerario / mapa
  const hitosDescansoInsertados = [];
  let condHastaBloque = 0;
  for (const b of bloques) {
    if (b.tipo_actividad === 'CONDUCCION') {
      condHastaBloque += b.duracion_segundos;
      continue;
    }
    const pos = interpolarCoordenadaDescanso(hitos, condHastaBloque, duracionTotalConduccionSeg);
    hitosDescansoInsertados.push({
      tipo_hito: 'DESCANSO',
      tipo_actividad: b.tipo_actividad,
      inicio_utc: b.inicio_utc,
      fin_utc: b.fin_utc,
      duracion_segundos: b.duracion_segundos,
      duracion_min: Math.round(b.duracion_segundos / 60),
      lat: pos.lat,
      lon: pos.lon,
      ubicacion_aproximada: pos.referencia,
      motivo: b.motivo,
    });
  }

  return { hitosAjustados, hitosDescansoInsertados };
}

/**
 * Calcula dinámicamente el plan de tacógrafo CE 561/2006 para una ruta individual:
 * divide la conducción en tramos reglamentarios e inserta automáticamente pausas de 45 min
 * y descansos diarios de 11h (o 9h si el conductor habilitó descansos reducidos y tiene cuota).
 *
 * @param {object} itinerario
 * @param {number} itinerario.duracionConduccionSegundos - Duración pura de conducción de la ruta (s)
 * @param {string|Date} [itinerario.fechaSalida] - Fecha/hora UTC de inicio de la ruta
 * @param {number|null} [itinerario.id_usuario=null]
 * @param {number|null} [itinerario.id_ruta=null]
 * @param {Array<object>} [itinerario.hitos=[]] - Hitos de la ruta para ajustar ETAs
 * @param {object} [opciones]
 * @param {object} [opciones.estadoConductor] - Estado inicial (creado con `crearEstadoConductorTacografo`) o config directa
 * @param {object} [opciones.ajustesConductor] - Overrides manuales marcados por el conductor (tramo, diario, semanal, 10h, 9h)
 * @param {boolean} [opciones.insertarDescansoSemanalSiExcede=false] - Si `true`, inserta descanso semanal de 45h cuando se agotan las 56h semanales
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {object} Plan normativo completo con bloques listos para `reg_tacografo`, disponibilidad final e hitos ajustados
 */
export function planificarTacografoRuta(itinerario, opciones = {}) {
  verificarFlagPlanificadorTacografo(opciones.flags);

  if (!itinerario || typeof itinerario !== 'object') {
    throw new TypeError('itinerario es obligatorio.');
  }

  const duracionObjetivoSeg = Math.round(
    Number(
      itinerario.duracionConduccionSegundos ??
      itinerario.duracion_segundos ??
      0
    )
  );
  if (!Number.isFinite(duracionObjetivoSeg) || duracionObjetivoSeg < 0) {
    throw new RangeError(`duracionConduccionSegundos inválido: ${duracionObjetivoSeg}.`);
  }

  const fechaSalidaMs = normalizarFechaSalidaMs(itinerario.fechaSalida ?? itinerario.fecha_salida);
  const idUsuario = itinerario.id_usuario ?? opciones.estadoConductor?.id_usuario ?? null;
  const idRuta = itinerario.id_ruta ?? null;

  let estado = crearEstadoConductorTacografo({
    ...(opciones.estadoConductor || {}),
    id_usuario: idUsuario,
    flags: opciones.flags,
  });

  if (opciones.ajustesConductor && typeof opciones.ajustesConductor === 'object') {
    estado = actualizarEstadoConductorManual(estado, opciones.ajustesConductor, {
      flags: opciones.flags,
    });
  }

  const estadoInicial = {
    ...estado,
    disponibilidad: calcularDisponibilidadConductor(estado, { flags: opciones.flags }),
  };

  const bloques = [];
  const alertas = [];
  let cursorMs = fechaSalidaMs;
  let conduccionRestanteRutaSeg = duracionObjetivoSeg;
  let pausas45mInsertadas = 0;
  let descansosDiarios11hInsertados = 0;
  let descansosDiarios9hInsertados = 0;
  let descansosSemanalesInsertados = 0;
  let requiereDescansoSemanal = false;
  let conduccionNoCubiertaSeg = 0;

  const MAX_ITERACIONES = 200;
  let iter = 0;

  while (conduccionRestanteRutaSeg > 0 && iter < MAX_ITERACIONES) {
    iter += 1;
    const disp = calcularDisponibilidadConductor(estado, { flags: opciones.flags });

    // Caso 1: Límite semanal o bisemanal agotado antes de completar la ruta
    if (disp.semanalRestanteSeg <= 0 || disp.bisemanalRestanteSeg <= 0) {
      requiereDescansoSemanal = true;
      const esBisemanal = disp.bisemanalRestanteSeg <= 0 && disp.semanalRestanteSeg > 0;
      const codigo = esBisemanal
        ? CODIGOS_INFRACCION_CE561.EXCESO_CONDUCCION_BISEMANAL
        : CODIGOS_INFRACCION_CE561.EXCESO_CONDUCCION_SEMANAL;

      alertas.push({
        codigo,
        mensaje: esBisemanal
          ? `Límite bisemanal de 90h agotado con ${formatearDuracionTacografo(conduccionRestanteRutaSeg)} pendientes.`
          : `Límite semanal de 56h agotado con ${formatearDuracionTacografo(conduccionRestanteRutaSeg)} pendientes.`,
        conduccionPendienteSeg: conduccionRestanteRutaSeg,
      });

      if (opciones.insertarDescansoSemanalSiExcede && !esBisemanal) {
        const durDescSem = REGLAS_CE_561_2006.DESCANSO_SEMANAL_NORMAL_SEG;
        const inicioIso = new Date(cursorMs).toISOString();
        cursorMs += durDescSem * 1000;
        const finIso = new Date(cursorMs).toISOString();
        bloques.push({
          id_usuario: idUsuario,
          id_ruta: idRuta,
          tipo_actividad: 'DESCANSO_SEMANAL',
          inicio_utc: inicioIso,
          fin_utc: finIso,
          duracion_segundos: durDescSem,
          acumulado_conduccion_seg: 0,
          acumulado_diario_seg: 0,
          acumulado_semanal_seg: 0,
          alerta_infraccion: null,
          motivo: 'Descanso semanal obligatorio de 45h tras agotar límite de 56h semanales',
        });
        descansosSemanalesInsertados += 1;
        estado = {
          ...estado,
          conduccionContinuaUsadaSeg: 0,
          conduccionDiariaUsadaSeg: 0,
          conduccionSemanalUsadaSeg: 0,
          extensionConsumidaEnJornadaActual: false,
          extensiones10hDisponibles: estado.permiteConduccion10h
            ? REGLAS_CE_561_2006.EXTENSIONES_10H_MAX_SEMANA
            : 0,
          descansosReducidos9hDisponibles: REGLAS_CE_561_2006.DESCANSOS_REDUCIDOS_9H_MAX_SEMANA,
        };
        continue;
      }

      conduccionNoCubiertaSeg = conduccionRestanteRutaSeg;
      break;
    }

    // Caso 2: Límite diario agotado -> insertar descanso diario (11h normal o 9h reducido si habilitado)
    if (disp.diariaRestanteSeg <= 0) {
      const desc = obtenerDuracionDescansoDiario(estado);
      const inicioIso = new Date(cursorMs).toISOString();
      cursorMs += desc.duracionSeg * 1000;
      const finIso = new Date(cursorMs).toISOString();

      const resDesc = aplicarDescansoDiarioAEstado(estado, desc.duracionSeg);
      estado = resDesc.estado;

      bloques.push({
        id_usuario: idUsuario,
        id_ruta: idRuta,
        tipo_actividad: desc.tipoActividad,
        inicio_utc: inicioIso,
        fin_utc: finIso,
        duracion_segundos: desc.duracionSeg,
        acumulado_conduccion_seg: 0,
        acumulado_diario_seg: 0,
        acumulado_semanal_seg: estado.conduccionSemanalUsadaSeg,
        alerta_infraccion: resDesc.alerta,
        motivo: desc.esReducido
          ? 'Descanso diario reducido de 9h (CE 561/2006)'
          : 'Descanso diario obligatorio de 11h (CE 561/2006)',
      });

      if (desc.esReducido) {
        descansosDiarios9hInsertados += 1;
      } else {
        descansosDiarios11hInsertados += 1;
      }
      continue;
    }

    // Caso 3: Límite de tramo continuo (4h 30m) agotado -> insertar pausa obligatoria de 45 min
    if (disp.tramoRestanteSeg <= 0) {
      const durPausa = REGLAS_CE_561_2006.PAUSA_REGLAMENTARIA_SEG;
      const inicioIso = new Date(cursorMs).toISOString();
      cursorMs += durPausa * 1000;
      const finIso = new Date(cursorMs).toISOString();

      const resPausa = aplicarPausaAEstado(estado, durPausa);
      estado = resPausa.estado;

      bloques.push({
        id_usuario: idUsuario,
        id_ruta: idRuta,
        tipo_actividad: 'PAUSA_45M',
        inicio_utc: inicioIso,
        fin_utc: finIso,
        duracion_segundos: durPausa,
        acumulado_conduccion_seg: 0,
        acumulado_diario_seg: estado.conduccionDiariaUsadaSeg,
        acumulado_semanal_seg: estado.conduccionSemanalUsadaSeg,
        alerta_infraccion: resPausa.alerta,
        motivo: 'Pausa reglamentaria obligatoria de 45 min tras 4h 30m de conducción continua',
      });
      pausas45mInsertadas += 1;
      continue;
    }

    // Caso 4: Conducir el máximo tramo reglamentario permitido ahora
    const tramoConduccionSeg = Math.min(conduccionRestanteRutaSeg, disp.limiteInmediatoSeg);
    const inicioIso = new Date(cursorMs).toISOString();
    cursorMs += tramoConduccionSeg * 1000;
    const finIso = new Date(cursorMs).toISOString();

    estado = aplicarConduccionAEstado(estado, tramoConduccionSeg);
    conduccionRestanteRutaSeg -= tramoConduccionSeg;

    bloques.push({
      id_usuario: idUsuario,
      id_ruta: idRuta,
      tipo_actividad: 'CONDUCCION',
      inicio_utc: inicioIso,
      fin_utc: finIso,
      duracion_segundos: tramoConduccionSeg,
      acumulado_conduccion_seg: estado.conduccionContinuaUsadaSeg,
      acumulado_diario_seg: estado.conduccionDiariaUsadaSeg,
      acumulado_semanal_seg: estado.conduccionSemanalUsadaSeg,
      alerta_infraccion: null,
      motivo: 'Conducción en ruta',
    });
  }

  const duracionConduccionPlanificadaSeg = duracionObjetivoSeg - conduccionNoCubiertaSeg;
  const duracionTotalConTacografoSeg = Math.round((cursorMs - fechaSalidaMs) / 1000);
  const duracionPausasYDescansosSeg = Math.max(
    0,
    duracionTotalConTacografoSeg - duracionConduccionPlanificadaSeg
  );

  const estadoFinal = {
    ...estado,
    disponibilidad: calcularDisponibilidadConductor(estado, { flags: opciones.flags }),
  };

  const { hitosAjustados, hitosDescansoInsertados } = recalcularHitosConDescansos(
    itinerario.hitos || [],
    bloques,
    fechaSalidaMs,
    duracionObjetivoSeg
  );

  return {
    id_usuario: idUsuario,
    id_ruta: idRuta,
    cumpleNormativa: conduccionNoCubiertaSeg === 0 && alertas.length === 0,
    requiereDescansoSemanal,
    conduccionNoCubiertaSeg,
    fechaSalidaUtc: new Date(fechaSalidaMs).toISOString(),
    fechaLlegadaConTacografoUtc: new Date(cursorMs).toISOString(),
    duracionConduccionSolicitadaSeg: duracionObjetivoSeg,
    duracionConduccionPlanificadaSeg,
    duracionPausasYDescansosSeg,
    duracionTotalConTacografoSeg,
    duracionTotalFormateada: formatearDuracionTacografo(duracionTotalConTacografoSeg),
    pausas45mInsertadas,
    descansosDiarios11hInsertados,
    descansosDiarios9hInsertados,
    descansosSemanalesInsertados,
    bloques,
    alertas,
    estadoInicial,
    estadoFinal,
    hitosAjustados,
    hitosDescansoInsertados,
  };
}

/**
 * Orquestador completo sobre SQLite:
 *   1. Carga una ruta individual y sus hitos desde `ruta` y `hito_ruta`
 *   2. Opcionalmente carga el acumulado real previo del conductor desde `reg_tacografo`
 *   3. Aplica cualquier ajuste manual del conductor (tramo, diario, semanal, 10h, 9h)
 *   4. Calcula el itinerario normativo CE 561/2006 (`planificarTacografoRuta`)
 *   5. Persiste los bloques generados en `reg_tacografo` (reemplazando simulaciones previas de la ruta)
 *   6. Opcionalmente sincroniza `ruta.fecha_llegada_estimada` con la llegada real con descansos
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @returns {Promise<{ plan: object, registrosGuardados: Array<object> }>}
 */
export async function calcularYPersistirTacografoRuta(db, id_ruta, opciones = {}) {
  verificarFlagPlanificadorTacografo(opciones.flags);

  const filasRuta = await consultarDB(db, 'SELECT * FROM ruta WHERE id_ruta = ?;', [Number(id_ruta)]);
  const ruta = filasRuta[0];
  if (!ruta) {
    throw new Error(`Ruta con ID ${id_ruta} no encontrada para cálculo de tacógrafo.`);
  }

  const hitos = await consultarDB(
    db,
    'SELECT * FROM hito_ruta WHERE id_ruta = ? ORDER BY orden ASC, id_hito ASC;',
    [Number(id_ruta)]
  );

  const idUsuario = opciones.id_usuario ?? ruta.id_usuario;

  let estadoBase = opciones.estadoConductor || {};
  if (opciones.cargarAcumuladosDesdeDb) {
    const acum = await consultarAcumuladosConductor(db, idUsuario, {
      fechaReferenciaUtc: ruta.fecha_salida,
      permiteConduccion10h: opciones.permiteConduccion10h ?? true,
      permiteDescansoReducido9h: opciones.permiteDescansoReducido9h ?? false,
    });
    estadoBase = {
      id_usuario: idUsuario,
      conduccionContinuaUsadaSeg: acum.conduccionContinuaUsadaSeg,
      conduccionDiariaUsadaSeg: acum.conduccionDiariaUsadaSeg,
      conduccionSemanalUsadaSeg: acum.conduccionSemanalUsadaSeg,
      conduccionBisemanalUsadaSeg: acum.conduccionBisemanalUsadaSeg,
      permiteConduccion10h: acum.permiteConduccion10h,
      extensiones10hDisponibles: acum.extensiones10hDisponibles,
      permiteDescansoReducido9h: acum.permiteDescansoReducido9h,
      descansosReducidos9hDisponibles: acum.descansosReducidos9hDisponibles,
      ...estadoBase,
    };
  }

  const plan = planificarTacografoRuta(
    {
      id_usuario: idUsuario,
      id_ruta: ruta.id_ruta,
      duracionConduccionSegundos: opciones.duracionConduccionSegundos ?? ruta.duracion_segundos,
      fechaSalida: ruta.fecha_salida,
      hitos,
    },
    {
      ...opciones,
      estadoConductor: estadoBase,
    }
  );

  const registrosGuardados = await crearLoteRegistrosTacografo(db, plan.bloques, {
    reemplazarIdRuta: ruta.id_ruta,
  });

  if (opciones.actualizarLlegadaRuta) {
    await ejecutarDB(
      db,
      `UPDATE ruta SET fecha_llegada_estimada = '${plan.fechaLlegadaConTacografoUtc}' WHERE id_ruta = ${Number(ruta.id_ruta)};`
    );
  }

  return {
    plan,
    registrosGuardados,
  };
}
