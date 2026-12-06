/**
 * Gestor Principal del Visor Cartográfico Leaflet + PMTiles (M05)
 * Componente: M05-UI-Mapa | Tarea: TTTRUCKS-51 (Subtarea 1 de TTTRUCKS-50)
 *
 * Integra la instancia de Leaflet con el proveedor de teselas vectoriales PMTiles
 * servidas desde Cloudflare R2/Workers, soportando tanto `protomaps-leaflet`
 * (renderizado vectorial nativo en Canvas) como modo `L.tileLayer` / adaptador
 * compatible con pruebas unitarias sin DOM pesado.
 */

import {
  ESPANA_VISTA_INICIAL,
  ESTILOS_PROTOMAPS,
  PMTILES_R2_CONFIG,
  PmTilesR2Provider,
  UMBRAL_INTERACTIVIDAD_4G_MS,
} from './pmtiles-provider.js';

/** Estados del ciclo de vida del componente cartográfico */
export const ESTADOS_MAPA = Object.freeze({
  NO_INICIALIZADO: 'NO_INICIALIZADO',
  CARGANDO: 'CARGANDO',
  LISTO: 'LISTO',
  ERROR: 'ERROR',
  DESTRUIDO: 'DESTRUIDO',
});

/** Modos de integración de la capa base PMTiles sobre Leaflet */
export const MODOS_CAPA_PMTILES = Object.freeze({
  PROTOMAPS_LEAFLET: 'protomaps-leaflet',
  TILE_LAYER_R2: 'tile-layer-r2',
});

/**
 * Controlador de integración Leaflet + Cloudflare R2 PMTiles para el módulo M05.
 */
export class LeafletMapManager {
  /**
   * @param {object} [opciones]
   * @param {object} [opciones.leaflet=globalThis.L] - Namespace Leaflet (`L`) inyectable
   * @param {object|null} [opciones.protomapsLeaflet=globalThis.protomapsL] - Plugin `protomaps-leaflet` opcional
   * @param {PmTilesR2Provider} [opciones.provider] - Proveedor PMTiles R2 preconfigurado
   * @param {object} [opciones.providerConfig] - Configuración para crear un `PmTilesR2Provider` si no se inyecta
   * @param {'light'|'dark'} [opciones.tema='light'] - Tema inicial Protomaps
   * @param {Function} [opciones.onListo] - Callback al finalizar la carga inicial
   * @param {Function} [opciones.onCambioTema] - Callback al alternar tema diurno/nocturno
   * @param {Function} [opciones.onErrorTesela] - Callback ante error de carga de teselas
   */
  constructor({
    leaflet = globalThis.L,
    protomapsLeaflet = globalThis.protomapsL ?? null,
    provider = null,
    providerConfig = {},
    tema = 'light',
    onListo = null,
    onCambioTema = null,
    onErrorTesela = null,
  } = {}) {
    if (!ESTILOS_PROTOMAPS[tema]) {
      throw new RangeError(`Tema cartográfico no válido: '${tema}'. Use 'light' o 'dark'.`);
    }

    this._L = leaflet;
    this._protomapsL = protomapsLeaflet;
    this.provider = provider instanceof PmTilesR2Provider
      ? provider
      : new PmTilesR2Provider({ ...providerConfig, tema });

    this._tema = tema;
    this._onListo = typeof onListo === 'function' ? onListo : null;
    this._onCambioTema = typeof onCambioTema === 'function' ? onCambioTema : null;
    this._onErrorTesela = typeof onErrorTesela === 'function' ? onErrorTesela : null;

    this._estado = ESTADOS_MAPA.NO_INICIALIZADO;
    this._mapa = null;
    this._capaBase = null;
    this._modoCapa = null;
    this._tileJson = null;
    this._tiempoCargaMs = 0;
  }

  /**
   * Crea la capa base PMTiles según las capacidades disponibles (`protomaps-leaflet` o `L.tileLayer`).
   *
   * @param {'light'|'dark'} tema
   * @returns {{ capa: object, modo: string, opciones: object }}
   */
  _construirCapaBase(tema) {
    const opciones = this.provider.crearOpcionesCapaLeaflet({ tema });

    if (this._protomapsL && typeof this._protomapsL.leafletLayer === 'function') {
      const capa = this._protomapsL.leafletLayer({
        url: opciones.url,
        theme: opciones.theme,
        attribution: opciones.attribution,
        maxNativeZoom: opciones.maxNativeZoom,
        maxZoom: opciones.maxZoom,
        minZoom: opciones.minZoom,
      });
      return { capa, modo: MODOS_CAPA_PMTILES.PROTOMAPS_LEAFLET, opciones };
    }

    if (typeof this._L?.tileLayer === 'function') {
      const capa = this._L.tileLayer(opciones.tileTemplate, {
        minZoom: opciones.minZoom,
        maxNativeZoom: opciones.maxNativeZoom,
        maxZoom: opciones.maxZoom,
        tileSize: opciones.tileSize,
        attribution: opciones.attribution,
        crossOrigin: opciones.crossOrigin,
        updateWhenIdle: opciones.updateWhenIdle,
        updateWhenZooming: opciones.updateWhenZooming,
        keepBuffer: opciones.keepBuffer,
      });
      return { capa, modo: MODOS_CAPA_PMTILES.TILE_LAYER_R2, opciones };
    }

    throw new TypeError(
      'La instancia de Leaflet proporcionada no expone `protomapsL.leafletLayer` ni `L.tileLayer`.'
    );
  }

  /**
   * Inicializa el mapa Leaflet en el contenedor indicado y monta la capa PMTiles de Cloudflare R2.
   *
   * @param {string|object} contenedor - ID del elemento DOM o nodo contenedor
   * @param {object} [opciones]
   * @param {[number, number]} [opciones.centro] - Centro inicial [lat, lon]
   * @param {number} [opciones.zoom] - Zoom inicial
   * @param {boolean} [opciones.precargarTileJson=true] - Valida TileJSON en R2 al iniciar
   * @param {boolean} [opciones.preferCanvas=true] - Aceleración Canvas para polilíneas largas
   * @param {boolean} [opciones.zoomControl=true]
   * @param {boolean} [opciones.attributionControl=true]
   * @returns {Promise<{
   *   mapa: object,
   *   capaBase: object,
   *   modoCapa: string,
   *   tileJson: object|null,
   *   tiempoCargaMs: number,
   *   cumpleObjetivo4G: boolean
   * }>}
   */
  async inicializar(
    contenedor,
    {
      centro = [...ESPANA_VISTA_INICIAL.centro],
      zoom = ESPANA_VISTA_INICIAL.zoom,
      precargarTileJson = true,
      preferCanvas = true,
      zoomControl = true,
      attributionControl = true,
      ...opcionesMapaExtra
    } = {}
  ) {
    if (!contenedor || (typeof contenedor !== 'string' && typeof contenedor !== 'object')) {
      throw new TypeError('El contenedor del mapa Leaflet es obligatorio (ID string o elemento DOM).');
    }
    if (!this._L || typeof this._L.map !== 'function') {
      throw new TypeError('Se requiere una instancia válida de Leaflet (`L.map`) para inicializar el visor.');
    }
    if (this._estado === ESTADOS_MAPA.LISTO && this._mapa) {
      return {
        mapa: this._mapa,
        capaBase: this._capaBase,
        modoCapa: this._modoCapa,
        tileJson: this._tileJson,
        tiempoCargaMs: this._tiempoCargaMs,
        cumpleObjetivo4G: this._tiempoCargaMs < UMBRAL_INTERACTIVIDAD_4G_MS,
      };
    }

    this._estado = ESTADOS_MAPA.CARGANDO;
    const inicio = performance.now();

    try {
      if (precargarTileJson) {
        this._tileJson = await this.provider.cargarTileJson();
      }

      this._mapa = this._L.map(contenedor, {
        center: centro,
        zoom,
        minZoom: this.provider.minZoom,
        maxZoom: this.provider.maxMapZoom,
        preferCanvas,
        zoomControl,
        attributionControl,
        ...opcionesMapaExtra,
      });

      const { capa, modo } = this._construirCapaBase(this._tema);
      this._capaBase = capa;
      this._modoCapa = modo;

      if (typeof this._capaBase.on === 'function' && this._onErrorTesela) {
        this._capaBase.on('tileerror', (evento) => this._onErrorTesela(evento));
      }

      if (typeof this._capaBase.addTo === 'function') {
        this._capaBase.addTo(this._mapa);
      } else if (typeof this._mapa.addLayer === 'function') {
        this._mapa.addLayer(this._capaBase);
      }

      this._tiempoCargaMs = Number((performance.now() - inicio).toFixed(2));
      this._estado = ESTADOS_MAPA.LISTO;

      const resultado = {
        mapa: this._mapa,
        capaBase: this._capaBase,
        modoCapa: this._modoCapa,
        tileJson: this._tileJson,
        tiempoCargaMs: this._tiempoCargaMs,
        cumpleObjetivo4G: this._tiempoCargaMs < UMBRAL_INTERACTIVIDAD_4G_MS,
      };

      if (this._onListo) {
        this._onListo(resultado);
      }

      return resultado;
    } catch (error) {
      this._estado = ESTADOS_MAPA.ERROR;
      throw error;
    }
  }

  /**
   * Alterna dinámicamente el tema visual Protomaps (`light` / `dark`) preservando
   * el encuadre y el resto de capas vectoriales del mapa.
   *
   * @param {'light'|'dark'} nuevoTema
   * @returns {{ tema: string, modoCapa: string, estilo: object }}
   */
  cambiarTema(nuevoTema) {
    if (!ESTILOS_PROTOMAPS[nuevoTema]) {
      throw new RangeError(`Tema Protomaps no válido: '${nuevoTema}'. Use 'light' o 'dark'.`);
    }
    if (this._estado !== ESTADOS_MAPA.LISTO || !this._mapa) {
      throw new Error('No se puede cambiar el tema antes de inicializar el mapa Leaflet.');
    }

    if (this._capaBase) {
      if (typeof this._mapa.removeLayer === 'function') {
        this._mapa.removeLayer(this._capaBase);
      } else if (typeof this._capaBase.remove === 'function') {
        this._capaBase.remove();
      }
    }

    this._tema = nuevoTema;
    this.provider.tema = nuevoTema;

    const { capa, modo } = this._construirCapaBase(nuevoTema);
    this._capaBase = capa;
    this._modoCapa = modo;

    if (typeof this._capaBase.addTo === 'function') {
      this._capaBase.addTo(this._mapa);
    } else if (typeof this._mapa.addLayer === 'function') {
      this._mapa.addLayer(this._capaBase);
    }

    const salida = {
      tema: this._tema,
      modoCapa: this._modoCapa,
      estilo: ESTILOS_PROTOMAPS[this._tema],
    };

    if (this._onCambioTema) {
      this._onCambioTema(salida);
    }

    return salida;
  }

  /**
   * Devuelve la instancia nativa de Leaflet para acoplar capas de rutas o controles táctiles.
   *
   * @returns {object}
   */
  obtenerInstanciaMapa() {
    if (!this._mapa || this._estado !== ESTADOS_MAPA.LISTO) {
      throw new Error('El mapa Leaflet no está inicializado.');
    }
    return this._mapa;
  }

  /**
   * Devuelve una instantánea inmutable del estado operativo y telemetría del visor.
   *
   * @returns {object}
   */
  obtenerEstado() {
    const centro = this._mapa && typeof this._mapa.getCenter === 'function'
      ? this._mapa.getCenter()
      : null;
    const zoom = this._mapa && typeof this._mapa.getZoom === 'function'
      ? this._mapa.getZoom()
      : null;

    return {
      estado: this._estado,
      tema: this._tema,
      modoCapa: this._modoCapa,
      centro,
      zoom,
      maxNativeZoom: this.provider.maxNativeZoom,
      maxMapZoom: this.provider.maxMapZoom,
      claveR2: this.provider.claveR2,
      tiempoCargaMs: this._tiempoCargaMs,
      cumpleObjetivo4G: this._tiempoCargaMs < UMBRAL_INTERACTIVIDAD_4G_MS,
      metricasProveedor: this.provider.obtenerMetricas(),
      configR2: {
        bucket: PMTILES_R2_CONFIG.bucketR2,
        tileTemplate: this.provider.tileTemplate,
        tileJsonUrl: this.provider.tileJsonUrl,
      },
    };
  }

  /**
   * Libera la capa base y destruye ordenadamente la instancia de Leaflet.
   */
  destruir() {
    if (this._mapa && this._capaBase && typeof this._mapa.removeLayer === 'function') {
      this._mapa.removeLayer(this._capaBase);
    }
    if (this._mapa && typeof this._mapa.remove === 'function') {
      this._mapa.remove();
    }
    this._capaBase = null;
    this._mapa = null;
    this._estado = ESTADOS_MAPA.DESTRUIDO;
  }
}
