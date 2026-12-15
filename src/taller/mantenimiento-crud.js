/**
 * Servicio CRUD 09 para la entidad `mantenimiento` (Mantenimiento Preventivo y Taller)
 * Componente: M08-Tacografo-Taller; M04-Persistencia-SQLite | Tarea: TTTRUCKS-81 (Subtarea 1 de TTTRUCKS-80)
 *
 * Implementa el ciclo de vida completo sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: planificación de revisiones preventivas u órdenes de taller por fecha límite
 *             y/o umbral de kilometraje vinculadas a un vehículo activo en `vehiculo`
 *   - READ: consulta individual, listado filtrado e historial cronológico completo por vehículo
 *   - UPDATE: modificación de programación (fecha/km), tipo, descripción, estado, coste y piezas
 *   - DELETE: cancelación / baja lógica (`activo = 0`, `estado = 'CANCELADO'`) preservando historial
 *   - Wrappers auditados con protección RBAC sobre el módulo `mantenimiento` y `log_auditoria`
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_81_CRUD_MANTENIMIENTO`.
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-81 */
export const FEATURE_FLAG_TTTRUCKS_81 = Object.freeze({
  flag: 'FF_TTTRUCKS_81_CRUD_MANTENIMIENTO',
  subtarea: 'TTTRUCKS-81',
  historia: 'TTTRUCKS-80',
  crud: 'CRUD-09',
  entidad: 'mantenimiento',
  componente: 'M08-Tacografo-Taller;M04-Persistencia-SQLite',
  habilitadoPorDefecto: true,
});

/** Tipos canónicos de intervención de mantenimiento / taller */
export const TIPOS_MANTENIMIENTO = Object.freeze([
  'PREVENTIVO',
  'CORRECTIVO',
  'ACEITE_FILTROS',
  'NEUMATICOS',
  'FRENOS',
  'ITV_PREVIA',
  'TACOGRAFO_REVISION',
  'OTRO',
]);

/** Estados operativos permitidos para una orden en `mantenimiento` */
export const ESTADOS_MANTENIMIENTO = Object.freeze([
  'PROGRAMADO',
  'EN_TALLER',
  'COMPLETADO',
  'CANCELADO',
]);

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-81 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagMantenimientoCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_81.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_81.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_81.flag} (TTTRUCKS-81) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

function numONull(val, campo, { permitirNegativo = false } = {}) {
  if (val === undefined || val === null || val === '') return 'NULL';
  const n = Number(val);
  if (!Number.isFinite(n)) {
    throw new TypeError(`Valor numérico inválido en ${campo}: '${val}'.`);
  }
  if (!permitirNegativo && n < 0) {
    throw new RangeError(`El campo ${campo} no puede ser negativo.`);
  }
  return String(Number(n.toFixed(2)));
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

function normalizarTipo(tipo) {
  const norm = String(tipo || '').trim().toUpperCase();
  if (!TIPOS_MANTENIMIENTO.includes(norm)) {
    throw new RangeError(
      `tipo de mantenimiento inválido: '${tipo}'. Válidos: ${TIPOS_MANTENIMIENTO.join(', ')}.`
    );
  }
  return norm;
}

function normalizarEstado(estado) {
  const norm = String(estado || '').trim().toUpperCase();
  if (!ESTADOS_MANTENIMIENTO.includes(norm)) {
    throw new RangeError(
      `estado de mantenimiento inválido: '${estado}'. Válidos: ${ESTADOS_MANTENIMIENTO.join(', ')}.`
    );
  }
  return norm;
}

function normalizarFechaIso(valor, campo) {
  if (valor === undefined || valor === null || valor === '') return null;
  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) {
      throw new RangeError(`Fecha inválida en ${campo}.`);
    }
    return valor.toISOString().slice(0, 10);
  }
  const str = String(valor).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const d = new Date(`${str}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== str) {
      throw new RangeError(`Fecha calendario inválida en ${campo}: '${valor}'.`);
    }
    return str;
  }
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) {
    throw new RangeError(`Formato de fecha inválido en ${campo}: '${valor}'.`);
  }
  return d.toISOString();
}

function serializarPiezas(piezas) {
  if (piezas === undefined || piezas === null || piezas === '') return null;
  if (Array.isArray(piezas)) return JSON.stringify(piezas);
  if (typeof piezas === 'object') return JSON.stringify(piezas);
  return String(piezas).trim();
}

function hidratarMantenimiento(fila) {
  if (!fila) return null;
  let piezasParsed = null;
  if (typeof fila.piezas_reemplazadas === 'string' && fila.piezas_reemplazadas.trim().startsWith('[')) {
    try {
      piezasParsed = JSON.parse(fila.piezas_reemplazadas);
    } catch {
      piezasParsed = null;
    }
  }
  return {
    ...fila,
    piezas_lista: piezasParsed,
  };
}

/**
 * CRUD 09: CREATE — Planifica una orden de mantenimiento preventivo o de taller para un vehículo.
 * Exige al menos `km_programado` o `fecha_programada` para garantizar trazabilidad preventiva.
 *
 * @param {object} db
 * @param {object} datos
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function crearMantenimiento(db, datos, opciones = {}) {
  verificarFlagMantenimientoCrud(opciones.flags);

  const {
    id_vehiculo,
    tipo = 'PREVENTIVO',
    descripcion,
    km_programado = null,
    fecha_programada = null,
    fecha_ejecucion = null,
    coste = 0.0,
    piezas_reemplazadas = null,
    proximo_km = null,
    estado = 'PROGRAMADO',
    marcarVehiculoEnTaller = false,
  } = datos || {};

  const idVeh = Number(id_vehiculo);
  if (!Number.isInteger(idVeh) || idVeh <= 0) {
    throw new RangeError('id_vehiculo debe ser un entero positivo.');
  }
  if (typeof descripcion !== 'string' || !descripcion.trim()) {
    throw new Error('La descripción de la orden de mantenimiento es obligatoria.');
  }

  const tipoNorm = normalizarTipo(tipo);
  const estadoNorm = normalizarEstado(estado);
  const fechaProgNorm = normalizarFechaIso(fecha_programada, 'fecha_programada');
  const fechaEjecNorm = normalizarFechaIso(fecha_ejecucion, 'fecha_ejecucion');

  if (km_programado == null && fechaProgNorm == null) {
    throw new Error(
      'Debe indicar al menos un criterio de planificación: km_programado o fecha_programada.'
    );
  }

  const kmProgSql = numONull(km_programado, 'km_programado');
  const proximoKmSql = numONull(proximo_km, 'proximo_km');
  const costeSql = numONull(coste ?? 0, 'coste');
  const piezasStr = serializarPiezas(piezas_reemplazadas);

  const [vehiculo] = await consultarDB(
    db,
    `SELECT id_vehiculo, matricula, km_actuales, estado, activo FROM vehiculo WHERE id_vehiculo = ${idVeh};`
  );
  if (!vehiculo) {
    throw new Error(`El vehículo ${idVeh} no existe en la flota.`);
  }
  if (!vehiculo.activo) {
    throw new Error(`El vehículo ${vehiculo.matricula} (id=${idVeh}) está inactivo.`);
  }

  await ejecutarDB(
    db,
    `INSERT INTO mantenimiento (
      id_vehiculo, tipo, descripcion, km_programado, fecha_programada,
      fecha_ejecucion, coste, piezas_reemplazadas, proximo_km, estado, activo
    ) VALUES (
      ${idVeh}, ${esc(tipoNorm)}, ${esc(descripcion.trim())}, ${kmProgSql}, ${esc(fechaProgNorm)},
      ${esc(fechaEjecNorm)}, ${costeSql}, ${esc(piezasStr)}, ${proximoKmSql}, ${esc(estadoNorm)}, 1
    );`
  );

  if (estadoNorm === 'EN_TALLER' && marcarVehiculoEnTaller) {
    await ejecutarDB(
      db,
      `UPDATE vehiculo SET estado = 'TALLER' WHERE id_vehiculo = ${idVeh} AND activo = 1;`
    );
  }

  const [creado] = await consultarDB(
    db,
    'SELECT * FROM mantenimiento ORDER BY id_mantenimiento DESC LIMIT 1;'
  );
  return hidratarMantenimiento(creado);
}

/**
 * CRUD 09: READ — Obtiene una orden de mantenimiento por su identificador.
 *
 * @param {object} db
 * @param {number} idMantenimiento
 * @param {object} [opciones]
 * @returns {Promise<object|null>}
 */
export async function obtenerMantenimientoPorId(db, idMantenimiento, opciones = {}) {
  verificarFlagMantenimientoCrud(opciones.flags);
  const id = Number(idMantenimiento);
  if (!Number.isInteger(id) || id <= 0) {
    throw new RangeError('id_mantenimiento debe ser un entero positivo.');
  }
  const filas = await consultarDB(
    db,
    `SELECT * FROM mantenimiento WHERE id_mantenimiento = ${id};`
  );
  return hidratarMantenimiento(filas[0] || null);
}

/**
 * CRUD 09: READ — Lista órdenes de mantenimiento con filtros combinables.
 *
 * @param {object} db
 * @param {object} [filtros]
 * @param {object} [opciones]
 * @returns {Promise<object[]>}
 */
export async function listarMantenimientos(db, filtros = {}, opciones = {}) {
  verificarFlagMantenimientoCrud(opciones.flags);
  const condiciones = [];

  if (filtros.id_vehiculo != null) {
    const idVeh = Number(filtros.id_vehiculo);
    if (!Number.isInteger(idVeh) || idVeh <= 0) {
      throw new RangeError('id_vehiculo de filtro debe ser un entero positivo.');
    }
    condiciones.push(`m.id_vehiculo = ${idVeh}`);
  }
  if (filtros.tipo) {
    condiciones.push(`m.tipo = ${esc(normalizarTipo(filtros.tipo))}`);
  }
  if (filtros.estado) {
    condiciones.push(`m.estado = ${esc(normalizarEstado(filtros.estado))}`);
  }
  if (filtros.soloActivos !== false) {
    condiciones.push('m.activo = 1');
  }
  if (filtros.fechaDesde) {
    const fd = normalizarFechaIso(filtros.fechaDesde, 'fechaDesde');
    condiciones.push(`COALESCE(m.fecha_programada, m.fecha_ejecucion) >= ${esc(fd)}`);
  }
  if (filtros.fechaHasta) {
    const fh = normalizarFechaIso(filtros.fechaHasta, 'fechaHasta');
    condiciones.push(`COALESCE(m.fecha_programada, m.fecha_ejecucion) <= ${esc(fh)}`);
  }

  const where = condiciones.length > 0 ? `WHERE ${condiciones.join(' AND ')}` : '';
  const filas = await consultarDB(
    db,
    `SELECT m.*, v.matricula AS vehiculo_matricula, v.marca AS vehiculo_marca,
            v.modelo AS vehiculo_modelo, v.km_actuales AS vehiculo_km_actuales
     FROM mantenimiento m
     JOIN vehiculo v ON v.id_vehiculo = m.id_vehiculo
     ${where}
     ORDER BY COALESCE(m.fecha_ejecucion, m.fecha_programada, '') DESC, m.id_mantenimiento DESC;`
  );
  return filas.map(hidratarMantenimiento);
}

/**
 * CRUD 09: READ — Consulta el historial completo de mantenimiento y resumen operativo de un vehículo.
 *
 * @param {object} db
 * @param {number} idVehiculo
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function consultarHistorialVehiculo(db, idVehiculo, opciones = {}) {
  verificarFlagMantenimientoCrud(opciones.flags);
  const idVeh = Number(idVehiculo);
  if (!Number.isInteger(idVeh) || idVeh <= 0) {
    throw new RangeError('id_vehiculo debe ser un entero positivo.');
  }

  const [vehiculo] = await consultarDB(
    db,
    `SELECT id_vehiculo, matricula, marca, modelo, km_actuales, estado, activo
     FROM vehiculo WHERE id_vehiculo = ${idVeh};`
  );
  if (!vehiculo) {
    throw new Error(`El vehículo ${idVeh} no existe.`);
  }

  const ordenes = await listarMantenimientos(
    db,
    { id_vehiculo: idVeh, soloActivos: opciones.incluirInactivos ? false : true },
    opciones
  );

  let costeTotal = 0;
  const contadores = {
    PROGRAMADO: 0,
    EN_TALLER: 0,
    COMPLETADO: 0,
    CANCELADO: 0,
  };

  let proximaPorKm = null;
  let proximaPorFecha = null;

  for (const o of ordenes) {
    if (contadores[o.estado] !== undefined) contadores[o.estado] += 1;
    if (o.estado === 'COMPLETADO' && Number.isFinite(Number(o.coste))) {
      costeTotal += Number(o.coste);
    }
    if (o.activo && (o.estado === 'PROGRAMADO' || o.estado === 'EN_TALLER')) {
      if (o.km_programado != null) {
        if (!proximaPorKm || Number(o.km_programado) < Number(proximaPorKm.km_programado)) {
          proximaPorKm = o;
        }
      }
      if (o.fecha_programada != null) {
        if (!proximaPorFecha || String(o.fecha_programada) < String(proximaPorFecha.fecha_programada)) {
          proximaPorFecha = o;
        }
      }
    }
  }

  return {
    vehiculo,
    totalOrdenes: ordenes.length,
    contadores,
    costeAcumulado: Number(costeTotal.toFixed(2)),
    proximaPorKm,
    proximaPorFecha,
    ordenes,
  };
}

/**
 * CRUD 09: UPDATE — Actualiza una orden de mantenimiento existente.
 *
 * @param {object} db
 * @param {number} idMantenimiento
 * @param {object} cambios
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function actualizarMantenimiento(db, idMantenimiento, cambios, opciones = {}) {
  verificarFlagMantenimientoCrud(opciones.flags);
  const existente = await obtenerMantenimientoPorId(db, idMantenimiento, opciones);
  if (!existente) {
    throw new Error(`La orden de mantenimiento ${idMantenimiento} no existe.`);
  }

  const sets = [];
  let nuevoEstado = existente.estado;

  if (cambios.tipo !== undefined) {
    sets.push(`tipo = ${esc(normalizarTipo(cambios.tipo))}`);
  }
  if (cambios.descripcion !== undefined) {
    if (typeof cambios.descripcion !== 'string' || !cambios.descripcion.trim()) {
      throw new Error('La descripción no puede quedar vacía.');
    }
    sets.push(`descripcion = ${esc(cambios.descripcion.trim())}`);
  }
  if (cambios.km_programado !== undefined) {
    sets.push(`km_programado = ${numONull(cambios.km_programado, 'km_programado')}`);
  }
  if (cambios.fecha_programada !== undefined) {
    sets.push(`fecha_programada = ${esc(normalizarFechaIso(cambios.fecha_programada, 'fecha_programada'))}`);
  }
  if (cambios.fecha_ejecucion !== undefined) {
    sets.push(`fecha_ejecucion = ${esc(normalizarFechaIso(cambios.fecha_ejecucion, 'fecha_ejecucion'))}`);
  }
  if (cambios.coste !== undefined) {
    sets.push(`coste = ${numONull(cambios.coste, 'coste')}`);
  }
  if (cambios.piezas_reemplazadas !== undefined) {
    sets.push(`piezas_reemplazadas = ${esc(serializarPiezas(cambios.piezas_reemplazadas))}`);
  }
  if (cambios.proximo_km !== undefined) {
    sets.push(`proximo_km = ${numONull(cambios.proximo_km, 'proximo_km')}`);
  }
  if (cambios.estado !== undefined) {
    nuevoEstado = normalizarEstado(cambios.estado);
    sets.push(`estado = ${esc(nuevoEstado)}`);
  }
  if (cambios.activo !== undefined) {
    sets.push(`activo = ${cambios.activo ? 1 : 0}`);
  }

  if (sets.length === 0) {
    return existente;
  }

  const id = Number(idMantenimiento);
  await ejecutarDB(
    db,
    `UPDATE mantenimiento SET ${sets.join(', ')} WHERE id_mantenimiento = ${id};`
  );

  if (nuevoEstado === 'EN_TALLER' && cambios.marcarVehiculoEnTaller) {
    await ejecutarDB(
      db,
      `UPDATE vehiculo SET estado = 'TALLER' WHERE id_vehiculo = ${existente.id_vehiculo} AND activo = 1;`
    );
  }

  return obtenerMantenimientoPorId(db, id, opciones);
}

/**
 * CRUD 09: DELETE — Cancelación / baja lógica por defecto (`activo = 0`, `estado = 'CANCELADO'`)
 * preservando el historial del vehículo, con opción de borrado físico (`fisico: true`).
 *
 * @param {object} db
 * @param {number} idMantenimiento
 * @param {object} [opciones]
 * @returns {Promise<{ eliminado: boolean, fisico: boolean, registro: object }>}
 */
export async function eliminarMantenimiento(db, idMantenimiento, opciones = {}) {
  verificarFlagMantenimientoCrud(opciones.flags);
  const existente = await obtenerMantenimientoPorId(db, idMantenimiento, opciones);
  if (!existente) {
    throw new Error(`La orden de mantenimiento ${idMantenimiento} no existe.`);
  }

  const id = Number(idMantenimiento);
  const fisico = Boolean(opciones.fisico);

  if (fisico) {
    await ejecutarDB(db, `DELETE FROM mantenimiento WHERE id_mantenimiento = ${id};`);
    return { eliminado: true, fisico: true, registro: existente };
  }

  await ejecutarDB(
    db,
    `UPDATE mantenimiento SET activo = 0, estado = 'CANCELADO' WHERE id_mantenimiento = ${id};`
  );
  const actualizado = await obtenerMantenimientoPorId(db, id, opciones);
  return { eliminado: true, fisico: false, registro: actualizado };
}

// =========================================================================
// WRAPPERS AUDITADOS Y PROTEGIDOS POR RBAC (módulo 'mantenimiento')
// =========================================================================

async function verificarPermisoMantenimiento(db, sesion, accion) {
  if (!sesion || !sesion.rol || !sesion.username) {
    throw new UnauthorizedError('Se requiere una sesión autenticada para operar sobre mantenimiento.');
  }
  const autorizado = await tienePermiso(db, sesion.rol, 'mantenimiento', accion);
  if (!autorizado) {
    throw new ForbiddenError(
      `El rol '${sesion.rol}' no tiene permiso '${accion}' sobre el módulo 'mantenimiento'.`
    );
  }
}

export async function crearMantenimientoAuditado(db, sesion, datos, opciones = {}) {
  await verificarPermisoMantenimiento(db, sesion, 'crear');
  const creado = await crearMantenimiento(db, datos, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    {
      accion: 'INSERT',
      entidad: 'mantenimiento',
      id_registro: creado.id_mantenimiento,
      anterior: null,
      nuevo: creado,
    },
    sesion
  );
  return creado;
}

export async function actualizarMantenimientoAuditado(db, sesion, idMantenimiento, cambios, opciones = {}) {
  await verificarPermisoMantenimiento(db, sesion, 'actualizar');
  const anterior = await obtenerMantenimientoPorId(db, idMantenimiento, opciones);
  if (!anterior) {
    throw new Error(`La orden de mantenimiento ${idMantenimiento} no existe.`);
  }
  const actualizado = await actualizarMantenimiento(db, idMantenimiento, cambios, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    {
      accion: 'UPDATE',
      entidad: 'mantenimiento',
      id_registro: actualizado.id_mantenimiento,
      anterior,
      nuevo: actualizado,
    },
    sesion
  );
  return actualizado;
}

export async function eliminarMantenimientoAuditado(db, sesion, idMantenimiento, opciones = {}) {
  await verificarPermisoMantenimiento(db, sesion, 'eliminar');
  const anterior = await obtenerMantenimientoPorId(db, idMantenimiento, opciones);
  if (!anterior) {
    throw new Error(`La orden de mantenimiento ${idMantenimiento} no existe.`);
  }
  const resultado = await eliminarMantenimiento(db, idMantenimiento, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    {
      accion: 'DELETE',
      entidad: 'mantenimiento',
      id_registro: anterior.id_mantenimiento,
      anterior,
      nuevo: resultado.fisico ? null : resultado.registro,
    },
    sesion
  );
  return resultado;
}
