/**
 * Servicio CRUD 01 para la entidad `ruta`
 * Componente: M01-Rutas; M04-Persistencia-SQLite | Tarea: TTTRUCKS-56 (Subtarea 2 de TTTRUCKS-54)
 *
 * Implementa el ciclo de vida completo sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: alta de ruta con origen, destino, distancia, duración, geometría OSRM y hitos opcionales
 *   - READ: consulta individual y listado filtrado por fecha, vehículo, conductor, estado y texto
 *   - UPDATE: cambio de estado, reasignación de vehículo/remolque y observaciones
 *   - DELETE: baja lógica (preservando historial) o borrado físico en cascada con hitos (`ON DELETE CASCADE`)
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_56_CRUD_RUTA`.
 */

import { validarCoordenada } from './haversine.js';
import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-56 */
export const FEATURE_FLAG_TTTRUCKS_56 = Object.freeze({
  flag: 'FF_TTTRUCKS_56_CRUD_RUTA',
  subtarea: 'TTTRUCKS-56',
  historia: 'TTTRUCKS-54',
  crud: 'CRUD-01',
  entidad: 'ruta',
  habilitadoPorDefecto: true,
});

/** Estados operativos válidos del ciclo de vida de una ruta */
export const ESTADOS_RUTA = Object.freeze([
  'PLANIFICADA',
  'EN_CURSO',
  'COMPLETADA',
  'CANCELADA',
]);

/** Modos soportados para la operación DELETE de CRUD 01 */
export const MODOS_ELIMINACION_RUTA = Object.freeze({
  LOGICA: 'logica',
  CASCADA: 'cascada',
});

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-56 esté activo.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagRutaCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_56.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_56.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_56.flag} (TTTRUCKS-56) deshabilitado.`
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
  if (!Number.isFinite(n)) {
    throw new TypeError(`Valor numérico inválido: '${val}'.`);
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
      // Ignorar si la transacción ya fue cerrada
    }
    throw error;
  }
}

/**
 * Garantiza de forma idempotente que la tabla `ruta` cuente con la columna `observaciones`
 * tanto en bases recién inicializadas como en bases migradas de Sprint 1.
 *
 * @param {object} db
 */
export async function asegurarColumnaObservaciones(db) {
  const columnas = await consultarDB(db, 'PRAGMA table_info(ruta);');
  const existe = Array.isArray(columnas) && columnas.some((c) => c.name === 'observaciones');
  if (!existe) {
    await ejecutarDB(db, 'ALTER TABLE ruta ADD COLUMN observaciones TEXT;');
  }
}

function normalizarFechaIso(valor, nombreCampo) {
  if (!valor) {
    throw new Error(`El campo ${nombreCampo} es obligatorio.`);
  }
  const fecha = valor instanceof Date ? valor : new Date(String(valor));
  if (Number.isNaN(fecha.getTime())) {
    throw new RangeError(`Fecha inválida en ${nombreCampo}: '${valor}'.`);
  }
  return fecha.toISOString();
}

function validarEstadoRuta(estado) {
  const norm = String(estado || '').trim().toUpperCase();
  if (!ESTADOS_RUTA.includes(norm)) {
    throw new RangeError(
      `Estado de ruta inválido: '${estado}'. Válidos: ${ESTADOS_RUTA.join(', ')}.`
    );
  }
  return norm;
}

/**
 * CRUD 01: CREATE - Da de alta una ruta con origen, destino, distancia, duración, geometría OSRM
 * y, opcionalmente, sus hitos iniciales de forma atómica.
 *
 * @param {object} db - Cliente `SqliteClient` o `DatabaseSync`
 * @param {object} datos - Datos de la ruta
 * @param {object} [opciones]
 * @param {Record<string, boolean>} [opciones.flags] - Mapa opcional de feature flags
 * @returns {Promise<object>} Ruta recién creada (con `hitos` si se incluyeron)
 */
export async function crearRuta(db, datos, opciones = {}) {
  verificarFlagRutaCrud(opciones.flags);
  await asegurarColumnaObservaciones(db);

  const {
    id_usuario,
    id_vehiculo = null,
    id_remolque = null,
    nombre_ruta,
    origen_texto,
    origen_cp = null,
    origen_lat,
    origen_lon,
    destino_texto,
    destino_cp = null,
    destino_lat,
    destino_lon,
    distancia_km,
    duracion_segundos,
    geometria_osrm = null,
    fecha_salida,
    fecha_llegada_estimada = null,
    estado = 'PLANIFICADA',
    observaciones = null,
    hitos = null,
  } = datos || {};

  if (!Number.isInteger(Number(id_usuario)) || Number(id_usuario) <= 0) {
    throw new Error('id_usuario es obligatorio y debe ser un entero positivo.');
  }
  if (!nombre_ruta || typeof nombre_ruta !== 'string' || !nombre_ruta.trim()) {
    throw new Error('nombre_ruta es obligatorio.');
  }
  if (!origen_texto || typeof origen_texto !== 'string' || !origen_texto.trim()) {
    throw new Error('origen_texto es obligatorio.');
  }
  if (!destino_texto || typeof destino_texto !== 'string' || !destino_texto.trim()) {
    throw new Error('destino_texto es obligatorio.');
  }

  const coordOrigen = validarCoordenada({ lat: origen_lat, lon: origen_lon }, 'Origen');
  const coordDestino = validarCoordenada({ lat: destino_lat, lon: destino_lon }, 'Destino');

  const distKm = Number(distancia_km);
  if (!Number.isFinite(distKm) || distKm < 0) {
    throw new RangeError('distancia_km debe ser un número finito mayor o igual que 0.');
  }

  const durSeg = Math.round(Number(duracion_segundos));
  if (!Number.isFinite(durSeg) || durSeg < 0) {
    throw new RangeError('duracion_segundos debe ser un entero mayor o igual que 0.');
  }

  const fechaSalidaIso = normalizarFechaIso(fecha_salida, 'fecha_salida');
  const fechaLlegadaIso = fecha_llegada_estimada
    ? normalizarFechaIso(fecha_llegada_estimada, 'fecha_llegada_estimada')
    : new Date(new Date(fechaSalidaIso).getTime() + durSeg * 1000).toISOString();

  const estadoNorm = validarEstadoRuta(estado);

  const geometriaSerializada =
    geometria_osrm == null
      ? null
      : typeof geometria_osrm === 'string'
        ? geometria_osrm
        : JSON.stringify(geometria_osrm);

  const idRutaCreada = await ejecutarEnTransaccion(db, async (tx) => {
    const sqlRuta = `
      INSERT INTO ruta (
        id_usuario, id_vehiculo, id_remolque, nombre_ruta,
        origen_texto, origen_cp, origen_lat, origen_lon,
        destino_texto, destino_cp, destino_lat, destino_lon,
        distancia_km, duracion_segundos, geometria_osrm,
        fecha_salida, fecha_llegada_estimada, estado, observaciones, activo
      ) VALUES (
        ${Number(id_usuario)},
        ${numONull(id_vehiculo)},
        ${numONull(id_remolque)},
        ${esc(nombre_ruta.trim())},
        ${esc(origen_texto.trim())},
        ${esc(origen_cp ? String(origen_cp).trim() : null)},
        ${coordOrigen.lat},
        ${coordOrigen.lon},
        ${esc(destino_texto.trim())},
        ${esc(destino_cp ? String(destino_cp).trim() : null)},
        ${coordDestino.lat},
        ${coordDestino.lon},
        ${Number(distKm.toFixed(2))},
        ${durSeg},
        ${esc(geometriaSerializada)},
        ${esc(fechaSalidaIso)},
        ${esc(fechaLlegadaIso)},
        ${esc(estadoNorm)},
        ${esc(observaciones != null ? String(observaciones).trim() : null)},
        1
      );
    `.trim();

    await ejecutarDB(tx, sqlRuta);
    const filasId = await consultarDB(tx, 'SELECT last_insert_rowid() AS id_ruta;');
    const nuevoId = filasId[0]?.id_ruta;

    if (Array.isArray(hitos) && hitos.length > 0) {
      for (let i = 0; i < hitos.length; i += 1) {
        const h = hitos[i];
        const coordH = validarCoordenada({ lat: h.lat, lon: h.lon }, `Hito ${i + 1}`);
        const orden = Number.isInteger(Number(h.orden)) ? Number(h.orden) : i + 1;
        const tipoHito = String(h.tipo_hito || h.tipoHito || 'PARADA').trim().toUpperCase();
        const etaHito = normalizarFechaIso(h.eta_estimada || h.etaEstimada || fechaSalidaIso, `hitos[${i}].eta_estimada`);
        const estancia = Math.max(0, Math.round(Number(h.tiempo_estancia_min ?? h.tiempoEstanciaMin ?? 0)));

        await ejecutarDB(
          tx,
          `
            INSERT INTO hito_ruta (
              id_ruta, orden, tipo_hito, poblacion, lat, lon,
              eta_estimada, tiempo_estancia_min, comentarios
            ) VALUES (
              ${nuevoId},
              ${orden},
              ${esc(tipoHito)},
              ${esc(h.poblacion ?? null)},
              ${coordH.lat},
              ${coordH.lon},
              ${esc(etaHito)},
              ${estancia},
              ${esc(h.comentarios ?? null)}
            );
          `.trim()
        );
      }
    }

    return nuevoId;
  });

  return obtenerRutaPorId(db, idRutaCreada, {
    incluirHitos: Array.isArray(hitos) && hitos.length > 0,
    flags: opciones.flags,
  });
}

/**
 * Helper de integración con TTTRUCKS-55: persiste directamente una ruta confirmada o previsualizada
 * generada por `PlanificadorRutasHibrido`.
 *
 * @param {object} db
 * @param {object} planificacion - Resultado de `previsualizarRuta()` o `confirmarRutaOsrm()`
 * @param {object} metadatos - `{ id_usuario, nombre_ruta?, id_vehiculo?, id_remolque?, observaciones? }`
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function crearRutaDesdePlanificacion(db, planificacion, metadatos = {}, opciones = {}) {
  if (!planificacion || !planificacion.origen || !planificacion.destino) {
    throw new TypeError('Se requiere un objeto de planificación válido con origen y destino.');
  }

  const nombrePorDefecto = `${planificacion.origen.poblacion} - ${planificacion.destino.poblacion}`;

  return crearRuta(
    db,
    {
      id_usuario: metadatos.id_usuario,
      id_vehiculo: metadatos.id_vehiculo ?? null,
      id_remolque: metadatos.id_remolque ?? null,
      nombre_ruta: metadatos.nombre_ruta || nombrePorDefecto,
      origen_texto: planificacion.origen.etiqueta || planificacion.origen.poblacion,
      origen_cp: planificacion.origen.cp ?? null,
      origen_lat: planificacion.origen.lat,
      origen_lon: planificacion.origen.lon,
      destino_texto: planificacion.destino.etiqueta || planificacion.destino.poblacion,
      destino_cp: planificacion.destino.cp ?? null,
      destino_lat: planificacion.destino.lat,
      destino_lon: planificacion.destino.lon,
      distancia_km: planificacion.distanciaKm ?? planificacion.distanciaEstimadaKm,
      duracion_segundos: planificacion.duracionSegundos ?? planificacion.duracionTotalSegundos,
      geometria_osrm: planificacion.geometriaOsrm ?? null,
      fecha_salida: planificacion.fechaSalida,
      fecha_llegada_estimada: planificacion.fechaLlegadaEstimada,
      estado: metadatos.estado || 'PLANIFICADA',
      observaciones: metadatos.observaciones ?? null,
      hitos: Array.isArray(planificacion.hitos) ? planificacion.hitos : null,
    },
    opciones
  );
}

/**
 * CRUD 01: READ - Consulta individual de una ruta por su `id_ruta`.
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @param {boolean} [opciones.incluirHitos=false]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<object|null>}
 */
export async function obtenerRutaPorId(db, id_ruta, { incluirHitos = false, flags } = {}) {
  verificarFlagRutaCrud(flags);
  if (!id_ruta) return null;

  await asegurarColumnaObservaciones(db);

  const filas = await consultarDB(
    db,
    `
      SELECT r.*,
             v.matricula AS vehiculo_matricula,
             v.id_conductor AS vehiculo_id_conductor,
             u.nombre AS usuario_nombre
      FROM ruta r
      LEFT JOIN vehiculo v ON v.id_vehiculo = r.id_vehiculo
      LEFT JOIN usuario u ON u.id_usuario = r.id_usuario
      WHERE r.id_ruta = ?;
    `.trim(),
    [Number(id_ruta)]
  );

  const ruta = filas[0] || null;
  if (!ruta) return null;

  if (incluirHitos) {
    const hitos = await consultarDB(
      db,
      'SELECT * FROM hito_ruta WHERE id_ruta = ? ORDER BY orden ASC, id_hito ASC;',
      [Number(id_ruta)]
    );
    return { ...ruta, hitos };
  }

  return ruta;
}

/**
 * CRUD 01: READ - Listado filtrado de rutas por fecha, vehículo, conductor, estado y texto.
 *
 * @param {object} db
 * @param {object} [filtros]
 * @param {string} [filtros.fecha] - Día exacto `YYYY-MM-DD` sobre `fecha_salida`
 * @param {string} [filtros.fechaDesde] - Límite inferior ISO-8601 sobre `fecha_salida`
 * @param {string} [filtros.fechaHasta] - Límite superior ISO-8601 sobre `fecha_salida`
 * @param {number} [filtros.id_vehiculo] - Filtro por cabeza tractora asignada
 * @param {number} [filtros.id_remolque] - Filtro por semirremolque asignado
 * @param {number} [filtros.id_conductor] - Filtro por conductor (`ruta.id_usuario` o `vehiculo.id_conductor`)
 * @param {number} [filtros.id_usuario] - Filtro estricto por usuario propietario de la ruta
 * @param {string} [filtros.estado] - `'PLANIFICADA'|'EN_CURSO'|'COMPLETADA'|'CANCELADA'`
 * @param {boolean} [filtros.soloActivas=true] - Excluye rutas dadas de baja lógica (`activo = 0`)
 * @param {string} [filtros.busqueda] - Texto libre sobre nombre, origen, destino o CP
 * @param {number} [filtros.limite]
 * @param {number} [filtros.offset=0]
 * @param {'ASC'|'DESC'} [filtros.orden='DESC']
 * @param {Record<string, boolean>} [filtros.flags]
 * @returns {Promise<Array<object>>}
 */
export async function listarRutas(db, filtros = {}) {
  verificarFlagRutaCrud(filtros.flags);
  await asegurarColumnaObservaciones(db);

  const where = [];
  const params = [];

  if (filtros.soloActivas !== false) {
    where.push('r.activo = 1');
  }

  if (filtros.fecha) {
    where.push('substr(r.fecha_salida, 1, 10) = ?');
    params.push(String(filtros.fecha).trim().slice(0, 10));
  }

  if (filtros.fechaDesde) {
    where.push('r.fecha_salida >= ?');
    params.push(String(filtros.fechaDesde).trim());
  }

  if (filtros.fechaHasta) {
    where.push('r.fecha_salida <= ?');
    params.push(String(filtros.fechaHasta).trim());
  }

  if (filtros.id_vehiculo != null) {
    where.push('r.id_vehiculo = ?');
    params.push(Number(filtros.id_vehiculo));
  }

  if (filtros.id_remolque != null) {
    where.push('r.id_remolque = ?');
    params.push(Number(filtros.id_remolque));
  }

  if (filtros.id_usuario != null) {
    where.push('r.id_usuario = ?');
    params.push(Number(filtros.id_usuario));
  }

  if (filtros.id_conductor != null) {
    where.push('(r.id_usuario = ? OR v.id_conductor = ?)');
    params.push(Number(filtros.id_conductor), Number(filtros.id_conductor));
  }

  if (filtros.estado) {
    where.push('r.estado = ?');
    params.push(validarEstadoRuta(filtros.estado));
  }

  if (filtros.busqueda && String(filtros.busqueda).trim()) {
    const patron = `%${String(filtros.busqueda).trim()}%`;
    where.push(
      '(r.nombre_ruta LIKE ? OR r.origen_texto LIKE ? OR r.destino_texto LIKE ? OR r.origen_cp LIKE ? OR r.destino_cp LIKE ?)'
    );
    params.push(patron, patron, patron, patron, patron);
  }

  const direccion = String(filtros.orden || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
  let sql = `
    SELECT r.*,
           v.matricula AS vehiculo_matricula,
           v.id_conductor AS vehiculo_id_conductor,
           u.nombre AS usuario_nombre
    FROM ruta r
    LEFT JOIN vehiculo v ON v.id_vehiculo = r.id_vehiculo
    LEFT JOIN usuario u ON u.id_usuario = r.id_usuario
    ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY r.fecha_salida ${direccion}, r.id_ruta ${direccion}
  `.trim();

  if (Number.isInteger(filtros.limite) && filtros.limite > 0) {
    sql += ` LIMIT ${filtros.limite}`;
    if (Number.isInteger(filtros.offset) && filtros.offset >= 0) {
      sql += ` OFFSET ${filtros.offset}`;
    }
  }

  sql += ';';
  return consultarDB(db, sql, params);
}

/**
 * CRUD 01: UPDATE - Actualiza estado, vehículo, remolque, observaciones y metadatos de la ruta.
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} cambios
 * @param {object} [opciones]
 * @returns {Promise<object>} Ruta actualizada
 */
export async function actualizarRuta(db, id_ruta, cambios = {}, opciones = {}) {
  verificarFlagRutaCrud(opciones.flags);
  await asegurarColumnaObservaciones(db);

  const actual = await obtenerRutaPorId(db, id_ruta, { flags: opciones.flags });
  if (!actual) {
    throw new Error(`Ruta con ID ${id_ruta} no encontrada.`);
  }

  const clauses = [];

  if (cambios.estado !== undefined) {
    clauses.push(`estado = ${esc(validarEstadoRuta(cambios.estado))}`);
  }

  if (cambios.id_vehiculo !== undefined) {
    clauses.push(`id_vehiculo = ${numONull(cambios.id_vehiculo)}`);
  }

  if (cambios.id_remolque !== undefined) {
    clauses.push(`id_remolque = ${numONull(cambios.id_remolque)}`);
  }

  if (cambios.observaciones !== undefined) {
    const textoObs = cambios.observaciones == null ? null : String(cambios.observaciones).trim();
    clauses.push(`observaciones = ${esc(textoObs)}`);
  }

  if (cambios.nombre_ruta !== undefined) {
    if (!cambios.nombre_ruta || !String(cambios.nombre_ruta).trim()) {
      throw new Error('nombre_ruta no puede estar vacío.');
    }
    clauses.push(`nombre_ruta = ${esc(String(cambios.nombre_ruta).trim())}`);
  }

  if (cambios.distancia_km !== undefined) {
    const dist = Number(cambios.distancia_km);
    if (!Number.isFinite(dist) || dist < 0) {
      throw new RangeError('distancia_km debe ser >= 0.');
    }
    clauses.push(`distancia_km = ${Number(dist.toFixed(2))}`);
  }

  if (cambios.duracion_segundos !== undefined) {
    const dur = Math.round(Number(cambios.duracion_segundos));
    if (!Number.isFinite(dur) || dur < 0) {
      throw new RangeError('duracion_segundos debe ser >= 0.');
    }
    clauses.push(`duracion_segundos = ${dur}`);
  }

  if (cambios.geometria_osrm !== undefined) {
    const geom =
      cambios.geometria_osrm == null
        ? null
        : typeof cambios.geometria_osrm === 'string'
          ? cambios.geometria_osrm
          : JSON.stringify(cambios.geometria_osrm);
    clauses.push(`geometria_osrm = ${esc(geom)}`);
  }

  if (cambios.fecha_salida !== undefined) {
    clauses.push(`fecha_salida = ${esc(normalizarFechaIso(cambios.fecha_salida, 'fecha_salida'))}`);
  }

  if (cambios.fecha_llegada_estimada !== undefined) {
    const llegada =
      cambios.fecha_llegada_estimada == null
        ? null
        : normalizarFechaIso(cambios.fecha_llegada_estimada, 'fecha_llegada_estimada');
    clauses.push(`fecha_llegada_estimada = ${esc(llegada)}`);
  }

  if (cambios.activo !== undefined) {
    clauses.push(`activo = ${cambios.activo ? 1 : 0}`);
  }

  if (clauses.length === 0) {
    return actual;
  }

  await ejecutarDB(
    db,
    `UPDATE ruta SET ${clauses.join(', ')} WHERE id_ruta = ${Number(id_ruta)};`
  );

  return obtenerRutaPorId(db, id_ruta, { flags: opciones.flags });
}

/**
 * CRUD 01: DELETE (Baja lógica) - Desactiva la ruta preservando su registro histórico y sus hitos.
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @param {boolean} [opciones.cancelarEstado=true]
 * @returns {Promise<object>}
 */
export async function bajaLogicaRuta(db, id_ruta, { cancelarEstado = true, flags } = {}) {
  verificarFlagRutaCrud(flags);
  const cambios = { activo: 0 };
  if (cancelarEstado) {
    cambios.estado = 'CANCELADA';
  }
  return actualizarRuta(db, id_ruta, cambios, { flags });
}

/**
 * Reactiva una ruta previamente dada de baja lógica.
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function reactivarRuta(db, id_ruta, { flags } = {}) {
  verificarFlagRutaCrud(flags);
  const actual = await obtenerRutaPorId(db, id_ruta, { flags });
  if (!actual) {
    throw new Error(`Ruta con ID ${id_ruta} no encontrada.`);
  }
  const cambios = { activo: 1 };
  if (actual.estado === 'CANCELADA') {
    cambios.estado = 'PLANIFICADA';
  }
  return actualizarRuta(db, id_ruta, cambios, { flags });
}

/**
 * CRUD 01: DELETE (Borrado en cascada) - Elimina físicamente la ruta y sus registros `hito_ruta`
 * aprovechando `ON DELETE CASCADE` (con `PRAGMA foreign_keys = ON`).
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @returns {Promise<{ eliminada: boolean, modo: 'cascada', id_ruta: number, hitosEliminados: number }>}
 */
export async function eliminarRutaCascada(db, id_ruta, { flags } = {}) {
  verificarFlagRutaCrud(flags);
  const actual = await obtenerRutaPorId(db, id_ruta, { flags });
  if (!actual) {
    throw new Error(`Ruta con ID ${id_ruta} no encontrada.`);
  }

  const conteoPrevio = await consultarDB(
    db,
    'SELECT COUNT(*) AS total FROM hito_ruta WHERE id_ruta = ?;',
    [Number(id_ruta)]
  );
  const hitosAntes = Number(conteoPrevio[0]?.total ?? 0);

  await ejecutarDB(db, 'PRAGMA foreign_keys = ON;');
  await ejecutarDB(db, `DELETE FROM ruta WHERE id_ruta = ${Number(id_ruta)};`);

  return {
    eliminada: true,
    modo: MODOS_ELIMINACION_RUTA.CASCADA,
    id_ruta: Number(id_ruta),
    hitosEliminados: hitosAntes,
  };
}

/**
 * CRUD 01: DELETE unificado (baja lógica por defecto o borrado físico en cascada).
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @param {'logica'|'cascada'} [opciones.modo='logica']
 * @returns {Promise<object>}
 */
export async function eliminarRuta(db, id_ruta, { modo = MODOS_ELIMINACION_RUTA.LOGICA, cancelarEstado = true, flags } = {}) {
  verificarFlagRutaCrud(flags);
  if (modo === MODOS_ELIMINACION_RUTA.CASCADA) {
    return eliminarRutaCascada(db, id_ruta, { flags });
  }
  if (modo === MODOS_ELIMINACION_RUTA.LOGICA) {
    const ruta = await bajaLogicaRuta(db, id_ruta, { cancelarEstado, flags });
    return {
      eliminada: true,
      modo: MODOS_ELIMINACION_RUTA.LOGICA,
      id_ruta: Number(id_ruta),
      ruta,
    };
  }
  throw new RangeError(`Modo de eliminación no soportado: '${modo}'. Use 'logica' o 'cascada'.`);
}

async function verificarPermisoRutas(db, sesion, accion) {
  if (!sesion || !sesion.id_usuario || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Sesión autenticada requerida para gestionar rutas.');
  }
  const permitido = await tienePermiso(db, sesion.rol, 'rutas', accion);
  if (!permitido) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "rutas".`
    );
  }
}

/**
 * CRUD 01: CREATE auditado y protegido por RBAC (`rutas:crear`).
 */
export async function crearRutaAuditada(db, sesion, datos, opciones = {}) {
  await verificarPermisoRutas(db, sesion, 'crear');
  const nueva = await crearRuta(db, { ...datos, id_usuario: datos?.id_usuario ?? sesion.id_usuario }, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'INSERT', entidad: 'ruta', id_registro: nueva.id_ruta, anterior: null, nuevo: nueva },
    sesion
  );
  return nueva;
}

/**
 * CRUD 01: UPDATE auditado y protegido por RBAC (`rutas:actualizar`).
 */
export async function actualizarRutaAuditada(db, sesion, id_ruta, cambios, opciones = {}) {
  await verificarPermisoRutas(db, sesion, 'actualizar');
  const anterior = await obtenerRutaPorId(db, id_ruta, { flags: opciones.flags });
  if (!anterior) {
    throw new Error(`Ruta con ID ${id_ruta} no encontrada.`);
  }
  const nuevo = await actualizarRuta(db, id_ruta, cambios, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'ruta', id_registro: id_ruta, anterior, nuevo },
    sesion
  );
  return nuevo;
}

/**
 * CRUD 01: DELETE auditado y protegido por RBAC (`rutas:eliminar`).
 */
export async function eliminarRutaAuditada(db, sesion, id_ruta, opciones = {}) {
  await verificarPermisoRutas(db, sesion, 'eliminar');
  const anterior = await obtenerRutaPorId(db, id_ruta, { flags: opciones.flags });
  if (!anterior) {
    throw new Error(`Ruta con ID ${id_ruta} no encontrada.`);
  }
  const resultado = await eliminarRuta(db, id_ruta, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    {
      accion: opciones.modo === MODOS_ELIMINACION_RUTA.CASCADA ? 'DELETE' : 'UPDATE',
      entidad: 'ruta',
      id_registro: id_ruta,
      anterior,
      nuevo: resultado.ruta ?? null,
    },
    sesion
  );
  return resultado;
}
