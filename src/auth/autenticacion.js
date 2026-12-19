// Servicio de autenticación criptográfica y gestión de sesión activa (TTTRUCKS-25: Subtarea TTTRUCKS-28)
// Valida credenciales con SHA-256 + salt, gestiona el ciclo de vida de la sesión y actualiza ultimo_login.

import { verificarPassword } from './crypto.js';
import { obtenerUsuarioPorUsername, obtenerUsuarioPorEmail } from './usuarios.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';
import { validarEmailEstricto, validarPasswordSegura } from '../validacion/validadores-espanoles.js';

// Helper para escapar cadenas SQL
function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

/**
 * Ejecuta una sentencia de mutación en SqliteClient o DatabaseSync
 */
async function ejecutarDB(db, sql) {
  if (typeof db.ejecutar === 'function') {
    return db.ejecutar(sql);
  }
  if (typeof db.exec === 'function') {
    return db.exec(sql);
  }
  throw new Error('Cliente de base de datos no compatible');
}

/**
 * Gestor en memoria para la sesión activa del usuario
 */
export class GestorSesion {
  constructor() {
    this._sesion = null;
  }

  /**
   * Establece una nueva sesión activa
   * @param {object} sesion
   */
  iniciar(sesion) {
    if (!sesion || !sesion.id_usuario || !sesion.username || !sesion.rol) {
      throw new Error('Estructura de sesión inválida: se requieren id_usuario, username y rol.');
    }
    const timestampActual = new Date().toISOString();
    this._sesion = {
      ...sesion,
      iniciada_en: sesion.iniciada_en || timestampActual,
      ultimo_acceso: sesion.ultimo_acceso || timestampActual
    };
    return this._sesion;
  }

  /**
   * Finaliza la sesión activa
   */
  cerrar() {
    this._sesion = null;
  }

  /**
   * Comprueba si existe una sesión activa actualmente
   * @returns {boolean}
   */
  estaAutenticado() {
    return this._sesion !== null;
  }

  /**
   * Devuelve la sesión activa actual o null
   * @returns {object|null}
   */
  obtener() {
    return this._sesion;
  }

  /**
   * Actualiza la marca temporal de último acceso de la sesión
   */
  renovarActividad() {
    if (this._sesion) {
      this._sesion.ultimo_acceso = new Date().toISOString();
    }
  }
}

// Instancia singleton por defecto para la aplicación
export const gestorSesion = new GestorSesion();

/**
 * Valida credenciales contra la base de datos sin alterar la sesión activa
 * @param {object} db - Cliente SQLite o DatabaseSync
 * @param {string} username - Nombre de usuario
 * @param {string} password - Contraseña en texto plano
 * @returns {Promise<object>} Datos del usuario verificado (sin salt ni hash)
 */
export async function validarCredenciales(db, username, password) {
  if (!username || typeof username !== 'string' || !username.trim()) {
    throw new Error('Credenciales inválidas');
  }
  if (!password || typeof password !== 'string' || !password) {
    throw new Error('Credenciales inválidas');
  }

  const usuario = await obtenerUsuarioPorUsername(db, username.trim());
  if (!usuario) {
    throw new Error('Credenciales inválidas');
  }

  if (Number(usuario.activo) !== 1) {
    throw new Error('El usuario está inactivo o bloqueado.');
  }

  const esValida = await verificarPassword(password, usuario.salt, usuario.password_hash);
  if (!esValida) {
    throw new Error('Credenciales inválidas');
  }

  const { password_hash, salt, ...usuarioSeguro } = usuario;
  return usuarioSeguro;
}

/**
 * Registra en `log_auditoria` cualquier intento de identificación (tanto exitoso como erróneo).
 */
export async function registrarEventoLoginAuditoria(
  db,
  { exitoso, motivo, identificador, usuario = null, origen_sesion = 'local_pwa', ip_publica = null, datos_introducidos = null }
) {
  const timestampIso = new Date().toISOString();
  const sesionAuditoria = usuario
    ? {
        id_usuario: usuario.id_usuario ?? null,
        username: usuario.username || String(identificador || 'desconocido'),
        rol: usuario.rol || 'ROL_DESCONOCIDO',
        origen_sesion,
        ip_publica,
      }
    : {
        id_usuario: null,
        username: String(identificador || 'anonimo').trim() || 'anonimo',
        rol: 'ANONIMO',
        origen_sesion,
        ip_publica,
      };

  const datosFinales = datos_introducidos || {
    email: String(identificador || ''),
  };

  try {
    await InterceptorAuditoria.registrar(
      db,
      {
        accion: 'LOGIN',
        entidad: 'usuario',
        id_registro: usuario?.id_usuario ?? null,
        ip_publica,
        valor_nuevo: {
          tipo_incidencia: exitoso ? 'LOGIN_CORRECTO' : 'LOGIN_INCORRECTO',
          login_exitoso: Boolean(exitoso),
          resultado: exitoso ? 'EXITO' : 'ERROR',
          motivo: motivo || (exitoso ? 'IDENTIFICACION_CORRECTA' : 'CREDENCIALES_INVALIDAS'),
          identificador: String(identificador || ''),
          ip_publica: ip_publica || null,
          datos_introducidos: datosFinales,
          timestamp: timestampIso,
        },
      },
      sesionAuditoria
    );
  } catch (e) {
    console.warn('Aviso: no se pudo registrar evento de auditoría LOGIN:', e.message);
  }
}

/**
 * Autentica un usuario por username (o email), inicia la sesión activa, actualiza ultimo_login
 * y registra en log_auditoria tanto identificaciones correctas como erróneas.
 */
export async function autenticarUsuario(db, username, password, opciones = {}) {
  const {
    origen_sesion = 'local_pwa',
    registrarAuditoria = true,
    gestor = gestorSesion
  } = opciones;

  let usuarioSeguro;
  try {
    usuarioSeguro = await validarCredenciales(db, username, password);
  } catch (err) {
    if (registrarAuditoria) {
      const usuarioExistente = typeof username === 'string' && username.trim()
        ? (await obtenerUsuarioPorUsername(db, username.trim())) || (await obtenerUsuarioPorEmail(db, username.trim()))
        : null;
      const motivo = !usuarioExistente
        ? 'USUARIO_NO_REGISTRADO'
        : Number(usuarioExistente.activo) !== 1
          ? 'USUARIO_INACTIVO'
          : 'PASSWORD_INCORRECTA';
      await registrarEventoLoginAuditoria(db, {
        exitoso: false,
        motivo,
        identificador: username,
        usuario: usuarioExistente,
        origen_sesion,
      });
    }
    throw err;
  }

  const timestampIso = new Date().toISOString();

  const sqlUpdate = `
    UPDATE usuario
    SET ultimo_login = ${esc(timestampIso)}
    WHERE id_usuario = ${usuarioSeguro.id_usuario};
  `.trim();
  await ejecutarDB(db, sqlUpdate);

  const sesion = {
    id_usuario: usuarioSeguro.id_usuario,
    username: usuarioSeguro.username,
    nombre: usuarioSeguro.nombre,
    apellidos: usuarioSeguro.apellidos,
    email: usuarioSeguro.email,
    rol: usuarioSeguro.rol,
    origen_sesion,
    token: `sess_${usuarioSeguro.id_usuario}_${Date.now()}`,
    iniciada_en: timestampIso,
    ultimo_acceso: timestampIso
  };

  const sesionIniciada = gestor.iniciar(sesion);

  if (registrarAuditoria) {
    await registrarEventoLoginAuditoria(db, {
      exitoso: true,
      motivo: 'IDENTIFICACION_CORRECTA',
      identificador: usuarioSeguro.email || usuarioSeguro.username,
      usuario: sesionIniciada,
      origen_sesion,
    });
  }

  return sesionIniciada;
}

/**
 * Autentica un usuario mediante correo electrónico con validación estricta (@, dominio, extensión .es/.com...),
 * verificación de existencia en la base de datos y registro obligatorio en log_auditoria de aciertos y errores.
 */
export async function autenticarConEmail(db, email, password, opciones = {}) {
  const {
    origen_sesion = 'local_pwa',
    registrarAuditoria = true,
    gestor = gestorSesion,
    ip_publica = null,
  } = opciones;

  const datosIntroducidosLogin = {
    email: String(email ?? '').trim(),
    password: password ? '•'.repeat(Math.min(12, String(password).length)) : '(vacía)',
  };

  // 1. Validación estricta del formato de correo electrónico
  const resEmail = validarEmailEstricto(email);
  if (!resEmail.valido) {
    if (registrarAuditoria) {
      await registrarEventoLoginAuditoria(db, {
        exitoso: false,
        motivo: 'EMAIL_FORMATO_INVALIDO',
        identificador: email,
        origen_sesion,
        ip_publica,
        datos_introducidos: datosIntroducidosLogin,
      });
    }
    throw new Error(resEmail.error);
  }

  // 2. Verificar que el correo electrónico existe en la base de datos
  const usuario = await obtenerUsuarioPorEmail(db, resEmail.normalizado);
  if (!usuario) {
    if (registrarAuditoria) {
      await registrarEventoLoginAuditoria(db, {
        exitoso: false,
        motivo: 'EMAIL_NO_REGISTRADO',
        identificador: resEmail.normalizado,
        origen_sesion,
        ip_publica,
        datos_introducidos: datosIntroducidosLogin,
      });
    }
    throw new Error(`El correo electrónico "${resEmail.normalizado}" no está registrado en la base de datos.`);
  }

  // 3. Verificar que la cuenta está activa
  if (Number(usuario.activo) !== 1) {
    if (registrarAuditoria) {
      await registrarEventoLoginAuditoria(db, {
        exitoso: false,
        motivo: 'USUARIO_INACTIVO',
        identificador: resEmail.normalizado,
        usuario,
        origen_sesion,
        ip_publica,
        datos_introducidos: datosIntroducidosLogin,
      });
    }
    throw new Error('El usuario está inactivo o bloqueado.');
  }

  // 4. Verificar política de complejidad de contraseña (mín. 8 caracteres, mayús, minús, número, carácter especial)
  if (!password || typeof password !== 'string') {
    if (registrarAuditoria) {
      await registrarEventoLoginAuditoria(db, {
        exitoso: false,
        motivo: 'PASSWORD_VACIA',
        identificador: resEmail.normalizado,
        usuario,
        origen_sesion,
        ip_publica,
        datos_introducidos: datosIntroducidosLogin,
      });
    }
    throw new Error('Debe introducir la contraseña para iniciar sesión.');
  }

  const resPassword = validarPasswordSegura(password);
  if (!resPassword.valido) {
    if (registrarAuditoria) {
      await registrarEventoLoginAuditoria(db, {
        exitoso: false,
        motivo: 'PASSWORD_POLITICA_INVALIDA',
        identificador: resEmail.normalizado,
        usuario,
        origen_sesion,
        ip_publica,
        datos_introducidos: {
          ...datosIntroducidosLogin,
          faltantes: resPassword.faltantes.join(', '),
        },
      });
    }
    throw new Error(resPassword.error);
  }

  // 5. Verificar contraseña con SHA-256 + salt
  const esValida = await verificarPassword(password, usuario.salt, usuario.password_hash);
  if (!esValida) {
    if (registrarAuditoria) {
      await registrarEventoLoginAuditoria(db, {
        exitoso: false,
        motivo: 'PASSWORD_INCORRECTA',
        identificador: resEmail.normalizado,
        usuario,
        origen_sesion,
        ip_publica,
        datos_introducidos: datosIntroducidosLogin,
      });
    }
    throw new Error('Contraseña incorrecta para el correo electrónico indicado.');
  }

  // 5. Iniciar sesión, actualizar ultimo_login y auditar éxito
  const timestampIso = new Date().toISOString();
  await ejecutarDB(
    db,
    `UPDATE usuario SET ultimo_login = ${esc(timestampIso)} WHERE id_usuario = ${usuario.id_usuario};`
  );

  const sesion = {
    id_usuario: usuario.id_usuario,
    username: usuario.username,
    nombre: usuario.nombre,
    apellidos: usuario.apellidos,
    email: usuario.email,
    rol: usuario.rol,
    origen_sesion,
    ip_publica,
    token: `sess_${usuario.id_usuario}_${Date.now()}`,
    iniciada_en: timestampIso,
    ultimo_acceso: timestampIso,
  };

  const sesionIniciada = gestor.iniciar(sesion);

  if (registrarAuditoria) {
    await registrarEventoLoginAuditoria(db, {
      exitoso: true,
      motivo: 'IDENTIFICACION_CORRECTA',
      identificador: resEmail.normalizado,
      usuario: sesionIniciada,
      origen_sesion,
      ip_publica,
      datos_introducidos: datosIntroducidosLogin,
    });
  }

  return sesionIniciada;
}

/**
 * Cierra la sesión activa actual en el gestor indicado
 * @param {GestorSesion} [gestor] - Gestor de sesión a cerrar (por defecto el singleton)
 */
export function cerrarSesion(gestor = gestorSesion) {
  gestor.cerrar();
}

/**
 * Obtiene la sesión activa actual
 * @param {GestorSesion} [gestor] - Gestor de sesión (por defecto el singleton)
 * @returns {object|null}
 */
export function obtenerSesionActiva(gestor = gestorSesion) {
  return gestor.obtener();
}
