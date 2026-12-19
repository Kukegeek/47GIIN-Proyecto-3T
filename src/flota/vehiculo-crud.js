/**
 * Servicio CRUD 06 para la entidad `vehiculo` (Cabezas Tractoras)
 * Componente: M06-Flota | Tarea: TTTRUCKS-60 (Subtarea 1 de TTTRUCKS-59)
 *
 * Implementa el ciclo de vida completo sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: alta con matrícula única, marca, modelo, MMA, consumo medio, km y conductor
 *   - READ: consulta individual (por ID o matrícula) y catálogo de flota con filtros operativos
 *   - UPDATE: edición de kilómetros, estado operativo (`ACTIVO`/`TALLER`/`INACTIVO`) y conductor
 *   - DELETE: baja lógica (`activo = 0`, `estado = 'INACTIVO'`) preservando el historial de rutas
 *
 * Módulo 100% independiente controlado por feature flag `FF_TTTRUCKS_60_CRUD_VEHICULO`.
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';
import { validarMatriculaEuropeaES } from '../validacion/validadores-espanoles.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-60 */
export const FEATURE_FLAG_TTTRUCKS_60 = Object.freeze({
  flag: 'FF_TTTRUCKS_60_CRUD_VEHICULO',
  subtarea: 'TTTRUCKS-60',
  historia: 'TTTRUCKS-59',
  crud: 'CRUD-06',
  entidad: 'vehiculo',
  habilitadoPorDefecto: true,
});

/** Estados operativos permitidos para una cabeza tractora */
export const ESTADOS_VEHICULO = Object.freeze([
  'ACTIVO',
  'TALLER',
  'INACTIVO',
  'EN_TALLER',
  'EN_REVISION',
  'DOC_PENDIENTE',
  'OCUPADO',
]);

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-60 esté activo.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagVehiculoCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_60.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_60.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_60.flag} (TTTRUCKS-60) deshabilitado.`
      );
    }
  }
  return true;
}

/**
 * Normaliza y valida el formato de una matrícula de cabeza tractora (alfanumérico 4-12 chars).
 *
 * @param {string} matricula
 * @returns {string}
 */
export function normalizarMatriculaVehiculo(matricula, opciones = {}) {
  if (typeof matricula !== 'string' || !matricula.trim()) {
    throw new Error('La matrícula del vehículo es obligatoria.');
  }
  if (opciones && opciones.validacionEstricta) {
    const res = validarMatriculaEuropeaES(matricula, {
      tipo: 'TRACTORA',
      serieMaxima: opciones.serieMaxima,
    });
    if (!res.valido) {
      throw new RangeError(res.error);
    }
    return res.normalizado;
  }
  const norm = matricula.trim().toUpperCase().replace(/\s+/g, '-');
  if (!/^[A-Z0-9-]{4,14}$/.test(norm)) {
    throw new RangeError(`Formato de matrícula inválido: '${matricula}'.`);
  }
  return norm;
}

function validarEstadoVehiculo(estado) {
  const norm = String(estado || '').trim().toUpperCase();
  if (!ESTADOS_VEHICULO.includes(norm)) {
    throw new RangeError(
      `Estado de vehículo inválido: '${estado}'. Válidos: ${ESTADOS_VEHICULO.join(', ')}.`
    );
  }
  return norm;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

function numONull(val) {
  if (val === undefined || val === null || val === '') return 'NULL';
  const n = Number(val);
  if (!Number.isFinite(n)) {
    throw new TypeError(`Valor numérico inválido: '${val}'.`);
  }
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

/**
 * CRUD 06: CREATE - Alta de cabeza tractora en `vehiculo`.
 *
 * @param {object} db
 * @param {object} datos
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function crearVehiculo(db, datos, opciones = {}) {
  verificarFlagVehiculoCrud(opciones.flags);

  const {
    matricula,
    marca,
    modelo,
    mma,
    consumo_medio = 30.0,
    km_actuales = 0,
    id_conductor = null,
    estado = 'ACTIVO',
  } = datos || {};

  const matriculaNorm = normalizarMatriculaVehiculo(matricula, opciones);

  if (!marca || typeof marca !== 'string' || !marca.trim()) {
    throw new Error('La marca del vehículo es obligatoria.');
  }
  if (!modelo || typeof modelo !== 'string' || !modelo.trim()) {
    throw new Error('El modelo del vehículo es obligatorio.');
  }

  const mmaNum = Number(mma);
  if (!Number.isFinite(mmaNum) || mmaNum <= 0) {
    throw new RangeError('La MMA debe ser un número positivo (en toneladas).');
  }

  const consumoNum = Number(consumo_medio);
  if (!Number.isFinite(consumoNum) || consumoNum <= 0) {
    throw new RangeError('consumo_medio debe ser un número positivo (L/100 km).');
  }

  const kmNum = Number(km_actuales);
  if (!Number.isFinite(kmNum) || kmNum < 0) {
    throw new RangeError('km_actuales debe ser mayor o igual que 0.');
  }

  const estadoNorm = validarEstadoVehiculo(estado);

  const dup = await consultarDB(db, 'SELECT id_vehiculo FROM vehiculo WHERE matricula = ?;', [
    matriculaNorm,
  ]);
  if (dup.length > 0) {
    throw new Error(`Ya existe un vehículo registrado con la matrícula "${matriculaNorm}".`);
  }

  await ejecutarDB(
    db,
    `
      INSERT INTO vehiculo (
        matricula, marca, modelo, mma, consumo_medio,
        km_actuales, id_conductor, estado, activo
      ) VALUES (
        ${esc(matriculaNorm)},
        ${esc(marca.trim())},
        ${esc(modelo.trim())},
        ${Number(mmaNum.toFixed(2))},
        ${Number(consumoNum.toFixed(2))},
        ${Number(kmNum.toFixed(1))},
        ${numONull(id_conductor)},
        ${esc(estadoNorm)},
        ${estadoNorm === 'INACTIVO' ? 0 : 1}
      );
    `.trim()
  );

  return obtenerVehiculoPorMatricula(db, matriculaNorm, opciones);
}

/**
 * CRUD 06: READ - Consulta individual por `id_vehiculo`.
 */
export async function obtenerVehiculoPorId(db, id_vehiculo, opciones = {}) {
  verificarFlagVehiculoCrud(opciones.flags);
  if (!id_vehiculo) return null;

  const filas = await consultarDB(
    db,
    `
      SELECT v.*,
             u.nombre AS conductor_nombre,
             u.username AS conductor_username,
             r.id_remolque AS remolque_id,
             r.matricula AS remolque_matricula
      FROM vehiculo v
      LEFT JOIN usuario u ON u.id_usuario = v.id_conductor
      LEFT JOIN remolque r ON r.id_vehiculo = v.id_vehiculo AND r.activo = 1
      WHERE v.id_vehiculo = ?;
    `.trim(),
    [Number(id_vehiculo)]
  );

  return filas[0] || null;
}

/**
 * CRUD 06: READ - Consulta individual por matrícula.
 */
export async function obtenerVehiculoPorMatricula(db, matricula, opciones = {}) {
  verificarFlagVehiculoCrud(opciones.flags);
  if (!matricula) return null;
  const norm = normalizarMatriculaVehiculo(matricula);

  const filas = await consultarDB(
    db,
    `
      SELECT v.*,
             u.nombre AS conductor_nombre,
             u.username AS conductor_username,
             r.id_remolque AS remolque_id,
             r.matricula AS remolque_matricula
      FROM vehiculo v
      LEFT JOIN usuario u ON u.id_usuario = v.id_conductor
      LEFT JOIN remolque r ON r.id_vehiculo = v.id_vehiculo AND r.activo = 1
      WHERE v.matricula = ?;
    `.trim(),
    [norm]
  );

  return filas[0] || null;
}

/**
 * CRUD 06: READ - Catálogo de cabezas tractoras con filtros operativos.
 *
 * @param {object} db
 * @param {object} [filtros]
 * @param {boolean} [filtros.soloActivos=true]
 * @param {string} [filtros.estado] - 'ACTIVO' | 'TALLER' | 'INACTIVO'
 * @param {number} [filtros.id_conductor]
 * @param {string} [filtros.marca]
 * @param {string} [filtros.busqueda]
 * @param {Record<string, boolean>} [filtros.flags]
 * @returns {Promise<Array<object>>}
 */
export async function listarVehiculos(db, filtros = {}) {
  verificarFlagVehiculoCrud(filtros.flags);

  const where = [];
  const params = [];

  if (filtros.soloActivos !== false) {
    where.push('v.activo = 1');
  }

  if (filtros.estado) {
    where.push('v.estado = ?');
    params.push(validarEstadoVehiculo(filtros.estado));
  }

  if (filtros.id_conductor != null) {
    where.push('v.id_conductor = ?');
    params.push(Number(filtros.id_conductor));
  }

  if (filtros.marca && String(filtros.marca).trim()) {
    where.push('LOWER(v.marca) = LOWER(?)');
    params.push(String(filtros.marca).trim());
  }

  if (filtros.busqueda && String(filtros.busqueda).trim()) {
    const p = `%${String(filtros.busqueda).trim()}%`;
    where.push('(v.matricula LIKE ? OR v.marca LIKE ? OR v.modelo LIKE ?)');
    params.push(p, p, p);
  }

  const sql = `
    SELECT v.*,
           u.nombre AS conductor_nombre,
           r.id_remolque AS remolque_id,
           r.matricula AS remolque_matricula
    FROM vehiculo v
    LEFT JOIN usuario u ON u.id_usuario = v.id_conductor
    LEFT JOIN remolque r ON r.id_vehiculo = v.id_vehiculo AND r.activo = 1
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY v.id_vehiculo ASC;
  `.trim();

  return consultarDB(db, sql, params);
}

/**
 * CRUD 06: UPDATE - Actualiza kilómetros, estado (`ACTIVO`/`TALLER`/`INACTIVO`), conductor y ficha técnica.
 *
 * @param {object} db
 * @param {number} id_vehiculo
 * @param {object} cambios
 * @param {object} [opciones]
 * @param {boolean} [opciones.permitirRetrocesoKm=false]
 * @returns {Promise<object>}
 */
export async function actualizarVehiculo(db, id_vehiculo, cambios = {}, opciones = {}) {
  verificarFlagVehiculoCrud(opciones.flags);

  const actual = await obtenerVehiculoPorId(db, id_vehiculo, opciones);
  if (!actual) {
    throw new Error(`Vehículo con ID ${id_vehiculo} no encontrado.`);
  }

  const clauses = [];

  if (cambios.matricula !== undefined) {
    const matNorm = normalizarMatriculaVehiculo(cambios.matricula);
    if (matNorm !== actual.matricula) {
      const dup = await consultarDB(
        db,
        'SELECT id_vehiculo FROM vehiculo WHERE matricula = ? AND id_vehiculo != ?;',
        [matNorm, Number(id_vehiculo)]
      );
      if (dup.length > 0) {
        throw new Error(`La matrícula "${matNorm}" ya pertenece a otro vehículo.`);
      }
    }
    clauses.push(`matricula = ${esc(matNorm)}`);
  }

  if (cambios.marca !== undefined) {
    if (!cambios.marca || !String(cambios.marca).trim()) {
      throw new Error('La marca no puede quedar vacía.');
    }
    clauses.push(`marca = ${esc(String(cambios.marca).trim())}`);
  }

  if (cambios.modelo !== undefined) {
    if (!cambios.modelo || !String(cambios.modelo).trim()) {
      throw new Error('El modelo no puede quedar vacío.');
    }
    clauses.push(`modelo = ${esc(String(cambios.modelo).trim())}`);
  }

  if (cambios.mma !== undefined) {
    const mmaNum = Number(cambios.mma);
    if (!Number.isFinite(mmaNum) || mmaNum <= 0) {
      throw new RangeError('La MMA debe ser mayor que 0.');
    }
    clauses.push(`mma = ${Number(mmaNum.toFixed(2))}`);
  }

  if (cambios.consumo_medio !== undefined) {
    const consumoNum = Number(cambios.consumo_medio);
    if (!Number.isFinite(consumoNum) || consumoNum <= 0) {
      throw new RangeError('consumo_medio debe ser mayor que 0.');
    }
    clauses.push(`consumo_medio = ${Number(consumoNum.toFixed(2))}`);
  }

  if (cambios.km_actuales !== undefined) {
    const kmNum = Number(cambios.km_actuales);
    if (!Number.isFinite(kmNum) || kmNum < 0) {
      throw new RangeError('km_actuales debe ser >= 0.');
    }
    if (!opciones.permitirRetrocesoKm && kmNum < Number(actual.km_actuales)) {
      throw new RangeError(
        `No se permite reducir el odómetro de ${actual.km_actuales} km a ${kmNum} km sin autorización explícita.`
      );
    }
    clauses.push(`km_actuales = ${Number(kmNum.toFixed(1))}`);
  }

  if (cambios.id_conductor !== undefined) {
    clauses.push(`id_conductor = ${numONull(cambios.id_conductor)}`);
  }

  if (cambios.estado !== undefined) {
    const estadoNorm = validarEstadoVehiculo(cambios.estado);
    clauses.push(`estado = ${esc(estadoNorm)}`);
    if (cambios.activo === undefined) {
      clauses.push(`activo = ${estadoNorm === 'INACTIVO' ? 0 : 1}`);
    }
  }

  if (cambios.activo !== undefined) {
    clauses.push(`activo = ${cambios.activo ? 1 : 0}`);
  }

  if (clauses.length === 0) {
    return actual;
  }

  await ejecutarDB(
    db,
    `UPDATE vehiculo SET ${clauses.join(', ')} WHERE id_vehiculo = ${Number(id_vehiculo)};`
  );

  return obtenerVehiculoPorId(db, id_vehiculo, opciones);
}

/**
 * CRUD 06: DELETE (Baja lógica) - Marca la cabeza tractora como `INACTIVO` (`activo = 0`)
 * preservando íntegro el historial de rutas, repostajes y mantenimientos asociados.
 */
export async function bajaLogicaVehiculo(db, id_vehiculo, opciones = {}) {
  verificarFlagVehiculoCrud(opciones.flags);
  return actualizarVehiculo(
    db,
    id_vehiculo,
    { estado: 'INACTIVO', activo: 0, id_conductor: null },
    opciones
  );
}

/**
 * Reactiva una cabeza tractora previamente dada de baja lógica.
 */
export async function reactivarVehiculo(db, id_vehiculo, opciones = {}) {
  verificarFlagVehiculoCrud(opciones.flags);
  return actualizarVehiculo(db, id_vehiculo, { estado: 'ACTIVO', activo: 1 }, opciones);
}

async function verificarPermisoFlota(db, sesion, accion) {
  if (!sesion || !sesion.id_usuario || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Sesión requerida para gestionar la flota.');
  }
  const ok = await tienePermiso(db, sesion.rol, 'flota', accion);
  if (!ok) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "flota".`
    );
  }
}

export async function crearVehiculoAuditado(db, sesion, datos, opciones = {}) {
  await verificarPermisoFlota(db, sesion, 'crear');
  const nuevo = await crearVehiculo(db, datos, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'INSERT', entidad: 'vehiculo', id_registro: nuevo.id_vehiculo, anterior: null, nuevo },
    sesion
  );
  return nuevo;
}

export async function actualizarVehiculoAuditado(db, sesion, id_vehiculo, cambios, opciones = {}) {
  await verificarPermisoFlota(db, sesion, 'actualizar');
  const anterior = await obtenerVehiculoPorId(db, id_vehiculo, opciones);
  if (!anterior) throw new Error(`Vehículo con ID ${id_vehiculo} no encontrado.`);
  const nuevo = await actualizarVehiculo(db, id_vehiculo, cambios, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'vehiculo', id_registro: id_vehiculo, anterior, nuevo },
    sesion
  );
  return nuevo;
}

export async function bajaLogicaVehiculoAuditada(db, sesion, id_vehiculo, opciones = {}) {
  await verificarPermisoFlota(db, sesion, 'eliminar');
  const anterior = await obtenerVehiculoPorId(db, id_vehiculo, opciones);
  if (!anterior) throw new Error(`Vehículo con ID ${id_vehiculo} no encontrado.`);
  const nuevo = await bajaLogicaVehiculo(db, id_vehiculo, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'vehiculo', id_registro: id_vehiculo, anterior, nuevo },
    sesion
  );
  return nuevo;
}
