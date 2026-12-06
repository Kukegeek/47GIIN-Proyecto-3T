/**
 * Motor de Healthcheck y Monitorización del Endpoint OSRM Protegido
 * Componente: M01-Rutas | Tarea: TTTRUCKS-49 (Subtarea 3 de TTTRUCKS-46)
 *
 * Verifica de forma integral:
 * 1. Disponibilidad del túnel Cloudflare Zero Trust + Nginx Gateway (`GET /healthz` -> 200 OK).
 * 2. Blindaje Anti-Bypass (`403 Forbidden` inmediato sin cabecera `X-Origin-Secret`).
 * 3. Cálculo vial real sobre corredor peninsular > 500 km (Murcia -> Madrid -> Bilbao)
 *    con cabecera válida, polilínea exacta y latencia sub-segundo (< 1.000 ms, RNF-02).
 */

import { OsrmGatewayClient, OsrmGatewayError, TIMEOUT_DEFECTO_MS } from './osrm-client.js';

/** Umbral máximo de latencia establecido por RNF-02 y criterio BDD de TTTRUCKS-46 (ms) */
export const SLA_LATENCIA_OSRM_MS = 1000;

/** Estados canónicos del informe de salud */
export const ESTADO_HEALTHCHECK = Object.freeze({
  HEALTHY: 'HEALTHY',
  DEGRADED: 'DEGRADED',
  UNHEALTHY: 'UNHEALTHY',
});

/** Corredor peninsular testigo (> 500 km): Murcia -> Madrid -> Bilbao */
export const RUTA_TESTIGO_PENINSULAR = Object.freeze([
  Object.freeze({ nombre: 'Murcia', lat: 37.99224, lon: -1.130654 }),
  Object.freeze({ nombre: 'Madrid', lat: 40.416775, lon: -3.70379 }),
  Object.freeze({ nombre: 'Bilbao', lat: 43.263013, lon: -2.934985 }),
]);

/**
 * Calcula estadísticas de latencia (mínima, media, P50, P95 y máxima) sobre muestras en ms.
 *
 * @param {number[]} muestrasMs - Lista de tiempos de respuesta en milisegundos
 * @returns {{ muestras: number, minMs: number, mediaMs: number, p50Ms: number, p95Ms: number, maxMs: number }}
 */
export function calcularEstadisticasLatencia(muestrasMs) {
  if (!Array.isArray(muestrasMs) || muestrasMs.length === 0) {
    return {
      muestras: 0,
      minMs: 0,
      mediaMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
    };
  }

  const ordenadas = [...muestrasMs].map(Number).sort((a, b) => a - b);
  const n = ordenadas.length;
  const suma = ordenadas.reduce((acc, val) => acc + val, 0);

  const percentil = (p) => {
    const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1));
    return Number(ordenadas[idx].toFixed(2));
  };

  return {
    muestras: n,
    minMs: Number(ordenadas[0].toFixed(2)),
    mediaMs: Number((suma / n).toFixed(2)),
    p50Ms: percentil(50),
    p95Ms: percentil(95),
    maxMs: Number(ordenadas[n - 1].toFixed(2)),
  };
}

/**
 * Ejecuta el ciclo completo de healthcheck y monitorización del endpoint OSRM protegido.
 *
 * @param {object} opciones
 * @param {string} opciones.baseUrl - URL HTTPS del túnel Cloudflare (ej. https://routes.example.com)
 * @param {string} [opciones.originSecret=''] - Secreto compartido X-Origin-Secret
 * @param {string} [opciones.bearerToken=''] - Token Bearer opcional para Edge Worker
 * @param {string} [opciones.region='europe'] - Región del grafo OSRM
 * @param {Array<object>} [opciones.puntos=RUTA_TESTIGO_PENINSULAR] - Puntos de la ruta de prueba
 * @param {number} [opciones.slaLatenciaMs=1000] - Umbral SLA en milisegundos
 * @param {number} [opciones.timeoutMs=5000] - Timeout HTTP por petición
 * @param {number} [opciones.iteraciones=3] - Número de consultas consecutivas para medir latencia
 * @param {typeof fetch} [opciones.fetchFn=globalThis.fetch] - Fetch inyectable para pruebas
 * @returns {Promise<object>} Informe estructurado de salud y métricas
 */
export async function ejecutarHealthcheckOsrm({
  baseUrl,
  originSecret = '',
  bearerToken = '',
  region = 'europe',
  puntos = RUTA_TESTIGO_PENINSULAR,
  slaLatenciaMs = SLA_LATENCIA_OSRM_MS,
  timeoutMs = TIMEOUT_DEFECTO_MS,
  iteraciones = 3,
  fetchFn = globalThis.fetch,
}) {
  const numIteraciones = Math.max(1, Math.trunc(Number(iteraciones) || 1));
  const timestampUtc = new Date().toISOString();

  const clienteSinSecreto = new OsrmGatewayClient({
    baseUrl,
    originSecret: '',
    bearerToken: '',
    region,
    timeoutMs,
    fetchFn,
  });

  const clienteProtegido = new OsrmGatewayClient({
    baseUrl,
    originSecret,
    bearerToken,
    region,
    timeoutMs,
    fetchFn,
  });

  // 1. Sonda /healthz (disponibilidad del túnel y Nginx Gateway)
  let checkHealthz;
  try {
    const resHealthz = await clienteSinSecreto.verificarSaludGateway();
    checkHealthz = {
      ok: resHealthz.ok,
      status: resHealthz.status,
      body: resHealthz.body,
      latenciaMs: resHealthz.latenciaMs,
      endpoint: resHealthz.endpoint,
    };
  } catch (error) {
    checkHealthz = {
      ok: false,
      status: error instanceof OsrmGatewayError ? error.status : 0,
      error: error?.message || String(error),
      latenciaMs: error instanceof OsrmGatewayError ? error.latenciaMs : 0,
    };
  }

  // 2. Sonda Anti-Bypass (petición sin X-Origin-Secret debe devolver 403 Forbidden)
  let checkAntiBypass403;
  try {
    await clienteSinSecreto.calcularRuta(puntos, { region, overview: 'false' });
    checkAntiBypass403 = {
      ok: false,
      status: 200,
      mensaje: 'ALERTA SEGURIDAD: el endpoint respondió 200 sin cabecera X-Origin-Secret.',
    };
  } catch (error) {
    const es403 = error instanceof OsrmGatewayError && error.status === 403;
    checkAntiBypass403 = {
      ok: es403,
      status: error instanceof OsrmGatewayError ? error.status : 0,
      latenciaMs: error instanceof OsrmGatewayError ? error.latenciaMs : 0,
      mensaje: es403
        ? 'Blindaje verificado: Nginx Gateway rechazó la petición sin secreto con 403 Forbidden.'
        : `Respuesta inesperada en sonda anti-bypass: ${error?.message || String(error)}`,
    };
  }

  // 3. Sondas de cálculo vial protegido (N iteraciones para métricas de latencia y disponibilidad)
  const muestrasLatenciaMs = [];
  const erroresRuta = [];
  let rutaMuestra = null;

  for (let i = 0; i < numIteraciones; i += 1) {
    try {
      const resultado = await clienteProtegido.calcularRuta(puntos, {
        region,
        overview: 'full',
        geometries: 'polyline',
        steps: false,
      });
      muestrasLatenciaMs.push(resultado.latenciaMs);
      if (!rutaMuestra) {
        rutaMuestra = {
          distanciaKm: resultado.distanciaKm,
          duracionMinutos: resultado.duracionMinutos,
          tienePolilinea: typeof resultado.geometria === 'string' && resultado.geometria.length > 0,
          longitudPolilinea: typeof resultado.geometria === 'string' ? resultado.geometria.length : 0,
          tramos: resultado.tramos.length,
          waypoints: resultado.waypoints.length,
        };
      }
    } catch (error) {
      erroresRuta.push({
        iteracion: i + 1,
        status: error instanceof OsrmGatewayError ? error.status : 0,
        code: error instanceof OsrmGatewayError ? error.code : 'ERROR',
        mensaje: error?.message || String(error),
      });
    }
  }

  const exitosas = muestrasLatenciaMs.length;
  const disponibilidadPct = Number(((exitosas / numIteraciones) * 100).toFixed(1));
  const metricasLatencia = calcularEstadisticasLatencia(muestrasLatenciaMs);
  const cumpleSlaLatencia = exitosas > 0 && metricasLatencia.maxMs < slaLatenciaMs;

  const checkRutaProtegida = {
    ok: exitosas === numIteraciones && Boolean(rutaMuestra?.tienePolilinea),
    iteraciones: numIteraciones,
    exitosas,
    fallidas: erroresRuta.length,
    disponibilidadPct,
    cumpleSlaLatencia,
    slaLatenciaMs,
    errores: erroresRuta,
  };

  let estadoGlobal = ESTADO_HEALTHCHECK.HEALTHY;
  if (!checkHealthz.ok || !checkRutaProtegida.ok) {
    estadoGlobal = ESTADO_HEALTHCHECK.UNHEALTHY;
  } else if (!checkAntiBypass403.ok || !cumpleSlaLatencia) {
    estadoGlobal = ESTADO_HEALTHCHECK.DEGRADED;
  }

  return {
    timestampUtc,
    baseUrl: clienteProtegido.baseUrl,
    region,
    estadoGlobal,
    cumpleSla: estadoGlobal === ESTADO_HEALTHCHECK.HEALTHY,
    checks: {
      healthz: checkHealthz,
      antiBypass403: checkAntiBypass403,
      rutaProtegida: checkRutaProtegida,
    },
    metricasLatencia,
    rutaMuestra,
  };
}

/**
 * Formatea un informe de healthcheck para salida legible por consola.
 *
 * @param {object} informe - Resultado devuelto por `ejecutarHealthcheckOsrm`
 * @returns {string} Resumen formateado
 */
export function formatearInformeHealthcheck(informe) {
  const icono = (ok) => (ok ? 'OK' : 'FAIL');
  const lineas = [
    '======================================================================',
    `  HEALTHCHECK & MONITORIZACIÓN OSRM VPS (TTTRUCKS-49)`,
    `  Fecha UTC : ${informe.timestampUtc}`,
    `  Endpoint  : ${informe.baseUrl} (región: ${informe.region})`,
    `  Estado    : ${informe.estadoGlobal}`,
    '----------------------------------------------------------------------',
    `  [1/3] Sonda /healthz        : ${icono(informe.checks.healthz.ok)} (HTTP ${informe.checks.healthz.status}, ${informe.checks.healthz.latenciaMs} ms)`,
    `  [2/3] Blindaje 403 Anti-Byp : ${icono(informe.checks.antiBypass403.ok)} (HTTP ${informe.checks.antiBypass403.status})`,
    `  [3/3] Ruta Protegida (>500k): ${icono(informe.checks.rutaProtegida.ok)} (${informe.checks.rutaProtegida.exitosas}/${informe.checks.rutaProtegida.iteraciones} OK, disponibilidad ${informe.checks.rutaProtegida.disponibilidadPct}%)`,
  ];

  if (informe.rutaMuestra) {
    lineas.push(
      `        Distancia / Duración  : ${informe.rutaMuestra.distanciaKm} km · ${informe.rutaMuestra.duracionMinutos} min · polilínea=${informe.rutaMuestra.longitudPolilinea} chars`
    );
  }

  if (informe.metricasLatencia.muestras > 0) {
    const m = informe.metricasLatencia;
    lineas.push(
      `        Latencia (ms)         : min=${m.minMs} | media=${m.mediaMs} | P50=${m.p50Ms} | P95=${m.p95Ms} | max=${m.maxMs} (SLA < ${informe.checks.rutaProtegida.slaLatenciaMs} ms)`
    );
  }

  if (informe.checks.rutaProtegida.errores.length > 0) {
    lineas.push(`        Errores detectados    : ${informe.checks.rutaProtegida.errores[0].mensaje}`);
  }

  lineas.push('======================================================================');
  return lineas.join('\n');
}
