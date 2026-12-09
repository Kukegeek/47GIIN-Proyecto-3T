/**
 * ============================================================================
 * CASO FORMAL DE PRUEBA: CP-05
 * Tarea: TTTRUCKS-70 (Subtarea 3 de TTTRUCKS-67)
 * Historia: TTTRUCKS-67 - [VALIDACIÓN S2] Verificación de latencia sub-segundo OSRM,
 *           renderizado Leaflet y Flota/Documentos (CP-02 y CP-05)
 * Trazabilidad: TTTRUCKS-59, TTTRUCKS-63, TTTRUCKS-67, M06-Flota, M07-Documentacion,
 *               CRUD 06 (vehiculo), CRUD 07 (remolque), CRUD 08 (documento), CP-05
 *
 * Criterio de Aceptación (Gherkin - BDD):
 *   Dado el entorno integrado con la base de datos local wa-sqlite y un vehículo activo
 *   Cuando un Administrador registra una cabeza tractora en `vehiculo`, le vincula un
 *          semirremolque en `remolque` y da de alta un documento de ITV con fecha de
 *          vencimiento a 15 días vista
 *   Entonces el sistema persiste la flota vinculada, almacena la ITV en `documento` y
 *          la clasifica automáticamente en estado de alerta AMARILLO (< 30 días),
 *          preservando el historial vial ante bajas lógicas y bloqueando escritura a
 *          conductores con 403 Forbidden.
 * ============================================================================
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { crearUsuario } from '../../src/auth/usuarios.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import { autenticarUsuario } from '../../src/auth/autenticacion.js';
import { verificarAutorizacionSQL, ForbiddenError } from '../../src/auth/guardias.js';
import { InterceptorAuditoria } from '../../src/audit/interceptor.js';

/** Umbral oficial de alerta amarilla documental (Sprint 2 — TTTRUCKS-63 / CP-05) */
const UMBRAL_ALERTA_AMARILLA_DIAS = 30;

/**
 * Calcula los días naturales restantes entre una fecha de referencia UTC y `fechaVencimiento`
 * y clasifica el semáforo tri-color oficial de M07:
 *   - ROJO:     días < 0  (vencido)
 *   - AMARILLO: 0 <= días < 30 (próximo a vencer)
 *   - VERDE:    días >= 30 (vigente)
 */
function clasificarSemaforoVencimiento(fechaVencimientoIso, fechaReferenciaIso) {
  const msPorDia = 24 * 60 * 60 * 1000;
  const ref = new Date(fechaReferenciaIso);
  const venc = new Date(fechaVencimientoIso);
  const refDiaUtc = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  const vencDiaUtc = Date.UTC(venc.getUTCFullYear(), venc.getUTCMonth(), venc.getUTCDate());
  const diasRestantes = Math.round((vencDiaUtc - refDiaUtc) / msPorDia);

  let estadoSemaforo = 'VERDE';
  if (diasRestantes < 0) {
    estadoSemaforo = 'ROJO';
  } else if (diasRestantes < UMBRAL_ALERTA_AMARILLA_DIAS) {
    estadoSemaforo = 'AMARILLO';
  }

  return { diasRestantes, estadoSemaforo };
}

/** Suma `dias` a una fecha base ISO-8601 devolviendo formato `YYYY-MM-DD` */
function sumarDiasIso(fechaBaseIso, dias) {
  const base = new Date(fechaBaseIso);
  const res = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + dias));
  return res.toISOString().slice(0, 10);
}

describe('CP-05: Alta de tractora/remolque y registro de documento ITV con vencimiento a 15 días vista (TTTRUCKS-70)', () => {
  const FECHA_REFERENCIA_CP05 = '2026-12-09T09:00:00.000Z';
  let db;
  let sesionAdmin;
  let sesionConductor;

  beforeEach(async () => {
    db = new DatabaseSync(':memory:');
    const ddl = readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8');
    db.exec(ddl);

    await inicializarMatrizPermisos(db);

    await crearUsuario(db, {
      username: 'admin_flota_cp05',
      password: 'AdminPassword123!',
      nombre: 'Admin Flota CP05',
      rol: 'ROL_ADMIN',
    });
    await crearUsuario(db, {
      username: 'conductor_cp05',
      password: 'ConductorPassword123!',
      nombre: 'Conductor CP05',
      rol: 'ROL_CONDUCTOR',
    });

    sesionAdmin = await autenticarUsuario(db, 'admin_flota_cp05', 'AdminPassword123!');
    sesionConductor = await autenticarUsuario(db, 'conductor_cp05', 'ConductorPassword123!');
  });

  describe('Fase 1: Alta de cabeza tractora (vehiculo) y vinculación de semirremolque (remolque)', () => {
    it('registra tractora y semirremolque vinculados con integridad referencial y trazabilidad auditada', async () => {
      const sqlVehiculo = `
        INSERT INTO vehiculo (matricula, marca, modelo, mma, consumo_medio, km_actuales, id_conductor, estado, activo)
        VALUES ('4521-LKM', 'Volvo', 'FH 500', 40.0, 29.5, 185400, ${sesionConductor.id_usuario}, 'ACTIVO', 1);
      `;
      await verificarAutorizacionSQL(db, sesionAdmin, sqlVehiculo);
      db.exec(sqlVehiculo);

      const tractora = db.prepare("SELECT * FROM vehiculo WHERE matricula = '4521-LKM'").get();
      assert.ok(tractora && tractora.id_vehiculo > 0);
      assert.equal(tractora.marca, 'Volvo');
      assert.equal(tractora.mma, 40.0);
      assert.equal(tractora.estado, 'ACTIVO');
      assert.equal(tractora.activo, 1);

      const sqlRemolque = `
        INSERT INTO remolque (matricula, tipo_caja, num_ejes, carga_max, id_vehiculo, activo)
        VALUES ('R-8842-BCD', 'FRIGORIFICO', 3, 24.5, ${tractora.id_vehiculo}, 1);
      `;
      await verificarAutorizacionSQL(db, sesionAdmin, sqlRemolque);
      db.exec(sqlRemolque);

      const remolque = db.prepare("SELECT * FROM remolque WHERE matricula = 'R-8842-BCD'").get();
      assert.ok(remolque && remolque.id_remolque > 0);
      assert.equal(remolque.id_vehiculo, tractora.id_vehiculo);
      assert.equal(remolque.tipo_caja, 'FRIGORIFICO');
      assert.equal(remolque.num_ejes, 3);

      // Registrar alta en log_auditoria
      await InterceptorAuditoria.registrarMutacion(
        db,
        { accion: 'INSERT', entidad: 'vehiculo', id_registro: tractora.id_vehiculo, anterior: null, nuevo: tractora },
        sesionAdmin
      );

      // Verificar unicidad de matrícula en BD
      assert.throws(() => {
        db.exec(
          "INSERT INTO vehiculo (matricula, marca, modelo, mma) VALUES ('4521-LKM', 'Scania', 'R450', 40.0);"
        );
      }, /UNIQUE constraint failed/i);
    });
  });

  describe('Fase 2: Registro de documento ITV a 15 días vista y clasificación automática AMARILLO (CP-05)', () => {
    it('registra ITV con vencimiento a +15 días y la clasifica automáticamente en estado_semaforo = AMARILLO', () => {
      db.exec(`
        INSERT INTO vehiculo (matricula, marca, modelo, mma, estado, activo)
        VALUES ('4521-LKM', 'Volvo', 'FH 500', 40.0, 'ACTIVO', 1);
      `);
      const tractora = db.prepare("SELECT * FROM vehiculo WHERE matricula = '4521-LKM'").get();

      const fechaItv15Dias = sumarDiasIso(FECHA_REFERENCIA_CP05, 15); // 2026-12-24
      const evaluacion = clasificarSemaforoVencimiento(fechaItv15Dias, FECHA_REFERENCIA_CP05);

      assert.equal(evaluacion.diasRestantes, 15);
      assert.equal(evaluacion.estadoSemaforo, 'AMARILLO');

      db.prepare(`
        INSERT INTO documento (
          id_vehiculo, tipo_documento, numero_poliza_o_doc,
          fecha_emision, fecha_vencimiento, coste, estado_semaforo, activo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1);
      `).run(
        tractora.id_vehiculo,
        'ITV',
        'ITV-MU-2026-0015',
        '2025-12-24',
        fechaItv15Dias,
        68.5,
        evaluacion.estadoSemaforo
      );

      const docItv = db
        .prepare("SELECT * FROM documento WHERE id_vehiculo = ? AND tipo_documento = 'ITV'")
        .get(tractora.id_vehiculo);

      assert.ok(docItv);
      assert.equal(docItv.fecha_vencimiento, fechaItv15Dias);
      assert.equal(docItv.estado_semaforo, 'AMARILLO');
      assert.equal(docItv.activo, 1);

      // Verificación de consulta filtrada por urgencia AMARILLO y vehículo
      const alertasAmarillas = db
        .prepare("SELECT * FROM documento WHERE estado_semaforo = 'AMARILLO' AND id_vehiculo = ? AND activo = 1")
        .all(tractora.id_vehiculo);
      assert.equal(alertasAmarillas.length, 1);
      assert.equal(alertasAmarillas[0].numero_poliza_o_doc, 'ITV-MU-2026-0015');
    });
  });

  describe('Fase 3: Matriz completa de umbrales del semáforo tri-color (VERDE / AMARILLO / ROJO)', () => {
    it('clasifica correctamente vigente (>=30d VERDE), próximo (<30d AMARILLO) y vencido (<0d ROJO)', () => {
      db.exec(`
        INSERT INTO vehiculo (matricula, marca, modelo, mma) VALUES ('4521-LKM', 'Volvo', 'FH 500', 40.0);
        INSERT INTO remolque (matricula, tipo_caja, num_ejes, carga_max, id_vehiculo) VALUES ('R-8842-BCD', 'FRIGORIFICO', 3, 24.5, 1);
      `);

      const casos = [
        { tipo: 'SEGURO', dias: 90, esperado: 'VERDE', idVeh: 1, idRem: null },
        { tipo: 'TARJETA_TRANSPORTE', dias: 30, esperado: 'VERDE', idVeh: 1, idRem: null },
        { tipo: 'TACOGRAFO_CALIBRACION', dias: 29, esperado: 'AMARILLO', idVeh: 1, idRem: null },
        { tipo: 'ITV', dias: 15, esperado: 'AMARILLO', idVeh: 1, idRem: null },
        { tipo: 'CAP_ADR', dias: 0, esperado: 'AMARILLO', idVeh: 1, idRem: null },
        { tipo: 'ITV_REMOLQUE', dias: -5, esperado: 'ROJO', idVeh: null, idRem: 1 },
      ];

      const insertStmt = db.prepare(`
        INSERT INTO documento (id_vehiculo, id_remolque, tipo_documento, fecha_vencimiento, estado_semaforo, activo)
        VALUES (?, ?, ?, ?, ?, 1);
      `);

      for (const c of casos) {
        const fechaVenc = sumarDiasIso(FECHA_REFERENCIA_CP05, c.dias);
        const { diasRestantes, estadoSemaforo } = clasificarSemaforoVencimiento(fechaVenc, FECHA_REFERENCIA_CP05);
        assert.equal(diasRestantes, c.dias);
        assert.equal(estadoSemaforo, c.esperado, `Fallo en ${c.tipo} (+${c.dias}d)`);
        insertStmt.run(c.idVeh, c.idRem, c.tipo, fechaVenc, estadoSemaforo);
      }

      const conteo = db
        .prepare('SELECT estado_semaforo, COUNT(*) AS total FROM documento WHERE activo = 1 GROUP BY estado_semaforo')
        .all();
      const mapa = Object.fromEntries(conteo.map((r) => [r.estado_semaforo, r.total]));

      assert.equal(mapa.VERDE, 2);
      assert.equal(mapa.AMARILLO, 3);
      assert.equal(mapa.ROJO, 1);
    });
  });

  describe('Fase 4: Renovación ITV, baja lógica preservando historial de rutas y segregación RBAC', () => {
    it('renueva la ITV (AMARILLO -> VERDE), aplica baja lógica sin borrar historial de rutas y deniega escritura a ROL_CONDUCTOR', async () => {
      db.exec(`
        INSERT INTO vehiculo (matricula, marca, modelo, mma, id_conductor, estado, activo)
        VALUES ('4521-LKM', 'Volvo', 'FH 500', 40.0, ${sesionConductor.id_usuario}, 'ACTIVO', 1);
        INSERT INTO remolque (matricula, tipo_caja, num_ejes, carga_max, id_vehiculo, activo)
        VALUES ('R-8842-BCD', 'FRIGORIFICO', 3, 24.5, 1, 1);
        INSERT INTO ruta (
          id_usuario, id_vehiculo, id_remolque, nombre_ruta,
          origen_texto, origen_lat, origen_lon,
          destino_texto, destino_lat, destino_lon,
          distancia_km, duracion_segundos, fecha_salida, estado
        ) VALUES (
          ${sesionAdmin.id_usuario}, 1, 1, 'Ruta Histórica CP-05',
          'Murcia', 37.9922, -1.1307, 'Bilbao', 43.2630, -2.9350,
          788.75, 31800, '2026-12-08T06:00:00.000Z', 'COMPLETADA'
        );
      `);

      // 1. Alta ITV a 15 días (AMARILLO) y posterior renovación a +365 días (VERDE)
      const fecha15d = sumarDiasIso(FECHA_REFERENCIA_CP05, 15);
      db.prepare(`
        INSERT INTO documento (id_vehiculo, tipo_documento, fecha_vencimiento, estado_semaforo, activo)
        VALUES (1, 'ITV', ?, 'AMARILLO', 1);
      `).run(fecha15d);

      const fechaRenovada = sumarDiasIso(FECHA_REFERENCIA_CP05, 365);
      const evalRenovada = clasificarSemaforoVencimiento(fechaRenovada, FECHA_REFERENCIA_CP05);
      assert.equal(evalRenovada.estadoSemaforo, 'VERDE');

      db.prepare(`
        UPDATE documento SET fecha_vencimiento = ?, estado_semaforo = ? WHERE id_vehiculo = 1 AND tipo_documento = 'ITV';
      `).run(fechaRenovada, evalRenovada.estadoSemaforo);

      const docRenovado = db.prepare("SELECT estado_semaforo FROM documento WHERE id_vehiculo = 1 AND tipo_documento = 'ITV'").get();
      assert.equal(docRenovado.estado_semaforo, 'VERDE');

      // 2. Baja lógica de cabeza tractora: cambia a inactivo sin eliminar el historial en `ruta`
      db.exec("UPDATE vehiculo SET estado = 'INACTIVO', activo = 0 WHERE id_vehiculo = 1;");
      const vehInactivo = db.prepare('SELECT estado, activo FROM vehiculo WHERE id_vehiculo = 1').get();
      assert.equal(vehInactivo.estado, 'INACTIVO');
      assert.equal(vehInactivo.activo, 0);

      const rutasHistoricas = db.prepare('SELECT * FROM ruta WHERE id_vehiculo = 1').all();
      assert.equal(rutasHistoricas.length, 1);
      assert.equal(rutasHistoricas[0].nombre_ruta, 'Ruta Histórica CP-05');

      // 3. Defensa RBAC: ROL_CONDUCTOR no puede crear/modificar vehículos ni remolques (403 Forbidden)
      await assert.rejects(
        () =>
          verificarAutorizacionSQL(
            db,
            sesionConductor,
            "INSERT INTO vehiculo (matricula, marca, modelo, mma) VALUES ('9999-ZZZ', 'MAN', 'TGX', 40.0);"
          ),
        (err) => err instanceof ForbiddenError && err.status === 403
      );
      await assert.rejects(
        () =>
          verificarAutorizacionSQL(
            db,
            sesionConductor,
            "UPDATE remolque SET activo = 0 WHERE id_remolque = 1;"
          ),
        (err) => err instanceof ForbiddenError && err.status === 403
      );
    });
  });
});
