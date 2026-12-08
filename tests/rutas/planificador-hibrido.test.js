/**
 * Pruebas unitarias y de integración — TTTRUCKS-55 (Subtarea 1 de TTTRUCKS-54)
 * Buscador local de CP y poblaciones de España (`zipcodes/ES.json`) y flujo en dos pasos
 * (`TortuosityEngine` -> Confirmación VPS OSRM protegido).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  BuscadorLocalCP,
  obtenerBuscadorLocalCP,
  buscarCpOPoblacion,
  normalizarTextoBusqueda,
  esCodigoPostalEspanaValido,
} from '../../src/rutas/buscador-cp.js';
import {
  PlanificadorRutasHibrido,
  ESTADOS_PLANIFICACION,
  calcularCronogramaHitos,
} from '../../src/rutas/planificador-hibrido.js';
import { OsrmGatewayClient, CABECERA_ORIGIN_SECRET } from '../../src/rutas/osrm-client.js';
import { RouteLayerRenderer } from '../../src/mapa/route-layers.js';
import { codificarPolilinea } from '../../src/mapa/polyline-decoder.js';

function crearFetchOsrmMock({ distanciaMetros, duracionSegundos, legs, geometry, status = 200, secretoEsperado = 'secreto-test' }) {
  const peticiones = [];
  const fetchFn = async (url, init) => {
    peticiones.push({ url, headers: init?.headers || {} });
    const secretoRecibido = init?.headers?.[CABECERA_ORIGIN_SECRET];
    if (secretoEsperado && secretoRecibido !== secretoEsperado) {
      return {
        ok: false,
        status: 403,
        async text() {
          return 'Forbidden';
        },
        async json() {
          return { message: 'Forbidden' };
        },
      };
    }

    if (status !== 200) {
      return {
        ok: false,
        status,
        async text() {
          return 'Error';
        },
        async json() {
          return { code: 'NoRoute' };
        },
      };
    }

    return {
      ok: true,
      status: 200,
      async json() {
        return {
          code: 'Ok',
          routes: [
            {
              distance: distanciaMetros,
              duration: duracionSegundos,
              geometry,
              legs,
            },
          ],
          waypoints: [
            { name: 'Origen', location: [-1.13, 37.99] },
            { name: 'Destino', location: [-2.93, 43.26] },
          ],
        };
      },
    };
  };
  return { fetchFn, peticiones };
}

function crearLeafletMockMinimo() {
  const mapa = {
    capas: new Set(),
    addLayer(c) {
      this.capas.add(c);
      return this;
    },
    removeLayer(c) {
      this.capas.delete(c);
      return this;
    },
  };
  const L = {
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
      return { tipo: 'polyline', latlngs, opciones, on() { return this; } };
    },
    divIcon(opts) {
      return { tipo: 'divIcon', ...opts };
    },
    marker(latlng, opciones) {
      return {
        tipo: 'marker',
        latlng,
        opciones,
        bindPopup() { return this; },
        on() { return this; },
      };
    },
  };
  return { mapa, L };
}

describe('TTTRUCKS-54 Subtarea TTTRUCKS-55 - Buscador local CP/Poblaciones y Planificador Híbrido', () => {
  describe('BuscadorLocalCP sobre zipcodes/ES.json real', () => {
    const buscador = obtenerBuscadorLocalCP();

    it('carga e indexa el catálogo real de España con más de 30.000 poblaciones y > 10.000 CPs únicos', () => {
      const stats = buscador.obtenerEstadisticas();
      assert.ok(stats.totalRegistros > 30000, `Esperados > 30000 registros, obtenidos ${stats.totalRegistros}`);
      assert.ok(stats.totalCodigosPostalesUnicos > 10000);
    });

    it('normaliza acentos y valida códigos postales españoles (01000-52999)', () => {
      assert.equal(normalizarTextoBusqueda('  Almería / Ávila  '), 'almeria avila');
      assert.equal(esCodigoPostalEspanaValido('30001'), true);
      assert.equal(esCodigoPostalEspanaValido('08001'), true);
      assert.equal(esCodigoPostalEspanaValido('52001'), true);
      assert.equal(esCodigoPostalEspanaValido('00123'), false);
      assert.equal(esCodigoPostalEspanaValido('99001'), false);
      assert.equal(esCodigoPostalEspanaValido('2800'), false);
    });

    it('resuelve búsquedas por CP exacto (30001 Murcia, 28001 Madrid, 48001 Bilbao) en O(1)', () => {
      const murcia = buscador.buscarPorCp('30001');
      assert.ok(murcia.length >= 1);
      assert.equal(murcia[0].cp, '30001');
      assert.match(murcia[0].poblacion, /murcia/i);
      assert.equal(murcia[0].zona, 'PENINSULA');

      const madrid = buscador.buscar('28001');
      assert.ok(madrid.length >= 1);
      assert.equal(madrid[0].cp, '28001');
      assert.match(madrid[0].poblacion, /madrid/i);

      const bilbao = buscarCpOPoblacion('48001');
      assert.ok(bilbao.length >= 1);
      assert.equal(bilbao[0].cp, '48001');
    });

    it('soporta búsqueda por prefijo numérico de CP y por población insensible a tildes', () => {
      const prefijo = buscador.buscar('300', { limite: 10 });
      assert.ok(prefijo.length > 0 && prefijo.length <= 10);
      assert.ok(prefijo.every((r) => r.cp.startsWith('300')));

      const sinTilde = buscador.buscar('Almeria', { limite: 5 });
      const conTilde = buscador.buscar('Almería', { limite: 5 });
      assert.ok(sinTilde.length > 0);
      assert.equal(sinTilde[0].cp, conTilde[0].cp);
    });

    it('permite filtrar por provincia, zona geográfica o soloPeninsula y localizar población más cercana', () => {
      const palma = buscador.buscar('07001');
      assert.ok(palma.length >= 1);
      assert.equal(palma[0].zona, 'BALEARES');

      const palmaSoloPeninsula = buscador.buscar('07001', { soloPeninsula: true });
      assert.equal(palmaSoloPeninsula.length, 0);

      const cercanasMadrid = buscador.buscarMasCercana({ lat: 40.4168, lon: -3.7038 }, { limite: 3, radioMaxKm: 25 });
      assert.ok(cercanasMadrid.length >= 1);
      assert.match(cercanasMadrid[0].poblacion, /madrid/i);
      assert.ok(cercanasMadrid[0].distanciaKm < 10);
    });

    it('resolverPunto acepta CP, población, objeto coordenadas o tupla [lat, lon] y rechaza inexistentes', () => {
      const p1 = buscador.resolverPunto('30001', 'Origen');
      assert.equal(p1.fuenteResolucion, 'cp');
      assert.equal(p1.cp, '30001');

      const p2 = buscador.resolverPunto({ poblacion: 'Bilbao' }, 'Destino');
      assert.equal(p2.fuenteResolucion, 'poblacion');
      assert.ok(Math.abs(p2.lat - 43.26) < 0.2);

      const p3 = buscador.resolverPunto([40.4168, -3.7038], 'Parada');
      assert.equal(p3.fuenteResolucion, 'coordenadas');

      assert.throws(() => buscador.resolverPunto('PoblacionInventadaXYZ999'), /no encontrado/i);
    });
  });

  describe('Flujo en Dos Pasos: Paso 1 (TortuosityEngine) -> Paso 2 (Confirmación VPS OSRM)', () => {
    const buscador = obtenerBuscadorLocalCP();

    it('Paso 1 previsualiza instantáneamente Murcia (30001) -> Madrid (28001, 30 min estancia) -> Bilbao (48001)', () => {
      const planificador = new PlanificadorRutasHibrido({ buscador });
      const fechaSalida = '2026-12-08T08:00:00.000Z';

      const preview = planificador.previsualizarRuta({
        origen: '30001',
        paradas: [{ cp: '28001', tiempoEstanciaMin: 30, tipoHito: 'DESCANSO', comentarios: 'Pausa reglamentaria' }],
        destino: '48001',
        fechaSalida,
      });

      assert.equal(preview.paso, 1);
      assert.equal(preview.estado, ESTADOS_PLANIFICACION.PREVISUALIZADA);
      assert.equal(preview.fuente, 'tortuosity-engine-local');
      assert.equal(preview.hitos.length, 3);
      assert.equal(preview.tramos.length, 2);
      assert.equal(preview.estanciaTotalMin, 30);
      assert.equal(preview.requiereFerry, false);
      assert.ok(preview.distanciaEstimadaKm > 650 && preview.distanciaEstimadaKm < 950);
      assert.ok(preview.tiempoCalculoMs < 50, `Paso 1 debe ser instantáneo (${preview.tiempoCalculoMs} ms)`);

      // Verificar orden y ETAs crecientes incluyendo estancia de 30 min en Madrid
      assert.equal(preview.hitos[0].tipoHito, 'ORIGEN');
      assert.equal(preview.hitos[0].etaEstimada, fechaSalida);
      assert.equal(preview.hitos[1].tipoHito, 'DESCANSO');
      assert.equal(preview.hitos[1].tiempoEstanciaMin, 30);
      assert.equal(preview.hitos[2].tipoHito, 'DESTINO');
      assert.ok(new Date(preview.hitos[1].etaEstimada) > new Date(preview.hitos[0].etaEstimada));
      assert.ok(new Date(preview.hitos[2].etaEstimada) > new Date(preview.hitos[1].salidaEstimada));
      assert.equal(preview.fechaLlegadaEstimada, preview.hitos[2].etaEstimada);
    });

    it('Paso 1 detecta rutas insulares/intermodales con aviso de ferry (Valencia 46001 -> Palma 07001)', () => {
      const planificador = new PlanificadorRutasHibrido({ buscador });
      const preview = planificador.previsualizarRuta({
        origen: '46001',
        destino: '07001',
        fechaSalida: '2026-12-08T09:00:00.000Z',
      });

      assert.equal(preview.requiereFerry, true);
      assert.ok(preview.distanciaMaritimaKm > 0);
      assert.ok(preview.avisos.length >= 1);
    });

    it('Paso 2 confirma en VPS OSRM protegido, recalcula ETAs con tramos reales, mide desviación y sincroniza Leaflet', async () => {
      const polilineaMock = codificarPolilinea([
        [37.9922, -1.1307],
        [40.4168, -3.7038],
        [43.263, -2.935],
      ]);
      const { fetchFn, peticiones } = crearFetchOsrmMock({
        distanciaMetros: 788750,
        duracionSegundos: 31800, // 8h 50m conducción real
        geometry: polilineaMock,
        legs: [
          { distance: 397300, duration: 16080, summary: 'A-30, A-3' },
          { distance: 391450, duration: 15720, summary: 'A-1, AP-68' },
        ],
        secretoEsperado: 'mi-origin-secret',
      });

      const osrmClient = new OsrmGatewayClient({
        baseUrl: 'https://routes.hispalan.com',
        originSecret: 'mi-origin-secret',
        fetchFn,
      });

      const { mapa, L } = crearLeafletMockMinimo();
      const routeRenderer = new RouteLayerRenderer({ mapa, leaflet: L });

      const planificador = new PlanificadorRutasHibrido({
        buscador,
        osrmClient,
        routeRenderer,
      });

      const fechaSalida = '2026-12-08T08:00:00.000Z';
      const preview = planificador.previsualizarRuta({
        origen: '30001',
        paradas: [{ cp: '28001', tiempoEstanciaMin: 45 }],
        destino: '48001',
        fechaSalida,
      });

      assert.equal(routeRenderer.obtenerEstadoCapas().ruta.tipoEstilo, 'preview');
      assert.equal(routeRenderer.obtenerEstadoCapas().capas.hitos.total, 3);

      const confirmada = await planificador.confirmarRutaOsrm(preview);

      assert.equal(peticiones.length, 1);
      assert.equal(peticiones[0].headers[CABECERA_ORIGIN_SECRET], 'mi-origin-secret');
      assert.equal(confirmada.paso, 2);
      assert.equal(confirmada.estado, ESTADOS_PLANIFICACION.CONFIRMADA_OSRM);
      assert.equal(confirmada.confirmadaConOsrm, true);
      assert.equal(confirmada.distanciaKm, 788.75);
      assert.equal(confirmada.duracionConduccionSegundos, 31800);
      assert.equal(confirmada.estanciaTotalMin, 45);
      assert.equal(confirmada.duracionSegundos, 31800 + 45 * 60);
      assert.equal(confirmada.geometriaOsrm, polilineaMock);
      assert.equal(confirmada.tramos.length, 2);
      assert.equal(confirmada.tramos[0].resumenVia, 'A-30, A-3');
      assert.equal(confirmada.tramos[1].resumenVia, 'A-1, AP-68');
      assert.equal(confirmada.desviacionVsEstimacion.distanciaRealPaso2Km, 788.75);

      // Comprobar ETA exacta del destino = salida + 16080s + 45m (2700s) + 15720s = salida + 34500s
      const llegadaEsperada = new Date(new Date(fechaSalida).getTime() + 34500 * 1000).toISOString();
      assert.equal(confirmada.fechaLlegadaEstimada, llegadaEsperada);
      assert.equal(confirmada.hitos[2].etaEstimada, llegadaEsperada);

      // El renderizador cartográfico debe haber pasado a polilínea confirmada
      assert.equal(routeRenderer.obtenerEstadoCapas().ruta.tipoEstilo, 'confirmada');
      assert.equal(planificador.obtenerEstado().tieneConfirmacion, true);
    });

    it('Paso 2 rechaza 403 sin X-Origin-Secret válido y soporta fallback local controlado si se habilita', async () => {
      const { fetchFn } = crearFetchOsrmMock({
        distanciaMetros: 400000,
        duracionSegundos: 16000,
        geometry: 'abc',
        legs: [{ distance: 400000, duration: 16000 }],
        secretoEsperado: 'secreto-correcto',
      });

      const clienteIncorrecto = new OsrmGatewayClient({
        baseUrl: 'https://routes.hispalan.com',
        originSecret: 'secreto-invalido',
        fetchFn,
      });

      const planificador = new PlanificadorRutasHibrido({ buscador, osrmClient: clienteIncorrecto });

      await assert.rejects(
        () => planificador.confirmarRutaOsrm({ origen: '30001', destino: '28001' }),
        (err) => err.status === 403 && err.code === 'ORIGIN_SECRET_INVALIDO'
      );

      const fallback = await planificador.confirmarRutaOsrm(
        { origen: '30001', destino: '28001' },
        { permitirFallbackLocal: true }
      );
      assert.equal(fallback.estado, ESTADOS_PLANIFICACION.FALLBACK_LOCAL);
      assert.equal(fallback.confirmadaConOsrm, false);
      assert.equal(fallback.errorOsrm.status, 403);
      assert.ok(fallback.distanciaKm > 300);
    });

    it('calcularCronogramaHitos propaga correctamente estancias y ETAs deterministas', () => {
      const puntos = [
        { poblacion: 'A', etiqueta: 'A', lat: 38, lon: -1, zona: 'PENINSULA', tiempoEstanciaMin: 0 },
        { poblacion: 'B', etiqueta: 'B', lat: 39, lon: -2, zona: 'PENINSULA', tiempoEstanciaMin: 20 },
        { poblacion: 'C', etiqueta: 'C', lat: 40, lon: -3, zona: 'PENINSULA', tiempoEstanciaMin: 0 },
      ];
      const tramos = [{ duracionSegundos: 3600 }, { duracionSegundos: 1800 }];
      const cron = calcularCronogramaHitos(puntos, tramos, new Date('2026-12-08T10:00:00.000Z'));

      assert.equal(cron.hitos[0].etaEstimada, '2026-12-08T10:00:00.000Z');
      assert.equal(cron.hitos[1].etaEstimada, '2026-12-08T11:00:00.000Z');
      assert.equal(cron.hitos[1].salidaEstimada, '2026-12-08T11:20:00.000Z');
      assert.equal(cron.hitos[2].etaEstimada, '2026-12-08T11:50:00.000Z');
      assert.equal(cron.estanciaTotalMin, 20);
    });
  });
});
