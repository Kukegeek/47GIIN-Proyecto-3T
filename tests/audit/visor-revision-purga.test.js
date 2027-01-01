/**
 * Tests unitarios de TTTRUCKS-109 (Subtareas TTTRUCKS-110, 111 y 112):
 * Visor de inspección con diff JSON, marcado de revisión en tabla auxiliar y purga controlada con R2.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { activarInmutabilidad } from '../../src/audit/inmutabilidad.js';
import {
  FEATURE_FLAG_TTTRUCKS_110,
  compararJsonAuditoria,
  consultarAuditoriaAdmin,
} from '../../src/audit/visor-auditoria.js';
import {
  FEATURE_FLAG_TTTRUCKS_111,
  marcarRevisionAuditoria,
  resumirEstadosRevisionAuditoria,
} from '../../src/audit/revision-auditoria.js';
import {
  FEATURE_FLAG_TTTRUCKS_112,
  inicializarTablaBackupR2,
  ejecutarPurgaControladaAuditoria,
} from '../../src/audit/purga-auditoria.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

async function crearDbConLogs() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  await activarInmutabilidad(db);
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, apellidos, email, rol)
    VALUES ('admin1', 'h', 's', 'Jesús', 'Navarro', 'a@3t.es', 'ROL_ADMIN'),
           ('cond1', 'h', 's', 'Carlos', 'Ruiz', 'c@3t.es', 'ROL_CONDUCTOR');

    INSERT INTO log_auditoria (id_usuario, username, rol_ejecutor, accion, entidad, id_registro, valor_anterior, valor_nuevo, timestamp_utc, origen_sesion)
    VALUES
      (1, 'admin1', 'ROL_ADMIN', 'UPDATE', 'vehiculo', '1', '{"estado":"ACTIVO","km_actuales":1000}', '{"estado":"TALLER","km_actuales":1500}', '2026-12-01T10:00:00.000Z', 'web'),
      (2, 'cond1', 'ROL_CONDUCTOR', 'INSERT', 'repostaje', '5', NULL, '{"litros":300,"importe_total":440.7}', '2026-12-20T12:00:00.000Z', 'web'),
      (1, 'admin1', 'ROL_ADMIN', 'LOGIN', 'usuario', '1', NULL, '{"resultado":"EXITO"}', '2026-12-30T08:00:00.000Z', 'web');
  `);
  return db;
}

describe('TTTRUCKS-109 — Visor de Inspección, Revisión y Purga Controlada (TTTRUCKS-110..112)', () => {
  const admin = { id_usuario: 1, username: 'admin1', rol: 'ROL_ADMIN', origen_sesion: 'test' };
  const cond = { id_usuario: 2, username: 'cond1', rol: 'ROL_CONDUCTOR', origen_sesion: 'test' };

  it('TTTRUCKS-110: calcula diff JSON lado a lado y restringe el visor a ROL_ADMIN', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_110.flag, 'FF_TTTRUCKS_110_VISOR_AUDITORIA');
    const db = await crearDbConLogs();

    const diff = compararJsonAuditoria('{"a":1,"b":2}', '{"a":1,"b":9,"c":3}');
    assert.equal(diff.totalCambios, 2);
    assert.deepEqual(diff.cambios.map((c) => `${c.campo}:${c.tipo}`), ['b:MODIFICADO', 'c:AGREGADO']);

    await assert.rejects(() => consultarAuditoriaAdmin(db, cond), /403/);
    await assert.rejects(() => consultarAuditoriaAdmin(db, null), /401/);

    const soloVeh = await consultarAuditoriaAdmin(db, admin, { entidad: 'vehiculo' });
    assert.equal(soloVeh.length, 1);
    assert.equal(soloVeh[0].diff.totalCambios, 2);
    assert.equal(soloVeh[0].estado_revision, 'PENDIENTE');
  });

  it('TTTRUCKS-111: marca estados de revisión en tabla auxiliar sin romper inmutabilidad de log_auditoria', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_111.flag, 'FF_TTTRUCKS_111_REVISION_AUDITORIA');
    const db = await crearDbConLogs();

    await assert.rejects(() => marcarRevisionAuditoria(db, cond, 1, { estado_revision: 'REVISADO' }), /403/);

    const rev = await marcarRevisionAuditoria(db, admin, 1, {
      estado_revision: 'INCIDENCIA_CONFIRMADA',
      nota_revision: 'Entrada a taller verificada',
    });
    assert.equal(rev.estado_revision, 'INCIDENCIA_CONFIRMADA');
    assert.equal(rev.revisado_por, 'admin1');

    // log_auditoria sigue siendo estrictamente inmutable frente a UPDATE directo
    assert.throws(() => db.exec("UPDATE log_auditoria SET entidad = 'hack' WHERE id_log = 1;"), /403 Forbidden/);

    const res = await resumirEstadosRevisionAuditoria(db, admin);
    assert.equal(res.total, 3);
    assert.equal(res.INCIDENCIA_CONFIRMADA, 1);
    assert.equal(res.PENDIENTE, 2);
  });

  it('TTTRUCKS-112: bloquea purgas sin backup R2 verificado y permite purga controlada con SHA-256 válido', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_112.flag, 'FF_TTTRUCKS_112_PURGA_AUDITORIA');
    const db = await crearDbConLogs();

    // 1. Sin backup en R2 -> BLOQUEO ESTRICTO 403
    await assert.rejects(
      () => ejecutarPurgaControladaAuditoria(db, admin, { fechaCorteUtc: '2026-12-21T00:00:00.000Z' }),
      /resguardo verificado/i
    );

    // 2. Registrar backup verificado en R2 con SHA-256 de 64 chars
    await inicializarTablaBackupR2(db);
    const sha = 'a'.repeat(64);
    db.exec(`
      INSERT INTO backup_r2 (objeto_key, sha256, tamano_bytes, registros_auditoria, cubre_hasta_utc, estado)
      VALUES ('backups/3t-2026-12-25.json.gz', '${sha}', 4096, 2, '2026-12-25T00:00:00.000Z', 'VERIFICADO');
    `);

    // 3. Hash incorrecto -> BLOQUEO 403
    await assert.rejects(
      () =>
        ejecutarPurgaControladaAuditoria(db, admin, {
          fechaCorteUtc: '2026-12-21T00:00:00.000Z',
          sha256Confirmado: 'b'.repeat(64),
        }),
      /SHA-256/i
    );

    // 4. Purga autorizada con backup verificado -> purga 2 registros antiguos, conserva 1 + añade evento de purga
    const resultado = await ejecutarPurgaControladaAuditoria(db, admin, {
      fechaCorteUtc: '2026-12-21T00:00:00.000Z',
      sha256Confirmado: sha,
    });
    assert.equal(resultado.purgados, 2);

    // 5. El trigger de inmutabilidad vuelve a estar activo inmediatamente después de la purga
    assert.throws(() => db.exec('DELETE FROM log_auditoria;'), /403 Forbidden/);

    const restantes = db.prepare('SELECT entidad, id_registro FROM log_auditoria ORDER BY id_log ASC;').all();
    assert.equal(restantes.length, 2); // El login del 30 dic + el propio registro de auditoría de la purga
    assert.equal(restantes[1].id_registro, 'purga-1');
  });
});
