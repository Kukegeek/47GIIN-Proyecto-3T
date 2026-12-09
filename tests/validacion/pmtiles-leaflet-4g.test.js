/**
 * ============================================================================
 * VALIDACIÓN DE RENDIMIENTO CARTOGRÁFICO BAJO EMULACIÓN 4G (< 2.000 ms)
 * Tarea: TTTRUCKS-69 (Subtarea 2 de TTTRUCKS-67)
 * Historia: TTTRUCKS-67 - [VALIDACIÓN S2] Verificación de latencia sub-segundo OSRM,
 *           renderizado Leaflet y Flota/Documentos (CP-02 y CP-05)
 * Trazabilidad: TTTRUCKS-50, TTTRUCKS-51, TTTRUCKS-52, TTTRUCKS-53, M05-UI-Mapa
 *
 * Criterio de Aceptación (Gherkin - BDD):
 *   Dado el componente cartográfico Leaflet + PMTiles (Cloudflare R2/Workers)
 *   Cuando se carga el mapa bajo emulación de red 4G (RTT + ancho de banda móvil),
 *          se descarga TileJSON + rejilla inicial de teselas vectoriales MVT y se
 *          dibuja la polilínea completa OSRM junto con capas de marcadores y fitBounds
 *   Entonces el visor alcanza interactividad completa en menos de 2.000 ms (< 2 s).
 * ============================================================================
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PmTilesR2Provider,
  PMTILES_R2_CONFIG,
  UMBRAL_INTERACTIVIDAD_4G_MS,
} from '../../src/mapa/pmtiles-provider.js';
import { LeafletMapManager, ESTADOS_MAPA } from '../../src/mapa/leaflet-map.js';
import { RouteLayerRenderer } from '../../src/mapa/route-layers.js';
import { MapViewportController } from '../../src/mapa/map-controls.js';
import { codificarPolilinea } from '../../src/mapa/polyline-decoder.js';

/** Perfil de emulación de red móvil 4G (inspirado en Chrome DevTools Fast/Regular 4G) */
const PERFIL_RED_4G = Object.freeze({
  nombre: '4G Regular / Móvil Cabina',
  rttMs: 70,
  descargaMbps: 9.0, // ~1.125 MB/s efectivos
  conexionesSimultaneas: 6, // Límite HTTP/2-1.1 de navegador
  tamanoTileJsonBytes: 2048,
  tamanoTeselaMvtGzipBytes: 34_816, // ~34 KB por tesela vectorial MVT comprimida
});

/**
 * Calcula el tiempo realista de transferencia HTTP en 4G (RTT + tiempo de transmisión por bytes).
 */
function calcularTiempoTransferencia4GMs(bytes, perfil = PERFIL_RED_4G) {
  const bytesPorMs = (perfil.descargaMbps * 1_000_000) / 8 / 1000;
  return Number((perfil.rttMs + bytes / bytesPorMs).toFixed(2));
}

/**
 * Crea un `fetchFn` con emulación de latencia/ancho de banda 4G y control de concurrencia
 * para el Cloudflare Worker de PMTiles (`zentinell-maps-worker`).
 */
function crearFetchEmulado4G({ perfil = PERFIL_RED_4G, factorEscalaEspera = 0.2 } = {}) {
  let enVuelo = 0;
  const cola = [];
  const logPeticiones = [];
  let tiempoSimuladoAcumuladoMs = 0;

  const adquirirSlot = () =>
    new Promise((resolve) => {
      if (enVuelo < perfil.conexionesSimultaneas) {
        enVuelo += 1;
        resolve();
      } else {
        cola.push(resolve);
      }
    });

  const liberarSlot = () => {
    enVuelo -= 1;
    const siguiente = cola.shift();
    if (siguiente) {
      enVuelo += 1;
      siguiente();
    }
  };

  const fetchFn = async (url) => {
    await adquirirSlot();
    const esTileJson = url.endsWith('.json');
    const bytes = esTileJson ? perfil.tamanoTileJsonBytes : perfil.tamanoTeselaMvtGzipBytes;
    const latencia4GMs = calcularTiempoTransferencia4GMs(bytes, perfil);

    try {
      await new Promise((r) => setTimeout(r, Math.max(1, Math.round(latencia4GMs * factorEscalaEspera))));
      logPeticiones.push({ url, bytes, latencia4GMs, esTileJson });
      tiempoSimuladoAcumuladoMs += latencia4GMs;

      if (esTileJson) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            'content-type': 'application/json',
            'cache-control': PMTILES_R2_CONFIG.cacheControlEsperado,
            'cf-cache-status': 'HIT',
          }),
          async json() {
            return {
              tilejson: '3.0.0',
              name: 'Spain PMTiles (Cloudflare R2)',
              tiles: [PMTILES_R2_CONFIG.tileTemplate],
              minzoom: PMTILES_R2_CONFIG.minZoom,
              maxzoom: PMTILES_R2_CONFIG.maxNativeZoom,
              bounds: [-18.2, 27.6, 4.4, 43.8],
            };
          },
        };
      }

      const buffer = new ArrayBuffer(bytes);
      return {
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': PMTILES_R2_CONFIG.formatoTesela,
          'content-encoding': 'gzip',
          'cache-control': PMTILES_R2_CONFIG.cacheControlEsperado,
          'cf-cache-status': 'HIT',
        }),
        async arrayBuffer() {
          return buffer;
        },
      };
    } finally {
      liberarSlot();
    }
  };

  return {
    fetchFn,
    logPeticiones,
    obtenerTiempoSimuladoAcumuladoMs: () => Number(tiempoSimuladoAcumuladoMs.toFixed(2)),
  };
}

/** Genera una polilínea OSRM densa (600 vértices) a lo largo de Murcia -> Madrid -> Bilbao */
function generarPolilineaDensaMurciaMadridBilbao(totalVertices = 600) {
  const puntos = [];
  const mitad = Math.floor(totalVertices / 2);

  for (let i = 0; i < mitad; i += 1) {
    const t = i / (mitad - 1);
    puntos.push([
      Number((37.99224 + (40.41678 - 37.99224) * t).toFixed(5)),
      Number((-1.13065 + (-3.70379 - -1.13065) * t).toFixed(5)),
    ]);
  }
  for (let i = 1; i < totalVertices - mitad + 1; i += 1) {
    const t = i / (totalVertices - mitad);
    puntos.push([
      Number((40.41678 + (43.26301 - 40.41678) * t).toFixed(5)),
      Number((-3.70379 + (-2.93499 - -3.70379) * t).toFixed(5)),
    ]);
  }
  return { puntos, polilinea: codificarPolilinea(puntos) };
}

/** Doble completo de Leaflet para medición de inicialización, capas vectoriales y bounds */
function crearEntornoLeaflet4GMock() {
  const estado = {
    capasEnMapa: new Set(),
    polilineas: [],
    marcadores: [],
    llamadasFitBounds: 0,
    zoomActual: 6,
    centroActual: [40.4168, -3.7038],
  };

  const mapa = {
    options: {},
    addLayer(capa) {
      estado.capasEnMapa.add(capa);
      return this;
    },
    removeLayer(capa) {
      estado.capasEnMapa.delete(capa);
      return this;
    },
    hasLayer(capa) {
      return estado.capasEnMapa.has(capa);
    },
    setView(centro, zoom) {
      estado.centroActual = centro;
      estado.zoomActual = zoom;
      return this;
    },
    getZoom() {
      return estado.zoomActual;
    },
    getCenter() {
      return { lat: estado.centroActual[0], lng: estado.centroActual[1] };
    },
    fitBounds(bounds) {
      estado.llamadasFitBounds += 1;
      estado.ultimosBounds = bounds;
      return this;
    },
    remove() {
      estado.capasEnMapa.clear();
    },
  };

  const L = {
    map() {
      return mapa;
    },
    tileLayer(url, opciones) {
      const eventos = new Map();
      return {
        url,
        opciones,
        on(ev, fn) {
          eventos.set(ev, fn);
          return this;
        },
        addTo(m) {
          m.addLayer(this);
          return this;
        },
        remove() {},
      };
    },
    layerGroup() {
      const capas = [];
      return {
        addTo(m) {
          m.addLayer(this);
          return this;
        },
        addLayer(c) {
          capas.push(c);
          return this;
        },
        clearLayers() {
          capas.length = 0;
          return this;
        },
        getLayers() {
          return capas.slice();
        },
      };
    },
    polyline(latlngs, opciones) {
      const poly = { latlngs, opciones, on() { return this; } };
      estado.polilineas.push(poly);
      return poly;
    },
    divIcon(opts) {
      return opts;
    },
    marker(latlng, opciones) {
      const m = { latlng, opciones, bindPopup() { return this; }, on() { return this; } };
      estado.marcadores.push(m);
      return m;
    },
  };

  return { mapa, L, estado };
}

describe('TTTRUCKS-69 - Medición de carga de teselas PMTiles y dibujo de polilínea en Leaflet bajo emulación 4G (< 2 s)', () => {
  it('Fase 1 y 2: carga TileJSON + rejilla inicial de 9 teselas PMTiles en 4G + polilínea OSRM de 600 vértices + marcadores + fitBounds en < 2.000 ms', async () => {
    const { fetchFn, logPeticiones } = crearFetchEmulado4G({ perfil: PERFIL_RED_4G, factorEscalaEspera: 0.25 });
    const { L, estado } = crearEntornoLeaflet4GMock();

    const provider = new PmTilesR2Provider({ fetchFn });
    const mapManager = new LeafletMapManager({ leaflet: L, provider });

    // 1. Arranque de mapa Leaflet y precarga de TileJSON desde Cloudflare R2
    const inicioTotalReal = performance.now();
    const resInit = await mapManager.inicializar('mapa-principal-3t', {
      precargarTileJson: true,
      preferCanvas: true,
    });
    assert.equal(mapManager.obtenerEstado().estado, ESTADOS_MAPA.LISTO);
    assert.equal(resInit.cumpleObjetivo4G, true);

    // 2. Descarga paralela de la rejilla inicial de 9 teselas vectoriales MVT sobre España (z=6)
    const rejillaEspanaZ6 = [
      [6, 30, 23], [6, 31, 23], [6, 32, 23],
      [6, 30, 24], [6, 31, 24], [6, 32, 24],
      [6, 30, 25], [6, 31, 25], [6, 32, 25],
    ];
    const teselas = await Promise.all(
      rejillaEspanaZ6.map(([z, x, y]) => provider.obtenerTesela(z, x, y))
    );
    assert.equal(teselas.length, 9);
    assert.ok(teselas.every((t) => t.bytes === PERFIL_RED_4G.tamanoTeselaMvtGzipBytes));
    assert.ok(teselas.every((t) => t.cfCacheStatus === 'HIT'));

    // 3. Dibujo reactivo de polilínea densa OSRM (600 vértices) + capas de marcadores + ajuste automático de bounds
    const renderer = new RouteLayerRenderer({ mapa: resInit.mapa, leaflet: L });
    const viewportCtrl = new MapViewportController({ mapa: resInit.mapa, esTactil: true });
    const { puntos, polilinea } = generarPolilineaDensaMurciaMadridBilbao(600);

    const inicioRender = performance.now();
    const resRuta = renderer.renderizarRutaOsrm(
      { geometria: polilinea, distanciaKm: 788.75, duracionMinutos: 530, tramos: [{}, {}] },
      { estilo: 'confirmada' }
    );
    renderer.actualizarMarcadores('hitos', [
      { id: 'h-1', lat: 37.99224, lon: -1.13065, orden: 1, rol: 'origen', titulo: 'Murcia' },
      { id: 'h-2', lat: 40.41678, lon: -3.70379, orden: 2, rol: 'hito', titulo: 'Madrid' },
      { id: 'h-3', lat: 43.26301, lon: -2.93499, orden: 3, rol: 'destino', titulo: 'Bilbao' },
    ]);
    const resBounds = viewportCtrl.ajustarLimites(puntos, { panelIzquierdoPx: 360 });
    const tiempoRenderMs = Number((performance.now() - inicioRender).toFixed(2));
    const tiempoTotalRealMs = Number((performance.now() - inicioTotalReal).toFixed(2));

    // Presupuesto equivalente 4G real: TileJSON (1 RTT) + 2 oleadas paralelas de 9 teselas sobre 6 slots + render CPU
    const tiempoTileJson4G = calcularTiempoTransferencia4GMs(PERFIL_RED_4G.tamanoTileJsonBytes);
    const tiempoOleadaTesela4G = calcularTiempoTransferencia4GMs(PERFIL_RED_4G.tamanoTeselaMvtGzipBytes);
    const oleadas = Math.ceil(rejillaEspanaZ6.length / PERFIL_RED_4G.conexionesSimultaneas);
    const ttiEmulado4GMs = Number((tiempoTileJson4G + oleadas * tiempoOleadaTesela4G + tiempoRenderMs).toFixed(2));

    assert.equal(resRuta.totalPuntos, 600);
    assert.equal(estado.polilineas.length, 2); // Casing + línea principal
    assert.equal(estado.marcadores.length, 3);
    assert.equal(estado.llamadasFitBounds, 1);
    assert.equal(resBounds.modo, 'fitBounds');
    assert.equal(logPeticiones.length, 10); // 1 TileJSON + 9 teselas MVT

    assert.ok(
      tiempoTotalRealMs < UMBRAL_INTERACTIVIDAD_4G_MS,
      `Tiempo real de ejecución (${tiempoTotalRealMs} ms) excedió ${UMBRAL_INTERACTIVIDAD_4G_MS} ms`
    );
    assert.ok(
      ttiEmulado4GMs < UMBRAL_INTERACTIVIDAD_4G_MS,
      `TTI emulado bajo 4G (${ttiEmulado4GMs} ms) superó el límite de ${UMBRAL_INTERACTIVIDAD_4G_MS} ms`
    );
  });

  it('Fase 3: caché LRU y sobrezoom GPU (z=16..18) resuelven teselas en 0 ms sin peticiones extra sobre 4G', async () => {
    const { fetchFn, logPeticiones } = crearFetchEmulado4G({ factorEscalaEspera: 0.1 });
    const provider = new PmTilesR2Provider({ fetchFn });

    // Descarga inicial de la tesela padre nativa z=15 (Madrid)
    const z15 = await provider.obtenerTesela(15, 16046, 12362);
    assert.equal(z15.desdeCache, false);
    assert.equal(z15.esSobrezoom, false);
    assert.equal(logPeticiones.length, 1);

    // Consultas en z=16, z=17 y z=18 cubiertas por la misma tesela padre z=15
    const inicioSobrezoom = performance.now();
    const z16 = await provider.obtenerTesela(16, 16046 * 2, 12362 * 2);
    const z17 = await provider.obtenerTesela(17, 16046 * 4, 12362 * 4);
    const z18 = await provider.obtenerTesela(18, 16046 * 8, 12362 * 8);
    const duracionSobrezoomMs = performance.now() - inicioSobrezoom;

    assert.equal(logPeticiones.length, 1, 'El sobrezoom GPU no debe disparar descargas adicionales en 4G');
    assert.equal(z16.esSobrezoom, true);
    assert.equal(z16.desdeCache, true);
    assert.equal(z17.escalaSobrezoom, 4);
    assert.equal(z18.escalaSobrezoom, 8);
    assert.ok(duracionSobrezoomMs < 20);
  });

  it('Fase 4: telemetría de rendimiento detecta el cumplimiento del presupuesto 4G (< 2.000 ms) y tasa de acierto de caché', async () => {
    const { fetchFn } = crearFetchEmulado4G({ factorEscalaEspera: 0.1 });
    const provider = new PmTilesR2Provider({ fetchFn });

    await provider.cargarTileJson();
    await provider.obtenerTesela(6, 31, 24);
    await provider.obtenerTesela(6, 31, 24); // HIT caché LRU

    const metricas = provider.obtenerMetricas();
    assert.equal(metricas.hitsCache, 1);
    assert.equal(metricas.missesCache, 1);
    assert.equal(metricas.errores, 0);
    assert.ok(metricas.latenciaMediaMs < UMBRAL_INTERACTIVIDAD_4G_MS);
  });
});
