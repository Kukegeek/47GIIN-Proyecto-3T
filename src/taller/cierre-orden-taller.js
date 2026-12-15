/**
 * Cierre de Órdenes de Taller con Imputación de Costes, Desglose de Piezas y Nuevo Odómetro
 * Componente: M08-Tacografo-Taller; M04-Persistencia-SQLite | Tarea: TTTRUCKS-82 (Subtarea 2 de TTTRUCKS-80)
 *
 * Implementa el cierre transaccional de órdenes de mantenimiento en `mantenimiento`:
 *   - Desglose normalizado de piezas sustituidas (nombre, referencia, cantidad, precio unitario)
 *   - Cálculo e imputación de costes (piezas + mano de obra + IVA opcional o importe total directo)
 *   - Actualización monotónica del odómetro en `vehiculo` (`km_actuales`) y restauración a `'ACTIVO'`
 *     cuando el vehículo estaba en `'TALLER'` sin otras órdenes abiertas
 *   - Actualización del umbral `proximo_km` y programación opcional automática de la siguiente revisión
 *   - Resumen de costes de taller acumulados por vehículo y tipo de intervención
 *   - Wrapper auditado y protegido por RBAC (`mantenimiento:actualizar` + `log_auditoria`)
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_82_CIERRE_ORDEN_TALLER`.
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';
import {
  obtenerMantenimientoPorId,
  crearMantenimiento,
} from './mantenimiento-crud.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-82 */
export const FEATURE_FLAG_TTTRUCKS_82 = Object.freeze({
  flag: 'FF_TTTRUCKS_82_CIERRE_ORDEN_TALLER',
  subtarea: 'TTTRUCKS-82',
  historia: 'TTTRUCKS-80',
  componente: 'M08-Tacografo-Taller;M04-Persistencia-SQLite',
  habilitadoPorDefecto: true,
});

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-82 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagCierreOrdenTaller(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_82.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_82.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_82.flag} (TTTRUCKS-82) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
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

async function ejecutarEnTransaccion(db, fn) {
  if (typeof db.transaccion === 'function') return db.transaccion(fn);
  await ejecutarDB(db, 'BEGIN TRANSACTION;');
  try {
    const res = await fn(db);
    await ejecutarDB(db, 'COMMIT;');
    return res;
  } catch (err) {
    try {
      await ejecutarDB(db, 'ROLLBACK;');
    } catch {
      // Ignorar si ya fue revertida
    }
    throw err;
  }
}

function normalizarFechaEjecucion(valor) {
  if (!valor) return new Date().toISOString().slice(0, 10);
  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) throw new RangeError('fecha_ejecucion inválida.');
    return valor.toISOString().slice(0, 10);
  }
  const str = String(valor).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const d = new Date(`${str}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== str) {
      throw new RangeError(`fecha_ejecucion inválida: '${valor}'.`);
    }
    return str;
  }
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) {
    throw new RangeError(`fecha_ejecucion inválida: '${valor}'.`);
  }
  return d.toISOString();
}

/**
 * Normaliza el desglose de piezas sustituidas y calcula el subtotal de materiales.
 * Admite un array de objetos `{ nombre, referencia?, cantidad?, precio_unitario? }` o strings.
 *
 * @param {Array<string|object>|string|null} piezas
 * @returns {{ piezas: object[], subtotalPiezas: number, totalUnidades: number, json: string|null }}
 */
export function normalizarPiezasSustituidas(piezas) {
  if (piezas === undefined || piezas === null || piezas === '') {
    return { piezas: [], subtotalPiezas: 0, totalUnidades: 0, json: null };
  }

  let lista = [];
  if (typeof piezas === 'string') {
    const trimmed = piezas.trim();
    if (trimmed.startsWith('[')) {
      lista = JSON.parse(trimmed);
    } else {
      lista = trimmed
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  } else if (Array.isArray(piezas)) {
    lista = piezas;
  } else {
    throw new TypeError('piezas_reemplazadas debe ser un array de piezas o cadena.');
  }

  const normalizadas = [];
  let subtotalPiezas = 0;
  let totalUnidades = 0;

  for (const item of lista) {
    if (typeof item === 'string') {
      const nombre = item.trim();
      if (!nombre) continue;
      normalizadas.push({
        nombre,
        referencia: null,
        cantidad: 1,
        precio_unitario: 0,
        subtotal: 0,
      });
      totalUnidades += 1;
      continue;
    }

    if (!item || typeof item !== 'object' || !String(item.nombre || '').trim()) {
      throw new Error('Cada pieza sustituida debe incluir un nombre válido.');
    }

    const cantidad = item.cantidad != null ? Number(item.cantidad) : 1;
    const precioUnit = item.precio_unitario != null ? Number(item.precio_unitario) : 0;

    if (!Number.isFinite(cantidad) || cantidad <= 0) {
      throw new RangeError(`Cantidad inválida para pieza '${item.nombre}': ${item.cantidad}`);
    }
    if (!Number.isFinite(precioUnit) || precioUnit < 0) {
      throw new RangeError(`Precio unitario inválido para pieza '${item.nombre}': ${item.precio_unitario}`);
    }

    const subtotal = Number((cantidad * precioUnit).toFixed(2));
    subtotalPiezas += subtotal;
    totalUnidades += cantidad;

    normalizadas.push({
      nombre: String(item.nombre).trim(),
      referencia: item.referencia ? String(item.referencia).trim() : null,
      cantidad,
      precio_unitario: Number(precioUnit.toFixed(2)),
      subtotal,
    });
  }

  return {
    piezas: normalizadas,
    subtotalPiezas: Number(subtotalPiezas.toFixed(2)),
    totalUnidades,
    json: normalizadas.length > 0 ? JSON.stringify(normalizadas) : null,
  };
}

/**
 * Calcula el desglose financiero del cierre de una orden de taller.
 *
 * @param {object} datosCierre
 * @returns {{ subtotalPiezas: number, manoObra: number, baseImponible: number, ivaPct: number, ivaImporte: number, costeTotal: number, piezas: object[], piezasJson: string|null }}
 */
export function calcularDesgloseCosteTaller(datosCierre = {}) {
  const { piezas, subtotalPiezas, json: piezasJson } = normalizarPiezasSustituidas(
    datosCierre.piezas_reemplazadas ?? datosCierre.piezas
  );

  const manoObra = datosCierre.mano_obra_coste != null ? Number(datosCierre.mano_obra_coste) : 0;
  if (!Number.isFinite(manoObra) || manoObra < 0) {
    throw new RangeError('mano_obra_coste debe ser un número >= 0.');
  }

  const ivaPct = datosCierre.iva_pct != null ? Number(datosCierre.iva_pct) : 0;
  if (!Number.isFinite(ivaPct) || ivaPct < 0 || ivaPct > 100) {
    throw new RangeError('iva_pct debe estar entre 0 y 100.');
  }

  let costeTotal;
  let baseImponible;
  let ivaImporte;

  if (datosCierre.coste != null) {
    const costeDirecto = Number(datosCierre.coste);
    if (!Number.isFinite(costeDirecto) || costeDirecto < 0) {
      throw new RangeError('coste debe ser un número >= 0.');
    }
    baseImponible = Number((subtotalPiezas + manoObra).toFixed(2));
    ivaImporte = Number(((baseImponible * ivaPct) / 100).toFixed(2));
    costeTotal = Number(costeDirecto.toFixed(2));
  } else {
    baseImponible = Number((subtotalPiezas + manoObra).toFixed(2));
    ivaImporte = Number(((baseImponible * ivaPct) / 100).toFixed(2));
    costeTotal = Number((baseImponible + ivaImporte).toFixed(2));
  }

  return {
    subtotalPiezas,
    manoObra: Number(manoObra.toFixed(2)),
    baseImponible,
    ivaPct,
    ivaImporte,
    costeTotal,
    piezas,
    piezasJson,
  };
}

/**
 * Cierra transaccionalmente una orden de taller en `mantenimiento`:
 *   1. Imputa coste total y piezas sustituidas
 *   2. Actualiza `vehiculo.km_actuales` (validando monotonicidad) y restaura estado a `'ACTIVO'`
 *   3. Registra `proximo_km` y opcionalmente programa la siguiente orden preventiva
 *
 * @param {object} db
 * @param {number} idMantenimiento
 * @param {object} datosCierre
 * @param {object} [opciones]
 * @returns {Promise<{ ordenCerrada: object, vehiculo: object, desgloseCoste: object, siguienteOrden: object|null }>}
 */
export async function cerrarOrdenTaller(db, idMantenimiento, datosCierre = {}, opciones = {}) {
  verificarFlagCierreOrdenTaller(opciones.flags);

  const orden = await obtenerMantenimientoPorId(db, idMantenimiento, opciones);
  if (!orden) {
    throw new Error(`La orden de mantenimiento ${idMantenimiento} no existe.`);
  }
  if (!orden.activo) {
    throw new Error(`La orden de mantenimiento ${idMantenimiento} está inactiva/cancelada.`);
  }
  if (orden.estado === 'COMPLETADO') {
    throw new Error(`La orden de mantenimiento ${idMantenimiento} ya se encuentra COMPLETADA.`);
  }

  const [vehiculo] = await consultarDB(
    db,
    `SELECT * FROM vehiculo WHERE id_vehiculo = ${orden.id_vehiculo};`
  );
  if (!vehiculo) {
    throw new Error(`El vehículo asociado (${orden.id_vehiculo}) no existe.`);
  }

  const fechaEjecucion = normalizarFechaEjecucion(datosCierre.fecha_ejecucion);
  const desgloseCoste = calcularDesgloseCosteTaller(datosCierre);

  const kmPrevioVehiculo = Number(vehiculo.km_actuales ?? 0);
  let nuevoOdometro =
    datosCierre.nuevo_odometro_km != null
      ? Number(datosCierre.nuevo_odometro_km)
      : kmPrevioVehiculo;

  if (!Number.isFinite(nuevoOdometro) || nuevoOdometro < 0) {
    throw new RangeError('nuevo_odometro_km debe ser un número >= 0.');
  }
  if (nuevoOdometro < kmPrevioVehiculo && !datosCierre.permitirRetrocesoOdometro) {
    throw new RangeError(
      `El nuevo odómetro (${nuevoOdometro} km) no puede ser inferior al actual del vehículo (${kmPrevioVehiculo} km).`
    );
  }
  nuevoOdometro = Number(nuevoOdometro.toFixed(2));

  let proximoKm = null;
  if (datosCierre.proximo_km != null) {
    proximoKm = Number(datosCierre.proximo_km);
    if (!Number.isFinite(proximoKm) || proximoKm <= nuevoOdometro) {
      throw new RangeError(
        `proximo_km (${proximoKm}) debe ser estrictamente mayor que el nuevo odómetro (${nuevoOdometro}).`
      );
    }
    proximoKm = Number(proximoKm.toFixed(2));
  } else if (datosCierre.intervalo_proximo_km != null) {
    const intervalo = Number(datosCierre.intervalo_proximo_km);
    if (!Number.isFinite(intervalo) || intervalo <= 0) {
      throw new RangeError('intervalo_proximo_km debe ser > 0.');
    }
    proximoKm = Number((nuevoOdometro + intervalo).toFixed(2));
  }

  return ejecutarEnTransaccion(db, async () => {
    const id = Number(idMantenimiento);
    await ejecutarDB(
      db,
      `UPDATE mantenimiento
       SET estado = 'COMPLETADO',
           fecha_ejecucion = ${esc(fechaEjecucion)},
           coste = ${desgloseCoste.costeTotal},
           piezas_reemplazadas = ${esc(desgloseCoste.piezasJson)},
           proximo_km = ${proximoKm == null ? 'NULL' : proximoKm}
       WHERE id_mantenimiento = ${id};`
    );

    // Comprobar si existen otras órdenes EN_TALLER abiertas para el mismo vehículo
    const [otrasAbiertas] = await consultarDB(
      db,
      `SELECT COUNT(*) AS total FROM mantenimiento
       WHERE id_vehiculo = ${orden.id_vehiculo}
         AND id_mantenimiento <> ${id}
         AND estado = 'EN_TALLER'
         AND activo = 1;`
    );
    const restaurarActivo =
      vehiculo.estado === 'TALLER' && Number(otrasAbiertas?.total ?? 0) === 0;

    await ejecutarDB(
      db,
      `UPDATE vehiculo
       SET km_actuales = ${nuevoOdometro}${restaurarActivo ? ", estado = 'ACTIVO'" : ''}
       WHERE id_vehiculo = ${orden.id_vehiculo};`
    );

    let siguienteOrden = null;
    if (datosCierre.programar_siguiente && (proximoKm != null || datosCierre.proxima_fecha_programada)) {
      siguienteOrden = await crearMantenimiento(
        db,
        {
          id_vehiculo: orden.id_vehiculo,
          tipo: orden.tipo,
          descripcion:
            datosCierre.descripcion_siguiente ||
            `Próxima revisión preventiva (${orden.tipo}) programada al cierre de orden #${id}`,
          km_programado: proximoKm,
          fecha_programada: datosCierre.proxima_fecha_programada || null,
          estado: 'PROGRAMADO',
        },
        opciones
      );
    }

    const ordenCerrada = await obtenerMantenimientoPorId(db, id, opciones);
    const [vehActualizado] = await consultarDB(
      db,
      `SELECT * FROM vehiculo WHERE id_vehiculo = ${orden.id_vehiculo};`
    );

    return {
      ordenCerrada,
      vehiculo: vehActualizado,
      desgloseCoste,
      siguienteOrden,
    };
  });
}

/**
 * Resume el histórico financiero de taller para un vehículo (coste total, media y desglose por tipo).
 *
 * @param {object} db
 * @param {number} idVehiculo
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function resumirCostesTallerVehiculo(db, idVehiculo, opciones = {}) {
  verificarFlagCierreOrdenTaller(opciones.flags);
  const idVeh = Number(idVehiculo);
  if (!Number.isInteger(idVeh) || idVeh <= 0) {
    throw new RangeError('id_vehiculo debe ser un entero positivo.');
  }

  const ordenes = await consultarDB(
    db,
    `SELECT * FROM mantenimiento
     WHERE id_vehiculo = ${idVeh} AND estado = 'COMPLETADO' AND activo = 1
     ORDER BY fecha_ejecucion DESC, id_mantenimiento DESC;`
  );

  let costeTotal = 0;
  let totalPiezas = 0;
  const porTipo = {};

  for (const o of ordenes) {
    const c = Number(o.coste ?? 0);
    costeTotal += c;
    porTipo[o.tipo] = Number(((porTipo[o.tipo] || 0) + c).toFixed(2));
    if (o.piezas_reemplazadas) {
      const { totalUnidades } = normalizarPiezasSustituidas(o.piezas_reemplazadas);
      totalPiezas += totalUnidades;
    }
  }

  return {
    id_vehiculo: idVeh,
    ordenesCompletadas: ordenes.length,
    costeTotal: Number(costeTotal.toFixed(2)),
    costeMedio: ordenes.length > 0 ? Number((costeTotal / ordenes.length).toFixed(2)) : 0,
    totalPiezasSustituidas: totalPiezas,
    costePorTipo: porTipo,
    ultimaIntervencion: ordenes[0] || null,
  };
}

/**
 * Wrapper auditado y protegido por RBAC (`mantenimiento:actualizar`) para cierre de órdenes de taller.
 */
export async function cerrarOrdenTallerAuditado(db, sesion, idMantenimiento, datosCierre = {}, opciones = {}) {
  if (!sesion || !sesion.rol || !sesion.username) {
    throw new UnauthorizedError('401 Unauthorized: Sesión autenticada requerida.');
  }
  const autorizado = await tienePermiso(db, sesion.rol, 'mantenimiento', 'actualizar');
  if (!autorizado) {
    throw new ForbiddenError(
      `403 Forbidden: El rol '${sesion.rol}' no tiene permiso para cerrar órdenes de taller.`
    );
  }

  const anterior = await obtenerMantenimientoPorId(db, idMantenimiento, opciones);
  if (!anterior) {
    throw new Error(`La orden de mantenimiento ${idMantenimiento} no existe.`);
  }

  const resultado = await cerrarOrdenTaller(db, idMantenimiento, datosCierre, opciones);

  await InterceptorAuditoria.registrarMutacion(
    db,
    {
      accion: 'UPDATE',
      entidad: 'mantenimiento',
      id_registro: idMantenimiento,
      anterior,
      nuevo: resultado.ordenCerrada,
    },
    sesion
  );

  return resultado;
}
