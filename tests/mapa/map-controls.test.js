/**
 * Pruebas unitarias y de integración — TTTRUCKS-53 (Subtarea 3 de TTTRUCKS-50)
 * Optimización de controles cartográficos táctiles, zoom progresivo y ajuste automático de límites (bounds).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  BOTONES_TACTILES_DEFECTO,
  CONTROLES_TACTILES_CONFIG,
  MapViewportController,
  ZOOM_PRESETS,
  calcularBoundingBox,
  calcularPaddingAdaptativo,
  calcularZoomProgresivo,
  normalizarOpcionesTactiles,
} from '../../src/mapa/map-controls.js';

/** Crea una instancia simulada de `L.Map` con soporte de zoom, bounds y handlers táctiles */
function crearMapaViewportMock({ zoomInicial = 6, centroInicial = [40.4168, -3.7038] } = {}) {
  const registros = {
    fitBoundsCalls: [],
    setViewCalls: [],
    flyToCalls: [],
    setZoomCalls: [],
    handlers: {
      touchZoom: false,
      dragging: false,
      boxZoom: true,
      scrollWheelZoom: true,
    },
  };

  let zoomActual = zoomInicial;
  let centroActual = { lat: centroInicial[0], lng: centroInicial[1] };

  const mapa = {
    options: {},
    touchZoom: {
      enable: () => { registros.handlers.touchZoom = true; },
      disable: () => { registros.handlers.touchZoom = false; },
    },
    dragging: {
      enable: () => { registros.handlers.dragging = true; },
    },
    boxZoom: {
      enable: () => { registros.handlers.boxZoom = true; },
      disable: () => { registros.handlers.boxZoom = false; },
    },
    scrollWheelZoom: {
      enable: () => { registros.handlers.scrollWheelZoom = true; },
    },
    getZoom() {
      return zoomActual;
    },
    getCenter() {
      return centroActual;
    },
    setZoom(z, opts) {
      zoomActual = z;
      registros.setZoomCalls.push({ z, opts });
      return this;
    },
    setView(centro, z, opts) {
      centroActual = Array.isArray(centro) ? { lat: centro[0], lng: centro[1] } : centro;
      zoomActual = z;
      registros.setViewCalls.push({ centro, z, opts });
      return this;
    },
    flyTo(centro, z, opts) {
      centroActual = Array.isArray(centro) ? { lat: centro[0], lng: centro[1] } : centro;
      zoomActual = z;
      registros.flyToCalls.push({ centro, z, opts });
      return this;
    },
    fitBounds(bounds, opts) {
      registros.fitBoundsCalls.push({ bounds, opts });
      return this;
    },
  };

  return { mapa, registros };
}

describe('TTTRUCKS-53 — Controles Táctiles, Zoom Progresivo y Ajuste Automático de Bounds', () => {
  describe('Cálculo de bounding box, padding adaptativo y zoom progresivo', () => {
    it('calcula bounding box multi-punto y detecta singularidad de punto único', () => {
      const bbox = calcularBoundingBox([
        { lat: 37.9922, lon: -1.1307 },
        { lat: 40.4168, lon: -3.7038 },
        [43.263, -2.935],
      ]);

      assert.deepEqual(bbox.southWest, [37.9922, -3.7038]);
      assert.deepEqual(bbox.northEast, [43.263, -1.1307]);
      assert.equal(bbox.esPuntoUnico, false);
      assert.ok(bbox.spanLat > 5);
      assert.ok(bbox.spanLon > 2);

      const puntoUnico = calcularBoundingBox([{ lat: 40.4168, lon: -3.7038 }]);
      assert.equal(puntoUnico.esPuntoUnico, true);
      assert.deepEqual(puntoUnico.centro, [40.4168, -3.7038]);

      assert.throws(() => calcularBoundingBox([]), RangeError);
    });

    it('adapta paddingTopLeft y paddingBottomRight a escritorio (panel lateral) y móvil (bottom-sheet)', () => {
      const desktop = calcularPaddingAdaptativo(
        { ancho: 1440, alto: 900 },
        { panelIzquierdoPx: 360, cabeceraSuperiorPx: 64 }
      );
      assert.equal(desktop.esMovil, false);
      assert.deepEqual(desktop.paddingTopLeft, [408, 112]);
      assert.deepEqual(desktop.paddingBottomRight, [48, 48]);

      const movil = calcularPaddingAdaptativo(
        { ancho: 390, alto: 844 },
        { panelInferiorPx: 220 }
      );
      assert.equal(movil.esMovil, true);
      assert.deepEqual(movil.paddingTopLeft, [24, 24]);
      assert.deepEqual(movil.paddingBottomRight, [24, 244]);
    });

    it('calcula zoom progresivo respetando minZoom/maxZoom y señalizando sobrezoom GPU (z > 15)', () => {
      const pasoRueda = calcularZoomProgresivo(10, 'in', { origen: 'wheel' });
      assert.equal(pasoRueda.zoomNuevo, 10.25);
      assert.equal(pasoRueda.enSobrezoomGpu, false);

      const entradaSobrezoom = calcularZoomProgresivo(15, 'in', { origen: 'touch' });
      assert.equal(entradaSobrezoom.zoomNuevo, 15.5);
      assert.equal(entradaSobrezoom.enSobrezoomGpu, true);

      const limiteMax = calcularZoomProgresivo(18, 'in', { origen: 'button' });
      assert.equal(limiteMax.zoomNuevo, 18);
      assert.equal(limiteMax.enLimiteMax, true);

      const limiteMin = calcularZoomProgresivo(4, 'out', { origen: 'button' });
      assert.equal(limiteMin.zoomNuevo, 4);
      assert.equal(limiteMin.enLimiteMin, true);
    });
  });

  describe('MapViewportController — Optimización táctil, presets y auto-fit bounds', () => {
    it('configura gestos táctiles, zoom progresivo y presets de escala logística', () => {
      const { mapa, registros } = crearMapaViewportMock({ zoomInicial: 6 });
      const eventos = [];

      const controller = new MapViewportController({
        mapa,
        esTactil: true,
        onCambioViewport: (ev) => eventos.push(ev),
      });

      const optsTactiles = controller.aplicarOptimizacionTactil({ esTactil: true });
      assert.deepEqual(optsTactiles, normalizarOpcionesTactiles(true));
      assert.equal(registros.handlers.touchZoom, true);
      assert.equal(registros.handlers.dragging, true);
      assert.equal(registros.handlers.boxZoom, false);
      assert.equal(mapa.options.zoomSnap, CONTROLES_TACTILES_CONFIG.zoomSnap);

      const z1 = controller.zoomIn({ origen: 'touch' });
      assert.equal(z1.zoomNuevo, 6.5);
      const z2 = controller.zoomOut({ origen: 'touch' });
      assert.equal(z2.zoomNuevo, 6);

      const detalle = controller.irAPresetZoom(ZOOM_PRESETS.detalle.id, [40.4168, -3.7038]);
      assert.equal(detalle.zoom, 16.5);
      assert.equal(detalle.enSobrezoomGpu, true);
      assert.equal(controller.obtenerEstadoViewport().enSobrezoomGpu, true);
      assert.equal(eventos.length, 3);
    });

    it('ajusta bounds para rutas, FeatureGroups con getBounds(), punto único y debounce', async () => {
      const { mapa, registros } = crearMapaViewportMock();
      const controller = new MapViewportController({
        mapa,
        viewport: { ancho: 1280, alto: 800 },
      });

      // Ajuste sobre capa Leaflet compatible con getBounds()
      const capaMock = {
        getBounds: () => ({
          getSouthWest: () => ({ lat: 37.9922, lng: -3.7038 }),
          getNorthEast: () => ({ lat: 43.263, lng: -1.1307 }),
        }),
      };

      const resCapa = controller.ajustarLimites(capaMock, { panelIzquierdoPx: 300 });
      assert.equal(resCapa.modo, 'fitBounds');
      assert.equal(registros.fitBoundsCalls.length, 1);
      assert.deepEqual(registros.fitBoundsCalls[0].opts.paddingTopLeft, [348, 48]);
      assert.equal(registros.fitBoundsCalls[0].opts.maxZoom, 15);

      // Singularidad: un solo punto usa flyTo/setView sin colapsar al zoom máximo
      const resUnico = controller.ajustarLimites([{ lat: 39.4699, lon: -0.3763 }]);
      assert.equal(resUnico.modo, 'setView-punto-unico');
      assert.equal(registros.flyToCalls.length, 1);
      assert.equal(registros.flyToCalls[0].z, CONTROLES_TACTILES_CONFIG.zoomPuntoUnico);

      // Ajuste con debounce (solo debe ejecutarse la última llamada)
      controller.ajustarLimitesConDebounce([[37.0, -4.0], [38.0, -3.0]], 20);
      const resDebounced = await controller.ajustarLimitesConDebounce([[40.0, -4.0], [42.0, -1.0]], 20);
      assert.deepEqual(resDebounced.bounds, [[40.0, -4.0], [42.0, -1.0]]);
      assert.equal(registros.fitBoundsCalls.length, 2);

      // Controles táctiles accesibles (>= 44px WCAG)
      const controles = controller.instalarControlesTactiles(BOTONES_TACTILES_DEFECTO, { tamanoPx: 32 });
      assert.equal(controles.length, 4);
      for (const ctrl of controles) {
        assert.ok(ctrl.tamanoPx >= CONTROLES_TACTILES_CONFIG.tamanoMinimoObjetivoPx);
        assert.equal(ctrl.cumpleAccesibilidadTactil, true);
        assert.ok(ctrl.etiquetaAria.length > 0);
      }

      // Ejecutar botón táctil de reset España
      const resetBtn = controles.find((c) => c.id === 'reset-espana');
      const resEspana = resetBtn.ejecutar();
      assert.equal(resEspana.modo, 'fitBounds');
      assert.equal(resEspana.maxZoom, 6);

      controller.destruir();
      assert.deepEqual(controller.obtenerEstadoViewport().controlesActivos, []);
    });
  });
});
