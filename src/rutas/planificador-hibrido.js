/**
 * Planificador de Rutas en Dos Pasos (Híbrido: TortuosityEngine -> Confirmación VPS OSRM)
 * Componente: M01-Rutas; M05-UI-Mapa | Tarea: TTTRUCKS-55 (Subtarea 1 de TTTRUCKS-54)
 *
 * Implementa el flujo operativo híbrido de Tick Tock Trucks (3T):
 *   - Paso 1 (Previsualización instantánea local): resuelve origen, paradas y destino
 *     contra `BuscadorLocalCP` (`zipcodes/ES.json`) y estima tramos, distancias,
 *     duraciones y ETAs con `TortuosityEngine` (< 1 ms/tramo, 0 coste de red).
 *   - Paso 2 (Confirmación vial exacta en VPS OSRM): envía la secuencia confirmada
 *     al Gateway OSRM protegido con `X-Origin-Secret` (`OsrmGatewayClient`), recibe
 *     polilínea exacta, distancias y duraciones por tramo, recalcula ETAs, calcula
 *     desviación respecto a Paso 1 y opcionalmente sincroniza `RouteLayerRenderer`.
 */

import { TortuosityEngine } from './tortuosity.js';
import { OsrmGatewayClient, OsrmGatewayError } from './osrm-client.js';
import { BuscadorLocalCP, obtenerBuscadorLocalCP } from './buscador-cp.js';

/** Estados posibles del ciclo de planificación híbrida en dos pasos */
export const ESTADOS_PLANIFICACION = Object.freeze({
  BORRADOR: 'BORRADOR',
  PREVISUALIZADA: 'PREVISUALIZADA',
  CONFIRMADA_OSRM: 'CONFIRMADA_OSRM',
  FALLBACK_LOCAL: 'FALLBACK_LOCAL',
});

/**
 * Normaliza y valida la fecha/hora de salida en formato ISO-8601 UTC.
 *
 * @param {string|Date} [fechaSalida]
 * @returns {Date}
 */
export function normalizarFechaSalida(fechaSalida) {
  if (!fechaSalida) {
    return new Date();
  }
  const fecha = fechaSalida instanceof Date ? new Date(fechaSalida.getTime()) : new Date(String(fechaSalida));
  if (Number.isNaN(fecha.getTime())) {
    throw new RangeError(`Fecha de salida inválida: '${fechaSalida}'.`);
  }
  return fecha;
}

/**
 * Construye la secuencia de hitos con sus ETAs acumuladas a partir de los puntos resueltos
 * y la duración real o estimada de cada tramo consecutivo.
 *
 * @param {Array<object>} puntosResueltos - [origen, ...paradas, destino]
 * @param {Array<object>} tramos - Array de longitud `puntosResueltos.length - 1`
 * @param {Date} fechaSalidaDate
 * @returns {{ hitos: Array<object>, fechaLlegadaEstimada: string, estanciaTotalMin: number }}
 */
export function calcularCronogramaHitos(puntosResueltos, tramos, fechaSalidaDate) {
  const hitos = [];
  let cursorMs = fechaSalidaDate.getTime();
  let estanciaTotalMin = 0;

  for (let i = 0; i < puntosResueltos.length; i += 1) {
    const punto = puntosResueltos[i];
    if (i > 0) {
      const tramoPrevio = tramos[i - 1];
      const duracionTramoSeg = Number(tramoPrevio?.duracionSegundos ?? 0);
      cursorMs += Math.max(0, duracionTramoSeg) * 1000;
    }

    const etaLlegadaIso = new Date(cursorMs).toISOString();
    const esOrigen = i === 0;
    const esDestino = i === puntosResueltos.length - 1;
    const estanciaMin =
      !esOrigen && !esDestino && Number.isFinite(Number(punto.tiempoEstanciaMin))
        ? Math.max(0, Math.round(Number(punto.tiempoEstanciaMin)))
        : 0;

    estanciaTotalMin += estanciaMin;
    const salidaDesdeHitoIso = new Date(cursorMs + estanciaMin * 60_000).toISOString();

    hitos.push({
      orden: i + 1,
      tipoHito: esOrigen ? 'ORIGEN' : esDestino ? 'DESTINO' : punto.tipoHito || 'PARADA',
      rolMapa: esOrigen ? 'origen' : esDestino ? 'destino' : 'hito',
      cp: punto.cp ?? null,
      poblacion: punto.poblacion,
      provincia: punto.provincia ?? null,
      comunidad: punto.comunidad ?? null,
      etiqueta: punto.etiqueta,
      lat: punto.lat,
      lon: punto.lon,
      zona: punto.zona,
      etaEstimada: etaLlegadaIso,
      tiempoEstanciaMin: estanciaMin,
      salidaEstimada: salidaDesdeHitoIso,
      comentarios: punto.comentarios ?? null,
    });

    cursorMs += estanciaMin * 60_000;
  }

  return {
    hitos,
    fechaLlegadaEstimada: hitos[hitos.length - 1]?.etaEstimada || fechaSalidaDate.toISOString(),
    estanciaTotalMin,
  };
}

/**
 * Orquestador del flujo de planificación de rutas en dos pasos:
 *   1) Búsqueda local CP/poblaciones + Previsualización instantánea (`TortuosityEngine`)
 *   2) Confirmación exacta en VPS OSRM protegido (`OsrmGatewayClient`) + sincronización opcional con Leaflet (`RouteLayerRenderer`)
 */
export class PlanificadorRutasHibrido {
  /**
   * @param {object} [config]
   * @param {BuscadorLocalCP} [config.buscador] - Instancia de buscador local de CP/poblaciones
   * @param {OsrmGatewayClient|object|null} [config.osrmClient=null] - Cliente OSRM protegido (inyectable)
   * @param {object|null} [config.routeRenderer=null] - Instancia opcional de `RouteLayerRenderer` (M05)
   * @param {object} [config.tortuosityEngine=TortuosityEngine] - Motor local de tortuosidad
   */
  constructor({
    buscador = null,
    osrmClient = null,
    routeRenderer = null,
    tortuosityEngine = TortuosityEngine,
  } = {}) {
    this._buscador = buscador;
    this._osrmClient = osrmClient;
    this._routeRenderer = routeRenderer;
    this._tortuosity = tortuosityEngine;
    this._ultimaPrevisualizacion = null;
    this._ultimaConfirmacion = null;
  }

  /**
   * Obtiene el buscador local (carga perezosa sobre `zipcodes/ES.json` si no se inyectó).
   *
   * @returns {BuscadorLocalCP}
   */
  obtenerBuscador() {
    if (!this._buscador) {
      this._buscador = obtenerBuscadorLocalCP();
    }
    return this._buscador;
  }

  /**
   * Búsqueda interactiva de sugerencias por código postal o población española.
   *
   * @param {string} consulta
   * @param {object} [opciones]
   * @returns {Array<object>}
   */
  buscarUbicaciones(consulta, opciones = {}) {
    return this.obtenerBuscador().buscar(consulta, opciones);
  }

  /**
   * Resuelve origen, paradas intermedias y destino mediante el buscador local.
   *
   * @param {object} solicitud
   * @param {string|object|Array} solicitud.origen
   * @param {string|object|Array} solicitud.destino
   * @param {Array<string|object|Array>} [solicitud.paradas=[]]
   * @returns {Array<object>}
   */
  resolverSecuenciaPuntos({ origen, destino, paradas = [] }) {
    if (origen == null) {
      throw new TypeError('El punto de origen es obligatorio para planificar una ruta.');
    }
    if (destino == null) {
      throw new TypeError('El punto de destino es obligatorio para planificar una ruta.');
    }
    if (!Array.isArray(paradas)) {
      throw new TypeError('paradas debe ser un array de ubicaciones.');
    }

    const buscador = this.obtenerBuscador();
    const origenResuelto = {
      ...buscador.resolverPunto(origen, 'Origen'),
      tipoHito: 'ORIGEN',
      tiempoEstanciaMin: 0,
      comentarios: typeof origen === 'object' && origen ? (origen.comentarios ?? null) : null,
    };

    const paradasResueltas = paradas.map((parada, idx) => {
      const resuelta = buscador.resolverPunto(parada, `Parada ${idx + 1}`);
      return {
        ...resuelta,
        tipoHito: typeof parada === 'object' && parada?.tipoHito ? parada.tipoHito : 'PARADA',
        tiempoEstanciaMin:
          typeof parada === 'object' && parada?.tiempoEstanciaMin != null
            ? Math.max(0, Math.round(Number(parada.tiempoEstanciaMin)))
            : 0,
        comentarios: typeof parada === 'object' && parada ? (parada.comentarios ?? null) : null,
      };
    });

    const destinoResuelto = {
      ...buscador.resolverPunto(destino, 'Destino'),
      tipoHito: 'DESTINO',
      tiempoEstanciaMin: 0,
      comentarios: typeof destino === 'object' && destino ? (destino.comentarios ?? null) : null,
    };

    return [origenResuelto, ...paradasResueltas, destinoResuelto];
  }

  /**
   * PASO 1: Previsualización instantánea local con `TortuosityEngine`.
   * Calcula tramos, distancia estimada, duración estimada, detección de ferry/insularidad
   * y cronograma de ETAs sin realizar ninguna llamada de red.
   *
   * @param {object} solicitud
   * @param {string|object|Array} solicitud.origen - CP, población o coordenadas
   * @param {string|object|Array} solicitud.destino - CP, población o coordenadas
   * @param {Array<string|object|Array>} [solicitud.paradas=[]] - Paradas intermedias opcionales
   * @param {string|Date} [solicitud.fechaSalida] - Fecha/hora ISO-8601 de salida
   * @param {object} [solicitud.opcionesTortuosidad={}] - Perfil/factor personalizado opcional
   * @param {boolean} [solicitud.renderizarEnMapa=true] - Si hay `routeRenderer`, dibuja previsualización
   * @returns {object} Previsualización completa lista para mostrar al usuario antes de confirmar
   */
  previsualizarRuta({
    origen,
    destino,
    paradas = [],
    fechaSalida = null,
    opcionesTortuosidad = {},
    renderizarEnMapa = true,
  }) {
    const inicio = performance.now();
    const fechaSalidaDate = normalizarFechaSalida(fechaSalida);
    const puntos = this.resolverSecuenciaPuntos({ origen, destino, paradas });

    const tramos = [];
    let distanciaTotalKm = 0;
    let distanciaTerrestreKm = 0;
    let distanciaMaritimaKm = 0;
    let duracionConduccionSeg = 0;
    let requiereFerry = false;
    const avisos = [];

    for (let i = 0; i < puntos.length - 1; i += 1) {
      const desde = puntos[i];
      const hasta = puntos[i + 1];
      const est = this._tortuosity.estimar(desde, hasta, opcionesTortuosidad);

      distanciaTotalKm += est.distanciaEstimadaKm;
      distanciaTerrestreKm += est.distanciaTerrestreKm;
      distanciaMaritimaKm += est.distanciaMaritimaKm;
      duracionConduccionSeg += est.duracionEstimadaSegundos;
      if (est.requiereFerry) requiereFerry = true;
      if (est.aviso) avisos.push(est.aviso);

      tramos.push({
        indice: i + 1,
        origen: desde.etiqueta,
        destino: hasta.etiqueta,
        distanciaGeodesicaKm: est.distanciaGeodesicaKm,
        distanciaKm: est.distanciaEstimadaKm,
        duracionSegundos: est.duracionEstimadaSegundos,
        duracionFormateada: est.duracionFormateada,
        factorTortuosidad: est.factorTortuosidad,
        velocidadMediaKmh: est.velocidadMediaKmh,
        tipoPerfil: est.tipoPerfil,
        requiereFerry: est.requiereFerry,
        aviso: est.aviso,
      });
    }

    const { hitos, fechaLlegadaEstimada, estanciaTotalMin } = calcularCronogramaHitos(
      puntos,
      tramos,
      fechaSalidaDate
    );

    const duracionTotalSegundos = duracionConduccionSeg + estanciaTotalMin * 60;
    const tiempoCalculoMs = Number((performance.now() - inicio).toFixed(3));

    const previsualizacion = {
      paso: 1,
      estado: ESTADOS_PLANIFICACION.PREVISUALIZADA,
      fuente: 'tortuosity-engine-local',
      origen: puntos[0],
      destino: puntos[puntos.length - 1],
      paradas: puntos.slice(1, -1),
      puntos,
      hitos,
      tramos,
      distanciaEstimadaKm: Number(distanciaTotalKm.toFixed(2)),
      distanciaTerrestreKm: Number(distanciaTerrestreKm.toFixed(2)),
      distanciaMaritimaKm: Number(distanciaMaritimaKm.toFixed(2)),
      duracionConduccionSegundos: Math.round(duracionConduccionSeg),
      estanciaTotalMin,
      duracionTotalSegundos: Math.round(duracionTotalSegundos),
      duracionFormateada: this._tortuosity.formatearDuracion(duracionTotalSegundos),
      fechaSalida: fechaSalidaDate.toISOString(),
      fechaLlegadaEstimada,
      requiereFerry,
      avisos,
      geometriaPreview: puntos.map((p) => [p.lat, p.lon]),
      tiempoCalculoMs,
    };

    this._ultimaPrevisualizacion = previsualizacion;

    if (renderizarEnMapa && this._routeRenderer) {
      this._sincronizarMapa(previsualizacion, { esConfirmada: false });
    }

    return previsualizacion;
  }

  /**
   * PASO 2: Confirmación definitiva en el VPS OSRM protegido (túnel Cloudflare + `X-Origin-Secret`).
   * Acepta directamente una previsualización previa (o los parámetros originales para resolver Paso 1
   * automáticamente si no se ejecutó antes).
   *
   * @param {object} entrada - Previsualización devuelta por `previsualizarRuta()` o `{ origen, destino, paradas, fechaSalida }`
   * @param {object} [opciones]
   * @param {OsrmGatewayClient|object} [opciones.osrmClient] - Cliente OSRM a utilizar (sobrescribe el del constructor)
   * @param {'full'|'simplified'|'false'} [opciones.overview='full']
   * @param {'polyline'|'polyline6'|'geojson'} [opciones.geometries='polyline']
   * @param {boolean} [opciones.steps=false]
   * @param {boolean} [opciones.exigirSecreto=true] - Exige cabecera `X-Origin-Secret` o Bearer antes de salir a red
   * @param {boolean} [opciones.permitirFallbackLocal=false] - Si true y falla OSRM, devuelve estimación marcada como fallback
   * @param {boolean} [opciones.renderizarEnMapa=true] - Actualiza `RouteLayerRenderer` con polilínea confirmada
   * @returns {Promise<object>} Ruta confirmada lista para persistencia CRUD 01/02
   */
  async confirmarRutaOsrm(
    entrada,
    {
      osrmClient = this._osrmClient,
      overview = 'full',
      geometries = 'polyline',
      steps = false,
      exigirSecreto = true,
      permitirFallbackLocal = false,
      renderizarEnMapa = true,
    } = {}
  ) {
    const previsualizacion =
      entrada && entrada.paso === 1 && Array.isArray(entrada.puntos)
        ? entrada
        : this.previsualizarRuta({
            ...(entrada || {}),
            renderizarEnMapa: false,
          });

    if (!osrmClient || typeof osrmClient.calcularRuta !== 'function') {
      throw new TypeError(
        'Se requiere una instancia válida de OsrmGatewayClient (con método calcularRuta) para confirmar la ruta en el Paso 2.'
      );
    }

    const coordenadasOsrm = previsualizacion.puntos.map((p) => ({ lat: p.lat, lon: p.lon }));

    let respuestaOsrm;
    try {
      respuestaOsrm = await osrmClient.calcularRuta(coordenadasOsrm, {
        overview,
        geometries,
        steps,
        exigirSecreto,
      });
    } catch (error) {
      if (!permitirFallbackLocal) {
        throw error;
      }

      const fallback = {
        ...previsualizacion,
        paso: 2,
        estado: ESTADOS_PLANIFICACION.FALLBACK_LOCAL,
        confirmadaConOsrm: false,
        fuente: 'tortuosity-engine-fallback',
        distanciaKm: previsualizacion.distanciaEstimadaKm,
        duracionSegundos: previsualizacion.duracionTotalSegundos,
        geometriaOsrm: null,
        errorOsrm: {
          mensaje: error?.message || String(error),
          code: error?.code || 'OSRM_ERROR',
          status: error?.status ?? 0,
        },
      };
      this._ultimaConfirmacion = fallback;
      if (renderizarEnMapa && this._routeRenderer) {
        this._sincronizarMapa(fallback, { esConfirmada: false });
      }
      return fallback;
    }

    const tramosOsrm = [];
    const legsOsrm = Array.isArray(respuestaOsrm.tramos) ? respuestaOsrm.tramos : [];
    for (let i = 0; i < previsualizacion.puntos.length - 1; i += 1) {
      const leg = legsOsrm[i];
      const tramoPrevio = previsualizacion.tramos[i];
      const distanciaTramoKm = leg && Number.isFinite(Number(leg.distance))
        ? Number((Number(leg.distance) / 1000).toFixed(2))
        : tramoPrevio.distanciaKm;
      const duracionTramoSeg = leg && Number.isFinite(Number(leg.duration))
        ? Math.round(Number(leg.duration))
        : tramoPrevio.duracionSegundos;

      tramosOsrm.push({
        indice: i + 1,
        origen: previsualizacion.puntos[i].etiqueta,
        destino: previsualizacion.puntos[i + 1].etiqueta,
        distanciaKm: distanciaTramoKm,
        duracionSegundos: duracionTramoSeg,
        duracionFormateada: this._tortuosity.formatearDuracion(duracionTramoSeg),
        resumenVia: leg?.summary || null,
      });
    }

    const fechaSalidaDate = normalizarFechaSalida(previsualizacion.fechaSalida);
    const { hitos, fechaLlegadaEstimada, estanciaTotalMin } = calcularCronogramaHitos(
      previsualizacion.puntos,
      tramosOsrm,
      fechaSalidaDate
    );

    const distanciaRealKm = Number(respuestaOsrm.distanciaKm);
    const duracionConduccionRealSeg = Math.round(Number(respuestaOsrm.duracionSegundos));
    const duracionTotalRealSeg = duracionConduccionRealSeg + estanciaTotalMin * 60;

    const diffKm = Number((distanciaRealKm - previsualizacion.distanciaEstimadaKm).toFixed(2));
    const diffPorcentaje =
      previsualizacion.distanciaEstimadaKm > 0
        ? Number(((diffKm / previsualizacion.distanciaEstimadaKm) * 100).toFixed(2))
        : 0;

    const confirmacion = {
      paso: 2,
      estado: ESTADOS_PLANIFICACION.CONFIRMADA_OSRM,
      confirmadaConOsrm: true,
      fuente: respuestaOsrm.fuente || 'osrm-vps-cloudflare-tunnel',
      origen: previsualizacion.origen,
      destino: previsualizacion.destino,
      paradas: previsualizacion.paradas,
      puntos: previsualizacion.puntos,
      hitos,
      tramos: tramosOsrm,
      distanciaKm: distanciaRealKm,
      distanciaMetros: respuestaOsrm.distanciaMetros,
      duracionConduccionSegundos: duracionConduccionRealSeg,
      estanciaTotalMin,
      duracionSegundos: duracionTotalRealSeg,
      duracionMinutos: Number((duracionTotalRealSeg / 60).toFixed(1)),
      duracionFormateada: this._tortuosity.formatearDuracion(duracionTotalRealSeg),
      geometriaOsrm: respuestaOsrm.geometria ?? null,
      waypointsOsrm: respuestaOsrm.waypoints || [],
      fechaSalida: previsualizacion.fechaSalida,
      fechaLlegadaEstimada,
      latenciaOsrmMs: respuestaOsrm.latenciaMs ?? 0,
      endpointOsrm: respuestaOsrm.endpoint || '',
      regionOsrm: respuestaOsrm.region || 'europe',
      desviacionVsEstimacion: {
        distanciaEstimadaPaso1Km: previsualizacion.distanciaEstimadaKm,
        distanciaRealPaso2Km: distanciaRealKm,
        diferenciaKm: diffKm,
        diferenciaPorcentaje: diffPorcentaje,
        duracionEstimadaPaso1Seg: previsualizacion.duracionConduccionSegundos,
        duracionRealPaso2Seg: duracionConduccionRealSeg,
      },
      requiereFerry: previsualizacion.requiereFerry,
      avisos: [...previsualizacion.avisos],
    };

    this._ultimaConfirmacion = confirmacion;

    if (renderizarEnMapa && this._routeRenderer) {
      this._sincronizarMapa(confirmacion, { esConfirmada: true });
    }

    return confirmacion;
  }

  /**
   * Sincroniza la previsualización o la ruta confirmada con el renderizador cartográfico Leaflet (M05).
   *
   * @param {object} resultado
   * @param {{ esConfirmada: boolean }} opciones
   */
  _sincronizarMapa(resultado, { esConfirmada }) {
    if (!this._routeRenderer) return;

    if (esConfirmada && resultado.geometriaOsrm && typeof this._routeRenderer.renderizarRutaOsrm === 'function') {
      this._routeRenderer.renderizarRutaOsrm(
        {
          geometria: resultado.geometriaOsrm,
          distanciaKm: resultado.distanciaKm,
          duracionMinutos: resultado.duracionMinutos,
          tramos: resultado.tramos,
        },
        { estilo: 'confirmada' }
      );
    } else if (typeof this._routeRenderer.renderizarPrevisualizacion === 'function') {
      this._routeRenderer.renderizarPrevisualizacion(
        resultado.puntos.map((p) => [p.lat, p.lon]),
        { esMaritima: Boolean(resultado.requiereFerry) }
      );
    }

    if (typeof this._routeRenderer.actualizarMarcadores === 'function') {
      this._routeRenderer.actualizarMarcadores(
        'hitos',
        resultado.hitos.map((h) => ({
          id: `hito-${h.orden}`,
          lat: h.lat,
          lon: h.lon,
          orden: h.orden,
          rol: h.rolMapa,
          titulo: h.poblacion,
          poblacion: h.provincia ? `${h.poblacion} (${h.provincia})` : h.poblacion,
          cp: h.cp,
          eta: h.etaEstimada,
        }))
      );
    }
  }

  /**
   * Devuelve el estado actual del planificador (última previsualización y confirmación).
   */
  obtenerEstado() {
    return {
      tienePrevisualizacion: Boolean(this._ultimaPrevisualizacion),
      tieneConfirmacion: Boolean(this._ultimaConfirmacion),
      ultimaPrevisualizacion: this._ultimaPrevisualizacion,
      ultimaConfirmacion: this._ultimaConfirmacion,
    };
  }
}

export { OsrmGatewayClient, OsrmGatewayError, BuscadorLocalCP };
