/**
 * Auditoría histórica de consumos reales de combustible por vehículo, conductor y ruta.
 * Componente: M03-Combustible; M11-Reportes | Tarea: TTTRUCKS-95 (Subtarea 2 de TTTRUCKS-93)
 * Feature flag: `FF_TTTRUCKS_95_AUDITORIA_CONSUMOS`
 */

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-95 */
export const FEATURE_FLAG_TTTRUCKS_95 = Object.freeze({
  flag: 'FF_TTTRUCKS_95_AUDITORIA_CONSUMOS',
  subtarea: 'TTTRUCKS-95',
  historia: 'TTTRUCKS-93',
  componente: 'M03-Combustible;M11-Reportes',
  habilitadoPorDefecto: true,
});

export function verificarFlagAuditoriaConsumos(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_95.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_95.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_95.flag} (TTTRUCKS-95) deshabilitado.`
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

function construirFiltrosFecha(filtros = {}, alias = 'r') {
  const where = [`${alias}.activo = 1`];
  const params = [];
  if (filtros.fechaDesde) {
    where.push(`${alias}.fecha_hora >= ?`);
    params.push(String(filtros.fechaDesde));
  }
  if (filtros.fechaHasta) {
    where.push(`${alias}.fecha_hora <= ?`);
    params.push(String(filtros.fechaHasta));
  }
  if (filtros.id_vehiculo != null) {
    where.push(`${alias}.id_vehiculo = ?`);
    params.push(Number(filtros.id_vehiculo));
  }
  if (filtros.id_usuario != null) {
    where.push(`${alias}.id_usuario = ?`);
    params.push(Number(filtros.id_usuario));
  }
  if (filtros.id_ruta != null) {
    where.push(`${alias}.id_ruta = ?`);
    params.push(Number(filtros.id_ruta));
  }
  return { sqlWhere: `WHERE ${where.join(' AND ')}`, params };
}

function redondear(n, dec = 2) {
  return Number(Number(n || 0).toFixed(dec));
}

/**
 * Resumen histórico de consumos reales agrupado por vehículo.
 */
export async function obtenerResumenConsumoPorVehiculo(db, filtros = {}, opciones = {}) {
  verificarFlagAuditoriaConsumos(opciones.flags);
  const { sqlWhere, params } = construirFiltrosFecha(filtros, 'r');

  const filas = await consultarDB(
    db,
    `SELECT r.id_vehiculo,
            v.matricula,
            v.marca,
            v.modelo,
            v.consumo_medio AS consumo_ficha_l100km,
            COUNT(*) AS total_tickets,
            SUM(r.litros) AS total_litros,
            SUM(r.importe_total) AS total_importe_eur,
            MIN(r.odometro_km) AS odometro_min_km,
            MAX(r.odometro_km) AS odometro_max_km,
            MIN(r.fecha_hora) AS primer_repostaje,
            MAX(r.fecha_hora) AS ultimo_repostaje
     FROM repostaje r
     JOIN vehiculo v ON v.id_vehiculo = r.id_vehiculo
     ${sqlWhere}
     GROUP BY r.id_vehiculo
     ORDER BY total_importe_eur DESC;`,
    params
  );

  return filas.map((f) => {
    const litros = Number(f.total_litros || 0);
    const importe = Number(f.total_importe_eur || 0);
    const kmRecorridos = Math.max(0, Number(f.odometro_max_km || 0) - Number(f.odometro_min_km || 0));
    return {
      id_vehiculo: f.id_vehiculo,
      matricula: f.matricula,
      marca: f.marca,
      modelo: f.modelo,
      consumo_ficha_l100km: redondear(f.consumo_ficha_l100km, 2),
      total_tickets: Number(f.total_tickets || 0),
      total_litros: redondear(litros, 2),
      total_importe_eur: redondear(importe, 2),
      precio_medio_ponderado_eur_l: litros > 0 ? redondear(importe / litros, 3) : 0,
      km_recorridos_odometro: redondear(kmRecorridos, 1),
      primer_repostaje: f.primer_repostaje,
      ultimo_repostaje: f.ultimo_repostaje,
    };
  });
}

/**
 * Resumen histórico de consumos reales agrupado por conductor.
 */
export async function obtenerResumenConsumoPorConductor(db, filtros = {}, opciones = {}) {
  verificarFlagAuditoriaConsumos(opciones.flags);
  const { sqlWhere, params } = construirFiltrosFecha(filtros, 'r');

  const filas = await consultarDB(
    db,
    `SELECT r.id_usuario,
            u.username,
            u.nombre,
            u.apellidos,
            COUNT(*) AS total_tickets,
            COUNT(DISTINCT r.id_vehiculo) AS vehiculos_distintos,
            SUM(r.litros) AS total_litros,
            SUM(r.importe_total) AS total_importe_eur,
            MIN(r.fecha_hora) AS primer_repostaje,
            MAX(r.fecha_hora) AS ultimo_repostaje
     FROM repostaje r
     JOIN usuario u ON u.id_usuario = r.id_usuario
     ${sqlWhere}
     GROUP BY r.id_usuario
     ORDER BY total_importe_eur DESC;`,
    params
  );

  return filas.map((f) => {
    const litros = Number(f.total_litros || 0);
    const importe = Number(f.total_importe_eur || 0);
    return {
      id_usuario: f.id_usuario,
      username: f.username,
      nombre_completo: `${f.nombre || ''} ${f.apellidos || ''}`.trim() || f.username,
      total_tickets: Number(f.total_tickets || 0),
      vehiculos_distintos: Number(f.vehiculos_distintos || 0),
      total_litros: redondear(litros, 2),
      total_importe_eur: redondear(importe, 2),
      precio_medio_ponderado_eur_l: litros > 0 ? redondear(importe / litros, 3) : 0,
      primer_repostaje: f.primer_repostaje,
      ultimo_repostaje: f.ultimo_repostaje,
    };
  });
}

/**
 * Resumen histórico de consumos reales agrupado por ruta.
 */
export async function obtenerResumenConsumoPorRuta(db, filtros = {}, opciones = {}) {
  verificarFlagAuditoriaConsumos(opciones.flags);
  const { sqlWhere, params } = construirFiltrosFecha(filtros, 'r');

  const filas = await consultarDB(
    db,
    `SELECT r.id_ruta,
            rt.nombre_ruta,
            rt.distancia_km,
            COUNT(*) AS total_tickets,
            SUM(r.litros) AS total_litros,
            SUM(r.importe_total) AS total_importe_eur
     FROM repostaje r
     JOIN ruta rt ON rt.id_ruta = r.id_ruta
     ${sqlWhere} AND r.id_ruta IS NOT NULL
     GROUP BY r.id_ruta
     ORDER BY total_importe_eur DESC;`,
    params
  );

  return filas.map((f) => {
    const litros = Number(f.total_litros || 0);
    const importe = Number(f.total_importe_eur || 0);
    const dist = Number(f.distancia_km || 0);
    return {
      id_ruta: f.id_ruta,
      nombre_ruta: f.nombre_ruta,
      distancia_km: redondear(dist, 2),
      total_tickets: Number(f.total_tickets || 0),
      total_litros: redondear(litros, 2),
      total_importe_eur: redondear(importe, 2),
      precio_medio_ponderado_eur_l: litros > 0 ? redondear(importe / litros, 3) : 0,
      consumo_estimado_ruta_l100km: dist > 0 ? redondear((litros / dist) * 100, 2) : null,
      coste_por_km_eur: dist > 0 ? redondear(importe / dist, 3) : null,
    };
  });
}

/**
 * Genera el informe completo de auditoría histórica de consumos por vehículo, conductor y ruta,
 * junto con las trazas inmutables de `log_auditoria` sobre la entidad `repostaje`.
 */
export async function generarAuditoriaHistoricaConsumos(db, filtros = {}, opciones = {}) {
  verificarFlagAuditoriaConsumos(opciones.flags);

  const [porVehiculo, porConductor, porRuta, trazasAuditoria] = await Promise.all([
    obtenerResumenConsumoPorVehiculo(db, filtros, opciones),
    obtenerResumenConsumoPorConductor(db, filtros, opciones),
    obtenerResumenConsumoPorRuta(db, filtros, opciones),
    consultarDB(
      db,
      `SELECT id_log, id_usuario, username, rol_ejecutor, accion, id_registro, timestamp_utc
       FROM log_auditoria
       WHERE entidad = 'repostaje'
       ORDER BY id_log DESC
       LIMIT 100;`
    ),
  ]);

  const totalLitros = porVehiculo.reduce((acc, v) => acc + v.total_litros, 0);
  const totalImporteEur = porVehiculo.reduce((acc, v) => acc + v.total_importe_eur, 0);
  const totalTickets = porVehiculo.reduce((acc, v) => acc + v.total_tickets, 0);

  return {
    generado_en_utc: new Date().toISOString(),
    resumen_global: {
      total_tickets: totalTickets,
      total_litros: redondear(totalLitros, 2),
      total_importe_eur: redondear(totalImporteEur, 2),
      precio_medio_ponderado_eur_l: totalLitros > 0 ? redondear(totalImporteEur / totalLitros, 3) : 0,
      vehiculos_auditados: porVehiculo.length,
      conductores_auditados: porConductor.length,
      rutas_auditadas: porRuta.length,
      eventos_log_auditoria: trazasAuditoria.length,
    },
    por_vehiculo: porVehiculo,
    por_conductor: porConductor,
    por_ruta: porRuta,
    trazas_auditoria: trazasAuditoria,
  };
}
