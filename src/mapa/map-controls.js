/**
 * Optimización de Controles Táctiles, Zoom Progresivo y Ajuste Automático de Límites (Bounds)
 * Componente: M05-UI-Mapa | Tarea: TTTRUCKS-53 (Subtarea 3 de TTTRUCKS-50)
 *
 * Optimiza la ergonomía en cabina (móvil/tablet táctil y escritorio) sobre Leaflet:
 * - Controles táctiles accesibles (área mínima 44×44 px WCAG 2.1 / Apple HIG)
 * - Zoom progresivo suave (`zoomSnap: 0.25`, `zoomDelta: 0.5`) con indicador de sobrezoom GPU (z > 15)
 * - Cálculo de bounding box y ajuste automático de límites (`fitBounds`) con padding adaptativo
 *   según viewport, panel lateral de escritorio o hoja inferior móvil, más manejo de punto único.
 */

import { validarCoordenada } from '../rutas/haversine.js';
import { ESPANA_VISTA_INICIAL, PMTILES_R2_CONFIG } from './pmtiles-provider.js';

/** Configuración ergonómica inmutable para interacción táctil y zoom progresivo */
export const CONTROLES_TACTILES_CONFIG = Object.freeze({
  tamanoMinimoObjetivoPx: 44,
  zoomSnap: 0.25,
  zoomDeltaTactil: 0.5,
  zoomDeltaEscritorio: 0.5,
  zoomDeltaRueda: 0.25,
  wheelPxPerZoomLevel: 90,
  wheelDebounceTimeMs: 40,
  inertia: true,
  inertiaDeceleration: 3000,
  bounceAtZoomLimits: true,
  duracionAnimacionSeg: 0.45,
  maxZoomAutoFit: PMTILES_R2_CONFIG.maxNativeZoom,
  zoomPuntoUnico: 13,
  paddingEscritorioPx: Object.freeze([48, 48]),
  paddingMovilPx: Object.freeze([24, 24]),
});

/** Presets de escala cartográfica pensados para logística en España */
export const ZOOM_PRESETS = Object.freeze({
  espana: Object.freeze({ id: 'espana', zoom: 6, descripcion: 'Vista nacional (Península e islas)' }),
  corredor: Object.freeze({ id: 'corredor', zoom: 8, descripcion: 'Corredor interprovincial' }),
  regional: Object.freeze({ id: 'regional', zoom: 10, descripcion: 'Ámbito autonómico / provincial' }),
  urbano: Object.freeze({ id: 'urbano', zoom: 14, descripcion: 'Acceso urbano y polígonos' }),
  detalle: Object.freeze({ id: 'detalle', zoom: 16.5, descripcion: 'Detalle de muelle (sobrezoom GPU)' }),
});

/** Catálogo de acciones estándar para la barra de controles táctiles */
export const BOTONES_TACTILES_DEFECTO = Object.freeze([
  Object.freeze({ id: 'zoom-in', etiquetaAria: 'Acercar mapa', icono: '+', accion: 'zoomIn' }),
  Object.freeze({ id: 'zoom-out', etiquetaAria: 'Alejar mapa', icono: '−', accion: 'zoomOut' }),
  Object.freeze({ id: 'fit-bounds', etiquetaAria: 'Ajustar encuadre a la ruta', icono: '⤢', accion: 'reajustarRuta' }),
  Object.freeze({ id: 'reset-espana', etiquetaAria: 'Centrar mapa en España', icono: 'ES', accion: 'centrarEnEspana' }),
]);

/**
 * Calcula el bounding box normalizado de una colección de coordenadas (`[lat, lon]` o `{ lat, lon }`).
 *
 * @param {Array<object|Array>} puntos
 * @returns {{
 *   southWest: [number, number],
 *   northEast: [number, number],
 *   bounds: [[number, number], [number, number]],
 *   centro: [number, number],
 *   spanLat: number,
 *   spanLon: number,
 *   esPuntoUnico: boolean
 * }}
 */
export function calcularBoundingBox(puntos) {
  if (!Array.isArray(puntos) || puntos.length === 0) {
    throw new RangeError('Se requiere al menos un punto válido para calcular los límites (bounds).');
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (let i = 0; i < puntos.length; i += 1) {
    const { lat, lon } = validarCoordenada(puntos[i], `Punto bounds ${i + 1}`);
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }

  const spanLat = Number((maxLat - minLat).toFixed(6));
  const spanLon = Number((maxLon - minLon).toFixed(6));
  const esPuntoUnico = spanLat < 1e-6 && spanLon < 1e-6;
  const centro = [
    Number(((minLat + maxLat) / 2).toFixed(6)),
    Number(((minLon + maxLon) / 2).toFixed(6)),
  ];

  return {
    southWest: [minLat, minLon],
    northEast: [maxLat, maxLon],
    bounds: [
      [minLat, minLon],
      [maxLat, maxLon],
    ],
    centro,
    spanLat,
    spanLon,
    esPuntoUnico,
  };
}

/**
 * Calcula márgenes `paddingTopLeft` y `paddingBottomRight` adaptativos al tamaño de pantalla
 * y paneles superpuestos (panel lateral en escritorio o bottom-sheet en móvil/tablet).
 *
 * @param {object} [viewport]
 * @param {number} [viewport.ancho=1280]
 * @param {number} [viewport.alto=800]
 * @param {object} [opciones]
 * @param {number} [opciones.panelIzquierdoPx=0]
 * @param {number} [opciones.panelDerechoPx=0]
 * @param {number} [opciones.panelInferiorPx=0]
 * @param {number} [opciones.cabeceraSuperiorPx=0]
 * @returns {{
 *   esMovil: boolean,
 *   paddingTopLeft: [number, number],
 *   paddingBottomRight: [number, number]
 * }}
 */
export function calcularPaddingAdaptativo(
  { ancho = 1280, alto = 800 } = {},
  {
    panelIzquierdoPx = 0,
    panelDerechoPx = 0,
    panelInferiorPx = 0,
    cabeceraSuperiorPx = 0,
  } = {}
) {
  const anchoSeguro = Number.isFinite(ancho) && ancho > 0 ? ancho : 1280;
  const altoSeguro = Number.isFinite(alto) && alto > 0 ? alto : 800;
  const esMovil = anchoSeguro < 768;

  const [baseX, baseY] = esMovil
    ? CONTROLES_TACTILES_CONFIG.paddingMovilPx
    : CONTROLES_TACTILES_CONFIG.paddingEscritorioPx;

  // Limita los márgenes para no colapsar el área útil del mapa en pantallas pequeñas
  const maxMargenX = Math.floor(anchoSeguro * 0.4);
  const maxMargenY = Math.floor(altoSeguro * 0.45);

  const left = Math.min(maxMargenX, baseX + Math.max(0, Number(panelIzquierdoPx) || 0));
  const top = Math.min(maxMargenY, baseY + Math.max(0, Number(cabeceraSuperiorPx) || 0));
  const right = Math.min(maxMargenX, baseX + Math.max(0, Number(panelDerechoPx) || 0));
  const bottom = Math.min(maxMargenY, baseY + Math.max(0, Number(panelInferiorPx) || 0));

  return {
    esMovil,
    paddingTopLeft: [left, top],
    paddingBottomRight: [right, bottom],
  };
}

/**
 * Calcula el siguiente nivel de zoom progresivo respetando `minZoom`, `maxZoom`
 * y señalizando si el usuario entra en franja de sobrezoom por GPU (`z > maxNativeZoom`).
 *
 * @param {number} zoomActual
 * @param {'in'|'out'} direccion
 * @param {object} [opciones]
 * @param {'touch'|'wheel'|'button'} [opciones.origen='button']
 * @param {number} [opciones.minZoom=4]
 * @param {number} [opciones.maxNativeZoom=15]
 * @param {number} [opciones.maxZoom=18]
 * @param {number} [opciones.paso]
 * @returns {{
 *   zoomAnterior: number,
 *   zoomNuevo: number,
 *   deltaAplicado: number,
 *   enLimiteMin: boolean,
 *   enLimiteMax: boolean,
 *   enSobrezoomGpu: boolean
 * }}
 */
export function calcularZoomProgresivo(
  zoomActual,
  direccion,
  {
    origen = 'button',
    minZoom = PMTILES_R2_CONFIG.minZoom,
    maxNativeZoom = PMTILES_R2_CONFIG.maxNativeZoom,
    maxZoom = PMTILES_R2_CONFIG.maxMapZoom,
    paso = null,
  } = {}
) {
  if (!Number.isFinite(zoomActual)) {
    throw new TypeError('zoomActual debe ser un número finito.');
  }
  if (direccion !== 'in' && direccion !== 'out') {
    throw new RangeError(`Dirección de zoom inválida: '${direccion}'. Use 'in' o 'out'.`);
  }

  let deltaBase = paso;
  if (!Number.isFinite(deltaBase) || deltaBase <= 0) {
    if (origen === 'wheel') {
      deltaBase = CONTROLES_TACTILES_CONFIG.zoomDeltaRueda;
    } else if (origen === 'touch') {
      deltaBase = CONTROLES_TACTILES_CONFIG.zoomDeltaTactil;
    } else {
      deltaBase = CONTROLES_TACTILES_CONFIG.zoomDeltaEscritorio;
    }
  }

  const signo = direccion === 'in' ? 1 : -1;
  const sinClamping = zoomActual + signo * deltaBase;
  const snap = CONTROLES_TACTILES_CONFIG.zoomSnap;
  const ajustado = Math.round(sinClamping / snap) * snap;
  const zoomNuevo = Number(Math.max(minZoom, Math.min(maxZoom, ajustado)).toFixed(2));

  return {
    zoomAnterior: zoomActual,
    zoomNuevo,
    deltaAplicado: Number((zoomNuevo - zoomActual).toFixed(2)),
    enLimiteMin: zoomNuevo <= minZoom,
    enLimiteMax: zoomNuevo >= maxZoom,
    enSobrezoomGpu: zoomNuevo > maxNativeZoom,
  };
}

/**
 * Construye el perfil de opciones táctiles y de zoom suave para una instancia de Leaflet.
 *
 * @param {boolean} [esTactil=true]
 * @param {object} [extra]
 * @returns {object}
 */
export function normalizarOpcionesTactiles(esTactil = true, extra = {}) {
  return {
    zoomSnap: CONTROLES_TACTILES_CONFIG.zoomSnap,
    zoomDelta: esTactil
      ? CONTROLES_TACTILES_CONFIG.zoomDeltaTactil
      : CONTROLES_TACTILES_CONFIG.zoomDeltaEscritorio,
    wheelPxPerZoomLevel: CONTROLES_TACTILES_CONFIG.wheelPxPerZoomLevel,
    wheelDebounceTime: CONTROLES_TACTILES_CONFIG.wheelDebounceTimeMs,
    touchZoom: Boolean(esTactil),
    bounceAtZoomLimits: CONTROLES_TACTILES_CONFIG.bounceAtZoomLimits,
    inertia: CONTROLES_TACTILES_CONFIG.inertia,
    inertiaDeceleration: CONTROLES_TACTILES_CONFIG.inertiaDeceleration,
    boxZoom: !esTactil,
    tapHold: false,
    ...extra,
  };
}

/**
 * Controlador de viewport, gestos táctiles, zoom progresivo y auto-encuadre para el visor Leaflet M05.
 */
export class MapViewportController {
  /**
   * @param {object} config
   * @param {object} config.mapa - Instancia de mapa Leaflet (`L.Map`)
   * @param {number} [config.minZoom=4]
   * @param {number} [config.maxNativeZoom=15]
   * @param {number} [config.maxZoom=18]
   * @param {boolean} [config.esTactil=true]
   * @param {{ ancho?: number, alto?: number }} [config.viewport]
   * @param {Function} [config.onCambioViewport] - Callback tras zoom o fitBounds
   */
  constructor({
    mapa,
    minZoom = PMTILES_R2_CONFIG.minZoom,
    maxNativeZoom = PMTILES_R2_CONFIG.maxNativeZoom,
    maxZoom = PMTILES_R2_CONFIG.maxMapZoom,
    esTactil = true,
    viewport = { ancho: 1280, alto: 800 },
    onCambioViewport = null,
  }) {
    if (!mapa || typeof mapa !== 'object') {
      throw new TypeError('MapViewportController requiere una instancia válida de mapa Leaflet.');
    }

    this._mapa = mapa;
    this.minZoom = minZoom;
    this.maxNativeZoom = maxNativeZoom;
    this.maxZoom = maxZoom;
    this._esTactil = Boolean(esTactil);
    this._viewport = { ...viewport };
    this._onCambioViewport = typeof onCambioViewport === 'function' ? onCambioViewport : null;

    this._ultimosLimites = null;
    this._controlesInstalados = [];
    this._debounceTimer = null;
    this._ultimoAjusteMs = 0;
  }

  /**
   * Aplica la configuración de gestos táctiles, inercia y zoom progresivo sobre la instancia Leaflet.
   *
   * @param {object} [opciones]
   * @param {boolean} [opciones.esTactil]
   * @returns {object} Opciones aplicadas
   */
  aplicarOptimizacionTactil({ esTactil = this._esTactil, ...extra } = {}) {
    this._esTactil = Boolean(esTactil);
    const opciones = normalizarOpcionesTactiles(this._esTactil, extra);

    if (this._mapa.options && typeof this._mapa.options === 'object') {
      Object.assign(this._mapa.options, opciones);
    }

    if (this._esTactil) {
      this._mapa.touchZoom?.enable?.();
      this._mapa.dragging?.enable?.();
      this._mapa.boxZoom?.disable?.();
    } else {
      this._mapa.scrollWheelZoom?.enable?.();
      this._mapa.boxZoom?.enable?.();
    }

    return opciones;
  }

  /**
   * Ejecuta un paso de zoom progresivo (`in` o `out`) respetando límites y sobrezoom GPU.
   *
   * @param {'in'|'out'} direccion
   * @param {object} [opciones]
   * @param {'touch'|'wheel'|'button'} [opciones.origen='button']
   * @param {boolean} [opciones.animar=true]
   * @returns {object} Resultado del cálculo de zoom
   */
  _ejecutarZoom(direccion, { origen = this._esTactil ? 'touch' : 'button', animar = true } = {}) {
    const zoomActual = typeof this._mapa.getZoom === 'function'
      ? this._mapa.getZoom()
      : ESPANA_VISTA_INICIAL.zoom;

    const calculo = calcularZoomProgresivo(zoomActual, direccion, {
      origen,
      minZoom: this.minZoom,
      maxNativeZoom: this.maxNativeZoom,
      maxZoom: this.maxZoom,
    });

    if (calculo.zoomNuevo !== zoomActual) {
      if (typeof this._mapa.setZoom === 'function') {
        this._mapa.setZoom(calculo.zoomNuevo, { animate: Boolean(animar) });
      } else if (typeof this._mapa.setView === 'function' && typeof this._mapa.getCenter === 'function') {
        this._mapa.setView(this._mapa.getCenter(), calculo.zoomNuevo, { animate: Boolean(animar) });
      }
    }

    if (this._onCambioViewport) {
      this._onCambioViewport({ tipo: `zoom:${direccion}`, ...calculo });
    }

    return calculo;
  }

  /** Acerca progresivamente el mapa */
  zoomIn(opciones = {}) {
    return this._ejecutarZoom('in', opciones);
  }

  /** Aleja progresivamente el mapa */
  zoomOut(opciones = {}) {
    return this._ejecutarZoom('out', opciones);
  }

  /**
   * Lleva el visor a uno de los presets de escala logística (`espana`, `corredor`, `regional`, `urbano`, `detalle`).
   *
   * @param {keyof typeof ZOOM_PRESETS} presetId
   * @param {[number, number]|{lat: number, lon?: number, lng?: number}|null} [centro]
   * @param {{ animar?: boolean }} [opciones]
   * @returns {{ preset: string, zoom: number, centro: [number, number], enSobrezoomGpu: boolean }}
   */
  irAPresetZoom(presetId, centro = null, { animar = true } = {}) {
    const preset = ZOOM_PRESETS[presetId];
    if (!preset) {
      throw new RangeError(
        `Preset de zoom no válido: '${presetId}'. Válidos: ${Object.keys(ZOOM_PRESETS).join(', ')}`
      );
    }

    let centroFinal;
    if (centro) {
      const c = validarCoordenada(centro, 'Centro preset');
      centroFinal = [c.lat, c.lon];
    } else if (typeof this._mapa.getCenter === 'function') {
      const actual = this._mapa.getCenter();
      centroFinal = Array.isArray(actual) ? [actual[0], actual[1]] : [actual.lat, actual.lng ?? actual.lon];
    } else {
      centroFinal = [...ESPANA_VISTA_INICIAL.centro];
    }

    const zoomClamped = Math.max(this.minZoom, Math.min(this.maxZoom, preset.zoom));
    if (animar && typeof this._mapa.flyTo === 'function') {
      this._mapa.flyTo(centroFinal, zoomClamped, { duration: CONTROLES_TACTILES_CONFIG.duracionAnimacionSeg });
    } else if (typeof this._mapa.setView === 'function') {
      this._mapa.setView(centroFinal, zoomClamped, { animate: Boolean(animar) });
    }

    const resultado = {
      preset: preset.id,
      zoom: zoomClamped,
      centro: centroFinal,
      enSobrezoomGpu: zoomClamped > this.maxNativeZoom,
    };

    if (this._onCambioViewport) {
      this._onCambioViewport({ tipo: 'zoom:preset', ...resultado });
    }
    return resultado;
  }

  /**
   * Extrae los límites normalizados a partir de coordenadas, pares bounds o capas Leaflet con `getBounds()`.
   *
   * @param {Array|object} entrada
   * @returns {ReturnType<typeof calcularBoundingBox>}
   */
  _normalizarEntradaBounds(entrada) {
    if (entrada && typeof entrada === 'object' && !Array.isArray(entrada) && typeof entrada.getBounds === 'function') {
      const b = entrada.getBounds();
      if (b && typeof b.getSouthWest === 'function' && typeof b.getNorthEast === 'function') {
        const sw = b.getSouthWest();
        const ne = b.getNorthEast();
        return calcularBoundingBox([
          { lat: sw.lat, lon: sw.lng ?? sw.lon },
          { lat: ne.lat, lon: ne.lng ?? ne.lon },
        ]);
      }
      if (Array.isArray(b)) {
        return calcularBoundingBox(b);
      }
    }

    if (Array.isArray(entrada)) {
      return calcularBoundingBox(entrada);
    }

    if (entrada && typeof entrada === 'object' && ('lat' in entrada)) {
      return calcularBoundingBox([entrada]);
    }

    throw new TypeError('Entrada no válida para ajustarLimites: proporcione coordenadas, bounds o una capa con getBounds().');
  }

  /**
   * Ajusta automáticamente los límites (bounds) del visor Leaflet con padding adaptativo
   * y protección contra singularidad de punto único.
   *
   * @param {Array|object} entrada - Coordenadas, `[[minLat, minLon], [maxLat, maxLon]]` o capa Leaflet
   * @param {object} [opciones]
   * @param {{ ancho?: number, alto?: number }} [opciones.viewport]
   * @param {number} [opciones.panelIzquierdoPx=0]
   * @param {number} [opciones.panelDerechoPx=0]
   * @param {number} [opciones.panelInferiorPx=0]
   * @param {number} [opciones.cabeceraSuperiorPx=0]
   * @param {number} [opciones.maxZoom]
   * @param {boolean} [opciones.animar=true]
   * @returns {{
   *   modo: 'fitBounds'|'setView-punto-unico',
   *   bounds: [[number, number], [number, number]],
   *   centro: [number, number],
   *   paddingTopLeft: [number, number],
   *   paddingBottomRight: [number, number],
   *   maxZoom: number,
   *   tiempoAjusteMs: number
   * }}
   */
  ajustarLimites(
    entrada,
    {
      viewport = this._viewport,
      panelIzquierdoPx = 0,
      panelDerechoPx = 0,
      panelInferiorPx = 0,
      cabeceraSuperiorPx = 0,
      maxZoom = CONTROLES_TACTILES_CONFIG.maxZoomAutoFit,
      animar = true,
    } = {}
  ) {
    const inicio = performance.now();
    const bbox = this._normalizarEntradaBounds(entrada);
    const padding = calcularPaddingAdaptativo(viewport, {
      panelIzquierdoPx,
      panelDerechoPx,
      panelInferiorPx,
      cabeceraSuperiorPx,
    });

    const maxZoomSeguro = Math.max(this.minZoom, Math.min(this.maxZoom, maxZoom));
    let modo = 'fitBounds';

    if (bbox.esPuntoUnico) {
      modo = 'setView-punto-unico';
      const zoomDestino = Math.min(maxZoomSeguro, CONTROLES_TACTILES_CONFIG.zoomPuntoUnico);
      if (animar && typeof this._mapa.flyTo === 'function') {
        this._mapa.flyTo(bbox.centro, zoomDestino, { duration: CONTROLES_TACTILES_CONFIG.duracionAnimacionSeg });
      } else if (typeof this._mapa.setView === 'function') {
        this._mapa.setView(bbox.centro, zoomDestino, { animate: Boolean(animar) });
      }
    } else if (typeof this._mapa.fitBounds === 'function') {
      this._mapa.fitBounds(bbox.bounds, {
        paddingTopLeft: padding.paddingTopLeft,
        paddingBottomRight: padding.paddingBottomRight,
        maxZoom: maxZoomSeguro,
        animate: Boolean(animar),
        duration: CONTROLES_TACTILES_CONFIG.duracionAnimacionSeg,
      });
    } else if (typeof this._mapa.setView === 'function') {
      this._mapa.setView(bbox.centro, this.minZoom, { animate: Boolean(animar) });
    }

    this._ultimosLimites = bbox.bounds;
    this._ultimoAjusteMs = Number((performance.now() - inicio).toFixed(2));

    const resultado = {
      modo,
      bounds: bbox.bounds,
      centro: bbox.centro,
      paddingTopLeft: padding.paddingTopLeft,
      paddingBottomRight: padding.paddingBottomRight,
      maxZoom: maxZoomSeguro,
      tiempoAjusteMs: this._ultimoAjusteMs,
    };

    if (this._onCambioViewport) {
      this._onCambioViewport({ tipo: 'bounds:ajustados', ...resultado });
    }

    return resultado;
  }

  /**
   * Programa un ajuste automático de límites con debounce para evitar saltos bruscos
   * durante cambios rápidos de ventana o reordenación de hitos.
   *
   * @param {Array|object} entrada
   * @param {number} [delayMs=120]
   * @param {object} [opciones]
   * @returns {Promise<object>}
   */
  ajustarLimitesConDebounce(entrada, delayMs = 120, opciones = {}) {
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }

    return new Promise((resolve, reject) => {
      this._debounceTimer = setTimeout(() => {
        this._debounceTimer = null;
        try {
          resolve(this.ajustarLimites(entrada, opciones));
        } catch (err) {
          reject(err);
        }
      }, Math.max(0, Number(delayMs) || 0));
    });
  }

  /**
   * Re-encuadra el mapa sobre la silueta completa de España (Península, Baleares y Canarias).
   *
   * @param {object} [opciones]
   * @returns {object}
   */
  centrarEnEspana(opciones = {}) {
    return this.ajustarLimites(
      [
        [...ESPANA_VISTA_INICIAL.bounds[0]],
        [...ESPANA_VISTA_INICIAL.bounds[1]],
      ],
      { maxZoom: ESPANA_VISTA_INICIAL.zoom, ...opciones }
    );
  }

  /**
   * Registra controles táctiles accesibles (>= 44×44 px, ARIA labels) vinculados a las acciones del controlador.
   *
   * @param {Array<object>} [botones=BOTONES_TACTILES_DEFECTO]
   * @param {object} [opciones]
   * @param {number} [opciones.tamanoPx=44]
   * @param {'topleft'|'topright'|'bottomleft'|'bottomright'} [opciones.posicion='bottomright']
   * @returns {Array<{ id: string, etiquetaAria: string, tamanoPx: number, posicion: string, ejecutar: Function }>}
   */
  instalarControlesTactiles(
    botones = BOTONES_TACTILES_DEFECTO,
    { tamanoPx = CONTROLES_TACTILES_CONFIG.tamanoMinimoObjetivoPx, posicion = 'bottomright' } = {}
  ) {
    if (!Array.isArray(botones) || botones.length === 0) {
      throw new TypeError('Debe proporcionar al menos un botón táctil para instalar controles.');
    }

    const tamanoAccesible = Math.max(
      CONTROLES_TACTILES_CONFIG.tamanoMinimoObjetivoPx,
      Number(tamanoPx) || CONTROLES_TACTILES_CONFIG.tamanoMinimoObjetivoPx
    );

    const controles = botones.map((btn) => {
      const ejecutar = () => {
        if (btn.accion === 'zoomIn') return this.zoomIn({ origen: 'touch' });
        if (btn.accion === 'zoomOut') return this.zoomOut({ origen: 'touch' });
        if (btn.accion === 'centrarEnEspana') return this.centrarEnEspana();
        if (btn.accion === 'reajustarRuta') {
          return this._ultimosLimites ? this.ajustarLimites(this._ultimosLimites) : this.centrarEnEspana();
        }
        if (typeof btn.onClick === 'function') return btn.onClick(this);
        return null;
      };

      return {
        id: btn.id,
        etiquetaAria: btn.etiquetaAria,
        icono: btn.icono || '',
        tamanoPx: tamanoAccesible,
        posicion,
        cumpleAccesibilidadTactil: tamanoAccesible >= CONTROLES_TACTILES_CONFIG.tamanoMinimoObjetivoPx,
        ejecutar,
      };
    });

    this._controlesInstalados = controles;
    return controles;
  }

  /**
   * Devuelve el estado actual del viewport y los controles activos.
   *
   * @returns {object}
   */
  obtenerEstadoViewport() {
    const zoom = typeof this._mapa.getZoom === 'function' ? this._mapa.getZoom() : null;
    const centro = typeof this._mapa.getCenter === 'function' ? this._mapa.getCenter() : null;

    return {
      zoom,
      centro,
      enSobrezoomGpu: typeof zoom === 'number' ? zoom > this.maxNativeZoom : false,
      modoTactil: this._esTactil,
      boundsActuales: this._ultimosLimites,
      controlesActivos: this._controlesInstalados.map((c) => c.id),
      ultimoAjusteMs: this._ultimoAjusteMs,
    };
  }

  /**
   * Cancela temporizadores pendientes y libera los controles registrados.
   */
  destruir() {
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }
    this._controlesInstalados = [];
    this._ultimosLimites = null;
  }
}
