/**
 * Batería de Pruebas Transaccionales de las 15 Entidades CRUD en SQLite — TTTRUCKS-98 (Subtarea 1 de TTTRUCKS-97)
 * Verifica secuencialmente CREATE, READ, UPDATE y DELETE (lógico, en cascada e inmutabilidad)
 * junto con integridad referencial (`PRAGMA foreign_keys = ON`) sobre las 15 tablas de `sql/schema.sql`:
 *   1. organizacion (CRUD 14)   2. rol_permiso (CRUD 12)   3. usuario (CRUD 11)
 *   4. log_auditoria (CRUD 13)  5. vehiculo (CRUD 06)      6. remolque (CRUD 07)
 *   7. documento (CRUD 08)      8. mantenimiento (CRUD 09) 9. ruta (CRUD 01)
 *  10. hito_ruta (CRUD 02)     11. clima_hito (CRUD 03)   12. estacion_serv (CRUD 04)
 *  13. repostaje (CRUD 05)     14. reg_tacografo (CRUD 10)15. reporte (CRUD 15)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { crearOrganizacion, obtenerOrganizacionActiva, actualizarOrganizacion, bajaLogicaOrganizacion } from '../../src/organizacion/organizacion.js';
import { inicializarMatrizPermisos, actualizarPermiso, obtenerPermiso, revocarPermisoModulo } from '../../src/auth/permisos.js';
import { crearUsuario, obtenerUsuarioPorId, actualizarUsuario, bajaLogicaUsuario } from '../../src/auth/usuarios.js';
import { InterceptorAuditoria } from '../../src/audit/interceptor.js';
import { crearVehiculo, obtenerVehiculoPorId, actualizarVehiculo, bajaLogicaVehiculo } from '../../src/flota/vehiculo-crud.js';
import { crearRemolque, obtenerRemolquePorId, actualizarRemolque, desactivarRemolque } from '../../src/flota/remolque-crud.js';
import { crearDocumento, obtenerDocumentoPorId, actualizarDocumento, archivarDocumento } from '../../src/documentacion/documento-crud.js';
import { crearMantenimiento, obtenerMantenimientoPorId, actualizarMantenimiento, eliminarMantenimiento } from '../../src/taller/mantenimiento-crud.js';
import { crearRuta, obtenerRutaPorId, actualizarRuta, eliminarRuta } from '../../src/rutas/ruta-crud.js';
import { crearHitoRuta, listarHitosPorRuta, actualizarHitoRuta, eliminarHitoRuta } from '../../src/rutas/hito-ruta-crud.js';
import { crearClimaHito, listarClimaPorRuta, actualizarSeveridadClima, purgarClimaHito } from '../../src/clima/clima-hito-crud.js';
import { crearEstacionServicio, obtenerEstacionPorId, actualizarTarifasEstacion, eliminarEstacionServicio } from '../../src/combustible/estacion-serv-crud.js';
import { crearRepostaje, obtenerRepostajePorId, actualizarRepostaje, anularRepostaje } from '../../src/combustible/repostaje-crud.js';
import { crearRegistroTacografo, listarRegistrosTacografo, regularizarRegistroTacografo, eliminarSimulacionesTacografo } from '../../src/tacografo/reg-tacografo-crud.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

function crearDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  return db;
}

describe('TTTRUCKS-97 Subtarea TTTRUCKS-98 — Batería transaccional de las 15 entidades CRUD en SQLite', () => {
  it('ejecuta CREATE, READ, UPDATE y DELETE secuencialmente sobre las 15 entidades del esquema 3FN', async () => {
    const db = crearDb();
    const fkOn = db.prepare('PRAGMA foreign_keys;').get();
    assert.equal(fkOn.foreign_keys, 1);

    // 1. organizacion (CRUD 14)
    const org = await crearOrganizacion(db, {
      cif: 'B12345674',
      razon_social: 'Transportes 3T S.L.',
      direccion: 'Av. Logística 1',
      cp: '30001',
      ciudad: 'Murcia',
      provincia: 'Murcia',
      email: 'ops@3t.es',
    });
    assert.ok(org.id_organizacion > 0);
    assert.equal((await obtenerOrganizacionActiva(db)).cif, 'B12345674');
    const orgUpd = await actualizarOrganizacion(db, org.id_organizacion, { telefono: '968000111' });
    assert.equal(orgUpd.telefono, '968000111');

    // 2. rol_permiso (CRUD 12)
    await inicializarMatrizPermisos(db);
    await actualizarPermiso(db, 'ROL_CONDUCTOR', 'flota', { puede_actualizar: 1 });
    assert.equal((await obtenerPermiso(db, 'ROL_CONDUCTOR', 'flota')).puede_actualizar, 1);
    await revocarPermisoModulo(db, 'ROL_CONDUCTOR', 'flota');
    assert.equal(await obtenerPermiso(db, 'ROL_CONDUCTOR', 'flota'), null);

    // 3. usuario (CRUD 11)
    const usr = await crearUsuario(db, {
      username: 'chofer_crud15',
      password: 'Password#2026!',
      nombre: 'Pedro',
      apellidos: 'Gómez',
      email: 'pedro.crud15@3t.es',
      rol: 'ROL_CONDUCTOR',
    });
    assert.equal((await obtenerUsuarioPorId(db, usr.id_usuario)).username, 'chofer_crud15');
    await actualizarUsuario(db, usr.id_usuario, { nombre: 'Pedro José' });
    assert.equal((await obtenerUsuarioPorId(db, usr.id_usuario)).nombre, 'Pedro José');

    // 4. log_auditoria (CRUD 13 — append-only inmutable)
    await InterceptorAuditoria.registrar(
      db,
      { accion: 'INSERT', entidad: 'usuario', id_registro: usr.id_usuario, valor_anterior: null, valor_nuevo: { ok: true } },
      { id_usuario: usr.id_usuario, username: usr.username, rol: usr.rol }
    );
    const logs = db.prepare('SELECT * FROM log_auditoria;').all();
    assert.ok(logs.length >= 1);
    assert.throws(
      () => db.exec(`UPDATE log_auditoria SET accion = 'FAKE' WHERE id_log = ${logs[0].id_log};`),
      /inmutable/i
    );
    assert.throws(
      () => db.exec(`DELETE FROM log_auditoria WHERE id_log = ${logs[0].id_log};`),
      /inmutable/i
    );

    // 5. vehiculo (CRUD 06)
    const veh = await crearVehiculo(db, {
      matricula: '4821-MCD',
      marca: 'Volvo',
      modelo: 'FH16',
      mma: 40000,
      consumo_medio: 31.0,
      km_actuales: 100000,
      id_conductor: usr.id_usuario,
    });
    assert.equal((await obtenerVehiculoPorId(db, veh.id_vehiculo)).matricula, '4821-MCD');
    await actualizarVehiculo(db, veh.id_vehiculo, { km_actuales: 101500 });
    assert.equal((await obtenerVehiculoPorId(db, veh.id_vehiculo)).km_actuales, 101500);

    // 6. remolque (CRUD 07)
    const rem = await crearRemolque(db, {
      matricula: 'R-4821-BCD',
      tipo_caja: 'FRIGORIFICO',
      num_ejes: 3,
      carga_max: 24500,
      id_vehiculo: veh.id_vehiculo,
    });
    assert.equal((await obtenerRemolquePorId(db, rem.id_remolque)).tipo_caja, 'FRIGORIFICO');
    await actualizarRemolque(db, rem.id_remolque, { carga_max: 25000 });
    assert.equal((await obtenerRemolquePorId(db, rem.id_remolque)).carga_max, 25000);

    // 7. documento (CRUD 08)
    const doc = await crearDocumento(db, {
      id_vehiculo: veh.id_vehiculo,
      tipo_documento: 'ITV',
      numero_poliza_o_doc: 'ITV-2026-001',
      fecha_emision: '2026-01-10',
      fecha_vencimiento: '2027-01-10',
      coste: 85.5,
    });
    assert.equal((await obtenerDocumentoPorId(db, doc.id_documento)).tipo_documento, 'ITV');
    await actualizarDocumento(db, doc.id_documento, { coste: 90.0 });
    assert.equal((await obtenerDocumentoPorId(db, doc.id_documento)).coste, 90.0);

    // 8. mantenimiento (CRUD 09)
    const mant = await crearMantenimiento(db, {
      id_vehiculo: veh.id_vehiculo,
      tipo: 'PREVENTIVO',
      descripcion: 'Revisión 120.000 km',
      km_programado: 120000,
      fecha_programada: '2027-02-01',
    });
    assert.equal((await obtenerMantenimientoPorId(db, mant.id_mantenimiento)).estado, 'PROGRAMADO');
    await actualizarMantenimiento(db, mant.id_mantenimiento, { descripcion: 'Revisión 120.000 km + filtros' });

    // 9. ruta (CRUD 01)
    const ruta = await crearRuta(db, {
      id_usuario: usr.id_usuario,
      id_vehiculo: veh.id_vehiculo,
      id_remolque: rem.id_remolque,
      nombre_ruta: 'Murcia -> Bilbao',
      origen_texto: 'Murcia',
      origen_lat: 37.9922,
      origen_lon: -1.1307,
      destino_texto: 'Bilbao',
      destino_lat: 43.2630,
      destino_lon: -2.9350,
      distancia_km: 782,
      duracion_segundos: 32000,
      fecha_salida: '2026-12-22T06:00:00.000Z',
    });
    assert.equal((await obtenerRutaPorId(db, ruta.id_ruta)).estado, 'PLANIFICADA');
    await actualizarRuta(db, ruta.id_ruta, { estado: 'EN_CURSO' });
    assert.equal((await obtenerRutaPorId(db, ruta.id_ruta)).estado, 'EN_CURSO');

    // 10. hito_ruta (CRUD 02)
    const hito = await crearHitoRuta(db, {
      id_ruta: ruta.id_ruta,
      orden: 1,
      tipo_hito: 'PARADA',
      poblacion: 'Puerto de Somosierra',
      lat: 41.1325,
      lon: -3.5818,
      eta_estimada: '2026-12-22T10:30:00.000Z',
      tiempo_estancia_min: 30,
    });
    assert.equal((await listarHitosPorRuta(db, ruta.id_ruta)).length, 1);
    await actualizarHitoRuta(db, hito.id_hito, { tiempo_estancia_min: 45 });

    // 11. clima_hito (CRUD 03)
    const clima = await crearClimaHito(db, {
      id_hito: hito.id_hito,
      temperatura: 1.5,
      viento_kmh: 40,
      precipitacion_mm: 2.0,
      prob_nieve: 30,
      niebla: 1,
      nivel_alerta: 'AMARILLO',
      descripcion_tiempo: 'Niebla en puerto',
    });
    assert.equal((await listarClimaPorRuta(db, ruta.id_ruta)).length, 1);
    await actualizarSeveridadClima(db, clima.id_clima, 'NARANJA');

    // 12. estacion_serv (CRUD 04)
    const est = await crearEstacionServicio(db, {
      codigo_miteco: '4375',
      rotulo: 'Plenoil A-1',
      direccion: 'KM 45',
      lat: 40.73,
      lon: -3.58,
      precio_gasoleo_a: 1.439,
      precio_adblue: 0.85,
      desvio_km: 1.5,
      coste_neto: 433.8,
      vigencia_precios: '2026-12-22T08:00:00.000Z',
    });
    assert.equal((await obtenerEstacionPorId(db, est.id_estacion)).codigo_miteco, '4375');
    await actualizarTarifasEstacion(db, est.id_estacion, { precio_gasoleo_a: 1.419 });

    // 13. repostaje (CRUD 05)
    const rep = await crearRepostaje(db, {
      id_ruta: ruta.id_ruta,
      id_vehiculo: veh.id_vehiculo,
      id_usuario: usr.id_usuario,
      id_estacion: est.id_estacion,
      litros: 300,
      precio_litro: 1.419,
      odometro_km: 102000,
      num_ticket: 'TK-15CRUD',
    });
    assert.equal((await obtenerRepostajePorId(db, rep.id_repostaje)).importe_total, 425.7);
    await actualizarRepostaje(db, rep.id_repostaje, { litros: 310 });
    assert.equal((await obtenerRepostajePorId(db, rep.id_repostaje)).importe_total, 439.89);

    // 14. reg_tacografo (CRUD 10)
    const taco = await crearRegistroTacografo(db, {
      id_usuario: usr.id_usuario,
      id_ruta: ruta.id_ruta,
      tipo_actividad: 'PAUSA_45M',
      inicio_utc: '2026-12-22T10:30:00.000Z',
      fin_utc: '2026-12-22T11:15:00.000Z',
      duracion_segundos: 2700,
      acumulado_conduccion_seg: 16200,
    });
    assert.equal((await listarRegistrosTacografo(db, { id_ruta: ruta.id_ruta })).length, 1);
    await regularizarRegistroTacografo(db, taco.id_tacografo, {
      motivo_regularizacion: 'Pausa verificada en tarjeta digital',
    });

    // 15. reporte (CRUD 15 — ciclo SQL transaccional directo)
    db.exec(`
      INSERT INTO reporte (id_usuario, id_organizacion, titulo, tipo_reporte, filtros_json, kpis_json)
      VALUES (${usr.id_usuario}, ${org.id_organizacion}, 'Informe S4', 'COMBUSTIBLE', '{"sprint":4}', '{"litros":310}');
    `);
    const repRow = db.prepare('SELECT * FROM reporte ORDER BY id_reporte DESC LIMIT 1;').get();
    assert.equal(repRow.titulo, 'Informe S4');
    db.exec(`UPDATE reporte SET titulo = 'Informe S4 Final' WHERE id_reporte = ${repRow.id_reporte};`);
    assert.equal(db.prepare(`SELECT titulo FROM reporte WHERE id_reporte = ${repRow.id_reporte};`).get().titulo, 'Informe S4 Final');
    db.exec(`UPDATE reporte SET activo = 0 WHERE id_reporte = ${repRow.id_reporte};`);
    assert.equal(db.prepare(`SELECT activo FROM reporte WHERE id_reporte = ${repRow.id_reporte};`).get().activo, 0);

    // Bajas lógicas y purgas controladas en orden inverso de dependencias
    await eliminarSimulacionesTacografo(db, { id_ruta: ruta.id_ruta });
    await anularRepostaje(db, rep.id_repostaje);
    await eliminarEstacionServicio(db, est.id_estacion);
    await purgarClimaHito(db, { id_hito: hito.id_hito });
    await eliminarHitoRuta(db, hito.id_hito);
    await eliminarRuta(db, ruta.id_ruta);
    await eliminarMantenimiento(db, mant.id_mantenimiento);
    await archivarDocumento(db, doc.id_documento);
    await desactivarRemolque(db, rem.id_remolque);
    await bajaLogicaVehiculo(db, veh.id_vehiculo);
    await bajaLogicaUsuario(db, usr.id_usuario);
    await bajaLogicaOrganizacion(db, org.id_organizacion);

    // Verificar exactamente las 15 entidades del esquema
    const tablas = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;")
      .all()
      .map((r) => r.name);
    assert.equal(tablas.length, 15);
  });

  it('garantiza integridad referencial ON DELETE CASCADE (ruta -> hito_ruta -> clima_hito) y ON DELETE RESTRICT', async () => {
    const db = crearDb();
    const usr = await crearUsuario(db, {
      username: 'fk_tester',
      password: 'Password#2026!',
      nombre: 'FK',
      email: 'fk@3t.es',
      rol: 'ROL_CONDUCTOR',
    });
    const ruta = await crearRuta(db, {
      id_usuario: usr.id_usuario,
      nombre_ruta: 'Cascade Test',
      origen_texto: 'A',
      origen_lat: 40.0,
      origen_lon: -3.0,
      destino_texto: 'B',
      destino_lat: 41.0,
      destino_lon: -3.0,
      distancia_km: 120,
      duracion_segundos: 5400,
      fecha_salida: '2026-12-22T08:00:00.000Z',
    });
    const hito = await crearHitoRuta(db, {
      id_ruta: ruta.id_ruta,
      orden: 1,
      tipo_hito: 'ORIGEN',
      poblacion: 'A',
      lat: 40.0,
      lon: -3.0,
      eta_estimada: '2026-12-22T08:00:00.000Z',
    });
    await crearClimaHito(db, { id_hito: hito.id_hito, temperatura: 15, nivel_alerta: 'VERDE' });

    // ON DELETE RESTRICT impide borrado físico de usuario con rutas asociadas
    assert.throws(
      () => db.exec(`DELETE FROM usuario WHERE id_usuario = ${usr.id_usuario};`),
      /FOREIGN KEY/i
    );

    // ON DELETE CASCADE propaga borrado físico de ruta a hito_ruta y clima_hito
    db.exec(`DELETE FROM ruta WHERE id_ruta = ${ruta.id_ruta};`);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hito_ruta;').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM clima_hito;').get().n, 0);
  });
});
