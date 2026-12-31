/**
 * Servicio CRUD 15 para la entidad `reporte` (Reportes Operativos, KPIs y Exportación CSV)
 * Componente: M11-Reportes | Tarea: TTTRUCKS-106 (Subtarea 1 de TTTRUCKS-105)
 *
 * Implementa el ciclo de vida completo sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: generación y persistencia de reporte parametrizado (`titulo`, `tipo_reporte`, `filtros_json`, `datos_csv`, `kpis_json`)
 *   - READ: consulta individual y listado filtrado por tipo, usuario, organización y fechas
 *   - UPDATE: modificación de título, filtros/parámetros, KPIs o datos CSV
 *   - DELETE: eliminación lógica (`activo = 0`) preservando trazabilidad
 *   - Wrappers auditados con protección RBAC (`reportes`) en `log_auditoria`
 *
 * Feature flag: `FF_TTTRUCKS_106_CRUD_REPORTE`
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-106 */
export const FEATURE_FLAG_TTTRUCKS_106 = Object.freeze({
  flag: 'FF_TTTRUCKS_106_CRUD_REPORTE',
  subtarea: 'TTTRUCKS-106',
  historia: 'TTTRUCKS-105',
  crud: 'CRUD-15',
  entidad: 'reporte',
  componente: 'M11-Reportes',
  habilitadoPorDefecto: true,
});

/** Tipos canónicos de reporte operativo soportados */
export const TIPOS_REPORTE_VALIDOS = Object.freeze([
  'RUTAS',
  'CONSUMOS',
  'COSTES',
  'FLOTA',
  'TALLER',
  'MIXTO',
]);

export function verificarFlagReporteCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_106.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_106.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_106.flag} (TTTRUCKS-106) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

function normalizarJsonTexto(valor, campo, obligatorio = false) {
  if (valor === undefined || valor === null || valor === '') {
    if (obligatorio) return '{}';
    return null;
  }
  if (typeof valor === 'string') {
    const limpio = valor.trim();
    if (!limpio) return obligatorio ? '{}' : null;
    try {
      JSON.parse(limpio);
      return limpio;
    } catch {
      throw new RangeError(`El campo ${campo} debe ser un JSON válido.`);
    }
  }
  if (typeof valor === 'object') {
    return JSON.stringify(valor);
  }
  throw new RangeError(`Tipo inválido para el campo ${campo}.`);
}

function hidratarReporte(fila) {
  if (!fila) return null;
  let filtros = {};
  let kpis = null;
  try {
    filtros = fila.filtros_json ? JSON.parse(fila.filtros_json) : {};
  } catch {
    filtros = {};
  }
  try {
    kpis = fila.kpis_json ? JSON.parse(fila.kpis_json) : null;
  } catch {
    kpis = null;
  }
  return {
    ...fila,
    filtros,
    kpis,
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

async function exigirPermisoReporte(db, sesion, accion) {
  if (!sesion || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Se requiere sesión activa para operar sobre reporte.');
  }
  const ok = await tienePermiso(db, sesion.rol, 'reportes', accion);
  if (!ok) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "reportes".`
    );
  }
}

function validarTipoReporte(tipo) {
  const norm = String(tipo || '').trim().toUpperCase();
  if (!norm) {
    throw new RangeError('tipo_reporte es obligatorio.');
  }
  if (!TIPOS_REPORTE_VALIDOS.includes(norm)) {
    throw new RangeError(
      `tipo_reporte inválido: '${tipo}'. Permitidos: ${TIPOS_REPORTE_VALIDOS.join(', ')}.`
    );
  }
  return norm;
}

/**
 * CRUD 15 — CREATE: Generación y guardado de reporte operativo parametrizado.
 */
export async function crearReporte(db, datos = {}, opciones = {}) {
  verificarFlagReporteCrud(opciones.flags);

  const idUsuario = Number(datos.id_usuario);
  const idOrganizacion = Number(datos.id_organizacion);
  if (!Number.isInteger(idUsuario) || idUsuario <= 0) {
    throw new RangeError('id_usuario es obligatorio y debe ser un entero positivo.');
  }
  if (!Number.isInteger(idOrganizacion) || idOrganizacion <= 0) {
    throw new RangeError('id_organizacion es obligatorio y debe ser un entero positivo.');
  }

  const titulo = String(datos.titulo || '').trim();
  if (!titulo) {
    throw new RangeError('titulo es obligatorio y no puede estar vacío.');
  }

  const tipoReporte = validarTipoReporte(datos.tipo_reporte);
  const filtrosJson = normalizarJsonTexto(datos.filtros_json ?? datos.filtros, 'filtros_json', true);
  const kpisJson = normalizarJsonTexto(datos.kpis_json ?? datos.kpis, 'kpis_json', false);
  const datosCsv = datos.datos_csv != null ? String(datos.datos_csv) : null;
  const creadoEn = datos.creado_en ? String(datos.creado_en).trim() : new Date().toISOString();

  await ejecutarDB(
    db,
    `INSERT INTO reporte (
      id_usuario, id_organizacion, titulo, tipo_reporte,
      filtros_json, datos_csv, kpis_json, creado_en, activo
    ) VALUES (
      ${idUsuario},
      ${idOrganizacion},
      ${esc(titulo)},
      ${esc(tipoReporte)},
      ${esc(filtrosJson)},
      ${esc(datosCsv)},
      ${esc(kpisJson)},
      ${esc(creadoEn)},
      1
    );`
  );

  const filas = await consultarDB(db, 'SELECT id_reporte FROM reporte ORDER BY id_reporte DESC LIMIT 1;');
  return filas[0] ? obtenerReportePorId(db, filas[0].id_reporte, opciones) : null;
}

/**
 * CRUD 15 — READ por ID.
 */
export async function obtenerReportePorId(db, idReporte, opciones = {}) {
  verificarFlagReporteCrud(opciones.flags);
  const id = Number(idReporte);
  if (!Number.isInteger(id) || id <= 0) return null;

  const filas = await consultarDB(
    db,
    `SELECT rp.*,
            u.nombre AS usuario_nombre,
            u.apellidos AS usuario_apellidos,
            o.razon_social AS organizacion_razon_social,
            o.cif AS organizacion_cif
     FROM reporte rp
     LEFT JOIN usuario u ON u.id_usuario = rp.id_usuario
     LEFT JOIN organizacion o ON o.id_organizacion = rp.id_organizacion
     WHERE rp.id_reporte = ?;`,
    [id]
  );
  return hidratarReporte(filas[0] || null);
}

/**
 * CRUD 15 — READ: Listado filtrado de reportes por tipo, usuario, organización y fechas.
 */
export async function listarReportes(db, filtros = {}, opciones = {}) {
  verificarFlagReporteCrud(opciones.flags);

  const where = [];
  const params = [];

  if (filtros.soloActivos !== false) {
    where.push('rp.activo = 1');
  }
  if (filtros.id_usuario != null) {
    where.push('rp.id_usuario = ?');
    params.push(Number(filtros.id_usuario));
  }
  if (filtros.id_organizacion != null) {
    where.push('rp.id_organizacion = ?');
    params.push(Number(filtros.id_organizacion));
  }
  if (filtros.tipo_reporte) {
    where.push('UPPER(rp.tipo_reporte) = UPPER(?)');
    params.push(String(filtros.tipo_reporte).trim());
  }
  if (filtros.fechaDesde) {
    where.push('rp.creado_en >= ?');
    params.push(String(filtros.fechaDesde));
  }
  if (filtros.fechaHasta) {
    where.push('rp.creado_en <= ?');
    params.push(String(filtros.fechaHasta));
  }
  if (filtros.textoBusqueda) {
    where.push('UPPER(rp.titulo) LIKE UPPER(?)');
    params.push(`%${String(filtros.textoBusqueda).trim()}%`);
  }

  const sqlWhere = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const filas = await consultarDB(
    db,
    `SELECT rp.*,
            u.nombre AS usuario_nombre,
            u.apellidos AS usuario_apellidos,
            o.razon_social AS organizacion_razon_social,
            o.cif AS organizacion_cif
     FROM reporte rp
     LEFT JOIN usuario u ON u.id_usuario = rp.id_usuario
     LEFT JOIN organizacion o ON o.id_organizacion = rp.id_organizacion
     ${sqlWhere}
     ORDER BY rp.creado_en DESC, rp.id_reporte DESC;`,
    params
  );
  return filas.map(hidratarReporte);
}

/**
 * CRUD 15 — UPDATE: Modificación de parámetros, título, tipo, KPIs o snapshot CSV de una plantilla/reporte.
 */
export async function actualizarReporte(db, idReporte, cambios = {}, opciones = {}) {
  verificarFlagReporteCrud(opciones.flags);

  const actual = await obtenerReportePorId(db, idReporte, opciones);
  if (!actual) {
    throw new Error(`Reporte con ID ${idReporte} no encontrado.`);
  }

  const sets = [];
  if (cambios.titulo !== undefined) {
    const titulo = String(cambios.titulo || '').trim();
    if (!titulo) throw new RangeError('titulo no puede estar vacío.');
    sets.push(`titulo = ${esc(titulo)}`);
  }
  if (cambios.tipo_reporte !== undefined) {
    sets.push(`tipo_reporte = ${esc(validarTipoReporte(cambios.tipo_reporte))}`);
  }
  if (cambios.filtros_json !== undefined || cambios.filtros !== undefined) {
    const fj = normalizarJsonTexto(cambios.filtros_json ?? cambios.filtros, 'filtros_json', true);
    sets.push(`filtros_json = ${esc(fj)}`);
  }
  if (cambios.kpis_json !== undefined || cambios.kpis !== undefined) {
    const kj = normalizarJsonTexto(cambios.kpis_json ?? cambios.kpis, 'kpis_json', false);
    sets.push(`kpis_json = ${esc(kj)}`);
  }
  if (cambios.datos_csv !== undefined) {
    sets.push(`datos_csv = ${esc(cambios.datos_csv == null ? null : String(cambios.datos_csv))}`);
  }

  if (sets.length === 0) return actual;

  await ejecutarDB(db, `UPDATE reporte SET ${sets.join(', ')} WHERE id_reporte = ${actual.id_reporte};`);
  return obtenerReportePorId(db, actual.id_reporte, opciones);
}

/**
 * CRUD 15 — DELETE: Eliminación lógica (`activo = 0`) de una plantilla/reporte.
 */
export async function eliminarReporte(db, idReporte, opciones = {}) {
  verificarFlagReporteCrud(opciones.flags);

  const actual = await obtenerReportePorId(db, idReporte, opciones);
  if (!actual) {
    throw new Error(`Reporte con ID ${idReporte} no encontrado.`);
  }
  await ejecutarDB(db, `UPDATE reporte SET activo = 0 WHERE id_reporte = ${actual.id_reporte};`);
  return obtenerReportePorId(db, actual.id_reporte, opciones);
}

/**
 * Wrappers auditados con guardia RBAC (`reportes`) y registro en `log_auditoria`.
 */
export async function crearReporteAuditado(db, sesion, datos, opciones = {}) {
  await exigirPermisoReporte(db, sesion, 'crear');
  const creado = await crearReporte(db, datos, opciones);
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'INSERT',
      entidad: 'reporte',
      id_registro: creado.id_reporte,
      valor_anterior: null,
      valor_nuevo: creado,
    },
    sesion
  );
  return creado;
}

export async function actualizarReporteAuditado(db, sesion, idReporte, cambios, opciones = {}) {
  await exigirPermisoReporte(db, sesion, 'actualizar');
  const anterior = await obtenerReportePorId(db, idReporte, opciones);
  const actualizado = await actualizarReporte(db, idReporte, cambios, opciones);
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'UPDATE',
      entidad: 'reporte',
      id_registro: actualizado.id_reporte,
      valor_anterior: anterior,
      valor_nuevo: actualizado,
    },
    sesion
  );
  return actualizado;
}

export async function eliminarReporteAuditado(db, sesion, idReporte, opciones = {}) {
  await exigirPermisoReporte(db, sesion, 'eliminar');
  const anterior = await obtenerReportePorId(db, idReporte, opciones);
  const eliminado = await eliminarReporte(db, idReporte, opciones);
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'DELETE',
      entidad: 'reporte',
      id_registro: eliminado.id_reporte,
      valor_anterior: anterior,
      valor_nuevo: eliminado,
    },
    sesion
  );
  return eliminado;
}
