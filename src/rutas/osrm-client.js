/**
 * Cliente HTTP Protegido para el Gateway OSRM detrás de Cloudflare Zero Trust Tunnel
 * Componente: M01-Rutas | Tarea: TTTRUCKS-48 (Subtarea 2 de TTTRUCKS-46)
 *
 * Gestiona la conectividad segura hacia el VPS OSRM a través del túnel saliente
 * Cloudflare Zero Trust y el Gateway Nginx con validación obligatoria de la
 * cabecera `X-Origin-Secret` (anti-bypass con rechazo inmediato 403 Forbidden).
 */

import { construirUrlRutaOsrm } from './osrm-config.js';

/** Nombre canónico de la cabecera de autenticación validada por Nginx Gateway */
export const CABECERA_ORIGIN_SECRET = 'X-Origin-Secret';

/** Ruta pública de sonda de disponibilidad en Nginx Gateway */
export const RUTA_HEALTHZ_GATEWAY = '/healthz';

/** Timeout por defecto para solicitudes al motor OSRM (ms) */
export const TIMEOUT_DEFECTO_MS = 5000;

/**
 * Error tipado para incidencias de transporte, seguridad (403/401) o enrutamiento OSRM.
 */
export class OsrmGatewayError extends Error {
  /**
   * @param {string} message - Descripción legible del error
   * @param {object} [detalles]
   * @param {number} [detalles.status=0] - Código HTTP recibido (0 si fallo de red/timeout)
   * @param {string} [detalles.code='OSRM_ERROR'] - Código simbólico interno
   * @param {string} [detalles.endpoint=''] - URL consultada
   * @param {number} [detalles.latenciaMs=0] - Tiempo transcurrido en milisegundos
   */
  constructor(message, { status = 0, code = 'OSRM_ERROR', endpoint = '', latenciaMs = 0 } = {}) {
    super(message);
    this.name = 'OsrmGatewayError';
    this.status = status;
    this.code = code;
    this.endpoint = endpoint;
    this.latenciaMs = latenciaMs;
  }
}

/**
 * Valida que la URL base del Gateway use HTTPS en producción (permite HTTP solo en localhost/127.0.0.1).
 *
 * @param {string} baseUrl - URL base del túnel Cloudflare o gateway
 * @returns {string} URL normalizada sin barra final
 */
export function validarUrlGateway(baseUrl) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
    throw new TypeError('La URL del Gateway OSRM (baseUrl) es obligatoria.');
  }

  let parsed;
  try {
    parsed = new URL(baseUrl.trim());
  } catch {
    throw new TypeError(`URL del Gateway OSRM inválida: '${baseUrl}'`);
  }

  const esLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && esLocal)) {
    throw new RangeError(
      `El túnel Cloudflare Zero Trust exige protocolo HTTPS en entornos remotos (recibido: ${parsed.protocol}).`
    );
  }

  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Construye el diccionario de cabeceras HTTP para autenticación contra Nginx Gateway / Edge Worker.
 *
 * @param {object} [opciones]
 * @param {string} [opciones.originSecret] - Valor de la cabecera X-Origin-Secret
 * @param {string} [opciones.bearerToken] - Token JWT opcional para Cloudflare Worker
 * @returns {Record<string, string>} Cabeceras HTTP sanitizadas
 */
export function crearCabecerasOsrm({ originSecret = '', bearerToken = '' } = {}) {
  const headers = {
    Accept: 'application/json',
  };

  if (typeof originSecret === 'string' && originSecret.trim().length > 0) {
    headers[CABECERA_ORIGIN_SECRET] = originSecret.trim();
  }

  if (typeof bearerToken === 'string' && bearerToken.trim().length > 0) {
    headers.Authorization = `Bearer ${bearerToken.trim()}`;
  }

  return headers;
}

/**
 * Cliente desacoplado para consultar rutas reales en el VPS OSRM protegido por
 * Cloudflare Zero Trust Tunnel y Nginx Gateway (`X-Origin-Secret`).
 */
export class OsrmGatewayClient {
  /**
   * @param {object} config
   * @param {string} config.baseUrl - URL HTTPS del túnel Cloudflare (ej. https://routes.example.com)
   * @param {string} [config.originSecret=''] - Secreto compartido validado por Nginx en X-Origin-Secret
   * @param {string} [config.bearerToken=''] - Token Bearer opcional cuando se consume a través del Worker
   * @param {string} [config.region='europe'] - Región por defecto ('europe' para España)
   * @param {number} [config.timeoutMs=5000] - Tiempo máximo de espera por petición (ms)
   * @param {typeof fetch} [config.fetchFn=globalThis.fetch] - Implementación de fetch inyectable para tests
   */
  constructor({
    baseUrl,
    originSecret = '',
    bearerToken = '',
    region = 'europe',
    timeoutMs = TIMEOUT_DEFECTO_MS,
    fetchFn = globalThis.fetch,
  }) {
    this.baseUrl = validarUrlGateway(baseUrl);
    this.originSecret = typeof originSecret === 'string' ? originSecret.trim() : '';
    this.bearerToken = typeof bearerToken === 'string' ? bearerToken.trim() : '';
    this.region = region;
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : TIMEOUT_DEFECTO_MS;
    if (typeof fetchFn !== 'function') {
      throw new TypeError('fetchFn debe ser una función compatible con Fetch API.');
    }
    this.fetchFn = fetchFn;
  }

  /**
   * Ejecuta una solicitud HTTP controlada con AbortController y medición de latencia.
   *
   * @param {string} url - URL absoluta
   * @param {Record<string, string>} headers - Cabeceras HTTP
   * @returns {Promise<{ response: Response, latenciaMs: number }>}
   */
  async _ejecutarFetch(url, headers) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const inicio = performance.now();

    try {
      const response = await this.fetchFn(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const latenciaMs = Number((performance.now() - inicio).toFixed(2));
      return { response, latenciaMs };
    } catch (error) {
      const latenciaMs = Number((performance.now() - inicio).toFixed(2));
      if (error && error.name === 'AbortError') {
        throw new OsrmGatewayError(
          `Tiempo de espera agotado (${this.timeoutMs} ms) consultando el Gateway OSRM.`,
          { status: 504, code: 'TIMEOUT', endpoint: url, latenciaMs }
        );
      }
      throw new OsrmGatewayError(
        `Error de conexión con el túnel Cloudflare OSRM: ${error?.message || String(error)}`,
        { status: 0, code: 'NETWORK_ERROR', endpoint: url, latenciaMs }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Comprueba la disponibilidad del endpoint `/healthz` del Gateway Nginx a través del túnel.
   *
   * @returns {Promise<{ ok: boolean, status: number, body: string, latenciaMs: number, endpoint: string }>}
   */
  async verificarSaludGateway() {
    const endpoint = `${this.baseUrl}${RUTA_HEALTHZ_GATEWAY}`;
    const { response, latenciaMs } = await this._ejecutarFetch(endpoint, { Accept: 'text/plain' });
    const body = (await response.text()).trim();

    return {
      ok: response.ok && body === 'OK',
      status: response.status,
      body,
      latenciaMs,
      endpoint,
    };
  }

  /**
   * Calcula una ruta real en el VPS OSRM protegido enviando la cabecera `X-Origin-Secret`.
   *
   * @param {Array<object|Array>} puntos - Coordenadas [origen, ...hitos, destino]
   * @param {object} [opciones]
   * @param {string} [opciones.region] - Sobrescribe la región configurada
   * @param {boolean} [opciones.usarPrefijoRegion=true] - Usa prefijo `/europe/...`
   * @param {'full'|'simplified'|'false'} [opciones.overview='full'] - Detalle de polilínea
   * @param {'polyline'|'polyline6'|'geojson'} [opciones.geometries='polyline'] - Formato de geometría
   * @param {boolean} [opciones.steps=false] - Incluir maniobras paso a paso
   * @param {boolean} [opciones.exigirSecreto=false] - Si true falla en local antes de enviar si falta secreto
   * @returns {Promise<{
   *   distanciaMetros: number,
   *   distanciaKm: number,
   *   duracionSegundos: number,
   *   duracionMinutos: number,
   *   geometria: string|object|null,
   *   waypoints: Array<object>,
   *   tramos: Array<object>,
   *   latenciaMs: number,
   *   region: string,
   *   endpoint: string,
   *   fuente: string
   * }>}
   */
  async calcularRuta(
    puntos,
    {
      region = this.region,
      usarPrefijoRegion = true,
      overview = 'full',
      geometries = 'polyline',
      steps = false,
      exigirSecreto = false,
    } = {}
  ) {
    if (exigirSecreto && !this.originSecret && !this.bearerToken) {
      throw new OsrmGatewayError(
        `Falta la cabecera obligatoria ${CABECERA_ORIGIN_SECRET} o Authorization Bearer para acceder al Gateway OSRM.`,
        { status: 403, code: 'ORIGIN_SECRET_REQUERIDO' }
      );
    }

    const endpoint = construirUrlRutaOsrm({
      baseUrl: this.baseUrl,
      puntos,
      region,
      usarPrefijoRegion,
      overview,
      geometries,
      steps,
    });

    const headers = crearCabecerasOsrm({
      originSecret: this.originSecret,
      bearerToken: this.bearerToken,
    });

    const { response, latenciaMs } = await this._ejecutarFetch(endpoint, headers);

    if (response.status === 403) {
      throw new OsrmGatewayError(
        '403 Forbidden: acceso rechazado por Nginx Gateway (cabecera X-Origin-Secret ausente o inválida).',
        { status: 403, code: 'ORIGIN_SECRET_INVALIDO', endpoint, latenciaMs }
      );
    }

    if (response.status === 401) {
      throw new OsrmGatewayError(
        '401 Unauthorized: token de autenticación rechazado por Cloudflare Edge.',
        { status: 401, code: 'UNAUTHORIZED', endpoint, latenciaMs }
      );
    }

    if (!response.ok) {
      throw new OsrmGatewayError(
        `Respuesta HTTP inesperada (${response.status}) del Gateway OSRM.`,
        { status: response.status, code: 'HTTP_ERROR', endpoint, latenciaMs }
      );
    }

    const payload = await response.json();
    if (!payload || payload.code !== 'Ok' || !Array.isArray(payload.routes) || payload.routes.length === 0) {
      throw new OsrmGatewayError(
        `OSRM no pudo resolver la ruta (código: ${payload?.code || 'DESCONOCIDO'}).`,
        { status: 422, code: payload?.code || 'NO_ROUTE', endpoint, latenciaMs }
      );
    }

    const rutaPrincipal = payload.routes[0];
    const distanciaMetros = Number(rutaPrincipal.distance);
    const duracionSegundos = Number(rutaPrincipal.duration);

    return {
      distanciaMetros,
      distanciaKm: Number((distanciaMetros / 1000).toFixed(2)),
      duracionSegundos,
      duracionMinutos: Number((duracionSegundos / 60).toFixed(1)),
      geometria: rutaPrincipal.geometry ?? null,
      waypoints: Array.isArray(payload.waypoints) ? payload.waypoints : [],
      tramos: Array.isArray(rutaPrincipal.legs) ? rutaPrincipal.legs : [],
      latenciaMs,
      region,
      endpoint,
      fuente: 'osrm-vps-cloudflare-tunnel',
    };
  }
}

/**
 * Helper funcional directo para calcular una ruta protegida sin instanciar la clase manualmente.
 *
 * @param {object} parametros
 * @returns {Promise<object>} Resultado normalizado de ruta OSRM
 */
export async function consultarRutaOsrm({
  baseUrl,
  originSecret = '',
  bearerToken = '',
  puntos,
  region = 'europe',
  timeoutMs = TIMEOUT_DEFECTO_MS,
  fetchFn = globalThis.fetch,
  ...opcionesRuta
}) {
  const cliente = new OsrmGatewayClient({
    baseUrl,
    originSecret,
    bearerToken,
    region,
    timeoutMs,
    fetchFn,
  });
  return cliente.calcularRuta(puntos, opcionesRuta);
}
