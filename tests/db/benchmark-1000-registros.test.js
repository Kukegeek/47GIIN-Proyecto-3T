/**
 * Benchmark de Inserción Masiva y Consulta Filtrada de 1.000 Registros — TTTRUCKS-99 (Subtarea 2 de TTTRUCKS-97)
 * Verifica que el alta transaccional de 1.000 estaciones MITECO y su consulta indexada por coste neto
 * se completen holgadamente por debajo del umbral de 100 ms (CP-01 / Sección 11.3).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

describe('TTTRUCKS-97 Subtarea TTTRUCKS-99 — Benchmark de 1.000 registros en < 100 ms', () => {
  it('inserta 1.000 registros transaccionalmente y ejecuta consulta filtrada indexada en < 100 ms', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(SCHEMA_SQL);

    const insertStmt = db.prepare(`
      INSERT INTO estacion_serv (
        codigo_miteco, rotulo, direccion, localidad, provincia,
        lat, lon, precio_gasoleo_a, precio_adblue, desvio_km, coste_neto, vigencia_precios, activo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1);
    `);

    const t0 = performance.now();
    db.exec('BEGIN TRANSACTION;');
    for (let i = 1; i <= 1000; i += 1) {
      const precio = Number((1.35 + (i % 45) * 0.01).toFixed(3));
      const desvio = Number(((i % 20) * 0.8).toFixed(2));
      const costeNeto = Number((300 * precio + desvio * 0.9).toFixed(2));
      insertStmt.run(
        `BM-${i}`,
        i % 3 === 0 ? 'PLENOIL' : i % 3 === 1 ? 'REPSOL' : 'BALLENOIL',
        `AUTOVIA KM ${i}`,
        'MADRID',
        i % 2 === 0 ? 'MADRID' : 'MURCIA',
        37.9 + (i % 500) * 0.01,
        -3.7 + (i % 100) * 0.01,
        precio,
        0.88,
        desvio,
        costeNeto,
        '2026-12-22T10:00:00.000Z'
      );
    }
    db.exec('COMMIT;');
    const tiempoInsercionMs = performance.now() - t0;

    const t1 = performance.now();
    const filtrados = db
      .prepare(`
        SELECT id_estacion, codigo_miteco, rotulo, precio_gasoleo_a, coste_neto
        FROM estacion_serv
        WHERE activo = 1 AND precio_gasoleo_a <= ? AND coste_neto <= ?
        ORDER BY coste_neto ASC
        LIMIT 25;
      `)
      .all(1.45, 450);
    const tiempoConsultaMs = performance.now() - t1;

    const totalMs = tiempoInsercionMs + tiempoConsultaMs;
    const totalRegistros = db.prepare('SELECT COUNT(*) AS n FROM estacion_serv;').get().n;

    assert.equal(totalRegistros, 1000);
    assert.ok(filtrados.length > 0 && filtrados.length <= 25);
    assert.ok(filtrados[0].coste_neto <= filtrados[filtrados.length - 1].coste_neto);
    assert.ok(
      totalMs < 100,
      `Benchmark excedió 100 ms: inserción=${tiempoInsercionMs.toFixed(2)} ms, consulta=${tiempoConsultaMs.toFixed(2)} ms, total=${totalMs.toFixed(2)} ms`
    );
  });
});
