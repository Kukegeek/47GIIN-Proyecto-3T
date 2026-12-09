/**
 * Pruebas unitarias y de integración — TTTRUCKS-65 (Subtarea 2 de TTTRUCKS-63)
 * Motor de cálculo de fechas de expiración UTC, clasificación tri-color (VERDE >= 30d,
 * AMARILLO 0..29d, ROJO < 0d), lotes ordenados por prioridad y sincronización en SQLite.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_65,
  UMBRAL_PROXIMO_DIAS_DEFECTO,
  NIVELES_SEMAFORO,
  calcularDiasHastaVencimiento,
  evaluarEstadoSemaforo,
  clasificarLoteDocumentos,
  sincronizarSemaforosEnBaseDatos,
} from '../../src/documentacion/semaforo-motor.js';

describe('TTTRUCKS-63 Subtarea TTTRUCKS-65 - Motor de expiración y clasificación tri-color', () => {
  const REF = '2026-12-09T10:00:00.000Z';

  it('expone feature flag FF_TTTRUCKS_65_MOTOR_SEMAFORO y bloquea si está deshabilitado', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_65.flag, 'FF_TTTRUCKS_65_MOTOR_SEMAFORO');
    assert.equal(UMBRAL_PROXIMO_DIAS_DEFECTO, 30);

    assert.throws(
      () => evaluarEstadoSemaforo('2026-12-24', { fechaReferencia: REF, flags: { FF_TTTRUCKS_65_MOTOR_SEMAFORO: false } }),
      /FF_TTTRUCKS_65_MOTOR_SEMAFORO.*deshabilitado/i
    );
  });

  it('clasifica exactamente los umbrales: -1d ROJO, 0d AMARILLO, 15d AMARILLO, 29d AMARILLO, 30d VERDE', () => {
    const eVencido = evaluarEstadoSemaforo('2026-12-08', { fechaReferencia: REF });
    assert.equal(eVencido.diasRestantes, -1);
    assert.equal(eVencido.estadoSemaforo, 'ROJO');
    assert.equal(eVencido.vencido, true);
    assert.equal(eVencido.requiereAccionInmediata, true);

    const eHoy = evaluarEstadoSemaforo('2026-12-09', { fechaReferencia: REF });
    assert.equal(eHoy.diasRestantes, 0);
    assert.equal(eHoy.estadoSemaforo, 'AMARILLO');
    assert.match(eHoy.mensaje, /vence hoy/i);

    const e15 = evaluarEstadoSemaforo('2026-12-24', { fechaReferencia: REF });
    assert.equal(e15.diasRestantes, 15);
    assert.equal(e15.estadoSemaforo, 'AMARILLO');
    assert.equal(e15.nivel, NIVELES_SEMAFORO.AMARILLO);

    const e29 = evaluarEstadoSemaforo('2027-01-07', { fechaReferencia: REF });
    assert.equal(e29.diasRestantes, 29);
    assert.equal(e29.estadoSemaforo, 'AMARILLO');

    const e30 = evaluarEstadoSemaforo('2027-01-08', { fechaReferencia: REF });
    assert.equal(e30.diasRestantes, 30);
    assert.equal(e30.estadoSemaforo, 'VERDE');
    assert.equal(e30.vigente, true);
    assert.equal(e30.requiereAccionInmediata, false);
  });

  it('calcula días naturales UTC sin errores de DST y ordena lotes por prioridad (ROJO -> AMARILLO -> VERDE)', () => {
    // Cruce de cambio horario europeo (marzo) mantiene cálculo exacto de días naturales UTC
    assert.equal(calcularDiasHastaVencimiento('2026-04-01', '2026-03-25'), 7);

    const lote = [
      { id_documento: 1, tipo_documento: 'SEGURO', fecha_vencimiento: '2027-06-01', coste: 1200 },
      { id_documento: 2, tipo_documento: 'ITV', fecha_vencimiento: '2026-12-24', coste: 68.5 },
      { id_documento: 3, tipo_documento: 'TACOGRAFO_CALIBRACION', fecha_vencimiento: '2026-11-30', coste: 140 },
      { id_documento: 4, tipo_documento: 'CAP_ADR', fecha_vencimiento: '2026-12-12', coste: 190 },
    ];

    const res = clasificarLoteDocumentos(lote, { fechaReferencia: REF });
    assert.deepEqual(
      res.ordenados.map((d) => [d.id_documento, d.estado_semaforo_calculado]),
      [
        [3, 'ROJO'],
        [4, 'AMARILLO'],
        [2, 'AMARILLO'],
        [1, 'VERDE'],
      ]
    );
    assert.equal(res.resumen.total, 4);
    assert.equal(res.resumen.rojos, 1);
    assert.equal(res.resumen.amarillos, 2);
    assert.equal(res.resumen.verdes, 1);
    assert.equal(res.resumen.porcentajeCumplimiento, 75);
    assert.equal(res.resumen.costeRenovacionPendiente, 398.5);
  });

  it('sincroniza automáticamente estado_semaforo en SQLite cuando avanza la fecha del calendario', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8'));
    db.exec(`
      INSERT INTO vehiculo (matricula, marca, modelo, mma) VALUES ('4521-LKM', 'Volvo', 'FH 500', 40.0);
      INSERT INTO documento (id_vehiculo, tipo_documento, fecha_vencimiento, estado_semaforo, activo) VALUES
        (1, 'ITV', '2026-12-24', 'VERDE', 1),
        (1, 'SEGURO', '2026-12-01', 'AMARILLO', 1),
        (1, 'TARJETA_TRANSPORTE', '2027-08-01', 'VERDE', 1);
    `);

    const sync = await sincronizarSemaforosEnBaseDatos(db, { fechaReferencia: REF });
    assert.equal(sync.evaluados, 3);
    assert.equal(sync.actualizados, 2);

    const estados = db.prepare('SELECT id_documento, estado_semaforo FROM documento ORDER BY id_documento ASC').all();
    assert.deepEqual(
      estados.map((e) => [e.id_documento, e.estado_semaforo]),
      [
        [1, 'AMARILLO'],
        [2, 'ROJO'],
        [3, 'VERDE'],
      ]
    );
  });
});
