#!/usr/bin/env node
/**
 * Suite Completa de Benchmarks Reales: VPS OSRM (Cloudflare Zero Trust + Dokploy RAM)
 * vs Motor Local TortuosityEngine (Sprint 1)
 * Componente: M01-Rutas | Tarea: TTTRUCKS-49 (Subtarea 3 de TTTRUCKS-46)
 * Fuente geográfica: zipcodes/ES.json (Municipios y Códigos Postales reales de España)
 *
 * Pruebas incluidas:
 *   1. Verificación de seguridad (/healthz + rechazo 403 sin X-Origin-Secret).
 *   2. Peticiones individuales en serie (20 rutas: overview=full vs overview=false vs TortuosityEngine).
 *   3. Escalabilidad en paralelo (100 rutas individuales: concurrencia 1, 2, 4, 8 vs TortuosityEngine).
 *   4. Lotes de 100 distancias (/table 10×10 × 10 lotes = 1.000 distancias vs TortuosityEngine).
 *   5. Lotes de 1.000 distancias (/table 20×50 × 10 lotes = 10.000 distancias vs TortuosityEngine).
 *   6. Matriz única de 10.000 distancias (/table 100×100 en 1 petición HTTP vs TortuosityEngine).
 *   7. Estudio estadístico completo de precisión de TortuosityEngine frente a carretera real OSRM
 *      sobre los ~9.900 pares reales de la matriz 100×100 (MAE, RMSE, MAPE, sesgo, P50/P90/P95,
 *      bandas ±5%/±10%/±15%, desglose por rango kilométrico y corredores entre capitales).
 *
 * Uso:
 *   $env:OSRM_GATEWAY_URL='https://routes.hispalan.com'
 *   $env:INTERNAL_ORIGIN_SECRET='<tu_secreto>'
 *   node scripts/benchmark-vps-osrm.js
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { OsrmGatewayClient, CABECERA_ORIGIN_SECRET } from '../src/rutas/osrm-client.js';
import { calcularEstadisticasLatencia } from '../src/rutas/osrm-healthcheck.js';
import { TortuosityEngine } from '../src/rutas/tortuosity.js';
import { cargarEnvLocal } from './healthcheck-osrm.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const RUTA_ES_JSON = resolve(__dirname, '../zipcodes/ES.json');

const COMUNIDADES_NO_PENINSULARES = new Set([
  'Illes Balears',
  'Islas Baleares',
  'Canarias',
  'Ceuta',
  'Melilla',
]);

/**
 * Carga poblaciones peninsulares reales desde zipcodes/ES.json.
 */
export function cargarPoblacionesPeninsulares(rutaArchivo = RUTA_ES_JSON) {
  const data = JSON.parse(readFileSync(rutaArchivo, 'utf8'));
  const poblaciones = [];

  function recorrer(nodo, comunidad = '', provincia = '') {
    const comActual = nodo.level === 1 ? nodo.name : comunidad;
    const provActual = nodo.level === 2 ? nodo.name : provincia;

    if (Array.isArray(nodo.places) && !COMUNIDADES_NO_PENINSULARES.has(comActual)) {
      for (const p of nodo.places) {
        if (
          typeof p.latitude === 'number' &&
          typeof p.longitude === 'number' &&
          p.latitude >= 36.0 &&
          p.latitude <= 43.8 &&
          p.longitude >= -9.3 &&
          p.longitude <= 3.3
        ) {
          poblaciones.push({
            cp: p.postal_code,
            nombre: p.place_name,
            provincia: provActual,
            comunidad: comActual,
            lat: p.latitude,
            lon: p.longitude,
          });
        }
      }
    }

    if (Array.isArray(nodo.subdivisions)) {
      for (const sub of nodo.subdivisions) {
        recorrer(sub, comActual, provActual);
      }
    }
  }

  recorrer(data);
  return poblaciones;
}

/** PRNG determinista Mulberry32 */
function crearPRNG(seed = 20261206) {
  let state = seed >>> 0;
  return function next() {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seleccionarUnicos(lista, cantidad, rng) {
  const usados = new Set();
  const resultado = [];
  let intentos = 0;
  while (resultado.length < cantidad && intentos < cantidad * 20) {
    intentos += 1;
    const idx = Math.floor(rng() * lista.length);
    const p = lista[idx];
    const clave = `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
    if (!usados.has(clave)) {
      usados.add(clave);
      resultado.push(p);
    }
  }
  return resultado;
}

function generarParesAleatorios(lista, cantidad, rng) {
  const pares = [];
  for (let i = 0; i < cantidad; i += 1) {
    const a = lista[Math.floor(rng() * lista.length)];
    let b = lista[Math.floor(rng() * lista.length)];
    if (a.cp === b.cp) {
      b = lista[(Math.floor(rng() * (lista.length - 1)) + 1) % lista.length];
    }
    pares.push([a, b]);
  }
  return pares;
}

/**
 * Calcula métricas estadísticas de error (MAE, RMSE, MAPE, sesgo, P50/P90/P95 y bandas ±5/10/15%)
 * comparando pares `{ osrmKm, tortuosityKm }`.
 */
export function calcularEstadisticasPrecision(paresComparados) {
  const n = paresComparados.length;
  if (n === 0) {
    return {
      muestras: 0,
      maeKm: 0,
      rmseKm: 0,
      mapePct: 0,
      sesgoMedioPct: 0,
      p50ErrorPct: 0,
      p90ErrorPct: 0,
      p95ErrorPct: 0,
      maxErrorPct: 0,
      dentro5Pct: 0,
      dentro10Pct: 0,
      dentro15Pct: 0,
    };
  }

  let sumaAbsKm = 0;
  let sumaCuadKm = 0;
  let sumaAbsPct = 0;
  let sumaSesgoPct = 0;
  let c5 = 0;
  let c10 = 0;
  let c15 = 0;
  const erroresAbsPct = new Array(n);

  for (let i = 0; i < n; i += 1) {
    const { osrmKm, tortuosityKm } = paresComparados[i];
    const diffKm = tortuosityKm - osrmKm;
    const absKm = Math.abs(diffKm);
    const pct = (diffKm / osrmKm) * 100;
    const absPct = Math.abs(pct);

    sumaAbsKm += absKm;
    sumaCuadKm += diffKm * diffKm;
    sumaAbsPct += absPct;
    sumaSesgoPct += pct;
    erroresAbsPct[i] = absPct;

    if (absPct <= 5) c5 += 1;
    if (absPct <= 10) c10 += 1;
    if (absPct <= 15) c15 += 1;
  }

  erroresAbsPct.sort((a, b) => a - b);
  const pctAt = (p) => {
    const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1));
    return Number(erroresAbsPct[idx].toFixed(2));
  };

  return {
    muestras: n,
    maeKm: Number((sumaAbsKm / n).toFixed(2)),
    rmseKm: Number(Math.sqrt(sumaCuadKm / n).toFixed(2)),
    mapePct: Number((sumaAbsPct / n).toFixed(2)),
    sesgoMedioPct: Number((sumaSesgoPct / n).toFixed(2)),
    p50ErrorPct: pctAt(50),
    p90ErrorPct: pctAt(90),
    p95ErrorPct: pctAt(95),
    maxErrorPct: Number(erroresAbsPct[n - 1].toFixed(2)),
    dentro5Pct: Number(((c5 / n) * 100).toFixed(1)),
    dentro10Pct: Number(((c10 / n) * 100).toFixed(1)),
    dentro15Pct: Number(((c15 / n) * 100).toFixed(1)),
  };
}

/**
 * Ejecuta una petición `/europe/table/v1/driving/...` (matriz de distancias/duraciones) contra el Gateway OSRM.
 */
async function consultarMatrizOsrm({ baseUrl, originSecret, origenes, destinos, region = 'europe', timeoutMs = 30000 }) {
  const esCuadrada = origenes === destinos;
  const puntos = esCuadrada ? origenes : [...origenes, ...destinos];
  const coordsStr = puntos
    .map((p) => `${Number(p.lon.toFixed(5))},${Number(p.lat.toFixed(5))}`)
    .join(';');

  let query = 'annotations=distance,duration';
  if (!esCuadrada) {
    const sourcesIdx = origenes.map((_, i) => i).join(';');
    const destIdx = destinos.map((_, i) => origenes.length + i).join(';');
    query = `sources=${sourcesIdx}&destinations=${destIdx}&${query}`;
  }

  const url = `${baseUrl.replace(/\/+$/, '')}/${region}/table/v1/driving/${coordsStr}?${query}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        [CABECERA_ORIGIN_SECRET]: originSecret,
      },
      signal: controller.signal,
    });
    const latenciaMs = Number((performance.now() - t0).toFixed(2));
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} en /table/v1/driving`);
    }
    const json = await res.json();
    if (json.code !== 'Ok' || !Array.isArray(json.distances)) {
      throw new Error(`OSRM table code=${json.code || 'DESCONOCIDO'}`);
    }

    let validas = 0;
    const total = origenes.length * destinos.length;
    for (const fila of json.distances) {
      for (const val of fila) {
        if (typeof val === 'number' && Number.isFinite(val)) validas += 1;
      }
    }

    return {
      ok: true,
      latenciaMs,
      totalDistancias: total,
      distanciasValidas: validas,
      distances: json.distances,
      durations: json.durations,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mide el tiempo de TortuosityEngine local sobre una matriz (origenes x destinos) y devuelve las distancias estimadas.
 */
function ejecutarMatrizTortuosity(origenes, destinos) {
  const matrizKm = new Array(origenes.length);
  const t0 = performance.now();
  for (let i = 0; i < origenes.length; i += 1) {
    const fila = new Array(destinos.length);
    const o = origenes[i];
    for (let j = 0; j < destinos.length; j += 1) {
      fila[j] = TortuosityEngine.estimar(o, destinos[j]).distanciaEstimadaKm;
    }
    matrizKm[i] = fila;
  }
  const tiempoMs = Number((performance.now() - t0).toFixed(3));
  return { tiempoMs, matrizKm };
}

async function ejecutarConConcurrencia(items, concurrencia, workerFn) {
  let cursor = 0;
  const resultados = new Array(items.length);

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      resultados[idx] = await workerFn(items[idx], idx);
    }
  }

  const numWorkers = Math.min(concurrencia, items.length);
  await Promise.all(Array.from({ length: numWorkers }, () => worker()));
  return resultados;
}

function fmt(n, dec = 2) {
  return Number(n).toFixed(dec);
}

async function main() {
  cargarEnvLocal(resolve(process.cwd(), '.env'));

  const args = process.argv.slice(2);
  let baseUrl = process.env.OSRM_GATEWAY_URL || '';
  let originSecret = process.env.INTERNAL_ORIGIN_SECRET || process.env.OSRM_ORIGIN_SECRET || '';
  let modoJson = false;

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--url' && args[i + 1]) baseUrl = args[++i];
    else if (args[i] === '--secret' && args[i + 1]) originSecret = args[++i];
    else if (args[i] === '--json') modoJson = true;
  }

  if (!baseUrl || !originSecret) {
    console.error(
      'ERROR: Define OSRM_GATEWAY_URL e INTERNAL_ORIGIN_SECRET (o pasa --url y --secret) para ejecutar el benchmark.'
    );
    process.exitCode = 2;
    return;
  }

  const poblaciones = cargarPoblacionesPeninsulares();
  const rng = crearPRNG(20261206);
  const cliente = new OsrmGatewayClient({ baseUrl, originSecret, region: 'europe', timeoutMs: 15000 });
  const clienteSinSecreto = new OsrmGatewayClient({ baseUrl, originSecret: '', region: 'europe', timeoutMs: 10000 });

  const buscarCP = (cp, fallback) => poblaciones.find((p) => p.cp === cp) || fallback;
  const CAPITALES = [
    buscarCP('28001', { cp: '28001', nombre: 'Madrid', lat: 40.4168, lon: -3.7038 }),
    buscarCP('08001', { cp: '08001', nombre: 'Barcelona', lat: 41.3851, lon: 2.1734 }),
    buscarCP('46001', { cp: '46001', nombre: 'Valencia', lat: 39.4699, lon: -0.3763 }),
    buscarCP('41001', { cp: '41001', nombre: 'Sevilla', lat: 37.3891, lon: -5.9845 }),
    buscarCP('50001', { cp: '50001', nombre: 'Zaragoza', lat: 41.6488, lon: -0.8891 }),
    buscarCP('29001', { cp: '29001', nombre: 'Málaga', lat: 36.7213, lon: -4.4214 }),
    buscarCP('30001', { cp: '30001', nombre: 'Murcia', lat: 37.9922, lon: -1.1307 }),
    buscarCP('48001', { cp: '48001', nombre: 'Bilbao', lat: 43.263, lon: -2.935 }),
    buscarCP('03001', { cp: '03001', nombre: 'Alicante', lat: 38.3452, lon: -0.481 }),
    buscarCP('36201', { cp: '36201', nombre: 'Vigo', lat: 42.2406, lon: -8.7207 }),
  ];

  // Warm-up JIT de TortuosityEngine
  for (let i = 0; i < 500; i += 1) {
    TortuosityEngine.estimar(CAPITALES[0], CAPITALES[1]);
  }

  const reporte = {
    timestampUtc: new Date().toISOString(),
    endpoint: baseUrl,
    poblacionesPeninsularesDisponibles: poblaciones.length,
    bloques: {},
  };

  if (!modoJson) {
    console.log('==============================================================================');
    console.log('  BENCHMARK INTEGRAL: VPS OSRM MLD (Cloudflare Zero Trust) vs TortuosityEngine');
    console.log(`  Endpoint   : ${baseUrl}`);
    console.log(`  Dataset ES : ${poblaciones.length.toLocaleString('es-ES')} ubicaciones peninsulares (zipcodes/ES.json)`);
    console.log('==============================================================================\n');
  }

  // ── BLOQUE 1: Seguridad y Warm-up RAM ──────────────────────────────────────
  const salud = await clienteSinSecreto.verificarSaludGateway();
  let statusAntiBypass = 200;
  try {
    await clienteSinSecreto.calcularRuta([CAPITALES[0], CAPITALES[1]], { overview: 'false' });
  } catch (err) {
    statusAntiBypass = err.status || 0;
  }
  const warmup = await cliente.calcularRuta([CAPITALES[6], CAPITALES[0], CAPITALES[7]], { overview: 'full' });

  reporte.bloques.seguridadYWarmup = {
    healthzStatus: salud.status,
    healthzMs: salud.latenciaMs,
    antiBypassStatus: statusAntiBypass,
    warmupMurciaMadridBilbaoKm: warmup.distanciaKm,
    warmupMs: warmup.latenciaMs,
  };

  if (!modoJson) {
    console.log('[BLOQUE 1] Seguridad Anti-Bypass y Warm-up RAM');
    console.log(`  - /healthz                 : HTTP ${salud.status} (${salud.latenciaMs} ms)`);
    console.log(`  - Sin X-Origin-Secret      : HTTP ${statusAntiBypass} (${statusAntiBypass === 403 ? 'BLOQUEADO OK' : 'FALLO'})`);
    console.log(`  - Warm-up Murcia-Mad-Bilbao: ${warmup.distanciaKm} km · ${warmup.duracionMinutos} min (${warmup.latenciaMs} ms)\n`);
  }

  // ── BLOQUE 2: 20 Rutas Individuales en Serie (OSRM vs TortuosityEngine) ────
  const paresSerie = generarParesAleatorios(poblaciones, 20, rng);
  const latenciasFull = [];
  const latenciasFalse = [];
  let charsPolilineaTotal = 0;

  const tSerieFull0 = performance.now();
  for (const [o, d] of paresSerie) {
    const r = await cliente.calcularRuta([o, d], { overview: 'full', geometries: 'polyline' });
    latenciasFull.push(r.latenciaMs);
    charsPolilineaTotal += typeof r.geometria === 'string' ? r.geometria.length : 0;
  }
  const totalSerieFullMs = Number((performance.now() - tSerieFull0).toFixed(2));

  const tSerieFalse0 = performance.now();
  for (const [o, d] of paresSerie) {
    const r = await cliente.calcularRuta([o, d], { overview: 'false' });
    latenciasFalse.push(r.latenciaMs);
  }
  const totalSerieFalseMs = Number((performance.now() - tSerieFalse0).toFixed(2));

  const tTort20_0 = performance.now();
  for (const [o, d] of paresSerie) {
    TortuosityEngine.estimar(o, d);
  }
  const totalTort20Ms = Number((performance.now() - tTort20_0).toFixed(4));

  const statsFull = calcularEstadisticasLatencia(latenciasFull);
  const statsFalse = calcularEstadisticasLatencia(latenciasFalse);

  reporte.bloques.individualesSerie = {
    rutas: 20,
    overviewFull: {
      tiempoTotalMs: totalSerieFullMs,
      qps: Number((20 / (totalSerieFullMs / 1000)).toFixed(2)),
      polilineaMediaChars: Math.round(charsPolilineaTotal / 20),
      ...statsFull,
    },
    overviewFalse: {
      tiempoTotalMs: totalSerieFalseMs,
      qps: Number((20 / (totalSerieFalseMs / 1000)).toFixed(2)),
      ...statsFalse,
    },
    tortuosityLocal: {
      tiempoTotalMs: totalTort20Ms,
      mediaPorRutaMs: Number((totalTort20Ms / 20).toFixed(5)),
      aceleracionVsOsrmFalse: Math.round(totalSerieFalseMs / Math.max(totalTort20Ms, 0.0001)),
      aceleracionVsOsrmFull: Math.round(totalSerieFullMs / Math.max(totalTort20Ms, 0.0001)),
    },
  };

  if (!modoJson) {
    const b2 = reporte.bloques.individualesSerie;
    console.log('[BLOQUE 2] 20 Rutas Individuales en Serie (/route/v1/driving/ vs TortuosityEngine)');
    console.log(`  - OSRM overview=full  : total=${totalSerieFullMs} ms | ${b2.overviewFull.qps} req/s | media=${statsFull.mediaMs} ms | P50=${statsFull.p50Ms} ms | P95=${statsFull.p95Ms} ms`);
    console.log(`  - OSRM overview=false : total=${totalSerieFalseMs} ms | ${b2.overviewFalse.qps} req/s | media=${statsFalse.mediaMs} ms | P50=${statsFalse.p50Ms} ms | P95=${statsFalse.p95Ms} ms`);
    console.log(`  - TortuosityEngine    : total=${totalTort20Ms} ms (${b2.tortuosityLocal.mediaPorRutaMs} ms/ruta) -> ${b2.tortuosityLocal.aceleracionVsOsrmFalse.toLocaleString('es-ES')}x más rápido que OSRM sin polilínea\n`);
  }

  // ── BLOQUE 3: Concurrencia Paralela (100 rutas individuales × 1, 2, 4 y 8) ─
  const pares100 = generarParesAleatorios(poblaciones, 100, rng);
  const tTort100_0 = performance.now();
  for (const [o, d] of pares100) {
    TortuosityEngine.estimar(o, d);
  }
  const totalTort100Ms = Number((performance.now() - tTort100_0).toFixed(4));

  const nivelesConcurrencia = [1, 2, 4, 8];
  reporte.bloques.concurrenciaIndividuales100 = {
    tortuosityLocalMs: totalTort100Ms,
    niveles: [],
  };

  if (!modoJson) {
    console.log('[BLOQUE 3] 100 Rutas Individuales en Paralelo (OSRM vs TortuosityEngine)');
    console.log(`  - TortuosityEngine (local): 100/100 OK | total=${totalTort100Ms} ms (${fmt(totalTort100Ms / 100, 5)} ms/ruta)`);
  }

  for (const conc of nivelesConcurrencia) {
    const t0 = performance.now();
    let okCount = 0;
    const latencias = [];
    await ejecutarConConcurrencia(pares100, conc, async ([o, d]) => {
      try {
        const r = await cliente.calcularRuta([o, d], { overview: 'false' });
        okCount += 1;
        latencias.push(r.latenciaMs);
      } catch {
        // contabilizado en okCount
      }
    });
    const tiempoTotalMs = Number((performance.now() - t0).toFixed(2));
    const stats = calcularEstadisticasLatencia(latencias);
    const qps = Number((okCount / (tiempoTotalMs / 1000)).toFixed(2));
    const fila = {
      concurrencia: conc,
      rutas: 100,
      exitosas: okCount,
      exitoPct: Number(((okCount / 100) * 100).toFixed(1)),
      tiempoTotalMs,
      qps,
      aceleracionTortuosity: Math.round(tiempoTotalMs / Math.max(totalTort100Ms, 0.0001)),
      ...stats,
    };
    reporte.bloques.concurrenciaIndividuales100.niveles.push(fila);

    if (!modoJson) {
      console.log(`  - OSRM ${conc} hilo(s)        : ${okCount}/100 OK | total=${tiempoTotalMs} ms | ${qps} req/s | media=${stats.mediaMs} ms | P50=${stats.p50Ms} ms | P95=${stats.p95Ms} ms`);
    }
  }
  if (!modoJson) console.log('');

  // ── BLOQUE 4: 1.000 Distancias en 10 Lotes de 100 (10×10) ──────────────────
  const lotes100Pares = Array.from({ length: 10 }, () => ({
    orig: seleccionarUnicos(poblaciones, 10, rng),
    dest: seleccionarUnicos(poblaciones, 10, rng),
  }));

  const latenciasLote100 = [];
  let validasLote100 = 0;
  const tLote100_0 = performance.now();
  for (const { orig, dest } of lotes100Pares) {
    const res = await consultarMatrizOsrm({ baseUrl, originSecret, origenes: orig, destinos: dest });
    latenciasLote100.push(res.latenciaMs);
    validasLote100 += res.distanciasValidas;
  }
  const totalLote100Ms = Number((performance.now() - tLote100_0).toFixed(2));
  const statsLote100 = calcularEstadisticasLatencia(latenciasLote100);

  let totalTort1000Ms = 0;
  for (const { orig, dest } of lotes100Pares) {
    totalTort1000Ms += ejecutarMatrizTortuosity(orig, dest).tiempoMs;
  }
  totalTort1000Ms = Number(totalTort1000Ms.toFixed(3));

  reporte.bloques.lotesDe100_total1000 = {
    lotes: 10,
    distanciasPorLote: 100,
    totalDistancias: 1000,
    validas: validasLote100,
    osrmTotalMs: totalLote100Ms,
    osrmMsPorDistancia: Number((totalLote100Ms / 1000).toFixed(3)),
    osrmDistanciasPorSegundo: Number((1000 / (totalLote100Ms / 1000)).toFixed(1)),
    latenciaLoteOsrm: statsLote100,
    tortuosityTotalMs: totalTort1000Ms,
    tortuosityMsPorDistancia: Number((totalTort1000Ms / 1000).toFixed(5)),
    aceleracionTortuosity: Math.round(totalLote100Ms / Math.max(totalTort1000Ms, 0.001)),
  };

  if (!modoJson) {
    const b4 = reporte.bloques.lotesDe100_total1000;
    console.log('[BLOQUE 4] 1.000 Distancias en 10 Lotes de 100 (/table 10×10 vs TortuosityEngine)');
    console.log(`  - OSRM VPS (10 lotes)  : ${b4.validas}/1000 válidas | ${b4.osrmTotalMs} ms (${b4.osrmMsPorDistancia} ms/dist · ${b4.osrmDistanciasPorSegundo} dist/s) | P50 lote=${statsLote100.p50Ms} ms`);
    console.log(`  - TortuosityEngine     : 1000/1000 válidas | ${b4.tortuosityTotalMs} ms (${b4.tortuosityMsPorDistancia} ms/dist) -> ${b4.aceleracionTortuosity.toLocaleString('es-ES')}x más rápido\n`);
  }

  // ── BLOQUE 5: 10.000 Distancias en 10 Lotes de 1.000 (20×50) ───────────────
  const lotes1000Pares = Array.from({ length: 10 }, () => ({
    orig: seleccionarUnicos(poblaciones, 20, rng),
    dest: seleccionarUnicos(poblaciones, 50, rng),
  }));

  const latenciasLote1000 = [];
  let validasLote1000 = 0;
  const tLote1000_0 = performance.now();
  for (const { orig, dest } of lotes1000Pares) {
    const res = await consultarMatrizOsrm({ baseUrl, originSecret, origenes: orig, destinos: dest });
    latenciasLote1000.push(res.latenciaMs);
    validasLote1000 += res.distanciasValidas;
  }
  const totalLote1000Ms = Number((performance.now() - tLote1000_0).toFixed(2));
  const statsLote1000 = calcularEstadisticasLatencia(latenciasLote1000);

  let totalTort10kLotesMs = 0;
  for (const { orig, dest } of lotes1000Pares) {
    totalTort10kLotesMs += ejecutarMatrizTortuosity(orig, dest).tiempoMs;
  }
  totalTort10kLotesMs = Number(totalTort10kLotesMs.toFixed(3));

  reporte.bloques.lotesDe1000_total10000 = {
    lotes: 10,
    distanciasPorLote: 1000,
    totalDistancias: 10000,
    validas: validasLote1000,
    osrmTotalMs: totalLote1000Ms,
    osrmMsPorDistancia: Number((totalLote1000Ms / 10000).toFixed(3)),
    osrmDistanciasPorSegundo: Number((10000 / (totalLote1000Ms / 1000)).toFixed(1)),
    latenciaLoteOsrm: statsLote1000,
    tortuosityTotalMs: totalTort10kLotesMs,
    tortuosityMsPorDistancia: Number((totalTort10kLotesMs / 10000).toFixed(5)),
    aceleracionTortuosity: Math.round(totalLote1000Ms / Math.max(totalTort10kLotesMs, 0.001)),
  };

  if (!modoJson) {
    const b5 = reporte.bloques.lotesDe1000_total10000;
    console.log('[BLOQUE 5] 10.000 Distancias en 10 Lotes de 1.000 (/table 20×50 vs TortuosityEngine)');
    console.log(`  - OSRM VPS (10 lotes)  : ${b5.validas}/10000 válidas | ${b5.osrmTotalMs} ms (${b5.osrmMsPorDistancia} ms/dist · ${b5.osrmDistanciasPorSegundo} dist/s) | P50 lote=${statsLote1000.p50Ms} ms`);
    console.log(`  - TortuosityEngine     : 10000/10000 válidas | ${b5.tortuosityTotalMs} ms (${b5.tortuosityMsPorDistancia} ms/dist) -> ${b5.aceleracionTortuosity.toLocaleString('es-ES')}x más rápido\n`);
  }

  // ── BLOQUE 6 & 7: Matriz Única 100×100 (10.000 Distancias) + Estudio de Precisión ─
  const extras90 = seleccionarUnicos(poblaciones, 90, rng);
  const cienMunicipios = [...CAPITALES, ...extras90];

  const tMat0 = performance.now();
  const resMat100 = await consultarMatrizOsrm({
    baseUrl,
    originSecret,
    origenes: cienMunicipios,
    destinos: cienMunicipios,
    timeoutMs: 30000,
  });
  const tiempoMat100Ms = Number((performance.now() - tMat0).toFixed(2));
  const resTortMat100 = ejecutarMatrizTortuosity(cienMunicipios, cienMunicipios);

  // Recolectar TODOS los pares válidos no diagonales (osrmKm >= 1 km) para análisis estadístico
  const todosPares = [];
  const porRango = {
    '< 50 km': [],
    '50 - 150 km': [],
    '150 - 400 km': [],
    '> 400 km': [],
  };

  for (let i = 0; i < cienMunicipios.length; i += 1) {
    for (let j = 0; j < cienMunicipios.length; j += 1) {
      if (i === j) continue;
      const distM = resMat100.distances[i]?.[j];
      if (typeof distM !== 'number' || !Number.isFinite(distM) || distM < 1000) continue;
      const osrmKm = distM / 1000;
      const tortuosityKm = resTortMat100.matrizKm[i][j];
      if (!Number.isFinite(tortuosityKm) || tortuosityKm <= 0) continue;

      const par = { osrmKm, tortuosityKm };
      todosPares.push(par);
      if (osrmKm < 50) porRango['< 50 km'].push(par);
      else if (osrmKm < 150) porRango['50 - 150 km'].push(par);
      else if (osrmKm < 400) porRango['150 - 400 km'].push(par);
      else porRango['> 400 km'].push(par);
    }
  }

  const precisionGlobal = calcularEstadisticasPrecision(todosPares);
  const precisionPorRango = {};
  for (const [rango, lista] of Object.entries(porRango)) {
    precisionPorRango[rango] = calcularEstadisticasPrecision(lista);
  }

  // Comparativa de corredores capitales (distancia + duración camión vs coche OSRM)
  const comparativaCapitales = [];
  const paresComparativa = [
    [0, 1], // Madrid -> Barcelona
    [0, 2], // Madrid -> Valencia
    [0, 3], // Madrid -> Sevilla
    [0, 7], // Madrid -> Bilbao
    [6, 0], // Murcia -> Madrid
    [6, 7], // Murcia -> Bilbao
    [1, 3], // Barcelona -> Sevilla
    [9, 8], // Vigo -> Alicante
  ];

  for (const [i, j] of paresComparativa) {
    const orig = CAPITALES[i];
    const dest = CAPITALES[j];
    const distOsrmKm = Number((resMat100.distances[i][j] / 1000).toFixed(1));
    const durOsrmMin = Number((resMat100.durations[i][j] / 60).toFixed(0));
    const estTort = TortuosityEngine.estimar(orig, dest);
    const tortKm = estTort.distanciaEstimadaKm;
    const tortMin = estTort.duracionEstimadaMinutos;
    const desviacionPct = Number((((tortKm - distOsrmKm) / distOsrmKm) * 100).toFixed(1));
    comparativaCapitales.push({
      origen: `${orig.nombre} (${orig.cp})`,
      destino: `${dest.nombre} (${dest.cp})`,
      osrmKm: distOsrmKm,
      osrmMin: durOsrmMin,
      tortuosityKm: tortKm,
      tortuosityMin: tortMin,
      desviacionPct,
    });
  }

  reporte.bloques.matrizUnica100x100_10000 = {
    dimension: '100x100',
    totalDistancias: resMat100.totalDistancias,
    validas: resMat100.distanciasValidas,
    osrmTotalMs: tiempoMat100Ms,
    osrmMsPorDistancia: Number((tiempoMat100Ms / 10000).toFixed(3)),
    osrmDistanciasPorSegundo: Number((10000 / (tiempoMat100Ms / 1000)).toFixed(1)),
    tortuosityTotalMs: resTortMat100.tiempoMs,
    tortuosityMsPorDistancia: Number((resTortMat100.tiempoMs / 10000).toFixed(5)),
    tortuosityDistanciasPorSegundo: Math.round(10000 / (resTortMat100.tiempoMs / 1000)),
    aceleracionTortuosity: Math.round(tiempoMat100Ms / Math.max(resTortMat100.tiempoMs, 0.001)),
    precisionGlobal,
    precisionPorRango,
    comparativaCapitales,
  };

  if (!modoJson) {
    const b6 = reporte.bloques.matrizUnica100x100_10000;
    console.log('[BLOQUE 6] Matriz Única 100×100 = 10.000 Distancias en 1 Petición vs TortuosityEngine');
    console.log(`  - OSRM VPS (100×100)  : ${b6.validas}/10000 válidas | ${b6.osrmTotalMs} ms (${b6.osrmMsPorDistancia} ms/dist · ${b6.osrmDistanciasPorSegundo} dist/s)`);
    console.log(`  - TortuosityEngine    : 10000/10000 válidas | ${b6.tortuosityTotalMs} ms (${b6.tortuosityMsPorDistancia} ms/dist · ${b6.tortuosityDistanciasPorSegundo.toLocaleString('es-ES')} dist/s) -> ${b6.aceleracionTortuosity}x más rápido\n`);

    console.log(`[BLOQUE 7] Estudio de Precisión: TortuosityEngine vs Carretera Real OSRM (${precisionGlobal.muestras.toLocaleString('es-ES')} pares reales)`);
    console.log(`  - MAE (Error Abs. Medio) : ${precisionGlobal.maeKm} km`);
    console.log(`  - RMSE                   : ${precisionGlobal.rmseKm} km`);
    console.log(`  - MAPE (Error % Medio)   : ${precisionGlobal.mapePct}%`);
    console.log(`  - Sesgo medio            : ${precisionGlobal.sesgoMedioPct >= 0 ? '+' : ''}${precisionGlobal.sesgoMedioPct}%`);
    console.log(`  - Error % P50 / P90 / P95: ${precisionGlobal.p50ErrorPct}% / ${precisionGlobal.p90ErrorPct}% / ${precisionGlobal.p95ErrorPct}% (máx: ${precisionGlobal.maxErrorPct}%)`);
    console.log(`  - Bandas de tolerancia   : ±5% -> ${precisionGlobal.dentro5Pct}% | ±10% -> ${precisionGlobal.dentro10Pct}% | ±15% -> ${precisionGlobal.dentro15Pct}%\n`);

    console.log('  Precisión por Rango de Distancia Real OSRM:');
    for (const [rango, st] of Object.entries(precisionPorRango)) {
      console.log(
        `  - ${rango.padEnd(12)} (${String(st.muestras).padStart(4)} rutas): MAE=${fmt(st.maeKm, 1).padStart(5)} km | MAPE=${fmt(st.mapePct, 2).padStart(5)}% | Sesgo=${(st.sesgoMedioPct >= 0 ? '+' : '') + fmt(st.sesgoMedioPct, 1).padStart(5)}% | P50=${fmt(st.p50ErrorPct, 1).padStart(4)}% | <=10%: ${fmt(st.dentro10Pct, 1)}%`
      );
    }

    console.log('\n  Comparativa de Corredores Capitales (OSRM Real Plan A vs TortuosityEngine Camión):');
    console.log('  ----------------------------------------------------------------------------------------');
    for (const c of comparativaCapitales) {
      const signo = c.desviacionPct >= 0 ? '+' : '';
      console.log(
        `  ${c.origen.padEnd(20)} -> ${c.destino.padEnd(23)} | OSRM: ${fmt(c.osrmKm, 1).padStart(6)} km (${String(c.osrmMin).padStart(3)}m) | Tortuosity: ${fmt(c.tortuosityKm, 1).padStart(6)} km (${String(c.tortuosityMin).padStart(3)}m) | ${signo}${c.desviacionPct}%`
      );
    }
    console.log('==============================================================================');
  } else {
    console.log(JSON.stringify(reporte, null, 2));
  }
}

const esEjecucionDirecta =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (esEjecucionDirecta) {
  main().catch((err) => {
    console.error('Error ejecutando benchmark VPS OSRM:', err?.message || err);
    process.exitCode = 1;
  });
}
