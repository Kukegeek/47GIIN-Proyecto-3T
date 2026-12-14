/**
 * Pruebas unitarias y de integración — TTTRUCKS-74 (Subtarea 3 de TTTRUCKS-71)
 * CRUD 03 (`clima_hito`): CREATE (temperatura, lluvia, nieve, viento, niebla),
 * READ (pronósticos por ruta y alertas activas priorizadas), UPDATE (severidad),
 * DELETE (borrado individual y purga por ruta/antigüedad) + RBAC/Auditoría.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_74,
  NIVELES_ALERTA_CLIMA,
  crearClimaHito,
  registrarLoteClimaHitos,
  obtenerClimaPorId,
  obtenerUltimoClimaPorHito,
  listarClimaPorRuta,
  listarAlertasActivas,
  actualizarClimaHito,
  actualizarSeveridadClima,
  eliminarClimaHito,
  purgarClimaHito,
  crearClimaHitoAuditado,
  actualizarClimaHitoAuditado,
  purgarClimaHitoAuditado,
} from '../../src/clima/clima-hito-crud.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';

function crearBasePrueba() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8'));

  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
      ('admin', 'h1', 's1', 'Admin Flota', 'ROL_ADMIN'),
      ('chofer1', 'h2', 's2', 'Carlos Gómez', 'ROL_CONDUCTOR');

    INSERT INTO ruta (
      id_usuario, nombre_ruta, origen_texto, origen_lat, origen_lon,
      destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos,
      fecha_salida, estado, activo
    ) VALUES (
      1, 'Corredor A-6 Madrid - León', 'Madrid', 40.4168, -3.7038,
      'León', 42.5987, -5.5671, 338.0, 14400,
      '2026-12-13T08:00:00.000Z', 'PLANIFICADA', 1
    );

    INSERT INTO hito_ruta (id_ruta, orden, tipo_hito, poblacion, lat, lon, eta_estimada) VALUES
      (1, 1, 'ORIGEN', 'Madrid', 40.4168, -3.7038, '2026-12-13T08:00:00.000Z'),
      (1, 2, 'PARADA', 'Benavente', 42.0025, -5.6783, '2026-12-13T10:45:00.000Z'),
      (1, 3, 'DESTINO', 'León', 42.5987, -5.5671, '2026-12-13T12:00:00.000Z');
  `);

  return db;
}

describe('TTTRUCKS-71 Subtarea TTTRUCKS-74 - CRUD 03 Entidad clima_hito', () => {
  let db;

  beforeEach(async () => {
    db = crearBasePrueba();
    await inicializarMatrizPermisos(db);
  });

  it('expone feature flag FF_TTTRUCKS_74_CRUD_CLIMA_HITO y bloquea si está deshabilitado', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_74.flag, 'FF_TTTRUCKS_74_CRUD_CLIMA_HITO');
    assert.deepEqual(NIVELES_ALERTA_CLIMA, ['VERDE', 'AMARILLO', 'NARANJA', 'ROJO']);

    await assert.rejects(
      () => listarClimaPorRuta(db, 1, { flags: { FF_TTTRUCKS_74_CRUD_CLIMA_HITO: false } }),
      /FF_TTTRUCKS_74_CRUD_CLIMA_HITO.*deshabilitado/i
    );
  });

  it('CREATE y READ: registra pronósticos por hito y lista alertas activas priorizadas por severidad', async () => {
    const creados = await registrarLoteClimaHitos(db, [
      {
        id_hito: 1,
        temperatura: 14.2,
        viento_kmh: 12.0,
        precipitacion_mm: 0.0,
        prob_nieve: 0,
        niebla: 0,
        nivel_alerta: 'VERDE',
        descripcion_tiempo: 'Cielo despejado',
        consultado_en: '2026-12-13T07:00:00.000Z',
      },
      {
        id_hito: 2,
        temperatura: 2.1,
        viento_kmh: 48.0,
        precipitacion_mm: 6.5,
        prob_nieve: 20,
        niebla: 1,
        nivel_alerta: 'AMARILLO',
        descripcion_tiempo: 'Niebla y lluvia',
        consultado_en: '2026-12-13T07:00:00.000Z',
      },
      {
        id_hito: 3,
        temperatura: -1.5,
        viento_kmh: 85.0,
        precipitacion_mm: 14.0,
        prob_nieve: 90,
        niebla: 0,
        nivel_alerta: 'ROJO',
        descripcion_tiempo: 'Nevada intensa con viento',
        consultado_en: '2026-12-13T07:00:00.000Z',
      },
    ]);

    assert.equal(creados.length, 3);
    assert.equal(creados[2].hito_poblacion, 'León');
    assert.equal(creados[2].prob_nieve, 90);

    const porRuta = await listarClimaPorRuta(db, 1);
    assert.deepEqual(
      porRuta.map((r) => [r.hito_orden, r.nivel_alerta]),
      [
        [1, 'VERDE'],
        [2, 'AMARILLO'],
        [3, 'ROJO'],
      ]
    );

    const alertas = await listarAlertasActivas(db, { id_ruta: 1 });
    assert.equal(alertas.length, 2);
    assert.equal(alertas[0].nivel_alerta, 'ROJO');
    assert.equal(alertas[0].hito_poblacion, 'León');
    assert.equal(alertas[1].nivel_alerta, 'AMARILLO');
    assert.equal(alertas[1].hito_poblacion, 'Benavente');

    const ultimo = await obtenerUltimoClimaPorHito(db, 3);
    assert.equal(ultimo.id_clima, creados[2].id_clima);
  });

  it('UPDATE: actualiza severidad y descripción de alerta manteniendo trazabilidad', async () => {
    const reg = await crearClimaHito(db, {
      id_hito: 2,
      temperatura: 4.0,
      viento_kmh: 35,
      precipitacion_mm: 3.0,
      prob_nieve: 0,
      niebla: 1,
      nivel_alerta: 'AMARILLO',
      descripcion_tiempo: 'Niebla matinal',
    });

    const actualizado = await actualizarSeveridadClima(db, reg.id_clima, 'NARANJA', {
      descripcion_tiempo: 'Niebla engelante confirmada en Benavente',
    });

    assert.equal(actualizado.nivel_alerta, 'NARANJA');
    assert.match(actualizado.descripcion_tiempo, /Niebla engelante/);

    const modVars = await actualizarClimaHito(db, reg.id_clima, { temperatura: -0.5, viento_kmh: 62 });
    assert.equal(modVars.temperatura, -0.5);
    assert.equal(modVars.viento_kmh, 62);
  });

  it('DELETE: elimina un registro individual y purga registros por antigüedad o ruta', async () => {
    const r1 = await crearClimaHito(db, {
      id_hito: 1,
      temperatura: 10,
      nivel_alerta: 'VERDE',
      consultado_en: '2026-12-01T00:00:00.000Z',
    });
    const r2 = await crearClimaHito(db, {
      id_hito: 2,
      temperatura: 8,
      nivel_alerta: 'AMARILLO',
      consultado_en: '2026-12-12T00:00:00.000Z',
    });
    await crearClimaHito(db, {
      id_hito: 3,
      temperatura: 5,
      nivel_alerta: 'NARANJA',
      consultado_en: '2026-12-13T08:00:00.000Z',
    });

    const delUno = await eliminarClimaHito(db, r2.id_clima);
    assert.equal(delUno.eliminado, true);
    assert.equal(await obtenerClimaPorId(db, r2.id_clima), null);

    // Purga por fecha de corte (elimina el del 1 de diciembre y conserva el del 13)
    const purgaAntiguos = await purgarClimaHito(db, { anterioresA: '2026-12-10T00:00:00.000Z' });
    assert.equal(purgaAntiguos.purgados, 1);
    assert.equal(await obtenerClimaPorId(db, r1.id_clima), null);

    // Purga restante por id_ruta
    const purgaRuta = await purgarClimaHito(db, { id_ruta: 1 });
    assert.equal(purgaRuta.purgados, 1);
    assert.equal((await listarClimaPorRuta(db, 1)).length, 0);
  });

  it('aplica RBAC y registra pista inmutable en log_auditoria en operaciones auditadas', async () => {
    const sesionAdmin = { id_usuario: 1, username: 'admin', rol: 'ROL_ADMIN' };
    const sesionConductor = { id_usuario: 2, username: 'chofer1', rol: 'ROL_CONDUCTOR' };

    await assert.rejects(
      () => crearClimaHitoAuditado(db, sesionConductor, { id_hito: 1, temperatura: 15, nivel_alerta: 'VERDE' }),
      /403 Forbidden/i
    );

    const creado = await crearClimaHitoAuditado(db, sesionAdmin, {
      id_hito: 1,
      temperatura: 15,
      viento_kmh: 50,
      nivel_alerta: 'AMARILLO',
    });
    await actualizarClimaHitoAuditado(db, sesionAdmin, creado.id_clima, { nivel_alerta: 'NARANJA' });
    await purgarClimaHitoAuditado(db, sesionAdmin, { id_ruta: 1 });

    const logs = db
      .prepare("SELECT accion, entidad FROM log_auditoria WHERE entidad = 'clima_hito' ORDER BY id_log ASC;")
      .all();
    assert.deepEqual(
      logs.map((l) => l.accion),
      ['INSERT', 'UPDATE', 'DELETE']
    );
  });
});
