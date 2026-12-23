/**
 * Servicio CRUD 04 para la entidad `estacion_serv` (Catálogo MITECO local) y
 * Orquestador del Proceso Automatizado 2 (Gasolinera Óptima en Ruta en corredor de 20 km).
 *
 * Componente: M03-Combustible; M04-Persistencia-SQLite | Tarea: TTTRUCKS-92 (Subtarea 4 de TTTRUCKS-88)
 * Feature flag: `FF_TTTRUCKS_92_CRUD_ESTACION_SERV`
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';
import { validarCoordenada } from '../rutas/haversine.js';
import { filtrarEstacionesEnCorredor } from './corredor-espacial.js';
import { seleccionarEstacionOptima } from './coste-neto.js';
import { ClienteCatalogoMiteco } from './miteco-catalogo.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-92 */
export const FEATURE_FLAG_TTTRUCKS_92 = Object.freeze({
  flag: 'FF_TTTRUCKS_92_CRUD_ESTACION_SERV',
  subtarea: 'TTTRUCKS-92',
  historia: 'TTTRUCKS-88',
  crud: 'CRUD-04',
  entidad: 'estacion_serv',
  componente: 'M03-Combustible;M04-Persistencia-SQLite',
  habilitadoPorDefecto: true,
});

/** Estados posibles del Proceso Automatizado 2 */
export const ESTADOS_PROCESO_COMBUSTIBLE = Object.freeze({
  COMPLETADO: 'COMPLETADO',
  SIN_ESTACIONES_EN_CORREDOR: 'SIN_ESTACIONES_EN_CORREDOR',
  ERROR: 'ERROR',
});

export function verificarFlagEstacionServCrud(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_92.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_92.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_92.flag} (TTTRUCKS-92) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

function numVal(val, campo, { permitirCero = true, decimales = 3 } = {}) {
  const n = Number(val);
  if (!Number.isFinite(n) || (permitirCero ? n < 0 : n <= 0)) {
    throw new RangeError(`Valor inválido para ${campo}: '${val}'.`);
  }
  return Number(n.toFixed(decimales));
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

async function exigirPermisoRutas(db, sesion, accion) {
  if (!sesion || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Se requiere sesión activa para operar sobre estacion_serv.');
  }
  const ok = await tienePermiso(db, sesion.rol, 'rutas', accion);
  if (!ok) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "rutas".`
    );
  }
}

/**
 * CRUD 04 — CREATE: Inserta una estación de servicio en `estacion_serv`.
 */
export async function crearEstacionServicio(db, datos = {}, opciones = {}) {
  verificarFlagEstacionServCrud(opciones.flags);

  const rotulo = String(datos.rotulo || '').trim();
  const direccion = String(datos.direccion || '').trim();
  if (!rotulo) throw new Error('rotulo es obligatorio para estacion_serv.');
  if (!direccion) throw new Error('direccion es obligatoria para estacion_serv.');

  const coord = validarCoordenada({ lat: datos.lat, lon: datos.lon }, 'Estación de servicio');
  const precioGasoleoA = numVal(datos.precio_gasoleo_a, 'precio_gasoleo_a', { permitirCero: false, decimales: 3 });
  const precioAdblue = numVal(datos.precio_adblue ?? 0, 'precio_adblue', { permitirCero: true, decimales: 3 });
  const desvioKm = numVal(datos.desvio_km ?? 0, 'desvio_km', { permitirCero: true, decimales: 2 });
  const costeNeto = numVal(datos.coste_neto ?? 0, 'coste_neto', { permitirCero: true, decimales: 2 });
  const vigencia = String(datos.vigencia_precios || new Date().toISOString()).trim();
  const codigoMiteco = datos.codigo_miteco != null && String(datos.codigo_miteco).trim() !== ''
    ? String(datos.codigo_miteco).trim()
    : null;

  await ejecutarDB(
    db,
    `INSERT INTO estacion_serv (
      codigo_miteco, rotulo, direccion, localidad, provincia,
      lat, lon, precio_gasoleo_a, precio_adblue, desvio_km, coste_neto, vigencia_precios, activo
    ) VALUES (
      ${esc(codigoMiteco)}, ${esc(rotulo)}, ${esc(direccion)},
      ${esc(datos.localidad ?? null)}, ${esc(datos.provincia ?? null)},
      ${coord.lat}, ${coord.lon}, ${precioGasoleoA}, ${precioAdblue},
      ${desvioKm}, ${costeNeto}, ${esc(vigencia)}, 1
    );`
  );

  const filas = await consultarDB(db, 'SELECT * FROM estacion_serv ORDER BY id_estacion DESC LIMIT 1;');
  return filas[0] || null;
}

/**
 * CRUD 04 — UPSERT idempotente por `codigo_miteco`: crea si no existe o actualiza tarifas/coste neto.
 */
export async function upsertEstacionServicio(db, datos = {}, opciones = {}) {
  verificarFlagEstacionServCrud(opciones.flags);

  const codigo = datos.codigo_miteco != null ? String(datos.codigo_miteco).trim() : '';
  if (codigo) {
    const existente = await obtenerEstacionPorCodigoMiteco(db, codigo, opciones);
    if (existente) {
      return actualizarTarifasEstacion(
        db,
        existente.id_estacion,
        {
          rotulo: datos.rotulo ?? existente.rotulo,
          direccion: datos.direccion ?? existente.direccion,
          localidad: datos.localidad ?? existente.localidad,
          provincia: datos.provincia ?? existente.provincia,
          precio_gasoleo_a: datos.precio_gasoleo_a,
          precio_adblue: datos.precio_adblue ?? existente.precio_adblue,
          desvio_km: datos.desvio_km ?? existente.desvio_km,
          coste_neto: datos.coste_neto ?? existente.coste_neto,
          vigencia_precios: datos.vigencia_precios || new Date().toISOString(),
          activo: 1,
        },
        opciones
      );
    }
  }
  return crearEstacionServicio(db, datos, opciones);
}

/**
 * CRUD 04 — READ por ID.
 */
export async function obtenerEstacionPorId(db, idEstacion, opciones = {}) {
  verificarFlagEstacionServCrud(opciones.flags);
  const id = Number(idEstacion);
  if (!Number.isInteger(id) || id <= 0) return null;
  const filas = await consultarDB(db, 'SELECT * FROM estacion_serv WHERE id_estacion = ?;', [id]);
  return filas[0] || null;
}

/**
 * CRUD 04 — READ por `codigo_miteco`.
 */
export async function obtenerEstacionPorCodigoMiteco(db, codigoMiteco, opciones = {}) {
  verificarFlagEstacionServCrud(opciones.flags);
  const code = String(codigoMiteco || '').trim();
  if (!code) return null;
  const filas = await consultarDB(db, 'SELECT * FROM estacion_serv WHERE codigo_miteco = ?;', [code]);
  return filas[0] || null;
}

/**
 * CRUD 04 — READ: Listado ordenado de menor a mayor `coste_neto` (desempate por `precio_gasoleo_a`).
 */
export async function listarEstacionesServicio(db, filtros = {}, opciones = {}) {
  verificarFlagEstacionServCrud(opciones.flags);

  const where = [];
  const params = [];

  if (filtros.soloActivas !== false) {
    where.push('activo = 1');
  }
  if (filtros.provincia) {
    where.push('UPPER(provincia) = UPPER(?)');
    params.push(String(filtros.provincia).trim());
  }
  if (filtros.localidad) {
    where.push('UPPER(localidad) LIKE UPPER(?)');
    params.push(`%${String(filtros.localidad).trim()}%`);
  }
  if (filtros.rotulo) {
    where.push('UPPER(rotulo) LIKE UPPER(?)');
    params.push(`%${String(filtros.rotulo).trim()}%`);
  }
  if (filtros.maxCosteNeto != null && Number.isFinite(Number(filtros.maxCosteNeto))) {
    where.push('coste_neto <= ?');
    params.push(Number(filtros.maxCosteNeto));
  }
  if (filtros.maxDesvioKm != null && Number.isFinite(Number(filtros.maxDesvioKm))) {
    where.push('desvio_km <= ?');
    params.push(Number(filtros.maxDesvioKm));
  }

  const sqlWhere = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const sqlLimit =
    filtros.limite != null && Number.isInteger(Number(filtros.limite)) && Number(filtros.limite) > 0
      ? `LIMIT ${Number(filtros.limite)}`
      : '';

  return consultarDB(
    db,
    `SELECT * FROM estacion_serv ${sqlWhere} ORDER BY coste_neto ASC, precio_gasoleo_a ASC, id_estacion ASC ${sqlLimit};`,
    params
  );
}

/**
 * CRUD 04 — UPDATE: Actualización de tarifas diésel/AdBlue, desvío, coste neto y vigencia.
 */
export async function actualizarTarifasEstacion(db, idEstacion, cambios = {}, opciones = {}) {
  verificarFlagEstacionServCrud(opciones.flags);

  const actual = await obtenerEstacionPorId(db, idEstacion, opciones);
  if (!actual) {
    throw new Error(`Estación de servicio con ID ${idEstacion} no encontrada.`);
  }

  const sets = [];
  if (cambios.rotulo !== undefined) sets.push(`rotulo = ${esc(String(cambios.rotulo).trim())}`);
  if (cambios.direccion !== undefined) sets.push(`direccion = ${esc(String(cambios.direccion).trim())}`);
  if (cambios.localidad !== undefined) sets.push(`localidad = ${esc(cambios.localidad)}`);
  if (cambios.provincia !== undefined) sets.push(`provincia = ${esc(cambios.provincia)}`);
  if (cambios.precio_gasoleo_a !== undefined) {
    sets.push(`precio_gasoleo_a = ${numVal(cambios.precio_gasoleo_a, 'precio_gasoleo_a', { permitirCero: false, decimales: 3 })}`);
  }
  if (cambios.precio_adblue !== undefined) {
    sets.push(`precio_adblue = ${numVal(cambios.precio_adblue, 'precio_adblue', { permitirCero: true, decimales: 3 })}`);
  }
  if (cambios.desvio_km !== undefined) {
    sets.push(`desvio_km = ${numVal(cambios.desvio_km, 'desvio_km', { permitirCero: true, decimales: 2 })}`);
  }
  if (cambios.coste_neto !== undefined) {
    sets.push(`coste_neto = ${numVal(cambios.coste_neto, 'coste_neto', { permitirCero: true, decimales: 2 })}`);
  }
  if (cambios.vigencia_precios !== undefined) {
    sets.push(`vigencia_precios = ${esc(String(cambios.vigencia_precios).trim())}`);
  }
  if (cambios.activo !== undefined) {
    sets.push(`activo = ${cambios.activo ? 1 : 0}`);
  }

  if (sets.length === 0) return actual;

  await ejecutarDB(db, `UPDATE estacion_serv SET ${sets.join(', ')} WHERE id_estacion = ${actual.id_estacion};`);
  return obtenerEstacionPorId(db, actual.id_estacion, opciones);
}

/**
 * CRUD 04 — DELETE: Baja lógica (`activo = 0`) preservando la integridad referencial con `repostaje`.
 */
export async function eliminarEstacionServicio(db, idEstacion, opciones = {}) {
  verificarFlagEstacionServCrud(opciones.flags);

  const actual = await obtenerEstacionPorId(db, idEstacion, opciones);
  if (!actual) {
    throw new Error(`Estación de servicio con ID ${idEstacion} no encontrada.`);
  }
  await ejecutarDB(db, `UPDATE estacion_serv SET activo = 0 WHERE id_estacion = ${actual.id_estacion};`);
  return obtenerEstacionPorId(db, actual.id_estacion, opciones);
}

/**
 * Wrappers auditados con guardia RBAC (`log_auditoria`).
 */
export async function crearEstacionServicioAuditada(db, sesion, datos, opciones = {}) {
  await exigirPermisoRutas(db, sesion, 'crear');
  const creada = await upsertEstacionServicio(db, datos, opciones);
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'INSERT',
      entidad: 'estacion_serv',
      id_registro: creada.id_estacion,
      valor_anterior: null,
      valor_nuevo: creada,
    },
    sesion
  );
  return creada;
}

export async function actualizarTarifasEstacionAuditada(db, sesion, idEstacion, cambios, opciones = {}) {
  await exigirPermisoRutas(db, sesion, 'actualizar');
  const anterior = await obtenerEstacionPorId(db, idEstacion, opciones);
  const actualizada = await actualizarTarifasEstacion(db, idEstacion, cambios, opciones);
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'UPDATE',
      entidad: 'estacion_serv',
      id_registro: actualizada.id_estacion,
      valor_anterior: anterior,
      valor_nuevo: actualizada,
    },
    sesion
  );
  return actualizada;
}

export async function eliminarEstacionServicioAuditada(db, sesion, idEstacion, opciones = {}) {
  await exigirPermisoRutas(db, sesion, 'eliminar');
  const anterior = await obtenerEstacionPorId(db, idEstacion, opciones);
  const eliminada = await eliminarEstacionServicio(db, idEstacion, opciones);
  await InterceptorAuditoria.registrar(
    db,
    {
      accion: 'DELETE',
      entidad: 'estacion_serv',
      id_registro: eliminada.id_estacion,
      valor_anterior: anterior,
      valor_nuevo: eliminada,
    },
    sesion
  );
  return eliminada;
}

/**
 * Proceso Automatizado 2 — Gasolinera Óptima en Ruta:
 *   1. Obtiene el catálogo MITECO/Zentinell Energy (validando vigencia < 24 h)
 *   2. Escanea y filtra estaciones dentro del corredor de 20 km alrededor del trazado OSRM
 *   3. Calcula la función de coste neto combinado (precio/L + desvío kilométrico)
 *   4. Persiste autónomamente en `estacion_serv` la estación óptima (y opcionalmente top N)
 *   5. Opcionalmente proyecta las estaciones recomendadas en la capa `estaciones` de Leaflet
 */
export async function ejecutarProcesoGasolineraOptima(
  db,
  {
    polilinea,
    catalogo = null,
    clienteCatalogo = null,
    radioKm = 20,
    litrosRepostaje = 300,
    consumoL100Km = 32.0,
    costeOperativoKm = 0.45,
    litrosAdblue = 0,
    topAPersistir = 1,
    validarVigenciaEstricta = true,
    ahora = Date.now(),
    renderizadorCapas = null,
    sesion = null,
    flags = {},
  } = {}
) {
  verificarFlagEstacionServCrud(flags);
  const t0 = performance.now();

  let datosCatalogo = catalogo;
  if (!datosCatalogo) {
    const cliente = clienteCatalogo || new ClienteCatalogoMiteco({ flags });
    datosCatalogo = await cliente.obtenerCatalogo({
      validarVigenciaEstricta,
      ahora,
      flags,
    });
  }

  const estacionesFuente = Array.isArray(datosCatalogo) ? datosCatalogo : datosCatalogo.estaciones || [];
  const { estacionesEnCorredor, estadisticas } = filtrarEstacionesEnCorredor(
    estacionesFuente,
    polilinea,
    { radioKm, flags }
  );

  if (estacionesEnCorredor.length === 0) {
    return {
      estado: ESTADOS_PROCESO_COMBUSTIBLE.SIN_ESTACIONES_EN_CORREDOR,
      estacionOptima: null,
      persistidas: [],
      ranking: [],
      estadisticasCorredor: estadisticas,
      vigencia: datosCatalogo.vigencia || null,
      latenciaTotalMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  const { optima, ranking, resumen } = seleccionarEstacionOptima(estacionesEnCorredor, {
    litrosRepostaje,
    consumoL100Km,
    costeOperativoKm,
    litrosAdblue,
    flags,
  });

  const limiteGuardar = Math.max(1, Math.min(ranking.length, Number(topAPersistir || 1)));
  const persistidas = [];
  for (let i = 0; i < limiteGuardar; i += 1) {
    const candidata = ranking[i];
    const guardada = await upsertEstacionServicio(db, candidata, { flags });
    persistidas.push({ ...candidata, id_estacion: guardada.id_estacion });
  }

  if (sesion) {
    try {
      await InterceptorAuditoria.registrar(
        db,
        {
          accion: 'INSERT',
          entidad: 'estacion_serv',
          id_registro: persistidas[0]?.id_estacion ?? null,
          valor_anterior: null,
          valor_nuevo: {
            proceso: 'PROCESO_AUTOMATIZADO_2_MITECO',
            estacion_optima: persistidas[0]?.codigo_miteco,
            rotulo: persistidas[0]?.rotulo,
            precio_gasoleo_a: persistidas[0]?.precio_gasoleo_a,
            desvio_km: persistidas[0]?.desvio_km,
            coste_neto: persistidas[0]?.coste_neto,
            candidatas_corredor: estacionesEnCorredor.length,
          },
        },
        sesion
      );
    } catch {}
  }

  if (renderizadorCapas && typeof renderizadorCapas.actualizarMarcadores === 'function') {
    const marcadores = persistidas.map((est, idx) => ({
      id: `est-${est.id_estacion || idx}`,
      lat: est.lat,
      lon: est.lon,
      titulo: `${idx === 0 ? '★ Óptima · ' : ''}${est.rotulo}`,
      precio: `${est.precio_gasoleo_a.toFixed(3)} €/L`,
      desvio: `${est.desvio_km} km`,
      costeNeto: `${est.coste_neto.toFixed(2)} €`,
    }));
    renderizadorCapas.actualizarMarcadores('estaciones', marcadores);
  }

  return {
    estado: ESTADOS_PROCESO_COMBUSTIBLE.COMPLETADO,
    estacionOptima: persistidas[0] || optima,
    persistidas,
    ranking,
    resumen,
    estadisticasCorredor: estadisticas,
    vigencia: datosCatalogo.vigencia || null,
    latenciaTotalMs: Number((performance.now() - t0).toFixed(2)),
  };
}
