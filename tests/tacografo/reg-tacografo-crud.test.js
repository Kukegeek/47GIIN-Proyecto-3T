/**
 * Pruebas unitarias y de integración — TTTRUCKS-78 (Subtarea 2 de TTTRUCKS-76)
 * CRUD 10 (`reg_tacografo`): CREATE (conducción, pausa 45m, descanso 11h/9h),
 * READ (acumulados tramo/diario/semanal e infracciones), UPDATE (regularización justificada),
 * DELETE (borrado de simulaciones) + RBAC/Auditoría.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_78,
  TIPOS_ACTIVIDAD_TACOGRAFO,
  crearRegistroTacografo,
  crearLoteRegistrosTacografo,
  obtenerRegistroTacografoPorId,
  listarRegistrosTacografo,
  consultarInfraccionesTacografo,
  consultarAcumuladosConductor,
  regularizarRegistroTacografo,
  eliminarRegistroTacografo,
  eliminarSimulacionesTacografo,
  crearRegistroTacografoAuditado,
  regularizarRegistroTacografoAuditado,
  eliminarSimulacionesTacografoAuditado,
} from '../../src/tacografo/reg-tacografo-crud.js';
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
      2, 'Murcia - Zaragoza', 'Murcia', 37.99, -1.13,
      'Zaragoza', 41.65, -0.88, 520.0, 21600,
      '2026-12-14T06:00:00.000Z', 'PLANIFICADA', 1
    );
  `);

  return db;
}

describe('TTTRUCKS-76 Subtarea TTTRUCKS-78 - CRUD 10 Entidad reg_tacografo', () => {
  let db;

  beforeEach(async () => {
    db = crearBasePrueba();
    await inicializarMatrizPermisos(db);
  });

  it('expone feature flag FF_TTTRUCKS_78_CRUD_REG_TACOGRAFO y bloquea si está deshabilitado', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_78.flag, 'FF_TTTRUCKS_78_CRUD_REG_TACOGRAFO');
    assert.ok(TIPOS_ACTIVIDAD_TACOGRAFO.includes('CONDUCCION'));
    assert.ok(TIPOS_ACTIVIDAD_TACOGRAFO.includes('PAUSA_45M'));
    assert.ok(TIPOS_ACTIVIDAD_TACOGRAFO.includes('DESCANSO_DIARIO_11H'));
    assert.ok(TIPOS_ACTIVIDAD_TACOGRAFO.includes('DESCANSO_DIARIO_9H'));

    await assert.rejects(
      () => listarRegistrosTacografo(db, { id_usuario: 2, flags: { FF_TTTRUCKS_78_CRUD_REG_TACOGRAFO: false } }),
      /FF_TTTRUCKS_78_CRUD_REG_TACOGRAFO.*deshabilitado/i
    );
  });

  it('CREATE y READ: inserta conducción, pausa 45m, descanso 11h y calcula acumulados diario/semanal e infracciones', async () => {
    // Lunes 2026-12-14: jornada de 10h (4h30 + pausa 45m + 4h30 + pausa 45m + 1h) + descanso 9h
    // Martes 2026-12-15: 3h de conducción en curso
    await crearLoteRegistrosTacografo(db, [
      { id_usuario: 2, id_ruta: 1, tipo_actividad: 'CONDUCCION', inicio_utc: '2026-12-14T06:00:00.000Z', duracion_segundos: 16200, acumulado_conduccion_seg: 16200 },
      { id_usuario: 2, id_ruta: 1, tipo_actividad: 'PAUSA_45M', inicio_utc: '2026-12-14T10:30:00.000Z', duracion_segundos: 2700, acumulado_conduccion_seg: 0 },
      { id_usuario: 2, id_ruta: 1, tipo_actividad: 'CONDUCCION', inicio_utc: '2026-12-14T11:15:00.000Z', duracion_segundos: 16200, acumulado_conduccion_seg: 16200 },
      { id_usuario: 2, id_ruta: 1, tipo_actividad: 'PAUSA_45M', inicio_utc: '2026-12-14T15:45:00.000Z', duracion_segundos: 2700, acumulado_conduccion_seg: 0 },
      { id_usuario: 2, id_ruta: 1, tipo_actividad: 'CONDUCCION', inicio_utc: '2026-12-14T16:30:00.000Z', duracion_segundos: 3600, acumulado_conduccion_seg: 3600 },
      { id_usuario: 2, id_ruta: 1, tipo_actividad: 'DESCANSO_DIARIO_9H', inicio_utc: '2026-12-14T17:30:00.000Z', duracion_segundos: 32400, acumulado_conduccion_seg: 0 },
      { id_usuario: 2, id_ruta: 1, tipo_actividad: 'CONDUCCION', inicio_utc: '2026-12-15T06:00:00.000Z', duracion_segundos: 10800, acumulado_conduccion_seg: 10800 },
    ]);

    const acum = await consultarAcumuladosConductor(db, 2, {
      fechaReferenciaUtc: '2026-12-15T12:00:00.000Z',
    });

    assert.equal(acum.conduccionContinuaUsadaSeg, 10800); // 3h
    assert.equal(acum.tramoRestanteSeg, 5400); // 1h 30m restantes del tramo
    assert.equal(acum.conduccionDiariaUsadaSeg, 10800); // 3h hoy
    assert.equal(acum.diariaRestanteSeg, 25200); // 7h restantes hoy (10h - 3h)
    assert.equal(acum.conduccionSemanalUsadaSeg, 46800); // 13h esta semana
    assert.equal(acum.semanalRestanteSeg, 201600 - 46800); // 43h semanales restantes
    assert.equal(acum.extensiones10hUsadasSemana, 1);
    assert.equal(acum.extensiones10hDisponibles, 1);
    assert.equal(acum.descansosReducidos9hUsadosSemana, 1);
    assert.equal(acum.descansosReducidos9hDisponibles, 2);
  });

  it('detecta infracciones automáticamente y permite UPDATE solo con regularización justificada', async () => {
    const infraccion = await crearRegistroTacografo(db, {
      id_usuario: 2,
      id_ruta: 1,
      tipo_actividad: 'CONDUCCION',
      inicio_utc: '2026-12-14T06:00:00.000Z',
      duracion_segundos: 17100, // 4h 45m -> exceso 15 min
      acumulado_conduccion_seg: 17100,
    });

    assert.equal(infraccion.alerta_infraccion, 'EXCESO_CONDUCCION_CONTINUA_4H30');

    const listaInf = await consultarInfraccionesTacografo(db, { id_usuario: 2, soloSinRegularizar: true });
    assert.equal(listaInf.length, 1);

    // Sin motivo justificado debe rechazar
    await assert.rejects(
      () => regularizarRegistroTacografo(db, infraccion.id_tacografo, { motivo_regularizacion: 'ok' }),
      /motivo_regularizacion justificado/i
    );

    const regularizado = await regularizarRegistroTacografo(db, infraccion.id_tacografo, {
      motivo_regularizacion: 'Art. 12 CE 561/2006: área de servicio completa, 15 min hasta siguiente estacionamiento seguro',
      alerta_infraccion: null,
    });

    assert.equal(regularizado.alerta_infraccion, null);
    assert.match(regularizado.motivo_regularizacion, /Art\. 12 CE 561\/2006/);
  });

  it('DELETE: borra registro individual y purga simulaciones completas de una ruta', async () => {
    const r1 = await crearRegistroTacografo(db, {
      id_usuario: 2,
      id_ruta: 1,
      tipo_actividad: 'CONDUCCION',
      inicio_utc: '2026-12-14T06:00:00.000Z',
      duracion_segundos: 16200,
    });
    await crearRegistroTacografo(db, {
      id_usuario: 2,
      id_ruta: 1,
      tipo_actividad: 'PAUSA_45M',
      inicio_utc: '2026-12-14T10:30:00.000Z',
      duracion_segundos: 2700,
    });

    const delUno = await eliminarRegistroTacografo(db, r1.id_tacografo);
    assert.equal(delUno.eliminado, true);
    assert.equal(await obtenerRegistroTacografoPorId(db, r1.id_tacografo), null);

    const delSim = await eliminarSimulacionesTacografo(db, { id_ruta: 1 });
    assert.equal(delSim.eliminados, 1);
    assert.equal((await listarRegistrosTacografo(db, { id_ruta: 1 })).length, 0);
  });

  it('aplica RBAC (ROL_CONDUCTOR crea pero no regulariza/borra; ROL_ADMIN audita todo en log_auditoria)', async () => {
    const sesionConductor = { id_usuario: 2, username: 'chofer1', rol: 'ROL_CONDUCTOR' };
    const sesionAdmin = { id_usuario: 1, username: 'admin', rol: 'ROL_ADMIN' };

    // Conductor SÍ tiene permiso `tacografo:crear`
    const reg = await crearRegistroTacografoAuditado(db, sesionConductor, {
      id_ruta: 1,
      tipo_actividad: 'PAUSA_45M',
      inicio_utc: '2026-12-14T10:30:00.000Z',
      duracion_segundos: 2700,
    });
    assert.equal(reg.id_usuario, 2);

    // Conductor NO tiene permiso `tacografo:actualizar` ni `tacografo:eliminar`
    await assert.rejects(
      () =>
        regularizarRegistroTacografoAuditado(db, sesionConductor, reg.id_tacografo, {
          motivo_regularizacion: 'Intento no autorizado',
        }),
      /403 Forbidden/i
    );
    await assert.rejects(
      () => eliminarSimulacionesTacografoAuditado(db, sesionConductor, { id_ruta: 1 }),
      /403 Forbidden/i
    );

    // Admin regulariza y elimina simulaciones con auditoría completa
    await regularizarRegistroTacografoAuditado(db, sesionAdmin, reg.id_tacografo, {
      motivo_regularizacion: 'Ajuste verificado con tarjeta de tacógrafo digital',
    });
    await eliminarSimulacionesTacografoAuditado(db, sesionAdmin, { id_ruta: 1 });

    const logs = db
      .prepare("SELECT accion, entidad FROM log_auditoria WHERE entidad = 'reg_tacografo' ORDER BY id_log ASC;")
      .all();
    assert.deepEqual(
      logs.map((l) => l.accion),
      ['INSERT', 'UPDATE', 'DELETE']
    );
  });
});
