/**
 * Motor de Reordenación Dinámica de Hitos y Recálculo Automático de Tramos Viales
 * Componente: M01-Rutas; M05-UI-Mapa | Tarea: TTTRUCKS-58 (Subtarea 4 de TTTRUCKS-54)
 *
 * Proporciona:
 *   - Reordenación dinámica en memoria y en SQLite (drag-and-drop por índices, permutación por IDs
 *     y optimización automática de paradas intermedias mediante Vecino Más Cercano + 2-opt)
 *   - Recálculo automático de todos los tramos viales y propagación de ETAs (paso 1 instantáneo
 *     con `TortuosityEngine` o paso 2 exacto con `OsrmGatewayClient` y fallback controlado)
 *   - Persistencia transaccional atómica de `hito_ruta` + `ruta`, auditoría opcional y sincronización
 *     reactiva con `RouteLayerRenderer` (M05)
 *   - Gestor interactivo `GestorReordenacionHitos` con historial deshacer/rehacer (undo/redo)
 *
 * Módulo 100% independiente (sin acoplamiento a TTTRUCKS-56 ni TTTRUCKS-57) controlado por el
 * feature flag `FF_TTTRUCKS_58_REORDENACION_HITOS`.
 */

import { calcularDistanciaHaversine, validarCoordenada } from './haversine.js';
import { TortuosityEngine } from './tortuosity.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-58 */
export const FEATURE_FLAG_TTTRUCKS_58 = Object.freeze({
  flag: 'FF_TTTRUCKS_58_REORDENACION_HITOS',
  subtarea: 'TTTRUCKS-58',
  historia: 'TTTRUCKS-54',
  componente: 'M01-Rutas;M05-UI-Mapa',
  habilitadoPorDefecto: true,
});

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-58 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagReordenacionHitos(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_58.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_58.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_58.flag} (TTTRUCKS-58) deshabilitado.`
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

function obtenerIdHito(hito) {
  return hito?.id_hito ?? hito?.id;
}

function renumerarSecuencia(hitos) {
  return hitos.map((h, idx) => ({
    ...h,
    orden: idx + 1,
  }));
}

function distanciaSecuenciaGeodesica(secuencia) {
  let total = 0;
  for (let i = 0; i < secuencia.length - 1; i += 1) {
    total += calcularDistanciaHaversine(secuencia[i], secuencia[i + 1], { unidad: 'km' });
  }
  return total;
}

/**
 * Mueve un hito desde `desdeIndice` hasta `hastaIndice` (0-based, estilo drag-and-drop)
 * y renumera el atributo `orden` (`1..N`).
 *
 * @param {Array<object>} hitos
 * @param {number} desdeIndice
 * @param {number} hastaIndice
 * @param {object} [opciones]
 * @param {boolean} [opciones.bloquearExtremos=true] - Impide mover origen (0) o destino (último)
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Array<object>} Nueva secuencia ordenada sin mutar la entrada
 */
export function moverHitoEnSecuencia(
  hitos,
  desdeIndice,
  hastaIndice,
  { bloquearExtremos = true, flags } = {}
) {
  verificarFlagReordenacionHitos(flags);
  if (!Array.isArray(hitos) || hitos.length < 2) {
    throw new RangeError('Se requieren al menos 2 hitos para reordenar una ruta.');
  }

  const total = hitos.length;
  if (
    !Number.isInteger(desdeIndice) ||
    !Number.isInteger(hastaIndice) ||
    desdeIndice < 0 ||
    desdeIndice >= total ||
    hastaIndice < 0 ||
    hastaIndice >= total
  ) {
    throw new RangeError(
      `Índices fuera de rango (desde=${desdeIndice}, hasta=${hastaIndice}, total=${total}).`
    );
  }

  if (bloquearExtremos) {
    const esExtremoOrigenODestino =
      desdeIndice === 0 ||
      desdeIndice === total - 1 ||
      hastaIndice === 0 ||
      hastaIndice === total - 1;
    if (esExtremoOrigenODestino) {
      throw new RangeError(
        'No se puede mover el origen ni el destino mientras bloquearExtremos esté activo.'
      );
    }
  }

  const copia = hitos.map((h) => ({ ...h }));
  const [movido] = copia.splice(desdeIndice, 1);
  copia.splice(hastaIndice, 0, movido);
  return renumerarSecuencia(copia);
}

/**
 * Aplica una permutación explícita de identificadores (`id_hito` o `id`) sobre la lista de hitos,
 * validando integridad completa (sin duplicados ni ausentes) y bloqueo opcional de extremos.
 *
 * @param {Array<object>} hitos
 * @param {Array<number|string>} nuevoOrdenIds
 * @param {object} [opciones]
 * @param {boolean} [opciones.bloquearExtremos=true]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Array<object>}
 */
export function reordenarSecuenciaPorIds(
  hitos,
  nuevoOrdenIds,
  { bloquearExtremos = true, flags } = {}
) {
  verificarFlagReordenacionHitos(flags);
  if (!Array.isArray(hitos) || hitos.length < 2) {
    throw new RangeError('Se requieren al menos 2 hitos para reordenar.');
  }
  if (!Array.isArray(nuevoOrdenIds) || nuevoOrdenIds.length !== hitos.length) {
    throw new RangeError(
      `nuevoOrdenIds debe contener exactamente los ${hitos.length} identificadores de la ruta.`
    );
  }

  const mapa = new Map();
  for (const h of hitos) {
    const id = obtenerIdHito(h);
    if (id == null) {
      throw new TypeError('Cada hito debe poseer un identificador `id_hito` o `id`.');
    }
    mapa.set(String(id), h);
  }

  const vistos = new Set();
  const resultado = [];
  for (const rawId of nuevoOrdenIds) {
    const key = String(rawId);
    if (vistos.has(key)) {
      throw new RangeError(`Identificador duplicado en nuevoOrdenIds: '${rawId}'.`);
    }
    const hito = mapa.get(key);
    if (!hito) {
      throw new RangeError(`Identificador '${rawId}' no pertenece a la ruta.`);
    }
    vistos.add(key);
    resultado.push({ ...hito });
  }

  if (bloquearExtremos) {
    const origId = String(obtenerIdHito(hitos[0]));
    const destId = String(obtenerIdHito(hitos[hitos.length - 1]));
    if (
      String(obtenerIdHito(resultado[0])) !== origId ||
      String(obtenerIdHito(resultado[resultado.length - 1])) !== destId
    ) {
      throw new RangeError(
        'El origen y el destino deben permanecer en primera y última posición con bloquearExtremos=true.'
      );
    }
  }

  return renumerarSecuencia(resultado);
}

/**
 * Optimiza automáticamente el orden de las paradas intermedias (manteniendo origen y destino fijos
 * por defecto) mediante heurística de Vecino Más Cercano + refinamiento local 2-opt para minimizar
 * el kilometraje total de la ruta.
 *
 * @param {Array<object>} hitos
 * @param {object} [opciones]
 * @param {boolean} [opciones.bloquearExtremos=true]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {{
 *   hitosOptimizados: Array<object>,
 *   distanciaGeodesicaAntesKm: number,
 *   distanciaGeodesicaDespuesKm: number,
 *   ahorroGeodesicoKm: number,
 *   ahorroPorcentaje: number,
 *   cambioRealizado: boolean
 * }}
 */
export function optimizarOrdenParadasCercano(hitos, { bloquearExtremos = true, flags } = {}) {
  verificarFlagReordenacionHitos(flags);
  if (!Array.isArray(hitos) || hitos.length < 2) {
    throw new RangeError('Se requieren al menos 2 hitos para optimizar una ruta.');
  }

  const distanciaAntes = distanciaSecuenciaGeodesica(hitos);

  // Con 2 o 3 hitos y extremos fijos no hay permutación intermedia alternativa
  if (bloquearExtremos && hitos.length <= 3) {
    return {
      hitosOptimizados: renumerarSecuencia(hitos),
      distanciaGeodesicaAntesKm: Number(distanciaAntes.toFixed(2)),
      distanciaGeodesicaDespuesKm: Number(distanciaAntes.toFixed(2)),
      ahorroGeodesicoKm: 0,
      ahorroPorcentaje: 0,
      cambioRealizado: false,
    };
  }

  const origen = hitos[0];
  const destino = hitos[hitos.length - 1];
  const intermedios = bloquearExtremos ? hitos.slice(1, -1) : hitos.slice(1);

  // Fase 1: Vecino más cercano desde origen
  const pendientes = intermedios.map((h) => ({ ...h }));
  const construidos = [];
  let actual = origen;

  while (pendientes.length > 0) {
    let mejorIdx = 0;
    let mejorDist = Infinity;
    for (let i = 0; i < pendientes.length; i += 1) {
      const d = calcularDistanciaHaversine(actual, pendientes[i], { unidad: 'km' });
      if (d < mejorDist) {
        mejorDist = d;
        mejorIdx = i;
      }
    }
    const [elegido] = pendientes.splice(mejorIdx, 1);
    construidos.push(elegido);
    actual = elegido;
  }

  let mejorSecuencia = bloquearExtremos
    ? [{ ...origen }, ...construidos, { ...destino }]
    : [{ ...origen }, ...construidos];

  // Fase 2: Refinamiento 2-opt sobre las paradas intermedias para eliminar cruces
  const inicioOpt = 1;
  const finOpt = bloquearExtremos ? mejorSecuencia.length - 2 : mejorSecuencia.length - 1;
  let mejoro = true;
  while (mejoro) {
    mejoro = false;
    const distActual = distanciaSecuenciaGeodesica(mejorSecuencia);
    for (let i = inicioOpt; i < finOpt; i += 1) {
      for (let j = i + 1; j <= finOpt; j += 1) {
        const candidata = [
          ...mejorSecuencia.slice(0, i),
          ...mejorSecuencia.slice(i, j + 1).reverse(),
          ...mejorSecuencia.slice(j + 1),
        ];
        if (distanciaSecuenciaGeodesica(candidata) + 1e-6 < distActual) {
          mejorSecuencia = candidata;
          mejoro = true;
          break;
        }
      }
      if (mejoro) break;
    }
  }

  const distanciaDespues = distanciaSecuenciaGeodesica(mejorSecuencia);
  // Si la heurística no mejora la secuencia original, conservamos la original
  if (distanciaDespues >= distanciaAntes - 1e-6) {
    return {
      hitosOptimizados: renumerarSecuencia(hitos),
      distanciaGeodesicaAntesKm: Number(distanciaAntes.toFixed(2)),
      distanciaGeodesicaDespuesKm: Number(distanciaAntes.toFixed(2)),
      ahorroGeodesicoKm: 0,
      ahorroPorcentaje: 0,
      cambioRealizado: false,
    };
  }

  const ahorroKm = Number((distanciaAntes - distanciaDespues).toFixed(2));
  const ahorroPorcentaje =
    distanciaAntes > 0 ? Number(((ahorroKm / distanciaAntes) * 100).toFixed(2)) : 0;

  return {
    hitosOptimizados: renumerarSecuencia(mejorSecuencia),
    distanciaGeodesicaAntesKm: Number(distanciaAntes.toFixed(2)),
    distanciaGeodesicaDespuesKm: Number(distanciaDespues.toFixed(2)),
    ahorroGeodesicoKm: ahorroKm,
    ahorroPorcentaje,
    cambioRealizado: true,
  };
}

/**
 * Recalcula todos los tramos viales entre una secuencia ordenada de hitos (mediante OSRM
 * real si se pasa `osrmClient`, o `TortuosityEngine` local instantáneo) y propaga las ETAs
 * considerando `tiempo_estancia_min` en cada parada intermedia.
 *
 * @param {Array<object>} hitosOrdenados
 * @param {object} [opciones]
 * @param {string|Date} [opciones.fechaSalida]
 * @param {object|null} [opciones.osrmClient=null]
 * @param {boolean} [opciones.permitirFallbackLocal=true]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<object>}
 */
export async function recalcularTramosViales(
  hitosOrdenados,
  { fechaSalida = null, osrmClient = null, permitirFallbackLocal = true, flags } = {}
) {
  verificarFlagReordenacionHitos(flags);
  if (!Array.isArray(hitosOrdenados) || hitosOrdenados.length < 2) {
    throw new RangeError('Se requieren al menos 2 hitos para recalcular tramos viales.');
  }

  const normalizados = hitosOrdenados.map((h, i) => {
    const coord = validarCoordenada(h, `Hito ${i + 1}`);
    return { ...h, lat: coord.lat, lon: coord.lon, orden: i + 1 };
  });

  const fechaSalidaDate = fechaSalida
    ? new Date(fechaSalida)
    : normalizados[0].eta_estimada
      ? new Date(normalizados[0].eta_estimada)
      : new Date();

  if (Number.isNaN(fechaSalidaDate.getTime())) {
    throw new RangeError(`fechaSalida inválida: '${fechaSalida}'.`);
  }

  let fuente = 'tortuosity-engine-local';
  let geometriaOsrm = null;
  let distanciaTotalKm = 0;
  let duracionConduccionSeg = 0;
  let latenciaOsrmMs = 0;
  const tramos = [];

  let respuestaOsrm = null;
  if (osrmClient && typeof osrmClient.calcularRuta === 'function') {
    try {
      respuestaOsrm = await osrmClient.calcularRuta(
        normalizados.map((h) => ({ lat: h.lat, lon: h.lon })),
        { overview: 'full', geometries: 'polyline' }
      );
      fuente = respuestaOsrm.fuente || 'osrm-vps-cloudflare-tunnel';
      geometriaOsrm = respuestaOsrm.geometria ?? null;
      latenciaOsrmMs = respuestaOsrm.latenciaMs ?? 0;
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
    for (let i = 0; i < normalizados.length - 1; i += 1) {
      const leg = legs[i];
      const fallback = leg ? null : TortuosityEngine.estimar(normalizados[i], normalizados[i + 1]);
      tramos.push({
        indice: i + 1,
        desde: normalizados[i].poblacion || `#${i + 1}`,
        hasta: normalizados[i + 1].poblacion || `#${i + 2}`,
        distanciaKm: leg ? Number((Number(leg.distance) / 1000).toFixed(2)) : fallback.distanciaEstimadaKm,
        duracionSegundos: leg ? Math.round(Number(leg.duration)) : fallback.duracionEstimadaSegundos,
        resumenVia: leg?.summary || null,
      });
    }
  } else {
    for (let i = 0; i < normalizados.length - 1; i += 1) {
      const est = TortuosityEngine.estimar(normalizados[i], normalizados[i + 1]);
      distanciaTotalKm += est.distanciaEstimadaKm;
      duracionConduccionSeg += est.duracionEstimadaSegundos;
      tramos.push({
        indice: i + 1,
        desde: normalizados[i].poblacion || `#${i + 1}`,
        hasta: normalizados[i + 1].poblacion || `#${i + 2}`,
        distanciaKm: est.distanciaEstimadaKm,
        duracionSegundos: est.duracionEstimadaSegundos,
        requiereFerry: est.requiereFerry,
      });
    }
    distanciaTotalKm = Number(distanciaTotalKm.toFixed(2));
    duracionConduccionSeg = Math.round(duracionConduccionSeg);
  }

  let cursorMs = fechaSalidaDate.getTime();
  let estanciaTotalMin = 0;
  const hitosConEta = [];

  for (let i = 0; i < normalizados.length; i += 1) {
    const h = normalizados[i];
    if (i > 0) {
      cursorMs += Math.max(0, tramos[i - 1].duracionSegundos) * 1000;
    }
    const etaIso = new Date(cursorMs).toISOString();
    const esExtremo = i === 0 || i === normalizados.length - 1;
    const estanciaMin = esExtremo ? 0 : Math.max(0, Math.round(Number(h.tiempo_estancia_min ?? h.tiempoEstanciaMin ?? 0)));
    estanciaTotalMin += estanciaMin;

    hitosConEta.push({
      ...h,
      orden: i + 1,
      eta_estimada: etaIso,
      tiempo_estancia_min: estanciaMin,
    });

    cursorMs += estanciaMin * 60_000;
  }

  const duracionTotalSegundos = duracionConduccionSeg + estanciaTotalMin * 60;

  return {
    fuente,
    confirmadaConOsrm: Boolean(respuestaOsrm),
    distanciaKm: distanciaTotalKm,
    duracionConduccionSegundos: duracionConduccionSeg,
    estanciaTotalMin,
    duracionTotalSegundos,
    duracionMinutos: Number((duracionTotalSegundos / 60).toFixed(1)),
    duracionFormateada: TortuosityEngine.formatearDuracion(duracionTotalSegundos),
    fechaSalida: fechaSalidaDate.toISOString(),
    fechaLlegadaEstimada: hitosConEta[hitosConEta.length - 1].eta_estimada,
    geometriaOsrm,
    latenciaOsrmMs,
    tramos,
    hitos: hitosConEta,
  };
}

function sincronizarConMapa(routeRenderer, resultado) {
  if (!routeRenderer) return;

  if (resultado.confirmadaConOsrm && resultado.geometriaOsrm && typeof routeRenderer.renderizarRutaOsrm === 'function') {
    routeRenderer.renderizarRutaOsrm(
      {
        geometria: resultado.geometriaOsrm,
        distanciaKm: resultado.distanciaKm,
        duracionMinutos: resultado.duracionMinutos,
        tramos: resultado.tramos,
      },
      { estilo: 'confirmada' }
    );
  } else if (typeof routeRenderer.renderizarPrevisualizacion === 'function') {
    routeRenderer.renderizarPrevisualizacion(
      resultado.hitos.map((h) => [h.lat, h.lon]),
      { esMaritima: resultado.tramos.some((t) => t.requiereFerry) }
    );
  }

  if (typeof routeRenderer.actualizarMarcadores === 'function') {
    const total = resultado.hitos.length;
    routeRenderer.actualizarMarcadores(
      'hitos',
      resultado.hitos.map((h, idx) => ({
        id: `hito-${obtenerIdHito(h) ?? idx + 1}`,
        lat: h.lat,
        lon: h.lon,
        orden: h.orden,
        rol: idx === 0 ? 'origen' : idx === total - 1 ? 'destino' : 'hito',
        titulo: h.poblacion || `Hito #${h.orden}`,
        poblacion: h.poblacion || '',
        eta: h.eta_estimada,
      }))
    );
  }
}

/**
 * Ejecuta una reordenación dinámica de los hitos de una ruta persistida en SQLite, recalcula
 * automáticamente todos los tramos viales y ETAs, persiste los cambios atómicamente en
 * `hito_ruta` y `ruta`, registra auditoría si se aporta sesión y actualiza `RouteLayerRenderer`.
 *
 * @param {object} db
 * @param {number} id_ruta
 * @param {object} accionOrden - `{ tipo: 'mover', desdeIndice, hastaIndice }` | `{ tipo: 'orden_ids', ids }` | `{ tipo: 'optimizar' }`
 * @param {object} [opciones]
 * @param {boolean} [opciones.bloquearExtremos=true]
 * @param {object|null} [opciones.osrmClient=null]
 * @param {boolean} [opciones.permitirFallbackLocal=true]
 * @param {object|null} [opciones.routeRenderer=null]
 * @param {object|null} [opciones.sesion=null]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<object>}
 */
export async function aplicarReordenacionDinamica(
  db,
  id_ruta,
  accionOrden,
  {
    bloquearExtremos = true,
    osrmClient = null,
    permitirFallbackLocal = true,
    routeRenderer = null,
    sesion = null,
    flags,
  } = {}
) {
  verificarFlagReordenacionHitos(flags);

  const filasRuta = await consultarDB(db, 'SELECT * FROM ruta WHERE id_ruta = ?;', [Number(id_ruta)]);
  const rutaActual = filasRuta[0];
  if (!rutaActual) {
    throw new Error(`Ruta con ID ${id_ruta} no encontrada.`);
  }

  const hitosActuales = await consultarDB(
    db,
    'SELECT * FROM hito_ruta WHERE id_ruta = ? ORDER BY orden ASC, id_hito ASC;',
    [Number(id_ruta)]
  );
  if (hitosActuales.length < 2) {
    throw new RangeError(`La ruta ${id_ruta} debe tener al menos 2 hitos para reordenar.`);
  }

  let nuevaSecuencia;
  let resumenOptimizacion = null;

  if (accionOrden?.tipo === 'mover') {
    nuevaSecuencia = moverHitoEnSecuencia(
      hitosActuales,
      accionOrden.desdeIndice,
      accionOrden.hastaIndice,
      { bloquearExtremos, flags }
    );
  } else if (accionOrden?.tipo === 'orden_ids') {
    nuevaSecuencia = reordenarSecuenciaPorIds(hitosActuales, accionOrden.ids, {
      bloquearExtremos,
      flags,
    });
  } else if (accionOrden?.tipo === 'optimizar') {
    resumenOptimizacion = optimizarOrdenParadasCercano(hitosActuales, {
      bloquearExtremos,
      flags,
    });
    nuevaSecuencia = resumenOptimizacion.hitosOptimizados;
  } else {
    throw new TypeError(
      `Tipo de acción de reordenación no válido: '${accionOrden?.tipo}'. Use 'mover', 'orden_ids' u 'optimizar'.`
    );
  }

  const recalculo = await recalcularTramosViales(nuevaSecuencia, {
    fechaSalida: rutaActual.fecha_salida,
    osrmClient,
    permitirFallbackLocal,
    flags,
  });

  await ejecutarEnTransaccion(db, async (tx) => {
    for (const hito of recalculo.hitos) {
      await ejecutarDB(
        tx,
        `
          UPDATE hito_ruta
          SET orden = ${hito.orden},
              eta_estimada = ${esc(hito.eta_estimada)}
          WHERE id_hito = ${hito.id_hito};
        `.trim()
      );
    }

    const origenNuevo = recalculo.hitos[0];
    const destinoNuevo = recalculo.hitos[recalculo.hitos.length - 1];
    const setGeom =
      recalculo.geometriaOsrm != null ? `, geometria_osrm = ${esc(recalculo.geometriaOsrm)}` : '';
    const setExtremos = bloquearExtremos
      ? ''
      : `, origen_texto = ${esc(origenNuevo.poblacion || rutaActual.origen_texto)},
           origen_lat = ${origenNuevo.lat},
           origen_lon = ${origenNuevo.lon},
           destino_texto = ${esc(destinoNuevo.poblacion || rutaActual.destino_texto)},
           destino_lat = ${destinoNuevo.lat},
           destino_lon = ${destinoNuevo.lon}`;

    await ejecutarDB(
      tx,
      `
        UPDATE ruta
        SET distancia_km = ${recalculo.distanciaKm},
            duracion_segundos = ${recalculo.duracionTotalSegundos},
            fecha_llegada_estimada = ${esc(recalculo.fechaLlegadaEstimada)}
            ${setGeom}
            ${setExtremos}
        WHERE id_ruta = ${Number(id_ruta)};
      `.trim()
    );
  });

  if (sesion && sesion.id_usuario) {
    await InterceptorAuditoria.registrarMutacion(
      db,
      {
        accion: 'UPDATE',
        entidad: 'hito_ruta',
        id_registro: id_ruta,
        anterior: {
          ordenIds: hitosActuales.map((h) => h.id_hito),
          distancia_km: rutaActual.distancia_km,
          duracion_segundos: rutaActual.duracion_segundos,
        },
        nuevo: {
          ordenIds: recalculo.hitos.map((h) => h.id_hito),
          distancia_km: recalculo.distanciaKm,
          duracion_segundos: recalculo.duracionTotalSegundos,
        },
      },
      sesion
    );
  }

  sincronizarConMapa(routeRenderer, recalculo);

  return {
    id_ruta: Number(id_ruta),
    accion: accionOrden.tipo,
    ordenAnteriorIds: hitosActuales.map((h) => h.id_hito),
    ordenNuevoIds: recalculo.hitos.map((h) => h.id_hito),
    deltaDistanciaKm: Number((recalculo.distanciaKm - Number(rutaActual.distancia_km)).toFixed(2)),
    deltaDuracionSegundos: recalculo.duracionTotalSegundos - Number(rutaActual.duracion_segundos),
    optimizacion: resumenOptimizacion,
    ...recalculo,
  };
}

/**
 * Gestor reactivo en memoria con historial Undo/Redo para reordenación dinámica interactiva
 * (drag-and-drop en panel lateral + actualización en tiempo real de `RouteLayerRenderer`).
 */
export class GestorReordenacionHitos {
  /**
   * @param {object} config
   * @param {Array<object>} config.hitosIniciales
   * @param {string|Date} [config.fechaSalida]
   * @param {boolean} [config.bloquearExtremos=true]
   * @param {object|null} [config.osrmClient=null]
   * @param {object|null} [config.routeRenderer=null]
   * @param {Record<string, boolean>} [config.flags]
   */
  constructor({
    hitosIniciales,
    fechaSalida = null,
    bloquearExtremos = true,
    osrmClient = null,
    routeRenderer = null,
    flags = {},
  }) {
    verificarFlagReordenacionHitos(flags);
    if (!Array.isArray(hitosIniciales) || hitosIniciales.length < 2) {
      throw new RangeError('GestorReordenacionHitos requiere al menos 2 hitos iniciales.');
    }

    this._flags = flags;
    this._fechaSalida = fechaSalida || hitosIniciales[0]?.eta_estimada || new Date().toISOString();
    this._bloquearExtremos = bloquearExtremos;
    this._osrmClient = osrmClient;
    this._routeRenderer = routeRenderer;

    this._hitos = renumerarSecuencia(hitosIniciales);
    this._pilaDeshacer = [];
    this._pilaRehacer = [];
    this._ultimoRecalculo = null;
    this._suscriptores = new Set();
  }

  suscribir(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('listener debe ser una función.');
    }
    this._suscriptores.add(listener);
    return () => this._suscriptores.delete(listener);
  }

  _notificar(evento) {
    const estado = this.obtenerEstado();
    for (const fn of this._suscriptores) {
      fn({ evento, ...estado });
    }
  }

  async _aplicarYRecalcular(nuevaSecuencia, { usarOsrm = false, evento = 'reordenado' } = {}) {
    this._hitos = renumerarSecuencia(nuevaSecuencia);
    this._ultimoRecalculo = await recalcularTramosViales(this._hitos, {
      fechaSalida: this._fechaSalida,
      osrmClient: usarOsrm ? this._osrmClient : null,
      permitirFallbackLocal: true,
      flags: this._flags,
    });
    this._hitos = this._ultimoRecalculo.hitos;
    sincronizarConMapa(this._routeRenderer, this._ultimoRecalculo);
    this._notificar(evento);
    return this._ultimoRecalculo;
  }

  async mover(desdeIndice, hastaIndice, { usarOsrm = false } = {}) {
    const previa = this._hitos.map((h) => ({ ...h }));
    const nueva = moverHitoEnSecuencia(this._hitos, desdeIndice, hastaIndice, {
      bloquearExtremos: this._bloquearExtremos,
      flags: this._flags,
    });
    this._pilaDeshacer.push(previa);
    this._pilaRehacer = [];
    return this._aplicarYRecalcular(nueva, { usarOsrm, evento: 'hito:movido' });
  }

  async optimizar({ usarOsrm = false } = {}) {
    const previa = this._hitos.map((h) => ({ ...h }));
    const opt = optimizarOrdenParadasCercano(this._hitos, {
      bloquearExtremos: this._bloquearExtremos,
      flags: this._flags,
    });
    if (opt.cambioRealizado) {
      this._pilaDeshacer.push(previa);
      this._pilaRehacer = [];
    }
    const recalculo = await this._aplicarYRecalcular(opt.hitosOptimizados, {
      usarOsrm,
      evento: 'hitos:optimizados',
    });
    return { ...recalculo, optimizacion: opt };
  }

  async confirmarConOsrm(osrmClient = this._osrmClient) {
    if (!osrmClient) {
      throw new TypeError('Se requiere osrmClient para confirmar los tramos reordenados en OSRM.');
    }
    this._osrmClient = osrmClient;
    return this._aplicarYRecalcular(this._hitos, { usarOsrm: true, evento: 'tramos:confirmados_osrm' });
  }

  async deshacer() {
    if (this._pilaDeshacer.length === 0) return null;
    this._pilaRehacer.push(this._hitos.map((h) => ({ ...h })));
    const anterior = this._pilaDeshacer.pop();
    return this._aplicarYRecalcular(anterior, { usarOsrm: false, evento: 'reordenacion:deshecha' });
  }

  async rehacer() {
    if (this._pilaRehacer.length === 0) return null;
    this._pilaDeshacer.push(this._hitos.map((h) => ({ ...h })));
    const siguiente = this._pilaRehacer.pop();
    return this._aplicarYRecalcular(siguiente, { usarOsrm: false, evento: 'reordenacion:rehecha' });
  }

  obtenerEstado() {
    return {
      hitos: this._hitos.map((h) => ({ ...h })),
      puedeDeshacer: this._pilaDeshacer.length > 0,
      puedeRehacer: this._pilaRehacer.length > 0,
      ultimoRecalculo: this._ultimoRecalculo,
    };
  }
}
