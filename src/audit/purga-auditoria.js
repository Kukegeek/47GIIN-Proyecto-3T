/**
 * Purga controlada condicional de registros históricos de `log_auditoria` (CRUD 13 - DELETE)
 * exclusiva para `ROL_ADMIN`, bloqueada estrictamente si no consta un backup íntegro y
 * verificado con SHA-256 en Cloudflare R2 que cubra la fecha de corte solicitada.
 * Componente: M09-Usuarios-RBAC-Auditoria | Tarea: TTTRUCKS-112 (Subtarea 3 de TTTRUCKS-109)
 *
 * Feature flag: `FF_TTTRUCKS_112_PURGA_AUDITORIA`
 */

import { ForbiddenError } from '../auth/guardias.js';
import { activarInmutabilidad } from './inmutabilidad.js';
import { InterceptorAuditoria } from './interceptor.js';
import { exigirAdminAuditoria } from './visor-auditoria.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-112 */
export const FEATURE_FLAG_TTTRUCKS_112 = Object.freeze({
  flag: 'FF_TTTRUCKS_112_PURGA_AUDITORIA',
  subtarea: 'TTTRUCKS-112',
  historia: 'TTTRUCKS-109',
  crud: 'CRUD-13-DELETE',
  entidad: 'log_auditoria',
  componente: 'M09-Usuarios-RBAC-Auditoria',
  habilitadoPorDefecto: true,
});

export function verificarFlagPurgaAuditoria(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_112.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_112.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_112.flag} (TTTRUCKS-112) deshabilitado.`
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
 * Crea de forma idempotente la tabla de control de resguardos verificados en Cloudflare R2.
 */
export async function inicializarTablaBackupR2(db) {
  await ejecutarDB(
    db,
    `CREATE TABLE IF NOT EXISTS backup_r2 (
      id_backup INTEGER PRIMARY KEY AUTOINCREMENT,
      objeto_key TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      tamano_bytes INTEGER NOT NULL DEFAULT 0,
      registros_auditoria INTEGER NOT NULL DEFAULT 0,
      cubre_hasta_utc TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'VERIFICADO',
      creado_en_utc TEXT NOT NULL DEFAULT (datetime('now'))
    );`
  );
  return true;
}

/**
 * Verifica si existe un resguardo en Cloudflare R2 con SHA-256 válido que cubra `fechaCorteUtc`.
 */
export async function verificarBackupPrevioParaPurga(db, fechaCorteUtc) {
  await inicializarTablaBackupR2(db);
  const filas = await consultarDB(
    db,
    `SELECT * FROM backup_r2
     WHERE estado = 'VERIFICADO'
       AND LENGTH(TRIM(sha256)) = 64
       AND cubre_hasta_utc >= ?
     ORDER BY cubre_hasta_utc DESC, id_backup DESC
     LIMIT 1;`,
    [String(fechaCorteUtc)]
  );
  return filas[0] || null;
}

/**
 * Ejecuta una purga controlada de registros de `log_auditoria` con `timestamp_utc <= fechaCorteUtc`
 * ÚNICAMENTE cuando existe un backup R2 verificado con hash SHA-256 íntegro que los cubre.
 * Restaura inmediatamente los triggers de inmutabilidad y audita la propia purga.
 */
export async function ejecutarPurgaControladaAuditoria(
  db,
  sesion,
  { fechaCorteUtc, sha256Confirmado = null } = {},
  opciones = {}
) {
  verificarFlagPurgaAuditoria(opciones.flags);
  exigirAdminAuditoria(sesion);

  const corte = String(fechaCorteUtc || '').trim();
  if (!corte || Number.isNaN(new Date(corte).getTime())) {
    throw new RangeError(`fechaCorteUtc inválida: '${fechaCorteUtc}'.`);
  }

  const backup = await verificarBackupPrevioParaPurga(db, corte);
  if (!backup) {
    throw new ForbiddenError(
      `403 Forbidden: Purga denegada. No existe un resguardo verificado en Cloudflare R2 que cubra los registros hasta ${corte}.`
    );
  }
  if (sha256Confirmado && String(sha256Confirmado).toLowerCase() !== String(backup.sha256).toLowerCase()) {
    throw new ForbiddenError(
      '403 Forbidden: Purga denegada. El hash SHA-256 confirmado no coincide con el resguardo verificado en Cloudflare R2.'
    );
  }

  const conteoRows = await consultarDB(
    db,
    'SELECT COUNT(*) AS n FROM log_auditoria WHERE timestamp_utc <= ?;',
    [corte]
  );
  const aPurgar = Number(conteoRows[0]?.n || 0);

  if (aPurgar === 0) {
    return {
      purgados: 0,
      fecha_corte_utc: corte,
      backup_verificado: backup,
    };
  }

  // Ventana privilegiada atómica: levanta temporalmente solo el trigger DELETE,
  // purga registros cubiertos por R2 y restaura de inmediato la inmutabilidad estricta.
  await ejecutarDB(db, 'DROP TRIGGER IF EXISTS trg_inmutabilidad_delete_log_auditoria;');
  try {
    await ejecutarDB(db, `DELETE FROM log_auditoria WHERE timestamp_utc <= ${esc(corte)};`);
  } finally {
    await activarInmutabilidad(db);
  }

  // Registrar la operación de purga como nuevo evento inmutable en log_auditoria
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'DELETE',
      entidad: 'log_auditoria',
      id_registro: `purga-${backup.id_backup}`,
      valor_anterior: { registros_purgados: aPurgar, fecha_corte_utc: corte },
      valor_nuevo: { backup_objeto_key: backup.objeto_key, sha256: backup.sha256 },
    },
    sesion
  );

  return {
    purgados: aPurgar,
    fecha_corte_utc: corte,
    backup_verificado: backup,
  };
}
