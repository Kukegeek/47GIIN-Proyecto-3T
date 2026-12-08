/**
 * Pruebas unitarias y de integración — TTTRUCKS-57 (Subtarea 3 de TTTRUCKS-54)
 * CRUD 02 (`hito_ruta`): CREATE (coordenadas, orden, ETA), READ ordenado y para mapa,
 * UPDATE (reordenación y ajuste de estancia con propagación ETA), DELETE con recálculo
 * automático del tramo (TortuosityEngine y OSRM) + feature flag independiente.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_57,
  crearHitoRuta,
  obtenerHitoPorId,
  listarHitosPorRuta,
  obtenerHitosParaMapa,
  actualizarHitoRuta,
  eliminarHitoRuta,
  crearHitoRutaAuditado,
  actualizarHitoRutaAuditado,
  eliminarHitoRutaAuditado,
} from '../../src/rutas/hito-ruta-crud.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';

function crearBaseConRuta() {
  const db = new DatabaseSync(':memory:');
  const schemaSql = readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8');
  db.exec(schemaSql);

  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
      ('admin', 'h1', 's1', 'Admin', 'ROL_ADMIN'),
      ('chofer1', 'h2', 's2', 'Carlos', 'ROL_CONDUCTOR');

    INSERT INTO ruta (
      id_usuario, nombre_ruta, origen_texto, origen_lat, origen_lon,
      destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos,
      fecha_salida, fecha_llegada_estimada, estado
    ) VALUES (
      1, 'Murcia - Bilbao', 'Murcia', 37.9922, -1.1307,
      'Bilbao', 43.2630, -2.9350, 788.75, 31800,
      '2026-12-08T08:00:00.000Z', '2026-12-08T16:50:00.000Z', 'PLANIFICADA'
    );
  `);

  return db;
}

describe('TTTRUCKS-54 Subtarea TTTRUCKS-57 - CRUD 02 Entidad hito_ruta', () => {
  let db;

  beforeEach(async () => {
    db = crearBaseConRuta();
    await inicializarMatrizPermisos(db);
  });

  describe('Feature flag de aislamiento TTTRUCKS-57', () => {
    it('expone FF_TTTRUCKS_57_CRUD_HITO_RUTA y bloquea ejecución cuando está deshabilitado', async () => {
      assert.equal(FEATURE_FLAG_TTTRUCKS_57.flag, 'FF_TTTRUCKS_57_CRUD_HITO_RUTA');
      assert.equal(FEATURE_FLAG_TTTRUCKS_57.subtarea, 'TTTRUCKS-57');

      await assert.rejects(
        () => listarHitosPorRuta(db, 1, { flags: { FF_TTTRUCKS_57_CRUD_HITO_RUTA: false } }),
        /FF_TTTRUCKS_57_CRUD_HITO_RUTA.*deshabilitado/i
      );
    });
  });

  describe('CREATE y READ: Inserción secuencial, inserción intermedia con desplazamiento y lectura para mapa', () => {
    it('inserta hitos con orden automático, inserta parada intermedia desplazando orden y formatea para Leaflet', async () => {
      const hOrigen = await crearHitoRuta(db, {
        id_ruta: 1,
        tipo_hito: 'ORIGEN',
        poblacion: 'Murcia',
        lat: 37.9922,
        lon: -1.1307,
        eta_estimada: '2026-12-08T08:00:00.000Z',
      });
      const hDestino = await crearHitoRuta(db, {
        id_ruta: 1,
        tipo_hito: 'DESTINO',
        poblacion: 'Bilbao',
        lat: 43.263,
        lon: -2.935,
        eta_estimada: '2026-12-08T16:50:00.000Z',
      });

      assert.equal(hOrigen.orden, 1);
      assert.equal(hDestino.orden, 2);

      // Insertar parada intermedia en orden 2 -> Bilbao debe desplazarse a orden 3
      const hMadrid = await crearHitoRuta(db, {
        id_ruta: 1,
        orden: 2,
        tipo_hito: 'DESCANSO',
        poblacion: 'Madrid',
        lat: 40.4168,
        lon: -3.7038,
        tiempo_estancia_min: 45,
        comentarios: 'Descanso reglamentario CE 561/2006',
      });

      assert.equal(hMadrid.orden, 2);
      assert.equal(hMadrid.tiempo_estancia_min, 45);
      assert.ok(hMadrid.eta_estimada);

      const lista = await listarHitosPorRuta(db, 1);
      assert.deepEqual(
        lista.map((h) => [h.orden, h.poblacion]),
        [
          [1, 'Murcia'],
          [2, 'Madrid'],
          [3, 'Bilbao'],
        ]
      );

      // Lectura proyectada lista para RouteLayerRenderer
      const paraMapa = await obtenerHitosParaMapa(db, 1);
      assert.equal(paraMapa.length, 3);
      assert.equal(paraMapa[0].rol, 'origen');
      assert.equal(paraMapa[1].rol, 'hito');
      assert.equal(paraMapa[2].rol, 'destino');
      assert.equal(paraMapa[1].titulo, 'Madrid');
    });

    it('rechaza ruta inexistente o coordenadas fuera de rango WGS-84', async () => {
      await assert.rejects(
        () => crearHitoRuta(db, { id_ruta: 999, lat: 40, lon: -3 }),
        /No existe la ruta/i
      );
      await assert.rejects(
        () => crearHitoRuta(db, { id_ruta: 1, lat: 95, lon: -3 }),
        /latitud/i
      );
    });
  });

  describe('UPDATE: Reordenación de paradas y ajuste de estancia con propagación de ETAs', () => {
    it('ajusta tiempo_estancia_min propagando la nueva ETA a los hitos posteriores y a la ruta padre', async () => {
      await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'ORIGEN', poblacion: 'Murcia', lat: 37.9922, lon: -1.1307, eta_estimada: '2026-12-08T08:00:00.000Z' });
      const hAlbacete = await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'PARADA', poblacion: 'Albacete', lat: 38.9943, lon: -1.8585, tiempo_estancia_min: 15 });
      const hMadrid = await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'DESCANSO', poblacion: 'Madrid', lat: 40.4168, lon: -3.7038, tiempo_estancia_min: 30 });
      await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'DESTINO', poblacion: 'Bilbao', lat: 43.263, lon: -2.935 }, { recalcularTramo: true });

      const antes = await listarHitosPorRuta(db, 1);
      const etaBilbaoAntesMs = new Date(antes[3].eta_estimada).getTime();

      // Aumentar estancia en Albacete de 15 min a 75 min (+60 min)
      await actualizarHitoRuta(db, hAlbacete.id_hito, { tiempo_estancia_min: 75 });

      const despues = await listarHitosPorRuta(db, 1);
      const etaBilbaoDespuesMs = new Date(despues[3].eta_estimada).getTime();
      assert.equal(etaBilbaoDespuesMs - etaBilbaoAntesMs, 60 * 60 * 1000);

      // Reordenar parada: mover Madrid (orden 3) a orden 2
      await actualizarHitoRuta(db, hMadrid.id_hito, { orden: 2 });
      const reordenados = await listarHitosPorRuta(db, 1);
      assert.deepEqual(
        reordenados.map((h) => [h.orden, h.poblacion]),
        [
          [1, 'Murcia'],
          [2, 'Madrid'],
          [3, 'Albacete'],
          [4, 'Bilbao'],
        ]
      );
    });
  });

  describe('DELETE: Eliminación de hito con compactación y recálculo automático del tramo', () => {
    it('elimina una parada intermedia, compacta el orden y recalcula tramo directo con TortuosityEngine', async () => {
      await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'ORIGEN', poblacion: 'Murcia', lat: 37.9922, lon: -1.1307, eta_estimada: '2026-12-08T08:00:00.000Z' });
      // Parada con desvío grande hacia Sevilla
      const hSevilla = await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'PARADA', poblacion: 'Sevilla', lat: 37.3891, lon: -5.9845, tiempo_estancia_min: 60 });
      await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'DESTINO', poblacion: 'Bilbao', lat: 43.263, lon: -2.935 }, { recalcularTramo: true });

      const rutaConDesvio = db.prepare('SELECT distancia_km, duracion_segundos FROM ruta WHERE id_ruta = 1').get();
      assert.ok(rutaConDesvio.distancia_km > 1100);

      // Eliminar Sevilla -> debe recalcular el tramo directo Murcia -> Bilbao (~740 km)
      const resDelete = await eliminarHitoRuta(db, hSevilla.id_hito);
      assert.equal(resDelete.eliminado, true);
      assert.equal(resDelete.hitosRestantes.length, 2);
      assert.deepEqual(
        resDelete.hitosRestantes.map((h) => [h.orden, h.poblacion]),
        [
          [1, 'Murcia'],
          [2, 'Bilbao'],
        ]
      );
      assert.equal(resDelete.recalculo.recalculado, true);
      assert.ok(resDelete.recalculo.distanciaKm < rutaConDesvio.distancia_km);

      const rutaDirecta = db.prepare('SELECT distancia_km, fecha_llegada_estimada FROM ruta WHERE id_ruta = 1').get();
      assert.equal(rutaDirecta.distancia_km, resDelete.recalculo.distanciaKm);
      assert.equal(rutaDirecta.fecha_llegada_estimada, resDelete.hitosRestantes[1].eta_estimada);
      assert.equal(await obtenerHitoPorId(db, hSevilla.id_hito), null);
    });

    it('soporta recálculo automático con OsrmGatewayClient tras eliminar un hito', async () => {
      await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'ORIGEN', poblacion: 'Murcia', lat: 37.9922, lon: -1.1307 });
      const hIntermedio = await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'PARADA', poblacion: 'Teruel', lat: 40.3456, lon: -1.1065 });
      await crearHitoRuta(db, { id_ruta: 1, tipo_hito: 'DESTINO', poblacion: 'Bilbao', lat: 43.263, lon: -2.935 });

      const osrmMock = {
        async calcularRuta(puntos) {
          assert.equal(puntos.length, 2);
          return {
            distanciaKm: 780.8,
            duracionSegundos: 31680,
            geometria: 'poly_directa_osrm',
            tramos: [{ distance: 780800, duration: 31680 }],
            fuente: 'osrm-vps-cloudflare-tunnel',
          };
        },
      };

      const res = await eliminarHitoRuta(db, hIntermedio.id_hito, { osrmClient: osrmMock });
      assert.equal(res.recalculo.fuente, 'osrm-vps-cloudflare-tunnel');
      assert.equal(res.recalculo.distanciaKm, 780.8);
      assert.equal(res.recalculo.geometriaOsrm, 'poly_directa_osrm');

      const rutaAct = db.prepare('SELECT distancia_km, geometria_osrm FROM ruta WHERE id_ruta = 1').get();
      assert.equal(rutaAct.distancia_km, 780.8);
      assert.equal(rutaAct.geometria_osrm, 'poly_directa_osrm');
    });
  });

  describe('RBAC y Auditoría CRUD 02', () => {
    it('restringe mutaciones de hitos a roles con permiso rutas y registra log_auditoria', async () => {
      const admin = { id_usuario: 1, username: 'admin', rol: 'ROL_ADMIN' };
      const conductor = { id_usuario: 2, username: 'chofer1', rol: 'ROL_CONDUCTOR' };

      await assert.rejects(
        () => crearHitoRutaAuditado(db, conductor, { id_ruta: 1, poblacion: 'Madrid', lat: 40.41, lon: -3.7 }),
        (err) => err.status === 403
      );

      const h = await crearHitoRutaAuditado(db, admin, { id_ruta: 1, poblacion: 'Madrid', lat: 40.41, lon: -3.7 });
      await actualizarHitoRutaAuditado(db, admin, h.id_hito, { comentarios: 'Actualizado' }, { recalcularTramo: false });
      await eliminarHitoRutaAuditado(db, admin, h.id_hito, { recalcularTramo: false });

      const logs = db.prepare("SELECT accion FROM log_auditoria WHERE entidad = 'hito_ruta' ORDER BY id_log ASC").all();
      assert.deepEqual(
        logs.map((l) => l.accion),
        ['INSERT', 'UPDATE', 'DELETE']
      );
    });
  });
});
