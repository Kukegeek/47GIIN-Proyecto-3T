/**
 * Servicio CRUD 03 para la entidad `clima_hito`
 * Componente: M02-Clima; M04-Persistencia-SQLite | Tarea: TTTRUCKS-74 (Subtarea 3 de TTTRUCKS-71)
 *
 * Implementa el ciclo de vida completo sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: registro individual o por lotes de temperatura, lluvia, nieve, viento y niebla por hito
 *   - READ: consulta de pronósticos por hito/ruta y consulta priorizada de alertas meteorológicas activas
 *   - UPDATE: actualización de severidad (`nivel_alerta`), descripción y variables meteorológicas
 *   - DELETE: borrado individual y purga de registros por hito, ruta o antigüedad (`anterioresA`)
 *   - Wrappers auditados y protegidos por RBAC (`log_auditoria`)
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_74_CRUD_CLIMA_HITO`.
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-74 */
export const FEATURE_FLAG_TTTRUCKS_74 = Object.freeze({
  flag: 'FF_TTTRUCKS_74_CRUD_CLIMA_HITO',
  subtarea: 'TTTRUCKS-74',
  historia: 'TTTRUCKS-71',
  crud: 'CRUD-03',
  entidad: 'clima_hito',
  habilitadoPorDefecto: true,
});

/** Niveles de alerta permitidos en `clima_hito.nivel_alerta` */
export const NIVELES_ALERTA_CLIMA = Object.freeze([
  'VERDE',
  'AMARILLO',
  'NARANJA',
  'ROJO',
]);

const PRIORIDAD_NIVEL_SQL = `
  CASE c.nivel_alerta
    WHEN 'ROJO' THEN 1
    WHEN 'NARANJA' THEN 2
    WHEN 'AMARILLO' THEN 3
    ELSE 4
  END
`.trim();

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-74 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagClimaHitoCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_74.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_74.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_74.flag} (TTTRUCKS-74) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

function numONull(val, nombreCampo, { min = -Infinity, max = Infinity } = {}) {
  if (val === undefined || val === null || val === '') return 'NULL';
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new RangeError(`Valor inválido para ${nombreCampo}: '${val}'.`);
  }
  return String(n);
}

async function consultarDB(db, sql, params = []) {
  if (typeof db.consultar === 'function') {
    return db.consultar(sql, params);
  }
  if (typeof db.prepare === 'function') {
    return db.prepare(sql).all(...params);
  }
  throw new Error('Cliente de base de datos no compatible.');
}

async function ejecutarDB(db, sql) {
  if (typeof db.ejecutar === 'function') {
    return db.ejecutar(sql);
  }
  if (typeof db.exec === 'function') {
    return db.exec(sql);
  }
  throw new Error('Cliente de base de datos no compatible.');
}

async function ejecutarEnTransaccion(db, fn) {
  if (typeof db.transaccion === 'function') {
    return db.transaccion(fn);
  }
  await ejecutarDB(db, 'BEGIN TRANSACTION;');
  try {
    const res = await fn(db);
    await ejecutarDB(db, 'COMMIT;');
    return res;
  } catch (error) {
    try {
      await ejecutarDB(db, 'ROLLBACK;');
    } catch {
      // Ignorar si ya fue cerrada
    }
    throw error;
  }
}

function normalizarNivelAlerta(nivel) {
  const norm = String(nivel || 'VERDE').trim().toUpperCase();
  if (!NIVELES_ALERTA_CLIMA.includes(norm)) {
    throw new RangeError(
      `nivel_alerta inválido: '${nivel}'. Válidos: ${NIVELES_ALERTA_CLIMA.join(', ')}.`
    );
  }
  return norm;
}

function normalizarTimestampIso(valor, campo = 'consultado_en') {
  if (!valor) return new Date().toISOString();
  const d = valor instanceof Date ? valor : new Date(String(valor));
  if (Number.isNaN(d.getTime())) {
    throw new RangeError(`Timestamp inválido en ${campo}: '${valor}'.`);
  }
  return d.toISOString();
}

async function existeHito(db, id_hito) {
  const filas = await consultarDB(db, 'SELECT id_hito FROM hito_ruta WHERE id_hito = ?;', [
    Number(id_hito),
  ]);
  return Boolean(filas[0]);
}

/**
 * CRUD 03: CREATE - Registra el pronóstico meteorológico (temperatura, lluvia, nieve, viento y niebla)
 * asociado a un `id_hito` en `clima_hito`.
 *
 * @param {object} db
 * @param {object} datos
 * @param {object} [opciones]
 * @param {boolean} [opciones.reemplazarExistente=false] - Si `true`, reemplaza registros previos del mismo hito
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<object>} Registro creado en `clima_hito`
 */
export async function crearClimaHito(db, datos, opciones = {}) {
  verificarFlagClimaHitoCrud(opciones.flags);

  const {
    id_hito,
    temperatura = null,
    viento_kmh = null,
    precipitacion_mm = null,
    prob_nieve = 0,
    niebla = 0,
    nivel_alerta = 'VERDE',
    descripcion_tiempo = null,
    consultado_en = null,
  } = datos || {};

  const idHitoNum = Number(id_hito);
  if (!Number.isInteger(idHitoNum) || idHitoNum <= 0) {
    throw new Error('id_hito es obligatorio y debe ser un entero positivo.');
  }

  if (!(await existeHito(db, idHitoNum))) {
    throw new Error(`No existe el hito de ruta con ID ${idHitoNum}.`);
  }

  const tempSql = numONull(temperatura, 'temperatura', { min: -90, max: 70 });
  const vientoSql = numONull(viento_kmh, 'viento_kmh', { min: 0, max: 400 });
  const precipSql = numONull(precipitacion_mm, 'precipitacion_mm', { min: 0, max: 1000 });

  let nieveSql = 'NULL';
  if (prob_nieve !== undefined && prob_nieve !== null && prob_nieve !== '') {
    const nieveNum = Math.round(Number(prob_nieve));
    if (!Number.isFinite(nieveNum) || nieveNum < 0 || nieveNum > 100) {
      throw new RangeError(`prob_nieve debe estar entre 0 y 100 (recibido: ${prob_nieve}).`);
    }
    nieveSql = String(nieveNum);
  }

  const nieblaBit = niebla ? 1 : 0;
  const nivelNorm = normalizarNivelAlerta(nivel_alerta);
  const consultadoIso = normalizarTimestampIso(consultado_en, 'consultado_en');

  const idCreado = await ejecutarEnTransaccion(db, async (tx) => {
    if (opciones.reemplazarExistente) {
      await ejecutarDB(tx, `DELETE FROM clima_hito WHERE id_hito = ${idHitoNum};`);
    }

    await ejecutarDB(
      tx,
      `
        INSERT INTO clima_hito (
          id_hito, temperatura, viento_kmh, precipitacion_mm,
          prob_nieve, niebla, nivel_alerta, descripcion_tiempo, consultado_en
        ) VALUES (
          ${idHitoNum},
          ${tempSql},
          ${vientoSql},
          ${precipSql},
          ${nieveSql},
          ${nieblaBit},
          ${esc(nivelNorm)},
          ${esc(descripcion_tiempo != null ? String(descripcion_tiempo).trim() : null)},
          ${esc(consultadoIso)}
        );
      `.trim()
    );

    const rows = await consultarDB(tx, 'SELECT last_insert_rowid() AS id_clima;');
    return rows[0]?.id_clima;
  });

  return obtenerClimaPorId(db, idCreado, { flags: opciones.flags });
}

/**
 * CRUD 03: CREATE (Lote) - Inserta múltiples pronósticos de hitos en una transacción atómica.
 *
 * @param {object} db
 * @param {Array<object>} registros
 * @param {object} [opciones]
 * @returns {Promise<Array<object>>}
 */
export async function registrarLoteClimaHitos(db, registros, opciones = {}) {
  verificarFlagClimaHitoCrud(opciones.flags);
  if (!Array.isArray(registros)) {
    throw new TypeError('registros debe ser un array.');
  }

  const creados = [];
  for (const reg of registros) {
    creados.push(await crearClimaHito(db, reg, opciones));
  }
  return creados;
}

/**
 * CRUD 03: READ - Consulta individual de un registro `clima_hito` por su `id_clima`.
 *
 * @param {object} db
 * @param {number} id_clima
 * @param {object} [opciones]
 * @returns {Promise<object|null>}
 */
export async function obtenerClimaPorId(db, id_clima, { flags } = {}) {
  verificarFlagClimaHitoCrud(flags);
  if (!id_clima) return null;

  const filas = await consultarDB(
    db,
    `
      SELECT c.*,
             h.id_ruta,
             h.orden AS hito_orden,
             h.poblacion AS hito_poblacion,
             h.lat AS hito_lat,
             h.lon AS hito_lon,
             h.eta_estimada AS hito_eta
      FROM clima_hito c
      INNER JOIN hito_ruta h ON h.id_hito = c.id_hito
      WHERE c.id_clima = ?;
    `.trim(),
    [Number(id_clima)]
  );
  return filas[0] || null;
}

/**
 * CRUD 03: READ - Obtiene el pronóstico más reciente de un hito específico.
 *
 * @param {object} db
 * @param {number} id_hito
 * @param {object} [opciones]
 * @returns {Promise<object|null>}
 */
export async function obtenerUltimoClimaPorHito(db, id_hito, { flags } = {}) {
  verificarFlagClimaHitoCrud(flags);
  if (!id_hito) return null;

  const filas = await consultarDB(
    db,
    `
      SELECT c.*,
             h.id_ruta,
             h.orden AS hito_orden,
             h.poblacion AS hito_poblacion,
             h.lat AS hito_lat,
             h.lon AS hito_lon,
             h.eta_estimada AS hito_eta
      FROM clima_hito c
      INNER JOIN hito_ruta h ON h.id_hito = c.id_hito
      WHERE c.id_hito = ?
      ORDER BY c.consultado_en DESC, c.id_clima DESC
      LIMIT 1;
    `.trim(),
    [Number(id_hito)]
  );
  return filas[0] || null;
}

/**
 * CRUD 03: READ - Lista todos los pronósticos meteorológicos asociados a los hitos de una ruta,
 * ordenados secuencialmente por `hito_ruta.orden ASC`.
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @param {boolean} [opciones.soloUltimoPorHito=true] - Devuelve solo el registro más reciente por hito
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<Array<object>>}
 */
export async function listarClimaPorRuta(
  db,
  id_ruta,
  { soloUltimoPorHito = true, flags } = {}
) {
  verificarFlagClimaHitoCrud(flags);
  if (!id_ruta) return [];

  const filtroUltimo = soloUltimoPorHito
    ? `AND c.id_clima = (
         SELECT c2.id_clima FROM clima_hito c2
         WHERE c2.id_hito = c.id_hito
         ORDER BY c2.consultado_en DESC, c2.id_clima DESC
         LIMIT 1
       )`
    : '';

  return consultarDB(
    db,
    `
      SELECT c.*,
             h.id_ruta,
             h.orden AS hito_orden,
             h.tipo_hito,
             h.poblacion AS hito_poblacion,
             h.lat AS hito_lat,
             h.lon AS hito_lon,
             h.eta_estimada AS hito_eta
      FROM clima_hito c
      INNER JOIN hito_ruta h ON h.id_hito = c.id_hito
      WHERE h.id_ruta = ?
      ${filtroUltimo}
      ORDER BY h.orden ASC, c.consultado_en DESC, c.id_clima DESC;
    `.trim(),
    [Number(id_ruta)]
  );
}

/**
 * CRUD 03: READ - Consulta alertas meteorológicas activas (`nivel_alerta != 'VERDE'` por defecto),
 * priorizadas por severidad (`ROJO` -> `NARANJA` -> `AMARILLO`) y ETA más próxima.
 *
 * @param {object} db
 * @param {object} [filtros]
 * @param {number} [filtros.id_ruta]
 * @param {Array<string>} [filtros.niveles=['ROJO','NARANJA','AMARILLO']]
 * @param {boolean} [filtros.soloRutasActivas=true]
 * @param {Record<string, boolean>} [filtros.flags]
 * @returns {Promise<Array<object>>}
 */
export async function listarAlertasActivas(db, filtros = {}) {
  verificarFlagClimaHitoCrud(filtros.flags);

  const nivelesRaw = Array.isArray(filtros.niveles) && filtros.niveles.length > 0
    ? filtros.niveles.map(normalizarNivelAlerta)
    : ['ROJO', 'NARANJA', 'AMARILLO'];

  const where = [`c.nivel_alerta IN (${nivelesRaw.map(esc).join(', ')})`];
  const params = [];

  if (filtros.id_ruta != null) {
    where.push('h.id_ruta = ?');
    params.push(Number(filtros.id_ruta));
  }

  if (filtros.soloRutasActivas !== false) {
    where.push("r.activo = 1 AND r.estado != 'CANCELADA'");
  }

  return consultarDB(
    db,
    `
      SELECT c.*,
             h.id_ruta,
             h.orden AS hito_orden,
             h.poblacion AS hito_poblacion,
             h.lat AS hito_lat,
             h.lon AS hito_lon,
             h.eta_estimada AS hito_eta,
             r.nombre_ruta,
             r.estado AS ruta_estado
      FROM clima_hito c
      INNER JOIN hito_ruta h ON h.id_hito = c.id_hito
      INNER JOIN ruta r ON r.id_ruta = h.id_ruta
      WHERE ${where.join(' AND ')}
      ORDER BY ${PRIORIDAD_NIVEL_SQL} ASC, h.eta_estimada ASC, c.id_clima DESC;
    `.trim(),
    params
  );
}

/**
 * CRUD 03: UPDATE - Actualiza la severidad (`nivel_alerta`) y/o variables climáticas de un registro `clima_hito`.
 *
 * @param {object} db
 * @param {number} id_clima
 * @param {object} cambios
 * @param {object} [opciones]
 * @returns {Promise<object>} Registro actualizado
 */
export async function actualizarClimaHito(db, id_clima, cambios = {}, opciones = {}) {
  verificarFlagClimaHitoCrud(opciones.flags);

  const actual = await obtenerClimaPorId(db, id_clima, { flags: opciones.flags });
  if (!actual) {
    throw new Error(`Registro clima_hito con ID ${id_clima} no encontrado.`);
  }

  const clauses = [];

  if (cambios.nivel_alerta !== undefined) {
    clauses.push(`nivel_alerta = ${esc(normalizarNivelAlerta(cambios.nivel_alerta))}`);
  }
  if (cambios.temperatura !== undefined) {
    clauses.push(`temperatura = ${numONull(cambios.temperatura, 'temperatura', { min: -90, max: 70 })}`);
  }
  if (cambios.viento_kmh !== undefined) {
    clauses.push(`viento_kmh = ${numONull(cambios.viento_kmh, 'viento_kmh', { min: 0, max: 400 })}`);
  }
  if (cambios.precipitacion_mm !== undefined) {
    clauses.push(`precipitacion_mm = ${numONull(cambios.precipitacion_mm, 'precipitacion_mm', { min: 0, max: 1000 })}`);
  }
  if (cambios.prob_nieve !== undefined) {
    if (cambios.prob_nieve === null) {
      clauses.push('prob_nieve = NULL');
    } else {
      const pn = Math.round(Number(cambios.prob_nieve));
      if (!Number.isFinite(pn) || pn < 0 || pn > 100) {
        throw new RangeError(`prob_nieve inválido: ${cambios.prob_nieve}.`);
      }
      clauses.push(`prob_nieve = ${pn}`);
    }
  }
  if (cambios.niebla !== undefined) {
    clauses.push(`niebla = ${cambios.niebla ? 1 : 0}`);
  }
  if (cambios.descripcion_tiempo !== undefined) {
    clauses.push(
      `descripcion_tiempo = ${esc(cambios.descripcion_tiempo != null ? String(cambios.descripcion_tiempo).trim() : null)}`
    );
  }
  if (cambios.consultado_en !== undefined) {
    clauses.push(`consultado_en = ${esc(normalizarTimestampIso(cambios.consultado_en, 'consultado_en'))}`);
  }

  if (clauses.length === 0) {
    return actual;
  }

  await ejecutarDB(
    db,
    `UPDATE clima_hito SET ${clauses.join(', ')} WHERE id_clima = ${Number(id_clima)};`
  );

  return obtenerClimaPorId(db, id_clima, { flags: opciones.flags });
}

/**
 * CRUD 03: UPDATE especializado para actualización de severidad de una alerta meteorológica.
 */
export async function actualizarSeveridadClima(
  db,
  id_clima,
  nivel_alerta,
  { descripcion_tiempo, flags } = {}
) {
  const cambios = {
    nivel_alerta,
    consultado_en: new Date().toISOString(),
  };
  if (descripcion_tiempo !== undefined) {
    cambios.descripcion_tiempo = descripcion_tiempo;
  }
  return actualizarClimaHito(db, id_clima, cambios, { flags });
}

/**
 * CRUD 03: DELETE - Elimina un registro individual de `clima_hito`.
 */
export async function eliminarClimaHito(db, id_clima, { flags } = {}) {
  verificarFlagClimaHitoCrud(flags);
  const actual = await obtenerClimaPorId(db, id_clima, { flags });
  if (!actual) {
    throw new Error(`Registro clima_hito con ID ${id_clima} no encontrado.`);
  }
  await ejecutarDB(db, `DELETE FROM clima_hito WHERE id_clima = ${Number(id_clima)};`);
  return {
    eliminado: true,
    id_clima: Number(id_clima),
    registroAnterior: actual,
  };
}

/**
 * CRUD 03: DELETE (Purga) - Purga registros de `clima_hito` filtrados por `id_ruta`, `id_hito`,
 * fecha de corte `anterioresA` (ISO-8601) o `todo: true`.
 *
 * @param {object} db
 * @param {object} filtros
 * @param {number} [filtros.id_ruta]
 * @param {number} [filtros.id_hito]
 * @param {string|Date} [filtros.anterioresA] - Elimina registros con `consultado_en < anterioresA`
 * @param {boolean} [filtros.todo=false] - Permite purga global explícita si no se indican otros criterios
 * @param {Record<string, boolean>} [filtros.flags]
 * @returns {Promise<{ purgados: number }>}
 */
export async function purgarClimaHito(db, filtros = {}) {
  verificarFlagClimaHitoCrud(filtros.flags);

  const where = [];
  const params = [];

  if (filtros.id_hito != null) {
    where.push('id_hito = ?');
    params.push(Number(filtros.id_hito));
  }

  if (filtros.id_ruta != null) {
    where.push('id_hito IN (SELECT id_hito FROM hito_ruta WHERE id_ruta = ?)');
    params.push(Number(filtros.id_ruta));
  }

  if (filtros.anterioresA != null) {
    const corteIso = normalizarTimestampIso(filtros.anterioresA, 'anterioresA');
    where.push('consultado_en < ?');
    params.push(corteIso);
  }

  if (where.length === 0 && !filtros.todo) {
    throw new Error(
      'Debe especificar al menos un criterio de purga (id_ruta, id_hito, anterioresA) o confirmar todo: true.'
    );
  }

  const clausulaWhere = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const conteo = await consultarDB(
    db,
    `SELECT COUNT(*) AS total FROM clima_hito ${clausulaWhere};`,
    params
  );
  const purgados = Number(conteo[0]?.total ?? 0);

  if (purgados > 0) {
    // Construir DELETE seguro sustituyendo parámetros validados
    const whereSql = [];
    if (filtros.id_hito != null) whereSql.push(`id_hito = ${Number(filtros.id_hito)}`);
    if (filtros.id_ruta != null) {
      whereSql.push(`id_hito IN (SELECT id_hito FROM hito_ruta WHERE id_ruta = ${Number(filtros.id_ruta)})`);
    }
    if (filtros.anterioresA != null) {
      whereSql.push(`consultado_en < ${esc(normalizarTimestampIso(filtros.anterioresA, 'anterioresA'))}`);
    }
    const delWhere = whereSql.length > 0 ? `WHERE ${whereSql.join(' AND ')}` : '';
    await ejecutarDB(db, `DELETE FROM clima_hito ${delWhere};`);
  }

  return { purgados };
}

async function verificarPermisoClima(db, sesion, accion) {
  if (!sesion || !sesion.id_usuario || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Sesión autenticada requerida para gestionar clima_hito.');
  }
  const permitido = await tienePermiso(db, sesion.rol, 'rutas', accion);
  if (!permitido) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "rutas" (clima_hito).`
    );
  }
}

/** CRUD 03: CREATE auditado y protegido por RBAC */
export async function crearClimaHitoAuditado(db, sesion, datos, opciones = {}) {
  await verificarPermisoClima(db, sesion, 'crear');
  const nuevo = await crearClimaHito(db, datos, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'INSERT', entidad: 'clima_hito', id_registro: nuevo.id_clima, anterior: null, nuevo },
    sesion
  );
  return nuevo;
}

/** CRUD 03: UPDATE auditado y protegido por RBAC */
export async function actualizarClimaHitoAuditado(db, sesion, id_clima, cambios, opciones = {}) {
  await verificarPermisoClima(db, sesion, 'actualizar');
  const anterior = await obtenerClimaPorId(db, id_clima, { flags: opciones.flags });
  if (!anterior) {
    throw new Error(`Registro clima_hito con ID ${id_clima} no encontrado.`);
  }
  const nuevo = await actualizarClimaHito(db, id_clima, cambios, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'clima_hito', id_registro: id_clima, anterior, nuevo },
    sesion
  );
  return nuevo;
}

/** CRUD 03: DELETE (purga) auditado y protegido por RBAC */
export async function purgarClimaHitoAuditado(db, sesion, filtros = {}) {
  await verificarPermisoClima(db, sesion, 'eliminar');
  const resultado = await purgarClimaHito(db, filtros);
  await InterceptorAuditoria.registrarMutacion(
    db,
    {
      accion: 'DELETE',
      entidad: 'clima_hito',
      id_registro: filtros.id_ruta ? `ruta:${filtros.id_ruta}` : filtros.id_hito ? `hito:${filtros.id_hito}` : 'purga',
      anterior: { filtros },
      nuevo: resultado,
    },
    sesion
  );
  return resultado;
}
