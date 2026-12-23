/**
 * Tests unitarios de TTTRUCKS-91 (Subtarea 3 de TTTRUCKS-88):
 * Función matemática de coste neto combinado (precio/litro + coste por km de desvío).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  FEATURE_FLAG_TTTRUCKS_91,
  calcularCosteNetoEstacion,
  seleccionarEstacionOptima,
} from '../../src/combustible/coste-neto.js';

describe('TTTRUCKS-88 Subtarea TTTRUCKS-91 — Función matemática de coste neto combinado', () => {
  it('expone feature flag FF_TTTRUCKS_91_COSTE_NETO y bloquea si está deshabilitado', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_91.flag, 'FF_TTTRUCKS_91_COSTE_NETO');
    assert.throws(
      () => calcularCosteNetoEstacion({ precio_gasoleo_a: 1.5, desvio_km: 2 }, {
        flags: { FF_TTTRUCKS_91_COSTE_NETO: false },
      }),
      /deshabilitado/
    );
  });

  it('calcula exactamente el coste neto combinando repostaje, combustible de desvío, coste operativo y AdBlue', () => {
    // 300 L * 1.50 = 450.00 €
    // Desvío 10 km con 30 L/100km -> 3 L * 1.50 = 4.50 € + 10 km * 0.50 €/km = 5.00 € -> desvío = 9.50 €
    // AdBlue: 20 L * 0.90 = 18.00 €
    // Total esperado: 477.50 €
    const res = calcularCosteNetoEstacion(
      { codigo_miteco: '101', rotulo: 'Plenoil', precio_gasoleo_a: 1.5, precio_adblue: 0.9, desvio_km: 10 },
      { litrosRepostaje: 300, consumoL100Km: 30, costeOperativoKm: 0.5, litrosAdblue: 20 }
    );

    assert.equal(res.coste_neto, 477.5);
    assert.equal(res.desglose_coste.coste_repostaje_eur, 450);
    assert.equal(res.desglose_coste.coste_desvio_total_eur, 9.5);
    assert.equal(res.desglose_coste.coste_adblue_eur, 18);
  });

  it('penaliza una gasolinera aparentemente más barata si el desvío kilométrico encarece el coste neto', () => {
    const candidatas = [
      // Más barata por litro (1.42 €/L), pero a 36 km de desvío ida y vuelta
      { codigo_miteco: 'BARATA_LEJOS', rotulo: 'LowCost Lejana', precio_gasoleo_a: 1.42, desvio_km: 36 },
      // Un poco más cara (1.45 €/L), pero pegada a la autovía (1 km desvío)
      { codigo_miteco: 'OPTIMA_AUTOVIA', rotulo: 'Área Autovía A-1', precio_gasoleo_a: 1.45, desvio_km: 1 },
      // Cara y sin desvío
      { codigo_miteco: 'CARA_AUTOVIA', rotulo: 'Premium A-1', precio_gasoleo_a: 1.68, desvio_km: 0.5 },
    ];

    const { optima, ranking, resumen } = seleccionarEstacionOptima(candidatas, {
      litrosRepostaje: 300,
      consumoL100Km: 32,
      costeOperativoKm: 0.45,
    });

    assert.equal(optima.codigo_miteco, 'OPTIMA_AUTOVIA');
    assert.equal(ranking[0].posicion_ranking, 1);
    assert.ok(ranking[0].coste_neto < ranking[1].coste_neto);
    assert.ok(resumen.ahorroVsPeorEur > 50);
  });
});
