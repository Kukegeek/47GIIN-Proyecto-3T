/**
 * Pruebas unitarias y de integración — TTTRUCKS-52 (Subtarea 2 de TTTRUCKS-50)
 * Renderizado vectorial reactivo de polilínea OSRM y capas de marcadores interactivos.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PRECISION_POLILINEA,
  calcularLimitesPolilinea,
  codificarPolilinea,
  decodificarPolilinea,
  normalizarGeometriaOsrm,
  simplificarPolilinea,
} from '../../src/mapa/polyline-decoder.js';
import {
  ESTILOS_POLILINEA,
  RouteLayerRenderer,
  TIPOS_CAPA_MARCADORES,
  construirPopupHtml,
  escaparHtml,
} from '../../src/mapa/route-layers.js';

/** Crea un doble de pruebas de Leaflet para polilíneas, marcadores y layerGroups */
function crearEntornoLeafletMock() {
  const estado = {
    capasEnMapa: new Set(),
    polilineasCreadas: [],
    marcadoresCreados: [],
  };

  const mapa = {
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
  };

  const L = {
    layerGroup() {
      const capas = [];
      return {
        _capas: capas,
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
      const eventos = new Map();
      const poly = {
        tipo: 'polyline',
        latlngs,
        opciones,
        on(ev, fn) {
          eventos.set(ev, fn);
          return this;
        },
        emitir(ev, payload) {
          eventos.get(ev)?.(payload);
        },
      };
      estado.polilineasCreadas.push(poly);
      return poly;
    },
    divIcon(opts) {
      return { tipo: 'divIcon', ...opts };
    },
    marker(latlng, opciones) {
      const eventos = new Map();
      const marcador = {
        tipo: 'marker',
        latlng,
        opciones,
        popupHtml: null,
        bindPopup(html) {
          this.popupHtml = html;
          return this;
        },
        on(ev, fn) {
          eventos.set(ev, fn);
          return this;
        },
        emitir(ev, payload) {
          eventos.get(ev)?.(payload);
        },
      };
      estado.marcadoresCreados.push(marcador);
      return marcador;
    },
  };

  return { mapa, L, estado };
}

describe('TTTRUCKS-52 — Decodificador OSRM y Renderizador Reactivo de Rutas y Marcadores', () => {
  describe('Decodificación y normalización de geometrías OSRM', () => {
    it('codifica y decodifica con ida y vuelta exacta en polyline (precisión 5) y polyline6 (precisión 6)', () => {
      const corredorMurciaMadridBilbao = [
        [37.9922, -1.1307],
        [40.4168, -3.7038],
        [43.263, -2.935],
      ];

      const encoded5 = codificarPolilinea(corredorMurciaMadridBilbao, PRECISION_POLILINEA.POLYLINE5);
      const decoded5 = decodificarPolilinea(encoded5, PRECISION_POLILINEA.POLYLINE5);
      assert.equal(decoded5.length, 3);
      assert.ok(Math.abs(decoded5[0][0] - 37.9922) < 1e-5);
      assert.ok(Math.abs(decoded5[0][1] - (-1.1307)) < 1e-5);
      assert.ok(Math.abs(decoded5[2][0] - 43.263) < 1e-5);

      const encoded6 = codificarPolilinea(corredorMurciaMadridBilbao, PRECISION_POLILINEA.POLYLINE6);
      const decoded6 = decodificarPolilinea(encoded6, PRECISION_POLILINEA.POLYLINE6);
      assert.ok(Math.abs(decoded6[1][0] - 40.4168) < 1e-6);
      assert.ok(Math.abs(decoded6[1][1] - (-3.7038)) < 1e-6);
    });

    it('normaliza GeoJSON LineString/Feature invirtiendo [lon, lat] a [lat, lon] y calcula bounds', () => {
      const geojson = {
        type: 'Feature',
        properties: { ruta: 'Madrid-Valencia' },
        geometry: {
          type: 'LineString',
          coordinates: [
            [-3.7038, 40.4168],
            [-2.1374, 40.0704],
            [-0.3763, 39.4699],
          ],
        },
      };

      const norm = normalizarGeometriaOsrm(geojson);
      assert.equal(norm.formatoOriginal, 'geojson-feature');
      assert.equal(norm.totalPuntos, 3);
      assert.deepEqual(norm.puntosLatLng[0], [40.4168, -3.7038]);
      assert.deepEqual(norm.puntosLatLng[2], [39.4699, -0.3763]);
      assert.deepEqual(norm.bounds, [
        [39.4699, -3.7038],
        [40.4168, -0.3763],
      ]);
      assert.deepEqual(calcularLimitesPolilinea(norm.puntosLatLng), norm.bounds);
    });

    it('simplifica polilíneas densas con Ramer-Douglas-Peucker preservando extremos y vértices relevantes', () => {
      // Línea recta con 50 puntos colineales + 1 desvío significativo en el centro
      const puntos = [];
      for (let i = 0; i <= 40; i += 1) {
        const lat = 40.0 + i * 0.01;
        const lon = i === 20 ? -3.2 : -3.5;
        puntos.push([lat, lon]);
      }

      const simplificada = simplificarPolilinea(puntos, 0.005);
      assert.ok(simplificada.length < 10);
      assert.deepEqual(simplificada[0], puntos[0]);
      assert.deepEqual(simplificada[simplificada.length - 1], puntos[puntos.length - 1]);
      assert.ok(simplificada.some(([_, lon]) => lon === -3.2));
    });
  });

  describe('RouteLayerRenderer — Polilíneas OSRM, capas dinámicas y reactividad', () => {
    it('renderiza polilínea OSRM confirmada con casing, interactividad y notificación reactiva', () => {
      const { mapa, L, estado } = crearEntornoLeafletMock();
      const eventosReactivos = [];
      const clicsRuta = [];

      const renderer = new RouteLayerRenderer({
        mapa,
        leaflet: L,
        onRutaClick: (e) => clicsRuta.push(e),
      });
      const desuscribir = renderer.suscribir((snap) => eventosReactivos.push(snap));

      const encoded = codificarPolilinea([
        [37.9922, -1.1307],
        [40.4168, -3.7038],
        [43.263, -2.935],
      ]);

      const resultado = renderer.renderizarRutaOsrm({
        distanciaKm: 788.75,
        duracionMinutos: 528.4,
        geometria: encoded,
        tramos: [{}, {}],
      });

      assert.equal(resultado.formatoOriginal, 'polyline');
      assert.equal(resultado.totalPuntos, 3);
      assert.equal(resultado.estilo, 'confirmada');
      // Casing + línea principal
      assert.equal(estado.polilineasCreadas.length, 2);
      assert.equal(estado.polilineasCreadas[0].opciones.color, ESTILOS_POLILINEA.confirmada.casingColor);
      assert.equal(estado.polilineasCreadas[1].opciones.color, ESTILOS_POLILINEA.confirmada.color);

      // Clic sobre la polilínea principal
      estado.polilineasCreadas[1].emitir('click', { latlng: { lat: 40.4, lng: -3.7 } });
      assert.equal(clicsRuta.length, 1);
      assert.equal(clicsRuta[0].distanciaKm, 788.75);

      assert.equal(eventosReactivos.length, 1);
      assert.equal(eventosReactivos[0].evento, 'ruta:renderizada');
      assert.equal(eventosReactivos[0].ruta.tramos, 2);

      // Re-renderizado en modo preview marítimo reemplaza la ruta anterior sin fugas
      renderer.renderizarPrevisualizacion(
        [
          { lat: 39.4699, lon: -0.3763 },
          { lat: 39.5696, lon: 2.6502 },
        ],
        { esMaritima: true }
      );
      const snap = renderer.obtenerEstadoCapas();
      assert.equal(snap.ruta.tipoEstilo, 'maritima');
      assert.equal(snap.ruta.totalPuntos, 2);

      desuscribir();
      renderer.limpiarRuta();
      assert.equal(renderer.obtenerEstadoCapas().ruta.activa, false);
      assert.equal(eventosReactivos.length, 2);
    });

    it('gestiona capas independientes de hitos, estaciones y alertas con popups sanitizados y toggle de visibilidad', () => {
      const { mapa, L, estado } = crearEntornoLeafletMock();
      const clicsGlobales = [];
      let clicHitoEspecifico = false;

      const renderer = new RouteLayerRenderer({
        mapa,
        leaflet: L,
        onMarcadorClick: (ev) => clicsGlobales.push(ev),
      });

      renderer.actualizarMarcadores(TIPOS_CAPA_MARCADORES.HITOS, [
        {
          id: 'h-1',
          rol: 'origen',
          orden: 1,
          titulo: 'Murcia <script>alert(1)</script>',
          cp: '30001',
          eta: '08:00',
          lat: 37.9922,
          lon: -1.1307,
          onClick: () => {
            clicHitoEspecifico = true;
          },
        },
        {
          id: 'h-2',
          rol: 'destino',
          orden: 2,
          titulo: 'Bilbao',
          cp: '48001',
          eta: '16:48',
          lat: 43.263,
          lon: -2.935,
        },
      ]);

      renderer.actualizarMarcadores(TIPOS_CAPA_MARCADORES.ESTACIONES, [
        {
          id: 'e-1',
          titulo: 'Área de Servicio Honrubia',
          marca: 'Repsol',
          precioGasoleo: 1.489,
          lat: 39.612,
          lon: -2.285,
        },
      ]);

      renderer.actualizarMarcadores(TIPOS_CAPA_MARCADORES.ALERTAS, [
        {
          id: 'a-1',
          titulo: 'Viento fuerte en Somosierra',
          severidad: 'peligro',
          descripcion: 'Rachas de 85 km/h en A-1',
          lat: 41.132,
          lon: -3.581,
        },
      ]);

      const estadoCapas = renderer.obtenerEstadoCapas();
      assert.equal(estadoCapas.capas.hitos.total, 2);
      assert.equal(estadoCapas.capas.estaciones.total, 1);
      assert.equal(estadoCapas.capas.alertas.total, 1);

      // Verificación anti-XSS en popup HTML
      const primerMarcador = estado.marcadoresCreados[0];
      assert.doesNotMatch(primerMarcador.popupHtml, /<script>/);
      assert.match(primerMarcador.popupHtml, /&lt;script&gt;/);
      assert.equal(escaparHtml('<b>"test"</b>'), '&lt;b&gt;&quot;test&quot;&lt;/b&gt;');
      assert.match(construirPopupHtml('alertas', { titulo: 'Nieve', severidad: 'aviso' }), /\[AVISO\]/);

      // Interactividad click
      primerMarcador.emitir('click', { originalEvent: {} });
      assert.equal(clicHitoEspecifico, true);
      assert.equal(clicsGlobales.length, 1);
      assert.equal(clicsGlobales[0].id, 'h-1');

      // Ocultar y volver a mostrar capa de alertas sin perder los datos
      const oculto = renderer.alternarVisibilidadCapa(TIPOS_CAPA_MARCADORES.ALERTAS, false);
      assert.equal(oculto.visible, false);
      assert.equal(renderer.obtenerEstadoCapas().capas.alertas.visible, false);
      assert.equal(renderer.obtenerEstadoCapas().capas.alertas.total, 1);

      const visible = renderer.alternarVisibilidadCapa(TIPOS_CAPA_MARCADORES.ALERTAS);
      assert.equal(visible.visible, true);

      // Limpieza total
      renderer.limpiarTodasLasCapas();
      const finalSnap = renderer.obtenerEstadoCapas();
      assert.equal(finalSnap.capas.hitos.total, 0);
      assert.equal(finalSnap.capas.estaciones.total, 0);
      assert.equal(finalSnap.capas.alertas.total, 0);
    });
  });
});
