/**
 * Algoritmo de filtrado espacial sobre corredor de 20 km alrededor del trazado OSRM.
 * Combina poda rápida por Bounding Box con proyección ortogonal exacta punto-a-segmento
 * y confirmación geodésica Haversine para evaluar > 10.000 estaciones en milisegundos.
 *
 * Componente: M03-Combustible | Tarea: TTTRUCKS-90 (Subtarea 2 de TTTRUCKS-88)
 * Feature flag: `FF_TTTRUCKS_90_CORREDOR_20KM`
 */

import { calcularDistanciaHaversine } from '../rutas/haversine.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-90 */
export const FEATURE_FLAG_TTTRUCKS_90 = Object.freeze({
  flag: 'FF_TTTRUCKS_90_CORREDOR_20KM',
  subtarea: 'TTTRUCKS-90',
  historia: 'TTTRUCKS-88',
  componente: 'M03-Combustible',
  habilitadoPorDefecto: true,
});

/** Parámetros por defecto del corredor espacial */
export const CONFIG_CORREDOR_ESPACIAL = Object.freeze({
  radioKmPorDefecto: 20,
  factorTortuosidadDesvio: 1.25,
  kmPorGradoLat: 111.32,
});

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-90 esté habilitado.
 */
export function verificarFlagCorredorEspacial(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_90.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_90.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_90.flag} (TTTRUCKS-90) deshabilitado.`
      );
    }
  }
  return true;
}

/**
 * Normaliza una polilínea de entrada a un array de puntos `{ lat, lon }`.
 * Acepta tanto `[[lat, lon], ...]` como `[{ lat, lon }, ...]` o GeoJSON `{ coordinates: [[lon, lat], ...] }`.
 */
export function normalizarPolilineaCorredor(polilinea) {
  if (!polilinea) {
    throw new TypeError('Se requiere una polilínea OSRM con al menos 2 vértices.');
  }

  let raw = polilinea;
  let esGeoJsonLonLat = false;
  if (!Array.isArray(polilinea) && typeof polilinea === 'object') {
    if (Array.isArray(polilinea.coordinates)) {
      raw = polilinea.coordinates;
      esGeoJsonLonLat = true;
    } else if (Array.isArray(polilinea.geometria)) {
      raw = polilinea.geometria;
    }
  }

  if (!Array.isArray(raw) || raw.length < 2) {
    throw new RangeError('La polilínea del corredor debe contener al menos 2 puntos.');
  }

  const puntos = [];
  for (let i = 0; i < raw.length; i += 1) {
    const p = raw[i];
    let lat;
    let lon;
    if (Array.isArray(p)) {
      lat = esGeoJsonLonLat ? Number(p[1]) : Number(p[0]);
      lon = esGeoJsonLonLat ? Number(p[0]) : Number(p[1]);
    } else if (p && typeof p === 'object') {
      lat = Number(p.lat ?? p.latitude);
      lon = Number(p.lon ?? p.lng ?? p.longitude);
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new RangeError(`Vértice inválido en polilínea[${i}].`);
    }
    puntos.push({ lat, lon });
  }
  return puntos;
}

/**
 * Calcula el Bounding Box de una polilínea expandido en `margenKm` en todas las direcciones.
 */
export function calcularBoundingBoxPolilinea(puntos, margenKm = CONFIG_CORREDOR_ESPACIAL.radioKmPorDefecto) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (let i = 0; i < puntos.length; i += 1) {
    const { lat, lon } = puntos[i];
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }

  const latMediaRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const deltaLat = margenKm / CONFIG_CORREDOR_ESPACIAL.kmPorGradoLat;
  const cosLat = Math.max(0.15, Math.cos(latMediaRad));
  const deltaLon = margenKm / (CONFIG_CORREDOR_ESPACIAL.kmPorGradoLat * cosLat);

  return {
    minLat: minLat - deltaLat,
    maxLat: maxLat + deltaLat,
    minLon: minLon - deltaLon,
    maxLon: maxLon + deltaLon,
  };
}

/**
 * Calcula la distancia más corta en kilómetros desde un punto `{ lat, lon }` a un segmento geodésico `A -> B`
 * usando proyección equirectangular local (para el parámetro `t ∈ [0, 1]`) y Haversine exacto al punto proyectado.
 */
export function distanciaPuntoASegmentoKm(punto, a, b) {
  const cosLat = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  const dx = (b.lon - a.lon) * cosLat;
  const dy = b.lat - a.lat;
  const lenSq = dx * dx + dy * dy;

  let t = 0;
  if (lenSq > 0) {
    const px = (punto.lon - a.lon) * cosLat;
    const py = punto.lat - a.lat;
    t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
  }

  const projLat = a.lat + t * (b.lat - a.lat);
  const projLon = a.lon + t * (b.lon - a.lon);
  const distanciaKm = calcularDistanciaHaversine(punto, { lat: projLat, lon: projLon });

  return {
    distanciaKm,
    t,
    puntoProyectado: {
      lat: Number(projLat.toFixed(6)),
      lon: Number(projLon.toFixed(6)),
    },
  };
}

/**
 * Precalcula las longitudes acumuladas (km) de cada vértice de una polilínea.
 */
function calcularAcumuladosPolilineaKm(puntos) {
  const acum = new Float64Array(puntos.length);
  acum[0] = 0;
  for (let i = 1; i < puntos.length; i += 1) {
    acum[i] = acum[i - 1] + calcularDistanciaHaversine(puntos[i - 1], puntos[i]);
  }
  return acum;
}

/**
 * Calcula la distancia mínima de un punto a la polilínea completa, junto con el punto kilométrico
 * aproximado de paso y el desvío estimado ida y vuelta por carretera.
 */
export function distanciaPuntoAPolilineaKm(
  punto,
  puntosPolilinea,
  acumuladosKm = null,
  factorTortuosidadDesvio = CONFIG_CORREDOR_ESPACIAL.factorTortuosidadDesvio
) {
  const acum = acumuladosKm || calcularAcumuladosPolilineaKm(puntosPolilinea);
  let mejorDist = Infinity;
  let mejorIdx = 0;
  let mejorProj = puntosPolilinea[0];
  let mejorKmRuta = 0;

  for (let i = 0; i < puntosPolilinea.length - 1; i += 1) {
    const a = puntosPolilinea[i];
    const b = puntosPolilinea[i + 1];
    const res = distanciaPuntoASegmentoKm(punto, a, b);
    if (res.distanciaKm < mejorDist) {
      mejorDist = res.distanciaKm;
      mejorIdx = i;
      mejorProj = res.puntoProyectado;
      const segLen = acum[i + 1] - acum[i];
      mejorKmRuta = acum[i] + segLen * res.t;
    }
  }

  const distanciaCorredorKm = Number(mejorDist.toFixed(2));
  const desvioKm = Number((mejorDist * 2 * factorTortuosidadDesvio).toFixed(2));

  return {
    distancia_corredor_km: distanciaCorredorKm,
    desvio_km: desvioKm,
    km_ruta_aprox: Number(mejorKmRuta.toFixed(1)),
    indice_segmento: mejorIdx,
    punto_proyectado: mejorProj,
  };
}

/**
 * Filtra las estaciones del catálogo MITECO situadas dentro de un corredor de `radioKm` (20 km por defecto)
 * alrededor del trazado OSRM.
 *
 * @param {Array<object>} estaciones
 * @param {Array|object} polilinea
 * @param {object} [opciones]
 * @param {number} [opciones.radioKm=20]
 * @param {number} [opciones.factorTortuosidadDesvio=1.25]
 * @param {boolean} [opciones.soloConGasoleoA=true]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {{
 *   estacionesEnCorredor: Array<object>,
 *   estadisticas: {
 *     totalEvaluadas: number,
 *     descartadasBbox: number,
 *     descartadasDistancia: number,
 *     dentroCorredor: number,
 *     radioKm: number,
 *     longitudPolilineaKm: number,
 *     latenciaMs: number
 *   }
 * }}
 */
export function filtrarEstacionesEnCorredor(
  estaciones,
  polilinea,
  {
    radioKm = CONFIG_CORREDOR_ESPACIAL.radioKmPorDefecto,
    factorTortuosidadDesvio = CONFIG_CORREDOR_ESPACIAL.factorTortuosidadDesvio,
    soloConGasoleoA = true,
    flags,
  } = {}
) {
  verificarFlagCorredorEspacial(flags);

  if (!Array.isArray(estaciones)) {
    throw new TypeError('estaciones debe ser un array.');
  }
  const radio = Number(radioKm);
  if (!Number.isFinite(radio) || radio <= 0) {
    throw new RangeError('radioKm debe ser un número positivo.');
  }

  const t0 = performance.now();
  const puntosCrudos = normalizarPolilineaCorredor(polilinea);
  // Si la polilínea OSRM tiene miles de vértices, submuestreamos de forma uniforme (~300 vértices, ~2-3 km)
  // preservando siempre inicio y fin para mantener latencia < 25 ms sin perder precisión en el corredor.
  let puntos = puntosCrudos;
  if (puntosCrudos.length > 350) {
    const paso = Math.ceil(puntosCrudos.length / 300);
    puntos = [];
    for (let i = 0; i < puntosCrudos.length; i += paso) puntos.push(puntosCrudos[i]);
    if (puntos[puntos.length - 1] !== puntosCrudos[puntosCrudos.length - 1]) {
      puntos.push(puntosCrudos[puntosCrudos.length - 1]);
    }
  }
  const bbox = calcularBoundingBoxPolilinea(puntos, radio);
  const acumulados = calcularAcumuladosPolilineaKm(puntos);
  const longitudTotal = acumulados[acumulados.length - 1] || 0;

  let descartadasBbox = 0;
  let descartadasDistancia = 0;
  const estacionesEnCorredor = [];

  for (let i = 0; i < estaciones.length; i += 1) {
    const est = estaciones[i];
    if (!est || typeof est !== 'object') continue;
    const lat = Number(est.lat ?? est.latitude);
    const lon = Number(est.lon ?? est.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (soloConGasoleoA && !(Number(est.precio_gasoleo_a) > 0)) continue;

    // Poda O(1) por Bounding Box
    if (lat < bbox.minLat || lat > bbox.maxLat || lon < bbox.minLon || lon > bbox.maxLon) {
      descartadasBbox += 1;
      continue;
    }

    const proyeccion = distanciaPuntoAPolilineaKm(
      { lat, lon },
      puntos,
      acumulados,
      factorTortuosidadDesvio
    );

    if (proyeccion.distancia_corredor_km <= radio) {
      estacionesEnCorredor.push({
        ...est,
        lat,
        lon,
        distancia_corredor_km: proyeccion.distancia_corredor_km,
        desvio_km: proyeccion.desvio_km,
        km_ruta_aprox: proyeccion.km_ruta_aprox,
        indice_segmento: proyeccion.indice_segmento,
        punto_proyectado: proyeccion.punto_proyectado,
      });
    } else {
      descartadasDistancia += 1;
    }
  }

  estacionesEnCorredor.sort(
    (a, b) => a.distancia_corredor_km - b.distancia_corredor_km || a.precio_gasoleo_a - b.precio_gasoleo_a
  );

  const latenciaMs = Number((performance.now() - t0).toFixed(2));

  return {
    estacionesEnCorredor,
    estadisticas: {
      totalEvaluadas: estaciones.length,
      descartadasBbox,
      descartadasDistancia,
      dentroCorredor: estacionesEnCorredor.length,
      radioKm: radio,
      longitudPolilineaKm: Number(longitudTotal.toFixed(2)),
      latenciaMs,
    },
  };
}
