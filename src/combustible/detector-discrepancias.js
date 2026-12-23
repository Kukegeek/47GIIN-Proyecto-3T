/**
 * Cálculo de consumos medios reales (L/100 km) y detección automática de discrepancias
 * frente al consumo medio de la ficha técnica del vehículo (`vehiculo.consumo_medio`).
 *
 * Componente: M03-Combustible; M11-Reportes | Tarea: TTTRUCKS-96 (Subtarea 3 de TTTRUCKS-93)
 * Feature flag: `FF_TTTRUCKS_96_DETECTOR_DISCREPANCIAS`
 */

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-96 */
export const FEATURE_FLAG_TTTRUCKS_96 = Object.freeze({
  flag: 'FF_TTTRUCKS_96_DETECTOR_DISCREPANCIAS',
  subtarea: 'TTTRUCKS-96',
  historia: 'TTTRUCKS-93',
  componente: 'M03-Combustible;M11-Reportes',
  habilitadoPorDefecto: true,
});

/** Clasificación de severidad de discrepancias de consumo */
export const NIVELES_DISCREPANCIA = Object.freeze({
  NORMAL: 'NORMAL',
  AVISO_SOBRECONSUMO: 'AVISO_SOBRECONSUMO',
  ALERTA_CRITICA: 'ALERTA_CRITICA',
  ANOMALIA_SUBCONSUMO: 'ANOMALIA_SUBCONSUMO',
  SIN_DATOS: 'SIN_DATOS',
});

/** Umbrales porcentuales por defecto respecto a la ficha técnica */
export const UMBRALES_DISCREPANCIA_DEFECTO = Object.freeze({
  avisoSobreconsumoPct: 10,   // > +10% sobre ficha -> AVISO_SOBRECONSUMO
  alertaCriticaPct: 20,       // > +20% sobre ficha -> ALERTA_CRITICA (posible avería o fuga/fraude)
  anomaliaSubconsumoPct: -20, // < -20% bajo ficha -> ANOMALIA_SUBCONSUMO (posible ticket/odómetro incompleto)
});

export function verificarFlagDetectorDiscrepancias(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_96.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_96.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_96.flag} (TTTRUCKS-96) deshabilitado.`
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

/**
 * Calcula el consumo medio real en litros cada 100 km (`L/100 km`).
 */
export function calcularConsumoMedioRealL100km(litros, kmRecorridos, { flags } = {}) {
  verificarFlagDetectorDiscrepancias(flags);
  const l = Number(litros);
  const km = Number(kmRecorridos);
  if (!Number.isFinite(l) || l <= 0) {
    throw new RangeError(`litros debe ser positivo: '${litros}'.`);
  }
  if (!Number.isFinite(km) || km <= 0) {
    throw new RangeError(`kmRecorridos debe ser positivo: '${kmRecorridos}'.`);
  }
  return Number(((l / km) * 100).toFixed(2));
}

/**
 * Compara el consumo real (L/100 km) contra el consumo teórico de la ficha técnica y clasifica la discrepancia.
 */
export function evaluarDiscrepanciaConsumo(
  consumoRealL100km,
  consumoFichaL100km,
  {
    avisoSobreconsumoPct = UMBRALES_DISCREPANCIA_DEFECTO.avisoSobreconsumoPct,
    alertaCriticaPct = UMBRALES_DISCREPANCIA_DEFECTO.alertaCriticaPct,
    anomaliaSubconsumoPct = UMBRALES_DISCREPANCIA_DEFECTO.anomaliaSubconsumoPct,
    flags,
  } = {}
) {
  verificarFlagDetectorDiscrepancias(flags);

  const real = Number(consumoRealL100km);
  const ficha = Number(consumoFichaL100km);
  if (!Number.isFinite(real) || real <= 0 || !Number.isFinite(ficha) || ficha <= 0) {
    return {
      nivel: NIVELES_DISCREPANCIA.SIN_DATOS,
      es_discrepancia: false,
      consumo_real_l100km: null,
      consumo_ficha_l100km: Number.isFinite(ficha) && ficha > 0 ? Number(ficha.toFixed(2)) : null,
      desviacion_l100km: null,
      desviacion_pct: null,
      mensaje: 'Datos insuficientes para calcular consumo real.',
    };
  }

  const desviacionL = Number((real - ficha).toFixed(2));
  const desviacionPct = Number((((real - ficha) / ficha) * 100).toFixed(2));

  let nivel = NIVELES_DISCREPANCIA.NORMAL;
  let mensaje = `Consumo dentro de parámetros nominales (${desviacionPct >= 0 ? '+' : ''}${desviacionPct}%).`;

  if (desviacionPct > alertaCriticaPct) {
    nivel = NIVELES_DISCREPANCIA.ALERTA_CRITICA;
    mensaje = `Sobreconsumo crítico (+${desviacionPct}% frente a ficha técnica): revisar inyección, neumáticos o tickets.`;
  } else if (desviacionPct > avisoSobreconsumoPct) {
    nivel = NIVELES_DISCREPANCIA.AVISO_SOBRECONSUMO;
    mensaje = `Sobreconsumo moderado (+${desviacionPct}% frente a ficha técnica): vigilar conducción o carga.`;
  } else if (desviacionPct < anomaliaSubconsumoPct) {
    nivel = NIVELES_DISCREPANCIA.ANOMALIA_SUBCONSUMO;
    mensaje = `Consumo anormalmente bajo (${desviacionPct}% frente a ficha): posible ticket parcial o error de odómetro.`;
  }

  return {
    nivel,
    es_discrepancia: nivel !== NIVELES_DISCREPANCIA.NORMAL,
    consumo_real_l100km: Number(real.toFixed(2)),
    consumo_ficha_l100km: Number(ficha.toFixed(2)),
    desviacion_l100km: desviacionL,
    desviacion_pct: desviacionPct,
    mensaje,
  };
}

/**
 * Analiza los repostajes consecutivos de un vehículo en SQLite, calcula el consumo real por tramo
 * y global (L/100 km) y detecta discrepancias respecto a `vehiculo.consumo_medio`.
 */
export async function analizarConsumoYDiscrepanciasVehiculo(db, idVehiculo, opciones = {}) {
  verificarFlagDetectorDiscrepancias(opciones.flags);

  const id = Number(idVehiculo);
  const vehs = await consultarDB(
    db,
    'SELECT id_vehiculo, matricula, marca, modelo, consumo_medio FROM vehiculo WHERE id_vehiculo = ?;',
    [id]
  );
  if (vehs.length === 0) {
    throw new Error(`Vehículo con ID ${idVehiculo} no encontrado.`);
  }
  const veh = vehs[0];

  const tickets = await consultarDB(
    db,
    `SELECT id_repostaje, fecha_hora, litros, precio_litro, importe_total, odometro_km, num_ticket
     FROM repostaje
     WHERE id_vehiculo = ? AND activo = 1
     ORDER BY odometro_km ASC, fecha_hora ASC, id_repostaje ASC;`,
    [id]
  );

  if (tickets.length < 2) {
    return {
      id_vehiculo: veh.id_vehiculo,
      matricula: veh.matricula,
      consumo_ficha_l100km: Number(veh.consumo_medio),
      total_tickets: tickets.length,
      tramos: [],
      evaluacion_global: evaluarDiscrepanciaConsumo(null, veh.consumo_medio, opciones),
    };
  }

  const tramos = [];
  let litrosAcumTramos = 0;
  let kmAcumTramos = 0;

  for (let i = 1; i < tickets.length; i += 1) {
    const prev = tickets[i - 1];
    const curr = tickets[i];
    const kmDelta = Number(curr.odometro_km) - Number(prev.odometro_km);
    if (kmDelta <= 0) continue;

    const litros = Number(curr.litros);
    const consumoTramo = calcularConsumoMedioRealL100km(litros, kmDelta, opciones);
    const evalTramo = evaluarDiscrepanciaConsumo(consumoTramo, veh.consumo_medio, opciones);

    litrosAcumTramos += litros;
    kmAcumTramos += kmDelta;

    tramos.push({
      id_repostaje_inicio: prev.id_repostaje,
      id_repostaje_fin: curr.id_repostaje,
      odometro_inicio_km: Number(prev.odometro_km),
      odometro_fin_km: Number(curr.odometro_km),
      km_recorridos: Number(kmDelta.toFixed(1)),
      litros_repostados: Number(litros.toFixed(2)),
      ...evalTramo,
    });
  }

  const consumoGlobal =
    kmAcumTramos > 0 && litrosAcumTramos > 0
      ? calcularConsumoMedioRealL100km(litrosAcumTramos, kmAcumTramos, opciones)
      : null;

  return {
    id_vehiculo: veh.id_vehiculo,
    matricula: veh.matricula,
    consumo_ficha_l100km: Number(veh.consumo_medio),
    total_tickets: tickets.length,
    km_analizados: Number(kmAcumTramos.toFixed(1)),
    litros_analizados: Number(litrosAcumTramos.toFixed(2)),
    tramos,
    evaluacion_global: evaluarDiscrepanciaConsumo(consumoGlobal, veh.consumo_medio, opciones),
  };
}

const PRIORIDAD_NIVEL = Object.freeze({
  [NIVELES_DISCREPANCIA.ALERTA_CRITICA]: 0,
  [NIVELES_DISCREPANCIA.AVISO_SOBRECONSUMO]: 1,
  [NIVELES_DISCREPANCIA.ANOMALIA_SUBCONSUMO]: 2,
  [NIVELES_DISCREPANCIA.NORMAL]: 3,
  [NIVELES_DISCREPANCIA.SIN_DATOS]: 4,
});

/**
 * Audita todos los vehículos activos de la flota y devuelve sus discrepancias ordenadas por severidad.
 */
export async function auditarDiscrepanciasFlota(db, opciones = {}) {
  verificarFlagDetectorDiscrepancias(opciones.flags);

  const vehiculos = await consultarDB(db, 'SELECT id_vehiculo FROM vehiculo WHERE activo = 1 ORDER BY id_vehiculo ASC;');
  const resultados = [];
  for (const v of vehiculos) {
    resultados.push(await analizarConsumoYDiscrepanciasVehiculo(db, v.id_vehiculo, opciones));
  }

  resultados.sort(
    (a, b) =>
      (PRIORIDAD_NIVEL[a.evaluacion_global.nivel] ?? 9) -
      (PRIORIDAD_NIVEL[b.evaluacion_global.nivel] ?? 9)
  );

  return {
    total_vehiculos: resultados.length,
    con_discrepancia: resultados.filter((r) => r.evaluacion_global.es_discrepancia).length,
    criticos: resultados.filter((r) => r.evaluacion_global.nivel === NIVELES_DISCREPANCIA.ALERTA_CRITICA).length,
    resultados,
  };
}
