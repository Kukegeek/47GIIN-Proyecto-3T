/**
 * Visor de Inspección de Auditoría (READ) y comparador estructurado de diferencias JSON
 * (`valor_anterior` vs `valor_nuevo`) exclusivo para `ROL_ADMIN`.
 * Componente: M09-Usuarios-RBAC-Auditoria | Tarea: TTTRUCKS-110 (Subtarea 1 de TTTRUCKS-109)
 *
 * Feature flag: `FF_TTTRUCKS_110_VISOR_AUDITORIA`
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { enriquecerRegistroAuditoria } from './filtros-auditoria.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-110 */
export const FEATURE_FLAG_TTTRUCKS_110 = Object.freeze({
  flag: 'FF_TTTRUCKS_110_VISOR_AUDITORIA',
  subtarea: 'TTTRUCKS-110',
  historia: 'TTTRUCKS-109',
  crud: 'CRUD-13-READ',
  entidad: 'log_auditoria',
  componente: 'M09-Usuarios-RBAC-Auditoria',
  habilitadoPorDefecto: true,
});

export function verificarFlagVisorAuditoria(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_110.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_110.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_110.flag} (TTTRUCKS-110) deshabilitado.`
      );
    }
  }
  return true;
}

export function exigirAdminAuditoria(sesion) {
  if (!sesion || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Se requiere sesión activa para acceder al visor de auditoría.');
  }
  if (sesion.rol !== 'ROL_ADMIN') {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene acceso al visor completo de auditoría (exclusivo ROL_ADMIN).`
    );
  }
}

async function consultarDB(db, sql, params = []) {
  if (typeof db.consultar === 'function') return db.consultar(sql, params);
  if (typeof db.prepare === 'function') return db.prepare(sql).all(...params);
  throw new Error('Cliente de base de datos no compatible.');
}

function parseJsonSeguro(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return { _raw: String(raw) };
  }
}

/**
 * Calcula las diferencias campo a campo entre `valor_anterior` y `valor_nuevo`
 * para el comparador visual lado a lado.
 */
export function compararJsonAuditoria(valorAnteriorRaw, valorNuevoRaw) {
  const anterior = parseJsonSeguro(valorAnteriorRaw);
  const nuevo = parseJsonSeguro(valorNuevoRaw);

  const objAnt = anterior && typeof anterior === 'object' && !Array.isArray(anterior) ? anterior : {};
  const objNue = nuevo && typeof nuevo === 'object' && !Array.isArray(nuevo) ? nuevo : {};

  const claves = [...new Set([...Object.keys(objAnt), ...Object.keys(objNue)])].sort();
  const cambios = [];

  for (const campo of claves) {
    const tieneAnt = Object.prototype.hasOwnProperty.call(objAnt, campo);
    const tieneNue = Object.prototype.hasOwnProperty.call(objNue, campo);
    const valAnt = tieneAnt ? objAnt[campo] : undefined;
    const valNue = tieneNue ? objNue[campo] : undefined;

    if (!tieneAnt && tieneNue) {
      cambios.push({ campo, tipo: 'AGREGADO', antes: null, despues: valNue });
    } else if (tieneAnt && !tieneNue) {
      cambios.push({ campo, tipo: 'ELIMINADO', antes: valAnt, despues: null });
    } else if (JSON.stringify(valAnt) !== JSON.stringify(valNue)) {
      cambios.push({ campo, tipo: 'MODIFICADO', antes: valAnt, despues: valNue });
    }
  }

  return {
    anterior,
    nuevo,
    totalCambios: cambios.length,
    cambios,
  };
}

/**
 * CRUD 13 — READ: Consulta avanzada filtrada de `log_auditoria` con estado de revisión
 * (si existe la tabla auxiliar `auditoria_revision`) y diff JSON estructurado.
 */
export async function consultarAuditoriaAdmin(db, sesion, filtros = {}, opciones = {}) {
  verificarFlagVisorAuditoria(opciones.flags);
  exigirAdminAuditoria(sesion);

  const where = [];
  const params = [];

  if (filtros.entidad) {
    where.push('UPPER(l.entidad) = UPPER(?)');
    params.push(String(filtros.entidad).trim());
  }
  if (filtros.accion) {
    where.push('UPPER(l.accion) = UPPER(?)');
    params.push(String(filtros.accion).trim());
  }
  if (filtros.username) {
    where.push('UPPER(l.username) LIKE UPPER(?)');
    params.push(`%${String(filtros.username).trim()}%`);
  }
  if (filtros.fechaDesde) {
    where.push('l.timestamp_utc >= ?');
    params.push(String(filtros.fechaDesde));
  }
  if (filtros.fechaHasta) {
    where.push('l.timestamp_utc <= ?');
    params.push(String(filtros.fechaHasta));
  }
  if (filtros.textoBusqueda) {
    const q = `%${String(filtros.textoBusqueda).trim()}%`;
    where.push(
      '(UPPER(COALESCE(l.entidad, \'\')) LIKE UPPER(?) OR UPPER(COALESCE(l.username, \'\')) LIKE UPPER(?) OR UPPER(COALESCE(l.valor_nuevo, \'\')) LIKE UPPER(?) OR UPPER(COALESCE(l.valor_anterior, \'\')) LIKE UPPER(?))'
    );
    params.push(q, q, q, q);
  }

  // Verificar si existe la tabla auxiliar de revisiones sin fallar si aún no se creó
  let tieneTablaRevision = false;
  try {
    const chk = await consultarDB(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'auditoria_revision';"
    );
    tieneTablaRevision = chk.length > 0;
  } catch {
    tieneTablaRevision = false;
  }

  const sqlWhere = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const limite = Math.max(1, Math.min(1000, Number(filtros.limite) || 200));

  const sql = tieneTablaRevision
    ? `SELECT l.*,
              COALESCE(ar.estado_revision, 'PENDIENTE') AS estado_revision,
              ar.nota_revision,
              ar.revisado_por,
              ar.revisado_en_utc
       FROM log_auditoria l
       LEFT JOIN auditoria_revision ar ON ar.id_log = l.id_log
       ${sqlWhere}
       ORDER BY l.id_log DESC
       LIMIT ${limite};`
    : `SELECT l.*,
              'PENDIENTE' AS estado_revision,
              NULL AS nota_revision,
              NULL AS revisado_por,
              NULL AS revisado_en_utc
       FROM log_auditoria l
       ${sqlWhere}
       ORDER BY l.id_log DESC
       LIMIT ${limite};`;

  const filas = await consultarDB(db, sql, params);

  let registros = filas.map((fila) => {
    const enr = enriquecerRegistroAuditoria(fila);
    const diff = compararJsonAuditoria(fila.valor_anterior, fila.valor_nuevo);
    return {
      ...enr,
      estado_revision: fila.estado_revision || 'PENDIENTE',
      nota_revision: fila.nota_revision || null,
      revisado_por: fila.revisado_por || null,
      revisado_en_utc: fila.revisado_en_utc || null,
      diff,
    };
  });

  if (filtros.estado_revision && filtros.estado_revision !== 'TODOS') {
    const estObj = String(filtros.estado_revision).toUpperCase();
    registros = registros.filter((r) => r.estado_revision === estObj);
  }

  return registros;
}
