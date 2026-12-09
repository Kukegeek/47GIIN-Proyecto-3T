/**
 * Motor de Cálculo de Fechas de Expiración y Clasificación Tri-Color (Semáforo Documental)
 * Componente: M07-Documentacion | Tarea: TTTRUCKS-65 (Subtarea 2 de TTTRUCKS-63)
 *
 * Implementa la lógica determinista UTC de expiración legal para ITV, seguros,
 * tarjetas de transporte, CAP/ADR y calibraciones de tacógrafo:
 *   - VERDE    (Vigente):             días restantes >= 30
 *   - AMARILLO (Próximo a vencer):    0 <= días restantes < 30
 *   - ROJO     (Vencido / Caducado):  días restantes < 0
 *
 * Incluye clasificación por lotes con métricas de cumplimiento, ordenación por prioridad
 * de urgencia y sincronización transaccional en la tabla `documento` de SQLite.
 *
 * Módulo 100% independiente controlado por feature flag `FF_TTTRUCKS_65_MOTOR_SEMAFORO`.
 */

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-65 */
export const FEATURE_FLAG_TTTRUCKS_65 = Object.freeze({
  flag: 'FF_TTTRUCKS_65_MOTOR_SEMAFORO',
  subtarea: 'TTTRUCKS-65',
  historia: 'TTTRUCKS-63',
  componente: 'M07-Documentacion',
  habilitadoPorDefecto: true,
});

/** Umbral oficial (días naturales) por debajo del cual el documento pasa a alerta AMARILLO */
export const UMBRAL_PROXIMO_DIAS_DEFECTO = 30;

/** Catálogo inmutable de niveles del semáforo tri-color con metadatos visuales y prioridad */
export const NIVELES_SEMAFORO = Object.freeze({
  ROJO: Object.freeze({
    codigo: 'ROJO',
    etiqueta: 'Vencido',
    prioridad: 1,
    colorHex: '#dc2626',
    claseCss: 'tt-semaforo-rojo',
  }),
  AMARILLO: Object.freeze({
    codigo: 'AMARILLO',
    etiqueta: 'Próximo a vencer (< 30 días)',
    prioridad: 2,
    colorHex: '#f59e0b',
    claseCss: 'tt-semaforo-amarillo',
  }),
  VERDE: Object.freeze({
    codigo: 'VERDE',
    etiqueta: 'Vigente',
    prioridad: 3,
    colorHex: '#16a34a',
    claseCss: 'tt-semaforo-verde',
  }),
});

const MS_POR_DIA = 24 * 60 * 60 * 1000;

export function verificarFlagMotorSemaforo(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_65.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_65.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_65.flag} (TTTRUCKS-65) deshabilitado.`
      );
    }
  }
  return true;
}

function normalizarDiaUtc(fecha, campo) {
  if (!fecha) {
    throw new TypeError(`La fecha '${campo}' es obligatoria.`);
  }
  const instancia = fecha instanceof Date ? fecha : new Date(String(fecha));
  if (Number.isNaN(instancia.getTime())) {
    throw new RangeError(`Fecha inválida en '${campo}': '${fecha}'.`);
  }
  return Date.UTC(instancia.getUTCFullYear(), instancia.getUTCMonth(), instancia.getUTCDate());
}

/**
 * Calcula los días naturales exactos (en calendario UTC, inmune a cambios de horario DST)
 * entre `fechaReferencia` y `fechaVencimiento`.
 * Valores negativos indican días vencidos; `0` indica que vence hoy.
 *
 * @param {string|Date} fechaVencimiento
 * @param {string|Date} [fechaReferencia=new Date()]
 * @returns {number}
 */
export function calcularDiasHastaVencimiento(fechaVencimiento, fechaReferencia = new Date()) {
  const vencUtc = normalizarDiaUtc(fechaVencimiento, 'fechaVencimiento');
  const refUtc = normalizarDiaUtc(fechaReferencia, 'fechaReferencia');
  return Math.round((vencUtc - refUtc) / MS_POR_DIA);
}

/**
 * Evalúa la fecha de expiración de un documento y devuelve su clasificación tri-color completa.
 *
 * @param {string|Date} fechaVencimiento
 * @param {object} [opciones]
 * @param {string|Date} [opciones.fechaReferencia=new Date()]
 * @param {number} [opciones.umbralAmarilloDias=30]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {{
 *   diasRestantes: number,
 *   estadoSemaforo: 'VERDE'|'AMARILLO'|'ROJO',
 *   nivel: Readonly<object>,
 *   vigente: boolean,
 *   proximoAVencer: boolean,
 *   vencido: boolean,
 *   requiereAccionInmediata: boolean,
 *   mensaje: string
 * }}
 */
export function evaluarEstadoSemaforo(
  fechaVencimiento,
  { fechaReferencia = new Date(), umbralAmarilloDias = UMBRAL_PROXIMO_DIAS_DEFECTO, flags } = {}
) {
  verificarFlagMotorSemaforo(flags);

  const umbral = Number(umbralAmarilloDias);
  if (!Number.isFinite(umbral) || umbral < 1) {
    throw new RangeError('umbralAmarilloDias debe ser un número >= 1.');
  }

  const diasRestantes = calcularDiasHastaVencimiento(fechaVencimiento, fechaReferencia);

  let nivel;
  let mensaje;
  if (diasRestantes < 0) {
    nivel = NIVELES_SEMAFORO.ROJO;
    const diasAtraso = Math.abs(diasRestantes);
    mensaje = `Documento vencido hace ${diasAtraso} ${diasAtraso === 1 ? 'día' : 'días'}.`;
  } else if (diasRestantes < umbral) {
    nivel = NIVELES_SEMAFORO.AMARILLO;
    mensaje =
      diasRestantes === 0
        ? 'Documento vence hoy.'
        : `Documento próximo a vencer en ${diasRestantes} ${diasRestantes === 1 ? 'día' : 'días'}.`;
  } else {
    nivel = NIVELES_SEMAFORO.VERDE;
    mensaje = `Documento vigente (${diasRestantes} días restantes).`;
  }

  return {
    diasRestantes,
    estadoSemaforo: nivel.codigo,
    nivel,
    vigente: nivel.codigo === 'VERDE',
    proximoAVencer: nivel.codigo === 'AMARILLO',
    vencido: nivel.codigo === 'ROJO',
    requiereAccionInmediata: nivel.codigo !== 'VERDE',
    mensaje,
  };
}

/**
 * Clasifica un lote de documentos por semáforo, los ordena por urgencia (ROJO -> AMARILLO -> VERDE
 * y dentro de cada nivel por fecha más próxima) y calcula indicadores consolidados de flota.
 *
 * @param {Array<object>} documentos
 * @param {object} [opciones]
 * @returns {{
 *   ordenados: Array<object>,
 *   grupos: { ROJO: Array<object>, AMARILLO: Array<object>, VERDE: Array<object> },
 *   resumen: {
 *     total: number,
 *     rojos: number,
 *     amarillos: number,
 *     verdes: number,
 *     porcentajeCumplimiento: number,
 *     costeRenovacionPendiente: number
 *   }
 * }}
 */
export function clasificarLoteDocumentos(
  documentos,
  { fechaReferencia = new Date(), umbralAmarilloDias = UMBRAL_PROXIMO_DIAS_DEFECTO, flags } = {}
) {
  verificarFlagMotorSemaforo(flags);
  if (!Array.isArray(documentos)) {
    throw new TypeError('documentos debe ser un array.');
  }

  const enriquecidos = documentos.map((doc) => {
    const evaluacion = evaluarEstadoSemaforo(doc.fecha_vencimiento, {
      fechaReferencia,
      umbralAmarilloDias,
      flags,
    });
    return {
      ...doc,
      estado_semaforo_calculado: evaluacion.estadoSemaforo,
      dias_restantes: evaluacion.diasRestantes,
      nivel_semaforo: evaluacion.nivel,
      mensaje_semaforo: evaluacion.mensaje,
    };
  });

  enriquecidos.sort((a, b) => {
    if (a.nivel_semaforo.prioridad !== b.nivel_semaforo.prioridad) {
      return a.nivel_semaforo.prioridad - b.nivel_semaforo.prioridad;
    }
    return a.dias_restantes - b.dias_restantes;
  });

  const grupos = { ROJO: [], AMARILLO: [], VERDE: [] };
  let costePendiente = 0;

  for (const item of enriquecidos) {
    grupos[item.estado_semaforo_calculado].push(item);
    if (item.estado_semaforo_calculado !== 'VERDE') {
      costePendiente += Number(item.coste || 0);
    }
  }

  const total = enriquecidos.length;
  const alDia = grupos.VERDE.length + grupos.AMARILLO.length;
  const porcentajeCumplimiento = total > 0 ? Number(((alDia / total) * 100).toFixed(2)) : 100;

  return {
    ordenados: enriquecidos,
    grupos,
    resumen: {
      total,
      rojos: grupos.ROJO.length,
      amarillos: grupos.AMARILLO.length,
      verdes: grupos.VERDE.length,
      porcentajeCumplimiento,
      costeRenovacionPendiente: Number(costePendiente.toFixed(2)),
    },
  };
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

/**
 * Recalcula y sincroniza `estado_semaforo` en la tabla `documento` de SQLite para todos los
 * documentos activos según la fecha de referencia dada (útil al abrir la app cada día).
 *
 * @param {object} db
 * @param {object} [opciones]
 * @returns {Promise<{ evaluados: number, actualizados: number, cambios: Array<object> }>}
 */
export async function sincronizarSemaforosEnBaseDatos(
  db,
  { fechaReferencia = new Date(), umbralAmarilloDias = UMBRAL_PROXIMO_DIAS_DEFECTO, flags } = {}
) {
  verificarFlagMotorSemaforo(flags);

  const activos = await consultarDB(
    db,
    'SELECT id_documento, fecha_vencimiento, estado_semaforo FROM documento WHERE activo = 1;'
  );

  const cambios = [];
  for (const doc of activos) {
    const { estadoSemaforo, diasRestantes } = evaluarEstadoSemaforo(doc.fecha_vencimiento, {
      fechaReferencia,
      umbralAmarilloDias,
      flags,
    });

    if (doc.estado_semaforo !== estadoSemaforo) {
      await ejecutarDB(
        db,
        `UPDATE documento SET estado_semaforo = '${estadoSemaforo}' WHERE id_documento = ${Number(doc.id_documento)};`
      );
      cambios.push({
        id_documento: doc.id_documento,
        anterior: doc.estado_semaforo,
        nuevo: estadoSemaforo,
        diasRestantes,
      });
    }
  }

  return {
    evaluados: activos.length,
    actualizados: cambios.length,
    cambios,
  };
}
