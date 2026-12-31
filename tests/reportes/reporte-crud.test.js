/**
 * Tests unitarios de TTTRUCKS-106 (Subtarea 1 de TTTRUCKS-105):
 * CRUD 15 (`reporte`): generación/guardado parametrizado, consulta filtrada, actualización y borrado lógico.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import {
  FEATURE_FLAG_TTTRUCKS_106,
  TIPOS_REPORTE_VALIDOS,
  crearReporte,
  obtenerReportePorId,
  listarReportes,
  actualizarReporte,
  eliminarReporte,
  crearReporteAuditado,
  actualizarReporteAuditado,
  eliminarReporteAuditado,
} from '../../src/reportes/reporte-crud.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

function crearDbConSemilla() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(`
    INSERT INTO organizacion (cif, razon_social, direccion, cp, ciudad, provincia)
    VALUES ('B12345674', 'Tick Tock Trucks S.L.', 'Pol. Ind. Oeste', '30169', 'Murcia', 'Murcia');
    INSERT INTO usuario (username, password_hash, salt, nombre, apellidos, email, rol)
    VALUES ('admin1', 'h', 's', 'Jesús', 'Navarro', 'a@3t.es', 'ROL_ADMIN'),
           ('cond1', 'h', 's', 'Carlos', 'Ruiz', 'c@3t.es', 'ROL_CONDUCTOR');
  `);
  return db;
}

describe('TTTRUCKS-105 Subtarea TTTRUCKS-106 — CRUD 15 (reporte)', () => {
  it('ejecuta el ciclo completo CREATE, READ, UPDATE y DELETE lógico sobre la entidad reporte', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_106.flag, 'FF_TTTRUCKS_106_CRUD_REPORTE');
    assert.ok(TIPOS_REPORTE_VALIDOS.includes('CONSUMOS'));

    const db = crearDbConSemilla();

    // CREATE
    const creado = await crearReporte(db, {
      id_usuario: 1,
      id_organizacion: 1,
      titulo: 'Informe Consumos Diciembre',
      tipo_reporte: 'CONSUMOS',
      filtros: { fechaDesde: '2026-12-01', fechaHasta: '2026-12-31', id_vehiculo: 1 },
      kpis: { totalLitros: 1240.5, totalImporteEur: 1812.35 },
      datos_csv: 'fecha;litros;importe\n2026-12-10;300;440.70',
      creado_en: '2026-12-31T10:00:00.000Z',
    });

    assert.equal(creado.id_reporte, 1);
    assert.equal(creado.titulo, 'Informe Consumos Diciembre');
    assert.equal(creado.tipo_reporte, 'CONSUMOS');
    assert.equal(creado.filtros.id_vehiculo, 1);
    assert.equal(creado.kpis.totalLitros, 1240.5);
    assert.equal(creado.organizacion_cif, 'B12345674');
    assert.equal(creado.activo, 1);

    // Segundo reporte para probar filtros
    await crearReporte(db, {
      id_usuario: 1,
      id_organizacion: 1,
      titulo: 'Resumen Rutas Q4',
      tipo_reporte: 'RUTAS',
      filtros: { trimestre: 'Q4' },
      creado_en: '2026-12-15T09:00:00.000Z',
    });

    // READ filtrado
    const soloConsumos = await listarReportes(db, { tipo_reporte: 'CONSUMOS' });
    assert.equal(soloConsumos.length, 1);
    assert.equal(soloConsumos[0].id_reporte, 1);

    const porTexto = await listarReportes(db, { textoBusqueda: 'Rutas' });
    assert.equal(porTexto.length, 1);
    assert.equal(porTexto[0].tipo_reporte, 'RUTAS');

    // UPDATE
    const actualizado = await actualizarReporte(db, 1, {
      titulo: 'Informe Consumos Diciembre (Revisado)',
      filtros: { fechaDesde: '2026-12-01', fechaHasta: '2026-12-31', soloActivos: true },
      kpis: { totalLitros: 1300, totalImporteEur: 1900.0 },
    });
    assert.equal(actualizado.titulo, 'Informe Consumos Diciembre (Revisado)');
    assert.equal(actualizado.filtros.soloActivos, true);
    assert.equal(actualizado.kpis.totalLitros, 1300);

    // DELETE lógico
    const eliminado = await eliminarReporte(db, 1);
    assert.equal(eliminado.activo, 0);

    const activos = await listarReportes(db);
    assert.equal(activos.length, 1);
    const todos = await listarReportes(db, { soloActivos: false });
    assert.equal(todos.length, 2);

    // Lectura individual preserva trazabilidad
    const recuperado = await obtenerReportePorId(db, 1);
    assert.equal(recuperado.activo, 0);
  });

  it('valida parámetros obligatorios, JSON y feature flag', async () => {
    const db = crearDbConSemilla();

    await assert.rejects(
      () => crearReporte(db, { id_usuario: 1, id_organizacion: 1, titulo: '', tipo_reporte: 'RUTAS' }),
      /titulo/i
    );
    await assert.rejects(
      () => crearReporte(db, { id_usuario: 1, id_organizacion: 1, titulo: 'Test', tipo_reporte: 'INVALIDO' }),
      /tipo_reporte/i
    );
    await assert.rejects(
      () => crearReporte(db, { id_usuario: 1, id_organizacion: 1, titulo: 'Test', tipo_reporte: 'RUTAS', filtros_json: '{no-json' }),
      /JSON/i
    );
    await assert.rejects(
      () => listarReportes(db, {}, { flags: { FF_TTTRUCKS_106_CRUD_REPORTE: false } }),
      /FF_TTTRUCKS_106_CRUD_REPORTE/
    );
  });

  it('aplica protección RBAC y registra auditoría en log_auditoria con wrappers auditados', async () => {
    const db = crearDbConSemilla();
    await inicializarMatrizPermisos(db);

    const sesionAdmin = { id_usuario: 1, username: 'admin1', rol: 'ROL_ADMIN', origen_sesion: 'test' };
    const sesionCond = { id_usuario: 2, username: 'cond1', rol: 'ROL_CONDUCTOR', origen_sesion: 'test' };

    // Sin sesión -> 401
    await assert.rejects(
      () => crearReporteAuditado(db, null, { id_usuario: 1, id_organizacion: 1, titulo: 'X', tipo_reporte: 'RUTAS' }),
      /401/
    );

    // Conductor no puede crear/eliminar reportes -> 403
    await assert.rejects(
      () => crearReporteAuditado(db, sesionCond, { id_usuario: 2, id_organizacion: 1, titulo: 'No', tipo_reporte: 'RUTAS' }),
      /403/
    );

    // Admin ejecuta INSERT, UPDATE y DELETE auditados
    const r = await crearReporteAuditado(db, sesionAdmin, {
      id_usuario: 1,
      id_organizacion: 1,
      titulo: 'Informe Flota',
      tipo_reporte: 'FLOTA',
      filtros: { estado: 'ACTIVO' },
    });
    assert.equal(r.id_reporte, 1);

    await actualizarReporteAuditado(db, sesionAdmin, r.id_reporte, { titulo: 'Informe Flota v2' });
    await eliminarReporteAuditado(db, sesionAdmin, r.id_reporte);

    const logs = db.prepare("SELECT accion, entidad FROM log_auditoria WHERE entidad = 'reporte' ORDER BY id_log ASC;").all();
    assert.deepEqual(
      logs.map((l) => l.accion),
      ['INSERT', 'UPDATE', 'DELETE']
    );
  });
});
