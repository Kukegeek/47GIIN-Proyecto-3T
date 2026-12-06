/**
 * Proveedor de Teselas Vectoriales PMTiles sobre Cloudflare R2 / Workers
 * Componente: M05-UI-Mapa | Tarea: TTTRUCKS-51 (Subtarea 1 de TTTRUCKS-50)
 *
 * Conecta el visor cartográfico Leaflet con el bucket Cloudflare R2 (`maps`)
 * servido mediante Cloudflare Worker (`zentinell-maps-worker`) usando HTTP Range
 * Requests internas sobre `europe/es/pmtiles/es.pmtiles`, caché perimetral
 * Cache-Forever y sobrezoom por GPU entre niveles 15 y 18.
 */

/** Umbral máximo de interactividad cartográfica bajo red 4G (Criterio BDD TTTRUCKS-50) */
export const UMBRAL_INTERACTIVIDAD_4G_MS = 2000;

/** Timeout por defecto para descarga de TileJSON o teselas MVT (ms) */
export const TIMEOUT_TESELA_DEFECTO_MS = 4000;

/** Capacidad por defecto de la caché LRU en memoria del cliente */
export const CAPACIDAD_CACHE_TESELAS_DEFECTO = 256;

/**
 * Configuración canónica del proveedor PMTiles de España en Cloudflare R2/Workers.
 * Alineada con `docs/sprint-2/maps.md`.
 */
export const PMTILES_R2_CONFIG = Object.freeze({
  workerBaseUrl: 'https://zentinell-maps-worker.jnavarro-83.workers.dev',
  bucketR2: 'maps',
  continente: 'europe',
  pais: 'es',
  claveR2Canonica: 'europe/es/pmtiles/es.pmtiles',
  tileTemplate: 'https://zentinell-maps-worker.jnavarro-83.workers.dev/europe/es/{z}/{x}/{y}.mvt',
  tileJsonUrl: 'https://zentinell-maps-worker.jnavarro-83.workers.dev/europe/es.json',
  formatoTesela: 'application/x-protobuf',
  codificacion: 'gzip',
  cacheControlEsperado: 'public, max-age=31536000, s-maxage=31536000, immutable',
  minZoom: 4,
  maxNativeZoom: 15,
  maxMapZoom: 18,
  tamanoTeselaPx: 256,
  atribucion: '© OpenStreetMap contributors · Protomaps PMTiles (Cloudflare R2)',
});

/**
 * Encuadre inicial de España (Península, Baleares y Canarias) para el visor Leaflet.
 */
export const ESPANA_VISTA_INICIAL = Object.freeze({
  centro: Object.freeze([40.4168, -3.7038]),
  zoom: 6,
  bounds: Object.freeze([
    Object.freeze([27.6, -18.2]),
    Object.freeze([43.8, 4.4]),
  ]),
});

/**
 * Definiciones de tema vectorial Protomaps (diurno y nocturno para conducción).
 */
export const ESTILOS_PROTOMAPS = Object.freeze({
  light: Object.freeze({
    id: 'light',
    nombre: 'Protomaps Claro (Operación Diurna)',
    fondo: '#f4f6f8',
    agua: '#a6cee3',
    carreteras: Object.freeze({
      motorway: '#e67e22',
      trunk: '#f39c12',
      primary: '#f1c40f',
      secondary: '#ffffff',
    }),
    etiquetas: '#1f2937',
  }),
  dark: Object.freeze({
    id: 'dark',
    nombre: 'Protomaps Oscuro (Cabina Nocturna)',
    fondo: '#111827',
    agua: '#0f2942',
    carreteras: Object.freeze({
      motorway: '#f59e0b',
      trunk: '#d97706',
      primary: '#64748b',
      secondary: '#475569',
    }),
    etiquetas: '#e5e7eb',
  }),
});

/**
 * Error tipado para incidencias del proveedor de teselas PMTiles / Cloudflare R2.
 */
export class PmTilesProviderError extends Error {
  /**
   * @param {string} message - Descripción legible del error
   * @param {object} [detalles]
   * @param {number} [detalles.status=0] - Código HTTP si procede
   * @param {string} [detalles.code='PMTILES_ERROR'] - Código simbólico interno
   * @param {string} [detalles.url=''] - URL solicitada
   * @param {number} [detalles.latenciaMs=0] - Latencia medida en ms
   */
  constructor(message, { status = 0, code = 'PMTILES_ERROR', url = '', latenciaMs = 0 } = {}) {
    super(message);
    this.name = 'PmTilesProviderError';
    this.status = status;
    this.code = code;
    this.url = url;
    this.latenciaMs = latenciaMs;
  }
}

/**
 * Valida un segmento de ruta territorial (continente o código ISO de país).
 *
 * @param {string} valor
 * @param {string} etiqueta
 * @returns {string} Segmento normalizado en minúsculas
 */
function normalizarSegmentoTerritorial(valor, etiqueta) {
  if (typeof valor !== 'string' || !/^[a-z0-9_-]{2,32}$/i.test(valor.trim())) {
    throw new TypeError(`${etiqueta} debe ser un identificador alfanumérico válido (recibido: '${valor}').`);
  }
  return valor.trim().toLowerCase();
}

/**
 * Valida que la URL base del Worker / R2 utilice HTTPS en entornos remotos
 * (permitiendo HTTP únicamente en localhost / 127.0.0.1 para pruebas locales).
 *
 * @param {string} baseUrl
 * @returns {string} URL normalizada sin barra final
 */
export function validarUrlProveedorR2(baseUrl) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
    throw new TypeError('La URL base del proveedor PMTiles en Cloudflare R2 es obligatoria.');
  }

  let parsed;
  try {
    parsed = new URL(baseUrl.trim());
  } catch {
    throw new TypeError(`URL del proveedor PMTiles inválida: '${baseUrl}'`);
  }

  const esLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && esLocal)) {
    throw new RangeError(
      `El proveedor PMTiles en Cloudflare R2 requiere HTTPS en orígenes remotos (recibido: ${parsed.protocol}).`
    );
  }

  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Resuelve la clave canónica de un archivo `.pmtiles` dentro del bucket Cloudflare R2.
 * Patrón del Worker: `{continente}/{pais}/pmtiles/{pais}.pmtiles`.
 *
 * @param {string} [continente='europe']
 * @param {string} [pais='es']
 * @returns {string} Clave R2
 */
export function resolverClaveR2Pmtiles(continente = PMTILES_R2_CONFIG.continente, pais = PMTILES_R2_CONFIG.pais) {
  const c = normalizarSegmentoTerritorial(continente, 'continente');
  const p = normalizarSegmentoTerritorial(pais, 'pais');
  return `${c}/${p}/pmtiles/${p}.pmtiles`;
}

/**
 * Construye la URL pública de metadatos TileJSON servida por el Cloudflare Worker.
 *
 * @param {object} [opciones]
 * @param {string} [opciones.baseUrl]
 * @param {string} [opciones.continente='europe']
 * @param {string} [opciones.pais='es']
 * @returns {string}
 */
export function construirUrlTileJson({
  baseUrl = PMTILES_R2_CONFIG.workerBaseUrl,
  continente = PMTILES_R2_CONFIG.continente,
  pais = PMTILES_R2_CONFIG.pais,
} = {}) {
  const base = validarUrlProveedorR2(baseUrl);
  const c = normalizarSegmentoTerritorial(continente, 'continente');
  const p = normalizarSegmentoTerritorial(pais, 'pais');
  return `${base}/${c}/${p}.json`;
}

/**
 * Construye la plantilla URL de teselas vectoriales MVT para Leaflet / Protomaps.
 *
 * @param {object} [opciones]
 * @param {string} [opciones.baseUrl]
 * @param {string} [opciones.continente='europe']
 * @param {string} [opciones.pais='es']
 * @returns {string}
 */
export function construirPlantillaTeselasMvt({
  baseUrl = PMTILES_R2_CONFIG.workerBaseUrl,
  continente = PMTILES_R2_CONFIG.continente,
  pais = PMTILES_R2_CONFIG.pais,
} = {}) {
  const base = validarUrlProveedorR2(baseUrl);
  const c = normalizarSegmentoTerritorial(continente, 'continente');
  const p = normalizarSegmentoTerritorial(pais, 'pais');
  return `${base}/${c}/${p}/{z}/{x}/{y}.mvt`;
}

/**
 * Resuelve las coordenadas Z/X/Y de una tesela aplicando sobrezoom por GPU cuando
 * `z > maxNativeZoom` (evita peticiones HTTP redundantes a Cloudflare R2 entre zoom 15 y 18).
 *
 * @param {object} params
 * @param {number} params.z - Nivel de zoom solicitado
 * @param {number} params.x - Columna de tesela en el nivel `z`
 * @param {number} params.y - Fila de tesela en el nivel `z`
 * @param {string} [params.baseUrl]
 * @param {string} [params.continente='europe']
 * @param {string} [params.pais='es']
 * @param {number} [params.maxNativeZoom=15]
 * @param {number} [params.maxMapZoom=18]
 * @returns {{
 *   url: string,
 *   zSolicitado: number,
 *   zNativo: number,
 *   xNativo: number,
 *   yNativo: number,
 *   esSobrezoom: boolean,
 *   escalaSobrezoom: number
 * }}
 */
export function construirUrlTeselaMvt({
  z,
  x,
  y,
  baseUrl = PMTILES_R2_CONFIG.workerBaseUrl,
  continente = PMTILES_R2_CONFIG.continente,
  pais = PMTILES_R2_CONFIG.pais,
  maxNativeZoom = PMTILES_R2_CONFIG.maxNativeZoom,
  maxMapZoom = PMTILES_R2_CONFIG.maxMapZoom,
}) {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) {
    throw new TypeError('Las coordenadas de tesela (z, x, y) deben ser números enteros.');
  }
  if (z < 0 || z > maxMapZoom) {
    throw new RangeError(`Nivel de zoom fuera de rango [0, ${maxMapZoom}]: recibido ${z}.`);
  }

  const maxIndice = 2 ** z - 1;
  if (x < 0 || x > maxIndice || y < 0 || y > maxIndice) {
    throw new RangeError(`Coordenadas (x=${x}, y=${y}) fuera del rango válido [0, ${maxIndice}] para z=${z}.`);
  }

  const esSobrezoom = z > maxNativeZoom;
  const delta = esSobrezoom ? z - maxNativeZoom : 0;
  const zNativo = esSobrezoom ? maxNativeZoom : z;
  const xNativo = esSobrezoom ? Math.floor(x / 2 ** delta) : x;
  const yNativo = esSobrezoom ? Math.floor(y / 2 ** delta) : y;
  const escalaSobrezoom = 2 ** delta;

  const plantilla = construirPlantillaTeselasMvt({ baseUrl, continente, pais });
  const url = plantilla
    .replace('{z}', String(zNativo))
    .replace('{x}', String(xNativo))
    .replace('{y}', String(yNativo));

  return {
    url,
    zSolicitado: z,
    zNativo,
    xNativo,
    yNativo,
    esSobrezoom,
    escalaSobrezoom,
  };
}

/**
 * Proveedor desacoplado de teselas vectoriales PMTiles alojadas en Cloudflare R2
 * con caché LRU local en memoria, soporte de sobrezoom GPU y telemetría de rendimiento.
 */
export class PmTilesR2Provider {
  /**
   * @param {object} [config]
   * @param {string} [config.baseUrl] - URL del Cloudflare Worker
   * @param {string} [config.continente='europe']
   * @param {string} [config.pais='es']
   * @param {string} [config.pmtilesUrl=''] - URL directa a archivo .pmtiles (opcional para Range Requests directas)
   * @param {'light'|'dark'} [config.tema='light']
   * @param {number} [config.minZoom=4]
   * @param {number} [config.maxNativeZoom=15]
   * @param {number} [config.maxMapZoom=18]
   * @param {number} [config.timeoutMs=4000]
   * @param {number} [config.capacidadCache=256]
   * @param {typeof fetch} [config.fetchFn=globalThis.fetch]
   */
  constructor({
    baseUrl = PMTILES_R2_CONFIG.workerBaseUrl,
    continente = PMTILES_R2_CONFIG.continente,
    pais = PMTILES_R2_CONFIG.pais,
    pmtilesUrl = '',
    tema = 'light',
    minZoom = PMTILES_R2_CONFIG.minZoom,
    maxNativeZoom = PMTILES_R2_CONFIG.maxNativeZoom,
    maxMapZoom = PMTILES_R2_CONFIG.maxMapZoom,
    timeoutMs = TIMEOUT_TESELA_DEFECTO_MS,
    capacidadCache = CAPACIDAD_CACHE_TESELAS_DEFECTO,
    fetchFn = globalThis.fetch,
  } = {}) {
    this.baseUrl = validarUrlProveedorR2(baseUrl);
    this.continente = normalizarSegmentoTerritorial(continente, 'continente');
    this.pais = normalizarSegmentoTerritorial(pais, 'pais');
    this.claveR2 = resolverClaveR2Pmtiles(this.continente, this.pais);
    this.tileJsonUrl = construirUrlTileJson({
      baseUrl: this.baseUrl,
      continente: this.continente,
      pais: this.pais,
    });
    this.tileTemplate = construirPlantillaTeselasMvt({
      baseUrl: this.baseUrl,
      continente: this.continente,
      pais: this.pais,
    });
    this.pmtilesUrl = pmtilesUrl ? validarUrlProveedorR2(pmtilesUrl) : '';

    if (!ESTILOS_PROTOMAPS[tema]) {
      throw new RangeError(`Tema Protomaps no soportado: '${tema}'. Use 'light' o 'dark'.`);
    }
    this.tema = tema;
    this.minZoom = minZoom;
    this.maxNativeZoom = maxNativeZoom;
    this.maxMapZoom = maxMapZoom;
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : TIMEOUT_TESELA_DEFECTO_MS;
    this.capacidadCache = Number.isInteger(capacidadCache) && capacidadCache > 0
      ? capacidadCache
      : CAPACIDAD_CACHE_TESELAS_DEFECTO;

    if (typeof fetchFn !== 'function') {
      throw new TypeError('fetchFn debe ser una función compatible con Fetch API.');
    }
    this.fetchFn = fetchFn;

    /** @type {object|null} */
    this._tileJsonCache = null;
    /** @type {Map<string, { datos: ArrayBuffer, bytes: number, cacheControl: string, cfCacheStatus: string }>} */
    this._cacheTeselas = new Map();
    this._metricas = {
      peticionesTileJson: 0,
      hitsCache: 0,
      missesCache: 0,
      peticionesSobrezoom: 0,
      errores: 0,
      totalBytesDescargados: 0,
      latenciasMs: [],
    };
  }

  /**
   * Ejecuta un fetch con timeout controlado por AbortController y medición de latencia.
   *
   * @param {string} url
   * @param {Record<string, string>} headers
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
      this._metricas.errores += 1;
      if (error && error.name === 'AbortError') {
        throw new PmTilesProviderError(
          `Timeout (${this.timeoutMs} ms) descargando recurso PMTiles desde Cloudflare R2.`,
          { status: 504, code: 'TIMEOUT', url, latenciaMs }
        );
      }
      throw new PmTilesProviderError(
        `Error de red consultando Cloudflare R2/Worker: ${error?.message || String(error)}`,
        { status: 0, code: 'NETWORK_ERROR', url, latenciaMs }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Inserta una tesela en la caché LRU expulsando la entrada más antigua si se alcanza la capacidad.
   *
   * @param {string} clave
   * @param {object} entrada
   */
  _guardarEnCacheLru(clave, entrada) {
    if (this._cacheTeselas.has(clave)) {
      this._cacheTeselas.delete(clave);
    } else if (this._cacheTeselas.size >= this.capacidadCache) {
      const claveMasAntigua = this._cacheTeselas.keys().next().value;
      if (claveMasAntigua !== undefined) {
        this._cacheTeselas.delete(claveMasAntigua);
      }
    }
    this._cacheTeselas.set(clave, entrada);
  }

  /**
   * Descarga y valida los metadatos TileJSON del archivo PMTiles de España en Cloudflare R2.
   *
   * @param {{ forzarRecarga?: boolean }} [opciones]
   * @returns {Promise<{
   *   tilejson: object,
   *   tiles: string[],
   *   minzoom: number,
   *   maxzoom: number,
   *   bounds: number[]|null,
   *   cacheControl: string,
   *   cfCacheStatus: string,
   *   desdeCache: boolean,
   *   latenciaMs: number
   * }>}
   */
  async cargarTileJson({ forzarRecarga = false } = {}) {
    if (this._tileJsonCache && !forzarRecarga) {
      return {
        ...this._tileJsonCache,
        desdeCache: true,
        latenciaMs: 0,
      };
    }

    this._metricas.peticionesTileJson += 1;
    const { response, latenciaMs } = await this._ejecutarFetch(this.tileJsonUrl, {
      Accept: 'application/json',
    });

    if (!response.ok) {
      this._metricas.errores += 1;
      throw new PmTilesProviderError(
        `Error HTTP ${response.status} al obtener TileJSON desde Cloudflare R2.`,
        { status: response.status, code: 'TILEJSON_HTTP_ERROR', url: this.tileJsonUrl, latenciaMs }
      );
    }

    const payload = await response.json();
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.tiles) || payload.tiles.length === 0) {
      this._metricas.errores += 1;
      throw new PmTilesProviderError(
        'Metadatos TileJSON inválidos: se esperaba un listado no vacío en "tiles".',
        { status: 422, code: 'TILEJSON_INVALIDO', url: this.tileJsonUrl, latenciaMs }
      );
    }

    const cacheControl = response.headers?.get?.('cache-control') || '';
    const cfCacheStatus = response.headers?.get?.('cf-cache-status') || 'UNKNOWN';
    this._metricas.latenciasMs.push(latenciaMs);

    const resultado = {
      tilejson: payload,
      tiles: payload.tiles,
      minzoom: Number.isFinite(payload.minzoom) ? payload.minzoom : this.minZoom,
      maxzoom: Number.isFinite(payload.maxzoom) ? payload.maxzoom : this.maxNativeZoom,
      bounds: Array.isArray(payload.bounds) ? payload.bounds : null,
      cacheControl,
      cfCacheStatus,
      desdeCache: false,
      latenciaMs,
    };

    this._tileJsonCache = resultado;
    return resultado;
  }

  /**
   * Obtiene una tesela vectorial MVT desde caché LRU local o Cloudflare R2/Worker,
   * traduciendo automáticamente niveles de sobrezoom (`z > maxNativeZoom`) a su tesela padre.
   *
   * @param {number} z
   * @param {number} x
   * @param {number} y
   * @returns {Promise<{
   *   datos: ArrayBuffer,
   *   bytes: number,
   *   url: string,
   *   zSolicitado: number,
   *   zNativo: number,
   *   xNativo: number,
   *   yNativo: number,
   *   esSobrezoom: boolean,
   *   escalaSobrezoom: number,
   *   desdeCache: boolean,
   *   cacheControl: string,
   *   cfCacheStatus: string,
   *   latenciaMs: number
   * }>}
   */
  async obtenerTesela(z, x, y) {
    const resuelta = construirUrlTeselaMvt({
      z,
      x,
      y,
      baseUrl: this.baseUrl,
      continente: this.continente,
      pais: this.pais,
      maxNativeZoom: this.maxNativeZoom,
      maxMapZoom: this.maxMapZoom,
    });

    if (resuelta.esSobrezoom) {
      this._metricas.peticionesSobrezoom += 1;
    }

    const claveCache = `${resuelta.zNativo}/${resuelta.xNativo}/${resuelta.yNativo}`;
    if (this._cacheTeselas.has(claveCache)) {
      const cacheada = this._cacheTeselas.get(claveCache);
      // Refrescar orden LRU
      this._cacheTeselas.delete(claveCache);
      this._cacheTeselas.set(claveCache, cacheada);
      this._metricas.hitsCache += 1;

      return {
        ...resuelta,
        datos: cacheada.datos,
        bytes: cacheada.bytes,
        desdeCache: true,
        cacheControl: cacheada.cacheControl,
        cfCacheStatus: cacheada.cfCacheStatus,
        latenciaMs: 0,
      };
    }

    this._metricas.missesCache += 1;
    const { response, latenciaMs } = await this._ejecutarFetch(resuelta.url, {
      Accept: PMTILES_R2_CONFIG.formatoTesela,
    });

    if (response.status === 204) {
      const vacio = new ArrayBuffer(0);
      const entradaVacia = {
        datos: vacio,
        bytes: 0,
        cacheControl: response.headers?.get?.('cache-control') || '',
        cfCacheStatus: response.headers?.get?.('cf-cache-status') || 'EMPTY',
      };
      this._guardarEnCacheLru(claveCache, entradaVacia);
      this._metricas.latenciasMs.push(latenciaMs);

      return {
        ...resuelta,
        ...entradaVacia,
        desdeCache: false,
        latenciaMs,
      };
    }

    if (!response.ok) {
      this._metricas.errores += 1;
      throw new PmTilesProviderError(
        `Error HTTP ${response.status} descargando tesela MVT ${claveCache} desde Cloudflare R2.`,
        { status: response.status, code: 'TILE_HTTP_ERROR', url: resuelta.url, latenciaMs }
      );
    }

    const datos = await response.arrayBuffer();
    const bytes = datos.byteLength;
    const cacheControl = response.headers?.get?.('cache-control') || '';
    const cfCacheStatus = response.headers?.get?.('cf-cache-status') || 'UNKNOWN';

    this._metricas.totalBytesDescargados += bytes;
    this._metricas.latenciasMs.push(latenciaMs);

    const entrada = { datos, bytes, cacheControl, cfCacheStatus };
    this._guardarEnCacheLru(claveCache, entrada);

    return {
      ...resuelta,
      ...entrada,
      desdeCache: false,
      latenciaMs,
    };
  }

  /**
   * Genera el bloque de opciones listo para instanciar una capa Leaflet (`protomaps-leaflet` o `L.tileLayer`).
   *
   * @param {object} [opcionesExtra]
   * @param {'light'|'dark'} [opcionesExtra.tema]
   * @returns {object}
   */
  crearOpcionesCapaLeaflet({ tema = this.tema, ...resto } = {}) {
    if (!ESTILOS_PROTOMAPS[tema]) {
      throw new RangeError(`Tema Protomaps no soportado: '${tema}'. Use 'light' o 'dark'.`);
    }

    return {
      url: this.pmtilesUrl || this.tileTemplate,
      tileTemplate: this.tileTemplate,
      tileJsonUrl: this.tileJsonUrl,
      claveR2: this.claveR2,
      theme: tema,
      estiloProtomaps: ESTILOS_PROTOMAPS[tema],
      minZoom: this.minZoom,
      maxNativeZoom: this.maxNativeZoom,
      maxZoom: this.maxMapZoom,
      tileSize: PMTILES_R2_CONFIG.tamanoTeselaPx,
      attribution: PMTILES_R2_CONFIG.atribucion,
      crossOrigin: true,
      updateWhenIdle: true,
      updateWhenZooming: false,
      keepBuffer: 2,
      ...resto,
    };
  }

  /**
   * Vacía la caché en memoria de teselas y metadatos TileJSON.
   */
  limpiarCache() {
    this._cacheTeselas.clear();
    this._tileJsonCache = null;
  }

  /**
   * Devuelve métricas de telemetría del proveedor PMTiles para validación 4G (< 2 s).
   *
   * @returns {{
   *   claveR2: string,
   *   tileTemplate: string,
   *   tileJsonUrl: string,
   *   entradasEnCache: number,
   *   hitsCache: number,
   *   missesCache: number,
   *   ratioAciertosCache: number,
   *   peticionesSobrezoom: number,
   *   errores: number,
   *   totalBytesDescargados: number,
   *   latenciaMediaMs: number,
   *   cumpleUmbral4G: boolean
   * }}
   */
  obtenerMetricas() {
    const totalSolicitudes = this._metricas.hitsCache + this._metricas.missesCache;
    const ratioAciertosCache = totalSolicitudes > 0
      ? Number(((this._metricas.hitsCache / totalSolicitudes) * 100).toFixed(2))
      : 0;

    const totalLatencias = this._metricas.latenciasMs.length;
    const latenciaMediaMs = totalLatencias > 0
      ? Number(
          (this._metricas.latenciasMs.reduce((acc, v) => acc + v, 0) / totalLatencias).toFixed(2)
        )
      : 0;

    return {
      claveR2: this.claveR2,
      tileTemplate: this.tileTemplate,
      tileJsonUrl: this.tileJsonUrl,
      entradasEnCache: this._cacheTeselas.size,
      hitsCache: this._metricas.hitsCache,
      missesCache: this._metricas.missesCache,
      ratioAciertosCache,
      peticionesSobrezoom: this._metricas.peticionesSobrezoom,
      errores: this._metricas.errores,
      totalBytesDescargados: this._metricas.totalBytesDescargados,
      latenciaMediaMs,
      cumpleUmbral4G: latenciaMediaMs < UMBRAL_INTERACTIVIDAD_4G_MS,
    };
  }
}
