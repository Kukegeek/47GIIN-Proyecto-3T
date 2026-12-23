/**
 * Tests unitarios de TTTRUCKS-96 (Subtarea 3 de TTTRUCKS-93):
 * Cálculo de consumos medios (L/100 km) y detección de discrepancias frente a ficha técnica.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { crearRepostaje } from '../../src/combustible/repostaje-crud.js';
import {
  FEATURE_FLAG_TTTRUCKS_96,
  NIVELES_DISCREPANCIA,
  calcularConsumoMedioRealL100km,
  evaluarDiscrepanciaConsumo,
  analizarConsumoYDiscrepanciasVehiculo,
  auditarDiscrepanciasFlota,
} from '../../src/combustible/detector-discrepancias.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

describe('TTTRUCKS-93 Subtarea TTTRUCKS-96 — Consumos medios (L/100 km) y detector de discrepancias', () => {
  it('calcula L/100 km y clasifica NORMAL, AVISO_SOBRECONSUMO, ALERTA_CRITICA y ANOMALIA_SUBCONSUMO', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_96.flag, 'FF_TTTRUCKS_96_DETECTOR_DISCREPANCIAS');
    assert.equal(calcularConsumoMedioRealL100km(310, 1000), 31);

    assert.equal(evaluarDiscrepanciaConsumo(31.5, 30).nivel, NIVELES_DISCREPANCIA.NORMAL);
    assert.equal(evaluarDiscrepanciaConsumo(34.5, 30).nivel, NIVELES_DISCREPANCIA.AVISO_SOBRECONSUMO);
    assert.equal(evaluarDiscrepanciaConsumo(38.0, 30).nivel, NIVELES_DISCREPANCIA.ALERTA_CRITICA);
    assert.equal(evaluarDiscrepanciaConsumo(21.0, 30).nivel, NIVELES_DISCREPANCIA.ANOMALIA_SUBCONSUMO);
  });

  it('detecta sobreconsumo crítico en flota comparando repostajes consecutivos contra vehiculo.consumo_medio', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(SCHEMA_SQL);
    db.exec(`
      INSERT INTO usuario (username, password_hash, salt, nombre, rol)
      VALUES ('cond1', 'h', 's', 'Carlos', 'ROL_CONDUCTOR');
      INSERT INTO vehiculo (matricula, marca, modelo, mma, consumo_medio, km_actuales)
      VALUES ('1111-BBB', 'Volvo', 'FH', 40000, 30.0, 100000),
             ('2222-CCC', 'MAN', 'TGX', 40000, 30.0, 50000);
    `);

    // Vehículo 1: consumo nominal ~30.5 L/100 km (NORMAL)
    await crearRepostaje(db, { id_vehiculo: 1, id_usuario: 1, litros: 300, precio_litro: 1.45, odometro_km: 100000 });
    await crearRepostaje(db, { id_vehiculo: 1, id_usuario: 1, litros: 305, precio_litro: 1.45, odometro_km: 101000 });

    // Vehículo 2: sobreconsumo severo 39.0 L/100 km (+30% sobre ficha 30.0 -> ALERTA_CRITICA)
    await crearRepostaje(db, { id_vehiculo: 2, id_usuario: 1, litros: 300, precio_litro: 1.45, odometro_km: 50000 });
    await crearRepostaje(db, { id_vehiculo: 2, id_usuario: 1, litros: 390, precio_litro: 1.45, odometro_km: 51000 });

    const analisisV2 = await analizarConsumoYDiscrepanciasVehiculo(db, 2);
    assert.equal(analisisV2.evaluacion_global.consumo_real_l100km, 39);
    assert.equal(analisisV2.evaluacion_global.nivel, NIVELES_DISCREPANCIA.ALERTA_CRITICA);
    assert.equal(analisisV2.evaluacion_global.es_discrepancia, true);

    const flota = await auditarDiscrepanciasFlota(db);
    assert.equal(flota.total_vehiculos, 2);
    assert.equal(flota.con_discrepancia, 1);
    assert.equal(flota.criticos, 1);
    assert.equal(flota.resultados[0].matricula, '2222-CCC'); // Ordenado por severidad
  });
});
