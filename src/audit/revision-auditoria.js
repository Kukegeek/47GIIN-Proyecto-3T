/**
 * Marcado de revisión de seguridad y estados de auditoría (CRUD 13 - UPDATE lógico)
 * exclusivo para `ROL_ADMIN`, almacenado en la tabla auxiliar `auditoria_revision`
 * para preservar intacta la inmutabilidad estricta (append-only) de `log_auditoria`.
 * Componente: M09-Usuarios-RBAC-Auditoria | Tarea: TTTRUCKS-111 (Subtarea 2 de TTTRUCKS-109)
 *
 * Feature flag: `FF_TTTRUCKS_111_REVISION_AUDITORIA`
 */

import { exigirAdminAuditoria } from './visor-auditoria.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-111 */
export const FEATURE_FLAG_TTTRUCKS_111 = Object.freeze({
  flag: 'FF_TTTRUCKS_111_REVISION_AUDITORIA',
  subtarea: 'TTTRUCKS-111',
  historia: 'TTTRUCKS-109',
  crud: 'CRUD-13-UPDATE',
  entidad: 'auditoria_revision',
  componente: 'M09-Usuarios-RBAC-Auditoria',
  habilitadoPorDefecto: true,
});

export const ESTADOS_REVISION_VALIDOS = Object.freeze([
  'PENDIENTE',
  'REVISADO',
  'INCIDENCIA_CONFIRMADA',
  'FALSO_POSITIVO',
]);

export function verificarFlagRevisionAuditoria(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_111.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_111.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_111.flag} (TTTRUCKS-111) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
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
 * Crea de forma idempotente la tabla auxiliar `auditoria_revision` sin alterar `log_auditoria`.
 */
export async function inicializarTablaRevisionAuditoria(db) {
  await ejecutarDB(
    db,
    `CREATE TABLE IF NOT EXISTS auditoria_revision (
      id_revision INTEGER PRIMARY KEY AUTOINCREMENT,
      id_log INTEGER NOT NULL UNIQUE,
      estado_revision TEXT NOT NULL DEFAULT 'PENDIENTE',
      nota_revision TEXT,
      revisado_por TEXT NOT NULL,
      id_revisor INTEGER,
      revisado_en_utc TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (id_log) REFERENCES log_auditoria(id_log) ON DELETE CASCADE
    );`
  );
  return true;
}

/**
 * Marca o actualiza el estado de revisión de seguridad de un registro de `log_auditoria`.
 * Exclusivo para `ROL_ADMIN`.
 */
export async function marcarRevisionAuditoria(db, sesion, idLog, datos = {}, opciones = {}) {
  verificarFlagRevisionAuditoria(opciones.flags);
  exigirAdminAuditoria(sesion);
  await inicializarTablaRevisionAuditoria(db);

  const id = Number(idLog);
  if (!Number.isInteger(id) || id <= 0) {
    throw new RangeError(`id_log inválido: '${idLog}'.`);
  }

  const existe = await consultarDB(db, 'SELECT id_log FROM log_auditoria WHERE id_log = ?;', [id]);
  if (existe.length === 0) {
    throw new Error(`Registro de auditoría con id_log=${id} no encontrado.`);
  }

  const estado = String(datos.estado_revision || 'REVISADO').trim().toUpperCase();
  if (!ESTADOS_REVISION_VALIDOS.includes(estado)) {
    throw new RangeError(
      `estado_revision inválido: '${estado}'. Permitidos: ${ESTADOS_REVISION_VALIDOS.join(', ')}.`
    );
  }

  const nota = datos.nota_revision != null ? String(datos.nota_revision).trim() : null;
  const revisor = sesion.username || sesion.email || `admin#${sesion.id_usuario || 0}`;
  const idRevisor = Number.isInteger(Number(sesion.id_usuario)) ? Number(sesion.id_usuario) : 'NULL';
  const fechaUtc = new Date().toISOString();

  await ejecutarDB(
    db,
    `INSERT INTO auditoria_revision (id_log, estado_revision, nota_revision, revisado_por, id_revisor, revisado_en_utc)
     VALUES (${id}, ${esc(estado)}, ${esc(nota)}, ${esc(revisor)}, ${idRevisor}, ${esc(fechaUtc)})
     ON CONFLICT(id_log) DO UPDATE SET
       estado_revision = excluded.estado_revision,
       nota_revision = excluded.nota_revision,
       revisado_por = excluded.revisado_por,
       id_revisor = excluded.id_revisor,
       revisado_en_utc = excluded.revisado_en_utc;`
  );

  const filas = await consultarDB(
    db,
    'SELECT * FROM auditoria_revision WHERE id_log = ?;',
    [id]
  );
  return filas[0] || null;
}

/**
 * Resume cuántos registros de `log_auditoria` hay por estado de revisión.
 */
export async function resumirEstadosRevisionAuditoria(db, sesion, opciones = {}) {
  verificarFlagRevisionAuditoria(opciones.flags);
  exigirAdminAuditoria(sesion);
  await inicializarTablaRevisionAuditoria(db);

  const totalRows = await consultarDB(db, 'SELECT COUNT(*) AS total FROM log_auditoria;');
  const revRows = await consultarDB(
    db,
    'SELECT estado_revision, COUNT(*) AS n FROM auditoria_revision GROUP BY estado_revision;'
  );

  const conteos = {
    PENDIENTE: 0,
    REVISADO: 0,
    INCIDENCIA_CONFIRMADA: 0,
    FALSO_POSITIVO: 0,
  };
  let marcados = 0;
  for (const r of revRows) {
    if (Object.prototype.hasOwnProperty.call(conteos, r.estado_revision)) {
      conteos[r.estado_revision] = Number(r.n || 0);
      marcados += Number(r.n || 0);
    }
  }
  const total = Number(totalRows[0]?.total || 0);
  conteos.PENDIENTE = Math.max(0, total - marcados + conteos.PENDIENTE);
  return { total, ...conteos };
}
