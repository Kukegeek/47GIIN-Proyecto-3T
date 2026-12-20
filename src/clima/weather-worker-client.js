/**
 * Cliente de Integración con la API de Clima Zentinell España (Cloudflare Worker / Open-Meteo)
 * Componente: M02-Clima | Tarea: TTTRUCKS-73 (Subtarea 2 de TTTRUCKS-71)
 *
 * Conecta con el Cloudflare Worker (`https://zentinell-weather-worker.jnavarro-83.workers.dev`)
 * siguiendo la especificación de `docs/sprint-3/promt-clima.md`:
 *   - Endpoint principal Bundle 4-en-1: `GET /api/weather/bundle`
 *   - Endpoints de fallback individuales: `GET /api/weather` y `GET /api/weather/air-quality`
 *   - Ajuste determinista a rejilla fina `0.08°` (`cell_008_*`) y gruesa `0.25°` (`cell_025_*`)
 *   - Selección de franja horaria por ETA del hito (`eta_estimada`)
 *   - Normalización a variables de `clima_hito`: temperatura, viento, precipitación,
 *     probabilidad de nieve, niebla, código WMO y descripción en español.
 *   - Caché en memoria por celda `0.08°` con TTL configurable para optimizar llamadas por ruta.
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_73_CLIENTE_CLIMA_CLOUDFLARE`.
 */

import { validarCoordenada } from '../rutas/haversine.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-73 */
export const FEATURE_FLAG_TTTRUCKS_73 = Object.freeze({
  flag: 'FF_TTTRUCKS_73_CLIENTE_CLIMA_CLOUDFLARE',
  subtarea: 'TTTRUCKS-73',
  historia: 'TTTRUCKS-71',
  componente: 'M02-Clima',
  habilitadoPorDefecto: true,
});

/** URL base por defecto del Cloudflare Worker de clima Zentinell España */
export const WEATHER_WORKER_BASE_URL =
  'https://zentinell-weather-worker.jnavarro-83.workers.dev';

/** Rutas oficiales del Cloudflare Worker */
export const WEATHER_WORKER_RUTAS = Object.freeze({
  BUNDLE: '/api/weather/bundle',
  FORECAST: '/api/weather',
  AIR_QUALITY: '/api/weather/air-quality',
});

/** Pasos de cuadrícula meteorológica y climática */
export const PASOS_CUADRICULA = Object.freeze({
  FINA_WEATHER: 0.08,
  GRUESA_CLIMA: 0.25,
});

/** Valores por defecto recomendados para España según promt-clima.md */
export const CONFIG_DEFECTO_CLIMA = Object.freeze({
  tilt: 35,
  azimuth: 0,
  country: 'es',
  isCustom: false,
  timeoutMs: 20_000,
  cacheTtlMs: 15 * 60 * 1000,
});

/** Catálogo WMO (Open-Meteo) en español */
export const DESCRIPCIONES_WMO = Object.freeze({
  0: 'Cielo despejado',
  1: 'Mayormente despejado',
  2: 'Parcialmente nublado',
  3: 'Cubierto',
  45: 'Niebla',
  48: 'Niebla engelante (cencellada)',
  51: 'Llovizna ligera',
  53: 'Llovizna moderada',
  55: 'Llovizna densa',
  56: 'Llovizna helada ligera',
  57: 'Llovizna helada densa',
  61: 'Lluvia débil',
  63: 'Lluvia moderada',
  65: 'Lluvia fuerte',
  66: 'Lluvia helada ligera',
  67: 'Lluvia helada fuerte',
  71: 'Nevada débil',
  73: 'Nevada moderada',
  75: 'Nevada intensa',
  77: 'Granizo fino / nieve granulada',
  80: 'Chubascos débiles',
  81: 'Chubascos moderados',
  82: 'Chubascos violentos',
  85: 'Chubascos de nieve débiles',
  86: 'Chubascos de nieve intensos',
  95: 'Tormenta eléctrica',
  96: 'Tormenta con granizo débil',
  99: 'Tormenta con granizo intenso',
});

const CODIGOS_WMO_NIEBLA = new Set([45, 48]);
const CODIGOS_WMO_NIEVE = new Set([71, 73, 75, 77, 85, 86]);

/**
 * Error tipado para incidencias de conexión o respuesta del Cloudflare Weather Worker.
 */
export class WeatherWorkerError extends Error {
  /**
   * @param {string} message
   * @param {object} [detalles]
   * @param {number} [detalles.status=0]
   * @param {string} [detalles.code='WEATHER_WORKER_ERROR']
   * @param {string} [detalles.endpoint='']
   * @param {number} [detalles.latenciaMs=0]
   */
  constructor(
    message,
    { status = 0, code = 'WEATHER_WORKER_ERROR', endpoint = '', latenciaMs = 0 } = {}
  ) {
    super(message);
    this.name = 'WeatherWorkerError';
    this.status = status;
    this.code = code;
    this.endpoint = endpoint;
    this.latenciaMs = latenciaMs;
  }
}

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-73 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagClienteClima(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_73.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_73.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_73.flag} (TTTRUCKS-73) deshabilitado.`
      );
    }
  }
  return true;
}

/**
 * Redondea una coordenada a una rejilla (`0.08°` o `0.25°`) y devuelve su cadena
 * sin ceros sobrantes a la derecha (ej. `40.4`, `-3.68`, `40.5`, `-3.75`).
 *
 * @param {number} valor
 * @param {number} paso
 * @returns {string}
 */
export function ajustarACuadricula(valor, paso) {
  const num = Number(valor);
  const step = Number(paso);
  if (!Number.isFinite(num) || !Number.isFinite(step) || step <= 0) {
    throw new RangeError(`Parámetros inválidos para ajustarACuadricula(${valor}, ${paso}).`);
  }
  const snapped = Math.round(num / step) * step;
  const fixed = snapped.toFixed(4);
  const trimmed = fixed.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '-0' ? '0' : trimmed;
}

/**
 * Calcula las claves y coordenadas de cuadrícula fina (`0.08°`) y gruesa (`0.25°`).
 *
 * @param {number} lat
 * @param {number} lon
 * @returns {{
 *   weatherGridLat: string,
 *   weatherGridLon: string,
 *   longTermGridLat: string,
 *   longTermGridLon: string,
 *   weatherCell: string,
 *   longTermCell: string
 * }}
 */
export function calcularCeldasCuadricula(lat, lon) {
  const coord = validarCoordenada({ lat, lon }, 'Coordenada clima');
  const weatherGridLat = ajustarACuadricula(coord.lat, PASOS_CUADRICULA.FINA_WEATHER);
  const weatherGridLon = ajustarACuadricula(coord.lon, PASOS_CUADRICULA.FINA_WEATHER);
  const longTermGridLat = ajustarACuadricula(coord.lat, PASOS_CUADRICULA.GRUESA_CLIMA);
  const longTermGridLon = ajustarACuadricula(coord.lon, PASOS_CUADRICULA.GRUESA_CLIMA);

  return {
    weatherGridLat,
    weatherGridLon,
    longTermGridLat,
    longTermGridLon,
    weatherCell: `cell_008_${weatherGridLat}_${weatherGridLon}`,
    longTermCell: `cell_025_${longTermGridLat}_${longTermGridLon}`,
  };
}

/**
 * Construye los parámetros query oficiales de `GET /api/weather/bundle` según `promt-clima.md`.
 *
 * @param {object} entrada
 * @returns {Record<string, string>}
 */
export function construirParametrosBundleClima({
  lat,
  lon,
  tilt = CONFIG_DEFECTO_CLIMA.tilt,
  azimuth = CONFIG_DEFECTO_CLIMA.azimuth,
  country = CONFIG_DEFECTO_CLIMA.country,
  isCustom = CONFIG_DEFECTO_CLIMA.isCustom,
  name = null,
  zipcode = null,
}) {
  const coord = validarCoordenada({ lat, lon }, 'Coordenada clima');
  const celdas = calcularCeldasCuadricula(coord.lat, coord.lon);

  const params = {
    lat: coord.lat.toFixed(4),
    lon: coord.lon.toFixed(4),
    is_custom: String(Boolean(isCustom)),
    tilt: String(Math.round(Number(tilt))),
    azimuth: String(Math.round(Number(azimuth))),
    country: String(country || 'es').trim().toLowerCase(),
    cell: celdas.weatherCell,
    weather_cell: celdas.weatherCell,
    long_term_cell: celdas.longTermCell,
    weather_grid_lat: celdas.weatherGridLat,
    weather_grid_lon: celdas.weatherGridLon,
    long_term_grid_lat: celdas.longTermGridLat,
    long_term_grid_lon: celdas.longTermGridLon,
  };

  if (name && String(name).trim()) {
    params.name = String(name).trim();
  }
  if (zipcode && String(zipcode).trim()) {
    params.zipcode = String(zipcode).trim();
  }

  return params;
}

/**
 * Construye la URL completa de `GET /api/weather/bundle`.
 */
export function construirUrlBundleClima(entrada, baseUrl = WEATHER_WORKER_BASE_URL) {
  const base = String(baseUrl || WEATHER_WORKER_BASE_URL).replace(/\/+$/, '');
  const url = new URL(`${base}${WEATHER_WORKER_RUTAS.BUNDLE}`);
  const params = construirParametrosBundleClima(entrada);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  return url.toString();
}

/**
 * Construye la URL de fallback individual `GET /api/weather`.
 */
export function construirUrlForecastFallback(
  {
    lat,
    lon,
    tilt = CONFIG_DEFECTO_CLIMA.tilt,
    azimuth = CONFIG_DEFECTO_CLIMA.azimuth,
    country = CONFIG_DEFECTO_CLIMA.country,
    isCustom = CONFIG_DEFECTO_CLIMA.isCustom,
  },
  baseUrl = WEATHER_WORKER_BASE_URL
) {
  const coord = validarCoordenada({ lat, lon }, 'Coordenada clima');
  const celdas = calcularCeldasCuadricula(coord.lat, coord.lon);
  const base = String(baseUrl || WEATHER_WORKER_BASE_URL).replace(/\/+$/, '');
  const url = new URL(`${base}${WEATHER_WORKER_RUTAS.FORECAST}`);

  url.searchParams.set('lat', coord.lat.toFixed(4));
  url.searchParams.set('lon', coord.lon.toFixed(4));
  url.searchParams.set('is_custom', String(Boolean(isCustom)));
  url.searchParams.set('tilt', String(Math.round(Number(tilt))));
  url.searchParams.set('azimuth', String(Math.round(Number(azimuth))));
  url.searchParams.set('country', String(country || 'es').trim().toLowerCase());
  url.searchParams.set('weather_grid_lat', celdas.weatherGridLat);
  url.searchParams.set('weather_grid_lon', celdas.weatherGridLon);

  return url.toString();
}

/**
 * Construye la URL de fallback individual `GET /api/weather/air-quality`.
 */
export function construirUrlAirQualityFallback(
  { lat, lon, country = CONFIG_DEFECTO_CLIMA.country, isCustom = CONFIG_DEFECTO_CLIMA.isCustom },
  baseUrl = WEATHER_WORKER_BASE_URL
) {
  const coord = validarCoordenada({ lat, lon }, 'Coordenada clima');
  const celdas = calcularCeldasCuadricula(coord.lat, coord.lon);
  const base = String(baseUrl || WEATHER_WORKER_BASE_URL).replace(/\/+$/, '');
  const url = new URL(`${base}${WEATHER_WORKER_RUTAS.AIR_QUALITY}`);

  url.searchParams.set('lat', coord.lat.toFixed(4));
  url.searchParams.set('lon', coord.lon.toFixed(4));
  url.searchParams.set('is_custom', String(Boolean(isCustom)));
  url.searchParams.set('country', String(country || 'es').trim().toLowerCase());
  url.searchParams.set('weather_grid_lat', celdas.weatherGridLat);
  url.searchParams.set('weather_grid_lon', celdas.weatherGridLon);

  return url.toString();
}

/**
 * Traduce un código meteorológico WMO de Open-Meteo a una descripción legible en español.
 *
 * @param {number} code
 * @returns {string}
 */
export function describirCodigoWmo(code) {
  const n = Number(code);
  if (Number.isInteger(n) && Object.prototype.hasOwnProperty.call(DESCRIPCIONES_WMO, n)) {
    return DESCRIPCIONES_WMO[n];
  }
  return `Condición meteorológica WMO ${Number.isFinite(n) ? n : 'desconocida'}`;
}

function parsearHoraOpenMeteoMs(timeStr) {
  const s = String(timeStr || '').trim();
  if (!s) return NaN;
  const conZona = /(?:Z|[+-]\d{2}:\d{2})$/i.test(s) ? s : `${s}Z`;
  return new Date(conZona).getTime();
}

/**
 * Selecciona el índice horario más cercano a la `eta` solicitada dentro del array `hourly.time`.
 *
 * @param {Array<string>} times
 * @param {string|Date} [eta]
 * @returns {number}
 */
export function seleccionarIndiceHorarioPorEta(times, eta = new Date()) {
  if (!Array.isArray(times) || times.length === 0) {
    return -1;
  }
  const etaMs = eta instanceof Date ? eta.getTime() : new Date(String(eta)).getTime();
  if (Number.isNaN(etaMs)) {
    return 0;
  }

  let mejorIdx = 0;
  let menorDiff = Infinity;

  for (let i = 0; i < times.length; i += 1) {
    const tMs = parsearHoraOpenMeteoMs(times[i]);
    if (Number.isNaN(tMs)) continue;
    const diff = Math.abs(tMs - etaMs);
    if (diff < menorDiff) {
      menorDiff = diff;
      mejorIdx = i;
    }
  }

  return mejorIdx;
}

function leerNumeroSerie(serie, idx, defecto = null) {
  if (!Array.isArray(serie) || idx < 0 || idx >= serie.length) return defecto;
  const v = serie[idx];
  if (v === null || v === undefined) return defecto;
  const n = Number(v);
  return Number.isFinite(n) ? n : defecto;
}

/**
 * Extrae y normaliza la previsión meteorológica de un hito concreto a partir del payload
 * de `forecast` devuelto por el Cloudflare Worker (`bundle.forecast` o `/api/weather`).
 *
 * @param {object} forecastPayload - Objeto `forecast` (con o sin envoltorio `{ raw }`)
 * @param {string|Date} [eta] - ETA del hito horario
 * @param {object|null} [airQualityPayload=null] - Objeto opcional `air_quality` del bundle
 * @returns {object} Objeto listo para inserción en `clima_hito` y clasificación de severidad
 */
export function extraerPrevisionHorariaParaEta(forecastPayload, eta = new Date(), airQualityPayload = null) {
  if (!forecastPayload || typeof forecastPayload !== 'object') {
    throw new TypeError('forecastPayload es obligatorio para extraer la previsión horaria.');
  }

  const raw = forecastPayload.raw && typeof forecastPayload.raw === 'object'
    ? forecastPayload.raw
    : forecastPayload;
  const hourly = raw.hourly;

  if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) {
    throw new WeatherWorkerError('El payload de forecast no contiene series horarias (`hourly.time`).', {
      code: 'WEATHER_EMPTY_HOURLY',
    });
  }

  const idx = seleccionarIndiceHorarioPorEta(hourly.time, eta);
  const horaSeleccionada = hourly.time[idx];

  const temperatura = leerNumeroSerie(hourly.temperature_2m, idx, 15.0);
  const vientoBase = leerNumeroSerie(hourly.wind_speed_10m, idx, 0);
  const rachasViento = leerNumeroSerie(hourly.wind_gusts_10m, idx, vientoBase);
  const precipitacion = leerNumeroSerie(hourly.precipitation, idx, 0);
  const probPrecipitacion = leerNumeroSerie(hourly.precipitation_probability, idx, 0);
  const codigoWmo = Math.round(leerNumeroSerie(hourly.weather_code, idx, 0));
  const humedad = leerNumeroSerie(hourly.relative_humidity_2m, idx, null);
  const puntoRocio = leerNumeroSerie(hourly.dew_point_2m, idx, null);
  const nubosidad = leerNumeroSerie(hourly.cloud_cover, idx, null);
  const nieveCm = leerNumeroSerie(hourly.snowfall, idx, null);
  const visibilidadM = leerNumeroSerie(hourly.visibility, idx, null);
  const esDeDiaNum = leerNumeroSerie(hourly.is_day, idx, null);
  const esDeDia = esDeDiaNum != null ? (Math.round(esDeDiaNum) === 1 ? 1 : 0) : null;

  let amanecer = null;
  let atardecer = null;
  const daily = raw.daily;
  if (daily && Array.isArray(daily.time) && horaSeleccionada) {
    const fechaDia = String(horaSeleccionada).slice(0, 10);
    const dIdx = daily.time.findIndex((t) => String(t).slice(0, 10) === fechaDia);
    if (dIdx >= 0) {
      amanecer = Array.isArray(daily.sunrise) ? daily.sunrise[dIdx] ?? null : null;
      atardecer = Array.isArray(daily.sunset) ? daily.sunset[dIdx] ?? null : null;
    }
  }

  // Detección robusta de niebla (WMO 45/48, visibilidad < 1000m o saturación térmica con calma)
  const hayNieblaPorWmo = CODIGOS_WMO_NIEBLA.has(codigoWmo);
  const hayNieblaPorVisibilidad = visibilidadM != null && visibilidadM < 1000;
  const hayNieblaPorRocio =
    humedad != null &&
    puntoRocio != null &&
    humedad >= 95 &&
    Math.abs(temperatura - puntoRocio) <= 1.0 &&
    vientoBase <= 15;
  const niebla = hayNieblaPorWmo || hayNieblaPorVisibilidad || hayNieblaPorRocio ? 1 : 0;

  // Probabilidad de nieve (0..100) combinando snowfall, código WMO y temperatura bajo/cerca de 0°C
  let probNieve = 0;
  if (nieveCm != null && nieveCm > 0) {
    probNieve = Math.max(Math.round(probPrecipitacion), nieveCm >= 1 ? 85 : 65);
  } else if (CODIGOS_WMO_NIEVE.has(codigoWmo)) {
    const baseWmo = codigoWmo === 75 || codigoWmo === 86 ? 90 : codigoWmo === 73 ? 75 : 60;
    probNieve = Math.max(Math.round(probPrecipitacion), baseWmo);
  } else if (temperatura <= 0 && (probPrecipitacion > 0 || precipitacion > 0)) {
    probNieve = Math.max(Math.round(probPrecipitacion), precipitacion > 0 ? 70 : 0);
  } else if (temperatura <= 2 && probPrecipitacion > 0) {
    probNieve = Math.round(probPrecipitacion * ((2 - temperatura) / 2));
  }
  probNieve = Math.max(0, Math.min(100, Math.round(probNieve)));

  // Calidad del aire opcional del bundle
  let calidadAire = null;
  if (airQualityPayload && typeof airQualityPayload === 'object') {
    const aqRaw = airQualityPayload.raw || airQualityPayload;
    const aqHourly = aqRaw.hourly;
    if (aqHourly && Array.isArray(aqHourly.time) && aqHourly.time.length > 0) {
      const aqIdx = seleccionarIndiceHorarioPorEta(aqHourly.time, eta);
      calidadAire = {
        european_aqi: leerNumeroSerie(aqHourly.european_aqi, aqIdx, null),
        pm2_5: leerNumeroSerie(aqHourly.pm2_5, aqIdx, null),
        pm10: leerNumeroSerie(aqHourly.pm10, aqIdx, null),
      };
    }
  }

  return {
    hora_pronostico: horaSeleccionada,
    temperatura: Number(temperatura.toFixed(1)),
    viento_kmh: Number(vientoBase.toFixed(1)),
    rachas_viento_kmh: Number((rachasViento ?? vientoBase).toFixed(1)),
    precipitacion_mm: Number(Math.max(0, precipitacion).toFixed(2)),
    prob_precipitacion: Math.max(0, Math.min(100, Math.round(probPrecipitacion))),
    prob_nieve: probNieve,
    niebla,
    codigo_wmo: codigoWmo,
    humedad_relativa: humedad != null ? Math.round(humedad) : null,
    punto_rocio: puntoRocio != null ? Number(puntoRocio.toFixed(1)) : null,
    nubosidad: nubosidad != null ? Math.round(nubosidad) : null,
    visibilidad_m: visibilidadM != null ? Math.round(visibilidadM) : null,
    es_de_dia: esDeDia,
    amanecer,
    atardecer,
    descripcion_tiempo: describirCodigoWmo(codigoWmo),
    calidad_aire: calidadAire,
    consultado_en: new Date().toISOString(),
  };
}

/**
 * Cliente HTTP desacoplado para el servidor de clima en Cloudflare Workers (`zentinell-weather-worker`).
 * Implementa petición primaria a `/api/weather/bundle`, fallback automático a `/api/weather`,
 * caché por celda `0.08°` y proyección directa por hito horario (`obtenerPrevisionPorHito`).
 */
export class ClienteClimaCloudflare {
  /**
   * @param {object} [config]
   * @param {string} [config.baseUrl=WEATHER_WORKER_BASE_URL]
   * @param {number} [config.tilt=35]
   * @param {number} [config.azimuth=0]
   * @param {string} [config.country='es']
   * @param {boolean} [config.isCustom=false]
   * @param {number} [config.timeoutMs=20000]
   * @param {number} [config.cacheTtlMs=900000]
   * @param {typeof fetch} [config.fetchFn=globalThis.fetch]
   * @param {Record<string, boolean>} [config.flags={}]
   */
  constructor({
    baseUrl = WEATHER_WORKER_BASE_URL,
    tilt = CONFIG_DEFECTO_CLIMA.tilt,
    azimuth = CONFIG_DEFECTO_CLIMA.azimuth,
    country = CONFIG_DEFECTO_CLIMA.country,
    isCustom = CONFIG_DEFECTO_CLIMA.isCustom,
    timeoutMs = CONFIG_DEFECTO_CLIMA.timeoutMs,
    cacheTtlMs = CONFIG_DEFECTO_CLIMA.cacheTtlMs,
    fetchFn = globalThis.fetch,
    flags = {},
  } = {}) {
    if (typeof fetchFn !== 'function') {
      throw new TypeError('ClienteClimaCloudflare requiere una función fetch válida.');
    }

    this.baseUrl = String(baseUrl || WEATHER_WORKER_BASE_URL).replace(/\/+$/, '');
    this.tilt = tilt;
    this.azimuth = azimuth;
    this.country = country;
    this.isCustom = isCustom;
    this.timeoutMs = timeoutMs;
    this.cacheTtlMs = cacheTtlMs;
    this._fetch = (...args) => fetchFn(...args);
    this._flags = flags;

    /** @type {Map<string, { expiraEn: number, datos: object, fuente: string }>} */
    this._cacheCeldas = new Map();
  }

  limpiarCache() {
    this._cacheCeldas.clear();
  }

  async _fetchJson(url, timeoutMs = this.timeoutMs) {
    const inicio = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await this._fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });

      const latenciaMs = Number((performance.now() - inicio).toFixed(2));
      if (!resp.ok) {
        throw new WeatherWorkerError(
          `HTTP ${resp.status} desde Cloudflare Weather Worker.`,
          { status: resp.status, code: `HTTP_${resp.status}`, endpoint: url, latenciaMs }
        );
      }

      const json = await resp.json();
      return { json, latenciaMs, endpoint: url };
    } catch (error) {
      if (error instanceof WeatherWorkerError) {
        throw error;
      }
      const latenciaMs = Number((performance.now() - inicio).toFixed(2));
      const esAbort = error?.name === 'AbortError';
      throw new WeatherWorkerError(
        esAbort
          ? `Timeout (${timeoutMs} ms) consultando Cloudflare Weather Worker.`
          : `Error de red consultando Cloudflare Weather Worker: ${error?.message || String(error)}`,
        {
          status: 0,
          code: esAbort ? 'WEATHER_TIMEOUT' : 'WEATHER_NETWORK_ERROR',
          endpoint: url,
          latenciaMs,
        }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Obtiene el bundle 4-en-1 (`GET /api/weather/bundle`) para unas coordenadas,
   * utilizando caché por celda `0.08°` y fallback automático a `GET /api/weather` si falla el bundle.
   *
   * @param {object} consulta
   * @param {number} consulta.lat
   * @param {number} consulta.lon
   * @param {string} [consulta.name]
   * @param {string} [consulta.zipcode]
   * @param {boolean} [consulta.forzarRed=false]
   * @param {Record<string, boolean>} [consulta.flags]
   * @returns {Promise<{
   *   celdas: object,
   *   fuente: 'cloudflare-weather-bundle'|'cloudflare-weather-fallback'|'cache-celda-008',
   *   desdeCache: boolean,
   *   latenciaMs: number,
   *   endpoint: string,
   *   forecast: object,
   *   air_quality: object|null,
   *   archive: object|null,
   *   climate: object|null
   * }>}
   */
  async obtenerBundle({
    lat,
    lon,
    name = null,
    zipcode = null,
    isCustom = this.isCustom,
    forzarRed = false,
    flags,
  }) {
    verificarFlagClienteClima(flags ?? this._flags);
    const celdas = calcularCeldasCuadricula(lat, lon);

    if (!forzarRed && this.cacheTtlMs > 0) {
      const cached = this._cacheCeldas.get(celdas.weatherCell);
      if (cached && cached.expiraEn > Date.now()) {
        return {
          ...cached.datos,
          fuente: 'cache-celda-008',
          desdeCache: true,
          latenciaMs: 0,
        };
      }
    }

    const bundleUrl = construirUrlBundleClima(
      {
        lat,
        lon,
        tilt: this.tilt,
        azimuth: this.azimuth,
        country: this.country,
        isCustom,
        name,
        zipcode,
      },
      this.baseUrl
    );

    let bundleError = null;
    try {
      const { json, latenciaMs, endpoint } = await this._fetchJson(bundleUrl);
      if (json && typeof json === 'object' && json.forecast) {
        const resultado = {
          celdas,
          fuente: 'cloudflare-weather-bundle',
          desdeCache: false,
          latenciaMs,
          endpoint,
          forecast: json.forecast,
          air_quality: json.air_quality ?? null,
          archive: json.archive ?? null,
          climate: json.climate ?? null,
        };
        if (this.cacheTtlMs > 0) {
          this._cacheCeldas.set(celdas.weatherCell, {
            expiraEn: Date.now() + this.cacheTtlMs,
            datos: resultado,
            fuente: resultado.fuente,
          });
        }
        return resultado;
      }
      bundleError = new WeatherWorkerError('Respuesta del bundle sin sección `forecast`.', {
        code: 'WEATHER_BUNDLE_INCOMPLETE',
        endpoint,
        latenciaMs,
      });
    } catch (error) {
      bundleError = error;
    }

    // Fallback a endpoint individual `GET /api/weather`
    const fallbackUrl = construirUrlForecastFallback(
      {
        lat,
        lon,
        tilt: this.tilt,
        azimuth: this.azimuth,
        country: this.country,
        isCustom,
      },
      this.baseUrl
    );

    try {
      const { json, latenciaMs, endpoint } = await this._fetchJson(fallbackUrl);
      const resultadoFallback = {
        celdas,
        fuente: 'cloudflare-weather-fallback',
        desdeCache: false,
        latenciaMs,
        endpoint,
        forecast: json,
        air_quality: null,
        archive: null,
        climate: null,
        motivoFallback: bundleError?.message || 'Fallback a /api/weather',
      };
      if (this.cacheTtlMs > 0) {
        this._cacheCeldas.set(celdas.weatherCell, {
          expiraEn: Date.now() + this.cacheTtlMs,
          datos: resultadoFallback,
          fuente: resultadoFallback.fuente,
        });
      }
      return resultadoFallback;
    } catch (fallbackError) {
      throw new WeatherWorkerError(
        `Fallo tanto /api/weather/bundle (${bundleError?.message}) como fallback /api/weather (${fallbackError?.message}).`,
        {
          status: fallbackError?.status || bundleError?.status || 0,
          code: fallbackError?.code || 'WEATHER_ALL_ENDPOINTS_FAILED',
          endpoint: fallbackUrl,
          latenciaMs: (bundleError?.latenciaMs || 0) + (fallbackError?.latenciaMs || 0),
        }
      );
    }
  }

  /**
   * Consulta el Cloudflare Weather Worker y devuelve la previsión normalizada exacta
   * para un hito horario (`id_hito`, `lat`, `lon`, `eta_estimada`).
   * Compatible directamente con `DisparadorProcesoClima` (TTTRUCKS-72).
   *
   * @param {object} hito
   * @param {object} [opciones]
   * @returns {Promise<object>}
   */
  async obtenerPrevisionPorHito(hito, opciones = {}) {
    verificarFlagClienteClima(opciones.flags ?? this._flags);
    if (!hito || typeof hito !== 'object') {
      throw new TypeError('Se requiere un objeto hito válido con lat y lon.');
    }

    const eta = hito.eta_estimada ?? hito.etaEstimada ?? hito.eta ?? new Date();
    const bundle = await this.obtenerBundle({
      lat: hito.lat,
      lon: hito.lon,
      name: hito.poblacion ?? null,
      zipcode: hito.cp ?? null,
      forzarRed: Boolean(opciones.forzarRed),
      flags: opciones.flags,
    });

    const prevision = extraerPrevisionHorariaParaEta(bundle.forecast, eta, bundle.air_quality);

    return {
      ...prevision,
      id_hito: hito.id_hito ?? null,
      poblacion: hito.poblacion ?? null,
      eta_solicitada: eta instanceof Date ? eta.toISOString() : String(eta),
      celda_clima: bundle.celdas.weatherCell,
      celda_largo_plazo: bundle.celdas.longTermCell,
      fuente: bundle.fuente,
      desde_cache: bundle.desdeCache,
      latencia_ms: bundle.latenciaMs,
    };
  }

  /**
   * Consulta la previsión meteorológica para un lote completo de hitos ordenados de una ruta.
   *
   * @param {Array<object>} hitos
   * @param {object} [opciones]
   * @returns {Promise<Array<object>>}
   */
  async obtenerPrevisionParaHitos(hitos, opciones = {}) {
    verificarFlagClienteClima(opciones.flags ?? this._flags);
    if (!Array.isArray(hitos)) {
      throw new TypeError('hitos debe ser un array.');
    }

    const resultados = [];
    for (const hito of hitos) {
      resultados.push(await this.obtenerPrevisionPorHito(hito, opciones));
    }
    return resultados;
  }
}
