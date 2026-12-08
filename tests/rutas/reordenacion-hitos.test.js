/**
 * Pruebas unitarias y de integración — TTTRUCKS-58 (Subtarea 4 de TTTRUCKS-54)
 * Reordenación dinámica de hitos (drag-and-drop, permutación por IDs, optimización NN + 2-opt),
 * recálculo automático de tramos viales (TortuosityEngine y OSRM), persistencia atómica SQLite,
 * historial undo/redo, sincronización reactiva con Leaflet y feature flag independiente.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_58,
  moverHitoEnSecuencia,
  reordenarSecuenciaPorIds,
  optimizarOrdenParadasCercano,
  recalcularTramosViales,
  aplicarReordenacionDinamica,
  GestorReordenacionHitos,
} from '../../src/rutas/reordenacion-hitos.js';
import { RouteLayerRenderer } from '../../src/mapa/route-layers.js';
import { codificarPolilinea } from '../../src/mapa/polyline-decoder.js';

function crearBaseConRutaYHitosDesordenados() {
  const db = new DatabaseSync(':memory:');
  const schemaSql = readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8');
  db.exec(schemaSql);

  // Ruta con paradas intermedias en zig-zag deliberado:
  // Murcia (1) -> Burgos (2) -> Albacete (3) -> Madrid (4) -> Bilbao (5)
  // Orden geográfico óptimo: Murcia -> Albacete -> Madrid -> Burgos -> Bilbao
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
      ('admin', 'h1', 's1', 'Admin Flota', 'ROL_ADMIN');

    INSERT INTO ruta (
      id_usuario, nombre_ruta, origen_texto, origen_lat, origen_lon,
      destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos,
      fecha_salida, fecha_llegada_estimada, estado
    ) VALUES (
      1, 'Corredor Norte Multiparada', 'Murcia', 37.9922, -1.1307,
      'Bilbao', 43.2630, -2.9350, 1400.0, 62000,
      '2026-12-08T06:00:00.000Z', '2026-12-08T23:13:20.000Z', 'PLANIFICADA'
    );

    INSERT INTO hito_ruta (id_ruta, orden, tipo_hito, poblacion, lat, lon, eta_estimada, tiempo_estancia_min) VALUES
      (1, 1, 'ORIGEN',  'Murcia',   37.9922, -1.1307, '2026-12-08T06:00:00.000Z', 0),
      (1, 2, 'PARADA',  'Burgos',   42.3439, -3.6969, '2026-12-08T13:00:00.000Z', 20),
      (1, 3, 'PARADA',  'Albacete', 38.9943, -1.8585, '2026-12-08T18:00:00.000Z', 30),
      (1, 4, 'PARADA',  'Madrid',   40.4168, -3.7038, '2026-12-08T21:00:00.000Z', 45),
      (1, 5, 'DESTINO', 'Bilbao',   43.2630, -2.9350, '2026-12-08T23:13:20.000Z', 0);
  `);

  return db;
}

function crearLeafletMock() {
  const mapa = {
    capas: new Set(),
    addLayer(c) { this.capas.add(c); return this; },
    removeLayer(c) { this.capas.delete(c); return this; },
  };
  const L = {
    layerGroup() {
      const capas = [];
      return {
        addTo(m) { m.addLayer(this); return this; },
        addLayer(c) { capas.push(c); return this; },
        clearLayers() { capas.length = 0; return this; },
        getLayers() { return capas.slice(); },
      };
    },
    polyline(latlngs, opciones) { return { latlngs, opciones, on() { return this; } }; },
    divIcon(opts) { return opts; },
    marker(latlng, opciones) {
      return { latlng, opciones, bindPopup() { return this; }, on() { return this; } };
    },
  };
  return { mapa, L };
}

describe('TTTRUCKS-54 Subtarea TTTRUCKS-58 - Reordenación dinámica de hitos y recálculo de tramos', () => {
  let db;

  beforeEach(() => {
    db = crearBaseConRutaYHitosDesordenados();
  });

  describe('Feature flag de aislamiento TTTRUCKS-58', () => {
    it('expone FF_TTTRUCKS_58_REORDENACION_HITOS y bloquea operaciones si se deshabilita', () => {
      assert.equal(FEATURE_FLAG_TTTRUCKS_58.flag, 'FF_TTTRUCKS_58_REORDENACION_HITOS');
      assert.equal(FEATURE_FLAG_TTTRUCKS_58.subtarea, 'TTTRUCKS-58');

      const hitos = [
        { id_hito: 1, lat: 37.99, lon: -1.13 },
        { id_hito: 2, lat: 40.41, lon: -3.70 },
        { id_hito: 3, lat: 43.26, lon: -2.93 },
      ];

      assert.throws(
        () => moverHitoEnSecuencia(hitos, 1, 1, { flags: { FF_TTTRUCKS_58_REORDENACION_HITOS: false } }),
        /FF_TTTRUCKS_58_REORDENACION_HITOS.*deshabilitado/i
      );
    });
  });

  describe('Primitivas puras: drag-and-drop, permutación por IDs y optimización NN + 2-opt', () => {
    it('moverHitoEnSecuencia protege origen/destino por defecto y permite mover paradas intermedias', () => {
      const hitos = db.prepare('SELECT * FROM hito_ruta WHERE id_ruta = 1 ORDER BY orden ASC').all();

      assert.throws(
        () => moverHitoEnSecuencia(hitos, 0, 2),
        /No se puede mover el origen ni el destino/i
      );

      // Mover Albacete (índice 2) a índice 1
      const movidos = moverHitoEnSecuencia(hitos, 2, 1);
      assert.deepEqual(
        movidos.map((h) => [h.orden, h.poblacion]),
        [
          [1, 'Murcia'],
          [2, 'Albacete'],
          [3, 'Burgos'],
          [4, 'Madrid'],
          [5, 'Bilbao'],
        ]
      );
    });

    it('reordenarSecuenciaPorIds valida biyección exacta de IDs y renumera secuencialmente', () => {
      const hitos = db.prepare('SELECT * FROM hito_ruta WHERE id_ruta = 1 ORDER BY orden ASC').all();

      const reordenados = reordenarSecuenciaPorIds(hitos, [1, 3, 4, 2, 5]);
      assert.deepEqual(
        reordenados.map((h) => h.poblacion),
        ['Murcia', 'Albacete', 'Madrid', 'Burgos', 'Bilbao']
      );

      assert.throws(
        () => reordenarSecuenciaPorIds(hitos, [1, 3, 3, 2, 5]),
        /duplicado/i
      );
      assert.throws(
        () => reordenarSecuenciaPorIds(hitos, [3, 1, 4, 2, 5]),
        /origen y el destino deben permanecer/i
      );
    });

    it('optimizarOrdenParadasCercano elimina el zig-zag y reduce significativamente la distancia total', () => {
      const hitos = db.prepare('SELECT * FROM hito_ruta WHERE id_ruta = 1 ORDER BY orden ASC').all();
      const opt = optimizarOrdenParadasCercano(hitos);

      assert.equal(opt.cambioRealizado, true);
      assert.deepEqual(
        opt.hitosOptimizados.map((h) => h.poblacion),
        ['Murcia', 'Albacete', 'Madrid', 'Burgos', 'Bilbao']
      );
      assert.ok(opt.ahorroGeodesicoKm > 400, `Esperado ahorro > 400 km, obtenido ${opt.ahorroGeodesicoKm}`);
      assert.ok(opt.ahorroPorcentaje > 30);
    });
  });

  describe('Persistencia transaccional SQLite, recálculo de tramos (Tortuosity/OSRM), auditoría y mapa', () => {
    it('optimiza en SQLite, persiste orden + ETAs, actualiza ruta padre y sincroniza RouteLayerRenderer', async () => {
      const { mapa, L } = crearLeafletMock();
      const routeRenderer = new RouteLayerRenderer({ mapa, leaflet: L });
      const sesionAdmin = { id_usuario: 1, username: 'admin', rol: 'ROL_ADMIN' };

      const resultado = await aplicarReordenacionDinamica(
        db,
        1,
        { tipo: 'optimizar' },
        { routeRenderer, sesion: sesionAdmin }
      );

      assert.equal(resultado.accion, 'optimizar');
      assert.deepEqual(resultado.ordenNuevoIds, [1, 3, 4, 2, 5]);
      assert.ok(resultado.deltaDistanciaKm < -400, 'Debe reflejar fuerte ahorro de km tras eliminar zig-zag');
      assert.equal(resultado.estanciaTotalMin, 95); // 30 + 45 + 20 min en paradas intermedias

      // Verificar persistencia en hito_ruta
      const hitosEnBd = db.prepare('SELECT orden, poblacion, eta_estimada FROM hito_ruta WHERE id_ruta = 1 ORDER BY orden ASC').all();
      assert.deepEqual(
        hitosEnBd.map((h) => [h.orden, h.poblacion]),
        [
          [1, 'Murcia'],
          [2, 'Albacete'],
          [3, 'Madrid'],
          [4, 'Burgos'],
          [5, 'Bilbao'],
        ]
      );
      for (let i = 1; i < hitosEnBd.length; i += 1) {
        assert.ok(new Date(hitosEnBd[i].eta_estimada) > new Date(hitosEnBd[i - 1].eta_estimada));
      }

      // Verificar actualización de la tabla ruta padre
      const rutaBd = db.prepare('SELECT distancia_km, duracion_segundos, fecha_llegada_estimada FROM ruta WHERE id_ruta = 1').get();
      assert.equal(rutaBd.distancia_km, resultado.distanciaKm);
      assert.equal(rutaBd.duracion_segundos, resultado.duracionTotalSegundos);
      assert.equal(rutaBd.fecha_llegada_estimada, hitosEnBd[4].eta_estimada);

      // Verificar sincronización con el visor Leaflet (M05)
      const estadoMapa = routeRenderer.obtenerEstadoCapas();
      assert.equal(estadoMapa.ruta.activa, true);
      assert.equal(estadoMapa.capas.hitos.total, 5);

      // Verificar auditoría
      const logs = db.prepare("SELECT accion, entidad FROM log_auditoria WHERE entidad = 'hito_ruta'").all();
      assert.equal(logs.length, 1);
      assert.equal(logs[0].accion, 'UPDATE');
    });

    it('recalcula tramos con OsrmGatewayClient tras permutación por IDs y guarda polilínea confirmada', async () => {
      const polyMock = codificarPolilinea([
        [37.9922, -1.1307],
        [38.9943, -1.8585],
        [40.4168, -3.7038],
        [42.3439, -3.6969],
        [43.263, -2.935],
      ]);

      const osrmMock = {
        async calcularRuta(puntos) {
          assert.equal(puntos.length, 5);
          return {
            distanciaKm: 795.4,
            duracionSegundos: 32400,
            geometria: polyMock,
            tramos: [
              { distance: 145000, duration: 5400, summary: 'A-30' },
              { distance: 252000, duration: 10200, summary: 'A-31, A-3' },
              { distance: 243000, duration: 9900, summary: 'A-1' },
              { distance: 155400, duration: 6900, summary: 'AP-1, AP-68' },
            ],
            latenciaMs: 88.5,
            fuente: 'osrm-vps-cloudflare-tunnel',
          };
        },
      };

      const { mapa, L } = crearLeafletMock();
      const routeRenderer = new RouteLayerRenderer({ mapa, leaflet: L });

      const res = await aplicarReordenacionDinamica(
        db,
        1,
        { tipo: 'orden_ids', ids: [1, 3, 4, 2, 5] },
        { osrmClient: osrmMock, routeRenderer }
      );

      assert.equal(res.confirmadaConOsrm, true);
      assert.equal(res.distanciaKm, 795.4);
      assert.equal(res.duracionConduccionSegundos, 32400);
      assert.equal(res.duracionTotalSegundos, 32400 + 95 * 60);
      assert.equal(res.geometriaOsrm, polyMock);
      assert.equal(routeRenderer.obtenerEstadoCapas().ruta.tipoEstilo, 'confirmada');

      const rutaBd = db.prepare('SELECT distancia_km, geometria_osrm FROM ruta WHERE id_ruta = 1').get();
      assert.equal(rutaBd.distancia_km, 795.4);
      assert.equal(rutaBd.geometria_osrm, polyMock);
    });
  });

  describe('GestorReordenacionHitos: flujo interactivo reactivo con Undo/Redo', () => {
    it('soporta mover, optimizar, deshacer, rehacer y suscripción de eventos', async () => {
      const hitos = db.prepare('SELECT * FROM hito_ruta WHERE id_ruta = 1 ORDER BY orden ASC').all();
      const gestor = new GestorReordenacionHitos({
        hitosIniciales: hitos,
        fechaSalida: '2026-12-08T06:00:00.000Z',
      });

      const eventos = [];
      const cancelar = gestor.suscribir((e) => eventos.push(e.evento));

      await gestor.mover(2, 1);
      assert.equal(gestor.obtenerEstado().puedeDeshacer, true);
      assert.equal(gestor.obtenerEstado().hitos[1].poblacion, 'Albacete');

      await gestor.optimizar();
      assert.deepEqual(
        gestor.obtenerEstado().hitos.map((h) => h.poblacion),
        ['Murcia', 'Albacete', 'Madrid', 'Burgos', 'Bilbao']
      );

      await gestor.deshacer();
      assert.equal(gestor.obtenerEstado().puedeRehacer, true);
      assert.equal(gestor.obtenerEstado().hitos[2].poblacion, 'Burgos');

      await gestor.rehacer();
      assert.deepEqual(
        gestor.obtenerEstado().hitos.map((h) => h.poblacion),
        ['Murcia', 'Albacete', 'Madrid', 'Burgos', 'Bilbao']
      );

      cancelar();
      assert.deepEqual(eventos, [
        'hito:movido',
        'hitos:optimizados',
        'reordenacion:deshecha',
        'reordenacion:rehecha',
      ]);

      // Verificar también recalcularTramosViales directo
      const rec = await recalcularTramosViales(gestor.obtenerEstado().hitos, {
        fechaSalida: '2026-12-08T06:00:00.000Z',
      });
      assert.equal(rec.tramos.length, 4);
      assert.ok(rec.distanciaKm > 700 && rec.distanciaKm < 900);
    });
  });
});
