/**
 * Configuración del Motor Vial OSRM MLD (Plan A en RAM sobre Dokploy)
 * Componente: M01-Rutas | Tarea: TTTRUCKS-47 (Subtarea 1 de TTTRUCKS-46)
 *
 * Define el catálogo inmutable de regiones OSRM MLD Plan A alojadas en RAM
 * en el VPS privado, los límites de memoria por contenedor Dokploy y utilidades
 * de construcción/validación de rutas OSRM (/route/v1/driving/...).
 */

import { validarCoordenada } from './haversine.js';

/** Algoritmo de enrutamiento compilado en los contenedores OSRM */
export const OSRM_ALGORITMO = 'mld';

/** Tipos de vía OpenStreetMap incluidos en el filtro Plan A (hasta carreteras secundarias) */
export const PLAN_A_HIGHWAYS = Object.freeze([
  'motorway',
  'motorway_link',
  'trunk',
  'trunk_link',
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
]);

/** Tipos de vía excluidos respecto a Plan B para lograr -54,3% de RAM global */
export const PLAN_A_HIGHWAYS_EXCLUIDAS = Object.freeze([
  'tertiary',
  'unclassified',
  'residential',
]);

/** Especificación del servidor VPS Dokploy donde reside el clúster OSRM en RAM */
export const VPS_DOKPLOY_SPEC = Object.freeze({
  ramFisicaGiB: 9.7,
  ramComercialGB: 10,
  swapNvmeGiB: 8.0,
  swappiness: 10,
  vfsCachePressure: 50,
  vcpus: 4,
  redPrivadaDocker: 'osrm-net',
  puertosPublicosHost: 0,
  modoMontajeDatos: 'ro',
});

/**
 * Catálogo de los 7 continentes compilados en Plan A (MLD) y desplegados en Dokploy.
 * España opera sobre el contenedor `osrm-europe` (prefijo `/europe`).
 */
export const REGIONES_OSRM_PLAN_A = Object.freeze({
  europe: Object.freeze({
    id: 'europe',
    nombre: 'Europa / España',
    contenedor: 'osrm-europe',
    prefijo: '/europe',
    dataset: '/data/osrm_a/europe_a.osrm',
    pbfMB: 667.9,
    nvmeGB: 5.60,
    ramEstimadaGB: 2.68,
    ramActivaGiB: 2.56,
    limiteMemoriaMB: 3200,
    hilosHttp: 2,
  }),
  na: Object.freeze({
    id: 'na',
    nombre: 'Norteamérica',
    contenedor: 'osrm-north-america',
    prefijo: '/na',
    dataset: '/data/na/na.osrm',
    pbfMB: 347.7,
    nvmeGB: 2.92,
    ramEstimadaGB: 1.40,
    ramActivaGiB: 1.71,
    limiteMemoriaMB: 1800,
    hilosHttp: 2,
  }),
  asia: Object.freeze({
    id: 'asia',
    nombre: 'Asia',
    contenedor: 'osrm-asia',
    prefijo: '/asia',
    dataset: '/data/asia/asia.osrm',
    pbfMB: 597.1,
    nvmeGB: 5.01,
    ramEstimadaGB: 2.40,
    ramActivaGiB: 2.73,
    limiteMemoriaMB: 2800,
    hilosHttp: 2,
  }),
  sa: Object.freeze({
    id: 'sa',
    nombre: 'Sudamérica',
    contenedor: 'osrm-south-america',
    prefijo: '/sa',
    dataset: '/data/sa/sa.osrm',
    pbfMB: 111.6,
    nvmeGB: 0.94,
    ramEstimadaGB: 0.45,
    ramActivaGiB: 0.42,
    limiteMemoriaMB: 700,
    hilosHttp: 2,
  }),
  af: Object.freeze({
    id: 'af',
    nombre: 'África',
    contenedor: 'osrm-africa',
    prefijo: '/af',
    dataset: '/data/af/af.osrm',
    pbfMB: 107.2,
    nvmeGB: 0.90,
    ramEstimadaGB: 0.43,
    ramActivaGiB: 0.034,
    limiteMemoriaMB: 650,
    hilosHttp: 2,
  }),
  oc: Object.freeze({
    id: 'oc',
    nombre: 'Oceanía',
    contenedor: 'osrm-oceania',
    prefijo: '/oc',
    dataset: '/data/oc/oc.osrm',
    pbfMB: 37.3,
    nvmeGB: 0.31,
    ramEstimadaGB: 0.15,
    ramActivaGiB: 0.032,
    limiteMemoriaMB: 300,
    hilosHttp: 2,
  }),
  ca: Object.freeze({
    id: 'ca',
    nombre: 'Centroamérica',
    contenedor: 'osrm-central-america',
    prefijo: '/ca',
    dataset: '/data/ca/ca.osrm',
    pbfMB: 16.3,
    nvmeGB: 0.14,
    ramEstimadaGB: 0.07,
    ramActivaGiB: 0.021,
    limiteMemoriaMB: 200,
    hilosHttp: 2,
  }),
});

/**
 * Calcula los totales agregados de memoria RAM, disco NVMe y límites Dokploy
 * del despliegue mundial OSRM MLD Plan A.
 *
 * @returns {{ totalRegiones: number, totalPbfMB: number, totalNvmeGB: number, totalRamEstimadaGB: number, totalLimiteMemoriaMB: number, cabeEnRamFisicaVps: boolean }}
 */
export function calcularPresupuestoRamPlanA() {
  const regiones = Object.values(REGIONES_OSRM_PLAN_A);
  const totalPbfMB = Number(regiones.reduce((acc, r) => acc + r.pbfMB, 0).toFixed(1));
  const totalNvmeGB = Number(regiones.reduce((acc, r) => acc + r.nvmeGB, 0).toFixed(2));
  const totalRamEstimadaGB = Number(regiones.reduce((acc, r) => acc + r.ramEstimadaGB, 0).toFixed(2));
  const totalLimiteMemoriaMB = regiones.reduce((acc, r) => acc + r.limiteMemoriaMB, 0);

  return {
    totalRegiones: regiones.length,
    totalPbfMB,
    totalNvmeGB,
    totalRamEstimadaGB,
    totalLimiteMemoriaMB,
    cabeEnRamFisicaVps: totalRamEstimadaGB < VPS_DOKPLOY_SPEC.ramFisicaGiB,
  };
}

/**
 * Obtiene la definición de una región OSRM Plan A por su identificador.
 *
 * @param {string} [regionId='europe'] - Clave de región ('europe', 'na', 'asia', 'sa', 'af', 'oc', 'ca')
 * @returns {Readonly<object>} Configuración de la región
 */
export function obtenerRegionOsrm(regionId = 'europe') {
  const region = REGIONES_OSRM_PLAN_A[regionId];
  if (!region) {
    throw new RangeError(
      `Región OSRM no soportada: '${regionId}'. Regiones válidas: ${Object.keys(REGIONES_OSRM_PLAN_A).join(', ')}`
    );
  }
  return region;
}

/**
 * Formatea una secuencia ordenada de coordenadas al formato nativo OSRM `lon,lat;lon,lat`.
 *
 * @param {Array<object|Array>} puntos - Al menos 2 coordenadas WGS-84
 * @returns {string} Cadena `lon,lat;...` lista para el path de OSRM
 */
export function formatearCoordenadasOsrm(puntos) {
  if (!Array.isArray(puntos) || puntos.length < 2) {
    throw new RangeError('Se requieren al menos 2 puntos geográficos (origen y destino) para consultar OSRM.');
  }

  return puntos
    .map((punto, idx) => {
      const { lat, lon } = validarCoordenada(punto, `Punto ${idx + 1}`);
      return `${Number(lon.toFixed(6))},${Number(lat.toFixed(6))}`;
    })
    .join(';');
}

/**
 * Construye una URL completa de consulta `/route/v1/driving/...` para OSRM MLD.
 *
 * @param {object} opciones
 * @param {string} opciones.baseUrl - URL base del servicio OSRM o Gateway (sin barra final obligatoria)
 * @param {Array<object|Array>} opciones.puntos - Secuencia de coordenadas [origen, ...hitos, destino]
 * @param {string} [opciones.region='europe'] - Región del grafo OSRM
 * @param {boolean} [opciones.usarPrefijoRegion=true] - Si true antepone `/europe`, `/na`, etc.
 * @param {'full'|'simplified'|'false'} [opciones.overview='full'] - Nivel de detalle de la polilínea
 * @param {'polyline'|'polyline6'|'geojson'} [opciones.geometries='polyline'] - Formato de geometría
 * @param {boolean} [opciones.steps=false] - Incluir instrucciones paso a paso
 * @returns {string} URL lista para invocación HTTP
 */
export function construirUrlRutaOsrm({
  baseUrl,
  puntos,
  region = 'europe',
  usarPrefijoRegion = true,
  overview = 'full',
  geometries = 'polyline',
  steps = false,
}) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
    throw new TypeError('baseUrl debe ser una cadena URL válida no vacía.');
  }

  const infoRegion = obtenerRegionOsrm(region);
  const coordenadas = formatearCoordenadasOsrm(puntos);
  const baseNormalizada = baseUrl.trim().replace(/\/+$/, '');
  const prefijo = usarPrefijoRegion ? infoRegion.prefijo : '';

  const params = new URLSearchParams({
    overview: String(overview),
    geometries: String(geometries),
    steps: String(Boolean(steps)),
  });

  return `${baseNormalizada}${prefijo}/route/v1/driving/${coordenadas}?${params.toString()}`;
}


/**
 * Ajusta la duración de una ruta OSRM (perfil turismo) al perfil real de camión pesado (> 3,5 t / 40 t)
 * utilizando las anotaciones segmento a segmento (`annotations.distance` y `annotations.duration`):
 * - Autovías/autopistas (> 90 km/h): tope comercial de camión 85 km/h (alineado con TortuosityEngine)
 * - Nacionales rápidas (75–90 km/h): perfil pesado (<= 80 km/h)
 * - Puertos, curvas y tramos urbanos (<= 75 km/h): conserva la velocidad reducida real del tramo (factor 0.94)
 *
 * @param {object} rutaOsrm - Objeto `routes[0]` devuelto por OSRM
 * @returns {{ duracionSegundos: number, velocidadMediaKmh: number, legsDuracionSeg: number[], modo: string }}
 */
export function ajustarDuracionCamionOsrm(rutaOsrm) {
  const distTotalM = Number(rutaOsrm?.distance || 0);
  const durBaseSeg = Number(rutaOsrm?.duration || 0);
  const legs = Array.isArray(rutaOsrm?.legs) ? rutaOsrm.legs : [];

  let tieneAnotaciones = false;
  let durTotalAjustada = 0;
  const legsDuracionSeg = [];

  for (const leg of legs) {
    const dists = leg?.annotation?.distance;
    const durs = leg?.annotation?.duration;
    if (Array.isArray(dists) && Array.isArray(durs) && dists.length > 0 && dists.length === durs.length) {
      tieneAnotaciones = true;
      let durLeg = 0;
      for (let i = 0; i < dists.length; i++) {
        const dM = Number(dists[i] || 0);
        const tS = Number(durs[i] || 0);
        if (dM <= 0) {
          durLeg += Math.max(0, tS);
          continue;
        }
        if (tS <= 0) {
          durLeg += dM / (85 / 3.6);
          continue;
        }
        const vOsrmKmh = (dM / tS) * 3.6;
        let vCamionKmh;
        if (vOsrmKmh > 90) {
          vCamionKmh = 85;
        } else if (vOsrmKmh > 75) {
          vCamionKmh = Math.min(80, vOsrmKmh * 0.9);
        } else {
          vCamionKmh = Math.max(10, vOsrmKmh * 0.94);
        }
        durLeg += dM / (vCamionKmh / 3.6);
      }
      const legRed = Math.round(durLeg);
      legsDuracionSeg.push(legRed);
      durTotalAjustada += legRed;
    } else {
      const legDistM = Number(leg?.distance || 0);
      const legDurS = Number(leg?.duration || 0);
      const legMinCamion = legDistM > 0 ? legDistM / (83 / 3.6) : legDurS;
      const legRed = Math.round(Math.max(legDurS, legMinCamion));
      legsDuracionSeg.push(legRed);
      durTotalAjustada += legRed;
    }
  }

  if (durTotalAjustada <= 0) {
    const minCamion = distTotalM > 0 ? distTotalM / (83 / 3.6) : durBaseSeg;
    durTotalAjustada = Math.round(Math.max(durBaseSeg, minCamion));
  }

  const velocidadMediaKmh =
    durTotalAjustada > 0 && distTotalM > 0
      ? Number(((distTotalM / 1000) / (durTotalAjustada / 3600)).toFixed(1))
      : 0;

  return {
    duracionSegundos: Math.round(durTotalAjustada),
    velocidadMediaKmh,
    legsDuracionSeg,
    modo: tieneAnotaciones ? 'SEGMENTO_A_SEGMENTO_CAMION' : 'TOPE_GLOBAL_CAMION',
  };
}
