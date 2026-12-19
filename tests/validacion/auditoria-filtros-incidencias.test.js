import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { crearUsuario } from '../../src/auth/usuarios.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import { autenticarConEmail, GestorSesion } from '../../src/auth/autenticacion.js';
import { crearVehiculoAuditado } from '../../src/flota/vehiculo-crud.js';
import {
  registrarIncidenciaAuditoria,
  filtrarLogsAuditoria,
  filtrarLogsAuditoriaPorRol,
  enriquecerRegistroAuditoria,
  formatearDatosIntroducidos,
} from '../../src/audit/filtros-auditoria.js';

function crearDbPrueba() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(resolve('sql/schema.sql'), 'utf8'));
  return db;
}

describe('Auditoría avanzada: filtros por fecha/tipo, IP pública y datos introducidos', () => {
  it('registra IP pública y datos introducidos en login correcto/incorrecto, alta vehículo y errores de matrícula, DNI y CIF', async () => {
    const db = crearDbPrueba();
    await inicializarMatrizPermisos(db);
    const ip = '85.136.42.19';

    const admin = await crearUsuario(
      db,
      {
        username: 'admin_aud',
        password: 'PasswordSegura1!',
        nombre: 'Jesús',
        email: 'admin@3t-auditoria.es',
        rol: 'ROL_ADMIN',
        dni: '12345678Z',
      },
      { validacionEstricta: true }
    );

    const gestor = new GestorSesion();

    // 1. Login incorrecto (email no registrado)
    await assert.rejects(() =>
      autenticarConEmail(db, 'intruso@desconocido.es', 'ClaveErronea', {
        gestor,
        ip_publica: ip,
      })
    );

    // 2. Login correcto
    const sesion = await autenticarConEmail(db, 'admin@3t-auditoria.es', 'PasswordSegura1!', {
      gestor,
      ip_publica: ip,
    });
    assert.equal(sesion.ip_publica, ip);

    // 3. Registro nuevo vehículo válido (con IP pública en sesión)
    await crearVehiculoAuditado(
      db,
      sesion,
      { matricula: '4821-MCD', marca: 'Scania', modelo: 'R450', mma: 40, km_actuales: 10000, consumo_medio: 29.5 },
      { validacionEstricta: true }
    );

    // 4. Incidencias de validación (Matrícula futura TDS, DNI erróneo, CIF erróneo)
    await registrarIncidenciaAuditoria(
      db,
      {
        tipo_incidencia: 'MATRICULA_ERRONEA',
        entidad: 'vehiculo',
        accion: 'INSERT',
        resultado: 'ERROR',
        motivo: 'Serie TDS aún no emitida por la DGT',
        ip_publica: ip,
        datos_introducidos: { matricula: '5120 TDS', marca: 'Mercedes', modelo: 'Actros' },
      },
      sesion
    );

    await registrarIncidenciaAuditoria(
      db,
      {
        tipo_incidencia: 'DNI_NIE_ERRONEO',
        entidad: 'usuario',
        accion: 'INSERT',
        resultado: 'ERROR',
        motivo: 'Letra de control de DNI incorrecta (esperada Z)',
        ip_publica: ip,
        datos_introducidos: { username: 'nuevo_op', dni: '12345678A', email: 'op@3t.es' },
      },
      sesion
    );

    await registrarIncidenciaAuditoria(
      db,
      {
        tipo_incidencia: 'CIF_ERRONEO',
        entidad: 'organizacion',
        accion: 'UPDATE',
        resultado: 'ERROR',
        motivo: 'Dígito de control CIF AEAT incorrecto (esperado 4)',
        ip_publica: ip,
        datos_introducidos: { cif: 'B12345678', razon_social: 'Transportes 3T S.L.' },
      },
      sesion
    );

    const logs = db.prepare('SELECT * FROM log_auditoria ORDER BY id_log ASC;').all();
    assert.equal(logs.length, 6);

    // Verificar que TODOS tienen IP pública y datos introducidos
    for (const row of logs) {
      const enr = enriquecerRegistroAuditoria(row);
      assert.equal(enr.ip_publica, ip);
      assert.ok(enr.datos_introducidos && typeof enr.datos_introducidos === 'object');
      assert.ok(formatearDatosIntroducidos(enr.datos_introducidos).length > 3);
    }

    // Filtrado por tipo de incidencia
    assert.equal(filtrarLogsAuditoria(logs, { tipoIncidencia: 'LOGIN_INCORRECTO' }).length, 1);
    assert.equal(filtrarLogsAuditoria(logs, { tipoIncidencia: 'LOGIN_CORRECTO' }).length, 1);
    assert.equal(filtrarLogsAuditoria(logs, { tipoIncidencia: 'NUEVO_VEHICULO' }).length, 1);
    assert.equal(filtrarLogsAuditoria(logs, { tipoIncidencia: 'MATRICULA_ERRONEA' }).length, 1);
    assert.equal(filtrarLogsAuditoria(logs, { tipoIncidencia: 'DNI_NIE_ERRONEO' }).length, 1);
    assert.equal(filtrarLogsAuditoria(logs, { tipoIncidencia: 'CIF_ERRONEO' }).length, 1);

    // Filtrado por búsqueda libre (matrícula, CIF, IP)
    assert.equal(filtrarLogsAuditoria(logs, { textoBusqueda: '5120 TDS' }).length, 1);
    assert.equal(filtrarLogsAuditoria(logs, { textoBusqueda: 'B12345678' }).length, 1);
    assert.equal(filtrarLogsAuditoria(logs, { textoBusqueda: ip }).length, 6);
  });

  it('filtra correctamente por rango de fechas (fechaDesde y fechaHasta inclusivos)', () => {
    const mockLogs = [
      { id_log: 1, accion: 'LOGIN', entidad: 'usuario', username: 'u1', rol_ejecutor: 'ANONIMO', timestamp_utc: '2026-12-10T09:00:00.000Z', valor_nuevo: JSON.stringify({ tipo_incidencia: 'LOGIN_INCORRECTO', ip_publica: '80.1.1.1', datos_introducidos: { email: 'a@b.es' } }) },
      { id_log: 2, accion: 'INSERT', entidad: 'vehiculo', username: 'admin', rol_ejecutor: 'ROL_ADMIN', timestamp_utc: '2026-12-15T12:30:00.000Z', valor_nuevo: JSON.stringify({ tipo_incidencia: 'MATRICULA_ERRONEA', ip_publica: '80.1.1.2', datos_introducidos: { matricula: '5120 TDS' } }) },
      { id_log: 3, accion: 'UPDATE', entidad: 'organizacion', username: 'admin', rol_ejecutor: 'ROL_ADMIN', timestamp_utc: '2026-12-20T18:45:00.000Z', valor_nuevo: JSON.stringify({ tipo_incidencia: 'CIF_ERRONEO', ip_publica: '80.1.1.3', datos_introducidos: { cif: 'B12345678' } }) },
    ];

    assert.equal(filtrarLogsAuditoria(mockLogs, { fechaDesde: '2026-12-12', fechaHasta: '2026-12-18' }).length, 1);
    assert.equal(filtrarLogsAuditoria(mockLogs, { fechaDesde: '2026-12-15' }).length, 2);
    assert.equal(filtrarLogsAuditoria(mockLogs, { fechaHasta: '2026-12-15' }).length, 2);
    assert.equal(filtrarLogsAuditoria(mockLogs, { fechaDesde: '2026-12-21' }).length, 0);
  });

  it('restringe la auditoría del conductor solo a su usuario, sus consultas y logins correctos (sin logins erróneos ni admin)', () => {
    const mockLogs = [
      { id_log: 1, id_usuario: 1, username: 'admin_3t', rol_ejecutor: 'ROL_ADMIN', accion: 'LOGIN', entidad: 'usuario', valor_nuevo: JSON.stringify({ tipo_incidencia: 'LOGIN_CORRECTO', resultado: 'EXITO' }) },
      { id_log: 2, id_usuario: 2, username: 'conductor_1', rol_ejecutor: 'ROL_CONDUCTOR', accion: 'LOGIN', entidad: 'usuario', valor_nuevo: JSON.stringify({ tipo_incidencia: 'LOGIN_INCORRECTO', resultado: 'ERROR' }) },
      { id_log: 3, id_usuario: null, username: 'intruso@3t.es', rol_ejecutor: 'ANONIMO', accion: 'LOGIN', entidad: 'usuario', valor_nuevo: JSON.stringify({ tipo_incidencia: 'LOGIN_INCORRECTO', resultado: 'ERROR' }) },
      { id_log: 4, id_usuario: 2, username: 'conductor_1', rol_ejecutor: 'ROL_CONDUCTOR', accion: 'LOGIN', entidad: 'usuario', valor_nuevo: JSON.stringify({ tipo_incidencia: 'LOGIN_CORRECTO', resultado: 'EXITO' }) },
      { id_log: 5, id_usuario: 2, username: 'conductor_1', rol_ejecutor: 'ROL_CONDUCTOR', accion: 'INSERT', entidad: 'ruta', valor_nuevo: JSON.stringify({ tipo_incidencia: 'CONSULTA_RUTA', resultado: 'EXITO' }) },
      { id_log: 6, id_usuario: 1, username: 'admin_3t', rol_ejecutor: 'ROL_ADMIN', accion: 'INSERT', entidad: 'ruta', valor_nuevo: JSON.stringify({ tipo_incidencia: 'CONSULTA_RUTA', resultado: 'EXITO' }) },
    ];

    const sesionConductor = { id_usuario: 2, username: 'conductor_1', rol: 'ROL_CONDUCTOR' };
    const visiblesConductor = filtrarLogsAuditoriaPorRol(mockLogs, sesionConductor);
    assert.deepEqual(visiblesConductor.map((l) => l.id_log), [4, 5]);

    const sesionAdmin = { id_usuario: 1, username: 'admin_3t', rol: 'ROL_ADMIN' };
    const visiblesAdmin = filtrarLogsAuditoriaPorRol(mockLogs, sesionAdmin);
    assert.equal(visiblesAdmin.length, 6);
  });
});
