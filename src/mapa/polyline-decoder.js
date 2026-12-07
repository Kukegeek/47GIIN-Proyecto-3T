/**
 * Decodificador, Codificador y Normalizador de Geometrías OSRM para Leaflet
 * Componente: M05-UI-Mapa | Tarea: TTTRUCKS-52 (Subtarea 2 de TTTRUCKS-50)
 *
 * Convierte respuestas geométricas del VPS OSRM (`polyline` precisión 5,
 * `polyline6` precisión 6, GeoJSON `LineString`/`Feature` o arrays de puntos)
 * en coordenadas `[lat, lon]` normalizadas para renderizado vectorial en Leaflet,
 * con cálculo de bounding box y simplificación Ramer-Douglas-Peucker opcional.
 */

import { validarCoordenada } from '../rutas/haversine.js';

/** Factores de precisión soportados por Google Encoded Polyline / OSRM */
export const PRECISION_POLILINEA = Object.freeze({
  POLYLINE5: 5,
  POLYLINE6: 6,
});

/**
 * Decodifica una cadena Google Encoded Polyline (OSRM `polyline` o `polyline6`)
 * en una secuencia de pares `[lat, lon]` listos para `L.polyline`.
 *
 * @param {string} cadenaCodificada - Geometría codificada devuelta por OSRM
 * @param {number} [precision=5] - Dígitos decimales (5 para `polyline`, 6 para `polyline6`)
 * @returns {Array<[number, number]>} Lista de pares `[lat, lon]`
 */
export function decodificarPolilinea(cadenaCodificada, precision = PRECISION_POLILINEA.POLYLINE5) {
  if (typeof cadenaCodificada !== 'string') {
    throw new TypeError('La polilínea codificada debe ser una cadena de texto.');
  }
  if (!Number.isInteger(precision) || precision < 1 || precision > 7) {
    throw new RangeError(`Precisión de polilínea inválida: ${precision}.`);
  }
  if (cadenaCodificada.length === 0) {
    return [];
  }

  const factor = 10 ** precision;
  const puntos = [];
  let indice = 0;
  let lat = 0;
  let lon = 0;

  while (indice < cadenaCodificada.length) {
    let shift = 0;
    let resultado = 0;
    let byte = 0;

    do {
      if (indice >= cadenaCodificada.length) {
        throw new RangeError('Polilínea OSRM truncada o corrupta al decodificar latitud.');
      }
      byte = cadenaCodificada.charCodeAt(indice++) - 63;
      resultado |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);

    const deltaLat = (resultado & 1) ? ~(resultado >> 1) : (resultado >> 1);
    lat += deltaLat;

    shift = 0;
    resultado = 0;
    do {
      if (indice >= cadenaCodificada.length) {
        throw new RangeError('Polilínea OSRM truncada o corrupta al decodificar longitud.');
      }
      byte = cadenaCodificada.charCodeAt(indice++) - 63;
      resultado |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);

    const deltaLon = (resultado & 1) ? ~(resultado >> 1) : (resultado >> 1);
    lon += deltaLon;

    puntos.push([
      Number((lat / factor).toFixed(precision)),
      Number((lon / factor).toFixed(precision)),
    ]);
  }

  return puntos;
}

/**
 * Codifica un componente entero con signo según el algoritmo Google Encoded Polyline.
 *
 * @param {number} valor
 * @returns {string}
 */
function codificarComponente(valor) {
  let v = valor < 0 ? ~(valor << 1) : (valor << 1);
  let salida = '';
  while (v >= 0x20) {
    salida += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
    v >>= 5;
  }
  salida += String.fromCharCode(v + 63);
  return salida;
}

/**
 * Codifica una lista de puntos `[lat, lon]` o `{ lat, lon }` en formato Google Encoded Polyline.
 *
 * @param {Array<[number, number]|{lat: number, lon?: number, lng?: number}>} puntos
 * @param {number} [precision=5]
 * @returns {string}
 */
export function codificarPolilinea(puntos, precision = PRECISION_POLILINEA.POLYLINE5) {
  if (!Array.isArray(puntos)) {
    throw new TypeError('puntos debe ser un array de coordenadas.');
  }
  if (!Number.isInteger(precision) || precision < 1 || precision > 7) {
    throw new RangeError(`Precisión de polilínea inválida: ${precision}.`);
  }
  if (puntos.length === 0) {
    return '';
  }

  const factor = 10 ** precision;
  let latAnterior = 0;
  let lonAnterior = 0;
  let salida = '';

  for (let i = 0; i < puntos.length; i += 1) {
    const { lat, lon } = validarCoordenada(puntos[i], `Punto ${i + 1}`);
    const latEntero = Math.round(lat * factor);
    const lonEntero = Math.round(lon * factor);

    salida += codificarComponente(latEntero - latAnterior);
    salida += codificarComponente(lonEntero - lonAnterior);

    latAnterior = latEntero;
    lonAnterior = lonEntero;
  }

  return salida;
}

/**
 * Calcula los límites envolventes `[[minLat, minLon], [maxLat, maxLon]]` de una lista de puntos `[lat, lon]`.
 *
 * @param {Array<[number, number]>} puntosLatLng
 * @returns {[[number, number], [number, number]]|null}
 */
export function calcularLimitesPolilinea(puntosLatLng) {
  if (!Array.isArray(puntosLatLng) || puntosLatLng.length === 0) {
    return null;
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const [lat, lon] of puntosLatLng) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }

  return [
    [minLat, minLon],
    [maxLat, maxLon],
  ];
}

/**
 * Distancia perpendicular euclídea de un punto `p` al segmento `a-b` en coordenadas planas.
 *
 * @param {[number, number]} p
 * @param {[number, number]} a
 * @param {[number, number]} b
 * @returns {number}
 */
function distanciaPerpendicularSegmento(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) {
    return Math.hypot(p[0] - a[0], p[1] - a[1]);
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  const projX = a[0] + t * dx;
  const projY = a[1] + t * dy;
  return Math.hypot(p[0] - projX, p[1] - projY);
}

/**
 * Simplifica una polilínea `[lat, lon]` mediante Ramer-Douglas-Peucker para mantener
 * fluidez de renderizado vectorial en rutas peninsulares extensas (> 500 km).
 *
 * @param {Array<[number, number]>} puntos
 * @param {number} [toleranciaGrados=0.0001] - Tolerancia en grados (~11 m por defecto)
 * @returns {Array<[number, number]>}
 */
export function simplificarPolilinea(puntos, toleranciaGrados = 0.0001) {
  if (!Array.isArray(puntos) || puntos.length <= 2 || toleranciaGrados <= 0) {
    return Array.isArray(puntos) ? puntos.slice() : [];
  }

  const marcar = new Uint8Array(puntos.length);
  marcar[0] = 1;
  marcar[puntos.length - 1] = 1;

  const pila = [[0, puntos.length - 1]];
  while (pila.length > 0) {
    const [inicio, fin] = pila.pop();
    let maxDist = -1;
    let indiceMax = -1;

    for (let i = inicio + 1; i < fin; i += 1) {
      const dist = distanciaPerpendicularSegmento(puntos[i], puntos[inicio], puntos[fin]);
      if (dist > maxDist) {
        maxDist = dist;
        indiceMax = i;
      }
    }

    if (maxDist > toleranciaGrados && indiceMax !== -1) {
      marcar[indiceMax] = 1;
      pila.push([inicio, indiceMax], [indiceMax, fin]);
    }
  }

  const resultado = [];
  for (let i = 0; i < puntos.length; i += 1) {
    if (marcar[i]) {
      resultado.push(puntos[i]);
    }
  }
  return resultado;
}

/**
 * Normaliza cualquier formato de geometría OSRM (`polyline`, `polyline6`, GeoJSON `LineString`,
 * GeoJSON `Feature`, o array de puntos) a un contrato uniforme para Leaflet.
 *
 * @param {string|object|Array} geometria
 * @param {object} [opciones]
 * @param {number} [opciones.precision=5] - Precisión para cadenas polyline (5 o 6)
 * @param {number} [opciones.toleranciaSimplificacion=0] - Si > 0 aplica Ramer-Douglas-Peucker
 * @returns {{
 *   puntosLatLng: Array<[number, number]>,
 *   totalPuntosOriginales: number,
 *   totalPuntos: number,
 *   formatoOriginal: string,
 *   bounds: [[number, number], [number, number]]|null
 * }}
 */
export function normalizarGeometriaOsrm(
  geometria,
  { precision = PRECISION_POLILINEA.POLYLINE5, toleranciaSimplificacion = 0 } = {}
) {
  let puntos = [];
  let formatoOriginal = 'desconocido';

  if (typeof geometria === 'string') {
    formatoOriginal = precision === 6 ? 'polyline6' : 'polyline';
    puntos = decodificarPolilinea(geometria, precision);
  } else if (Array.isArray(geometria)) {
    formatoOriginal = 'array';
    puntos = geometria.map((p, idx) => {
      const { lat, lon } = validarCoordenada(p, `Vértice ${idx + 1}`);
      return [lat, lon];
    });
  } else if (geometria && typeof geometria === 'object') {
    const geom = geometria.type === 'Feature' ? geometria.geometry : geometria;
    if (geom && geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
      formatoOriginal = geometria.type === 'Feature' ? 'geojson-feature' : 'geojson-linestring';
      puntos = geom.coordinates.map((coord, idx) => {
        if (!Array.isArray(coord) || coord.length < 2) {
          throw new TypeError(`Coordenada GeoJSON inválida en posición ${idx}.`);
        }
        // GeoJSON usa [lon, lat]; Leaflet requiere [lat, lon]
        const { lat, lon } = validarCoordenada({ lat: coord[1], lon: coord[0] }, `GeoJSON ${idx + 1}`);
        return [lat, lon];
      });
    } else {
      throw new TypeError(`Geometría OSRM no soportada (tipo: '${geom?.type ?? typeof geometria}').`);
    }
  } else {
    throw new TypeError('La geometría OSRM es obligatoria para renderizar la polilínea.');
  }

  const totalPuntosOriginales = puntos.length;
  const puntosFinales = toleranciaSimplificacion > 0
    ? simplificarPolilinea(puntos, toleranciaSimplificacion)
    : puntos;

  return {
    puntosLatLng: puntosFinales,
    totalPuntosOriginales,
    totalPuntos: puntosFinales.length,
    formatoOriginal,
    bounds: calcularLimitesPolilinea(puntosFinales),
  };
}
