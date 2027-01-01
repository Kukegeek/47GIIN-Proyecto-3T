/**
 * Motor de cálculo y agregación de Indicadores Clave de Rendimiento (KPIs) de flota,
 * consumos de combustible, mantenimiento y costes operativos.
 * Componente: M11-Reportes | Tarea: TTTRUCKS-108 (Subtarea 3 de TTTRUCKS-105)
 *
 * Feature flag: `FF_TTTRUCKS_108_KPIS_FLOTA`
 */

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-108 */
export const FEATURE_FLAG_TTTRUCKS_108 = Object.freeze({
  flag: 'FF_TTTRUCKS_108_KPIS_FLOTA',
  subtarea: 'TTTRUCKS-108',
  historia: 'TTTRUCKS-105',
  componente: 'M11-Reportes',
  habilitadoPorDefecto: true,
});

export const COSTE_OPERATIVO_KM_DEFECTO = 0.45;

export function verificarFlagKpisFlota(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_108.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_108.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_108.flag} (TTTRUCKS-108) deshabilitado.`
      );
    }
  }
  return true;
}

async function consultarDB(db, sql, params = []) {
  if (typeof db.consultar === 'function') return db.consultar(sql, params);
  if (typeof db.prepare === 'function') return db.prepare(sql).all(...params);
  throw new Error('Cliente de base de datos no compatible.');
}

function r2(n) {
  return Number((Number(n) || 0).toFixed(2));
}

function r3(n) {
  return Number((Number(n) || 0).toFixed(3));
}

/**
 * Calcula los KPIs consolidados de explotación de la flota a partir de SQLite,
 * con soporte de filtrado por rango de fechas y vehículo.
 *
 * @param {object} db - Cliente SQLite (`BrowserSqliteClient` o `DatabaseSync`)
 * @param {object} [filtros]
 * @param {string} [filtros.fechaDesde] - ISO date/datetime inclusivo
 * @param {string} [filtros.fechaHasta] - ISO date/datetime inclusivo
 * @param {number} [filtros.id_vehiculo] - Filtrar por vehículo concreto
 * @param {number} [filtros.costeOperativoKm=0.45] - Coste operativo base €/km
 * @param {object} [opciones]
 * @returns {Promise<object>} Objeto estructurado de KPIs globales y desglose por vehículo
 */
export async function calcularKpisFlota(db, filtros = {}, opciones = {}) {
  verificarFlagKpisFlota(opciones.flags);

  const idVeh = filtros.id_vehiculo != null ? Number(filtros.id_vehiculo) : null;
  const costeOpKm =
    filtros.costeOperativoKm != null && Number.isFinite(Number(filtros.costeOperativoKm))
      ? Math.max(0, Number(filtros.costeOperativoKm))
      : COSTE_OPERATIVO_KM_DEFECTO;

  // 1. Flota
  const vehWhere = ['activo = 1'];
  const vehParams = [];
  if (idVeh != null) {
    vehWhere.push('id_vehiculo = ?');
    vehParams.push(idVeh);
  }
  const vehiculos = await consultarDB(
    db,
    `SELECT * FROM vehiculo WHERE ${vehWhere.join(' AND ')} ORDER BY matricula ASC;`,
    vehParams
  );

  let vehActivos = 0;
  let vehTaller = 0;
  let vehInactivos = 0;
  let kmFlotaTotal = 0;
  for (const v of vehiculos) {
    if (v.estado === 'ACTIVO') vehActivos += 1;
    else if (v.estado === 'TALLER') vehTaller += 1;
    else vehInactivos += 1;
    kmFlotaTotal += Number(v.km_actuales || 0);
  }

  // 2. Rutas
  const rWhere = ['activo = 1'];
  const rParams = [];
  if (idVeh != null) {
    rWhere.push('id_vehiculo = ?');
    rParams.push(idVeh);
  }
  if (filtros.fechaDesde) {
    rWhere.push('fecha_salida >= ?');
    rParams.push(String(filtros.fechaDesde));
  }
  if (filtros.fechaHasta) {
    rWhere.push('fecha_salida <= ?');
    rParams.push(String(filtros.fechaHasta));
  }
  const rutas = await consultarDB(
    db,
    `SELECT * FROM ruta WHERE ${rWhere.join(' AND ')};`,
    rParams
  );

  let rutasCompletadas = 0;
  let rutasPlanificadas = 0;
  let kmRutas = 0;
  let segRutas = 0;
  for (const r of rutas) {
    if (r.estado === 'COMPLETADA') rutasCompletadas += 1;
    else rutasPlanificadas += 1;
    kmRutas += Number(r.distancia_km || 0);
    segRutas += Number(r.duracion_segundos || 0);
  }

  // 3. Repostajes (Combustible)
  const repWhere = ['activo = 1'];
  const repParams = [];
  if (idVeh != null) {
    repWhere.push('id_vehiculo = ?');
    repParams.push(idVeh);
  }
  if (filtros.fechaDesde) {
    repWhere.push('fecha_hora >= ?');
    repParams.push(String(filtros.fechaDesde));
  }
  if (filtros.fechaHasta) {
    repWhere.push('fecha_hora <= ?');
    repParams.push(String(filtros.fechaHasta));
  }
  const repostajes = await consultarDB(
    db,
    `SELECT * FROM repostaje WHERE ${repWhere.join(' AND ')};`,
    repParams
  );

  let totalLitros = 0;
  let gastoCombustible = 0;
  for (const t of repostajes) {
    totalLitros += Number(t.litros || 0);
    gastoCombustible += Number(t.importe_total || 0);
  }
  const precioMedioPonderado = totalLitros > 0 ? gastoCombustible / totalLitros : 0;

  // 4. Mantenimiento y Taller
  const mWhere = ['activo = 1'];
  const mParams = [];
  if (idVeh != null) {
    mWhere.push('id_vehiculo = ?');
    mParams.push(idVeh);
  }
  if (filtros.fechaDesde) {
    mWhere.push('COALESCE(fecha_ejecucion, fecha_programada) >= ?');
    mParams.push(String(filtros.fechaDesde));
  }
  if (filtros.fechaHasta) {
    mWhere.push('COALESCE(fecha_ejecucion, fecha_programada) <= ?');
    mParams.push(String(filtros.fechaHasta));
  }
  const mantenimientos = await consultarDB(
    db,
    `SELECT * FROM mantenimiento WHERE ${mWhere.join(' AND ')};`,
    mParams
  );

  let ordenesCerradas = 0;
  let ordenesAbiertas = 0;
  let gastoTaller = 0;
  for (const m of mantenimientos) {
    if (m.estado === 'COMPLETADO') ordenesCerradas += 1;
    else ordenesAbiertas += 1;
    gastoTaller += Number(m.coste || 0);
  }

  // 5. Documentación (Semáforo)
  const docWhere = ['activo = 1'];
  const docParams = [];
  if (idVeh != null) {
    docWhere.push('id_vehiculo = ?');
    docParams.push(idVeh);
  }
  let docsVerde = 0;
  let docsAmarillo = 0;
  let docsRojo = 0;
  try {
    const docs = await consultarDB(
      db,
      `SELECT estado_semaforo FROM documento WHERE ${docWhere.join(' AND ')};`,
      docParams
    );
    for (const d of docs) {
      if (d.estado_semaforo === 'ROJO') docsRojo += 1;
      else if (d.estado_semaforo === 'AMARILLO') docsAmarillo += 1;
      else docsVerde += 1;
    }
  } catch {
    // Si la tabla aún no contiene datos o no está disponible, se mantienen en 0
  }

  // 6. Costes consolidados
  const costeOperativoEstimado = kmRutas * costeOpKm;
  const costeTotalRegistrado = gastoCombustible + gastoTaller;
  const costeTotalConOperativo = costeTotalRegistrado + costeOperativoEstimado;
  const costePorKmReal = kmRutas > 0 ? costeTotalRegistrado / kmRutas : 0;
  const costePorKmTotal = kmRutas > 0 ? costeTotalConOperativo / kmRutas : 0;

  // 7. Desglose por vehículo (listo para gráficas del Dashboard)
  const porVehiculo = vehiculos.map((v) => {
    const vRutas = rutas.filter((r) => Number(r.id_vehiculo) === Number(v.id_vehiculo));
    const vRep = repostajes.filter((t) => Number(t.id_vehiculo) === Number(v.id_vehiculo));
    const vMant = mantenimientos.filter((m) => Number(m.id_vehiculo) === Number(v.id_vehiculo));

    const vKmRutas = vRutas.reduce((s, r) => s + Number(r.distancia_km || 0), 0);
    const vLitros = vRep.reduce((s, t) => s + Number(t.litros || 0), 0);
    const vGastoFuel = vRep.reduce((s, t) => s + Number(t.importe_total || 0), 0);
    const vGastoTaller = vMant.reduce((s, m) => s + Number(m.coste || 0), 0);
    const vCosteTotal = vGastoFuel + vGastoTaller;

    // Consumo real estimado entre el menor y mayor odómetro registrado cuando hay >= 2 tickets
    let consumoRealL100 = null;
    if (vRep.length >= 2) {
      const ord = [...vRep].sort((a, b) => Number(a.odometro_km) - Number(b.odometro_km));
      const diffKm = Number(ord[ord.length - 1].odometro_km) - Number(ord[0].odometro_km);
      const litrosTramos = ord.slice(1).reduce((s, t) => s + Number(t.litros || 0), 0);
      if (diffKm > 0) {
        consumoRealL100 = r2((litrosTramos / diffKm) * 100);
      }
    }

    return {
      id_vehiculo: v.id_vehiculo,
      matricula: v.matricula,
      marca: v.marca,
      modelo: v.modelo,
      estado: v.estado,
      consumo_ficha_l100km: r2(v.consumo_medio),
      consumo_real_l100km: consumoRealL100,
      total_rutas: vRutas.length,
      km_rutas: r2(vKmRutas),
      total_tickets: vRep.length,
      total_litros: r2(vLitros),
      gasto_combustible_eur: r2(vGastoFuel),
      gasto_taller_eur: r2(vGastoTaller),
      coste_total_registrado_eur: r2(vCosteTotal),
      coste_por_km_eur: vKmRutas > 0 ? r3(vCosteTotal / vKmRutas) : null,
    };
  });

  return {
    generado_en_utc: new Date().toISOString(),
    filtros_aplicados: {
      fechaDesde: filtros.fechaDesde || null,
      fechaHasta: filtros.fechaHasta || null,
      id_vehiculo: idVeh,
      costeOperativoKm: costeOpKm,
    },
    flota: {
      total_vehiculos: vehiculos.length,
      activos: vehActivos,
      en_taller: vehTaller,
      inactivos: vehInactivos,
      km_acumulados_total: r2(kmFlotaTotal),
    },
    rutas: {
      total: rutas.length,
      completadas: rutasCompletadas,
      planificadas: rutasPlanificadas,
      distancia_total_km: r2(kmRutas),
      duracion_total_horas: r2(segRutas / 3600),
    },
    combustible: {
      total_tickets: repostajes.length,
      total_litros: r2(totalLitros),
      gasto_total_eur: r2(gastoCombustible),
      precio_medio_ponderado_eur_l: r3(precioMedioPonderado),
    },
    taller: {
      total_ordenes: mantenimientos.length,
      cerradas: ordenesCerradas,
      abiertas: ordenesAbiertas,
      gasto_total_eur: r2(gastoTaller),
    },
    costes: {
      coste_total_registrado_eur: r2(costeTotalRegistrado),
      coste_operativo_estimado_eur: r2(costeOperativoEstimado),
      coste_total_con_operativo_eur: r2(costeTotalConOperativo),
      coste_por_km_registrado_eur: r3(costePorKmReal),
      coste_por_km_total_eur: r3(costePorKmTotal),
    },
    documentacion: {
      verde: docsVerde,
      amarillo: docsAmarillo,
      rojo: docsRojo,
    },
    por_vehiculo: porVehiculo,
  };
}
