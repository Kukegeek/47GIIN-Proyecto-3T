/**
 * Servicio CRUD 07 para la entidad `remolque` (Semirremolques)
 * Componente: M06-Flota | Tarea: TTTRUCKS-61 (Subtarea 2 de TTTRUCKS-59)
 *
 * Implementa el ciclo de vida completo sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: registro con matrícula única, tipo de caja, número de ejes, carga máxima y tractora opcional
 *   - READ: consulta individual, inventario filtrado y vinculación con cabeza tractora
 *   - UPDATE: cambio de tractora asignada, carga máxima, ejes, tipo de caja o estado activo
 *   - DELETE: desactivación lógica (`activo = 0`) preservando integridad histórica
 *
 * Módulo 100% independiente controlado por feature flag `FF_TTTRUCKS_61_CRUD_REMOLQUE`.
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';
import { validarMatriculaEuropeaES } from '../validacion/validadores-espanoles.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-61 */
export const FEATURE_FLAG_TTTRUCKS_61 = Object.freeze({
  flag: 'FF_TTTRUCKS_61_CRUD_REMOLQUE',
  subtarea: 'TTTRUCKS-61',
  historia: 'TTTRUCKS-59',
  crud: 'CRUD-07',
  entidad: 'remolque',
  habilitadoPorDefecto: true,
});

/** Tipos de carrocería/caja homologados para semirremolques */
export const TIPOS_CAJA_REMOLQUE = Object.freeze([
  'FRIGORIFICO',
  'TAUTLINER',
  'LONA',
  'FURGON',
  'CISTERNA',
  'PLATAFORMA',
  'PORTACONTENEDORES',
  'BASCULANTE',
]);

export function verificarFlagRemolqueCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_61.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_61.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_61.flag} (TTTRUCKS-61) deshabilitado.`
      );
    }
  }
  return true;
}

export function normalizarMatriculaRemolque(matricula, opciones = {}) {
  if (typeof matricula !== 'string' || !matricula.trim()) {
    throw new Error('La matrícula del semirremolque es obligatoria.');
  }
  if (opciones && opciones.validacionEstricta) {
    const res = validarMatriculaEuropeaES(matricula, {
      tipo: 'REMOLQUE',
      serieMaxima: opciones.serieMaxima,
    });
    if (!res.valido) {
      throw new RangeError(res.error);
    }
    return res.normalizado;
  }
  const norm = matricula.trim().toUpperCase().replace(/\s+/g, '-');
  if (!/^[A-Z0-9-]{4,14}$/.test(norm)) {
    throw new RangeError(`Formato de matrícula de remolque inválido: '${matricula}'.`);
  }
  return norm;
}

function validarTipoCaja(tipo) {
  const norm = String(tipo || '').trim().toUpperCase();
  if (!TIPOS_CAJA_REMOLQUE.includes(norm)) {
    throw new RangeError(
      `tipo_caja inválido: '${tipo}'. Válidos: ${TIPOS_CAJA_REMOLQUE.join(', ')}.`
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

async function verificarTractoraActiva(db, id_vehiculo) {
  const filas = await consultarDB(
    db,
    'SELECT id_vehiculo, activo, estado FROM vehiculo WHERE id_vehiculo = ?;',
    [Number(id_vehiculo)]
  );
  if (filas.length === 0) {
    throw new Error(`La cabeza tractora con ID ${id_vehiculo} no existe.`);
  }
  if (!filas[0].activo) {
    throw new RangeError(`No se puede vincular a la tractora ${id_vehiculo} porque está dada de baja lógica.`);
  }
}

/**
 * CRUD 07: CREATE - Alta de semirremolque en `remolque`.
 */
export async function crearRemolque(db, datos, opciones = {}) {
  verificarFlagRemolqueCrud(opciones.flags);

  const {
    matricula,
    tipo_caja,
    num_ejes = 3,
    carga_max,
    id_vehiculo = null,
  } = datos || {};

  const matNorm = normalizarMatriculaRemolque(matricula, opciones);
  const tipoNorm = validarTipoCaja(tipo_caja);

  const ejes = Math.trunc(Number(num_ejes));
  if (!Number.isInteger(ejes) || ejes < 1 || ejes > 6) {
    throw new RangeError('num_ejes debe ser un entero entre 1 y 6.');
  }

  const cargaNum = Number(carga_max);
  if (!Number.isFinite(cargaNum) || cargaNum <= 0) {
    throw new RangeError('carga_max debe ser un número positivo (en toneladas).');
  }

  const dup = await consultarDB(db, 'SELECT id_remolque FROM remolque WHERE matricula = ?;', [matNorm]);
  if (dup.length > 0) {
    throw new Error(`Ya existe un semirremolque registrado con la matrícula "${matNorm}".`);
  }

  if (id_vehiculo != null) {
    await verificarTractoraActiva(db, id_vehiculo);
  }

  await ejecutarDB(
    db,
    `
      INSERT INTO remolque (matricula, tipo_caja, num_ejes, carga_max, id_vehiculo, activo)
      VALUES (
        ${esc(matNorm)},
        ${esc(tipoNorm)},
        ${ejes},
        ${Number(cargaNum.toFixed(2))},
        ${numONull(id_vehiculo)},
        1
      );
    `.trim()
  );

  return obtenerRemolquePorMatricula(db, matNorm, opciones);
}

/** CRUD 07: READ - Consulta individual por `id_remolque` con tractora vinculada */
export async function obtenerRemolquePorId(db, id_remolque, opciones = {}) {
  verificarFlagRemolqueCrud(opciones.flags);
  if (!id_remolque) return null;

  const filas = await consultarDB(
    db,
    `
      SELECT r.*,
             v.matricula AS tractora_matricula,
             v.marca AS tractora_marca,
             v.modelo AS tractora_modelo,
             v.estado AS tractora_estado
      FROM remolque r
      LEFT JOIN vehiculo v ON v.id_vehiculo = r.id_vehiculo
      WHERE r.id_remolque = ?;
    `.trim(),
    [Number(id_remolque)]
  );
  return filas[0] || null;
}

/** CRUD 07: READ - Consulta individual por matrícula */
export async function obtenerRemolquePorMatricula(db, matricula, opciones = {}) {
  verificarFlagRemolqueCrud(opciones.flags);
  if (!matricula) return null;
  const matNorm = normalizarMatriculaRemolque(matricula, opciones);

  const filas = await consultarDB(
    db,
    `
      SELECT r.*,
             v.matricula AS tractora_matricula,
             v.marca AS tractora_marca,
             v.modelo AS tractora_modelo,
             v.estado AS tractora_estado
      FROM remolque r
      LEFT JOIN vehiculo v ON v.id_vehiculo = r.id_vehiculo
      WHERE r.matricula = ?;
    `.trim(),
    [matNorm]
  );
  return filas[0] || null;
}

/**
 * CRUD 07: READ - Inventario filtrado de semirremolques y su vinculación con tractoras.
 */
export async function listarRemolques(db, filtros = {}) {
  verificarFlagRemolqueCrud(filtros.flags);

  const where = [];
  const params = [];

  if (filtros.soloActivos !== false) {
    where.push('r.activo = 1');
  }

  if (filtros.tipo_caja) {
    where.push('r.tipo_caja = ?');
    params.push(validarTipoCaja(filtros.tipo_caja));
  }

  if (filtros.id_vehiculo != null) {
    where.push('r.id_vehiculo = ?');
    params.push(Number(filtros.id_vehiculo));
  }

  if (filtros.soloSinTractora) {
    where.push('r.id_vehiculo IS NULL');
  } else if (filtros.soloVinculados) {
    where.push('r.id_vehiculo IS NOT NULL');
  }

  if (filtros.minCargaMax != null) {
    where.push('r.carga_max >= ?');
    params.push(Number(filtros.minCargaMax));
  }

  if (filtros.busqueda && String(filtros.busqueda).trim()) {
    const p = `%${String(filtros.busqueda).trim()}%`;
    where.push('(r.matricula LIKE ? OR r.tipo_caja LIKE ? OR v.matricula LIKE ?)');
    params.push(p, p, p);
  }

  const sql = `
    SELECT r.*,
           v.matricula AS tractora_matricula,
           v.marca AS tractora_marca,
           v.modelo AS tractora_modelo,
           v.estado AS tractora_estado
    FROM remolque r
    LEFT JOIN vehiculo v ON v.id_vehiculo = r.id_vehiculo
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY r.id_remolque ASC;
  `.trim();

  return consultarDB(db, sql, params);
}

/**
 * CRUD 07: UPDATE - Modifica tractora asignada, carga máxima, ejes, tipo de caja o estado activo.
 */
export async function actualizarRemolque(db, id_remolque, cambios = {}, opciones = {}) {
  verificarFlagRemolqueCrud(opciones.flags);

  const actual = await obtenerRemolquePorId(db, id_remolque, opciones);
  if (!actual) {
    throw new Error(`Remolque con ID ${id_remolque} no encontrado.`);
  }

  const clauses = [];

  if (cambios.matricula !== undefined) {
    const matNorm = normalizarMatriculaRemolque(cambios.matricula);
    if (matNorm !== actual.matricula) {
      const dup = await consultarDB(
        db,
        'SELECT id_remolque FROM remolque WHERE matricula = ? AND id_remolque != ?;',
        [matNorm, Number(id_remolque)]
      );
      if (dup.length > 0) {
        throw new Error(`La matrícula "${matNorm}" ya pertenece a otro semirremolque.`);
      }
    }
    clauses.push(`matricula = ${esc(matNorm)}`);
  }

  if (cambios.tipo_caja !== undefined) {
    clauses.push(`tipo_caja = ${esc(validarTipoCaja(cambios.tipo_caja))}`);
  }

  if (cambios.num_ejes !== undefined) {
    const ejes = Math.trunc(Number(cambios.num_ejes));
    if (!Number.isInteger(ejes) || ejes < 1 || ejes > 6) {
      throw new RangeError('num_ejes debe ser un entero entre 1 y 6.');
    }
    clauses.push(`num_ejes = ${ejes}`);
  }

  if (cambios.carga_max !== undefined) {
    const cargaNum = Number(cambios.carga_max);
    if (!Number.isFinite(cargaNum) || cargaNum <= 0) {
      throw new RangeError('carga_max debe ser > 0.');
    }
    clauses.push(`carga_max = ${Number(cargaNum.toFixed(2))}`);
  }

  if (cambios.id_vehiculo !== undefined) {
    if (cambios.id_vehiculo != null) {
      await verificarTractoraActiva(db, cambios.id_vehiculo);
    }
    clauses.push(`id_vehiculo = ${numONull(cambios.id_vehiculo)}`);
  }

  if (cambios.activo !== undefined) {
    clauses.push(`activo = ${cambios.activo ? 1 : 0}`);
  }

  if (clauses.length === 0) return actual;

  await ejecutarDB(
    db,
    `UPDATE remolque SET ${clauses.join(', ')} WHERE id_remolque = ${Number(id_remolque)};`
  );

  return obtenerRemolquePorId(db, id_remolque, opciones);
}

/**
 * CRUD 07: DELETE (Desactivación lógica) - Marca `activo = 0` y opcionalmente libera `id_vehiculo`.
 */
export async function desactivarRemolque(db, id_remolque, { desvincularTractora = true, flags } = {}) {
  verificarFlagRemolqueCrud(flags);
  const cambios = { activo: 0 };
  if (desvincularTractora) {
    cambios.id_vehiculo = null;
  }
  return actualizarRemolque(db, id_remolque, cambios, { flags });
}

/** Reactiva un semirremolque desactivado lógicamente */
export async function reactivarRemolque(db, id_remolque, { flags } = {}) {
  verificarFlagRemolqueCrud(flags);
  return actualizarRemolque(db, id_remolque, { activo: 1 }, { flags });
}

async function verificarPermisoFlota(db, sesion, accion) {
  if (!sesion || !sesion.id_usuario || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Sesión requerida para gestionar semirremolques.');
  }
  const ok = await tienePermiso(db, sesion.rol, 'flota', accion);
  if (!ok) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "flota".`
    );
  }
}

export async function crearRemolqueAuditado(db, sesion, datos, opciones = {}) {
  await verificarPermisoFlota(db, sesion, 'crear');
  const nuevo = await crearRemolque(db, datos, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'INSERT', entidad: 'remolque', id_registro: nuevo.id_remolque, anterior: null, nuevo },
    sesion
  );
  return nuevo;
}

export async function actualizarRemolqueAuditado(db, sesion, id_remolque, cambios, opciones = {}) {
  await verificarPermisoFlota(db, sesion, 'actualizar');
  const anterior = await obtenerRemolquePorId(db, id_remolque, opciones);
  if (!anterior) throw new Error(`Remolque con ID ${id_remolque} no encontrado.`);
  const nuevo = await actualizarRemolque(db, id_remolque, cambios, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'remolque', id_registro: id_remolque, anterior, nuevo },
    sesion
  );
  return nuevo;
}

export async function desactivarRemolqueAuditado(db, sesion, id_remolque, opciones = {}) {
  await verificarPermisoFlota(db, sesion, 'eliminar');
  const anterior = await obtenerRemolquePorId(db, id_remolque, opciones);
  if (!anterior) throw new Error(`Remolque con ID ${id_remolque} no encontrado.`);
  const nuevo = await desactivarRemolque(db, id_remolque, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'remolque', id_registro: id_remolque, anterior, nuevo },
    sesion
  );
  return nuevo;
}
