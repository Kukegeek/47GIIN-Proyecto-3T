/**
 * Tests unitarios de TTTRUCKS-95 (Subtarea 2 de TTTRUCKS-93):
 * Auditoría histórica de consumos reales por vehículo, conductor y ruta.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import { crearRepostajeAuditado } from '../../src/combustible/repostaje-crud.js';
import {
  FEATURE_FLAG_TTTRUCKS_95,
  obtenerResumenConsumoPorVehiculo,
  obtenerResumenConsumoPorConductor,
  obtenerResumenConsumoPorRuta,
  generarAuditoriaHistoricaConsumos,
} from '../../src/combustible/auditoria-consumos.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

describe('TTTRUCKS-93 Subtarea TTTRUCKS-95 — Auditoría histórica de consumos por vehículo, conductor y ruta', () => {
  it('agrega litros, importes, precios medios ponderados y trazas de log_auditoria correctamente', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_95.flag, 'FF_TTTRUCKS_95_AUDITORIA_CONSUMOS');

    const db = new DatabaseSync(':memory:');
    db.exec(SCHEMA_SQL);
    await inicializarMatrizPermisos(db);
    db.exec(`
      INSERT INTO usuario (username, password_hash, salt, nombre, apellidos, email, rol)
      VALUES ('cond1', 'h', 's', 'Ana', 'López', 'ana@3t.es', 'ROL_CONDUCTOR'),
             ('cond2', 'h', 's', 'Luis', 'Martín', 'luis@3t.es', 'ROL_CONDUCTOR');
      INSERT INTO vehiculo (matricula, marca, modelo, mma, consumo_medio, km_actuales)
      VALUES ('4821-MCD', 'Volvo', 'FH16', 40000, 31.0, 100000),
             ('5510-KLM', 'Scania', 'R500', 40000, 30.0, 80000);
      INSERT INTO ruta (id_usuario, id_vehiculo, nombre_ruta, origen_texto, origen_lat, origen_lon, destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos, fecha_salida)
      VALUES (1, 1, 'Murcia -> Bilbao', 'Murcia', 37.99, -1.13, 'Bilbao', 43.26, -2.93, 780, 32000, '2026-12-20T06:00:00.000Z');
    `);

    const sAna = { id_usuario: 1, username: 'cond1', rol: 'ROL_CONDUCTOR' };
    const sLuis = { id_usuario: 2, username: 'cond2', rol: 'ROL_CONDUCTOR' };

    await crearRepostajeAuditado(db, sAna, {
      id_ruta: 1, id_vehiculo: 1, id_usuario: 1, litros: 250, precio_litro: 1.40, odometro_km: 100780, fecha_hora: '2026-12-20T14:00:00.000Z',
    });
    await crearRepostajeAuditado(db, sAna, {
      id_vehiculo: 1, id_usuario: 1, litros: 300, precio_litro: 1.50, odometro_km: 101780, fecha_hora: '2026-12-21T16:00:00.000Z',
    });
    await crearRepostajeAuditado(db, sLuis, {
      id_vehiculo: 2, id_usuario: 2, litros: 200, precio_litro: 1.45, odometro_km: 80650, fecha_hora: '2026-12-22T10:00:00.000Z',
    });

    const porVeh = await obtenerResumenConsumoPorVehiculo(db);
    assert.equal(porVeh.length, 2);
    assert.equal(porVeh[0].matricula, '4821-MCD');
    assert.equal(porVeh[0].total_litros, 550);
    assert.equal(porVeh[0].total_importe_eur, 800);
    assert.equal(porVeh[0].km_recorridos_odometro, 1000);

    const porCond = await obtenerResumenConsumoPorConductor(db);
    assert.equal(porCond.length, 2);
    assert.equal(porCond[0].nombre_completo, 'Ana López');

    const porRuta = await obtenerResumenConsumoPorRuta(db);
    assert.equal(porRuta.length, 1);
    assert.equal(porRuta[0].consumo_estimado_ruta_l100km, 32.05);

    const informe = await generarAuditoriaHistoricaConsumos(db);
    assert.equal(informe.resumen_global.total_tickets, 3);
    assert.equal(informe.resumen_global.total_litros, 750);
    assert.equal(informe.resumen_global.total_importe_eur, 1090);
    assert.equal(informe.resumen_global.eventos_log_auditoria, 3);
  });
});
