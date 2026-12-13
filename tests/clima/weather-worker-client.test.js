/**
 * Pruebas unitarias y de integración — TTTRUCKS-73 (Subtarea 2 de TTTRUCKS-71)
 * Cliente de integración con el servidor de clima Cloudflare Worker (Open-Meteo):
 * cuadrículas 0.08°/0.25°, parámetros query de `/api/weather/bundle`, fallback a `/api/weather`,
 * selección horaria por ETA, extracción de variables climáticas y caché por celda.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  FEATURE_FLAG_TTTRUCKS_73,
  WEATHER_WORKER_BASE_URL,
  WeatherWorkerError,
  ajustarACuadricula,
  calcularCeldasCuadricula,
  construirParametrosBundleClima,
  construirUrlBundleClima,
  construirUrlForecastFallback,
  describirCodigoWmo,
  seleccionarIndiceHorarioPorEta,
  extraerPrevisionHorariaParaEta,
  ClienteClimaCloudflare,
} from '../../src/clima/weather-worker-client.js';

function crearPayloadWorkerEjemplo() {
  return {
    location: { lat: 40.4168, lon: -3.7038 },
    cached_at: '2026-12-13T06:00:00.000Z',
    forecast: {
      raw: {
        hourly: {
          time: [
            '2026-12-13T08:00',
            '2026-12-13T11:00',
            '2026-12-13T14:00',
          ],
          temperature_2m: [2.5, 11.4, -1.2],
          wind_speed_10m: [8.0, 24.5, 68.0],
          wind_gusts_10m: [14.0, 38.0, 92.0],
          precipitation: [0.0, 4.2, 12.5],
          precipitation_probability: [10, 65, 85],
          weather_code: [45, 61, 75],
          relative_humidity_2m: [98, 72, 90],
          dew_point_2m: [2.1, 6.5, -2.0],
          cloud_cover: [95, 80, 100],
        },
      },
    },
    air_quality: {
      raw: {
        hourly: {
          time: ['2026-12-13T08:00', '2026-12-13T11:00', '2026-12-13T14:00'],
          european_aqi: [24, 31, 18],
          pm2_5: [8.4, 11.2, 5.1],
          pm10: [14.0, 18.5, 9.3],
        },
      },
    },
    archive: { Y: {} },
    climate: { Y: {} },
  };
}

describe('TTTRUCKS-71 Subtarea TTTRUCKS-73 - Cliente Cloudflare Weather Worker (Open-Meteo)', () => {
  it('expone feature flag FF_TTTRUCKS_73_CLIENTE_CLIMA_CLOUDFLARE y bloquea si está deshabilitado', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_73.flag, 'FF_TTTRUCKS_73_CLIENTE_CLIMA_CLOUDFLARE');
    assert.equal(WEATHER_WORKER_BASE_URL, 'https://zentinell-weather-worker.jnavarro-83.workers.dev');

    const cliente = new ClienteClimaCloudflare({
      fetchFn: async () => ({ ok: true, json: async () => crearPayloadWorkerEjemplo() }),
    });

    await assert.rejects(
      () =>
        cliente.obtenerBundle({
          lat: 40.4168,
          lon: -3.7038,
          flags: { FF_TTTRUCKS_73_CLIENTE_CLIMA_CLOUDFLARE: false },
        }),
      /FF_TTTRUCKS_73_CLIENTE_CLIMA_CLOUDFLARE.*deshabilitado/i
    );
  });

  it('calcula cuadrículas 0.08° y 0.25° y parámetros query exactos según promt-clima.md', () => {
    assert.equal(ajustarACuadricula(40.4168, 0.08), '40.4');
    assert.equal(ajustarACuadricula(-3.7038, 0.08), '-3.68');
    assert.equal(ajustarACuadricula(40.4168, 0.25), '40.5');
    assert.equal(ajustarACuadricula(-3.7038, 0.25), '-3.75');

    const celdas = calcularCeldasCuadricula(40.4168, -3.7038);
    assert.equal(celdas.weatherCell, 'cell_008_40.4_-3.68');
    assert.equal(celdas.longTermCell, 'cell_025_40.5_-3.75');

    const params = construirParametrosBundleClima({ lat: 40.4168, lon: -3.7038 });
    assert.equal(params.lat, '40.4168');
    assert.equal(params.lon, '-3.7038');
    assert.equal(params.tilt, '35');
    assert.equal(params.azimuth, '0');
    assert.equal(params.country, 'es');
    assert.equal(params.is_custom, 'false');
    assert.equal(params.cell, 'cell_008_40.4_-3.68');
    assert.equal(params.weather_cell, 'cell_008_40.4_-3.68');
    assert.equal(params.long_term_cell, 'cell_025_40.5_-3.75');
    assert.equal(params.weather_grid_lat, '40.4');
    assert.equal(params.weather_grid_lon, '-3.68');
    assert.equal(params.long_term_grid_lat, '40.5');
    assert.equal(params.long_term_grid_lon, '-3.75');

    const urlBundle = construirUrlBundleClima({ lat: 40.4168, lon: -3.7038 });
    assert.ok(urlBundle.startsWith('https://zentinell-weather-worker.jnavarro-83.workers.dev/api/weather/bundle?'));
    assert.ok(urlBundle.includes('cell=cell_008_40.4_-3.68'));

    const urlFallback = construirUrlForecastFallback({ lat: 40.4168, lon: -3.7038 });
    assert.ok(urlFallback.startsWith('https://zentinell-weather-worker.jnavarro-83.workers.dev/api/weather?'));
  });

  it('selecciona la franja horaria exacta por ETA y detecta niebla (WMO 45) y nieve (WMO 75)', () => {
    const payload = crearPayloadWorkerEjemplo();

    // ETA 08:15 -> franja 08:00 (WMO 45: Niebla)
    const idx0 = seleccionarIndiceHorarioPorEta(payload.forecast.raw.hourly.time, '2026-12-13T08:15:00.000Z');
    assert.equal(idx0, 0);
    const pNiebla = extraerPrevisionHorariaParaEta(payload.forecast, '2026-12-13T08:15:00.000Z', payload.air_quality);
    assert.equal(pNiebla.niebla, 1);
    assert.equal(pNiebla.temperatura, 2.5);
    assert.equal(pNiebla.descripcion_tiempo, 'Niebla');
    assert.equal(pNiebla.calidad_aire.european_aqi, 24);

    // ETA 14:10 -> franja 14:00 (WMO 75: Nevada intensa)
    const pNieve = extraerPrevisionHorariaParaEta(payload.forecast, '2026-12-13T14:10:00.000Z');
    assert.equal(pNieve.prob_nieve, 90);
    assert.equal(pNieve.viento_kmh, 68);
    assert.equal(pNieve.precipitacion_mm, 12.5);
    assert.equal(describirCodigoWmo(75), 'Nevada intensa');
  });

  it('utiliza caché por celda 0.08° para evitar llamadas duplicadas sobre el mismo cuadrante', async () => {
    let llamadasRed = 0;
    const payload = crearPayloadWorkerEjemplo();
    const cliente = new ClienteClimaCloudflare({
      fetchFn: async (url) => {
        llamadasRed += 1;
        assert.ok(url.includes('/api/weather/bundle'));
        return { ok: true, status: 200, json: async () => payload };
      },
    });

    const p1 = await cliente.obtenerPrevisionPorHito({
      id_hito: 1,
      poblacion: 'Madrid Centro',
      lat: 40.4168,
      lon: -3.7038,
      eta_estimada: '2026-12-13T11:00:00.000Z',
    });
    // Coordenada ligeramente distinta pero dentro de la misma celda cell_008_40.4_-3.68
    const p2 = await cliente.obtenerPrevisionPorHito({
      id_hito: 2,
      poblacion: 'Madrid Chamartín',
      lat: 40.421,
      lon: -3.695,
      eta_estimada: '2026-12-13T14:00:00.000Z',
    });

    assert.equal(llamadasRed, 1);
    assert.equal(p1.desde_cache, false);
    assert.equal(p1.fuente, 'cloudflare-weather-bundle');
    assert.equal(p2.desde_cache, true);
    assert.equal(p2.fuente, 'cache-celda-008');
    assert.equal(p2.prob_nieve, 90);
  });

  it('ejecuta fallback automático a /api/weather si /api/weather/bundle devuelve error HTTP', async () => {
    const urlsLlamadas = [];
    const payload = crearPayloadWorkerEjemplo();

    const cliente = new ClienteClimaCloudflare({
      fetchFn: async (url) => {
        urlsLlamadas.push(url);
        if (url.includes('/api/weather/bundle')) {
          return { ok: false, status: 502, json: async () => ({ error: 'Bad Gateway' }) };
        }
        return { ok: true, status: 200, json: async () => payload.forecast };
      },
    });

    const prev = await cliente.obtenerPrevisionPorHito({
      id_hito: 10,
      poblacion: 'Madrid',
      lat: 40.4168,
      lon: -3.7038,
      eta_estimada: '2026-12-13T11:00:00.000Z',
    });

    assert.equal(urlsLlamadas.length, 2);
    assert.ok(urlsLlamadas[0].includes('/api/weather/bundle'));
    assert.ok(urlsLlamadas[1].includes('/api/weather?'));
    assert.equal(prev.fuente, 'cloudflare-weather-fallback');
    assert.equal(prev.temperatura, 11.4);
  });

  it('lanza WeatherWorkerError si fallan tanto el bundle como el endpoint fallback', async () => {
    const cliente = new ClienteClimaCloudflare({
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    await assert.rejects(
      () => cliente.obtenerBundle({ lat: 40.4168, lon: -3.7038 }),
      (err) => err instanceof WeatherWorkerError && err.code === 'WEATHER_NETWORK_ERROR'
    );
  });
});
