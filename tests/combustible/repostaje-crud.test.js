/**
 * Tests unitarios de TTTRUCKS-94 (Subtarea 1 de TTTRUCKS-93):
 * CRUD 05 (`repostaje`): alta con cálculo exacto de importe, consulta filtrada, actualización y anulación lógica.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import {
  FEATURE_FLAG_TTTRUCKS_94,
  calcularImporteRepostaje,
  crearRepostaje,
  obtenerRepostajePorId,
  listarRepostajes,
  actualizarRepostaje,
  anularRepostaje,
  crearRepostajeAuditado,
  anularRepostajeAuditado,
} from '../../src/combustible/repostaje-crud.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

function crearDbConSemilla() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, apellidos, email, rol)
    VALUES ('cond1', 'h', 's', 'Carlos', 'Ruiz', 'c@3t.es', 'ROL_CONDUCTOR'),
           ('admin1', 'h', 's', 'Jesús', 'Navarro', 'a@3t.es', 'ROL_ADMIN');
    INSERT INTO vehiculo (matricula, marca, modelo, mma, consumo_medio, km_actuales, id_conductor)
    VALUES ('4821-MCD', 'Volvo', 'FH16', 40000, 31.5, 120000, 1);
    INSERT INTO estacion_serv (codigo_miteco, rotulo, direccion, lat, lon, precio_gasoleo_a, vigencia_precios)
    VALUES ('4375', 'Plenoil A-1', 'KM 45', 40.73, -3.58, 1.449, '2026-12-22T10:00:00.000Z');
    INSERT INTO ruta (id_usuario, id_vehiculo, nombre_ruta, origen_texto, origen_lat, origen_lon, destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos, fecha_salida)
    VALUES (1, 1, 'Murcia -> Bilbao', 'Murcia', 37.99, -1.13, 'Bilbao', 43.26, -2.93, 782, 32000, '2026-12-22T06:00:00.000Z');
  `);
  return db;
}

describe('TTTRUCKS-93 Subtarea TTTRUCKS-94 — CRUD 05 (repostaje)', () => {
  it('calcula exactamente importe_total y ejecuta el ciclo CREATE, READ, UPDATE y DELETE lógico', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_94.flag, 'FF_TTTRUCKS_94_CRUD_REPOSTAJE');
    assert.equal(calcularImporteRepostaje(320.5, 1.449), 464.4);

    const db = crearDbConSemilla();

    const creado = await crearRepostaje(db, {
      id_ruta: 1,
      id_vehiculo: 1,
      id_usuario: 1,
      id_estacion: 1,
      litros: 320.5,
      precio_litro: 1.449,
      odometro_km: 120780,
      num_ticket: 'TK-2026-0001',
      fecha_hora: '2026-12-22T12:00:00.000Z',
    });

    assert.equal(creado.importe_total, 464.4);
    assert.equal(creado.odometro_km, 120780);

    // El odómetro del vehículo se actualiza automáticamente
    const veh = db.prepare('SELECT km_actuales FROM vehiculo WHERE id_vehiculo = 1;').get();
    assert.equal(veh.km_actuales, 120780);

    const leido = await obtenerRepostajePorId(db, creado.id_repostaje);
    assert.equal(leido.vehiculo_matricula, '4821-MCD');
    assert.equal(leido.estacion_rotulo, 'Plenoil A-1');

    // UPDATE recalcula importe_total automáticamente
    const act = await actualizarRepostaje(db, creado.id_repostaje, {
      litros: 350,
      precio_litro: 1.40,
    });
    assert.equal(act.litros, 350);
    assert.equal(act.importe_total, 490);

    // Filtros de lectura
    const porRuta = await listarRepostajes(db, { id_ruta: 1, id_vehiculo: 1 });
    assert.equal(porRuta.length, 1);

    // Anulación lógica (activo = 0)
    const anulado = await anularRepostaje(db, creado.id_repostaje);
    assert.equal(anulado.activo, 0);
    const activos = await listarRepostajes(db, { id_vehiculo: 1 });
    assert.equal(activos.length, 0);
  });

  it('aplica RBAC y auditoría inmutable: conductor puede dar de alta ticket, solo admin puede anular', async () => {
    const db = crearDbConSemilla();
    await inicializarMatrizPermisos(db);

    const sesionCond = { id_usuario: 1, username: 'cond1', rol: 'ROL_CONDUCTOR' };
    const sesionAdmin = { id_usuario: 2, username: 'admin1', rol: 'ROL_ADMIN' };

    const t = await crearRepostajeAuditado(db, sesionCond, {
      id_vehiculo: 1,
      id_usuario: 1,
      litros: 200,
      precio_litro: 1.50,
      odometro_km: 120500,
      num_ticket: 'TK-RBAC-1',
    });
    assert.equal(t.importe_total, 300);

    await assert.rejects(
      () => anularRepostajeAuditado(db, sesionCond, t.id_repostaje),
      /403 Forbidden/
    );

    const anulado = await anularRepostajeAuditado(db, sesionAdmin, t.id_repostaje);
    assert.equal(anulado.activo, 0);

    const logs = db.prepare("SELECT * FROM log_auditoria WHERE entidad = 'repostaje';").all();
    assert.equal(logs.length, 2);
  });
});
