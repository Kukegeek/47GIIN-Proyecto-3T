/**
 * Tests unitarios de TTTRUCKS-90 (Subtarea 2 de TTTRUCKS-88):
 * Algoritmo de filtrado espacial sobre corredor de 20 km del trazado OSRM.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  FEATURE_FLAG_TTTRUCKS_90,
  distanciaPuntoASegmentoKm,
  filtrarEstacionesEnCorredor,
} from '../../src/combustible/corredor-espacial.js';

// Trazado simplificado Murcia -> Madrid -> Bilbao
const POLILINEA_MURCIA_BILBAO = [
  [37.9922, -1.1307], // Murcia
  [38.9943, -1.8585], // Albacete
  [40.4168, -3.7038], // Madrid
  [41.1325, -3.5818], // Somosierra
  [42.3439, -3.6969], // Burgos
  [43.2630, -2.9350], // Bilbao
];

describe('TTTRUCKS-88 Subtarea TTTRUCKS-90 — Filtrado espacial sobre corredor de 20 km (OSRM)', () => {
  it('expone feature flag FF_TTTRUCKS_90_CORREDOR_20KM y respeta su desactivación', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_90.flag, 'FF_TTTRUCKS_90_CORREDOR_20KM');
    assert.throws(
      () => filtrarEstacionesEnCorredor([], POLILINEA_MURCIA_BILBAO, {
        flags: { FF_TTTRUCKS_90_CORREDOR_20KM: false },
      }),
      /deshabilitado/
    );
  });

  it('calcula con precisión la distancia perpendicular de un punto a un segmento geodésico', () => {
    const a = { lat: 40.0, lon: -3.7 };
    const b = { lat: 41.0, lon: -3.7 };
    const sobreLinea = distanciaPuntoASegmentoKm({ lat: 40.5, lon: -3.7 }, a, b);
    assert.ok(sobreLinea.distanciaKm < 0.05);
    assert.ok(sobreLinea.t > 0.45 && sobreLinea.t < 0.55);

    // ~0.18° en longitud a lat 40.5° son aprox. 15.2 km
    const desplazado = distanciaPuntoASegmentoKm({ lat: 40.5, lon: -3.52 }, a, b);
    assert.ok(desplazado.distanciaKm > 14 && desplazado.distanciaKm < 16.5);
  });

  it('filtra estaciones dentro de 20 km y excluye estaciones fuera del corredor', () => {
    const estaciones = [
      { codigo_miteco: 'E1', rotulo: 'En ruta Madrid', lat: 40.42, lon: -3.70, precio_gasoleo_a: 1.49 },
      { codigo_miteco: 'E2', rotulo: 'A 10 km de Burgos', lat: 42.34, lon: -3.57, precio_gasoleo_a: 1.44 },
      { codigo_miteco: 'E3', rotulo: 'Fuera en Sevilla', lat: 37.3891, lon: -5.9845, precio_gasoleo_a: 1.25 },
      { codigo_miteco: 'E4', rotulo: 'Fuera en Barcelona', lat: 41.3874, lon: 2.1686, precio_gasoleo_a: 1.29 },
      { codigo_miteco: 'E5', rotulo: 'A ~35 km de ruta', lat: 40.42, lon: -3.28, precio_gasoleo_a: 1.30 },
    ];

    const { estacionesEnCorredor, estadisticas } = filtrarEstacionesEnCorredor(
      estaciones,
      POLILINEA_MURCIA_BILBAO,
      { radioKm: 20 }
    );

    const ids = estacionesEnCorredor.map((e) => e.codigo_miteco);
    assert.deepEqual(ids, ['E1', 'E2']);
    assert.ok(estacionesEnCorredor[0].distancia_corredor_km < 1);
    assert.ok(estacionesEnCorredor[1].distancia_corredor_km > 8 && estacionesEnCorredor[1].distancia_corredor_km < 13);
    assert.ok(estacionesEnCorredor[1].desvio_km > estacionesEnCorredor[1].distancia_corredor_km * 2);
    assert.equal(estadisticas.dentroCorredor, 2);
    assert.ok(estadisticas.descartadasBbox >= 2);
  });

  it('escanea > 11.500 estaciones sintéticas en menos de 150 ms gracias a la poda por Bounding Box', () => {
    const catalogoMasivo = [];
    for (let i = 0; i < 11_600; i += 1) {
      catalogoMasivo.push({
        codigo_miteco: `M-${i}`,
        rotulo: `Estación ${i}`,
        lat: 36.0 + (i % 800) * 0.01,
        lon: -9.0 + Math.floor(i / 800) * 0.85,
        precio_gasoleo_a: 1.4 + (i % 25) * 0.01,
      });
    }

    const { estadisticas } = filtrarEstacionesEnCorredor(catalogoMasivo, POLILINEA_MURCIA_BILBAO, {
      radioKm: 20,
    });
    assert.equal(estadisticas.totalEvaluadas, 11_600);
    assert.ok(estadisticas.latenciaMs < 150, `Latencia excesiva: ${estadisticas.latenciaMs} ms`);
    assert.ok(estadisticas.dentroCorredor > 0);
  });
});
