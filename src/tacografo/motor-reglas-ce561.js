/**
 * Motor Normativo de Reglas del Reglamento (CE) 561/2006 — Tacógrafo UE
 * Componente: M08-Tacografo-Taller | Tarea: TTTRUCKS-77 (Subtarea 1 de TTTRUCKS-76)
 *
 * Implementa las reglas esenciales del Reglamento (CE) nº 561/2006 para planificación
 * de rutas individuales y control de tiempos disponibles del conductor:
 *   - Conducción continua máxima: 4h 30m (16.200 s) -> Pausa obligatoria de 45 min (2.700 s)
 *   - Conducción diaria: 9h estándar (32.400 s), ampliable hasta 10h (36.000 s) máx. 2 veces/semana
 *   - Descanso diario obligatorio: 11h normal (39.600 s), o reducido de 9h (32.400 s) máx. 3 veces/semana
 *   - Conducción semanal máxima: 56h (201.600 s) | Bisemanal: 90h (324.000 s)
 *   - Gestión completa del estado disponible del conductor (tramo actual, diario, semanal,
 *     extensiones de 10h y descansos reducidos de 9h), con soporte explícito para que el
 *     conductor marque/sobrescriba manualmente sus tiempos restantes desde la interfaz futura.
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_77_MOTOR_REGLAS_CE561`.
 */

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-77 */
export const FEATURE_FLAG_TTTRUCKS_77 = Object.freeze({
  flag: 'FF_TTTRUCKS_77_MOTOR_REGLAS_CE561',
  subtarea: 'TTTRUCKS-77',
  historia: 'TTTRUCKS-76',
  componente: 'M08-Tacografo-Taller',
  normativa: 'CE 561/2006',
  habilitadoPorDefecto: true,
});

/** Constantes reglamentarias oficiales del Reglamento (CE) 561/2006 en segundos y cuotas */
export const REGLAS_CE_561_2006 = Object.freeze({
  CONDUCCION_CONTINUA_MAX_SEG: 4.5 * 3600, // 16.200 s (4h 30m)
  PAUSA_REGLAMENTARIA_SEG: 45 * 60, // 2.700 s (45 min)
  PAUSA_FRACCIONADA_1_SEG: 15 * 60, // 900 s (15 min)
  PAUSA_FRACCIONADA_2_SEG: 30 * 60, // 1.800 s (30 min)

  CONDUCCION_DIARIA_NORMAL_SEG: 9 * 3600, // 32.400 s (9h)
  CONDUCCION_DIARIA_EXTENDIDA_SEG: 10 * 3600, // 36.000 s (10h)
  EXTENSIONES_10H_MAX_SEMANA: 2,

  DESCANSO_DIARIO_NORMAL_SEG: 11 * 3600, // 39.600 s (11h)
  DESCANSO_DIARIO_REDUCIDO_SEG: 9 * 3600, // 32.400 s (9h)
  DESCANSOS_REDUCIDOS_9H_MAX_SEMANA: 3,

  CONDUCCION_SEMANAL_MAX_SEG: 56 * 3600, // 201.600 s (56h)
  CONDUCCION_BISEMANAL_MAX_SEG: 90 * 3600, // 324.000 s (90h)

  DESCANSO_SEMANAL_NORMAL_SEG: 45 * 3600, // 162.000 s (45h)
  DESCANSO_SEMANAL_REDUCIDO_SEG: 24 * 3600, // 86.400 s (24h)
});

/** Códigos canónicos de infracción / alerta normativa CE 561/2006 */
export const CODIGOS_INFRACCION_CE561 = Object.freeze({
  EXCESO_CONDUCCION_CONTINUA: 'EXCESO_CONDUCCION_CONTINUA_4H30',
  PAUSA_INSUFICIENTE: 'PAUSA_INSUFICIENTE_45M',
  EXCESO_CONDUCCION_DIARIA: 'EXCESO_CONDUCCION_DIARIA',
  DESCANSO_DIARIO_INSUFICIENTE: 'DESCANSO_DIARIO_INSUFICIENTE',
  EXCESO_CONDUCCION_SEMANAL: 'EXCESO_CONDUCCION_SEMANAL_56H',
  EXCESO_CONDUCCION_BISEMANAL: 'EXCESO_CONDUCCION_BISEMANAL_90H',
});

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-77 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagMotorCe561(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_77.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_77.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_77.flag} (TTTRUCKS-77) deshabilitado.`
      );
    }
  }
  return true;
}

/**
 * Formatea una duración en segundos como cadena legible `Xh YYm` (ej. `4h 30m`, `0h 45m`).
 *
 * @param {number} segundos
 * @returns {string}
 */
export function formatearDuracionTacografo(segundos) {
  const totalMin = Math.max(0, Math.round(Number(segundos || 0) / 60));
  const horas = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return `${horas}h ${String(mins).padStart(2, '0')}m`;
}

function normalizarSegundosNoNegativos(valor, nombreCampo, max = Infinity) {
  const n = Math.round(Number(valor));
  if (!Number.isFinite(n) || n < 0) {
    throw new RangeError(`${nombreCampo} debe ser un número finito >= 0 (recibido: ${valor}).`);
  }
  return Math.min(n, max);
}

function normalizarCuotaEntera(valor, nombreCampo, max) {
  const n = Math.floor(Number(valor));
  if (!Number.isFinite(n) || n < 0 || n > max) {
    throw new RangeError(`${nombreCampo} debe estar entre 0 y ${max} (recibido: ${valor}).`);
  }
  return n;
}

/**
 * Determina el límite diario máximo aplicable hoy (10h si dispone de extensión de 10h habilitada,
 * o 9h en régimen diario normal).
 *
 * @param {object} estado
 * @returns {number} Segundos máximos de conducción diaria
 */
export function obtenerLimiteDiarioActualSeg(estado) {
  const puede10h =
    Boolean(estado?.permiteConduccion10h) &&
    Number(estado?.extensiones10hDisponibles ?? 0) > 0;
  return puede10h
    ? REGLAS_CE_561_2006.CONDUCCION_DIARIA_EXTENDIDA_SEG
    : REGLAS_CE_561_2006.CONDUCCION_DIARIA_NORMAL_SEG;
}

/**
 * Determina la duración del próximo descanso diario reglamentario:
 * 9h si el conductor tiene habilitado descanso reducido y le quedan cuotas semanales
 * (y se solicita/prefiere reducido), u 11h por defecto.
 *
 * @param {object} estado
 * @param {object} [opciones]
 * @param {boolean} [opciones.usarReducido]
 * @returns {{ duracionSeg: number, esReducido: boolean, tipoActividad: 'DESCANSO_DIARIO_9H'|'DESCANSO_DIARIO_11H' }}
 */
export function obtenerDuracionDescansoDiario(estado, { usarReducido } = {}) {
  const solicitarReducido =
    usarReducido !== undefined ? Boolean(usarReducido) : Boolean(estado?.permiteDescansoReducido9h);
  const tieneCuota9h = Number(estado?.descansosReducidos9hDisponibles ?? 0) > 0;

  if (solicitarReducido && Boolean(estado?.permiteDescansoReducido9h) && tieneCuota9h) {
    return {
      duracionSeg: REGLAS_CE_561_2006.DESCANSO_DIARIO_REDUCIDO_SEG,
      esReducido: true,
      tipoActividad: 'DESCANSO_DIARIO_9H',
    };
  }

  return {
    duracionSeg: REGLAS_CE_561_2006.DESCANSO_DIARIO_NORMAL_SEG,
    esReducido: false,
    tipoActividad: 'DESCANSO_DIARIO_11H',
  };
}

/**
 * Crea el estado normativo inicial del conductor para planificar una ruta individual.
 *
 * Por defecto permite calcular rutas individuales asumiendo hasta 10h de conducción diaria
 * (`permiteConduccion10h = true`, `extensiones10hDisponibles = 2`), pausas de 45 min cada 4h 30m,
 * descanso diario de 11h (`permiteDescansoReducido9h = false`, con 3 cuotas de 9h disponibles
 * si el conductor las activa) y 56h semanales disponibles.
 *
 * El conductor puede indicar directamente:
 *   - lo que le queda en este tramo (`tramoRestanteSeg` / `tramoRestanteMin`)
 *   - lo que le queda hoy (`diariaRestanteSeg` / `diariaRestanteMin`)
 *   - lo que le queda esta semana (`semanalRestanteSeg` / `semanalRestanteMin`)
 *   - o bien las horas ya consumidas (`conduccionContinuaUsadaSeg`, `conduccionDiariaUsadaSeg`, `conduccionSemanalUsadaSeg`)
 *   - así como si dispone de conducción de 10h y descansos reducidos de 9h.
 *
 * @param {object} [config]
 * @param {Record<string, boolean>} [config.flags]
 * @returns {object} Estado normativo normalizado del conductor
 */
export function crearEstadoConductorTacografo(config = {}) {
  verificarFlagMotorCe561(config.flags);

  const permiteConduccion10h =
    config.permiteConduccion10h !== undefined ? Boolean(config.permiteConduccion10h) : true;
  const extensiones10hDisponibles =
    config.extensiones10hDisponibles !== undefined
      ? normalizarCuotaEntera(
          config.extensiones10hDisponibles,
          'extensiones10hDisponibles',
          REGLAS_CE_561_2006.EXTENSIONES_10H_MAX_SEMANA
        )
      : permiteConduccion10h
        ? REGLAS_CE_561_2006.EXTENSIONES_10H_MAX_SEMANA
        : 0;

  const permiteDescansoReducido9h =
    config.permiteDescansoReducido9h !== undefined
      ? Boolean(config.permiteDescansoReducido9h)
      : false;
  const descansosReducidos9hDisponibles =
    config.descansosReducidos9hDisponibles !== undefined
      ? normalizarCuotaEntera(
          config.descansosReducidos9hDisponibles,
          'descansosReducidos9hDisponibles',
          REGLAS_CE_561_2006.DESCANSOS_REDUCIDOS_9H_MAX_SEMANA
        )
      : REGLAS_CE_561_2006.DESCANSOS_REDUCIDOS_9H_MAX_SEMANA;

  const limiteDiarioSeg =
    permiteConduccion10h && extensiones10hDisponibles > 0
      ? REGLAS_CE_561_2006.CONDUCCION_DIARIA_EXTENDIDA_SEG
      : REGLAS_CE_561_2006.CONDUCCION_DIARIA_NORMAL_SEG;

  // Resolver conducción usada en el tramo continuo actual (4h 30m)
  let continuaUsadaSeg = 0;
  if (config.tramoRestanteSeg !== undefined || config.tramoRestanteMin !== undefined) {
    const restSeg =
      config.tramoRestanteSeg !== undefined
        ? normalizarSegundosNoNegativos(config.tramoRestanteSeg, 'tramoRestanteSeg', REGLAS_CE_561_2006.CONDUCCION_CONTINUA_MAX_SEG)
        : normalizarSegundosNoNegativos(Number(config.tramoRestanteMin) * 60, 'tramoRestanteMin', REGLAS_CE_561_2006.CONDUCCION_CONTINUA_MAX_SEG);
    continuaUsadaSeg = REGLAS_CE_561_2006.CONDUCCION_CONTINUA_MAX_SEG - restSeg;
  } else if (config.conduccionContinuaUsadaSeg !== undefined) {
    continuaUsadaSeg = normalizarSegundosNoNegativos(
      config.conduccionContinuaUsadaSeg,
      'conduccionContinuaUsadaSeg',
      REGLAS_CE_561_2006.CONDUCCION_CONTINUA_MAX_SEG
    );
  }

  // Resolver conducción usada hoy (9h o 10h)
  let diariaUsadaSeg = 0;
  if (config.diariaRestanteSeg !== undefined || config.diariaRestanteMin !== undefined) {
    const restSeg =
      config.diariaRestanteSeg !== undefined
        ? normalizarSegundosNoNegativos(config.diariaRestanteSeg, 'diariaRestanteSeg', limiteDiarioSeg)
        : normalizarSegundosNoNegativos(Number(config.diariaRestanteMin) * 60, 'diariaRestanteMin', limiteDiarioSeg);
    diariaUsadaSeg = limiteDiarioSeg - restSeg;
  } else if (config.conduccionDiariaUsadaSeg !== undefined) {
    diariaUsadaSeg = normalizarSegundosNoNegativos(
      config.conduccionDiariaUsadaSeg,
      'conduccionDiariaUsadaSeg',
      REGLAS_CE_561_2006.CONDUCCION_DIARIA_EXTENDIDA_SEG
    );
  }

  // Resolver conducción usada en la semana (56h)
  let semanalUsadaSeg = 0;
  if (config.semanalRestanteSeg !== undefined || config.semanalRestanteMin !== undefined) {
    const restSeg =
      config.semanalRestanteSeg !== undefined
        ? normalizarSegundosNoNegativos(config.semanalRestanteSeg, 'semanalRestanteSeg', REGLAS_CE_561_2006.CONDUCCION_SEMANAL_MAX_SEG)
        : normalizarSegundosNoNegativos(Number(config.semanalRestanteMin) * 60, 'semanalRestanteMin', REGLAS_CE_561_2006.CONDUCCION_SEMANAL_MAX_SEG);
    semanalUsadaSeg = REGLAS_CE_561_2006.CONDUCCION_SEMANAL_MAX_SEG - restSeg;
  } else if (config.conduccionSemanalUsadaSeg !== undefined) {
    semanalUsadaSeg = normalizarSegundosNoNegativos(
      config.conduccionSemanalUsadaSeg,
      'conduccionSemanalUsadaSeg',
      REGLAS_CE_561_2006.CONDUCCION_SEMANAL_MAX_SEG
    );
  }

  // Resolver conducción bisemanal (90h)
  let bisemanalUsadaSeg = semanalUsadaSeg;
  if (config.bisemanalRestanteSeg !== undefined) {
    const restBi = normalizarSegundosNoNegativos(
      config.bisemanalRestanteSeg,
      'bisemanalRestanteSeg',
      REGLAS_CE_561_2006.CONDUCCION_BISEMANAL_MAX_SEG
    );
    bisemanalUsadaSeg = REGLAS_CE_561_2006.CONDUCCION_BISEMANAL_MAX_SEG - restBi;
  } else if (config.conduccionBisemanalUsadaSeg !== undefined) {
    bisemanalUsadaSeg = normalizarSegundosNoNegativos(
      config.conduccionBisemanalUsadaSeg,
      'conduccionBisemanalUsadaSeg',
      REGLAS_CE_561_2006.CONDUCCION_BISEMANAL_MAX_SEG
    );
  }

  // Coherencia: si el día ya superó 9h, la jornada actual ya está consumiendo una extensión de 10h
  const extensionConsumidaEnJornadaActual =
    Boolean(config.extensionConsumidaEnJornadaActual) ||
    diariaUsadaSeg > REGLAS_CE_561_2006.CONDUCCION_DIARIA_NORMAL_SEG;

  return {
    id_usuario: config.id_usuario ?? null,
    conduccionContinuaUsadaSeg: continuaUsadaSeg,
    conduccionDiariaUsadaSeg: diariaUsadaSeg,
    conduccionSemanalUsadaSeg: semanalUsadaSeg,
    conduccionBisemanalUsadaSeg: Math.max(bisemanalUsadaSeg, semanalUsadaSeg),
    permiteConduccion10h,
    extensiones10hDisponibles,
    extensionConsumidaEnJornadaActual,
    permiteDescansoReducido9h,
    descansosReducidos9hDisponibles,
    overrideManualActivo: Boolean(
      config.tramoRestanteSeg !== undefined ||
      config.tramoRestanteMin !== undefined ||
      config.diariaRestanteSeg !== undefined ||
      config.diariaRestanteMin !== undefined ||
      config.semanalRestanteSeg !== undefined ||
      config.semanalRestanteMin !== undefined
    ),
  };
}

/**
 * Permite al conductor (o futura interfaz UI) marcar/actualizar manualmente lo que le queda
 * de conducción en el tramo actual, diario y semanal, así como sus preferencias/cuotas de
 * conducción de 10h y descansos reducidos de 9h.
 *
 * @param {object} estadoActual
 * @param {object} ajustesManuales
 * @param {object} [opciones]
 * @returns {object} Nuevo estado normativo actualizado (inmutable respecto al anterior)
 */
export function actualizarEstadoConductorManual(estadoActual, ajustesManuales = {}, opciones = {}) {
  verificarFlagMotorCe561(opciones.flags);
  const base = estadoActual ? { ...estadoActual } : crearEstadoConductorTacografo();

  const nuevaConfig = {
    ...base,
    ...ajustesManuales,
    flags: opciones.flags,
  };

  // Si el conductor pasó explícitamente valores "restantes", limpiar los "usados" previos en la entrada
  // para que `crearEstadoConductorTacografo` respete el override manual del conductor
  if (ajustesManuales.tramoRestanteSeg !== undefined || ajustesManuales.tramoRestanteMin !== undefined) {
    delete nuevaConfig.conduccionContinuaUsadaSeg;
  }
  if (ajustesManuales.diariaRestanteSeg !== undefined || ajustesManuales.diariaRestanteMin !== undefined) {
    delete nuevaConfig.conduccionDiariaUsadaSeg;
  }
  if (ajustesManuales.semanalRestanteSeg !== undefined || ajustesManuales.semanalRestanteMin !== undefined) {
    delete nuevaConfig.conduccionSemanalUsadaSeg;
    if (ajustesManuales.bisemanalRestanteSeg === undefined && ajustesManuales.conduccionBisemanalUsadaSeg === undefined) {
      delete nuevaConfig.conduccionBisemanalUsadaSeg;
    }
  }

  const actualizado = crearEstadoConductorTacografo(nuevaConfig);
  actualizado.overrideManualActivo = true;
  return actualizado;
}

/**
 * Calcula toda la disponibilidad reglamentaria actual del conductor (tramo, diaria, semanal,
 * bisemanal, límite inmediato efectivo y próximo hito normativo requerido).
 *
 * @param {object} estado
 * @param {object} [opciones]
 * @returns {object}
 */
export function calcularDisponibilidadConductor(estado, { flags } = {}) {
  verificarFlagMotorCe561(flags);
  const est = estado || crearEstadoConductorTacografo();

  const limiteDiarioSeg = obtenerLimiteDiarioActualSeg(est);
  const tramoRestanteSeg = Math.max(
    0,
    REGLAS_CE_561_2006.CONDUCCION_CONTINUA_MAX_SEG - Number(est.conduccionContinuaUsadaSeg || 0)
  );
  const diariaRestanteSeg = Math.max(
    0,
    limiteDiarioSeg - Number(est.conduccionDiariaUsadaSeg || 0)
  );
  const semanalRestanteSeg = Math.max(
    0,
    REGLAS_CE_561_2006.CONDUCCION_SEMANAL_MAX_SEG - Number(est.conduccionSemanalUsadaSeg || 0)
  );
  const bisemanalRestanteSeg = Math.max(
    0,
    REGLAS_CE_561_2006.CONDUCCION_BISEMANAL_MAX_SEG - Number(est.conduccionBisemanalUsadaSeg || 0)
  );

  // El tiempo inmediato que puede conducir sin interrupción es el mínimo de todos los topes
  const limiteInmediatoSeg = Math.min(
    tramoRestanteSeg,
    diariaRestanteSeg,
    semanalRestanteSeg,
    bisemanalRestanteSeg
  );

  let motivoProximoLimite = 'PAUSA_45M';
  if (limiteInmediatoSeg === bisemanalRestanteSeg && bisemanalRestanteSeg <= semanalRestanteSeg && bisemanalRestanteSeg <= diariaRestanteSeg && bisemanalRestanteSeg < tramoRestanteSeg) {
    motivoProximoLimite = 'LIMITE_BISEMANAL';
  } else if (limiteInmediatoSeg === semanalRestanteSeg && semanalRestanteSeg <= diariaRestanteSeg && semanalRestanteSeg < tramoRestanteSeg) {
    motivoProximoLimite = 'LIMITE_SEMANAL';
  } else if (limiteInmediatoSeg === diariaRestanteSeg && diariaRestanteSeg <= tramoRestanteSeg) {
    motivoProximoLimite = 'DESCANSO_DIARIO';
  } else {
    motivoProximoLimite = 'PAUSA_45M';
  }

  const proximoDescanso = obtenerDuracionDescansoDiario(est);

  return {
    tramoRestanteSeg,
    tramoRestanteFormateado: formatearDuracionTacografo(tramoRestanteSeg),
    diariaRestanteSeg,
    diariaRestanteFormateado: formatearDuracionTacografo(diariaRestanteSeg),
    limiteDiarioActualSeg: limiteDiarioSeg,
    semanalRestanteSeg,
    semanalRestanteFormateado: formatearDuracionTacografo(semanalRestanteSeg),
    bisemanalRestanteSeg,
    bisemanalRestanteFormateado: formatearDuracionTacografo(bisemanalRestanteSeg),
    limiteInmediatoSeg,
    limiteInmediatoFormateado: formatearDuracionTacografo(limiteInmediatoSeg),
    motivoProximoLimite,
    permiteConduccion10h: Boolean(est.permiteConduccion10h),
    extensiones10hDisponibles: Number(est.extensiones10hDisponibles ?? 0),
    permiteDescansoReducido9h: Boolean(est.permiteDescansoReducido9h),
    descansosReducidos9hDisponibles: Number(est.descansosReducidos9hDisponibles ?? 0),
    proximoDescansoDiarioSeg: proximoDescanso.duracionSeg,
    proximoDescansoEsReducido: proximoDescanso.esReducido,
  };
}

/**
 * Valida si un bloque de conducción de `duracionSeg` cumple el Reglamento (CE) 561/2006
 * partiendo del estado actual del conductor.
 *
 * @param {object} estado
 * @param {number} duracionSeg
 * @param {object} [opciones]
 * @returns {{ valido: boolean, infracciones: Array<{ codigo: string, excesoSeg: number, mensaje: string }> }}
 */
export function validarBloqueConduccion(estado, duracionSeg, { flags } = {}) {
  verificarFlagMotorCe561(flags);
  const dur = normalizarSegundosNoNegativos(duracionSeg, 'duracionSeg');
  const est = estado || crearEstadoConductorTacografo();
  const disp = calcularDisponibilidadConductor(est, { flags });

  const infracciones = [];

  if (dur > disp.tramoRestanteSeg) {
    const exceso = dur - disp.tramoRestanteSeg;
    infracciones.push({
      codigo: CODIGOS_INFRACCION_CE561.EXCESO_CONDUCCION_CONTINUA,
      excesoSeg: exceso,
      mensaje: `Supera el límite de 4h 30m de conducción continua por ${formatearDuracionTacografo(exceso)}. Se requiere pausa de 45 min.`,
    });
  }

  if (dur > disp.diariaRestanteSeg) {
    const exceso = dur - disp.diariaRestanteSeg;
    infracciones.push({
      codigo: CODIGOS_INFRACCION_CE561.EXCESO_CONDUCCION_DIARIA,
      excesoSeg: exceso,
      mensaje: `Supera el límite diario (${formatearDuracionTacografo(disp.limiteDiarioActualSeg)}) por ${formatearDuracionTacografo(exceso)}.`,
    });
  }

  if (dur > disp.semanalRestanteSeg) {
    const exceso = dur - disp.semanalRestanteSeg;
    infracciones.push({
      codigo: CODIGOS_INFRACCION_CE561.EXCESO_CONDUCCION_SEMANAL,
      excesoSeg: exceso,
      mensaje: `Supera el máximo semanal de 56h por ${formatearDuracionTacografo(exceso)}.`,
    });
  }

  if (dur > disp.bisemanalRestanteSeg) {
    const exceso = dur - disp.bisemanalRestanteSeg;
    infracciones.push({
      codigo: CODIGOS_INFRACCION_CE561.EXCESO_CONDUCCION_BISEMANAL,
      excesoSeg: exceso,
      mensaje: `Supera el máximo bisemanal de 90h por ${formatearDuracionTacografo(exceso)}.`,
    });
  }

  return {
    valido: infracciones.length === 0,
    infracciones,
  };
}

/**
 * Avanza el estado del conductor tras conducir `duracionSeg` segundos.
 * Descuenta automáticamente 1 extensión de 10h si la jornada supera por primera vez las 9h.
 *
 * @param {object} estado
 * @param {number} duracionSeg
 * @returns {object} Nuevo estado
 */
export function aplicarConduccionAEstado(estado, duracionSeg) {
  const dur = normalizarSegundosNoNegativos(duracionSeg, 'duracionSeg');
  const nuevaContinua = Number(estado.conduccionContinuaUsadaSeg || 0) + dur;
  const nuevaDiaria = Number(estado.conduccionDiariaUsadaSeg || 0) + dur;
  const nuevaSemanal = Number(estado.conduccionSemanalUsadaSeg || 0) + dur;
  const nuevaBisemanal = Number(estado.conduccionBisemanalUsadaSeg || 0) + dur;

  let extensionesRestantes = Number(estado.extensiones10hDisponibles ?? 0);
  let yaConsumioExtensionHoy = Boolean(estado.extensionConsumidaEnJornadaActual);

  if (
    !yaConsumioExtensionHoy &&
    nuevaDiaria > REGLAS_CE_561_2006.CONDUCCION_DIARIA_NORMAL_SEG &&
    extensionesRestantes > 0
  ) {
    extensionesRestantes -= 1;
    yaConsumioExtensionHoy = true;
  }

  return {
    ...estado,
    conduccionContinuaUsadaSeg: nuevaContinua,
    conduccionDiariaUsadaSeg: nuevaDiaria,
    conduccionSemanalUsadaSeg: nuevaSemanal,
    conduccionBisemanalUsadaSeg: nuevaBisemanal,
    extensiones10hDisponibles: extensionesRestantes,
    extensionConsumidaEnJornadaActual: yaConsumioExtensionHoy,
  };
}

/**
 * Aplica una pausa reglamentaria: si es >= 45 min (2.700 s), reinicia la conducción continua a 0.
 *
 * @param {object} estado
 * @param {number} [duracionPausaSeg=2700]
 * @returns {{ estado: object, reinicioTramo: boolean, alerta: string|null }}
 */
export function aplicarPausaAEstado(
  estado,
  duracionPausaSeg = REGLAS_CE_561_2006.PAUSA_REGLAMENTARIA_SEG
) {
  const dur = normalizarSegundosNoNegativos(duracionPausaSeg, 'duracionPausaSeg');
  const cumple45m = dur >= REGLAS_CE_561_2006.PAUSA_REGLAMENTARIA_SEG;

  return {
    estado: {
      ...estado,
      conduccionContinuaUsadaSeg: cumple45m ? 0 : Number(estado.conduccionContinuaUsadaSeg || 0),
    },
    reinicioTramo: cumple45m,
    alerta: cumple45m ? null : CODIGOS_INFRACCION_CE561.PAUSA_INSUFICIENTE,
  };
}

/**
 * Aplica un descanso diario (11h normal o 9h reducido):
 *   - Si >= 11h: reinicia conducción continua y diaria sin consumir cuota de descanso reducido.
 *   - Si >= 9h y < 11h: reinicia conducción continua y diaria si tiene cuota de 9h disponible
 *     (descontando 1 cuota), o marca alerta de descanso insuficiente si no le quedan cuotas.
 *   - Si < 9h: no cumple descanso diario reglamentario y devuelve alerta.
 *
 * @param {object} estado
 * @param {number} [duracionDescansoSeg=39600]
 * @returns {{ estado: object, esReducido: boolean, valido: boolean, alerta: string|null }}
 */
export function aplicarDescansoDiarioAEstado(
  estado,
  duracionDescansoSeg = REGLAS_CE_561_2006.DESCANSO_DIARIO_NORMAL_SEG
) {
  const dur = normalizarSegundosNoNegativos(duracionDescansoSeg, 'duracionDescansoSeg');

  if (dur >= REGLAS_CE_561_2006.DESCANSO_DIARIO_NORMAL_SEG) {
    return {
      estado: {
        ...estado,
        conduccionContinuaUsadaSeg: 0,
        conduccionDiariaUsadaSeg: 0,
        extensionConsumidaEnJornadaActual: false,
      },
      esReducido: false,
      valido: true,
      alerta: null,
    };
  }

  if (dur >= REGLAS_CE_561_2006.DESCANSO_DIARIO_REDUCIDO_SEG) {
    const cuotas = Number(estado.descansosReducidos9hDisponibles ?? 0);
    const permitido = Boolean(estado.permiteDescansoReducido9h) && cuotas > 0;
    return {
      estado: {
        ...estado,
        conduccionContinuaUsadaSeg: 0,
        conduccionDiariaUsadaSeg: 0,
        extensionConsumidaEnJornadaActual: false,
        descansosReducidos9hDisponibles: permitido ? cuotas - 1 : cuotas,
      },
      esReducido: true,
      valido: permitido,
      alerta: permitido ? null : CODIGOS_INFRACCION_CE561.DESCANSO_DIARIO_INSUFICIENTE,
    };
  }

  return {
    estado: { ...estado },
    esReducido: false,
    valido: false,
    alerta: CODIGOS_INFRACCION_CE561.DESCANSO_DIARIO_INSUFICIENTE,
  };
}

/**
 * Evalúa el cumplimiento normativo de un registro individual tipo `reg_tacografo`.
 *
 * @param {object} actividad
 * @returns {{ cumple: boolean, codigoInfraccion: string|null, descripcion: string }}
 */
export function evaluarCumplimientoActividad(actividad = {}, { flags } = {}) {
  verificarFlagMotorCe561(flags);

  const tipo = String(actividad.tipo_actividad || '').trim().toUpperCase();
  const dur = Number(actividad.duracion_segundos ?? 0);
  const acumulado = Number(actividad.acumulado_conduccion_seg ?? dur);

  if (tipo === 'CONDUCCION') {
    if (acumulado > REGLAS_CE_561_2006.CONDUCCION_CONTINUA_MAX_SEG) {
      return {
        cumple: false,
        codigoInfraccion: CODIGOS_INFRACCION_CE561.EXCESO_CONDUCCION_CONTINUA,
        descripcion: `Conducción continua (${formatearDuracionTacografo(acumulado)}) excede el máximo de 4h 30m.`,
      };
    }
    return { cumple: true, codigoInfraccion: null, descripcion: 'Bloque de conducción conforme a CE 561/2006.' };
  }

  if (tipo === 'PAUSA_45M') {
    if (dur < REGLAS_CE_561_2006.PAUSA_REGLAMENTARIA_SEG) {
      return {
        cumple: false,
        codigoInfraccion: CODIGOS_INFRACCION_CE561.PAUSA_INSUFICIENTE,
        descripcion: `Pausa (${formatearDuracionTacografo(dur)}) inferior al mínimo obligatorio de 45 min.`,
      };
    }
    return { cumple: true, codigoInfraccion: null, descripcion: 'Pausa reglamentaria de 45 min conforme.' };
  }

  if (tipo === 'DESCANSO_DIARIO_11H') {
    if (dur < REGLAS_CE_561_2006.DESCANSO_DIARIO_NORMAL_SEG) {
      return {
        cumple: false,
        codigoInfraccion: CODIGOS_INFRACCION_CE561.DESCANSO_DIARIO_INSUFICIENTE,
        descripcion: `Descanso diario normal (${formatearDuracionTacografo(dur)}) inferior a 11h.`,
      };
    }
    return { cumple: true, codigoInfraccion: null, descripcion: 'Descanso diario normal de 11h conforme.' };
  }

  if (tipo === 'DESCANSO_DIARIO_9H') {
    if (dur < REGLAS_CE_561_2006.DESCANSO_DIARIO_REDUCIDO_SEG) {
      return {
        cumple: false,
        codigoInfraccion: CODIGOS_INFRACCION_CE561.DESCANSO_DIARIO_INSUFICIENTE,
        descripcion: `Descanso diario reducido (${formatearDuracionTacografo(dur)}) inferior a 9h.`,
      };
    }
    return { cumple: true, codigoInfraccion: null, descripcion: 'Descanso diario reducido de 9h conforme.' };
  }

  return { cumple: true, codigoInfraccion: null, descripcion: `Actividad ${tipo || 'GENÉRICA'} registrada.` };
}
