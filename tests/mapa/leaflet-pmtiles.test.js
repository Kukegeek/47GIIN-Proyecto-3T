/**
 * Pruebas unitarias y de integración — TTTRUCKS-51 (Subtarea 1 de TTTRUCKS-50)
 * Integración de Leaflet con proveedor de teselas vectoriales PMTiles en Cloudflare R2.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ESPANA_VISTA_INICIAL,
  ESTILOS_PROTOMAPS,
  PMTILES_R2_CONFIG,
  PmTilesProviderError,
  PmTilesR2Provider,
  UMBRAL_INTERACTIVIDAD_4G_MS,
  construirPlantillaTeselasMvt,
  construirUrlTeselaMvt,
  construirUrlTileJson,
  resolverClaveR2Pmtiles,
  validarUrlProveedorR2,
} from '../../src/mapa/pmtiles-provider.js';
import {
  ESTADOS_MAPA,
  LeafletMapManager,
  MODOS_CAPA_PMTILES,
} from '../../src/mapa/leaflet-map.js';

/** Crea un objeto Response simulado compatible con Fetch API */
function crearRespuestaMock({ ok = true, status = 200, jsonData = null, bufferBytes = 64, headers = {} } = {}) {
  const mapaHeaders = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok,
    status,
    headers: {
      get: (clave) => mapaHeaders.get(clave.toLowerCase()) ?? null,
    },
    async json() {
      return jsonData;
    },
    async arrayBuffer() {
      return new Uint8Array(bufferBytes).buffer;
    },
  };
}

/** Crea un doble de pruebas para Leaflet (`L`) sin dependencia de DOM */
function crearLeafletMock() {
  const registros = {
    mapCalls: [],
    tileLayerCalls: [],
    addedLayers: [],
    removedLayers: [],
    mapRemoved: false,
  };

  const L = {
    map(contenedor, opciones) {
      registros.mapCalls.push({ contenedor, opciones });
      const estado = {
        center: { lat: opciones.center[0], lng: opciones.center[1] },
        zoom: opciones.zoom,
      };
      return {
        _opciones: opciones,
        addLayer(capa) {
          registros.addedLayers.push(capa);
          return this;
        },
        removeLayer(capa) {
          registros.removedLayers.push(capa);
          return this;
        },
        getCenter() {
          return estado.center;
        },
        getZoom() {
          return estado.zoom;
        },
        remove() {
          registros.mapRemoved = true;
        },
      };
    },
    tileLayer(urlTemplate, opciones) {
      const eventos = new Map();
      const capa = {
        urlTemplate,
        opciones,
        on(evento, fn) {
          eventos.set(evento, fn);
          return this;
        },
        emitir(evento, payload) {
          eventos.get(evento)?.(payload);
        },
        addTo(mapa) {
          mapa.addLayer(this);
          return this;
        },
      };
      registros.tileLayerCalls.push({ urlTemplate, opciones, capa });
      return capa;
    },
  };

  return { L, registros };
}

describe('TTTRUCKS-51 — Proveedor de Teselas PMTiles en Cloudflare R2 y Visor Leaflet', () => {
  describe('Configuración R2, URLs y resolución de sobrezoom GPU', () => {
    it('expone la configuración inmutable de España en Cloudflare R2 (bucket maps)', () => {
      assert.equal(Object.isFrozen(PMTILES_R2_CONFIG), true);
      assert.equal(PMTILES_R2_CONFIG.bucketR2, 'maps');
      assert.equal(PMTILES_R2_CONFIG.claveR2Canonica, 'europe/es/pmtiles/es.pmtiles');
      assert.equal(PMTILES_R2_CONFIG.maxNativeZoom, 15);
      assert.equal(PMTILES_R2_CONFIG.maxMapZoom, 18);
      assert.equal(
        PMTILES_R2_CONFIG.tileTemplate,
        'https://zentinell-maps-worker.jnavarro-83.workers.dev/europe/es/{z}/{x}/{y}.mvt'
      );
      assert.equal(
        PMTILES_R2_CONFIG.tileJsonUrl,
        'https://zentinell-maps-worker.jnavarro-83.workers.dev/europe/es.json'
      );
    });

    it('resuelve claves R2, URLs TileJSON y plantillas MVT validando HTTPS remoto', () => {
      assert.equal(resolverClaveR2Pmtiles('europe', 'es'), 'europe/es/pmtiles/es.pmtiles');
      assert.equal(resolverClaveR2Pmtiles('EUROPE', 'PT'), 'europe/pt/pmtiles/pt.pmtiles');
      assert.equal(
        construirUrlTileJson({ baseUrl: 'https://maps.example.com/' }),
        'https://maps.example.com/europe/es.json'
      );
      assert.equal(
        construirPlantillaTeselasMvt({ baseUrl: 'https://maps.example.com/', pais: 'es' }),
        'https://maps.example.com/europe/es/{z}/{x}/{y}.mvt'
      );

      // Seguridad: bloquea HTTP en dominios remotos pero permite localhost para desarrollo
      assert.throws(() => validarUrlProveedorR2('http://maps.example.com'), RangeError);
      assert.equal(validarUrlProveedorR2('http://localhost:8787/'), 'http://localhost:8787');
      assert.throws(() => validarUrlProveedorR2('no-es-url'), TypeError);
    });

    it('calcula sobrezoom por GPU entre zoom 15 y 18 mapeando a la tesela padre de z=15', () => {
      const nativa = construirUrlTeselaMvt({ z: 6, x: 31, y: 24 });
      assert.equal(nativa.esSobrezoom, false);
      assert.equal(nativa.zNativo, 6);
      assert.equal(nativa.escalaSobrezoom, 1);
      assert.ok(nativa.url.endsWith('/europe/es/6/31/24.mvt'));

      // En z=17 (delta=2 => escala 4x), x=64000 -> 16000, y=49200 -> 12300
      const sobrezoom = construirUrlTeselaMvt({ z: 17, x: 64000, y: 49200 });
      assert.equal(sobrezoom.esSobrezoom, true);
      assert.equal(sobrezoom.zSolicitado, 17);
      assert.equal(sobrezoom.zNativo, 15);
      assert.equal(sobrezoom.xNativo, 16000);
      assert.equal(sobrezoom.yNativo, 12300);
      assert.equal(sobrezoom.escalaSobrezoom, 4);
      assert.ok(sobrezoom.url.endsWith('/europe/es/15/16000/12300.mvt'));

      // Rechaza coordenadas fuera de rango o no enteras
      assert.throws(() => construirUrlTeselaMvt({ z: 19, x: 0, y: 0 }), RangeError);
      assert.throws(() => construirUrlTeselaMvt({ z: 6, x: 999, y: 0 }), RangeError);
      assert.throws(() => construirUrlTeselaMvt({ z: 6.5, x: 1, y: 1 }), TypeError);
    });
  });

  describe('PmTilesR2Provider — TileJSON, caché LRU y telemetría', () => {
    it('descarga y cachea metadatos TileJSON con cabeceras Cache-Forever de Cloudflare Edge', async () => {
      let llamadas = 0;
      const fetchMock = async (url) => {
        llamadas += 1;
        assert.equal(url, PMTILES_R2_CONFIG.tileJsonUrl);
        return crearRespuestaMock({
          jsonData: {
            tilejson: '3.0.0',
            tiles: [PMTILES_R2_CONFIG.tileTemplate],
            minzoom: 0,
            maxzoom: 15,
            bounds: [-18.2, 27.6, 4.4, 43.8],
          },
          headers: {
            'Cache-Control': PMTILES_R2_CONFIG.cacheControlEsperado,
            'CF-Cache-Status': 'HIT',
          },
        });
      };

      const provider = new PmTilesR2Provider({ fetchFn: fetchMock });
      const primero = await provider.cargarTileJson();
      const segundo = await provider.cargarTileJson();

      assert.equal(llamadas, 1);
      assert.equal(primero.desdeCache, false);
      assert.equal(primero.maxzoom, 15);
      assert.equal(primero.cfCacheStatus, 'HIT');
      assert.match(primero.cacheControl, /immutable/);
      assert.equal(segundo.desdeCache, true);
    });

    it('aplica caché LRU de teselas MVT y reutiliza tesela padre en sobrezoom', async () => {
      const urlsSolicitadas = [];
      const fetchMock = async (url) => {
        urlsSolicitadas.push(url);
        return crearRespuestaMock({
          bufferBytes: 1024,
          headers: {
            'Cache-Control': PMTILES_R2_CONFIG.cacheControlEsperado,
            'CF-Cache-Status': 'HIT',
          },
        });
      };

      const provider = new PmTilesR2Provider({ fetchFn: fetchMock, capacidadCache: 2 });

      // Primera descarga en z=15 (MISS)
      const t1 = await provider.obtenerTesela(15, 16000, 12300);
      assert.equal(t1.desdeCache, false);
      assert.equal(t1.bytes, 1024);

      // Petición en z=17 (sobrezoom sobre la misma tesela padre => HIT sin red!)
      const t2 = await provider.obtenerTesela(17, 64001, 49202);
      assert.equal(t2.esSobrezoom, true);
      assert.equal(t2.desdeCache, true);
      assert.equal(t2.zNativo, 15);
      assert.equal(urlsSolicitadas.length, 1);

      // Forzar expulsión LRU (capacidad=2)
      await provider.obtenerTesela(6, 31, 24);
      await provider.obtenerTesela(6, 32, 24);
      const metricas = provider.obtenerMetricas();
      assert.equal(metricas.entradasEnCache, 2);
      assert.equal(metricas.hitsCache, 1);
      assert.equal(metricas.missesCache, 3);
      assert.equal(metricas.peticionesSobrezoom, 1);
      assert.equal(metricas.totalBytesDescargados, 3072);
      assert.equal(metricas.cumpleUmbral4G, true);
    });

    it('maneja respuestas 204 vacías y propaga PmTilesProviderError ante fallos HTTP o timeout', async () => {
      const fetch204 = async () => crearRespuestaMock({ status: 204, ok: true });
      const prov204 = new PmTilesR2Provider({ fetchFn: fetch204 });
      const vacia = await prov204.obtenerTesela(6, 10, 10);
      assert.equal(vacia.bytes, 0);

      const fetch502 = async () => crearRespuestaMock({ status: 502, ok: false });
      const prov502 = new PmTilesR2Provider({ fetchFn: fetch502 });
      await assert.rejects(
        () => prov502.obtenerTesela(6, 10, 10),
        (err) => err instanceof PmTilesProviderError && err.status === 502 && err.code === 'TILE_HTTP_ERROR'
      );

      const fetchTimeout = async (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      const provTimeout = new PmTilesR2Provider({ fetchFn: fetchTimeout, timeoutMs: 15 });
      await assert.rejects(
        () => provTimeout.cargarTileJson(),
        (err) => err instanceof PmTilesProviderError && err.code === 'TIMEOUT' && err.status === 504
      );
    });
  });

  describe('LeafletMapManager — Integración Leaflet con PMTiles y cambio de tema', () => {
    it('inicializa Leaflet en modo protomaps-leaflet vectorial con Canvas y < 2.000 ms', async () => {
      const { L, registros } = crearLeafletMock();
      const capasProtomaps = [];
      const protomapsMock = {
        leafletLayer(opciones) {
          const capa = {
            tipo: 'protomaps-vector',
            opciones,
            addTo(mapa) {
              mapa.addLayer(this);
              return this;
            },
          };
          capasProtomaps.push(capa);
          return capa;
        },
      };

      const fetchMock = async () =>
        crearRespuestaMock({
          jsonData: {
            tilejson: '3.0.0',
            tiles: [PMTILES_R2_CONFIG.tileTemplate],
            minzoom: 4,
            maxzoom: 15,
          },
        });

      let callbackListoRecibido = false;
      const manager = new LeafletMapManager({
        leaflet: L,
        protomapsLeaflet: protomapsMock,
        providerConfig: { fetchFn: fetchMock },
        tema: 'dark',
        onListo: () => {
          callbackListoRecibido = true;
        },
      });

      const res = await manager.inicializar('mapa-principal');

      assert.equal(callbackListoRecibido, true);
      assert.equal(res.modoCapa, MODOS_CAPA_PMTILES.PROTOMAPS_LEAFLET);
      assert.equal(res.cumpleObjetivo4G, true);
      assert.ok(res.tiempoCargaMs < UMBRAL_INTERACTIVIDAD_4G_MS);
      assert.equal(registros.mapCalls[0].opciones.preferCanvas, true);
      assert.deepEqual(registros.mapCalls[0].opciones.center, [...ESPANA_VISTA_INICIAL.centro]);
      assert.equal(capasProtomaps[0].opciones.theme, 'dark');
      assert.equal(capasProtomaps[0].opciones.maxNativeZoom, 15);
      assert.equal(capasProtomaps[0].opciones.maxZoom, 18);

      const estado = manager.obtenerEstado();
      assert.equal(estado.estado, ESTADOS_MAPA.LISTO);
      assert.equal(estado.tema, 'dark');
      assert.equal(estado.claveR2, 'europe/es/pmtiles/es.pmtiles');
    });

    it('soporta modo fallback L.tileLayer R2, cambio dinámico de tema y destrucción limpia', async () => {
      const { L, registros } = crearLeafletMock();
      const erroresTesela = [];
      const cambiosTema = [];

      const manager = new LeafletMapManager({
        leaflet: L,
        protomapsLeaflet: null,
        providerConfig: { fetchFn: async () => crearRespuestaMock({ jsonData: { tiles: [PMTILES_R2_CONFIG.tileTemplate] } }) },
        tema: 'light',
        onCambioTema: (e) => cambiosTema.push(e),
        onErrorTesela: (e) => erroresTesela.push(e),
      });

      const res = await manager.inicializar('mapa-r2', { precargarTileJson: false });
      assert.equal(res.modoCapa, MODOS_CAPA_PMTILES.TILE_LAYER_R2);
      assert.equal(registros.tileLayerCalls.length, 1);
      assert.equal(registros.tileLayerCalls[0].urlTemplate, PMTILES_R2_CONFIG.tileTemplate);

      // Propagación de evento tileerror
      registros.tileLayerCalls[0].capa.emitir('tileerror', { coords: { z: 6, x: 31, y: 24 } });
      assert.equal(erroresTesela.length, 1);

      // Cambio dinámico de tema light -> dark sin destruir el mapa
      const cambio = manager.cambiarTema('dark');
      assert.equal(cambio.tema, 'dark');
      assert.equal(cambio.estilo, ESTILOS_PROTOMAPS.dark);
      assert.equal(cambiosTema.length, 1);
      assert.equal(registros.removedLayers.length, 1);
      assert.equal(registros.addedLayers.length, 2);

      // Destrucción limpia
      manager.destruir();
      assert.equal(registros.mapRemoved, true);
      assert.equal(manager.obtenerEstado().estado, ESTADOS_MAPA.DESTRUIDO);
      assert.throws(() => manager.obtenerInstanciaMapa(), Error);
    });
  });
});
