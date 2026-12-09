/**
 * Pruebas unitarias y de integración — TTTRUCKS-60 (Subtarea 1 de TTTRUCKS-59)
 * CRUD 06 (`vehiculo`): CREATE, READ catálogo/filtros, UPDATE (km, estado activo/taller, conductor),
 * DELETE (baja lógica preservando historial de rutas) + RBAC/Auditoría y feature flag.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_60,
  crearVehiculo,
  obtenerVehiculoPorId,
  obtenerVehiculoPorMatricula,
  listarVehiculos,
  actualizarVehiculo,
  bajaLogicaVehiculo,
  reactivarVehiculo,
  crearVehiculoAuditado,
  actualizarVehiculoAuditado,
  bajaLogicaVehiculoAuditada,
} from '../../src/flota/vehiculo-crud.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';

function crearBaseFlota() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8'));
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
      ('admin', 'h1', 's1', 'Admin Flota', 'ROL_ADMIN'),
      ('chofer1', 'h2', 's2', 'Carlos Gómez', 'ROL_CONDUCTOR'),
      ('chofer2', 'h3', 's3', 'Elena Ruiz', 'ROL_CONDUCTOR');
  `);
  return db;
}

describe('TTTRUCKS-59 Subtarea TTTRUCKS-60 - CRUD 06 Cabezas Tractoras (vehiculo)', () => {
  let db;

  beforeEach(async () => {
    db = crearBaseFlota();
    await inicializarMatrizPermisos(db);
  });

  it('expone feature flag FF_TTTRUCKS_60_CRUD_VEHICULO y bloquea si está deshabilitado', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_60.flag, 'FF_TTTRUCKS_60_CRUD_VEHICULO');
    await assert.rejects(
      () => listarVehiculos(db, { flags: { FF_TTTRUCKS_60_CRUD_VEHICULO: false } }),
      /FF_TTTRUCKS_60_CRUD_VEHICULO.*deshabilitado/i
    );
  });

  it('CREATE y READ: da de alta tractoras con matrícula única, consulta individual y catálogo filtrado', async () => {
    const v1 = await crearVehiculo(db, {
      matricula: '1234-bcd',
      marca: 'Volvo',
      modelo: 'FH 500',
      mma: 40.0,
      consumo_medio: 28.8,
      km_actuales: 120500,
      id_conductor: 2,
    });
    await crearVehiculo(db, {
      matricula: '5678-FGH',
      marca: 'Scania',
      modelo: 'R 450',
      mma: 40.0,
      consumo_medio: 29.4,
      estado: 'TALLER',
    });

    assert.equal(v1.matricula, '1234-BCD');
    assert.equal(v1.conductor_nombre, 'Carlos Gómez');
    assert.equal(v1.estado, 'ACTIVO');

    await assert.rejects(
      () => crearVehiculo(db, { matricula: '1234-BCD', marca: 'MAN', modelo: 'TGX', mma: 40 }),
      /Ya existe un vehículo registrado/i
    );

    const porMat = await obtenerVehiculoPorMatricula(db, '1234-bcd');
    assert.equal(porMat.id_vehiculo, v1.id_vehiculo);

    const enTaller = await listarVehiculos(db, { estado: 'TALLER' });
    assert.equal(enTaller.length, 1);
    assert.equal(enTaller[0].marca, 'Scania');

    const porMarca = await listarVehiculos(db, { marca: 'volvo' });
    assert.equal(porMarca.length, 1);
  });

  it('UPDATE: edita km, estado activo/taller y reasigna conductor protegiendo contra retroceso de odómetro', async () => {
    const v = await crearVehiculo(db, {
      matricula: '2222-KLM',
      marca: 'Mercedes-Benz',
      modelo: 'Actros 1851',
      mma: 40.0,
      km_actuales: 50000,
      id_conductor: 2,
    });

    await assert.rejects(
      () => actualizarVehiculo(db, v.id_vehiculo, { km_actuales: 45000 }),
      /No se permite reducir el odómetro/i
    );

    const act = await actualizarVehiculo(db, v.id_vehiculo, {
      km_actuales: 54200.5,
      estado: 'TALLER',
      id_conductor: 3,
    });

    assert.equal(act.km_actuales, 54200.5);
    assert.equal(act.estado, 'TALLER');
    assert.equal(act.id_conductor, 3);
    assert.equal(act.conductor_nombre, 'Elena Ruiz');
    assert.equal(act.activo, 1);
  });

  it('DELETE: baja lógica marca INACTIVO y activo=0 preservando historial de rutas, con opción de reactivar', async () => {
    const v = await crearVehiculo(db, {
      matricula: '9001-XYZ',
      marca: 'DAF',
      modelo: 'XG+',
      mma: 40.0,
    });

    db.exec(`
      INSERT INTO ruta (
        id_usuario, id_vehiculo, nombre_ruta, origen_texto, origen_lat, origen_lon,
        destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos, fecha_salida
      ) VALUES (
        1, ${v.id_vehiculo}, 'Murcia - Madrid', 'Murcia', 37.99, -1.13,
        'Madrid', 40.41, -3.70, 397.3, 16080, '2026-12-08T08:00:00.000Z'
      );
    `);

    const baja = await bajaLogicaVehiculo(db, v.id_vehiculo);
    assert.equal(baja.activo, 0);
    assert.equal(baja.estado, 'INACTIVO');

    assert.equal((await listarVehiculos(db)).length, 0);
    assert.equal((await listarVehiculos(db, { soloActivos: false })).length, 1);

    const rutas = db.prepare('SELECT * FROM ruta WHERE id_vehiculo = ?').all(v.id_vehiculo);
    assert.equal(rutas.length, 1);

    const reactivado = await reactivarVehiculo(db, v.id_vehiculo);
    assert.equal(reactivado.activo, 1);
    assert.equal(reactivado.estado, 'ACTIVO');
    assert.ok(await obtenerVehiculoPorId(db, v.id_vehiculo));
  });

  it('RBAC y auditoría: bloquea a ROL_CONDUCTOR y registra eventos INSERT/UPDATE de ROL_ADMIN', async () => {
    const admin = { id_usuario: 1, username: 'admin', rol: 'ROL_ADMIN' };
    const chofer = { id_usuario: 2, username: 'chofer1', rol: 'ROL_CONDUCTOR' };

    await assert.rejects(
      () => crearVehiculoAuditado(db, chofer, { matricula: '7777-BBB', marca: 'Iveco', modelo: 'S-Way', mma: 40 }),
      (err) => err.status === 403
    );

    const creado = await crearVehiculoAuditado(db, admin, { matricula: '7777-BBB', marca: 'Iveco', modelo: 'S-Way', mma: 40 });
    await actualizarVehiculoAuditado(db, admin, creado.id_vehiculo, { estado: 'TALLER' });
    await bajaLogicaVehiculoAuditada(db, admin, creado.id_vehiculo);

    const logs = db.prepare("SELECT accion FROM log_auditoria WHERE entidad = 'vehiculo' ORDER BY id_log ASC").all();
    assert.deepEqual(logs.map((l) => l.accion), ['INSERT', 'UPDATE', 'UPDATE']);
  });
});
