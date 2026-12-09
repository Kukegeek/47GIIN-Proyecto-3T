/**
 * Pruebas unitarias y de integración — TTTRUCKS-62 (Subtarea 3 de TTTRUCKS-59)
 * Vinculación/desvinculación de cabezas tractoras y semirremolques en asignaciones de ruta,
 * compatibilidad operativa, detección de conflictos EN_CURSO y protección de historial.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_62,
  validarCompatibilidadConjunto,
  vincularRemolqueATractora,
  desvincularRemolqueDeTractora,
  asignarConjuntoARuta,
  desasignarFlotaDeRuta,
  obtenerConjuntosOperativos,
} from '../../src/flota/vinculacion-flota.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';

function crearBaseVinculacion() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8'));
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
      ('admin', 'h1', 's1', 'Admin Flota', 'ROL_ADMIN'),
      ('chofer', 'h2', 's2', 'Chofer', 'ROL_CONDUCTOR');

    INSERT INTO vehiculo (matricula, marca, modelo, mma, estado, activo) VALUES
      ('1000-AAA', 'Volvo', 'FH 500', 40.0, 'ACTIVO', 1),
      ('2000-BBB', 'Scania', 'R 450', 26.0, 'ACTIVO', 1),
      ('3000-CCC', 'MAN', 'TGX', 40.0, 'TALLER', 1);

    INSERT INTO remolque (matricula, tipo_caja, num_ejes, carga_max, id_vehiculo, activo) VALUES
      ('R-101-AAA', 'FRIGORIFICO', 3, 24.0, NULL, 1),
      ('R-202-BBB', 'TAUTLINER', 3, 30.0, NULL, 1);

    INSERT INTO ruta (
      id_usuario, nombre_ruta, origen_texto, origen_lat, origen_lon,
      destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos,
      fecha_salida, estado
    ) VALUES
      (1, 'Ruta Planificada 1', 'Murcia', 37.99, -1.13, 'Madrid', 40.41, -3.70, 397.3, 16080, '2026-12-09T08:00:00.000Z', 'PLANIFICADA'),
      (1, 'Ruta En Curso 2', 'Valencia', 39.47, -0.37, 'Bilbao', 43.26, -2.93, 610.0, 24000, '2026-12-09T06:00:00.000Z', 'EN_CURSO'),
      (1, 'Ruta Completada 3', 'Sevilla', 37.38, -5.98, 'Madrid', 40.41, -3.70, 512.7, 21000, '2026-12-07T06:00:00.000Z', 'COMPLETADA');
  `);
  return db;
}

describe('TTTRUCKS-59 Subtarea TTTRUCKS-62 - Vinculación/desvinculación tractora y semirremolque en rutas', () => {
  let db;

  beforeEach(async () => {
    db = crearBaseVinculacion();
    await inicializarMatrizPermisos(db);
  });

  it('expone feature flag FF_TTTRUCKS_62_VINCULACION_FLOTA y valida compatibilidad técnica/operativa', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_62.flag, 'FF_TTTRUCKS_62_VINCULACION_FLOTA');
    await assert.rejects(
      () => obtenerConjuntosOperativos(db, { flags: { FF_TTTRUCKS_62_VINCULACION_FLOTA: false } }),
      /FF_TTTRUCKS_62_VINCULACION_FLOTA.*deshabilitado/i
    );

    const taller = db.prepare('SELECT * FROM vehiculo WHERE id_vehiculo = 3').get();
    const resTaller = validarCompatibilidadConjunto(taller);
    assert.equal(resTaller.compatible, false);

    // Remolque de 30t incompatible con tractora de 26t MMA
    const tractora26 = db.prepare('SELECT * FROM vehiculo WHERE id_vehiculo = 2').get();
    const remolque30 = db.prepare('SELECT * FROM remolque WHERE id_remolque = 2').get();
    const resPeso = validarCompatibilidadConjunto(tractora26, remolque30);
    assert.equal(resPeso.compatible, false);
    assert.match(resPeso.motivos[0], /supera la MMA/i);
  });

  it('vincula, reemplaza con control explícito y desvincula semirremolques de una tractora', async () => {
    const v1 = await vincularRemolqueATractora(db, 1, 1);
    assert.equal(v1.vinculado, true);
    assert.equal(v1.remolque.id_vehiculo, 1);

    // Intentar enganchar segundo remolque sin reemplazarPrevio debe fallar
    await assert.rejects(
      () => vincularRemolqueATractora(db, 1, 2),
      /ya tiene vinculado el semirremolque/i
    );

    // Con reemplazarPrevio=true sustituye limpiamente al anterior
    const v2 = await vincularRemolqueATractora(db, 1, 2, { reemplazarPrevio: true });
    assert.deepEqual(v2.remolquesDesvinculados, [1]);
    assert.equal(db.prepare('SELECT id_vehiculo FROM remolque WHERE id_remolque = 1').get().id_vehiculo, null);
    assert.equal(db.prepare('SELECT id_vehiculo FROM remolque WHERE id_remolque = 2').get().id_vehiculo, 1);

    const desv = await desvincularRemolqueDeTractora(db, 2);
    assert.equal(desv.desvinculado, true);
    assert.equal(desv.id_vehiculo_anterior, 1);
    assert.equal(desv.remolque.id_vehiculo, null);
  });

  it('asigna conjunto a ruta, previene solapamiento EN_CURSO y protege rutas COMPLETADA', async () => {
    const admin = { id_usuario: 1, username: 'admin', rol: 'ROL_ADMIN' };

    // Asignar tractora 1 + remolque 1 a la ruta EN_CURSO #2 (auto-vincula conjunto)
    const asig2 = await asignarConjuntoARuta(
      db,
      2,
      { id_vehiculo: 1, id_remolque: 1, autoVincular: true },
      { sesion: admin }
    );
    assert.equal(asig2.asignada, true);
    assert.equal(asig2.ruta.id_vehiculo, 1);
    assert.equal(asig2.ruta.id_remolque, 1);
    assert.equal(db.prepare('SELECT id_vehiculo FROM remolque WHERE id_remolque = 1').get().id_vehiculo, 1);

    // No debe permitir asignar la misma tractora ocupada en ruta EN_CURSO a la ruta #1
    await assert.rejects(
      () => asignarConjuntoARuta(db, 1, { id_vehiculo: 1 }),
      /ya está asignada a la ruta EN_CURSO/i
    );

    // Protege rutas COMPLETADA (#3) contra reasignación o desasignación
    await assert.rejects(
      () => asignarConjuntoARuta(db, 3, { id_vehiculo: 2 }),
      /estado COMPLETADA/i
    );
    await assert.rejects(
      () => desasignarFlotaDeRuta(db, 3),
      /COMPLETADA/i
    );

    // Desasignar de ruta #2 y consultar conjuntos disponibles
    await desasignarFlotaDeRuta(db, 2, { desvincularRemolque: true, sesion: admin });
    const disponibles = await obtenerConjuntosOperativos(db, { soloDisponibles: true });
    assert.equal(disponibles.length, 2); // Tractoras 1 y 2 (la 3 está en TALLER)
  });
});
