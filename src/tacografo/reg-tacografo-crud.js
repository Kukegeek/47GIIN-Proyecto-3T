/**
 * Servicio CRUD 10 para la entidad `reg_tacografo` (Reglamento CE 561/2006)
 * Componente: M08-Tacografo-Taller; M04-Persistencia-SQLite | Tarea: TTTRUCKS-78 (Subtarea 2 de TTTRUCKS-76)
 *
 * Implementa el ciclo de vida completo sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: registro individual o por lotes de actividades (`CONDUCCION`, `PAUSA_45M`,
 *             `DESCANSO_DIARIO_11H`, `DESCANSO_DIARIO_9H`, `DESCANSO_SEMANAL`, etc.)
 *   - READ: listado filtrado, consulta de acumulados (tramo continuo, diario, semanal,
 *           bisemanal, extensiones 10h y descansos 9h usados) y consulta de infracciones
 *   - UPDATE: regularización justificada obligando `motivo_regularizacion` (ej. art. 12 CE 561/2006)
 *   - DELETE: borrado individual y borrado masivo de simulaciones por ruta o conductor
 *   - Wrappers auditados y protegidos por RBAC (`tacografo` en `rol_permiso` + `log_auditoria`)
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_78_CRUD_REG_TACOGRAFO`.
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-78 */
export const FEATURE_FLAG_TTTRUCKS_78 = Object.freeze({
  flag: 'FF_TTTRUCKS_78_CRUD_REG_TACOGRAFO',
  subtarea: 'TTTRUCKS-78',
  historia: 'TTTRUCKS-76',
  crud: 'CRUD-10',
  entidad: 'reg_tacografo',
  habilitadoPorDefecto: true,
});

/** Tipos de actividad reglamentaria soportados en `reg_tacografo.tipo_actividad` */
export const TIPOS_ACTIVIDAD_TACOGRAFO = Object.freeze([
  'CONDUCCION',
  'PAUSA_45M',
  'DESCANSO_DIARIO_11H',
  'DESCANSO_DIARIO_9H',
  'DESCANSO_SEMANAL',
  'OTROS_TRABAJOS',
  'DISPONIBILIDAD',
]);

const SEG_CONTINUA_MAX = 4.5 * 3600;
const SEG_DIARIA_NORMAL = 9 * 3600;
const SEG_DIARIA_EXTENDIDA = 10 * 3600;
const SEG_SEMANAL_MAX = 56 * 3600;
const SEG_BISEMANAL_MAX = 90 * 3600;

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-78 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagRegTacografoCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_78.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_78.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_78.flag} (TTTRUCKS-78) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

function numONull(val) {
  if (val === undefined || val === null || val === '') return 'NULL';
  const n = Number(val);
  if (!Number.isFinite(n)) throw new TypeError(`Valor numérico inválido: '${val}'.`);
  return String(Math.round(n));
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

async function ejecutarEnTransaccion(db, fn) {
  if (typeof db.transaccion === 'function') return db.transaccion(fn);
  await ejecutarDB(db, 'BEGIN TRANSACTION;');
  try {
    const res = await fn(db);
    await ejecutarDB(db, 'COMMIT;');
    return res;
  } catch (error) {
    try {
      await ejecutarDB(db, 'ROLLBACK;');
    } catch {
      // Ignorar si ya fue cerrada
    }
    throw error;
  }
}

function normalizarTipoActividad(tipo) {
  const norm = String(tipo || '').trim().toUpperCase();
  if (!TIPOS_ACTIVIDAD_TACOGRAFO.includes(norm)) {
    throw new RangeError(
      `tipo_actividad inválido: '${tipo}'. Válidos: ${TIPOS_ACTIVIDAD_TACOGRAFO.join(', ')}.`
    );
  }
  return norm;
}

function normalizarFechaUtc(valor, campo) {
  if (!valor) throw new Error(`El campo ${campo} es obligatorio.`);
  const d = valor instanceof Date ? valor : new Date(String(valor));
  if (Number.isNaN(d.getTime())) {
    throw new RangeError(`Fecha UTC inválida en ${campo}: '${valor}'.`);
  }
  return d.toISOString();
}

function resolverTiemposActividad(inicio_utc, fin_utc, duracion_segundos) {
  const inicioIso = normalizarFechaUtc(inicio_utc, 'inicio_utc');
  const inicioMs = new Date(inicioIso).getTime();

  let finIso = null;
  let durSeg = null;

  if (fin_utc != null && fin_utc !== '') {
    finIso = normalizarFechaUtc(fin_utc, 'fin_utc');
    const finMs = new Date(finIso).getTime();
    if (finMs < inicioMs) {
      throw new RangeError('fin_utc no puede ser anterior a inicio_utc.');
    }
    durSeg =
      duracion_segundos != null
        ? Math.max(0, Math.round(Number(duracion_segundos)))
        : Math.round((finMs - inicioMs) / 1000);
  } else if (duracion_segundos != null) {
    const d = Math.round(Number(duracion_segundos));
    if (!Number.isFinite(d) || d < 0) {
      throw new RangeError('duracion_segundos debe ser un entero >= 0.');
    }
    durSeg = d;
    finIso = new Date(inicioMs + d * 1000).toISOString();
  }

  return { inicioIso, finIso, durSeg };
}

/**
 * Calcula el lunes 00:00:00.000Z de la semana ISO-8601 a la que pertenece una fecha UTC.
 */
function inicioSemanaLunesUtc(fechaIso) {
  const d = new Date(fechaIso);
  const diaSemana = d.getUTCDay(); // 0=Dom, 1=Lun..6=Sab
  const diffALunes = diaSemana === 0 ? -6 : 1 - diaSemana;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diffALunes, 0, 0, 0, 0));
}

/**
 * CRUD 10: CREATE - Inserta un registro de actividad en `reg_tacografo` (conducción, pausa 45m,
 * descanso diario 11h/9h, descanso semanal, etc.).
 *
 * @param {object} db
 * @param {object} datos
 * @param {object} [opciones]
 * @returns {Promise<object>} Registro creado
 */
export async function crearRegistroTacografo(db, datos, opciones = {}) {
  verificarFlagRegTacografoCrud(opciones.flags);

  const {
    id_usuario,
    id_ruta = null,
    tipo_actividad,
    inicio_utc,
    fin_utc = null,
    duracion_segundos = null,
    acumulado_conduccion_seg = null,
    alerta_infraccion = null,
    motivo_regularizacion = null,
  } = datos || {};

  const idUsuarioNum = Number(id_usuario);
  if (!Number.isInteger(idUsuarioNum) || idUsuarioNum <= 0) {
    throw new Error('id_usuario es obligatorio y debe ser un entero positivo.');
  }

  const tipoNorm = normalizarTipoActividad(tipo_actividad);
  const { inicioIso, finIso, durSeg } = resolverTiemposActividad(inicio_utc, fin_utc, duracion_segundos);

  const acumulado =
    acumulado_conduccion_seg != null
      ? Math.max(0, Math.round(Number(acumulado_conduccion_seg)))
      : tipoNorm === 'CONDUCCION' && durSeg != null
        ? durSeg
        : 0;

  let alerta = alerta_infraccion != null ? String(alerta_infraccion).trim() || null : null;
  if (!alerta) {
    if (tipoNorm === 'CONDUCCION' && acumulado > SEG_CONTINUA_MAX) {
      alerta = 'EXCESO_CONDUCCION_CONTINUA_4H30';
    } else if (tipoNorm === 'PAUSA_45M' && durSeg != null && durSeg < 2700) {
      alerta = 'PAUSA_INSUFICIENTE_45M';
    } else if (tipoNorm === 'DESCANSO_DIARIO_11H' && durSeg != null && durSeg < 39600) {
      alerta = 'DESCANSO_DIARIO_INSUFICIENTE';
    } else if (tipoNorm === 'DESCANSO_DIARIO_9H' && durSeg != null && durSeg < 32400) {
      alerta = 'DESCANSO_DIARIO_INSUFICIENTE';
    }
  }

  const sql = `
    INSERT INTO reg_tacografo (
      id_usuario, id_ruta, tipo_actividad, inicio_utc, fin_utc,
      duracion_segundos, acumulado_conduccion_seg, alerta_infraccion, motivo_regularizacion
    ) VALUES (
      ${idUsuarioNum},
      ${numONull(id_ruta)},
      ${esc(tipoNorm)},
      ${esc(inicioIso)},
      ${esc(finIso)},
      ${numONull(durSeg)},
      ${acumulado},
      ${esc(alerta)},
      ${esc(motivo_regularizacion != null ? String(motivo_regularizacion).trim() : null)}
    );
  `.trim();

  await ejecutarDB(db, sql);
  const rows = await consultarDB(db, 'SELECT last_insert_rowid() AS id_tacografo;');
  return obtenerRegistroTacografoPorId(db, rows[0]?.id_tacografo, { flags: opciones.flags });
}

/**
 * CRUD 10: CREATE (Lote atómico) - Inserta todos los bloques de una simulación/planificación
 * de ruta en `reg_tacografo` dentro de una única transacción.
 *
 * @param {object} db
 * @param {Array<object>} registros
 * @param {object} [opciones]
 * @param {number|null} [opciones.reemplazarIdRuta=null] - Si se indica, purga bloques previos de esa ruta antes de insertar
 * @returns {Promise<Array<object>>}
 */
export async function crearLoteRegistrosTacografo(db, registros, opciones = {}) {
  verificarFlagRegTacografoCrud(opciones.flags);
  if (!Array.isArray(registros)) {
    throw new TypeError('registros debe ser un array.');
  }

  const ids = await ejecutarEnTransaccion(db, async (tx) => {
    if (opciones.reemplazarIdRuta != null) {
      await ejecutarDB(
        tx,
        `DELETE FROM reg_tacografo WHERE id_ruta = ${Number(opciones.reemplazarIdRuta)};`
      );
    }

    const insertados = [];
    for (const reg of registros) {
      const creado = await crearRegistroTacografo(tx, reg, { flags: opciones.flags });
      insertados.push(creado);
    }
    return insertados;
  });

  return ids;
}

/**
 * CRUD 10: READ - Obtiene un registro individual de `reg_tacografo` por su `id_tacografo`.
 */
export async function obtenerRegistroTacografoPorId(db, id_tacografo, { flags } = {}) {
  verificarFlagRegTacografoCrud(flags);
  if (!id_tacografo) return null;

  const filas = await consultarDB(
    db,
    `
      SELECT t.*, u.nombre AS conductor_nombre, r.nombre_ruta
      FROM reg_tacografo t
      LEFT JOIN usuario u ON u.id_usuario = t.id_usuario
      LEFT JOIN ruta r ON r.id_ruta = t.id_ruta
      WHERE t.id_tacografo = ?;
    `.trim(),
    [Number(id_tacografo)]
  );
  return filas[0] || null;
}

/**
 * CRUD 10: READ - Lista registros de tacógrafo con filtros por conductor, ruta, tipo, fechas o infracciones.
 */
export async function listarRegistrosTacografo(db, filtros = {}) {
  verificarFlagRegTacografoCrud(filtros.flags);

  const where = [];
  const params = [];

  if (filtros.id_usuario != null) {
    where.push('t.id_usuario = ?');
    params.push(Number(filtros.id_usuario));
  }
  if (filtros.id_ruta != null) {
    where.push('t.id_ruta = ?');
    params.push(Number(filtros.id_ruta));
  }
  if (filtros.tipo_actividad) {
    where.push('t.tipo_actividad = ?');
    params.push(normalizarTipoActividad(filtros.tipo_actividad));
  }
  if (filtros.fechaDesde) {
    where.push('t.inicio_utc >= ?');
    params.push(normalizarFechaUtc(filtros.fechaDesde, 'fechaDesde'));
  }
  if (filtros.fechaHasta) {
    where.push('t.inicio_utc <= ?');
    params.push(normalizarFechaUtc(filtros.fechaHasta, 'fechaHasta'));
  }
  if (filtros.soloInfracciones) {
    where.push("t.alerta_infraccion IS NOT NULL AND trim(t.alerta_infraccion) != ''");
  }

  const direccion = String(filtros.orden || 'ASC').toUpperCase() === 'DESC' ? 'DESC' : 'ASC';

  return consultarDB(
    db,
    `
      SELECT t.*, u.nombre AS conductor_nombre, r.nombre_ruta
      FROM reg_tacografo t
      LEFT JOIN usuario u ON u.id_usuario = t.id_usuario
      LEFT JOIN ruta r ON r.id_ruta = t.id_ruta
      ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY t.inicio_utc ${direccion}, t.id_tacografo ${direccion};
    `.trim(),
    params
  );
}

/**
 * CRUD 10: READ - Consulta las infracciones registradas (con o sin regularización).
 */
export async function consultarInfraccionesTacografo(db, filtros = {}) {
  verificarFlagRegTacografoCrud(filtros.flags);
  const todas = await listarRegistrosTacografo(db, {
    ...filtros,
    soloInfracciones: true,
    orden: filtros.orden || 'DESC',
  });

  if (filtros.soloSinRegularizar) {
    return todas.filter((r) => !r.motivo_regularizacion);
  }
  return todas;
}

/**
 * CRUD 10: READ - Calcula los acumulados de conducción del conductor a partir de `reg_tacografo`:
 *   - Conducción continua actual (desde última pausa >= 45m o descanso diario)
 *   - Conducción diaria de la jornada actual (desde último descanso diario >= 9h/11h)
 *   - Conducción semanal (semana ISO lunes-domingo de `fechaReferenciaUtc`)
 *   - Conducción bisemanal (semana actual + semana inmediatamente anterior)
 *   - Extensiones de 10h consumidas esta semana y descansos reducidos de 9h consumidos esta semana
 *   - Tiempos disponibles restantes e infracciones activas
 *
 * @param {object} db
 * @param {number} id_usuario
 * @param {object} [opciones]
 * @param {string|Date} [opciones.fechaReferenciaUtc=new Date()]
 * @param {boolean} [opciones.permiteConduccion10h=true]
 * @param {boolean} [opciones.permiteDescansoReducido9h=false]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<object>}
 */
export async function consultarAcumuladosConductor(
  db,
  id_usuario,
  {
    fechaReferenciaUtc = new Date(),
    permiteConduccion10h = true,
    permiteDescansoReducido9h = false,
    flags,
  } = {}
) {
  verificarFlagRegTacografoCrud(flags);

  const refIso = normalizarFechaUtc(fechaReferenciaUtc, 'fechaReferenciaUtc');
  const inicioSemanaActual = inicioSemanaLunesUtc(refIso);
  const inicioSemanaAnterior = new Date(inicioSemanaActual.getTime() - 7 * 24 * 3600 * 1000);

  const registros = await listarRegistrosTacografo(db, {
    id_usuario,
    fechaDesde: inicioSemanaAnterior.toISOString(),
    fechaHasta: refIso,
    orden: 'ASC',
    flags,
  });

  const inicioSemanaActualMs = inicioSemanaActual.getTime();
  let conduccionContinuaUsadaSeg = 0;
  let conduccionDiariaUsadaSeg = 0;
  let conduccionSemanalUsadaSeg = 0;
  let conduccionBisemanalUsadaSeg = 0;
  let extensiones10hUsadasSemana = 0;
  let descansosReducidos9hUsadosSemana = 0;
  const infracciones = [];

  // Seguimiento por jornada dentro de la semana actual para contar cuántas jornadas superaron 9h
  let acumuladoJornadaSemana = 0;
  let jornadaActualContoExtension = false;

  for (const reg of registros) {
    const dur = Number(reg.duracion_segundos ?? 0);
    const inicioMs = new Date(reg.inicio_utc).getTime();
    const enSemanaActual = inicioMs >= inicioSemanaActualMs;

    if (reg.alerta_infraccion) {
      infracciones.push(reg);
    }

    if (reg.tipo_actividad === 'CONDUCCION') {
      conduccionContinuaUsadaSeg += dur;
      conduccionDiariaUsadaSeg += dur;
      conduccionBisemanalUsadaSeg += dur;
      if (enSemanaActual) {
        conduccionSemanalUsadaSeg += dur;
        acumuladoJornadaSemana += dur;
        if (acumuladoJornadaSemana > SEG_DIARIA_NORMAL && !jornadaActualContoExtension) {
          extensiones10hUsadasSemana += 1;
          jornadaActualContoExtension = true;
        }
      }
    } else if (reg.tipo_actividad === 'PAUSA_45M' && dur >= 2700) {
      conduccionContinuaUsadaSeg = 0;
    } else if (
      (reg.tipo_actividad === 'DESCANSO_DIARIO_11H' && dur >= 39600) ||
      (reg.tipo_actividad === 'DESCANSO_SEMANAL' && dur >= 86400)
    ) {
      conduccionContinuaUsadaSeg = 0;
      conduccionDiariaUsadaSeg = 0;
      acumuladoJornadaSemana = 0;
      jornadaActualContoExtension = false;
    } else if (reg.tipo_actividad === 'DESCANSO_DIARIO_9H' && dur >= 32400) {
      conduccionContinuaUsadaSeg = 0;
      conduccionDiariaUsadaSeg = 0;
      acumuladoJornadaSemana = 0;
      jornadaActualContoExtension = false;
      if (enSemanaActual) {
        descansosReducidos9hUsadosSemana += 1;
      }
    }
  }

  const extensiones10hDisponibles = Math.max(0, 2 - extensiones10hUsadasSemana);
  const descansosReducidos9hDisponibles = Math.max(0, 3 - descansosReducidos9hUsadosSemana);
  const limiteDiarioActualSeg =
    permiteConduccion10h && (extensiones10hDisponibles > 0 || jornadaActualContoExtension)
      ? SEG_DIARIA_EXTENDIDA
      : SEG_DIARIA_NORMAL;

  return {
    id_usuario: Number(id_usuario),
    fechaReferenciaUtc: refIso,
    inicioSemanaUtc: inicioSemanaActual.toISOString(),
    totalRegistrosAnalizados: registros.length,
    conduccionContinuaUsadaSeg,
    conduccionDiariaUsadaSeg,
    conduccionSemanalUsadaSeg,
    conduccionBisemanalUsadaSeg,
    tramoRestanteSeg: Math.max(0, SEG_CONTINUA_MAX - conduccionContinuaUsadaSeg),
    diariaRestanteSeg: Math.max(0, limiteDiarioActualSeg - conduccionDiariaUsadaSeg),
    semanalRestanteSeg: Math.max(0, SEG_SEMANAL_MAX - conduccionSemanalUsadaSeg),
    bisemanalRestanteSeg: Math.max(0, SEG_BISEMANAL_MAX - conduccionBisemanalUsadaSeg),
    limiteDiarioActualSeg,
    permiteConduccion10h: Boolean(permiteConduccion10h),
    extensiones10hUsadasSemana,
    extensiones10hDisponibles,
    permiteDescansoReducido9h: Boolean(permiteDescansoReducido9h),
    descansosReducidos9hUsadosSemana,
    descansosReducidos9hDisponibles,
    totalInfracciones: infracciones.length,
    infracciones,
  };
}

/**
 * CRUD 10: UPDATE - Regularización justificada de un registro de tacógrafo.
 * Exige obligatoriamente un `motivo_regularizacion` no vacío para trazabilidad legal (art. 12 CE 561/2006).
 *
 * @param {object} db
 * @param {number} id_tacografo
 * @param {object} cambios
 * @param {string} cambios.motivo_regularizacion - Justificación obligatoria
 * @param {object} [opciones]
 * @returns {Promise<object>} Registro regularizado
 */
export async function regularizarRegistroTacografo(db, id_tacografo, cambios = {}, opciones = {}) {
  verificarFlagRegTacografoCrud(opciones.flags);

  const actual = await obtenerRegistroTacografoPorId(db, id_tacografo, { flags: opciones.flags });
  if (!actual) {
    throw new Error(`Registro reg_tacografo con ID ${id_tacografo} no encontrado.`);
  }

  const motivo = String(cambios.motivo_regularizacion ?? '').trim();
  if (motivo.length < 5) {
    throw new Error(
      'La regularización de un registro de tacógrafo exige un motivo_regularizacion justificado (mínimo 5 caracteres).'
    );
  }

  const clauses = [`motivo_regularizacion = ${esc(motivo)}`];

  if (cambios.tipo_actividad !== undefined) {
    clauses.push(`tipo_actividad = ${esc(normalizarTipoActividad(cambios.tipo_actividad))}`);
  }

  if (cambios.inicio_utc !== undefined || cambios.fin_utc !== undefined || cambios.duracion_segundos !== undefined) {
    const { inicioIso, finIso, durSeg } = resolverTiemposActividad(
      cambios.inicio_utc ?? actual.inicio_utc,
      cambios.fin_utc !== undefined ? cambios.fin_utc : actual.fin_utc,
      cambios.duracion_segundos !== undefined ? cambios.duracion_segundos : actual.duracion_segundos
    );
    clauses.push(
      `inicio_utc = ${esc(inicioIso)}`,
      `fin_utc = ${esc(finIso)}`,
      `duracion_segundos = ${numONull(durSeg)}`
    );
  }

  if (cambios.acumulado_conduccion_seg !== undefined) {
    const acum = Math.max(0, Math.round(Number(cambios.acumulado_conduccion_seg)));
    clauses.push(`acumulado_conduccion_seg = ${acum}`);
  }

  if (cambios.alerta_infraccion !== undefined) {
    const alertaNorm =
      cambios.alerta_infraccion == null || String(cambios.alerta_infraccion).trim() === ''
        ? null
        : String(cambios.alerta_infraccion).trim();
    clauses.push(`alerta_infraccion = ${esc(alertaNorm)}`);
  }

  await ejecutarDB(
    db,
    `UPDATE reg_tacografo SET ${clauses.join(', ')} WHERE id_tacografo = ${Number(id_tacografo)};`
  );

  return obtenerRegistroTacografoPorId(db, id_tacografo, { flags: opciones.flags });
}

/**
 * CRUD 10: DELETE - Elimina un registro concreto de simulación en `reg_tacografo`.
 */
export async function eliminarRegistroTacografo(db, id_tacografo, { flags } = {}) {
  verificarFlagRegTacografoCrud(flags);
  const actual = await obtenerRegistroTacografoPorId(db, id_tacografo, { flags });
  if (!actual) {
    throw new Error(`Registro reg_tacografo con ID ${id_tacografo} no encontrado.`);
  }
  await ejecutarDB(db, `DELETE FROM reg_tacografo WHERE id_tacografo = ${Number(id_tacografo)};`);
  return {
    eliminado: true,
    id_tacografo: Number(id_tacografo),
    registroAnterior: actual,
  };
}

/**
 * CRUD 10: DELETE (Simulaciones) - Elimina los registros de simulación de tacógrafo asociados
 * a una ruta (`id_ruta`) o a un conductor (`id_usuario`, opcionalmente filtrando por `soloConRuta`).
 *
 * @param {object} db
 * @param {object} filtros
 * @param {number} [filtros.id_ruta]
 * @param {number} [filtros.id_usuario]
 * @param {Record<string, boolean>} [filtros.flags]
 * @returns {Promise<{ eliminados: number }>}
 */
export async function eliminarSimulacionesTacografo(db, filtros = {}) {
  verificarFlagRegTacografoCrud(filtros.flags);

  const where = [];
  const params = [];
  const whereSql = [];

  if (filtros.id_ruta != null) {
    where.push('id_ruta = ?');
    params.push(Number(filtros.id_ruta));
    whereSql.push(`id_ruta = ${Number(filtros.id_ruta)}`);
  }

  if (filtros.id_usuario != null) {
    where.push('id_usuario = ?');
    params.push(Number(filtros.id_usuario));
    whereSql.push(`id_usuario = ${Number(filtros.id_usuario)}`);
  }

  if (where.length === 0) {
    throw new Error('Debe especificar id_ruta o id_usuario para borrar simulaciones de tacógrafo.');
  }

  const conteo = await consultarDB(
    db,
    `SELECT COUNT(*) AS total FROM reg_tacografo WHERE ${where.join(' AND ')};`,
    params
  );
  const eliminados = Number(conteo[0]?.total ?? 0);

  if (eliminados > 0) {
    await ejecutarDB(db, `DELETE FROM reg_tacografo WHERE ${whereSql.join(' AND ')};`);
  }

  return { eliminados };
}

async function verificarPermisoTacografo(db, sesion, accion) {
  if (!sesion || !sesion.id_usuario || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Sesión autenticada requerida para gestionar tacógrafo.');
  }
  const permitido = await tienePermiso(db, sesion.rol, 'tacografo', accion);
  if (!permitido) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "tacografo".`
    );
  }
}

/** CRUD 10: CREATE auditado y protegido por RBAC (`tacografo:crear`) */
export async function crearRegistroTacografoAuditado(db, sesion, datos, opciones = {}) {
  await verificarPermisoTacografo(db, sesion, 'crear');
  const nuevo = await crearRegistroTacografo(
    db,
    { ...datos, id_usuario: datos?.id_usuario ?? sesion.id_usuario },
    opciones
  );
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'INSERT', entidad: 'reg_tacografo', id_registro: nuevo.id_tacografo, anterior: null, nuevo },
    sesion
  );
  return nuevo;
}

/** CRUD 10: UPDATE (Regularización) auditado y protegido por RBAC (`tacografo:actualizar`) */
export async function regularizarRegistroTacografoAuditado(db, sesion, id_tacografo, cambios, opciones = {}) {
  await verificarPermisoTacografo(db, sesion, 'actualizar');
  const anterior = await obtenerRegistroTacografoPorId(db, id_tacografo, { flags: opciones.flags });
  if (!anterior) {
    throw new Error(`Registro reg_tacografo con ID ${id_tacografo} no encontrado.`);
  }
  const nuevo = await regularizarRegistroTacografo(db, id_tacografo, cambios, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'reg_tacografo', id_registro: id_tacografo, anterior, nuevo },
    sesion
  );
  return nuevo;
}

/** CRUD 10: DELETE (Simulaciones) auditado y protegido por RBAC (`tacografo:eliminar`) */
export async function eliminarSimulacionesTacografoAuditado(db, sesion, filtros = {}) {
  await verificarPermisoTacografo(db, sesion, 'eliminar');
  const resultado = await eliminarSimulacionesTacografo(db, filtros);
  await InterceptorAuditoria.registrarMutacion(
    db,
    {
      accion: 'DELETE',
      entidad: 'reg_tacografo',
      id_registro: filtros.id_ruta ? `ruta:${filtros.id_ruta}` : `usuario:${filtros.id_usuario}`,
      anterior: { filtros },
      nuevo: resultado,
    },
    sesion
  );
  return resultado;
}
