/**
 * Pruebas unitarias e integración — TTTRUCKS-81 (Subtarea 1 de TTTRUCKS-80)
 * CRUD 09 Entidad `mantenimiento`: Planificación por fecha o kilometraje e historial por vehículo
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  FEATURE_FLAG_TTTRUCKS_81,
  TIPOS_MANTENIMIENTO,
  ESTADOS_MANTENIMIENTO,
  verificarFlagMantenimientoCrud,
  crearMantenimiento,
  obtenerMantenimientoPorId,
  listarMantenimientos,
  consultarHistorialVehiculo,
  actualizarMantenimiento,
  eliminarMantenimiento,
  crearMantenimientoAuditado,
  actualizarMantenimientoAuditado,
  eliminarMantenimientoAuditado,
} from '../../src/taller/mantenimiento-crud.js';
import { crearVehiculo } from '../../src/flota/vehiculo-crud.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import { ForbiddenError } from '../../src/auth/guardias.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

async function crearEntorno() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  await inicializarMatrizPermisos(db);

  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol)
    VALUES ('admin_taller', 'h1', 's1', 'Admin Flota', 'ROL_ADMIN'),
           ('cond_taller', 'h2', 's2', 'Conductor 1', 'ROL_CONDUCTOR');
  `);

  const [admin] = db.prepare("SELECT * FROM usuario WHERE username = 'admin_taller'").all();
  const [conductor] = db.prepare("SELECT * FROM usuario WHERE username = 'cond_taller'").all();

  const vehiculo = await crearVehiculo(db, {
    matricula: '8100-MNT',
    marca: 'Volvo',
    modelo: 'FH 500',
    mma: 40000,
    km_actuales: 120000,
    id_conductor: conductor.id_usuario,
  });

  return {
    db,
    vehiculo,
    sesionAdmin: { id_usuario: admin.id_usuario, username: admin.username, rol: 'ROL_ADMIN' },
    sesionConductor: { id_usuario: conductor.id_usuario, username: conductor.username, rol: 'ROL_CONDUCTOR' },
  };
}

describe('TTTRUCKS-80 Subtarea TTTRUCKS-81 - CRUD 09 Mantenimiento Preventivo y Taller (mantenimiento)', () => {
  it('expone feature flag FF_TTTRUCKS_81_CRUD_MANTENIMIENTO y bloquea cuando está deshabilitado', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_81.flag, 'FF_TTTRUCKS_81_CRUD_MANTENIMIENTO');
    assert.equal(FEATURE_FLAG_TTTRUCKS_81.subtarea, 'TTTRUCKS-81');
    assert.equal(FEATURE_FLAG_TTTRUCKS_81.crud, 'CRUD-09');
    assert.ok(TIPOS_MANTENIMIENTO.includes('PREVENTIVO'));
    assert.ok(ESTADOS_MANTENIMIENTO.includes('EN_TALLER'));

    assert.equal(verificarFlagMantenimientoCrud({}), true);
    assert.throws(
      () => verificarFlagMantenimientoCrud({ FF_TTTRUCKS_81_CRUD_MANTENIMIENTO: false }),
      /FF_TTTRUCKS_81_CRUD_MANTENIMIENTO/
    );
  });

  it('CREATE y READ: planifica revisiones por kilometraje y por fecha y consulta historial consolidado por vehículo', async () => {
    const { db, vehiculo } = await crearEntorno();

    const ordenKm = await crearMantenimiento(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'ACEITE_FILTROS',
      descripcion: 'Cambio de aceite motor 10W40 y filtros a los 130.000 km',
      km_programado: 130000,
    });
    assert.equal(ordenKm.tipo, 'ACEITE_FILTROS');
    assert.equal(ordenKm.km_programado, 130000);
    assert.equal(ordenKm.estado, 'PROGRAMADO');
    assert.equal(ordenKm.activo, 1);

    const ordenFecha = await crearMantenimiento(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'TACOGRAFO_REVISION',
      descripcion: 'Calibración bienal obligatoria del tacógrafo digital',
      fecha_programada: '2027-01-15',
    });
    assert.equal(ordenFecha.fecha_programada, '2027-01-15');

    // Debe rechazar si no se indica ni km ni fecha
    await assert.rejects(
      () =>
        crearMantenimiento(db, {
          id_vehiculo: vehiculo.id_vehiculo,
          tipo: 'PREVENTIVO',
          descripcion: 'Orden sin planificación',
        }),
      /km_programado o fecha_programada/
    );

    const obtenida = await obtenerMantenimientoPorId(db, ordenKm.id_mantenimiento);
    assert.equal(obtenida.id_mantenimiento, ordenKm.id_mantenimiento);

    const filtradas = await listarMantenimientos(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'ACEITE_FILTROS',
    });
    assert.equal(filtradas.length, 1);
    assert.equal(filtradas[0].vehiculo_matricula, '8100-MNT');

    const historial = await consultarHistorialVehiculo(db, vehiculo.id_vehiculo);
    assert.equal(historial.totalOrdenes, 2);
    assert.equal(historial.contadores.PROGRAMADO, 2);
    assert.equal(historial.proximaPorKm.id_mantenimiento, ordenKm.id_mantenimiento);
    assert.equal(historial.proximaPorFecha.id_mantenimiento, ordenFecha.id_mantenimiento);
  });

  it('UPDATE y DELETE lógico: reprograma fecha/km, pasa vehículo a TALLER y cancela preservando historial', async () => {
    const { db, vehiculo } = await crearEntorno();

    const orden = await crearMantenimiento(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'FRENOS',
      descripcion: 'Revisión pastillas y discos eje tractor',
      km_programado: 125000,
      fecha_programada: '2026-12-20',
    });

    const enTaller = await actualizarMantenimiento(db, orden.id_mantenimiento, {
      estado: 'EN_TALLER',
      km_programado: 126000,
      marcarVehiculoEnTaller: true,
    });
    assert.equal(enTaller.estado, 'EN_TALLER');
    assert.equal(enTaller.km_programado, 126000);

    const [vehEstado] = db
      .prepare('SELECT estado FROM vehiculo WHERE id_vehiculo = ?')
      .all(vehiculo.id_vehiculo);
    assert.equal(vehEstado.estado, 'TALLER');

    const baja = await eliminarMantenimiento(db, orden.id_mantenimiento);
    assert.equal(baja.eliminado, true);
    assert.equal(baja.fisico, false);
    assert.equal(baja.registro.activo, 0);
    assert.equal(baja.registro.estado, 'CANCELADO');

    // No aparece en activos, pero se conserva en historial completo
    const activas = await listarMantenimientos(db, { id_vehiculo: vehiculo.id_vehiculo });
    assert.equal(activas.length, 0);
    const historialCompleto = await consultarHistorialVehiculo(db, vehiculo.id_vehiculo, {
      incluirInactivos: true,
    });
    assert.equal(historialCompleto.totalOrdenes, 1);
    assert.equal(historialCompleto.contadores.CANCELADO, 1);
  });

  it('RBAC y auditoría: bloquea escrituras a ROL_CONDUCTOR (403) y audita operaciones de ROL_ADMIN', async () => {
    const { db, vehiculo, sesionAdmin, sesionConductor } = await crearEntorno();

    await assert.rejects(
      () =>
        crearMantenimientoAuditado(db, sesionConductor, {
          id_vehiculo: vehiculo.id_vehiculo,
          tipo: 'PREVENTIVO',
          descripcion: 'Intento no autorizado',
          km_programado: 130000,
        }),
      ForbiddenError
    );

    const creada = await crearMantenimientoAuditado(db, sesionAdmin, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'NEUMATICOS',
      descripcion: 'Rotación y equilibrado neumáticos dirección',
      km_programado: 128000,
    });

    await actualizarMantenimientoAuditado(db, sesionAdmin, creada.id_mantenimiento, {
      fecha_programada: '2026-12-28',
    });

    await eliminarMantenimientoAuditado(db, sesionAdmin, creada.id_mantenimiento);

    const logs = db
      .prepare("SELECT accion, entidad FROM log_auditoria WHERE entidad = 'mantenimiento' ORDER BY id_log ASC")
      .all();
    assert.deepEqual(
      logs.map((l) => l.accion),
      ['INSERT', 'UPDATE', 'DELETE']
    );
  });
});
