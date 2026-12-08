/**
 * Pruebas unitarias y de integración — TTTRUCKS-56 (Subtarea 2 de TTTRUCKS-54)
 * CRUD 01 (`ruta`): CREATE, READ filtrado, UPDATE (estado, vehículo, observaciones),
 * DELETE (baja lógica y borrado en cascada con hitos) + RBAC/Auditoría y feature flag.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_56,
  ESTADOS_RUTA,
  MODOS_ELIMINACION_RUTA,
  crearRuta,
  crearRutaDesdePlanificacion,
  obtenerRutaPorId,
  listarRutas,
  actualizarRuta,
  bajaLogicaRuta,
  reactivarRuta,
  eliminarRutaCascada,
  eliminarRuta,
  crearRutaAuditada,
  actualizarRutaAuditada,
  eliminarRutaAuditada,
} from '../../src/rutas/ruta-crud.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';

function crearBasePrueba() {
  const db = new DatabaseSync(':memory:');
  const schemaSql = readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8');
  db.exec(schemaSql);

  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
      ('admin', 'h1', 's1', 'Admin Flota', 'ROL_ADMIN'),
      ('chofer1', 'h2', 's2', 'Carlos Gómez', 'ROL_CONDUCTOR'),
      ('chofer2', 'h3', 's3', 'Lucía Pérez', 'ROL_CONDUCTOR');

    INSERT INTO vehiculo (matricula, marca, modelo, mma, id_conductor) VALUES
      ('1234-BCD', 'Volvo', 'FH 500', 40.0, 2),
      ('5678-FGH', 'Scania', 'R 450', 40.0, 3);

    INSERT INTO remolque (matricula, tipo_caja, num_ejes, carga_max, id_vehiculo) VALUES
      ('R-9001-BBB', 'FRIGORIFICO', 3, 24.0, 1);
  `);

  return db;
}

describe('TTTRUCKS-54 Subtarea TTTRUCKS-56 - CRUD 01 Entidad ruta', () => {
  let db;

  beforeEach(async () => {
    db = crearBasePrueba();
    await inicializarMatrizPermisos(db);
  });

  describe('Feature flag de aislamiento TTTRUCKS-56', () => {
    it('expone metadatos del flag FF_TTTRUCKS_56_CRUD_RUTA y bloquea ejecución si se deshabilita', async () => {
      assert.equal(FEATURE_FLAG_TTTRUCKS_56.flag, 'FF_TTTRUCKS_56_CRUD_RUTA');
      assert.equal(FEATURE_FLAG_TTTRUCKS_56.subtarea, 'TTTRUCKS-56');

      await assert.rejects(
        () => listarRutas(db, { flags: { FF_TTTRUCKS_56_CRUD_RUTA: false } }),
        /FF_TTTRUCKS_56_CRUD_RUTA.*deshabilitado/i
      );
    });
  });

  describe('CREATE: Alta de ruta con origen, destino, distancia, duración y geometría', () => {
    it('inserta ruta completa con cálculo automático de llegada estimada y hitos opcionales', async () => {
      const ruta = await crearRuta(db, {
        id_usuario: 1,
        id_vehiculo: 1,
        id_remolque: 1,
        nombre_ruta: 'Corredor Murcia - Bilbao',
        origen_texto: '30001 Murcia',
        origen_cp: '30001',
        origen_lat: 37.9922,
        origen_lon: -1.1307,
        destino_texto: '48001 Bilbao',
        destino_cp: '48001',
        destino_lat: 43.263,
        destino_lon: -2.935,
        distancia_km: 788.75,
        duracion_segundos: 31800,
        geometria_osrm: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
        fecha_salida: '2026-12-08T08:00:00.000Z',
        observaciones: 'Carga refrigerada +4°C',
        hitos: [
          { orden: 1, tipo_hito: 'ORIGEN', poblacion: 'Murcia', lat: 37.9922, lon: -1.1307, eta_estimada: '2026-12-08T08:00:00.000Z' },
          { orden: 2, tipo_hito: 'DESTINO', poblacion: 'Bilbao', lat: 43.263, lon: -2.935, eta_estimada: '2026-12-08T16:50:00.000Z' },
        ],
      });

      assert.ok(ruta.id_ruta > 0);
      assert.equal(ruta.nombre_ruta, 'Corredor Murcia - Bilbao');
      assert.equal(ruta.distancia_km, 788.75);
      assert.equal(ruta.duracion_segundos, 31800);
      assert.equal(ruta.geometria_osrm, '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
      assert.equal(ruta.observaciones, 'Carga refrigerada +4°C');
      assert.equal(ruta.estado, 'PLANIFICADA');
      assert.equal(ruta.fecha_llegada_estimada, '2026-12-08T16:50:00.000Z');
      assert.equal(ruta.hitos.length, 2);
    });

    it('crea ruta directamente a partir de una planificación híbrida de TTTRUCKS-55', async () => {
      const planMock = {
        origen: { etiqueta: '30001 Murcia', poblacion: 'Murcia', cp: '30001', lat: 37.99, lon: -1.13 },
        destino: { etiqueta: '28001 Madrid', poblacion: 'Madrid', cp: '28001', lat: 40.41, lon: -3.70 },
        distanciaKm: 397.3,
        duracionSegundos: 16080,
        geometriaOsrm: 'poly_osrm_real',
        fechaSalida: '2026-12-08T07:00:00.000Z',
        fechaLlegadaEstimada: '2026-12-08T11:28:00.000Z',
        hitos: [],
      };

      const ruta = await crearRutaDesdePlanificacion(db, planMock, {
        id_usuario: 1,
        id_vehiculo: 1,
        observaciones: 'Confirmada por VPS OSRM',
      });
      assert.equal(ruta.nombre_ruta, 'Murcia - Madrid');
      assert.equal(ruta.geometria_osrm, 'poly_osrm_real');
      assert.equal(ruta.observaciones, 'Confirmada por VPS OSRM');
    });

    it('valida obligatoriedad de campos y rangos numéricos', async () => {
      await assert.rejects(
        () => crearRuta(db, { id_usuario: 1, nombre_ruta: '' }),
        /nombre_ruta es obligatorio/i
      );
      await assert.rejects(
        () =>
          crearRuta(db, {
            id_usuario: 1,
            nombre_ruta: 'Invalida',
            origen_texto: 'A',
            origen_lat: 40,
            origen_lon: -3,
            destino_texto: 'B',
            destino_lat: 41,
            destino_lon: -2,
            distancia_km: -5,
            duracion_segundos: 100,
            fecha_salida: '2026-12-08T08:00:00Z',
          }),
        /distancia_km/i
      );
    });
  });

  describe('READ: Consulta individual y listado filtrado por fecha, vehículo y conductor', () => {
    beforeEach(async () => {
      await crearRuta(db, {
        id_usuario: 2,
        id_vehiculo: 1,
        nombre_ruta: 'Murcia - Madrid',
        origen_texto: 'Murcia',
        origen_cp: '30001',
        origen_lat: 37.99,
        origen_lon: -1.13,
        destino_texto: 'Madrid',
        destino_cp: '28001',
        destino_lat: 40.41,
        destino_lon: -3.70,
        distancia_km: 397.3,
        duracion_segundos: 16080,
        fecha_salida: '2026-12-08T08:00:00.000Z',
        estado: 'PLANIFICADA',
      });

      await crearRuta(db, {
        id_usuario: 1,
        id_vehiculo: 2, // asignado a chofer2 (id_usuario = 3)
        nombre_ruta: 'Valencia - Zaragoza',
        origen_texto: 'Valencia',
        origen_cp: '46001',
        origen_lat: 39.47,
        origen_lon: -0.37,
        destino_texto: 'Zaragoza',
        destino_cp: '50001',
        destino_lat: 41.65,
        destino_lon: -0.88,
        distancia_km: 310.5,
        duracion_segundos: 12900,
        fecha_salida: '2026-12-10T06:30:00.000Z',
        estado: 'EN_CURSO',
      });
    });

    it('filtra por fecha exacta, rango fechaDesde/fechaHasta, vehículo, conductor y búsqueda textual', async () => {
      const porDia = await listarRutas(db, { fecha: '2026-12-08' });
      assert.equal(porDia.length, 1);
      assert.equal(porDia[0].nombre_ruta, 'Murcia - Madrid');

      const porRango = await listarRutas(db, {
        fechaDesde: '2026-12-09T00:00:00.000Z',
        fechaHasta: '2026-12-11T00:00:00.000Z',
      });
      assert.equal(porRango.length, 1);
      assert.equal(porRango[0].nombre_ruta, 'Valencia - Zaragoza');

      const porVehiculo = await listarRutas(db, { id_vehiculo: 1 });
      assert.equal(porVehiculo.length, 1);
      assert.equal(porVehiculo[0].vehiculo_matricula, '1234-BCD');

      // Filtro por conductor 3 debe encontrar la ruta asignada al vehículo 2 aunque la creó admin (id_usuario=1)
      const porConductor = await listarRutas(db, { id_conductor: 3 });
      assert.equal(porConductor.length, 1);
      assert.equal(porConductor[0].nombre_ruta, 'Valencia - Zaragoza');

      const porTexto = await listarRutas(db, { busqueda: '46001' });
      assert.equal(porTexto.length, 1);
      assert.equal(porTexto[0].origen_texto, 'Valencia');
    });
  });

  describe('UPDATE: Cambio de estado, vehículo y observaciones', () => {
    it('actualiza estado, reasigna vehículo y modifica observaciones validando estados permitidos', async () => {
      const creada = await crearRuta(db, {
        id_usuario: 1,
        id_vehiculo: 1,
        nombre_ruta: 'Sevilla - Madrid',
        origen_texto: 'Sevilla',
        origen_lat: 37.38,
        origen_lon: -5.98,
        destino_texto: 'Madrid',
        destino_lat: 40.41,
        destino_lon: -3.70,
        distancia_km: 512.7,
        duracion_segundos: 21420,
        fecha_salida: '2026-12-08T09:00:00.000Z',
      });

      const actualizada = await actualizarRuta(db, creada.id_ruta, {
        estado: 'EN_CURSO',
        id_vehiculo: 2,
        observaciones: 'Reasignada por revisión preventiva en Volvo FH',
      });

      assert.equal(actualizada.estado, 'EN_CURSO');
      assert.equal(actualizada.id_vehiculo, 2);
      assert.equal(actualizada.vehiculo_matricula, '5678-FGH');
      assert.equal(actualizada.observaciones, 'Reasignada por revisión preventiva en Volvo FH');
      assert.ok(ESTADOS_RUTA.includes(actualizada.estado));

      await assert.rejects(
        () => actualizarRuta(db, creada.id_ruta, { estado: 'ESTADO_INEXISTENTE' }),
        /Estado de ruta inválido/i
      );
    });
  });

  describe('DELETE: Baja lógica y borrado en cascada con hitos', () => {
    it('aplica baja lógica preservando hitos e historial y permite reactivación', async () => {
      const ruta = await crearRuta(db, {
        id_usuario: 1,
        nombre_ruta: 'Ruta Baja Lógica',
        origen_texto: 'Murcia',
        origen_lat: 37.99,
        origen_lon: -1.13,
        destino_texto: 'Alicante',
        destino_lat: 38.34,
        destino_lon: -0.49,
        distancia_km: 82.0,
        duracion_segundos: 3600,
        fecha_salida: '2026-12-08T10:00:00.000Z',
        hitos: [
          { orden: 1, tipo_hito: 'ORIGEN', poblacion: 'Murcia', lat: 37.99, lon: -1.13, eta_estimada: '2026-12-08T10:00:00.000Z' },
        ],
      });

      const resBaja = await eliminarRuta(db, ruta.id_ruta, { modo: MODOS_ELIMINACION_RUTA.LOGICA });
      assert.equal(resBaja.eliminada, true);
      assert.equal(resBaja.ruta.activo, 0);
      assert.equal(resBaja.ruta.estado, 'CANCELADA');

      // No aparece en listado activo, pero sigue en BD con sus hitos
      assert.equal((await listarRutas(db)).length, 0);
      assert.equal((await listarRutas(db, { soloActivas: false })).length, 1);
      const conHitos = await obtenerRutaPorId(db, ruta.id_ruta, { incluirHitos: true });
      assert.equal(conHitos.hitos.length, 1);

      const reactivada = await reactivarRuta(db, ruta.id_ruta);
      assert.equal(reactivada.activo, 1);
      assert.equal(reactivada.estado, 'PLANIFICADA');
    });

    it('ejecuta borrado físico en cascada eliminando automáticamente los hitos hijos (ON DELETE CASCADE)', async () => {
      const ruta = await crearRuta(db, {
        id_usuario: 1,
        nombre_ruta: 'Ruta Cascada',
        origen_texto: 'Madrid',
        origen_lat: 40.41,
        origen_lon: -3.70,
        destino_texto: 'Barcelona',
        destino_lat: 41.38,
        destino_lon: 2.17,
        distancia_km: 609.4,
        duracion_segundos: 24780,
        fecha_salida: '2026-12-08T06:00:00.000Z',
        hitos: [
          { orden: 1, tipo_hito: 'ORIGEN', poblacion: 'Madrid', lat: 40.41, lon: -3.70, eta_estimada: '2026-12-08T06:00:00.000Z' },
          { orden: 2, tipo_hito: 'PARADA', poblacion: 'Zaragoza', lat: 41.65, lon: -0.88, eta_estimada: '2026-12-08T09:30:00.000Z' },
          { orden: 3, tipo_hito: 'DESTINO', poblacion: 'Barcelona', lat: 41.38, lon: 2.17, eta_estimada: '2026-12-08T12:53:00.000Z' },
        ],
      });

      const res = await eliminarRutaCascada(db, ruta.id_ruta);
      assert.equal(res.eliminada, true);
      assert.equal(res.hitosEliminados, 3);
      assert.equal(await obtenerRutaPorId(db, ruta.id_ruta), null);

      const hitosRestantes = db
        .prepare('SELECT COUNT(*) AS total FROM hito_ruta WHERE id_ruta = ?')
        .get(ruta.id_ruta);
      assert.equal(hitosRestantes.total, 0);
    });
  });

  describe('RBAC y Trazabilidad en log_auditoria', () => {
    it('bloquea a ROL_CONDUCTOR crear/modificar/eliminar rutas y audita mutaciones de ROL_ADMIN', async () => {
      const sesionAdmin = { id_usuario: 1, username: 'admin', rol: 'ROL_ADMIN' };
      const sesionConductor = { id_usuario: 2, username: 'chofer1', rol: 'ROL_CONDUCTOR' };

      const payload = {
        nombre_ruta: 'Auditada',
        origen_texto: 'Murcia',
        origen_lat: 37.99,
        origen_lon: -1.13,
        destino_texto: 'Valencia',
        destino_lat: 39.47,
        destino_lon: -0.37,
        distancia_km: 240,
        duracion_segundos: 10800,
        fecha_salida: '2026-12-08T08:00:00.000Z',
      };

      await assert.rejects(
        () => crearRutaAuditada(db, sesionConductor, payload),
        (err) => err.status === 403
      );

      const creada = await crearRutaAuditada(db, sesionAdmin, payload);
      await actualizarRutaAuditada(db, sesionAdmin, creada.id_ruta, {
        estado: 'COMPLETADA',
        observaciones: 'Entregada sin incidencias',
      });
      await eliminarRutaAuditada(db, sesionAdmin, creada.id_ruta, { modo: 'cascada' });

      const logs = db.prepare("SELECT accion, entidad FROM log_auditoria WHERE entidad = 'ruta' ORDER BY id_log ASC").all();
      assert.deepEqual(
        logs.map((l) => l.accion),
        ['INSERT', 'UPDATE', 'DELETE']
      );
    });
  });
});
