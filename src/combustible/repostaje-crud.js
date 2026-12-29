/**
 * Servicio CRUD 05 para la entidad `repostaje` (Tickets de Repostaje y Consumos)
 * Componente: M03-Combustible; M11-Reportes | Tarea: TTTRUCKS-94 (Subtarea 1 de TTTRUCKS-93)
 *
 * Implementa el ciclo de vida completo sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: alta de ticket con litros, precio/litro, cálculo exacto de importe_total y odómetro
 *   - READ: consulta individual y listado filtrado por vehículo, conductor, ruta, estación y fechas
 *   - UPDATE: corrección de litros, precio/litro (recalculando importe_total) u odómetro
 *   - DELETE: anulación lógica (`activo = 0`) preservando trazabilidad contable
 *   - Wrappers auditados con protección RBAC en `log_auditoria`
 *
 * Feature flag: `FF_TTTRUCKS_94_CRUD_REPOSTAJE`
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-94 */
export const FEATURE_FLAG_TTTRUCKS_94 = Object.freeze({
  flag: 'FF_TTTRUCKS_94_CRUD_REPOSTAJE',
  subtarea: 'TTTRUCKS-94',
  historia: 'TTTRUCKS-93',
  crud: 'CRUD-05',
  entidad: 'repostaje',
  componente: 'M03-Combustible;M11-Reportes',
  habilitadoPorDefecto: true,
});

export function verificarFlagRepostajeCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_94.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_94.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_94.flag} (TTTRUCKS-94) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

function intONull(val) {
  if (val === undefined || val === null || val === '') return 'NULL';
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw new RangeError(`Identificador entero positivo inválido: '${val}'.`);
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

async function asegurarColumnaFotoTicket(db) {
  try {
    const cols = await consultarDB(db, 'PRAGMA table_info(repostaje);');
    if (Array.isArray(cols) && !cols.some((c) => c.name === 'foto_ticket')) {
      await ejecutarDB(db, 'ALTER TABLE repostaje ADD COLUMN foto_ticket TEXT;');
    }
  } catch {
    // Si la tabla aún no existe o el motor no soporta ALTER en este punto, continuar sin romper
  }
}

async function exigirPermisoRepostaje(db, sesion, accion) {
  if (!sesion || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Se requiere sesión activa para operar sobre repostaje.');
  }
  const okRutas = await tienePermiso(db, sesion.rol, 'rutas', accion);
  if (okRutas) return;
  // Un conductor autenticado con permiso operativo de registro (tacografo.crear) puede dar de alta tickets de repostaje
  if (accion === 'crear' && sesion.rol === 'ROL_CONDUCTOR') {
    const okOperativo = await tienePermiso(db, sesion.rol, 'tacografo', 'crear');
    if (okOperativo) return;
  }
  throw new ForbiddenError(
    `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "rutas" (repostaje).`
  );
}

/**
 * Calcula el importe exacto de un ticket de repostaje (`litros * precio_litro`) redondeado a 2 decimales.
 */
export function calcularImporteRepostaje(litros, precioLitro) {
  const l = Number(litros);
  const p = Number(precioLitro);
  if (!Number.isFinite(l) || l <= 0) {
    throw new RangeError(`litros debe ser un número positivo: '${litros}'.`);
  }
  if (!Number.isFinite(p) || p <= 0) {
    throw new RangeError(`precio_litro debe ser un número positivo: '${precioLitro}'.`);
  }
  return Number((l * p).toFixed(2));
}

/**
 * CRUD 05 — CREATE: Alta de ticket de repostaje con cálculo exacto del importe total.
 */
export async function crearRepostaje(db, datos = {}, opciones = {}) {
  verificarFlagRepostajeCrud(opciones.flags);
  await asegurarColumnaFotoTicket(db);

  const idVehiculo = Number(datos.id_vehiculo);
  const idUsuario = Number(datos.id_usuario);
  if (!Number.isInteger(idVehiculo) || idVehiculo <= 0) {
    throw new RangeError('id_vehiculo es obligatorio y debe ser un entero positivo.');
  }
  if (!Number.isInteger(idUsuario) || idUsuario <= 0) {
    throw new RangeError('id_usuario es obligatorio y debe ser un entero positivo.');
  }

  const litros = Number(Number(datos.litros).toFixed(2));
  const precioLitro = Number(Number(datos.precio_litro).toFixed(3));
  const importeCalculado = calcularImporteRepostaje(litros, precioLitro);

  const odometroKm = Number(datos.odometro_km);
  if (!Number.isFinite(odometroKm) || odometroKm < 0) {
    throw new RangeError(`odometro_km debe ser un número >= 0: '${datos.odometro_km}'.`);
  }

  // Verificar existencia del vehículo y coherencia de odómetro si se solicita
  const vehs = await consultarDB(db, 'SELECT id_vehiculo, km_actuales FROM vehiculo WHERE id_vehiculo = ?;', [idVehiculo]);
  if (vehs.length === 0) {
    throw new Error(`Vehículo con ID ${idVehiculo} no encontrado.`);
  }
  if (opciones.validarOdometroMonotonico && odometroKm < Number(vehs[0].km_actuales || 0)) {
    throw new RangeError(
      `El odómetro (${odometroKm} km) no puede ser inferior al kilometraje actual del vehículo (${vehs[0].km_actuales} km).`
    );
  }

  const fechaHora = datos.fecha_hora ? String(datos.fecha_hora).trim() : new Date().toISOString();
  const numTicket = datos.num_ticket != null && String(datos.num_ticket).trim() !== ''
    ? String(datos.num_ticket).trim()
    : null;
  const fotoTicket = datos.foto_ticket != null && String(datos.foto_ticket).trim() !== ''
    ? String(datos.foto_ticket).trim()
    : null;

  await ejecutarDB(
    db,
    `INSERT INTO repostaje (
      id_ruta, id_vehiculo, id_usuario, id_estacion,
      fecha_hora, litros, precio_litro, importe_total, odometro_km, num_ticket, foto_ticket, activo
    ) VALUES (
      ${intONull(datos.id_ruta)},
      ${idVehiculo},
      ${idUsuario},
      ${intONull(datos.id_estacion)},
      ${esc(fechaHora)},
      ${litros},
      ${precioLitro},
      ${importeCalculado},
      ${Number(odometroKm.toFixed(1))},
      ${esc(numTicket)},
      ${esc(fotoTicket)},
      1
    );`
  );

  // Actualizar odómetro del vehículo si el ticket refleja un kilometraje superior
  if (opciones.sincronizarOdometro !== false && odometroKm > Number(vehs[0].km_actuales || 0)) {
    await ejecutarDB(
      db,
      `UPDATE vehiculo SET km_actuales = ${Number(odometroKm.toFixed(1))} WHERE id_vehiculo = ${idVehiculo};`
    );
  }

  const filas = await consultarDB(db, 'SELECT * FROM repostaje ORDER BY id_repostaje DESC LIMIT 1;');
  return filas[0] || null;
}

/**
 * CRUD 05 — READ por ID.
 */
export async function obtenerRepostajePorId(db, idRepostaje, opciones = {}) {
  verificarFlagRepostajeCrud(opciones.flags);
  await asegurarColumnaFotoTicket(db);
  const id = Number(idRepostaje);
  if (!Number.isInteger(id) || id <= 0) return null;
  const filas = await consultarDB(
    db,
    `SELECT r.*,
            v.matricula AS vehiculo_matricula,
            v.consumo_medio AS vehiculo_consumo_ficha,
            u.nombre AS conductor_nombre,
            u.apellidos AS conductor_apellidos,
            e.rotulo AS estacion_rotulo,
            rt.nombre_ruta AS ruta_nombre
     FROM repostaje r
     LEFT JOIN vehiculo v ON v.id_vehiculo = r.id_vehiculo
     LEFT JOIN usuario u ON u.id_usuario = r.id_usuario
     LEFT JOIN estacion_serv e ON e.id_estacion = r.id_estacion
     LEFT JOIN ruta rt ON rt.id_ruta = r.id_ruta
     WHERE r.id_repostaje = ?;`,
    [id]
  );
  return filas[0] || null;
}

/**
 * CRUD 05 — READ: Consulta histórica filtrada por vehículo, conductor, ruta, estación y rango de fechas.
 */
export async function listarRepostajes(db, filtros = {}, opciones = {}) {
  verificarFlagRepostajeCrud(opciones.flags);
  await asegurarColumnaFotoTicket(db);

  const where = [];
  const params = [];

  if (filtros.soloActivos !== false) {
    where.push('r.activo = 1');
  }
  if (filtros.id_vehiculo != null) {
    where.push('r.id_vehiculo = ?');
    params.push(Number(filtros.id_vehiculo));
  }
  if (filtros.id_usuario != null) {
    where.push('r.id_usuario = ?');
    params.push(Number(filtros.id_usuario));
  }
  if (filtros.id_ruta != null) {
    where.push('r.id_ruta = ?');
    params.push(Number(filtros.id_ruta));
  }
  if (filtros.id_estacion != null) {
    where.push('r.id_estacion = ?');
    params.push(Number(filtros.id_estacion));
  }
  if (filtros.fechaDesde) {
    where.push('r.fecha_hora >= ?');
    params.push(String(filtros.fechaDesde));
  }
  if (filtros.fechaHasta) {
    where.push('r.fecha_hora <= ?');
    params.push(String(filtros.fechaHasta));
  }

  const sqlWhere = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return consultarDB(
    db,
    `SELECT r.*,
            v.matricula AS vehiculo_matricula,
            v.consumo_medio AS vehiculo_consumo_ficha,
            u.nombre AS conductor_nombre,
            u.apellidos AS conductor_apellidos,
            e.rotulo AS estacion_rotulo,
            rt.nombre_ruta AS ruta_nombre
     FROM repostaje r
     LEFT JOIN vehiculo v ON v.id_vehiculo = r.id_vehiculo
     LEFT JOIN usuario u ON u.id_usuario = r.id_usuario
     LEFT JOIN estacion_serv e ON e.id_estacion = r.id_estacion
     LEFT JOIN ruta rt ON rt.id_ruta = r.id_ruta
     ${sqlWhere}
     ORDER BY r.fecha_hora DESC, r.id_repostaje DESC;`,
    params
  );
}

/**
 * CRUD 05 — UPDATE: Corrección de litros, precio/litro, odómetro o número de ticket,
 * recalculando automáticamente el `importe_total` exacto.
 */
export async function actualizarRepostaje(db, idRepostaje, cambios = {}, opciones = {}) {
  verificarFlagRepostajeCrud(opciones.flags);

  const actual = await obtenerRepostajePorId(db, idRepostaje, opciones);
  if (!actual) {
    throw new Error(`Ticket de repostaje con ID ${idRepostaje} no encontrado.`);
  }

  const nuevosLitros =
    cambios.litros !== undefined ? Number(Number(cambios.litros).toFixed(2)) : Number(actual.litros);
  const nuevoPrecio =
    cambios.precio_litro !== undefined
      ? Number(Number(cambios.precio_litro).toFixed(3))
      : Number(actual.precio_litro);
  const nuevoImporte = calcularImporteRepostaje(nuevosLitros, nuevoPrecio);

  const sets = [];
  if (cambios.litros !== undefined || cambios.precio_litro !== undefined) {
    sets.push(`litros = ${nuevosLitros}`);
    sets.push(`precio_litro = ${nuevoPrecio}`);
    sets.push(`importe_total = ${nuevoImporte}`);
  }
  if (cambios.odometro_km !== undefined) {
    const odo = Number(cambios.odometro_km);
    if (!Number.isFinite(odo) || odo < 0) {
      throw new RangeError(`odometro_km inválido: '${cambios.odometro_km}'.`);
    }
    sets.push(`odometro_km = ${Number(odo.toFixed(1))}`);
  }
  if (cambios.num_ticket !== undefined) {
    sets.push(`num_ticket = ${esc(cambios.num_ticket == null ? null : String(cambios.num_ticket).trim())}`);
  }
  if (cambios.id_estacion !== undefined) {
    sets.push(`id_estacion = ${intONull(cambios.id_estacion)}`);
  }
  if (cambios.id_ruta !== undefined) {
    sets.push(`id_ruta = ${intONull(cambios.id_ruta)}`);
  }
  if (cambios.fecha_hora !== undefined) {
    sets.push(`fecha_hora = ${esc(String(cambios.fecha_hora).trim())}`);
  }
  if (cambios.foto_ticket !== undefined) {
    sets.push(`foto_ticket = ${esc(cambios.foto_ticket == null ? null : String(cambios.foto_ticket).trim())}`);
  }

  if (sets.length === 0) return actual;

  await ejecutarDB(db, `UPDATE repostaje SET ${sets.join(', ')} WHERE id_repostaje = ${actual.id_repostaje};`);
  return obtenerRepostajePorId(db, actual.id_repostaje, opciones);
}

/**
 * CRUD 05 — DELETE: Anulación lógica (`activo = 0`) del ticket de repostaje.
 */
export async function anularRepostaje(db, idRepostaje, opciones = {}) {
  verificarFlagRepostajeCrud(opciones.flags);

  const actual = await obtenerRepostajePorId(db, idRepostaje, opciones);
  if (!actual) {
    throw new Error(`Ticket de repostaje con ID ${idRepostaje} no encontrado.`);
  }
  await ejecutarDB(db, `UPDATE repostaje SET activo = 0 WHERE id_repostaje = ${actual.id_repostaje};`);
  return obtenerRepostajePorId(db, actual.id_repostaje, opciones);
}

/**
 * Wrappers auditados con guardia RBAC y registro en `log_auditoria`.
 */
export async function crearRepostajeAuditado(db, sesion, datos, opciones = {}) {
  await exigirPermisoRepostaje(db, sesion, 'crear');
  const creado = await crearRepostaje(db, datos, opciones);
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'INSERT',
      entidad: 'repostaje',
      id_registro: creado.id_repostaje,
      valor_anterior: null,
      valor_nuevo: creado,
    },
    sesion
  );
  return creado;
}

export async function actualizarRepostajeAuditado(db, sesion, idRepostaje, cambios, opciones = {}) {
  await exigirPermisoRepostaje(db, sesion, 'actualizar');
  const anterior = await obtenerRepostajePorId(db, idRepostaje, opciones);
  const actualizado = await actualizarRepostaje(db, idRepostaje, cambios, opciones);
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'UPDATE',
      entidad: 'repostaje',
      id_registro: actualizado.id_repostaje,
      valor_anterior: anterior,
      valor_nuevo: actualizado,
    },
    sesion
  );
  return actualizado;
}

export async function anularRepostajeAuditado(db, sesion, idRepostaje, opciones = {}) {
  await exigirPermisoRepostaje(db, sesion, 'eliminar');
  const anterior = await obtenerRepostajePorId(db, idRepostaje, opciones);
  const anulado = await anularRepostaje(db, idRepostaje, opciones);
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'DELETE',
      entidad: 'repostaje',
      id_registro: anulado.id_repostaje,
      valor_anterior: anterior,
      valor_nuevo: anulado,
    },
    sesion
  );
  return anulado;
}
