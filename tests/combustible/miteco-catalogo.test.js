/**
 * Tests unitarios de TTTRUCKS-89 (Subtarea 1 de TTTRUCKS-88):
 * Ingesta, parseo (Zentinell Energy Worker + MITECO directo), descompresión gzip y validación de vigencia (< 24 h).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';

import {
  FEATURE_FLAG_TTTRUCKS_89,
  FUEL_ENDPOINTS,
  MitecoCatalogoError,
  parsearNumeroEspanol,
  parsearFechaCatalogo,
  validarVigenciaCatalogo,
  parsearCatalogoCombustible,
  ClienteCatalogoMiteco,
} from '../../src/combustible/miteco-catalogo.js';

function crearPayloadZentinell(generatedAt, estaciones = []) {
  return {
    metadata: {
      country: 'ES',
      source: 'MITECO + OpenStreetMap + Comunidad Zentinell',
      generatedAt,
      counts: { terrestrial: estaciones.length, maritime: 0, total: estaciones.length },
    },
    terrestrial: estaciones,
    maritime: [],
  };
}

describe('TTTRUCKS-88 Subtarea TTTRUCKS-89 — Ingesta, parseo y vigencia (< 24 h) catálogo MITECO/Zentinell', () => {
  it('expone feature flag FF_TTTRUCKS_89_CATALOGO_MITECO y bloquea cuando está deshabilitado', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_89.flag, 'FF_TTTRUCKS_89_CATALOGO_MITECO');
    assert.ok(FUEL_ENDPOINTS.ZENTINELL_CATALOG_GZ.includes('zentinell-spain-fuel-worker'));
    assert.throws(
      () => parsearCatalogoCombustible(
        crearPayloadZentinell(new Date().toISOString(), []),
        { flags: { FF_TTTRUCKS_89_CATALOGO_MITECO: false } }
      ),
      /deshabilitado/
    );
  });

  it('parsea números españoles con coma y fechas en formato ISO y MITECO (DD/MM/YYYY)', () => {
    assert.equal(parsearNumeroEspanol('1,549'), 1.549);
    assert.equal(parsearNumeroEspanol('-3,7038'), -3.7038);
    assert.equal(parsearNumeroEspanol(''), null);
    assert.equal(parsearFechaCatalogo('22/12/2026 14:30:00'), '2026-12-22T14:30:00.000Z');
    assert.equal(parsearFechaCatalogo('2026-12-22T10:00:00.000Z'), '2026-12-22T10:00:00.000Z');
  });

  it('valida la vigencia estricta (< 24 h) y rechaza catálogos caducados', () => {
    const ahora = new Date('2026-12-22T12:00:00.000Z').getTime();
    const ok = validarVigenciaCatalogo('2026-12-22T06:00:00.000Z', { ahora, estricto: true });
    assert.equal(ok.vigente, true);
    assert.equal(ok.antiguedadHoras, 6);

    const caducado = validarVigenciaCatalogo('2026-12-21T08:00:00.000Z', { ahora, estricto: false });
    assert.equal(caducado.vigente, false);
    assert.equal(caducado.antiguedadHoras, 28);

    assert.throws(
      () => validarVigenciaCatalogo('2026-12-21T08:00:00.000Z', { ahora, estricto: true }),
      (err) => err instanceof MitecoCatalogoError && err.code === 'MITECO_CATALOG_EXPIRED'
    );
  });

  it('parsea > 10.000 estaciones del formato Zentinell Energy Worker descartando inválidas y restringidas', () => {
    const ahoraIso = '2026-12-22T10:00:00.000Z';
    const lista = [];
    for (let i = 1; i <= 10_500; i += 1) {
      lista.push({
        id: String(i),
        ideess: String(i),
        brandClean: i % 2 === 0 ? 'Repsol' : 'Plenoil',
        address: `AUTOVIA A-${(i % 6) + 1} KM ${i % 400}`,
        municipality: 'Municipio',
        province: 'MADRID',
        postalCode: '28001',
        latitude: 37.5 + (i % 500) * 0.01,
        longitude: -5.0 + (i % 400) * 0.01,
        saleType: 'P',
        prices: { dieselA: 1.45 + (i % 30) * 0.01, adblue: 0.92 },
      });
    }
    // Estación restringida a socios (R) y estación sin Gasóleo A
    lista.push({
      ideess: '99998',
      brandClean: 'Coop Privada',
      address: 'Polígono',
      latitude: 40.4,
      longitude: -3.7,
      saleType: 'R',
      prices: { dieselA: 1.2 },
    });
    lista.push({
      ideess: '99999',
      brandClean: 'Solo Gasolina',
      address: 'Centro',
      latitude: 40.4,
      longitude: -3.7,
      saleType: 'P',
      prices: { gasoline95: 1.55 },
    });

    const res = parsearCatalogoCombustible(crearPayloadZentinell(ahoraIso, lista), {
      ahora: new Date('2026-12-22T12:00:00.000Z').getTime(),
      validarVigenciaEstricta: true,
    });

    assert.equal(res.fuenteFormato, 'zentinell-worker');
    assert.equal(res.vigencia.vigente, true);
    assert.equal(res.totalBruto, 10_502);
    assert.equal(res.totalValidas, 10_500);
    assert.equal(res.descartadas, 2);
    assert.equal(res.estaciones[0].codigo_miteco, '1');
    assert.equal(res.estaciones[0].precio_adblue, 0.92);
  });

  it('soporta descarga gzip cruda desde Zentinell Worker, caché en memoria y fallback a MITECO directo', async () => {
    const ahora = new Date('2026-12-22T12:00:00.000Z').getTime();
    const payloadGz = gzipSync(
      Buffer.from(
        JSON.stringify(
          crearPayloadZentinell('2026-12-22T10:30:00.000Z', [
            {
              ideess: '4375',
              brandClean: 'Ballenoil',
              address: 'AV. CASTILLA 26',
              municipality: 'Murcia',
              province: 'MURCIA',
              latitude: 37.9922,
              longitude: -1.1307,
              saleType: 'P',
              prices: { dieselA: 1.429, adblue: 0.89 },
            },
          ])
        )
      )
    );

    let llamadas = 0;
    const cliente = new ClienteCatalogoMiteco({
      fetchFn: async () => {
        llamadas += 1;
        return {
          ok: true,
          status: 200,
          async arrayBuffer() {
            return payloadGz.buffer.slice(payloadGz.byteOffset, payloadGz.byteOffset + payloadGz.byteLength);
          },
        };
      },
    });

    const primero = await cliente.obtenerCatalogo({ ahora });
    assert.equal(primero.desdeCache, false);
    assert.equal(primero.totalValidas, 1);
    assert.equal(primero.estaciones[0].rotulo, 'Ballenoil');

    const segundo = await cliente.obtenerCatalogo({ ahora });
    assert.equal(segundo.desdeCache, true);
    assert.equal(llamadas, 1);

    // Fallback directo a formato oficial MITECO si el Worker falla con HTTP 503
    const clienteFallback = new ClienteCatalogoMiteco({
      endpoints: [FUEL_ENDPOINTS.ZENTINELL_CATALOG_GZ, FUEL_ENDPOINTS.MITECO_TERRESTRIAL_DIRECT],
      fetchFn: async (url) => {
        if (url.includes('zentinell')) {
          return { ok: false, status: 503, async arrayBuffer() { return new ArrayBuffer(0); } };
        }
        const rawMiteco = JSON.stringify({
          Fecha: '22/12/2026 11:00:00',
          ListaEESSPrecio: [
            {
              IDEESS: '5122',
              Rótulo: 'REPSOL',
              Dirección: 'CR A-1 KM 91',
              Localidad: 'SOMOSIERRA',
              Provincia: 'MADRID',
              Latitud: '41,1325',
              'Longitud (WGS84)': '-3,5818',
              'Precio Gasoleo A': '1,589',
              'Precio Adblue': '0,990',
              'Tipo Venta': 'P',
            },
          ],
        });
        const buf = Buffer.from(rawMiteco, 'utf8');
        return {
          ok: true,
          status: 200,
          async arrayBuffer() {
            return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
          },
        };
      },
    });

    const resFb = await clienteFallback.obtenerCatalogo({ ahora });
    assert.equal(resFb.fuenteFormato, 'miteco-directo');
    assert.equal(resFb.totalValidas, 1);
    assert.equal(resFb.estaciones[0].codigo_miteco, '5122');
    assert.equal(resFb.estaciones[0].precio_gasoleo_a, 1.589);
  });
});
