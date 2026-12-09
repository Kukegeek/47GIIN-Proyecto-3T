/**
 * Pruebas unitarias y de integración — TTTRUCKS-61 (Subtarea 2 de TTTRUCKS-59)
 * CRUD 07 (`remolque`): CREATE, READ inventario + vinculación, UPDATE (tractora, carga, tipo),
 * DELETE (desactivación lógica) + RBAC/Auditoría y feature flag independiente.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_61,
  crearRemolque,
  obtenerRemolquePorId,
  obtenerRemolquePorMatricula,
  listarRemolques,
  actualizarRemolque,
  desactivarRemolque,
  reactivarRemolque,
  crearRemolqueAuditado,
  actualizarRemolqueAuditado,
  desactivarRemolqueAuditado,
} from '../../src/flota/remolque-crud.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';

function crearBaseRemolques() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8'));
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
      ('admin', 'h1', 's1', 'Admin', 'ROL_ADMIN'),
      ('chofer', 'h2', 's2', 'Chofer', 'ROL_CONDUCTOR');

    INSERT INTO vehiculo (matricula, marca, modelo, mma, estado, activo) VALUES
      ('1111-AAA', 'Volvo', 'FH 500', 40.0, 'ACTIVO', 1),
      ('2222-BBB', 'Scania', 'R 450', 40.0, 'ACTIVO', 1),
      ('3333-CCC', 'MAN', 'TGX', 40.0, 'INACTIVO', 0);
  `);
  return db;
}

describe('TTTRUCKS-59 Subtarea TTTRUCKS-61 - CRUD 07 Semirremolques (remolque)', () => {
  let db;

  beforeEach(async () => {
    db = crearBaseRemolques();
    await inicializarMatrizPermisos(db);
  });

  it('expone feature flag FF_TTTRUCKS_61_CRUD_REMOLQUE y bloquea si está deshabilitado', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_61.flag, 'FF_TTTRUCKS_61_CRUD_REMOLQUE');
    await assert.rejects(
      () => listarRemolques(db, { flags: { FF_TTTRUCKS_61_CRUD_REMOLQUE: false } }),
      /FF_TTTRUCKS_61_CRUD_REMOLQUE.*deshabilitado/i
    );
  });

  it('CREATE y READ: registra semirremolques, valida tractora activa y filtra inventario', async () => {
    const r1 = await crearRemolque(db, {
      matricula: 'r-1001-bbb',
      tipo_caja: 'FRIGORIFICO',
      num_ejes: 3,
      carga_max: 24.5,
      id_vehiculo: 1,
    });
    const r2 = await crearRemolque(db, {
      matricula: 'R-2002-CCC',
      tipo_caja: 'TAUTLINER',
      num_ejes: 3,
      carga_max: 26.0,
    });

    assert.equal(r1.matricula, 'R-1001-BBB');
    assert.equal(r1.tractora_matricula, '1111-AAA');
    assert.equal(r2.id_vehiculo, null);

    // Rechaza vinculación a tractora dada de baja lógica (id=3)
    await assert.rejects(
      () => crearRemolque(db, { matricula: 'R-3003-DDD', tipo_caja: 'LONA', carga_max: 24, id_vehiculo: 3 }),
      /baja lógica/i
    );

    const porMat = await obtenerRemolquePorMatricula(db, 'r-1001-bbb');
    assert.equal(porMat.id_remolque, r1.id_remolque);

    assert.equal((await listarRemolques(db, { soloVinculados: true })).length, 1);
    assert.equal((await listarRemolques(db, { soloSinTractora: true })).length, 1);
    assert.equal((await listarRemolques(db, { tipo_caja: 'FRIGORIFICO' })).length, 1);
    assert.equal((await listarRemolques(db, { minCargaMax: 25 })).length, 1);
  });

  it('UPDATE y DELETE lógico: reasigna tractora, ajusta carga y desactiva sin perder el registro', async () => {
    const r = await crearRemolque(db, {
      matricula: 'R-5005-EEE',
      tipo_caja: 'LONA',
      num_ejes: 3,
      carga_max: 24.0,
      id_vehiculo: 1,
    });

    const reasignado = await actualizarRemolque(db, r.id_remolque, {
      id_vehiculo: 2,
      carga_max: 25.5,
      tipo_caja: 'TAUTLINER',
    });
    assert.equal(reasignado.id_vehiculo, 2);
    assert.equal(reasignado.tractora_matricula, '2222-BBB');
    assert.equal(reasignado.carga_max, 25.5);
    assert.equal(reasignado.tipo_caja, 'TAUTLINER');

    const desactivado = await desactivarRemolque(db, r.id_remolque);
    assert.equal(desactivado.activo, 0);
    assert.equal(desactivado.id_vehiculo, null);
    assert.equal((await listarRemolques(db)).length, 0);
    assert.equal((await listarRemolques(db, { soloActivos: false })).length, 1);

    const reactivado = await reactivarRemolque(db, r.id_remolque);
    assert.equal(reactivado.activo, 1);
    assert.ok(await obtenerRemolquePorId(db, r.id_remolque));
  });

  it('RBAC y auditoría: bloquea a ROL_CONDUCTOR y registra eventos de ROL_ADMIN', async () => {
    const admin = { id_usuario: 1, username: 'admin', rol: 'ROL_ADMIN' };
    const chofer = { id_usuario: 2, username: 'chofer', rol: 'ROL_CONDUCTOR' };

    await assert.rejects(
      () => crearRemolqueAuditado(db, chofer, { matricula: 'R-9999-ZZZ', tipo_caja: 'FURGON', carga_max: 20 }),
      (err) => err.status === 403
    );

    const r = await crearRemolqueAuditado(db, admin, { matricula: 'R-9999-ZZZ', tipo_caja: 'FURGON', carga_max: 20 });
    await actualizarRemolqueAuditado(db, admin, r.id_remolque, { carga_max: 22 });
    await desactivarRemolqueAuditado(db, admin, r.id_remolque);

    const logs = db.prepare("SELECT accion FROM log_auditoria WHERE entidad = 'remolque' ORDER BY id_log ASC").all();
    assert.deepEqual(logs.map((l) => l.accion), ['INSERT', 'UPDATE', 'UPDATE']);
  });
});
