/**
 * Pruebas unitarias e integración — TTTRUCKS-83 (Subtarea 3 de TTTRUCKS-80)
 * Notificación de proximidad de mantenimiento preventivo según odómetro de rutas completadas
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  FEATURE_FLAG_TTTRUCKS_83,
  verificarFlagAlertasMantenimiento,
  evaluarProximidadOrden,
  evaluarAlertasMantenimientoVehiculo,
  evaluarAlertasFlota,
  procesarRutaCompletadaYNotificarMantenimiento,
  GestorNotificacionesMantenimiento,
} from '../../src/taller/alertas-mantenimiento.js';
import { crearMantenimiento } from '../../src/taller/mantenimiento-crud.js';
import { crearVehiculo } from '../../src/flota/vehiculo-crud.js';
import { crearRuta } from '../../src/rutas/ruta-crud.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

async function crearEntorno() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);

  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol)
    VALUES ('admin_a83', 'h1', 's1', 'Admin Alertas', 'ROL_ADMIN');
  `);
  const [admin] = db.prepare("SELECT * FROM usuario WHERE username = 'admin_a83'").all();

  const vehiculo = await crearVehiculo(db, {
    matricula: '8300-PRV',
    marca: 'MAN',
    modelo: 'TGX 18.510',
    mma: 40000,
    km_actuales: 197800,
    id_conductor: admin.id_usuario,
  });

  return { db, admin, vehiculo };
}

describe('TTTRUCKS-80 Subtarea TTTRUCKS-83 - Notificación de Proximidad de Mantenimiento Preventivo', () => {
  it('expone feature flag FF_TTTRUCKS_83_ALERTAS_MANTENIMIENTO y clasifica correctamente OK, PROXIMO, URGENTE y VENCIDO', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_83.flag, 'FF_TTTRUCKS_83_ALERTAS_MANTENIMIENTO');
    assert.equal(verificarFlagAlertasMantenimiento({}), true);
    assert.throws(
      () => verificarFlagAlertasMantenimiento({ FF_TTTRUCKS_83_ALERTAS_MANTENIMIENTO: false }),
      /FF_TTTRUCKS_83_ALERTAS_MANTENIMIENTO/
    );

    const ordenBase = {
      id_mantenimiento: 1,
      id_vehiculo: 1,
      tipo: 'ACEITE_FILTROS',
      descripcion: 'Revisión 200.000 km',
      km_programado: 200000,
      fecha_programada: '2027-06-01',
      estado: 'PROGRAMADO',
    };

    assert.equal(evaluarProximidadOrden(ordenBase, 195000, '2026-12-15').nivel, 'OK');
    assert.equal(evaluarProximidadOrden(ordenBase, 198500, '2026-12-15').nivel, 'PROXIMO');
    assert.equal(evaluarProximidadOrden(ordenBase, 199600, '2026-12-15').nivel, 'URGENTE');
    assert.equal(evaluarProximidadOrden(ordenBase, 200300, '2026-12-15').nivel, 'VENCIDO');
    // También dispara por proximidad de fecha aunque sobren km
    assert.equal(
      evaluarProximidadOrden({ ...ordenBase, fecha_programada: '2026-12-20' }, 190000, '2026-12-15').nivel,
      'URGENTE'
    );
  });

  it('al completar una ruta incrementa el odómetro del vehículo y dispara notificaciones reactivas de proximidad', async () => {
    const { db, admin, vehiculo } = await crearEntorno();

    await crearMantenimiento(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'ACEITE_FILTROS',
      descripcion: 'Revisión integral 200.000 km',
      km_programado: 200000,
      fecha_programada: '2027-03-01',
    });

    // Vehículo en 197.800 km -> faltan 2.200 km -> inicialmente sin alerta (umbral 2.000 km)
    const antes = await evaluarAlertasMantenimientoVehiculo(db, vehiculo.id_vehiculo, {
      fechaReferenciaUtc: '2026-12-15',
    });
    assert.equal(antes.totalAlertas, 0);

    // Completar ruta Murcia-Madrid-Bilbao (~789 km) -> pasa a 198.589 km -> faltan 1.411 km -> PROXIMO (AMARILLO)
    const ruta1 = await crearRuta(db, {
      id_usuario: admin.id_usuario,
      id_vehiculo: vehiculo.id_vehiculo,
      nombre_ruta: 'Murcia - Madrid - Bilbao',
      origen_texto: 'Murcia',
      origen_lat: 37.9922,
      origen_lon: -1.1307,
      destino_texto: 'Bilbao',
      destino_lat: 43.263,
      destino_lon: -2.935,
      distancia_km: 789,
      duracion_segundos: 32100,
      fecha_salida: '2026-12-15T06:00:00.000Z',
    });

    const recibidas = [];
    const gestor = new GestorNotificacionesMantenimiento(db, {
      fechaReferenciaUtc: '2026-12-15',
    });
    gestor.suscribir((n) => recibidas.push(n));

    const res1 = await gestor.registrarRutaCompletada(ruta1.id_ruta);
    assert.equal(res1.kmAnterior, 197800);
    assert.equal(res1.kmNuevo, 198589);
    assert.equal(res1.totalNotificaciones, 1);
    assert.equal(recibidas[0].nivel, 'PROXIMO');
    assert.equal(recibidas[0].semaforo, 'AMARILLO');

    // Segunda ruta de 1.100 km -> pasa a 199.689 km -> faltan 311 km -> URGENTE (NARANJA)
    const ruta2 = await crearRuta(db, {
      id_usuario: admin.id_usuario,
      id_vehiculo: vehiculo.id_vehiculo,
      nombre_ruta: 'Bilbao - Sevilla',
      origen_texto: 'Bilbao',
      origen_lat: 43.263,
      origen_lon: -2.935,
      destino_texto: 'Sevilla',
      destino_lat: 37.3891,
      destino_lon: -5.9845,
      distancia_km: 1100,
      duracion_segundos: 42000,
      fecha_salida: '2026-12-16T06:00:00.000Z',
    });

    const res2 = await gestor.registrarRutaCompletada(ruta2.id_ruta);
    assert.equal(res2.kmNuevo, 199689);
    assert.equal(recibidas.length, 2);
    assert.equal(recibidas[1].nivel, 'URGENTE');
    assert.equal(recibidas[1].semaforo, 'NARANJA');
    assert.equal(gestor.obtenerHistorial().length, 2);
  });

  it('escanea toda la flota activa ordenando alertas por urgencia (VENCIDO -> URGENTE -> PROXIMO)', async () => {
    const { db, vehiculo } = await crearEntorno();

    const vehiculo2 = await crearVehiculo(db, {
      matricula: '8301-VNC',
      marca: 'DAF',
      modelo: 'XF 480',
      mma: 40000,
      km_actuales: 301500,
    });

    await crearMantenimiento(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'NEUMATICOS',
      descripcion: 'Rotación 199.000 km',
      km_programado: 199000,
    });
    await crearMantenimiento(db, {
      id_vehiculo: vehiculo2.id_vehiculo,
      tipo: 'FRENOS',
      descripcion: 'Cambio discos 300.000 km',
      km_programado: 300000,
    });

    const flota = await evaluarAlertasFlota(db, { fechaReferenciaUtc: '2026-12-15' });
    assert.equal(flota.vehiculosEvaluados, 2);
    assert.equal(flota.totalAlertas, 2);
    assert.equal(flota.alertas[0].nivel, 'VENCIDO');
    assert.equal(flota.alertas[0].vehiculo_matricula, '8301-VNC');
    assert.equal(flota.alertas[1].nivel, 'PROXIMO');
    assert.equal(flota.alertas[1].vehiculo_matricula, '8300-PRV');
  });
});
