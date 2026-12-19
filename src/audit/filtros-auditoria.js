/**
 * Módulo de clasificación, registro enriquecido y filtrado avanzado del Log de Auditoría Inmutable.
 * Permite registrar incidencias de validación (matrícula DGT errónea, DNI/NIE erróneo, CIF AEAT erróneo,
 * email inválido, login correcto/incorrecto, altas de flota/usuarios) incluyendo IP pública y datos introducidos,
 * así como filtrar por rango de fechas, tipo de incidencia y búsqueda libre.
 */

import { InterceptorAuditoria } from './interceptor.js';

export const TIPOS_INCIDENCIA_AUDITORIA = Object.freeze([
  { id: 'TODOS', etiqueta: 'Todos los tipos de incidencia' },
  { id: 'LOGIN_CORRECTO', etiqueta: 'Login correcto' },
  { id: 'LOGIN_INCORRECTO', etiqueta: 'Login incorrecto' },
  { id: 'LOGOUT', etiqueta: 'Cierre de sesión' },
  { id: 'CONSULTA_RUTA', etiqueta: 'Consulta de ruta' },
  { id: 'ENVIO_RUTA_PLATAFORMA', etiqueta: 'Envío de ruta a navegador' },
  { id: 'NUEVO_VEHICULO', etiqueta: 'Registro nuevo vehículo / remolque' },
  { id: 'MATRICULA_ERRONEA', etiqueta: 'Matrícula europea errónea' },
  { id: 'DNI_NIE_ERRONEO', etiqueta: 'DNI / NIE erróneo' },
  { id: 'CIF_ERRONEO', etiqueta: 'CIF español erróneo' },
  { id: 'EMAIL_ERRONEO', etiqueta: 'Email erróneo' },
  { id: 'PASSWORD_ERRONEA', etiqueta: 'Contraseña insegura / errónea' },
  { id: 'ALTA_USUARIO', etiqueta: 'Alta / gestión de usuario' },
  { id: 'ORG_ACTUALIZADA', etiqueta: 'Organización actualizada' },
  { id: 'RUTA_CLIMA', etiqueta: 'Rutas y clima predictivo' },
  { id: 'TACOGRAFO', etiqueta: 'Tacógrafo CE 561/2006' },
  { id: 'TALLER_DOCS', etiqueta: 'Taller y documentación' },
  { id: 'OTROS', etiqueta: 'Otros eventos' },
]);

const MAPA_ETIQUETAS = new Map(TIPOS_INCIDENCIA_AUDITORIA.map((t) => [t.id, t.etiqueta]));

/**
 * Registra en `log_auditoria` una incidencia o evento enriquecido con `tipo_incidencia`,
 * `ip_publica` y `datos_introducidos` (respetando el esquema append-only 3FN).
 */
export async function registrarIncidenciaAuditoria(
  db,
  {
    tipo_incidencia,
    entidad,
    accion = 'INSERT',
    resultado = 'ERROR',
    motivo = '',
    ip_publica = null,
    datos_introducidos = {},
    id_registro = null,
    origen_sesion = 'web_spa_s1_s3',
  },
  sesion = null
) {
  const ip = ip_publica || sesion?.ip_publica || null;
  const sesionFinal = sesion
    ? { ...sesion, ip_publica: ip, origen_sesion: sesion.origen_sesion || origen_sesion }
    : { id_usuario: null, username: 'anonimo', rol: 'ANONIMO', origen_sesion, ip_publica: ip };

  return InterceptorAuditoria.registrar(
    db,
    {
      accion,
      entidad,
      id_registro,
      ip_publica: ip,
      valor_nuevo: {
        tipo_incidencia,
        resultado,
        motivo,
        ip_publica: ip,
        datos_introducidos,
        timestamp: new Date().toISOString(),
      },
    },
    sesionFinal
  );
}

/**
 * Clasifica y normaliza una fila cruda de `log_auditoria` para su visualización y filtrado.
 */
export function enriquecerRegistroAuditoria(row) {
  let parsed = null;
  try {
    parsed = row.valor_nuevo ? JSON.parse(row.valor_nuevo) : null;
  } catch {
    parsed = null;
  }

  let tipo = parsed?.tipo_incidencia || null;
  let resultado = parsed?.resultado || 'INFO';
  let motivo = parsed?.motivo || '';

  if (!tipo) {
    if (row.accion === 'LOGIN') {
      const ok = Boolean(parsed?.login_exitoso || parsed?.resultado === 'EXITO');
      tipo = ok ? 'LOGIN_CORRECTO' : 'LOGIN_INCORRECTO';
      resultado = ok ? 'EXITO' : 'ERROR';
      if (!motivo) motivo = parsed?.motivo || (ok ? 'IDENTIFICACION_CORRECTA' : 'CREDENCIALES_INVALIDAS');
    } else if ((row.entidad === 'vehiculo' || row.entidad === 'remolque') && row.accion === 'INSERT') {
      tipo = 'NUEVO_VEHICULO';
      resultado = 'EXITO';
    } else if (row.entidad === 'usuario') {
      tipo = 'ALTA_USUARIO';
      resultado = 'EXITO';
    } else if (row.entidad === 'organizacion') {
      tipo = 'ORG_ACTUALIZADA';
      resultado = 'EXITO';
    } else if (row.entidad === 'ruta' || row.entidad === 'hito_ruta' || row.entidad === 'clima_hito') {
      tipo = 'RUTA_CLIMA';
      resultado = 'EXITO';
    } else if (row.entidad === 'reg_tacografo') {
      tipo = 'TACOGRAFO';
      resultado = 'EXITO';
    } else if (row.entidad === 'mantenimiento' || row.entidad === 'documento_flota') {
      tipo = 'TALLER_DOCS';
      resultado = 'EXITO';
    } else {
      tipo = 'OTROS';
    }
  }

  const ip_publica = parsed?.ip_publica || 'No disponible';

  // Extraer datos introducidos explícitos o el objeto persistido (excluyendo metadatos de auditoría)
  let datosIntroducidos = parsed?.datos_introducidos ?? null;
  if (!datosIntroducidos && parsed && typeof parsed === 'object') {
    if (row.accion === 'LOGIN') {
      datosIntroducidos = { email: parsed.identificador || row.username };
    } else {
      const copia = { ...parsed };
      delete copia.ip_publica;
      delete copia.tipo_incidencia;
      delete copia.resultado;
      delete copia.motivo;
      delete copia.timestamp;
      if (Object.keys(copia).length > 0) datosIntroducidos = copia;
    }
  }

  const fechaIso = (row.timestamp_utc || '').slice(0, 10);

  return {
    ...row,
    fecha_iso: fechaIso,
    tipo_incidencia: tipo,
    etiqueta_tipo: MAPA_ETIQUETAS.get(tipo) || tipo,
    resultado,
    motivo,
    ip_publica,
    datos_introducidos: datosIntroducidos,
  };
}

/**
 * Formatea de manera legible los datos introducidos para la tabla de auditoría.
 */
export function formatearDatosIntroducidos(datos) {
  if (!datos) return '—';
  if (typeof datos === 'string') return datos;
  const pares = Object.entries(datos)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  return pares.length > 0 ? pares.join(' · ') : '—';
}

/**
 * Filtra una colección de registros de `log_auditoria` por visibilidad de rol (RBAC),
 * fecha (desde/hasta), tipo de incidencia y texto libre (IP, usuario, motivo y datos introducidos).
 *
 * Regla de privacidad para ROL_CONDUCTOR:
 *  - Solo ve eventos de su propio usuario (`id_usuario` o `username`).
 *  - No ve intentos de login erróneos (`LOGIN_INCORRECTO`), ya que no es posible confirmar la autoría.
 */
export function filtrarLogsAuditoriaPorRol(logsCrudos, sesion) {
  const esAdmin = sesion?.rol === 'ROL_ADMIN';
  if (esAdmin || !sesion) return logsCrudos;

  const idUsuario = sesion.id_usuario != null ? Number(sesion.id_usuario) : null;
  const username = String(sesion.username || '').trim().toLowerCase();

  return logsCrudos.filter((row) => {
    const enr = enriquecerRegistroAuditoria(row);
    // El conductor nunca debe ver logins erróneos (ni propios ni ajenos)
    if (enr.tipo_incidencia === 'LOGIN_INCORRECTO') return false;

    // Solo eventos del propio conductor
    const mismoId = idUsuario != null && row.id_usuario != null && Number(row.id_usuario) === idUsuario;
    const mismoUser = username && String(row.username || '').trim().toLowerCase() === username;
    return mismoId || mismoUser;
  });
}

export function filtrarLogsAuditoria(
  logsCrudos,
  { fechaDesde = '', fechaHasta = '', tipoIncidencia = 'TODOS', textoBusqueda = '' } = {}
) {
  const desde = String(fechaDesde || '').trim();
  const hasta = String(fechaHasta || '').trim();
  const tipo = String(tipoIncidencia || 'TODOS').trim();
  const q = String(textoBusqueda || '').trim().toLowerCase();

  return logsCrudos
    .map(enriquecerRegistroAuditoria)
    .filter((item) => {
      if (desde && item.fecha_iso && item.fecha_iso < desde) return false;
      if (hasta && item.fecha_iso && item.fecha_iso > hasta) return false;
      if (tipo && tipo !== 'TODOS' && item.tipo_incidencia !== tipo) return false;
      if (q) {
        const textoDatos = formatearDatosIntroducidos(item.datos_introducidos).toLowerCase();
        const blob = [
          item.username,
          item.rol_ejecutor,
          item.entidad,
          item.tipo_incidencia,
          item.etiqueta_tipo,
          item.ip_publica,
          item.motivo,
          textoDatos,
        ]
          .join(' ')
          .toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
}
