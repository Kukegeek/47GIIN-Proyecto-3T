/**
 * Pruebas unitarias y de integración — TTTRUCKS-64 (Subtarea 1 de TTTRUCKS-63)
 * CRUD 08 (`documento`): CREATE con fecha límite y semáforo inicial, READ clasificado
 * por semáforo, UPDATE (renovación y ajuste de costes), DELETE (archivo / baja lógica)
 * + RBAC/Auditoría y feature flag independiente.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_64,
  crearDocumento,
  obtenerDocumentoPorId,
  listarDocumentos,
  listarDocumentosPorSemaforo,
  actualizarDocumento,
  renovarDocumento,
  archivarDocumento,
  archivarDocumentosCaducados,
  crearDocumentoAuditado,
  actualizarDocumentoAuditado,
  archivarDocumentoAuditado,
} from '../../src/documentacion/documento-crud.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';

function crearBaseDocumental() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8'));
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
      ('admin', 'h1', 's1', 'Admin Flota', 'ROL_ADMIN'),
      ('chofer', 'h2', 's2', 'Carlos Gómez', 'ROL_CONDUCTOR');

    INSERT INTO vehiculo (matricula, marca, modelo, mma, estado, activo) VALUES
      ('4521-LKM', 'Volvo', 'FH 500', 40.0, 'ACTIVO', 1);

    INSERT INTO remolque (matricula, tipo_caja, num_ejes, carga_max, id_vehiculo, activo) VALUES
      ('R-8842-BCD', 'FRIGORIFICO', 3, 24.5, 1, 1);
  `);
  return db;
}

describe('TTTRUCKS-63 Subtarea TTTRUCKS-64 - CRUD 08 Documentación de Flota (documento)', () => {
  const FECHA_REF = '2026-12-09T09:00:00.000Z';
  let db;

  beforeEach(async () => {
    db = crearBaseDocumental();
    await inicializarMatrizPermisos(db);
  });

  it('expone feature flag FF_TTTRUCKS_64_CRUD_DOCUMENTO y bloquea si está deshabilitado', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_64.flag, 'FF_TTTRUCKS_64_CRUD_DOCUMENTO');
    await assert.rejects(
      () => listarDocumentos(db, { flags: { FF_TTTRUCKS_64_CRUD_DOCUMENTO: false } }),
      /FF_TTTRUCKS_64_CRUD_DOCUMENTO.*deshabilitado/i
    );
  });

  it('CREATE y READ: da de alta ITV a 15 días (AMARILLO), seguro vigente (VERDE) y documento vencido (ROJO)', async () => {
    const itv = await crearDocumento(
      db,
      {
        id_vehiculo: 1,
        tipo_documento: 'ITV',
        numero_poliza_o_doc: 'ITV-2026-15D',
        fecha_emision: '2025-12-24',
        fecha_vencimiento: '2026-12-24', // +15 días vista
        coste: 68.5,
      },
      { fechaReferencia: FECHA_REF }
    );
    const seguro = await crearDocumento(
      db,
      {
        id_vehiculo: 1,
        tipo_documento: 'SEGURO',
        numero_poliza_o_doc: 'POL-9988',
        fecha_vencimiento: '2027-06-01', // > 30 días
        coste: 1850.0,
      },
      { fechaReferencia: FECHA_REF }
    );
    const vencido = await crearDocumento(
      db,
      {
        id_remolque: 1,
        tipo_documento: 'ITV',
        fecha_vencimiento: '2026-12-01', // -8 días (vencido)
        coste: 55.0,
      },
      { fechaReferencia: FECHA_REF }
    );

    assert.equal(itv.estado_semaforo, 'AMARILLO');
    assert.equal(itv.vehiculo_matricula, '4521-LKM');
    assert.equal(seguro.estado_semaforo, 'VERDE');
    assert.equal(vencido.estado_semaforo, 'ROJO');

    const porSemaforo = await listarDocumentosPorSemaforo(db);
    assert.equal(porSemaforo.resumen.total, 3);
    assert.equal(porSemaforo.resumen.vigentes, 1);
    assert.equal(porSemaforo.resumen.proximos, 1);
    assert.equal(porSemaforo.resumen.vencidos, 1);
  });

  it('UPDATE (renovación) y DELETE (archivo lógico): renueva vigencia pasando a VERDE y archiva caducados', async () => {
    const itv = await crearDocumento(
      db,
      { id_vehiculo: 1, tipo_documento: 'ITV', fecha_vencimiento: '2026-12-24', coste: 65 },
      { fechaReferencia: FECHA_REF }
    );
    assert.equal(itv.estado_semaforo, 'AMARILLO');

    const renovada = await renovarDocumento(
      db,
      itv.id_documento,
      { nueva_fecha_vencimiento: '2027-12-24', coste: 72.4, numero_poliza_o_doc: 'ITV-2027-REN' },
      { fechaReferencia: FECHA_REF }
    );
    assert.equal(renovada.estado_semaforo, 'VERDE');
    assert.equal(renovada.coste, 72.4);
    assert.equal(renovada.numero_poliza_o_doc, 'ITV-2027-REN');

    // Crear un documento vencido y archivarlo en lote
    const caducado = await crearDocumento(
      db,
      { id_usuario: 2, tipo_documento: 'CAP_ADR', fecha_vencimiento: '2026-11-01', coste: 210 },
      { fechaReferencia: FECHA_REF }
    );
    assert.equal(caducado.estado_semaforo, 'ROJO');

    const lote = await archivarDocumentosCaducados(db);
    assert.equal(lote.archivados, 1);
    assert.deepEqual(lote.ids, [caducado.id_documento]);

    const archivadoIndividual = await archivarDocumento(db, itv.id_documento);
    assert.equal(archivadoIndividual.activo, 0);
    assert.equal((await listarDocumentos(db)).length, 0);
    assert.ok(await obtenerDocumentoPorId(db, itv.id_documento));
  });

  it('RBAC y auditoría: restringe escritura a roles autorizados y registra eventos en log_auditoria', async () => {
    const admin = { id_usuario: 1, username: 'admin', rol: 'ROL_ADMIN' };
    const chofer = { id_usuario: 2, username: 'chofer', rol: 'ROL_CONDUCTOR' };

    await assert.rejects(
      () => crearDocumentoAuditado(db, chofer, { id_vehiculo: 1, tipo_documento: 'ITV', fecha_vencimiento: '2026-12-24' }),
      (err) => err.status === 403
    );

    const doc = await crearDocumentoAuditado(
      db,
      admin,
      { id_vehiculo: 1, tipo_documento: 'ITV', fecha_vencimiento: '2026-12-24', coste: 68 },
      { fechaReferencia: FECHA_REF }
    );
    await actualizarDocumentoAuditado(db, admin, doc.id_documento, { coste: 70 });
    await archivarDocumentoAuditado(db, admin, doc.id_documento);

    const logs = db.prepare("SELECT accion FROM log_auditoria WHERE entidad = 'documento' ORDER BY id_log ASC").all();
    assert.deepEqual(logs.map((l) => l.accion), ['INSERT', 'UPDATE', 'UPDATE']);
  });
});
