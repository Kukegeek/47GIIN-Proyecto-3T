import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  validarDNI,
  validarNIE,
  validarCIFEstricto,
  validarDniNieCif,
  validarEmailEstricto,
  validarPasswordSegura,
  validarMatriculaEuropeaES,
  indiceSerieMatriculaDGT,
  ajustarFechaValida,
} from '../../src/validacion/validadores-espanoles.js';
import { crearUsuario } from '../../src/auth/usuarios.js';
import { autenticarConEmail, GestorSesion } from '../../src/auth/autenticacion.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import { activarInmutabilidad } from '../../src/audit/inmutabilidad.js';
import { crearOrganizacionAuditada } from '../../src/organizacion/organizacion.js';
import { crearVehiculoAuditado } from '../../src/flota/vehiculo-crud.js';

const schemaSql = readFileSync(resolve('sql/schema.sql'), 'utf8');

function crearDbPrueba() {
  const db = new DatabaseSync(':memory:');
  db.exec(schemaSql);
  return db;
}

describe('Validadores oficiales españoles (DNI/NIE/CIF, Email, Matrícula DGT) y Auditoría de Login', () => {
  let db;
  let adminSesion;

  beforeEach(async () => {
    db = crearDbPrueba();
    await activarInmutabilidad(db);
    await inicializarMatrizPermisos(db);
    await crearUsuario(
      db,
      {
        username: 'admin_3t',
        password: 'AdminPassword123!',
        nombre: 'Jesús',
        apellidos: 'Navarro',
        email: 'admin@ticktocktrucks.es',
        rol: 'ROL_ADMIN',
        dni: '12345678Z',
      },
      { validacionEstricta: true }
    );
    adminSesion = await autenticarConEmail(db, 'admin@ticktocktrucks.es', 'AdminPassword123!', {
      gestor: new GestorSesion(),
    });
  });

  it('valida letras oficiales de DNI y NIE (módulo 23) y rechaza letras incorrectas', () => {
    assert.equal(validarDNI('12345678Z').valido, true);
    assert.equal(validarDNI('00000000T').valido, true);

    const dniMalo = validarDNI('12345678A');
    assert.equal(dniMalo.valido, false);
    assert.equal(dniMalo.letraEsperada, 'Z');
    assert.match(dniMalo.error, /debería ser "Z"/);

    assert.equal(validarNIE('X1234567L').valido, true);
    assert.equal(validarNIE('Y2345678Z').valido, true);
    const nieMalo = validarNIE('X1234567A');
    assert.equal(nieMalo.valido, false);
    assert.equal(nieMalo.letraEsperada, 'L');
  });

  it('valida algoritmo oficial AEAT de CIF español y bloquea dígito/letra de control erróneo en organización', async () => {
    // B12345674 -> suma pares (2+4+6=12) + impares (2+6+1+5=14 -> 2*1=2, 2*3=6, 2*5=10->1, 2*7=14->5 => 14) = 26 -> control = 4
    assert.equal(validarCIFEstricto('B12345674').valido, true);
    assert.equal(validarCIFEstricto('A28015865').valido, true);
    assert.equal(validarCIFEstricto('Q2818002D').valido, true);

    const cifInvalido = validarCIFEstricto('B12345678');
    assert.equal(cifInvalido.valido, false);
    assert.equal(cifInvalido.controlEsperado, '4');

    // Alta estricta rechaza CIF con letra/dígito de control inválido
    await assert.rejects(
      () =>
        crearOrganizacionAuditada(
          db,
          adminSesion,
          { cif: 'B12345678', razon_social: 'Transportes Erróneos SL', email: 'info@empresa.es' },
          { validacionEstricta: true }
        ),
      /control del CIF/i
    );

    // Alta estricta acepta CIF válido
    const org = await crearOrganizacionAuditada(
      db,
      adminSesion,
      { cif: 'B12345674', razon_social: 'Transportes 3T Ibérica SL', email: 'flota@empresa.es' },
      { validacionEstricta: true }
    );
    assert.equal(org.cif, 'B12345674');
    assert.equal(validarDniNieCif('B12345674').tipo, 'CIF');
  });

  it('valida formato estricto de email (@, dominio, extensión .es/.com), existencia en BBDD y audita logins correctos y erróneos', async () => {
    assert.equal(validarEmailEstricto('conductor@empresa.es').valido, true);
    assert.equal(validarEmailEstricto('flota.ops@ticktocktrucks.com').valido, true);

    assert.equal(validarEmailEstricto('sin-arroba.es').valido, false);
    assert.equal(validarEmailEstricto('usuario@dominio').valido, false);
    assert.equal(validarEmailEstricto('usuario@dominio.zzzz').valido, false);
    assert.equal(validarEmailEstricto('a@@b.es').valido, false);

    // 1) Intento con formato inválido -> error + registro en log_auditoria
    await assert.rejects(
      () => autenticarConEmail(db, 'correo-sin-arroba.es', '123456', { gestor: new GestorSesion() }),
      /símbolo "@"/i
    );

    // 2) Intento con email válido no registrado en BBDD -> error + registro en log_auditoria
    await assert.rejects(
      () => autenticarConEmail(db, 'noexiste@transporte.es', '123456', { gestor: new GestorSesion() }),
      /no está registrado en la base de datos/i
    );

    // 3) Intento con email registrado y contraseña que no cumple política (>=8, Mayús, minús, núm, especial) -> error + auditoría
    await assert.rejects(
      () => autenticarConEmail(db, 'admin@ticktocktrucks.es', 'abc123', { gestor: new GestorSesion() }),
      /Contraseña insegura/i
    );

    // 4) Intento con email registrado y contraseña robusta pero incorrecta -> error + registro en log_auditoria
    await assert.rejects(
      () => autenticarConEmail(db, 'admin@ticktocktrucks.es', 'ClaveEquivocada1!', { gestor: new GestorSesion() }),
      /Contraseña incorrecta/i
    );

    // Verificar en log_auditoria que figuran tanto el login correcto (beforeEach) como los 4 intentos erróneos
    const logs = db.prepare("SELECT username, rol_ejecutor, accion, valor_nuevo FROM log_auditoria WHERE accion = 'LOGIN' ORDER BY id_log ASC;").all();
    assert.equal(logs.length, 5);

    const parsed = logs.map((l) => JSON.parse(l.valor_nuevo));
    assert.equal(parsed[0].resultado, 'EXITO');
    assert.equal(parsed[0].motivo, 'IDENTIFICACION_CORRECTA');
    assert.equal(parsed[1].resultado, 'ERROR');
    assert.equal(parsed[1].motivo, 'EMAIL_FORMATO_INVALIDO');
    assert.equal(parsed[2].resultado, 'ERROR');
    assert.equal(parsed[2].motivo, 'EMAIL_NO_REGISTRADO');
    assert.equal(parsed[3].resultado, 'ERROR');
    assert.equal(parsed[3].motivo, 'PASSWORD_POLITICA_INVALIDA');
    assert.equal(parsed[4].resultado, 'ERROR');
    assert.equal(parsed[4].motivo, 'PASSWORD_INCORRECTA');
  });

  it('valida política estricta de contraseña (>=8 dígitos, mayúscula, minúscula, número y carácter especial) en login y alta de usuario', async () => {
    assert.equal(validarPasswordSegura('Admin3T2026!').valido, true);
    assert.equal(validarPasswordSegura('Ab1!567').valido, false); // < 8 chars
    assert.equal(validarPasswordSegura('admin2026!').valido, false); // sin mayúscula
    assert.equal(validarPasswordSegura('ADMIN2026!').valido, false); // sin minúscula
    assert.equal(validarPasswordSegura('AdminPass!').valido, false); // sin número
    assert.equal(validarPasswordSegura('Admin2026').valido, false); // sin carácter especial

    await assert.rejects(
      () =>
        crearUsuario(
          db,
          {
            username: 'op_debil',
            password: 'password123',
            nombre: 'Operador Débil',
            email: 'debil@ticktocktrucks.es',
            rol: 'ROL_CONDUCTOR',
            dni: '00000000T',
          },
          { validacionEstricta: true }
        ),
      /Contraseña insegura/i
    );
  });

  it('valida matrícula europea/española DGT (4 números + 3 consonantes válidas) y bloquea vocales, Ñ/Q y series futuras (ej. MCD válida vs TDS rechazada)', async () => {
    // Series ya emitidas (válidas)
    assert.equal(validarMatriculaEuropeaES('1234 MCD').valido, true);
    assert.equal(validarMatriculaEuropeaES('4520-NBJ').valido, true);
    assert.equal(validarMatriculaEuropeaES('0001BBB').normalizado, '0001-BBB');
    assert.ok(indiceSerieMatriculaDGT('MCD') < indiceSerieMatriculaDGT('TDS'));

    // Vocales (A, E, I, O, U) y letras prohibidas (Ñ, Q) rechazadas
    const conVocal = validarMatriculaEuropeaES('1234 ABC');
    assert.equal(conVocal.valido, false);
    assert.match(conVocal.error, /no admitidas por la DGT/i);

    const conQ = validarMatriculaEuropeaES('4455 QRT');
    assert.equal(conQ.valido, false);
    assert.match(conQ.error, /Q/);

    const conEnie = validarMatriculaEuropeaES('4455 ÑBC');
    assert.equal(conEnie.valido, false);

    // Serie futura aún no emitida (ej. TDS cuando serie máxima es NNZ o MCD)
    const futura = validarMatriculaEuropeaES('8899 TDS');
    assert.equal(futura.valido, false);
    assert.match(futura.error, /aún no ha sido emitida/i);

    const futuraConTechoMCD = validarMatriculaEuropeaES('8899 TDS', { serieMaxima: 'MCD' });
    assert.equal(futuraConTechoMCD.valido, false);
    assert.equal(validarMatriculaEuropeaES('8899 MCD', { serieMaxima: 'MCD' }).valido, true);

    // Integración directa en CRUD 06 vehiculo con validacionEstricta: true
    await assert.rejects(
      () =>
        crearVehiculoAuditado(
          db,
          adminSesion,
          { matricula: '4821 TDS', marca: 'Scania', modelo: 'R450', mma: 40 },
          { validacionEstricta: true }
        ),
      /aún no ha sido emitida/i
    );

    const v = await crearVehiculoAuditado(
      db,
      adminSesion,
      { matricula: '4821 MCD', marca: 'Scania', modelo: 'R450', mma: 40, km_actuales: 120000 },
      { validacionEstricta: true }
    );
    assert.equal(v.matricula, '4821-MCD');
  });

  it('ajusta fechas de calendario inválidas (31 feb -> 28/29, 31 jun -> 30) para documentos y revisiones', () => {
    const feb26 = ajustarFechaValida('2026-02-31');
    assert.equal(feb26.valido, true);
    assert.equal(feb26.ajustada, true);
    assert.equal(feb26.normalizado, '2026-02-28');

    const feb28Bisiesto = ajustarFechaValida('2028-02-31');
    assert.equal(feb28Bisiesto.valido, true);
    assert.equal(feb28Bisiesto.ajustada, true);
    assert.equal(feb28Bisiesto.normalizado, '2028-02-29');

    const jun = ajustarFechaValida('2026-06-31');
    assert.equal(jun.valido, true);
    assert.equal(jun.ajustada, true);
    assert.equal(jun.normalizado, '2026-06-30');

    const ddmmyyyy = ajustarFechaValida('31/04/2026');
    assert.equal(ddmmyyyy.normalizado, '2026-04-30');
    assert.equal(ddmmyyyy.ajustada, true);
  });
});
