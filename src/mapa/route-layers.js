/**
 * Motor de Renderizado Vectorial Reactivo de Polilíneas OSRM y Capas de Marcadores
 * Componente: M05-UI-Mapa | Tarea: TTTRUCKS-52 (Subtarea 2 de TTTRUCKS-50)
 *
 * Gestiona de forma reactiva sobre una instancia Leaflet:
 * - Polilíneas viales confirmadas desde VPS OSRM (con contorno/casing para contraste)
 * - Polilíneas de previsualización instantánea (TortuosityEngine) y tramos marítimos (ferry/Ro-Ro)
 * - Capas independientes de marcadores interactivos: `hitos`, `estaciones` y `alertas`
 * - Popups HTML escapados (protección XSS), eventos `click` y suscripción reactiva de estado.
 */

import { validarCoordenada } from '../rutas/haversine.js';
import { normalizarGeometriaOsrm } from './polyline-decoder.js';

/** Capas de marcadores interactivos soportadas por el visor M05 */
export const TIPOS_CAPA_MARCADORES = Object.freeze({
  HITOS: 'hitos',
  ESTACIONES: 'estaciones',
  ALERTAS: 'alertas',
});

/** Estilos vectoriales inmutables para polilíneas según estado operativo */
export const ESTILOS_POLILINEA = Object.freeze({
  confirmada: Object.freeze({
    color: '#2563eb',
    weight: 5,
    opacity: 0.95,
    lineCap: 'round',
    lineJoin: 'round',
    casingColor: '#1e3a8a',
    casingWeight: 8,
    casingOpacity: 0.45,
  }),
  preview: Object.freeze({
    color: '#f59e0b',
    weight: 4,
    opacity: 0.85,
    dashArray: '10, 8',
    lineCap: 'round',
    lineJoin: 'round',
    casingColor: '#78350f',
    casingWeight: 6,
    casingOpacity: 0.25,
  }),
  alternativa: Object.freeze({
    color: '#64748b',
    weight: 4,
    opacity: 0.7,
    dashArray: '6, 6',
    lineCap: 'round',
    lineJoin: 'round',
  }),
  maritima: Object.freeze({
    color: '#06b6d4',
    weight: 4,
    opacity: 0.9,
    dashArray: '2, 10',
    lineCap: 'round',
    lineJoin: 'round',
  }),
});

/** Iconografía y metadatos semánticos por tipo de marcador */
export const METADATOS_MARCADOR = Object.freeze({
  origen: Object.freeze({ color: '#16a34a', etiqueta: 'Origen', claseCss: 'tt-marker-origen' }),
  hito: Object.freeze({ color: '#2563eb', etiqueta: 'Hito de paso', claseCss: 'tt-marker-hito' }),
  destino: Object.freeze({ color: '#dc2626', etiqueta: 'Destino', claseCss: 'tt-marker-destino' }),
  estacion: Object.freeze({ color: '#0ea5e9', etiqueta: 'Estación de servicio', claseCss: 'tt-marker-estacion' }),
  alerta_info: Object.freeze({ color: '#3b82f6', etiqueta: 'Aviso informativo', claseCss: 'tt-marker-alerta-info' }),
  alerta_aviso: Object.freeze({ color: '#f59e0b', etiqueta: 'Alerta meteorológica', claseCss: 'tt-marker-alerta-aviso' }),
  alerta_peligro: Object.freeze({ color: '#ef4444', etiqueta: 'Alerta severa', claseCss: 'tt-marker-alerta-peligro' }),
});

/**
 * Escapa caracteres HTML especiales para prevenir inyección XSS en popups de marcadores.
 *
 * @param {unknown} valor
 * @returns {string}
 */
export function escaparHtml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Construye el contenido HTML seguro del popup interactivo de un marcador.
 *
 * @param {string} tipoCapa - 'hitos' | 'estaciones' | 'alertas'
 * @param {object} elemento
 * @returns {string}
 */
export function construirPopupHtml(tipoCapa, elemento) {
  const titulo = escaparHtml(elemento.titulo || elemento.nombre || 'Punto en ruta');
  const subtitulo = elemento.subtitulo || elemento.poblacion || elemento.descripcion || '';

  if (tipoCapa === TIPOS_CAPA_MARCADORES.HITOS) {
    const orden = elemento.orden != null ? `<span class="tt-popup-orden">#${escaparHtml(elemento.orden)}</span> ` : '';
    const eta = elemento.eta ? `<p class="tt-popup-meta"><strong>ETA:</strong> ${escaparHtml(elemento.eta)}</p>` : '';
    const cp = elemento.cp ? `<p class="tt-popup-meta"><strong>CP:</strong> ${escaparHtml(elemento.cp)}</p>` : '';
    return `<div class="tt-popup tt-popup-hito"><h4>${orden}${titulo}</h4>${subtitulo ? `<p>${escaparHtml(subtitulo)}</p>` : ''}${cp}${eta}</div>`;
  }

  if (tipoCapa === TIPOS_CAPA_MARCADORES.ESTACIONES) {
    const precio = elemento.precioGasoleo != null
      ? `<p class="tt-popup-meta"><strong>Gasóleo A:</strong> ${escaparHtml(elemento.precioGasoleo)} €/L</p>`
      : '';
    const marca = elemento.marca ? `<p class="tt-popup-meta"><strong>Marca:</strong> ${escaparHtml(elemento.marca)}</p>` : '';
    return `<div class="tt-popup tt-popup-estacion"><h4>${titulo}</h4>${marca}${precio}${subtitulo ? `<p>${escaparHtml(subtitulo)}</p>` : ''}</div>`;
  }

  const severidad = escaparHtml(elemento.severidad || 'aviso').toUpperCase();
  return `<div class="tt-popup tt-popup-alerta"><h4>[${severidad}] ${titulo}</h4>${subtitulo ? `<p>${escaparHtml(subtitulo)}</p>` : ''}</div>`;
}

/**
 * Renderizador vectorial reactivo de polilíneas OSRM y capas dinámicas de marcadores sobre Leaflet.
 */
export class RouteLayerRenderer {
  /**
   * @param {object} config
   * @param {object} config.mapa - Instancia de mapa Leaflet (`L.Map`)
   * @param {object} [config.leaflet=globalThis.L] - Namespace Leaflet (`L`)
   * @param {Function} [config.onMarcadorClick] - Callback global `(evento)` al pulsar cualquier marcador
   * @param {Function} [config.onRutaClick] - Callback global `(evento)` al pulsar la polilínea
   */
  constructor({
    mapa,
    leaflet = globalThis.L,
    onMarcadorClick = null,
    onRutaClick = null,
  }) {
    if (!mapa || typeof mapa !== 'object') {
      throw new TypeError('RouteLayerRenderer requiere una instancia válida de mapa Leaflet.');
    }
    if (!leaflet || typeof leaflet.polyline !== 'function' || typeof leaflet.layerGroup !== 'function') {
      throw new TypeError('Se requiere una instancia Leaflet válida con `polyline` y `layerGroup`.');
    }

    this._mapa = mapa;
    this._L = leaflet;
    this._onMarcadorClick = typeof onMarcadorClick === 'function' ? onMarcadorClick : null;
    this._onRutaClick = typeof onRutaClick === 'function' ? onRutaClick : null;

    this._grupoRutas = this._crearGrupoEnMapa();
    this._gruposMarcadores = {
      [TIPOS_CAPA_MARCADORES.HITOS]: this._crearGrupoEnMapa(),
      [TIPOS_CAPA_MARCADORES.ESTACIONES]: this._crearGrupoEnMapa(),
      [TIPOS_CAPA_MARCADORES.ALERTAS]: this._crearGrupoEnMapa(),
    };
    this._visibilidadCapas = {
      [TIPOS_CAPA_MARCADORES.HITOS]: true,
      [TIPOS_CAPA_MARCADORES.ESTACIONES]: true,
      [TIPOS_CAPA_MARCADORES.ALERTAS]: true,
    };
    this._datosMarcadores = {
      [TIPOS_CAPA_MARCADORES.HITOS]: [],
      [TIPOS_CAPA_MARCADORES.ESTACIONES]: [],
      [TIPOS_CAPA_MARCADORES.ALERTAS]: [],
    };

    this._estadoRuta = {
      activa: false,
      tipoEstilo: null,
      totalPuntos: 0,
      bounds: null,
      distanciaKm: null,
      duracionMinutos: null,
      tramos: 0,
      tiempoRenderMs: 0,
    };

    /** @type {Set<Function>} */
    this._suscriptores = new Set();
  }

  /**
   * Crea un `L.layerGroup` y lo monta inmediatamente sobre el mapa.
   *
   * @returns {object}
   */
  _crearGrupoEnMapa() {
    const grupo = this._L.layerGroup();
    if (typeof grupo.addTo === 'function') {
      grupo.addTo(this._mapa);
    } else if (typeof this._mapa.addLayer === 'function') {
      this._mapa.addLayer(grupo);
    }
    return grupo;
  }

  /**
   * Registra un listener reactivo que recibe una instantánea tras cada cambio de ruta o capa.
   *
   * @param {Function} listener
   * @returns {Function} Función de cancelación (`unsubscribe`)
   */
  suscribir(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('El listener de suscripción debe ser una función.');
    }
    this._suscriptores.add(listener);
    return () => {
      this._suscriptores.delete(listener);
    };
  }

  /**
   * Emite la instantánea de estado a todos los suscriptores registrados.
   *
   * @param {string} tipoEvento
   */
  _notificar(tipoEvento) {
    const instantanea = {
      evento: tipoEvento,
      ...this.obtenerEstadoCapas(),
    };
    for (const listener of this._suscriptores) {
      listener(instantanea);
    }
  }

  /**
   * Limpia todas las capas vectoriales de ruta sin afectar a los marcadores.
   */
  limpiarRuta() {
    if (typeof this._grupoRutas.clearLayers === 'function') {
      this._grupoRutas.clearLayers();
    }
    this._estadoRuta = {
      activa: false,
      tipoEstilo: null,
      totalPuntos: 0,
      bounds: null,
      distanciaKm: null,
      duracionMinutos: null,
      tramos: 0,
      tiempoRenderMs: 0,
    };
    this._notificar('ruta:limpiada');
  }

  /**
   * Renderiza de forma reactiva una polilínea OSRM real (decodificando `polyline`, `polyline6` o GeoJSON)
   * con capa de contorno (casing) para legibilidad sobre teselas vectoriales claras u oscuras.
   *
   * @param {object|string|Array} entradaOsrm - Objeto resultado de `OsrmGatewayClient.calcularRuta()` o geometría directa
   * @param {object} [opciones]
   * @param {'confirmada'|'preview'|'alternativa'|'maritima'} [opciones.estilo='confirmada']
   * @param {number} [opciones.precision=5]
   * @param {number} [opciones.toleranciaSimplificacion=0]
   * @param {boolean} [opciones.limpiarAnterior=true]
   * @returns {{
   *   totalPuntosOriginales: number,
   *   totalPuntos: number,
   *   formatoOriginal: string,
   *   bounds: [[number, number], [number, number]]|null,
   *   estilo: string,
   *   tiempoRenderMs: number
   * }}
   */
  renderizarRutaOsrm(
    entradaOsrm,
    {
      estilo = 'confirmada',
      precision = 5,
      toleranciaSimplificacion = 0,
      limpiarAnterior = true,
    } = {}
  ) {
    const estiloVisual = ESTILOS_POLILINEA[estilo];
    if (!estiloVisual) {
      throw new RangeError(`Estilo de polilínea no válido: '${estilo}'.`);
    }

    const inicio = performance.now();
    const esResultadoEstructurado = entradaOsrm && typeof entradaOsrm === 'object'
      && !Array.isArray(entradaOsrm)
      && ('geometria' in entradaOsrm || 'geometry' in entradaOsrm);

    const geometriaCruda = esResultadoEstructurado
      ? (entradaOsrm.geometria ?? entradaOsrm.geometry)
      : entradaOsrm;

    const normalizada = normalizarGeometriaOsrm(geometriaCruda, {
      precision,
      toleranciaSimplificacion,
    });

    if (normalizada.totalPuntos < 2) {
      throw new RangeError('La polilínea OSRM debe contener al menos 2 vértices para poder renderizarse.');
    }

    if (limpiarAnterior && typeof this._grupoRutas.clearLayers === 'function') {
      this._grupoRutas.clearLayers();
    }

    // Capa de contorno (casing) debajo de la línea principal para mayor contraste cartográfico
    if (estiloVisual.casingColor) {
      const casing = this._L.polyline(normalizada.puntosLatLng, {
        color: estiloVisual.casingColor,
        weight: estiloVisual.casingWeight,
        opacity: estiloVisual.casingOpacity,
        lineCap: estiloVisual.lineCap,
        lineJoin: estiloVisual.lineJoin,
        interactive: false,
      });
      this._grupoRutas.addLayer(casing);
    }

    const polilineaPrincipal = this._L.polyline(normalizada.puntosLatLng, {
      color: estiloVisual.color,
      weight: estiloVisual.weight,
      opacity: estiloVisual.opacity,
      dashArray: estiloVisual.dashArray,
      lineCap: estiloVisual.lineCap,
      lineJoin: estiloVisual.lineJoin,
      interactive: true,
    });

    if (this._onRutaClick && typeof polilineaPrincipal.on === 'function') {
      polilineaPrincipal.on('click', (evento) => {
        this._onRutaClick({
          eventoOriginal: evento,
          estilo,
          bounds: normalizada.bounds,
          distanciaKm: esResultadoEstructurado ? (entradaOsrm.distanciaKm ?? null) : null,
          duracionMinutos: esResultadoEstructurado ? (entradaOsrm.duracionMinutos ?? null) : null,
        });
      });
    }

    this._grupoRutas.addLayer(polilineaPrincipal);

    const tiempoRenderMs = Number((performance.now() - inicio).toFixed(2));
    this._estadoRuta = {
      activa: true,
      tipoEstilo: estilo,
      totalPuntos: normalizada.totalPuntos,
      bounds: normalizada.bounds,
      distanciaKm: esResultadoEstructurado ? (entradaOsrm.distanciaKm ?? null) : null,
      duracionMinutos: esResultadoEstructurado ? (entradaOsrm.duracionMinutos ?? null) : null,
      tramos: esResultadoEstructurado && Array.isArray(entradaOsrm.tramos) ? entradaOsrm.tramos.length : 1,
      tiempoRenderMs,
    };

    this._notificar('ruta:renderizada');

    return {
      totalPuntosOriginales: normalizada.totalPuntosOriginales,
      totalPuntos: normalizada.totalPuntos,
      formatoOriginal: normalizada.formatoOriginal,
      bounds: normalizada.bounds,
      estilo,
      tiempoRenderMs,
    };
  }

  /**
   * Renderiza una previsualización instantánea (TortuosityEngine) con tramos terrestres
   * discontinuos y, si aplica, tramo marítimo Ro-Ro diferenciado.
   *
   * @param {Array<object|Array>} puntos - Secuencia `[origen, ...hitos, destino]`
   * @param {object} [opciones]
   * @param {boolean} [opciones.esMaritima=false] - Aplica estilo de travesía ferry/Ro-Ro
   * @returns {object}
   */
  renderizarPrevisualizacion(puntos, { esMaritima = false } = {}) {
    return this.renderizarRutaOsrm(puntos, {
      estilo: esMaritima ? 'maritima' : 'preview',
      limpiarAnterior: true,
    });
  }

  /**
   * Resuelve el descriptor visual para un marcador según su capa y subtipo.
   *
   * @param {string} tipoCapa
   * @param {object} elemento
   * @returns {Readonly<object>}
   */
  _resolverMetadatosMarcador(tipoCapa, elemento) {
    if (tipoCapa === TIPOS_CAPA_MARCADORES.ESTACIONES) {
      return METADATOS_MARCADOR.estacion;
    }
    if (tipoCapa === TIPOS_CAPA_MARCADORES.ALERTAS) {
      const sev = String(elemento.severidad || 'aviso').toLowerCase();
      return METADATOS_MARCADOR[`alerta_${sev}`] || METADATOS_MARCADOR.alerta_aviso;
    }
    const rol = String(elemento.rol || 'hito').toLowerCase();
    return METADATOS_MARCADOR[rol] || METADATOS_MARCADOR.hito;
  }

  /**
   * Reemplaza reactivamente los marcadores de una capa (`hitos`, `estaciones` o `alertas`),
   * enlazando iconos semánticos, popups escapados y manejadores de clic.
   *
   * @param {'hitos'|'estaciones'|'alertas'} tipoCapa
   * @param {Array<object>} elementos - Cada elemento debe incluir `lat` y `lon`/`lng`
   * @returns {{ tipoCapa: string, totalMarcadores: number, visible: boolean }}
   */
  actualizarMarcadores(tipoCapa, elementos, opciones = {}) {
    const grupo = this._gruposMarcadores[tipoCapa];
    if (!grupo) {
      throw new RangeError(
        `Tipo de capa de marcadores no soportado: '${tipoCapa}'. Válidos: ${Object.values(TIPOS_CAPA_MARCADORES).join(', ')}`
      );
    }
    if (!Array.isArray(elementos)) {
      throw new TypeError('elementos debe ser un array de marcadores.');
    }

    if (typeof grupo.clearLayers === 'function') {
      grupo.clearLayers();
    }

    const normalizados = [];

    for (let i = 0; i < elementos.length; i += 1) {
      const elem = elementos[i];
      const { lat, lon } = validarCoordenada(elem, `Marcador ${tipoCapa}[${i}]`);
      const meta = this._resolverMetadatosMarcador(tipoCapa, elem);
      const id = elem.id ?? `${tipoCapa}-${i + 1}`;

      const opcionesMarcador = {
        title: elem.titulo || elem.nombre || meta.etiqueta,
        alt: meta.etiqueta,
        draggable: Boolean(elem.draggable),
        ttMeta: { id, tipoCapa, ...meta },
      };

      if (typeof this._L.divIcon === 'function') {
        opcionesMarcador.icon = this._L.divIcon({
          className: `tt-map-marker ${meta.claseCss}`,
          html: `<span class="tt-marker-dot" style="background:${meta.color}">${elem.orden != null ? escaparHtml(elem.orden) : ''}</span>`,
          iconSize: [32, 32],
          iconAnchor: [16, 16],
        });
      }

      const marcador = typeof this._L.marker === 'function'
        ? this._L.marker([lat, lon], opcionesMarcador)
        : this._L.circleMarker([lat, lon], {
            radius: 8,
            color: meta.color,
            fillColor: meta.color,
            fillOpacity: 0.9,
          });

      if (!opciones.sinPopup && !elem.sinPopup && typeof marcador.bindPopup === 'function') {
        marcador.bindPopup(construirPopupHtml(tipoCapa, elem));
      }

      if (typeof marcador.on === 'function') {
        marcador.on('click', (eventoOriginal) => {
          const payload = {
            id,
            tipoCapa,
            elemento: elem,
            coordenada: [lat, lon],
            eventoOriginal,
          };
          if (typeof elem.onClick === 'function') {
            elem.onClick(payload);
          }
          if (this._onMarcadorClick) {
            this._onMarcadorClick(payload);
          }
        });
      }

      grupo.addLayer(marcador);
      normalizados.push({ id, lat, lon, rol: elem.rol || tipoCapa, titulo: opcionesMarcador.title });
    }

    this._datosMarcadores[tipoCapa] = normalizados;
    this._notificar(`capa:${tipoCapa}:actualizada`);

    return {
      tipoCapa,
      totalMarcadores: normalizados.length,
      visible: this._visibilidadCapas[tipoCapa],
    };
  }

  /**
   * Activa o desactiva la visibilidad de una capa de marcadores sin perder sus datos.
   *
   * @param {'hitos'|'estaciones'|'alertas'} tipoCapa
   * @param {boolean} [visible] - Si se omite invierte el estado actual
   * @returns {{ tipoCapa: string, visible: boolean }}
   */
  alternarVisibilidadCapa(tipoCapa, visible) {
    const grupo = this._gruposMarcadores[tipoCapa];
    if (!grupo) {
      throw new RangeError(`Tipo de capa no válido: '${tipoCapa}'.`);
    }

    const nuevoEstado = typeof visible === 'boolean' ? visible : !this._visibilidadCapas[tipoCapa];
    if (nuevoEstado === this._visibilidadCapas[tipoCapa]) {
      return { tipoCapa, visible: nuevoEstado };
    }

    if (nuevoEstado) {
      if (typeof grupo.addTo === 'function') {
        grupo.addTo(this._mapa);
      } else if (typeof this._mapa.addLayer === 'function') {
        this._mapa.addLayer(grupo);
      }
    } else if (typeof this._mapa.removeLayer === 'function') {
      this._mapa.removeLayer(grupo);
    }

    this._visibilidadCapas[tipoCapa] = nuevoEstado;
    this._notificar(`capa:${tipoCapa}:visibilidad`);
    return { tipoCapa, visible: nuevoEstado };
  }

  /**
   * Limpia la ruta y todas las capas de marcadores.
   */
  limpiarTodasLasCapas() {
    this.limpiarRuta();
    for (const tipo of Object.values(TIPOS_CAPA_MARCADORES)) {
      if (typeof this._gruposMarcadores[tipo].clearLayers === 'function') {
        this._gruposMarcadores[tipo].clearLayers();
      }
      this._datosMarcadores[tipo] = [];
    }
    this._notificar('capas:limpiadas');
  }

  /**
   * Devuelve el estado consolidado de la polilínea y todas las capas interactivas.
   *
   * @returns {object}
   */
  obtenerEstadoCapas() {
    return {
      ruta: { ...this._estadoRuta },
      capas: {
        hitos: {
          visible: this._visibilidadCapas.hitos,
          total: this._datosMarcadores.hitos.length,
        },
        estaciones: {
          visible: this._visibilidadCapas.estaciones,
          total: this._datosMarcadores.estaciones.length,
        },
        alertas: {
          visible: this._visibilidadCapas.alertas,
          total: this._datosMarcadores.alertas.length,
        },
      },
    };
  }
}
