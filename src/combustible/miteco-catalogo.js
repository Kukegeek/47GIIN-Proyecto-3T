/**
 * Ingesta, parseo y validación de vigencia (< 24 h) del catálogo oficial de estaciones
 * de servicio del MITECO (> 10.000 estaciones) a través del Cloudflare Worker de
 * Zentinell Energy (`zentinell-spain-fuel-worker.jnavarro-83.workers.dev`), con fallback
 * automático al endpoint legacy del Worker y al servicio REST oficial del MITECO.
 *
 * Componente: M03-Combustible; M04-Persistencia-SQLite | Tarea: TTTRUCKS-89 (Subtarea 1 de TTTRUCKS-88)
 * Feature flag: `FF_TTTRUCKS_89_CATALOGO_MITECO`
 */

import { validarCoordenada } from '../rutas/haversine.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-89 */
export const FEATURE_FLAG_TTTRUCKS_89 = Object.freeze({
  flag: 'FF_TTTRUCKS_89_CATALOGO_MITECO',
  subtarea: 'TTTRUCKS-89',
  historia: 'TTTRUCKS-88',
  componente: 'M03-Combustible;M04-Persistencia-SQLite',
  habilitadoPorDefecto: true,
});

/** Endpoints oficiales de Zentinell Energy (Cloudflare Worker) y fallback directo MITECO */
export const FUEL_WORKER_BASE_URL =
  'https://zentinell-spain-fuel-worker.jnavarro-83.workers.dev';

export const FUEL_ENDPOINTS = Object.freeze({
  ZENTINELL_CATALOG_GZ: `${FUEL_WORKER_BASE_URL}/europe/es/gastations/fuel.json.gz`,
  ZENTINELL_CATALOG_LEGACY: `${FUEL_WORKER_BASE_URL}/api/gastations/europe/es/fuel`,
  MITECO_TERRESTRIAL_DIRECT:
    'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/',
});

/** Configuración por defecto del catálogo MITECO */
export const CONFIG_CATALOGO_MITECO = Object.freeze({
  maxHorasVigencia: 24,
  timeoutMs: 25_000,
  cacheTtlMs: 30 * 60 * 1000, // 30 min en memoria
});

/**
 * Error tipado para incidencias de descarga, parseo o caducidad del catálogo MITECO.
 */
export class MitecoCatalogoError extends Error {
  constructor(message, { code = 'MITECO_CATALOG_ERROR', status = 0, endpoint = '', detalles = null } = {}) {
    super(message);
    this.name = 'MitecoCatalogoError';
    this.code = code;
    this.status = status;
    this.endpoint = endpoint;
    this.detalles = detalles;
  }
}

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-89 esté habilitado.
 */
export function verificarFlagCatalogoMiteco(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_89.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_89.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_89.flag} (TTTRUCKS-89) deshabilitado.`
      );
    }
  }
  return true;
}

/**
 * Convierte cadenas numéricas en formato español (`"1,549"`, `"-3,7038"`) o números nativos a float.
 */
export function parsearNumeroEspanol(valor) {
  if (valor === null || valor === undefined || valor === '') return null;
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  const limpio = String(valor).trim().replace(/\s+/g, '').replace(',', '.');
  if (!limpio) return null;
  const n = Number(limpio);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parsea fechas ISO 8601 (`2026-12-22T20:01:08.084Z`) o formato oficial MITECO (`DD/MM/YYYY HH:mm:ss`).
 */
export function parsearFechaCatalogo(fecha) {
  if (!fecha) return null;
  if (fecha instanceof Date) {
    return Number.isNaN(fecha.getTime()) ? null : fecha.toISOString();
  }
  const texto = String(fecha).trim();
  if (!texto) return null;

  // Formato MITECO español: "22/12/2026 14:30:00"
  const m = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const [, dd, mm, yyyy, hh = '00', min = '00', ss = '00'] = m;
    const d = new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min), Number(ss)));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  const d = new Date(texto);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Valida que la fecha de publicación del catálogo tenga una antigüedad estrictamente inferior a 24 horas.
 *
 * @param {string|Date} vigenciaIso
 * @param {object} [opciones]
 * @param {string|Date|number} [opciones.ahora]
 * @param {number} [opciones.maxHorasVigencia=24]
 * @param {boolean} [opciones.estricto=false] - Si true, lanza MitecoCatalogoError si está caducado
 * @returns {{ vigente: boolean, vigenciaIso: string, antiguedadHoras: number, maxHorasVigencia: number }}
 */
export function validarVigenciaCatalogo(
  vigenciaIso,
  { ahora = Date.now(), maxHorasVigencia = CONFIG_CATALOGO_MITECO.maxHorasVigencia, estricto = false } = {}
) {
  const isoNormalizada = parsearFechaCatalogo(vigenciaIso);
  if (!isoNormalizada) {
    if (estricto) {
      throw new MitecoCatalogoError('Fecha de vigencia del catálogo MITECO ausente o inválida.', {
        code: 'MITECO_INVALID_TIMESTAMP',
      });
    }
    return {
      vigente: false,
      vigenciaIso: null,
      antiguedadHoras: Infinity,
      maxHorasVigencia,
    };
  }

  const ahoraMs = ahora instanceof Date ? ahora.getTime() : typeof ahora === 'number' ? ahora : new Date(ahora).getTime();
  const vigenciaMs = new Date(isoNormalizada).getTime();
  const diffHoras = Math.max(0, (ahoraMs - vigenciaMs) / 3_600_000);
  const antiguedadHoras = Number(diffHoras.toFixed(2));
  const vigente = diffHoras < maxHorasVigencia;

  if (estricto && !vigente) {
    throw new MitecoCatalogoError(
      `Catálogo MITECO caducado: antigüedad de ${antiguedadHoras} h (máximo permitido < ${maxHorasVigencia} h).`,
      {
        code: 'MITECO_CATALOG_EXPIRED',
        detalles: { vigenciaIso: isoNormalizada, antiguedadHoras, maxHorasVigencia },
      }
    );
  }

  return {
    vigente,
    vigenciaIso: isoNormalizada,
    antiguedadHoras,
    maxHorasVigencia,
  };
}

/**
 * Normaliza un registro de estación procedente del Cloudflare Worker de Zentinell Energy.
 */
export function normalizarEstacionZentinell(raw, vigenciaIso) {
  if (!raw || typeof raw !== 'object') return null;

  const lat = parsearNumeroEspanol(raw.latitude ?? raw.lat);
  const lon = parsearNumeroEspanol(raw.longitude ?? raw.lon);
  if (lat === null || lon === null) return null;

  try {
    validarCoordenada({ lat, lon }, 'Estación Zentinell');
  } catch {
    return null;
  }

  const prices = raw.prices && typeof raw.prices === 'object' ? raw.prices : {};
  const precioGasoleoA = parsearNumeroEspanol(
    prices.dieselA ?? prices.gasoleoA ?? raw.precio_gasoleo_a
  );
  if (precioGasoleoA === null || precioGasoleoA <= 0) return null;

  const precioAdblue = parsearNumeroEspanol(prices.adblue ?? prices.adBlue ?? raw.precio_adblue) ?? 0;
  const precioGasoleoPremium = parsearNumeroEspanol(prices.dieselPremium ?? raw.precio_gasoleo_premium);
  const codigoMiteco = String(raw.ideess ?? raw.id ?? raw.codigo_miteco ?? '').trim();
  if (!codigoMiteco) return null;

  const rotulo = String(raw.brandClean || raw.brand || raw.rotulo || 'Sin rótulo').trim();
  const direccion = String(raw.address || raw.direccion || 'Dirección no disponible').trim();

  return {
    codigo_miteco: codigoMiteco,
    rotulo,
    direccion,
    localidad: String(raw.municipality || raw.locality || raw.localidad || '').trim() || null,
    provincia: String(raw.province || raw.provincia || '').trim() || null,
    cp: String(raw.postalCode || raw.cp || '').trim() || null,
    lat: Number(lat.toFixed(6)),
    lon: Number(lon.toFixed(6)),
    precio_gasoleo_a: Number(precioGasoleoA.toFixed(3)),
    precio_gasoleo_premium: precioGasoleoPremium != null && precioGasoleoPremium > 0
      ? Number(precioGasoleoPremium.toFixed(3))
      : null,
    precio_adblue: Number(Math.max(0, precioAdblue).toFixed(3)),
    horario: raw.schedule || raw.osmOpeningHours || null,
    margen: raw.margin || null,
    tipo_venta: raw.saleType || 'P',
    abierta_ahora: raw.isOpenNow ?? null,
    servicios: raw.services || null,
    vigencia_precios: vigenciaIso,
  };
}

/**
 * Normaliza un registro en formato oficial directo del Ministerio (MITECO `ListaEESSPrecio`).
 */
export function normalizarEstacionMiteco(raw, vigenciaIso) {
  if (!raw || typeof raw !== 'object') return null;

  const lat = parsearNumeroEspanol(raw['Latitud'] ?? raw.lat);
  const lon = parsearNumeroEspanol(raw['Longitud (WGS84)'] ?? raw['Longitud'] ?? raw.lon);
  if (lat === null || lon === null) return null;

  try {
    validarCoordenada({ lat, lon }, 'Estación MITECO');
  } catch {
    return null;
  }

  const precioGasoleoA = parsearNumeroEspanol(
    raw['Precio Gasoleo A'] ?? raw['Precio Gasóleo A'] ?? raw.precio_gasoleo_a
  );
  if (precioGasoleoA === null || precioGasoleoA <= 0) return null;

  const precioAdblue = parsearNumeroEspanol(raw['Precio Adblue'] ?? raw['Precio AdBlue'] ?? raw.precio_adblue) ?? 0;
  const precioGasoleoPremium = parsearNumeroEspanol(raw['Precio Gasoleo Premium'] ?? raw.precio_gasoleo_premium);
  const codigoMiteco = String(raw['IDEESS'] ?? raw.codigo_miteco ?? '').trim();
  if (!codigoMiteco) return null;

  return {
    codigo_miteco: codigoMiteco,
    rotulo: String(raw['Rótulo'] || raw.rotulo || 'Sin rótulo').trim(),
    direccion: String(raw['Dirección'] || raw.direccion || 'Dirección no disponible').trim(),
    localidad: String(raw['Municipio'] || raw['Localidad'] || raw.localidad || '').trim() || null,
    provincia: String(raw['Provincia'] || raw.provincia || '').trim() || null,
    cp: String(raw['C.P.'] || raw.cp || '').trim() || null,
    lat: Number(lat.toFixed(6)),
    lon: Number(lon.toFixed(6)),
    precio_gasoleo_a: Number(precioGasoleoA.toFixed(3)),
    precio_gasoleo_premium: precioGasoleoPremium != null && precioGasoleoPremium > 0
      ? Number(precioGasoleoPremium.toFixed(3))
      : null,
    precio_adblue: Number(Math.max(0, precioAdblue).toFixed(3)),
    horario: raw['Horario'] || null,
    margen: raw['Margen'] || null,
    tipo_venta: raw['Tipo Venta'] || 'P',
    abierta_ahora: null,
    servicios: null,
    vigencia_precios: vigenciaIso,
  };
}

/**
 * Parsea el payload completo del catálogo (formato Zentinell Energy Worker o MITECO directo),
 * normaliza las estaciones terrestres válidas con Gasóleo A y evalúa la vigencia (< 24 h).
 *
 * @param {object} payload
 * @param {object} [opciones]
 * @returns {{
 *   fuenteFormato: 'zentinell-worker'|'miteco-directo',
 *   vigencia: { vigente: boolean, vigenciaIso: string, antiguedadHoras: number, maxHorasVigencia: number },
 *   totalBruto: number,
 *   totalValidas: number,
 *   descartadas: number,
 *   estaciones: Array<object>,
 *   metadatos: object
 * }}
 */
export function parsearCatalogoCombustible(payload, opciones = {}) {
  verificarFlagCatalogoMiteco(opciones.flags);

  if (!payload || typeof payload !== 'object') {
    throw new MitecoCatalogoError('Payload del catálogo MITECO vacío o inválido.', {
      code: 'MITECO_INVALID_PAYLOAD',
    });
  }

  const esZentinell = Array.isArray(payload.terrestrial);
  const esMitecoDirecto = Array.isArray(payload.ListaEESSPrecio);

  if (!esZentinell && !esMitecoDirecto) {
    throw new MitecoCatalogoError(
      'Formato de catálogo no reconocido: se esperaba `terrestrial[]` (Zentinell Worker) o `ListaEESSPrecio[]` (MITECO).',
      { code: 'MITECO_UNKNOWN_FORMAT' }
    );
  }

  const fechaBruta = esZentinell
    ? payload.metadata?.generatedAt ?? opciones.fechaFallback ?? new Date().toISOString()
    : payload.Fecha ?? opciones.fechaFallback ?? new Date().toISOString();

  const vigencia = validarVigenciaCatalogo(fechaBruta, {
    ahora: opciones.ahora ?? Date.now(),
    maxHorasVigencia: opciones.maxHorasVigencia ?? CONFIG_CATALOGO_MITECO.maxHorasVigencia,
    estricto: Boolean(opciones.validarVigenciaEstricta),
  });

  const listaBruta = esZentinell ? payload.terrestrial : payload.ListaEESSPrecio;
  const vigenciaFinal = vigencia.vigenciaIso || new Date().toISOString();
  const soloVentaPublico = opciones.soloVentaPublico !== false;
  const estaciones = [];
  const codigosVistos = new Set();

  for (let i = 0; i < listaBruta.length; i += 1) {
    const raw = listaBruta[i];
    const norm = esZentinell
      ? normalizarEstacionZentinell(raw, vigenciaFinal)
      : normalizarEstacionMiteco(raw, vigenciaFinal);
    if (!norm) continue;
    if (soloVentaPublico && norm.tipo_venta && String(norm.tipo_venta).toUpperCase() === 'R') {
      continue; // Excluir estaciones restringidas a socios/cooperativas salvo que se soliciten
    }
    if (codigosVistos.has(norm.codigo_miteco)) continue;
    codigosVistos.add(norm.codigo_miteco);
    estaciones.push(norm);
  }

  return {
    fuenteFormato: esZentinell ? 'zentinell-worker' : 'miteco-directo',
    vigencia,
    totalBruto: listaBruta.length,
    totalValidas: estaciones.length,
    descartadas: listaBruta.length - estaciones.length,
    estaciones,
    metadatos: esZentinell
      ? payload.metadata || {}
      : { source: 'MITECO Directo', fechaOriginal: payload.Fecha || null },
  };
}

/**
 * Decodifica una respuesta HTTP que puede venir ya descomprimida o en bytes gzip crudos (`0x1f 0x8b`).
 */
async function decodificarRespuestaJsonOGzip(resp) {
  const arrBuf = await resp.arrayBuffer();
  const bytes = new Uint8Array(arrBuf);
  const esGzipCrudo = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

  if (!esGzipCrudo) {
    const txt = new TextDecoder('utf-8').decode(bytes);
    return JSON.parse(txt);
  }

  // Entorno Node.js
  if (typeof process !== 'undefined' && process.versions?.node) {
    const zlib = await import('node:zlib');
    const txt = zlib.gunzipSync(Buffer.from(bytes)).toString('utf8');
    return JSON.parse(txt);
  }

  // Entorno navegador moderno (DecompressionStream)
  if (typeof DecompressionStream === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const txt = await new Response(stream).text();
    return JSON.parse(txt);
  }

  throw new MitecoCatalogoError('Entorno sin soporte de descompresión gzip.', {
    code: 'MITECO_GZIP_UNSUPPORTED',
  });
}

/**
 * Cliente desacoplado de ingesta del catálogo de gasolineras de España (Zentinell Energy
 * Cloudflare Worker como origen primario y MITECO REST como fallback directo).
 */
export class ClienteCatalogoMiteco {
  constructor({
    endpoints = [
      FUEL_ENDPOINTS.ZENTINELL_CATALOG_GZ,
      FUEL_ENDPOINTS.ZENTINELL_CATALOG_LEGACY,
      FUEL_ENDPOINTS.MITECO_TERRESTRIAL_DIRECT,
    ],
    timeoutMs = CONFIG_CATALOGO_MITECO.timeoutMs,
    cacheTtlMs = CONFIG_CATALOGO_MITECO.cacheTtlMs,
    maxHorasVigencia = CONFIG_CATALOGO_MITECO.maxHorasVigencia,
    fetchFn = globalThis.fetch,
    flags = {},
  } = {}) {
    if (typeof fetchFn !== 'function') {
      throw new TypeError('ClienteCatalogoMiteco requiere una función fetch válida.');
    }
    this.endpoints = Array.isArray(endpoints) ? [...endpoints] : [endpoints];
    this.timeoutMs = timeoutMs;
    this.cacheTtlMs = cacheTtlMs;
    this.maxHorasVigencia = maxHorasVigencia;
    this._fetch = (...args) => fetchFn(...args);
    this._flags = flags;
    this._cache = null;
  }

  limpiarCache() {
    this._cache = null;
  }

  async _descargarEndpoint(url) {
    const inicio = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const resp = await this._fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      const latenciaMs = Number((performance.now() - inicio).toFixed(2));
      if (!resp.ok) {
        throw new MitecoCatalogoError(`HTTP ${resp.status} descargando catálogo de combustible.`, {
          status: resp.status,
          code: `HTTP_${resp.status}`,
          endpoint: url,
        });
      }
      const payload = await decodificarRespuestaJsonOGzip(resp);
      return { payload, latenciaMs, endpoint: url };
    } catch (error) {
      if (error instanceof MitecoCatalogoError) throw error;
      const esAbort = error?.name === 'AbortError';
      throw new MitecoCatalogoError(
        esAbort
          ? `Timeout (${this.timeoutMs} ms) descargando catálogo de combustible.`
          : `Error de red descargando catálogo: ${error?.message || String(error)}`,
        {
          code: esAbort ? 'MITECO_TIMEOUT' : 'MITECO_NETWORK_ERROR',
          endpoint: url,
        }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Descarga, parsea y valida la vigencia (< 24 h) del catálogo de estaciones de España.
   * Utiliza caché en memoria con TTL configurable y cadena de fallback entre endpoints.
   */
  async obtenerCatalogo({
    forzarRed = false,
    validarVigenciaEstricta = true,
    soloVentaPublico = true,
    ahora = Date.now(),
    flags,
  } = {}) {
    verificarFlagCatalogoMiteco(flags ?? this._flags);

    if (!forzarRed && this.cacheTtlMs > 0 && this._cache && this._cache.expiraEn > Date.now()) {
      const vigenciaCache = validarVigenciaCatalogo(this._cache.catalogo.vigencia.vigenciaIso, {
        ahora,
        maxHorasVigencia: this.maxHorasVigencia,
        estricto: validarVigenciaEstricta,
      });
      return {
        ...this._cache.catalogo,
        vigencia: vigenciaCache,
        desdeCache: true,
        latenciaMs: 0,
      };
    }

    const errores = [];
    for (const url of this.endpoints) {
      try {
        const { payload, latenciaMs, endpoint } = await this._descargarEndpoint(url);
        const parseado = parsearCatalogoCombustible(payload, {
          ahora,
          maxHorasVigencia: this.maxHorasVigencia,
          validarVigenciaEstricta,
          soloVentaPublico,
          flags: flags ?? this._flags,
        });

        const resultado = {
          ...parseado,
          endpoint,
          desdeCache: false,
          latenciaMs,
        };

        if (this.cacheTtlMs > 0) {
          this._cache = {
            expiraEn: Date.now() + this.cacheTtlMs,
            catalogo: resultado,
          };
        }
        return resultado;
      } catch (err) {
        errores.push(`${url} -> ${err.message}`);
        // Si el error es estrictamente de vigencia caducada en el catálogo, propagamos o probamos siguiente fuente
        if (err instanceof MitecoCatalogoError && err.code === 'MITECO_CATALOG_EXPIRED' && this.endpoints.length === 1) {
          throw err;
        }
      }
    }

    throw new MitecoCatalogoError(
      `No se pudo obtener un catálogo MITECO válido en ningún endpoint: ${errores.join(' | ')}`,
      { code: 'MITECO_ALL_ENDPOINTS_FAILED', detalles: errores }
    );
  }
}
