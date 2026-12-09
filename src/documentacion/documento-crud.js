/**
 * Servicio CRUD 08 para la entidad `documento` (Gestión Documental de Flota y Vencimientos)
 * Componente: M07-Documentacion | Tarea: TTTRUCKS-64 (Subtarea 1 de TTTRUCKS-63)
 *
 * Implementa el ciclo de vida completo sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: alta de documento legal (ITV, seguro, tarjeta de transporte, CAP/ADR, tacógrafo)
 *             con fecha límite y clasificación inicial automática por semáforo
 *   - READ: consulta individual, listado filtrado y vista clasificada por semáforo
 *           (`VERDE` vigente, `AMARILLO` próximo < 30 días, `ROJO` vencido)
 *   - UPDATE: renovación de vigencia, recálculo automático del semáforo y ajuste de costes
 *   - DELETE: archivo / baja lógica (`activo = 0`) de documentos caducados o reemplazados
 *
 * Módulo 100% independiente (sin acoplamiento a TTTRUCKS-65 ni TTTRUCKS-66) controlado por el
 * feature flag `FF_TTTRUCKS_64_CRUD_DOCUMENTO`.
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-64 */
export const FEATURE_FLAG_TTTRUCKS_64 = Object.freeze({
  flag: 'FF_TTTRUCKS_64_CRUD_DOCUMENTO',
  subtarea: 'TTTRUCKS-64',
  historia: 'TTTRUCKS-63',
  crud: 'CRUD-08',
  entidad: 'documento',
  habilitadoPorDefecto: true,
});

/** Tipos de documentos legales controlados por el módulo M07 */
export const TIPOS_DOCUMENTO = Object.freeze([
  'ITV',
  'SEGURO',
  'TARJETA_TRANSPORTE',
  'CAP',
  'ADR',
  'CAP_ADR',
  'TACOGRAFO_CALIBRACION',
  'PERMISO_CIRCULACION',
  'OTRO',
]);

/** Estados tri-color del semáforo documental */
export const ESTADOS_SEMAFORO_DOC = Object.freeze({
  VERDE: 'VERDE',
  AMARILLO: 'AMARILLO',
  ROJO: 'ROJO',
});

export const UMBRAL_ALERTA_DIAS_DOC = 30;

export function verificarFlagDocumentoCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_64.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_64.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_64.flag} (TTTRUCKS-64) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

function numONull(val) {
  if (val === undefined || val === null || val === '') return 'NULL';
  const n = Number(val);
  if (!Number.isFinite(n)) throw new TypeError(`Valor numérico inválido: '${val}'.`);
  return String(n);
}

async function consultarDB(db, sql, params = []) {
  if (typeof db.consultar === 'function') return db.consultar(sql, params);
  if (typeof db.prepare === 'function') return db.prepare(sql).all(...params);
  throw new Error('Cliente de base de datos no compatible.');
}

async function ejecutarDB(db, sql) {
  if (typeof db.ejecutar === 'function') return db.ejecutar(sql);
  if (typeof db.exec === 'function') return db.exec(sql);
  throw new Error('Cliente de base de datos no compatible.');
}

function normalizarFechaCalendario(valor, campo) {
  if (!valor) throw new Error(`El campo ${campo} es obligatorio.`);
  const f = valor instanceof Date ? valor : new Date(String(valor));
  if (Number.isNaN(f.getTime())) {
    throw new RangeError(`Fecha inválida en ${campo}: '${valor}'.`);
  }
  return f.toISOString().slice(0, 10);
}

function calcularEstadoSemaforoLocal(fechaVencimiento, fechaReferencia = new Date()) {
  const msDia = 24 * 60 * 60 * 1000;
  const ref = fechaReferencia instanceof Date ? fechaReferencia : new Date(String(fechaReferencia));
  const venc = new Date(`${normalizarFechaCalendario(fechaVencimiento, 'fecha_vencimiento')}T00:00:00.000Z`);
  const refDia = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
  const vencDia = Date.UTC(venc.getUTCFullYear(), venc.getUTCMonth(), venc.getUTCDate());
  const diasRestantes = Math.round((vencDia - refDia) / msDia);

  if (diasRestantes < 0) return { diasRestantes, estado_semaforo: ESTADOS_SEMAFORO_DOC.ROJO };
  if (diasRestantes < UMBRAL_ALERTA_DIAS_DOC) {
    return { diasRestantes, estado_semaforo: ESTADOS_SEMAFORO_DOC.AMARILLO };
  }
  return { diasRestantes, estado_semaforo: ESTADOS_SEMAFORO_DOC.VERDE };
}

function validarTipoDocumento(tipo) {
  const norm = String(tipo || '').trim().toUpperCase();
  if (!TIPOS_DOCUMENTO.includes(norm)) {
    throw new RangeError(
      `tipo_documento inválido: '${tipo}'. Válidos: ${TIPOS_DOCUMENTO.join(', ')}.`
    );
  }
  return norm;
}

/**
 * CRUD 08: CREATE - Alta de documento legal con fecha límite y clasificación automática.
 */
export async function crearDocumento(db, datos, opciones = {}) {
  verificarFlagDocumentoCrud(opciones.flags);

  const {
    id_vehiculo = null,
    id_remolque = null,
    id_usuario = null,
    tipo_documento,
    numero_poliza_o_doc = null,
    fecha_emision = null,
    fecha_vencimiento,
    coste = 0.0,
  } = datos || {};

  if (id_vehiculo == null && id_remolque == null && id_usuario == null) {
    throw new Error(
      'El documento debe asociarse al menos a un vehículo (id_vehiculo), remolque (id_remolque) o conductor (id_usuario).'
    );
  }

  const tipoNorm = validarTipoDocumento(tipo_documento);
  const fechaVencNorm = normalizarFechaCalendario(fecha_vencimiento, 'fecha_vencimiento');
  const fechaEmisionNorm = fecha_emision
    ? normalizarFechaCalendario(fecha_emision, 'fecha_emision')
    : null;

  const costeNum = Number(coste ?? 0);
  if (!Number.isFinite(costeNum) || costeNum < 0) {
    throw new RangeError('coste debe ser un número mayor o igual que 0.');
  }

  const { estado_semaforo } = calcularEstadoSemaforoLocal(
    fechaVencNorm,
    opciones.fechaReferencia || new Date()
  );

  await ejecutarDB(
    db,
    `
      INSERT INTO documento (
        id_vehiculo, id_remolque, id_usuario, tipo_documento,
        numero_poliza_o_doc, fecha_emision, fecha_vencimiento,
        coste, estado_semaforo, activo
      ) VALUES (
        ${numONull(id_vehiculo)},
        ${numONull(id_remolque)},
        ${numONull(id_usuario)},
        ${esc(tipoNorm)},
        ${esc(numero_poliza_o_doc != null ? String(numero_poliza_o_doc).trim() : null)},
        ${esc(fechaEmisionNorm)},
        ${esc(fechaVencNorm)},
        ${Number(costeNum.toFixed(2))},
        ${esc(estado_semaforo)},
        1
      );
    `.trim()
  );

  const [{ id_documento }] = await consultarDB(db, 'SELECT last_insert_rowid() AS id_documento;');
  return obtenerDocumentoPorId(db, id_documento, opciones);
}

/** CRUD 08: READ - Consulta individual por `id_documento` */
export async function obtenerDocumentoPorId(db, id_documento, opciones = {}) {
  verificarFlagDocumentoCrud(opciones.flags);
  if (!id_documento) return null;

  const filas = await consultarDB(
    db,
    `
      SELECT d.*,
             v.matricula AS vehiculo_matricula,
             r.matricula AS remolque_matricula,
             u.nombre AS usuario_nombre
      FROM documento d
      LEFT JOIN vehiculo v ON v.id_vehiculo = d.id_vehiculo
      LEFT JOIN remolque r ON r.id_remolque = d.id_remolque
      LEFT JOIN usuario u ON u.id_usuario = d.id_usuario
      WHERE d.id_documento = ?;
    `.trim(),
    [Number(id_documento)]
  );

  return filas[0] || null;
}

/**
 * CRUD 08: READ - Listado filtrado por estado del semáforo, vehículo, remolque, conductor o tipo.
 */
export async function listarDocumentos(db, filtros = {}) {
  verificarFlagDocumentoCrud(filtros.flags);

  const where = [];
  const params = [];

  if (filtros.soloActivos !== false) {
    where.push('d.activo = 1');
  }
  if (filtros.id_vehiculo != null) {
    where.push('d.id_vehiculo = ?');
    params.push(Number(filtros.id_vehiculo));
  }
  if (filtros.id_remolque != null) {
    where.push('d.id_remolque = ?');
    params.push(Number(filtros.id_remolque));
  }
  if (filtros.id_usuario != null) {
    where.push('d.id_usuario = ?');
    params.push(Number(filtros.id_usuario));
  }
  if (filtros.tipo_documento) {
    where.push('d.tipo_documento = ?');
    params.push(validarTipoDocumento(filtros.tipo_documento));
  }
  if (filtros.estado_semaforo) {
    const est = String(filtros.estado_semaforo).trim().toUpperCase();
    if (!Object.values(ESTADOS_SEMAFORO_DOC).includes(est)) {
      throw new RangeError(`estado_semaforo inválido: '${filtros.estado_semaforo}'.`);
    }
    where.push('d.estado_semaforo = ?');
    params.push(est);
  }

  const sql = `
    SELECT d.*,
           v.matricula AS vehiculo_matricula,
           r.matricula AS remolque_matricula,
           u.nombre AS usuario_nombre
    FROM documento d
    LEFT JOIN vehiculo v ON v.id_vehiculo = d.id_vehiculo
    LEFT JOIN remolque r ON r.id_remolque = d.id_remolque
    LEFT JOIN usuario u ON u.id_usuario = d.id_usuario
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY d.fecha_vencimiento ASC, d.id_documento ASC;
  `.trim();

  return consultarDB(db, sql, params);
}

/**
 * CRUD 08: READ - Consulta agrupada por semáforo (vigente VERDE, próximo < 30 días AMARILLO, vencido ROJO).
 */
export async function listarDocumentosPorSemaforo(db, opciones = {}) {
  verificarFlagDocumentoCrud(opciones.flags);
  const docs = await listarDocumentos(db, opciones);

  const verde = [];
  const amarillo = [];
  const rojo = [];

  for (const doc of docs) {
    const estado = opciones.fechaReferencia
      ? calcularEstadoSemaforoLocal(doc.fecha_vencimiento, opciones.fechaReferencia).estado_semaforo
      : doc.estado_semaforo;

    if (estado === ESTADOS_SEMAFORO_DOC.ROJO) rojo.push(doc);
    else if (estado === ESTADOS_SEMAFORO_DOC.AMARILLO) amarillo.push(doc);
    else verde.push(doc);
  }

  return {
    verde,
    amarillo,
    rojo,
    resumen: {
      total: docs.length,
      vigentes: verde.length,
      proximos: amarillo.length,
      vencidos: rojo.length,
    },
  };
}

/**
 * CRUD 08: UPDATE - Actualiza vigencia, costes, número de póliza o recalcula semáforo.
 */
export async function actualizarDocumento(db, id_documento, cambios = {}, opciones = {}) {
  verificarFlagDocumentoCrud(opciones.flags);

  const actual = await obtenerDocumentoPorId(db, id_documento, opciones);
  if (!actual) {
    throw new Error(`Documento con ID ${id_documento} no encontrado.`);
  }

  const clauses = [];

  if (cambios.tipo_documento !== undefined) {
    clauses.push(`tipo_documento = ${esc(validarTipoDocumento(cambios.tipo_documento))}`);
  }
  if (cambios.numero_poliza_o_doc !== undefined) {
    clauses.push(
      `numero_poliza_o_doc = ${esc(cambios.numero_poliza_o_doc != null ? String(cambios.numero_poliza_o_doc).trim() : null)}`
    );
  }
  if (cambios.fecha_emision !== undefined) {
    const fe = cambios.fecha_emision
      ? normalizarFechaCalendario(cambios.fecha_emision, 'fecha_emision')
      : null;
    clauses.push(`fecha_emision = ${esc(fe)}`);
  }
  if (cambios.fecha_vencimiento !== undefined) {
    const fv = normalizarFechaCalendario(cambios.fecha_vencimiento, 'fecha_vencimiento');
    const { estado_semaforo } = calcularEstadoSemaforoLocal(
      fv,
      opciones.fechaReferencia || new Date()
    );
    clauses.push(`fecha_vencimiento = ${esc(fv)}`);
    clauses.push(`estado_semaforo = ${esc(estado_semaforo)}`);
  }
  if (cambios.coste !== undefined) {
    const c = Number(cambios.coste);
    if (!Number.isFinite(c) || c < 0) throw new RangeError('coste debe ser >= 0.');
    clauses.push(`coste = ${Number(c.toFixed(2))}`);
  }
  if (cambios.activo !== undefined) {
    clauses.push(`activo = ${cambios.activo ? 1 : 0}`);
  }

  if (clauses.length === 0) return actual;

  await ejecutarDB(
    db,
    `UPDATE documento SET ${clauses.join(', ')} WHERE id_documento = ${Number(id_documento)};`
  );

  return obtenerDocumentoPorId(db, id_documento, opciones);
}

/**
 * CRUD 08: UPDATE (Renovación) - Renueva la fecha de vencimiento de un documento y ajusta su coste.
 */
export async function renovarDocumento(
  db,
  id_documento,
  { nueva_fecha_vencimiento, fecha_emision, coste, numero_poliza_o_doc } = {},
  opciones = {}
) {
  if (!nueva_fecha_vencimiento) {
    throw new Error('nueva_fecha_vencimiento es obligatoria para renovar un documento.');
  }
  const cambios = { fecha_vencimiento: nueva_fecha_vencimiento, activo: 1 };
  if (fecha_emision !== undefined) cambios.fecha_emision = fecha_emision;
  if (coste !== undefined) cambios.coste = coste;
  if (numero_poliza_o_doc !== undefined) cambios.numero_poliza_o_doc = numero_poliza_o_doc;

  return actualizarDocumento(db, id_documento, cambios, opciones);
}

/**
 * CRUD 08: DELETE (Archivo / baja lógica) - Archiva un documento caducado o reemplazado (`activo = 0`).
 */
export async function archivarDocumento(db, id_documento, opciones = {}) {
  verificarFlagDocumentoCrud(opciones.flags);
  return actualizarDocumento(db, id_documento, { activo: 0 }, opciones);
}

/**
 * Archiva en lote todos los documentos activos cuyo estado actual sea `ROJO` (vencidos).
 */
export async function archivarDocumentosCaducados(db, opciones = {}) {
  verificarFlagDocumentoCrud(opciones.flags);
  const caducados = await listarDocumentos(db, {
    soloActivos: true,
    estado_semaforo: ESTADOS_SEMAFORO_DOC.ROJO,
    flags: opciones.flags,
  });

  if (caducados.length > 0) {
    await ejecutarDB(
      db,
      "UPDATE documento SET activo = 0 WHERE activo = 1 AND estado_semaforo = 'ROJO';"
    );
  }

  return { archivados: caducados.length, ids: caducados.map((d) => d.id_documento) };
}

async function verificarPermisoDocumentacion(db, sesion, accion) {
  if (!sesion || !sesion.id_usuario || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Sesión requerida para gestionar documentación.');
  }
  const ok = await tienePermiso(db, sesion.rol, 'flota', accion);
  if (!ok) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en documentación de flota.`
    );
  }
}

export async function crearDocumentoAuditado(db, sesion, datos, opciones = {}) {
  await verificarPermisoDocumentacion(db, sesion, 'crear');
  const nuevo = await crearDocumento(db, datos, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'INSERT', entidad: 'documento', id_registro: nuevo.id_documento, anterior: null, nuevo },
    sesion
  );
  return nuevo;
}

export async function actualizarDocumentoAuditado(db, sesion, id_documento, cambios, opciones = {}) {
  await verificarPermisoDocumentacion(db, sesion, 'actualizar');
  const anterior = await obtenerDocumentoPorId(db, id_documento, opciones);
  if (!anterior) throw new Error(`Documento con ID ${id_documento} no encontrado.`);
  const nuevo = await actualizarDocumento(db, id_documento, cambios, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'documento', id_registro: id_documento, anterior, nuevo },
    sesion
  );
  return nuevo;
}

export async function archivarDocumentoAuditado(db, sesion, id_documento, opciones = {}) {
  await verificarPermisoDocumentacion(db, sesion, 'eliminar');
  const anterior = await obtenerDocumentoPorId(db, id_documento, opciones);
  if (!anterior) throw new Error(`Documento con ID ${id_documento} no encontrado.`);
  const nuevo = await archivarDocumento(db, id_documento, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'documento', id_registro: id_documento, anterior, nuevo },
    sesion
  );
  return nuevo;
}
