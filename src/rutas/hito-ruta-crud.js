/**
 * Servicio CRUD 02 para la entidad `hito_ruta`
 * Componente: M01-Rutas; M04-Persistencia-SQLite; M05-UI-Mapa | Tarea: TTTRUCKS-57 (Subtarea 3 de TTTRUCKS-54)
 *
 * Implementa el ciclo de vida completo de los hitos de paso sobre SQLite (`wa-sqlite` / `DatabaseSync`):
 *   - CREATE: inserción con coordenadas WGS-84, orden secuencial (auto o por posición con desplazamiento) y ETA
 *   - READ: lectura estrictamente ordenada y proyección lista para dibujo en mapa (`RouteLayerRenderer`)
 *   - UPDATE: reordenación de paradas, ajuste de tiempo de estancia con propagación de ETAs y edición de datos
 *   - DELETE: eliminación de hito, compactación de orden y recálculo automático del tramo resultante
 *
 * Módulo 100% independiente (sin acoplamiento a TTTRUCKS-56 ni TTTRUCKS-58) controlado por el
 * feature flag `FF_TTTRUCKS_57_CRUD_HITO_RUTA`.
 */

import { validarCoordenada } from './haversine.js';
import { TortuosityEngine } from './tortuosity.js';
import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-57 */
export const FEATURE_FLAG_TTTRUCKS_57 = Object.freeze({
  flag: 'FF_TTTRUCKS_57_CRUD_HITO_RUTA',
  subtarea: 'TTTRUCKS-57',
  historia: 'TTTRUCKS-54',
  crud: 'CRUD-02',
  entidad: 'hito_ruta',
  habilitadoPorDefecto: true,
});

/** Tipos operativos permitidos para un hito de paso */
export const TIPOS_HITO = Object.freeze([
  'ORIGEN',
  'PARADA',
  'DESCANSO',
  'REPOSTAJE',
  'CARGA',
  'DESCARGA',
  'DESTINO',
]);

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-57 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagHitoRutaCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_57.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_57.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_57.flag} (TTTRUCKS-57) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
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

function normalizarTipoHito(tipo) {
  const norm = String(tipo || 'PARADA').trim().toUpperCase();
  if (!TIPOS_HITO.includes(norm)) {
    throw new RangeError(`tipo_hito inválido: '${tipo}'. Válidos: ${TIPOS_HITO.join(', ')}.`);
  }
  return norm;
}

function normalizarEtaIso(valor, campo = 'eta_estimada') {
  const fecha = valor instanceof Date ? valor : new Date(String(valor));
  if (Number.isNaN(fecha.getTime())) {
    throw new RangeError(`Fecha/ETA inválida en ${campo}: '${valor}'.`);
  }
  return fecha.toISOString();
}

function normalizarEstancia(minutos) {
  const n = Math.round(Number(minutos ?? 0));
  if (!Number.isFinite(n) || n < 0) {
    throw new RangeError('tiempo_estancia_min debe ser un entero >= 0.');
  }
  return n;
}

async function obtenerRutaPadre(db, id_ruta) {
  const filas = await consultarDB(db, 'SELECT * FROM ruta WHERE id_ruta = ?;', [Number(id_ruta)]);
  return filas[0] || null;
}

/**
 * Recalcula los tramos entre los hitos ordenados de una ruta (mediante `osrmClient` o
 * `TortuosityEngine` local), actualiza las `eta_estimada` en `hito_ruta` y sincroniza
 * los totales (`distancia_km`, `duracion_segundos`, `fecha_llegada_estimada`, `geometria_osrm`)
 * en la tabla `ruta`.
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @param {object|null} [opciones.osrmClient=null]
 * @param {boolean} [opciones.permitirFallbackLocal=true]
 * @returns {Promise<object>} Resumen del recálculo aplicado
 */
export async function recalcularTramosDeHitos(
  db,
  id_ruta,
  { osrmClient = null, permitirFallbackLocal = true } = {}
) {
  const ruta = await obtenerRutaPadre(db, id_ruta);
  if (!ruta) {
    throw new Error(`Ruta con ID ${id_ruta} no encontrada.`);
  }

  const hitos = await consultarDB(
    db,
    'SELECT * FROM hito_ruta WHERE id_ruta = ? ORDER BY orden ASC, id_hito ASC;',
    [Number(id_ruta)]
  );

  if (hitos.length < 2) {
    return {
      recalculado: false,
      motivo: 'Se requieren al menos 2 hitos para recalcular tramos viales.',
      fuente: null,
      distanciaKm: ruta.distancia_km,
      duracionSegundos: ruta.duracion_segundos,
      tramos: [],
      hitos,
    };
  }

  const fechaSalidaMs = new Date(ruta.fecha_salida).getTime();
  let fuente = 'tortuosity-engine-local';
  let geometriaOsrm = null;
  let distanciaTotalKm = 0;
  let duracionConduccionSeg = 0;
  const tramos = [];

  let respuestaOsrm = null;
  if (osrmClient && typeof osrmClient.calcularRuta === 'function') {
    try {
      respuestaOsrm = await osrmClient.calcularRuta(
        hitos.map((h) => ({ lat: h.lat, lon: h.lon })),
        { overview: 'full', geometries: 'polyline' }
      );
      fuente = respuestaOsrm.fuente || 'osrm-vps-cloudflare-tunnel';
      geometriaOsrm = respuestaOsrm.geometria ?? null;
    } catch (error) {
      if (!permitirFallbackLocal) {
        throw error;
      }
      respuestaOsrm = null;
    }
  }

  if (respuestaOsrm) {
    distanciaTotalKm = Number(respuestaOsrm.distanciaKm);
    duracionConduccionSeg = Math.round(Number(respuestaOsrm.duracionSegundos));
    const legs = Array.isArray(respuestaOsrm.tramos) ? respuestaOsrm.tramos : [];
    for (let i = 0; i < hitos.length - 1; i += 1) {
      const leg = legs[i];
      const fallbackEst = leg ? null : TortuosityEngine.estimar(hitos[i], hitos[i + 1]);
      tramos.push({
        desdeHitoId: hitos[i].id_hito,
        hastaHitoId: hitos[i + 1].id_hito,
        distanciaKm: leg ? Number((Number(leg.distance) / 1000).toFixed(2)) : fallbackEst.distanciaEstimadaKm,
        duracionSegundos: leg ? Math.round(Number(leg.duration)) : fallbackEst.duracionEstimadaSegundos,
      });
    }
  } else {
    for (let i = 0; i < hitos.length - 1; i += 1) {
      const est = TortuosityEngine.estimar(hitos[i], hitos[i + 1]);
      distanciaTotalKm += est.distanciaEstimadaKm;
      duracionConduccionSeg += est.duracionEstimadaSegundos;
      tramos.push({
        desdeHitoId: hitos[i].id_hito,
        hastaHitoId: hitos[i + 1].id_hito,
        distanciaKm: est.distanciaEstimadaKm,
        duracionSegundos: est.duracionEstimadaSegundos,
      });
    }
    distanciaTotalKm = Number(distanciaTotalKm.toFixed(2));
    duracionConduccionSeg = Math.round(duracionConduccionSeg);
  }

  let cursorMs = Number.isNaN(fechaSalidaMs) ? Date.now() : fechaSalidaMs;
  let estanciaTotalMin = 0;
  const hitosActualizados = [];

  await ejecutarEnTransaccion(db, async (tx) => {
    for (let i = 0; i < hitos.length; i += 1) {
      const hito = hitos[i];
      if (i > 0) {
        cursorMs += Math.max(0, tramos[i - 1].duracionSegundos) * 1000;
      }

      const etaIso = new Date(cursorMs).toISOString();
      const nuevoOrden = i + 1;

      await ejecutarDB(
        tx,
        `UPDATE hito_ruta SET orden = ${nuevoOrden}, eta_estimada = ${esc(etaIso)} WHERE id_hito = ${hito.id_hito};`
      );

      hitosActualizados.push({
        ...hito,
        orden: nuevoOrden,
        eta_estimada: etaIso,
      });

      const esExtremo = i === 0 || i === hitos.length - 1;
      const estancia = esExtremo ? 0 : Math.max(0, Number(hito.tiempo_estancia_min || 0));
      estanciaTotalMin += estancia;
      cursorMs += estancia * 60_000;
    }

    const duracionTotalSeg = duracionConduccionSeg + estanciaTotalMin * 60;
    const fechaLlegadaIso = hitosActualizados[hitosActualizados.length - 1].eta_estimada;
    const setGeom = geometriaOsrm != null ? `, geometria_osrm = ${esc(geometriaOsrm)}` : '';

    await ejecutarDB(
      tx,
      `
        UPDATE ruta
        SET distancia_km = ${distanciaTotalKm},
            duracion_segundos = ${duracionTotalSeg},
            fecha_llegada_estimada = ${esc(fechaLlegadaIso)}
            ${setGeom}
        WHERE id_ruta = ${Number(id_ruta)};
      `.trim()
    );
  });

  const duracionTotalSeg = duracionConduccionSeg + estanciaTotalMin * 60;
  return {
    recalculado: true,
    fuente,
    distanciaKm: distanciaTotalKm,
    duracionConduccionSegundos: duracionConduccionSeg,
    estanciaTotalMin,
    duracionSegundos: duracionTotalSeg,
    fechaLlegadaEstimada: hitosActualizados[hitosActualizados.length - 1].eta_estimada,
    geometriaOsrm,
    tramos,
    hitos: hitosActualizados,
  };
}

/**
 * CRUD 02: CREATE - Inserta un hito en `hito_ruta` con coordenadas, orden y ETA.
 * Si se indica un `orden` ya ocupado, desplaza los hitos posteriores de forma atómica.
 *
 * @param {object} db
 * @param {object} datos
 * @param {object} [opciones]
 * @param {boolean} [opciones.recalcularTramo=false] - Recalcula tramos y ETAs tras insertar
 * @param {object|null} [opciones.osrmClient=null]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<object>} Hito creado
 */
export async function crearHitoRuta(db, datos, opciones = {}) {
  verificarFlagHitoRutaCrud(opciones.flags);

  const {
    id_ruta,
    orden = null,
    tipo_hito = 'PARADA',
    poblacion = null,
    lat,
    lon,
    eta_estimada = null,
    tiempo_estancia_min = 0,
    comentarios = null,
  } = datos || {};

  if (!Number.isInteger(Number(id_ruta)) || Number(id_ruta) <= 0) {
    throw new Error('id_ruta es obligatorio y debe ser un entero positivo.');
  }

  const ruta = await obtenerRutaPadre(db, id_ruta);
  if (!ruta) {
    throw new Error(`No existe la ruta con ID ${id_ruta}.`);
  }

  const coord = validarCoordenada({ lat, lon }, 'Hito');
  const tipoNorm = normalizarTipoHito(tipo_hito);
  const estanciaNorm = normalizarEstancia(tiempo_estancia_min);

  const existentes = await consultarDB(
    db,
    'SELECT * FROM hito_ruta WHERE id_ruta = ? ORDER BY orden ASC, id_hito ASC;',
    [Number(id_ruta)]
  );

  const maxOrden = existentes.length;
  let ordenDestino;
  if (orden == null) {
    ordenDestino = maxOrden + 1;
  } else {
    ordenDestino = Math.floor(Number(orden));
    if (!Number.isFinite(ordenDestino) || ordenDestino < 1 || ordenDestino > maxOrden + 1) {
      throw new RangeError(
        `orden inválido (${orden}). Debe estar entre 1 y ${maxOrden + 1}.`
      );
    }
  }

  // Calcular ETA por defecto si no se proporciona explícitamente
  let etaIso;
  if (eta_estimada) {
    etaIso = normalizarEtaIso(eta_estimada, 'eta_estimada');
  } else if (ordenDestino === 1 || existentes.length === 0) {
    etaIso = normalizarEtaIso(ruta.fecha_salida, 'ruta.fecha_salida');
  } else {
    const anterior = existentes[ordenDestino - 2] || existentes[existentes.length - 1];
    const est = TortuosityEngine.estimar(anterior, coord);
    const baseMs =
      new Date(anterior.eta_estimada).getTime() +
      (Number(anterior.tiempo_estancia_min || 0) * 60 + est.duracionEstimadaSegundos) * 1000;
    etaIso = new Date(baseMs).toISOString();
  }

  const idHitoCreado = await ejecutarEnTransaccion(db, async (tx) => {
    if (ordenDestino <= maxOrden) {
      await ejecutarDB(
        tx,
        `UPDATE hito_ruta SET orden = orden + 1 WHERE id_ruta = ${Number(id_ruta)} AND orden >= ${ordenDestino};`
      );
    }

    await ejecutarDB(
      tx,
      `
        INSERT INTO hito_ruta (
          id_ruta, orden, tipo_hito, poblacion, lat, lon,
          eta_estimada, tiempo_estancia_min, comentarios
        ) VALUES (
          ${Number(id_ruta)},
          ${ordenDestino},
          ${esc(tipoNorm)},
          ${esc(poblacion != null ? String(poblacion).trim() : null)},
          ${coord.lat},
          ${coord.lon},
          ${esc(etaIso)},
          ${estanciaNorm},
          ${esc(comentarios != null ? String(comentarios).trim() : null)}
        );
      `.trim()
    );

    const rows = await consultarDB(tx, 'SELECT last_insert_rowid() AS id_hito;');
    return rows[0]?.id_hito;
  });

  if (opciones.recalcularTramo) {
    await recalcularTramosDeHitos(db, id_ruta, {
      osrmClient: opciones.osrmClient || null,
      permitirFallbackLocal: opciones.permitirFallbackLocal !== false,
    });
  }

  return obtenerHitoPorId(db, idHitoCreado, { flags: opciones.flags });
}

/**
 * CRUD 02: READ - Obtiene un hito individual por su `id_hito`.
 */
export async function obtenerHitoPorId(db, id_hito, { flags } = {}) {
  verificarFlagHitoRutaCrud(flags);
  if (!id_hito) return null;
  const filas = await consultarDB(db, 'SELECT * FROM hito_ruta WHERE id_hito = ?;', [Number(id_hito)]);
  return filas[0] || null;
}

/**
 * CRUD 02: READ - Lectura ordenada (`orden ASC`) de todos los hitos de una ruta.
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @returns {Promise<Array<object>>}
 */
export async function listarHitosPorRuta(db, id_ruta, { flags } = {}) {
  verificarFlagHitoRutaCrud(flags);
  if (!id_ruta) return [];
  return consultarDB(
    db,
    'SELECT * FROM hito_ruta WHERE id_ruta = ? ORDER BY orden ASC, id_hito ASC;',
    [Number(id_ruta)]
  );
}

/**
 * CRUD 02: READ - Proyección ordenada de hitos lista para renderizado directo sobre Leaflet
 * (`RouteLayerRenderer.actualizarMarcadores('hitos', ...)`).
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} [opciones]
 * @returns {Promise<Array<object>>}
 */
export async function obtenerHitosParaMapa(db, id_ruta, { flags } = {}) {
  verificarFlagHitoRutaCrud(flags);
  const hitos = await listarHitosPorRuta(db, id_ruta, { flags });
  const total = hitos.length;

  return hitos.map((h, idx) => {
    let rol = 'hito';
    if (h.tipo_hito === 'ORIGEN' || idx === 0) rol = 'origen';
    else if (h.tipo_hito === 'DESTINO' || idx === total - 1) rol = 'destino';

    return {
      id: `hito-${h.id_hito}`,
      id_hito: h.id_hito,
      id_ruta: h.id_ruta,
      orden: h.orden,
      tipo_hito: h.tipo_hito,
      rol,
      titulo: h.poblacion || `${h.tipo_hito} #${h.orden}`,
      poblacion: h.poblacion || '',
      lat: h.lat,
      lon: h.lon,
      eta: h.eta_estimada,
      tiempo_estancia_min: h.tiempo_estancia_min,
      comentarios: h.comentarios,
    };
  });
}

/**
 * CRUD 02: UPDATE - Modifica un hito (reordenación de parada, ajuste de estancia, coordenadas,
 * tipo, población o comentarios) y recalcula automáticamente ETAs/tramos si procede.
 *
 * @param {object} db
 * @param {number} id_hito
 * @param {object} cambios
 * @param {object} [opciones]
 * @param {boolean} [opciones.recalcularTramo] - Por defecto `true` si cambia `orden`, `tiempo_estancia_min` o coords
 * @param {object|null} [opciones.osrmClient=null]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<object>} Hito actualizado
 */
export async function actualizarHitoRuta(db, id_hito, cambios = {}, opciones = {}) {
  verificarFlagHitoRutaCrud(opciones.flags);

  const actual = await obtenerHitoPorId(db, id_hito, { flags: opciones.flags });
  if (!actual) {
    throw new Error(`Hito con ID ${id_hito} no encontrado.`);
  }

  const hitosRuta = await listarHitosPorRuta(db, actual.id_ruta, { flags: opciones.flags });
  const totalHitos = hitosRuta.length;

  const setClauses = [];
  let cambioOrden = false;
  let nuevoOrden = actual.orden;
  let cambioGeometriaOEstancia = false;

  if (cambios.orden !== undefined && Number(cambios.orden) !== actual.orden) {
    nuevoOrden = Math.floor(Number(cambios.orden));
    if (!Number.isFinite(nuevoOrden) || nuevoOrden < 1 || nuevoOrden > totalHitos) {
      throw new RangeError(`orden inválido (${cambios.orden}). Debe estar entre 1 y ${totalHitos}.`);
    }
    cambioOrden = true;
  }

  if (cambios.tipo_hito !== undefined) {
    setClauses.push(`tipo_hito = ${esc(normalizarTipoHito(cambios.tipo_hito))}`);
  }

  if (cambios.poblacion !== undefined) {
    setClauses.push(`poblacion = ${esc(cambios.poblacion != null ? String(cambios.poblacion).trim() : null)}`);
  }

  if (cambios.lat !== undefined || cambios.lon !== undefined) {
    const coord = validarCoordenada(
      { lat: cambios.lat ?? actual.lat, lon: cambios.lon ?? actual.lon },
      'Hito'
    );
    setClauses.push(`lat = ${coord.lat}`, `lon = ${coord.lon}`);
    cambioGeometriaOEstancia = true;
  }

  if (cambios.tiempo_estancia_min !== undefined) {
    const estancia = normalizarEstancia(cambios.tiempo_estancia_min);
    setClauses.push(`tiempo_estancia_min = ${estancia}`);
    cambioGeometriaOEstancia = true;
  }

  if (cambios.eta_estimada !== undefined) {
    setClauses.push(`eta_estimada = ${esc(normalizarEtaIso(cambios.eta_estimada, 'eta_estimada'))}`);
  }

  if (cambios.comentarios !== undefined) {
    setClauses.push(`comentarios = ${esc(cambios.comentarios != null ? String(cambios.comentarios).trim() : null)}`);
  }

  await ejecutarEnTransaccion(db, async (tx) => {
    if (cambioOrden) {
      if (nuevoOrden < actual.orden) {
        await ejecutarDB(
          tx,
          `
            UPDATE hito_ruta
            SET orden = orden + 1
            WHERE id_ruta = ${actual.id_ruta}
              AND orden >= ${nuevoOrden}
              AND orden < ${actual.orden}
              AND id_hito != ${actual.id_hito};
          `.trim()
        );
      } else {
        await ejecutarDB(
          tx,
          `
            UPDATE hito_ruta
            SET orden = orden - 1
            WHERE id_ruta = ${actual.id_ruta}
              AND orden > ${actual.orden}
              AND orden <= ${nuevoOrden}
              AND id_hito != ${actual.id_hito};
          `.trim()
        );
      }
      setClauses.push(`orden = ${nuevoOrden}`);
    }

    if (setClauses.length > 0) {
      await ejecutarDB(
        tx,
        `UPDATE hito_ruta SET ${setClauses.join(', ')} WHERE id_hito = ${actual.id_hito};`
      );
    }
  });

  const debeRecalcular =
    opciones.recalcularTramo !== undefined
      ? Boolean(opciones.recalcularTramo)
      : (cambioOrden || cambioGeometriaOEstancia) && cambios.eta_estimada === undefined;

  if (debeRecalcular) {
    await recalcularTramosDeHitos(db, actual.id_ruta, {
      osrmClient: opciones.osrmClient || null,
      permitirFallbackLocal: opciones.permitirFallbackLocal !== false,
    });
  }

  return obtenerHitoPorId(db, actual.id_hito, { flags: opciones.flags });
}

/**
 * CRUD 02: DELETE - Elimina un hito, compacta el orden secuencial restante y recalcula
 * automáticamente el tramo vial y las ETAs de los hitos remanentes (y totales de la ruta padre).
 *
 * @param {object} db
 * @param {number} id_hito
 * @param {object} [opciones]
 * @param {boolean} [opciones.recalcularTramo=true]
 * @param {object|null} [opciones.osrmClient=null]
 * @param {boolean} [opciones.permitirFallbackLocal=true]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<{ eliminado: boolean, hitoEliminado: object, hitosRestantes: Array<object>, recalculo: object|null }>}
 */
export async function eliminarHitoRuta(
  db,
  id_hito,
  { recalcularTramo = true, osrmClient = null, permitirFallbackLocal = true, flags } = {}
) {
  verificarFlagHitoRutaCrud(flags);

  const actual = await obtenerHitoPorId(db, id_hito, { flags });
  if (!actual) {
    throw new Error(`Hito con ID ${id_hito} no encontrado.`);
  }

  await ejecutarEnTransaccion(db, async (tx) => {
    await ejecutarDB(tx, `DELETE FROM hito_ruta WHERE id_hito = ${actual.id_hito};`);
    const restantes = await consultarDB(
      tx,
      'SELECT id_hito FROM hito_ruta WHERE id_ruta = ? ORDER BY orden ASC, id_hito ASC;',
      [actual.id_ruta]
    );
    for (let i = 0; i < restantes.length; i += 1) {
      await ejecutarDB(
        tx,
        `UPDATE hito_ruta SET orden = ${i + 1} WHERE id_hito = ${restantes[i].id_hito};`
      );
    }
  });

  let recalculo = null;
  if (recalcularTramo) {
    recalculo = await recalcularTramosDeHitos(db, actual.id_ruta, {
      osrmClient,
      permitirFallbackLocal,
    });
  }

  const hitosRestantes = await listarHitosPorRuta(db, actual.id_ruta, { flags });

  return {
    eliminado: true,
    hitoEliminado: actual,
    hitosRestantes,
    recalculo,
  };
}

async function verificarPermisoHitos(db, sesion, accion) {
  if (!sesion || !sesion.id_usuario || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Sesión autenticada requerida para gestionar hitos.');
  }
  const permitido = await tienePermiso(db, sesion.rol, 'rutas', accion);
  if (!permitido) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "rutas".`
    );
  }
}

/** CRUD 02: CREATE auditado y protegido por RBAC (`rutas:crear`) */
export async function crearHitoRutaAuditado(db, sesion, datos, opciones = {}) {
  await verificarPermisoHitos(db, sesion, 'crear');
  const nuevo = await crearHitoRuta(db, datos, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'INSERT', entidad: 'hito_ruta', id_registro: nuevo.id_hito, anterior: null, nuevo },
    sesion
  );
  return nuevo;
}

/** CRUD 02: UPDATE auditado y protegido por RBAC (`rutas:actualizar`) */
export async function actualizarHitoRutaAuditado(db, sesion, id_hito, cambios, opciones = {}) {
  await verificarPermisoHitos(db, sesion, 'actualizar');
  const anterior = await obtenerHitoPorId(db, id_hito, { flags: opciones.flags });
  if (!anterior) {
    throw new Error(`Hito con ID ${id_hito} no encontrado.`);
  }
  const nuevo = await actualizarHitoRuta(db, id_hito, cambios, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'UPDATE', entidad: 'hito_ruta', id_registro: id_hito, anterior, nuevo },
    sesion
  );
  return nuevo;
}

/** CRUD 02: DELETE auditado y protegido por RBAC (`rutas:eliminar`) */
export async function eliminarHitoRutaAuditado(db, sesion, id_hito, opciones = {}) {
  await verificarPermisoHitos(db, sesion, 'eliminar');
  const anterior = await obtenerHitoPorId(db, id_hito, { flags: opciones.flags });
  if (!anterior) {
    throw new Error(`Hito con ID ${id_hito} no encontrado.`);
  }
  const resultado = await eliminarHitoRuta(db, id_hito, opciones);
  await InterceptorAuditoria.registrarMutacion(
    db,
    { accion: 'DELETE', entidad: 'hito_ruta', id_registro: id_hito, anterior, nuevo: null },
    sesion
  );
  return resultado;
}
