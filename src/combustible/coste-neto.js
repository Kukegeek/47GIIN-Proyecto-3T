/**
 * Función matemática de coste neto combinado para la selección óptima de estación de servicio:
 * pondera el precio oficial por litro de Gasóleo A (y AdBlue opcional) frente al coste real
 * del desvío kilométrico (combustible adicional quemado + coste operativo por km de camión 40t).
 *
 * Componente: M03-Combustible | Tarea: TTTRUCKS-91 (Subtarea 3 de TTTRUCKS-88)
 * Feature flag: `FF_TTTRUCKS_91_COSTE_NETO`
 */

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-91 */
export const FEATURE_FLAG_TTTRUCKS_91 = Object.freeze({
  flag: 'FF_TTTRUCKS_91_COSTE_NETO',
  subtarea: 'TTTRUCKS-91',
  historia: 'TTTRUCKS-88',
  componente: 'M03-Combustible',
  habilitadoPorDefecto: true,
});

/** Parámetros económicos por defecto para vehículo articulado de 40 t */
export const PARAMETROS_COSTE_DEFECTO = Object.freeze({
  litrosRepostaje: 300,      // Repostaje medio camión pesado (L)
  consumoL100Km: 32.0,       // Consumo medio de referencia (L/100 km)
  costeOperativoKm: 0.45,    // Desgaste, tiempo de conductor y mantenimiento (€/km de desvío)
  litrosAdblue: 0,           // Opcional: litros de AdBlue si se reposta conjuntamente
});

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-91 esté habilitado.
 */
export function verificarFlagCosteNeto(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_91.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_91.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_91.flag} (TTTRUCKS-91) deshabilitado.`
      );
    }
  }
  return true;
}

/**
 * Calcula el coste neto combinado de repostar en una estación de servicio concreta.
 *
 * Fórmula:
 *   coste_repostaje           = litrosRepostaje * precio_gasoleo_a
 *   litros_desvio             = (desvio_km * consumoL100Km) / 100
 *   coste_combustible_desvio  = litros_desvio * precio_gasoleo_a
 *   coste_operativo_desvio    = desvio_km * costeOperativoKm
 *   coste_adblue              = litrosAdblue * precio_adblue
 *   coste_neto                = coste_repostaje + coste_combustible_desvio + coste_operativo_desvio + coste_adblue
 *
 * @param {object} estacion - Debe incluir `precio_gasoleo_a` (> 0) y `desvio_km` (>= 0)
 * @param {object} [parametros]
 * @returns {object} Estación enriquecida con el desglose completo de coste neto
 */
export function calcularCosteNetoEstacion(
  estacion,
  {
    litrosRepostaje = PARAMETROS_COSTE_DEFECTO.litrosRepostaje,
    consumoL100Km = PARAMETROS_COSTE_DEFECTO.consumoL100Km,
    costeOperativoKm = PARAMETROS_COSTE_DEFECTO.costeOperativoKm,
    litrosAdblue = PARAMETROS_COSTE_DEFECTO.litrosAdblue,
    flags,
  } = {}
) {
  verificarFlagCosteNeto(flags);

  if (!estacion || typeof estacion !== 'object') {
    throw new TypeError('Se requiere un objeto estación válido.');
  }

  const precioGasoleoA = Number(estacion.precio_gasoleo_a);
  if (!Number.isFinite(precioGasoleoA) || precioGasoleoA <= 0) {
    throw new RangeError(`precio_gasoleo_a inválido: '${estacion.precio_gasoleo_a}'.`);
  }

  const desvioKm = Number(estacion.desvio_km ?? 0);
  if (!Number.isFinite(desvioKm) || desvioKm < 0) {
    throw new RangeError(`desvio_km inválido: '${estacion.desvio_km}'.`);
  }

  const litros = Number(litrosRepostaje);
  if (!Number.isFinite(litros) || litros <= 0) {
    throw new RangeError('litrosRepostaje debe ser un número positivo.');
  }

  const consumo = Number(consumoL100Km);
  if (!Number.isFinite(consumo) || consumo <= 0) {
    throw new RangeError('consumoL100Km debe ser un número positivo.');
  }

  const costeKm = Number(costeOperativoKm);
  if (!Number.isFinite(costeKm) || costeKm < 0) {
    throw new RangeError('costeOperativoKm no puede ser negativo.');
  }

  const lAdblue = Math.max(0, Number(litrosAdblue || 0));
  const precioAdblue = Math.max(0, Number(estacion.precio_adblue ?? 0));

  const costeRepostaje = litros * precioGasoleoA;
  const litrosDesvio = (desvioKm * consumo) / 100;
  const costeCombustibleDesvio = litrosDesvio * precioGasoleoA;
  const costeOperativoDesvio = desvioKm * costeKm;
  const costeDesvioTotal = costeCombustibleDesvio + costeOperativoDesvio;
  const costeAdblue = lAdblue > 0 && precioAdblue > 0 ? lAdblue * precioAdblue : 0;
  const costeNeto = costeRepostaje + costeDesvioTotal + costeAdblue;
  const costeEfectivoLitro = costeNeto / litros;

  return {
    ...estacion,
    precio_gasoleo_a: Number(precioGasoleoA.toFixed(3)),
    precio_adblue: Number(precioAdblue.toFixed(3)),
    desvio_km: Number(desvioKm.toFixed(2)),
    coste_neto: Number(costeNeto.toFixed(2)),
    desglose_coste: {
      litros_repostaje: litros,
      coste_repostaje_eur: Number(costeRepostaje.toFixed(2)),
      litros_desvio: Number(litrosDesvio.toFixed(2)),
      coste_combustible_desvio_eur: Number(costeCombustibleDesvio.toFixed(2)),
      coste_operativo_desvio_eur: Number(costeOperativoDesvio.toFixed(2)),
      coste_desvio_total_eur: Number(costeDesvioTotal.toFixed(2)),
      coste_adblue_eur: Number(costeAdblue.toFixed(2)),
      coste_efectivo_litro_eur: Number(costeEfectivoLitro.toFixed(4)),
    },
  };
}

/**
 * Evalúa y ordena de forma determinista una lista de estaciones de menor a mayor coste neto combinado.
 */
export function ordenarEstacionesPorCosteNeto(estaciones, parametros = {}) {
  verificarFlagCosteNeto(parametros.flags);

  if (!Array.isArray(estaciones)) {
    throw new TypeError('estaciones debe ser un array.');
  }

  const evaluadas = estaciones
    .filter((e) => e && Number(e.precio_gasoleo_a) > 0)
    .map((e) => calcularCosteNetoEstacion(e, parametros));

  evaluadas.sort(
    (a, b) =>
      a.coste_neto - b.coste_neto ||
      a.desvio_km - b.desvio_km ||
      a.precio_gasoleo_a - b.precio_gasoleo_a ||
      String(a.codigo_miteco || '').localeCompare(String(b.codigo_miteco || ''))
  );

  if (evaluadas.length === 0) return [];

  const mediaCoste =
    evaluadas.reduce((acc, e) => acc + e.coste_neto, 0) / evaluadas.length;
  const maxCoste = evaluadas[evaluadas.length - 1].coste_neto;

  return evaluadas.map((est, idx) => ({
    ...est,
    posicion_ranking: idx + 1,
    ahorro_vs_media_eur: Number((mediaCoste - est.coste_neto).toFixed(2)),
    ahorro_vs_maximo_eur: Number((maxCoste - est.coste_neto).toFixed(2)),
  }));
}

/**
 * Selecciona la estación matemáticamente óptima (menor coste neto combinado) dentro de un conjunto candidato.
 */
export function seleccionarEstacionOptima(estaciones, parametros = {}) {
  const ranking = ordenarEstacionesPorCosteNeto(estaciones, parametros);
  if (ranking.length === 0) {
    return {
      optima: null,
      ranking: [],
      resumen: {
        candidatas: 0,
        costeNetoMinimo: null,
        costeNetoMedio: null,
        ahorroVsMediaEur: 0,
        ahorroVsPeorEur: 0,
      },
    };
  }

  const optima = ranking[0];
  const costeMedio =
    ranking.reduce((acc, e) => acc + e.coste_neto, 0) / ranking.length;

  return {
    optima,
    ranking,
    resumen: {
      candidatas: ranking.length,
      costeNetoMinimo: optima.coste_neto,
      costeNetoMedio: Number(costeMedio.toFixed(2)),
      ahorroVsMediaEur: optima.ahorro_vs_media_eur,
      ahorroVsPeorEur: optima.ahorro_vs_maximo_eur,
    },
  };
}
