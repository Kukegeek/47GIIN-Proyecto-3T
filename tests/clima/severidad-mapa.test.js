/**
 * Pruebas unitarias y de integración — TTTRUCKS-75 (Subtarea 4 de TTTRUCKS-71)
 * Clasificación determinista de severidad meteorológica (VERDE/AMARILLO/NARANJA/ROJO)
 * y renderizado reactivo de alertas climáticas sobre la capa `alertas` de Leaflet (`RouteLayerRenderer`).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { RouteLayerRenderer } from '../../src/mapa/route-layers.js';
import {
  FEATURE_FLAG_TTTRUCKS_75,
  clasificarSeveridadClima,
  clasificarPronosticoRuta,
  construirMarcadoresAlertaMapa,
  RenderizadorAlertasClimaMapa,
} from '../../src/clima/severidad-mapa.js';

function crearMockLeaflet() {
  const capasMapa = new Set();
  const mapa = {
    addLayer(l) { capasMapa.add(l); },
    removeLayer(l) { capasMapa.delete(l); },
    _capas: capasMapa,
  };

  const leaflet = {
    layerGroup() {
      const items = [];
      return {
        items,
        addTo(m) { m.addLayer(this); return this; },
        addLayer(l) { items.push(l); return this; },
        clearLayers() { items.length = 0; return this; },
      };
    },
    polyline(pts, opts) {
      return { pts, opts, on() {} };
    },
    divIcon(opts) {
      return opts;
    },
    marker(coords, opts) {
      return {
        coords,
        opts,
        popupHtml: '',
        bindPopup(html) { this.popupHtml = html; return this; },
        on() { return this; },
      };
    },
  };

  return { mapa, leaflet };
}

describe('TTTRUCKS-71 Subtarea TTTRUCKS-75 - Clasificación de severidad y renderizado reactivo en mapa', () => {
  it('expone feature flag FF_TTTRUCKS_75_SEVERIDAD_MAPA_CLIMA y bloquea si está deshabilitado', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_75.flag, 'FF_TTTRUCKS_75_SEVERIDAD_MAPA_CLIMA');
    assert.throws(
      () => clasificarSeveridadClima({ viento_kmh: 50 }, { flags: { FF_TTTRUCKS_75_SEVERIDAD_MAPA_CLIMA: false } }),
      /FF_TTTRUCKS_75_SEVERIDAD_MAPA_CLIMA.*deshabilitado/i
    );
  });

  it('clasifica correctamente VERDE, AMARILLO (niebla), NARANJA (viento 65 / niebla engelante) y ROJO (nieve/viento extremo)', () => {
    const verde = clasificarSeveridadClima({ temperatura: 18, viento_kmh: 12, precipitacion_mm: 0, prob_nieve: 0, niebla: 0 });
    assert.equal(verde.nivelAlerta, 'VERDE');
    assert.equal(verde.esAlertaActiva, false);
    assert.equal(verde.severidadMapa, 'info');

    const amarillo = clasificarSeveridadClima({ temperatura: 8, viento_kmh: 10, precipitacion_mm: 0, prob_nieve: 0, niebla: 1 });
    assert.equal(amarillo.nivelAlerta, 'AMARILLO');
    assert.equal(amarillo.severidadMapa, 'aviso');
    assert.ok(amarillo.factoresRiesgo.some((f) => /niebla/i.test(f)));

    const naranja = clasificarSeveridadClima({ temperatura: -1, viento_kmh: 20, precipitacion_mm: 0, prob_nieve: 0, niebla: 1, codigo_wmo: 48 });
    assert.equal(naranja.nivelAlerta, 'NARANJA');
    assert.equal(naranja.severidadMapa, 'peligro');
    assert.ok(naranja.factoresRiesgo.some((f) => /engelante/i.test(f)));

    const rojo = clasificarSeveridadClima({ temperatura: -3, viento_kmh: 85, precipitacion_mm: 18, prob_nieve: 80, niebla: 0 });
    assert.equal(rojo.nivelAlerta, 'ROJO');
    assert.equal(rojo.esAlertaActiva, true);
    assert.ok(rojo.recomendaciones.length >= 2);
  });

  it('clasifica una ruta completa y proyecta marcadores de alerta compatibles con RouteLayerRenderer', () => {
    const registros = [
      { id_clima: 1, id_hito: 1, hito_orden: 1, hito_poblacion: 'Murcia', hito_lat: 37.99, hito_lon: -1.13, temperatura: 19, viento_kmh: 10, precipitacion_mm: 0, prob_nieve: 0, niebla: 0 },
      { id_clima: 2, id_hito: 2, hito_orden: 2, hito_poblacion: 'Somosierra', hito_lat: 41.13, hito_lon: -3.58, temperatura: -2, viento_kmh: 82, precipitacion_mm: 10, prob_nieve: 85, niebla: 0 },
      { id_clima: 3, id_hito: 3, hito_orden: 3, hito_poblacion: 'Burgos', hito_lat: 42.34, hito_lon: -3.70, temperatura: 4, viento_kmh: 15, precipitacion_mm: 0, prob_nieve: 0, niebla: 1 },
    ];

    const res = clasificarPronosticoRuta(registros);
    assert.equal(res.resumen.nivelMaximo, 'ROJO');
    assert.equal(res.resumen.totalAlertasActivas, 2);
    assert.equal(res.resumen.conteos.ROJO, 1);
    assert.equal(res.resumen.conteos.AMARILLO, 1);
    assert.equal(res.resumen.conteos.VERDE, 1);

    const marcadoresSoloAlertas = construirMarcadoresAlertaMapa(registros);
    assert.equal(marcadoresSoloAlertas.length, 2);
    assert.equal(marcadoresSoloAlertas[0].nivelAlerta, 'ROJO');
    assert.equal(marcadoresSoloAlertas[0].severidad, 'peligro');
    assert.equal(marcadoresSoloAlertas[1].nivelAlerta, 'AMARILLO');
    assert.equal(marcadoresSoloAlertas[1].severidad, 'aviso');

    const marcadoresTodos = construirMarcadoresAlertaMapa(registros, { incluirVerdes: true });
    assert.equal(marcadoresTodos.length, 3);
  });

  it('RenderizadorAlertasClimaMapa sincroniza desde SQLite hacia RouteLayerRenderer y escapa XSS en HTML', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8'));
    db.exec(`
      INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES ('c1', 'h', 's', 'Luis', 'ROL_CONDUCTOR');
      INSERT INTO ruta (id_usuario, nombre_ruta, origen_texto, origen_lat, origen_lon, destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos, fecha_salida)
      VALUES (1, 'A-1', 'Madrid', 40.41, -3.70, 'Burgos', 42.34, -3.70, 244, 10800, '2026-12-13T08:00:00.000Z');
      INSERT INTO hito_ruta (id_ruta, orden, tipo_hito, poblacion, lat, lon, eta_estimada) VALUES
        (1, 1, 'ORIGEN', 'Madrid', 40.4168, -3.7038, '2026-12-13T08:00:00.000Z'),
        (1, 2, 'PARADA', '<script>alert(1)</script>Puerto', 41.132, -3.581, '2026-12-13T09:30:00.000Z');
      INSERT INTO clima_hito (id_hito, temperatura, viento_kmh, precipitacion_mm, prob_nieve, niebla, nivel_alerta, descripcion_tiempo) VALUES
        (1, 14, 10, 0, 0, 0, 'VERDE', 'Despejado'),
        (2, 3, 65, 16, 0, 0, 'NARANJA', 'Lluvia intensa y viento fuerte');
    `);

    const { mapa, leaflet } = crearMockLeaflet();
    const routeRenderer = new RouteLayerRenderer({ mapa, leaflet });
    const renderAlertas = new RenderizadorAlertasClimaMapa({ routeRenderer });

    const eventos = [];
    renderAlertas.suscribir((ev) => eventos.push(ev.evento));

    const estado = await renderAlertas.sincronizarDesdeBaseDatos(db, 1);
    assert.equal(estado.totalMarcadoresMapa, 1);
    assert.equal(routeRenderer.obtenerEstadoCapas().capas.alertas.total, 1);
    assert.ok(eventos.includes('alertas_clima:sincronizadas'));

    // Filtro estricto a ROJO deja 0 marcadores en el mapa
    const estadoRojo = renderAlertas.aplicarFiltroSeveridad('ROJO');
    assert.equal(estadoRojo.totalMarcadoresMapa, 0);
    assert.equal(routeRenderer.obtenerEstadoCapas().capas.alertas.total, 0);

    // Volver a AMARILLO y verificar HTML escapado contra XSS
    renderAlertas.aplicarFiltroSeveridad('AMARILLO');
    const html = renderAlertas.renderizarResumenHtml();
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;'));

    // Alternar visibilidad
    renderAlertas.alternarVisibilidad(false);
    assert.equal(routeRenderer.obtenerEstadoCapas().capas.alertas.visible, false);
  });
});
