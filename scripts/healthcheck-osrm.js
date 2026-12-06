#!/usr/bin/env node
/**
 * Script CLI de Healthcheck y Monitorización del Endpoint OSRM Protegido
 * Componente: M01-Rutas | Tarea: TTTRUCKS-49 (Subtarea 3 de TTTRUCKS-46)
 *
 * Uso:
 *   OSRM_GATEWAY_URL="https://routes.example.com" INTERNAL_ORIGIN_SECRET="..." node scripts/healthcheck-osrm.js
 *   node scripts/healthcheck-osrm.js --url https://routes.example.com --secret "..." --iterations 5 --json
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  SLA_LATENCIA_OSRM_MS,
  ESTADO_HEALTHCHECK,
  ejecutarHealthcheckOsrm,
  formatearInformeHealthcheck,
} from '../src/rutas/osrm-healthcheck.js';

/**
 * Carga variables de un archivo `.env` local (si existe) sin sobrescribir las ya presentes en `env`.
 *
 * @param {string} rutaEnv - Ruta al archivo .env
 * @param {Record<string, string|undefined>} [env=process.env] - Objeto de entorno destino
 */
export function cargarEnvLocal(rutaEnv, env = process.env) {
  if (!fs.existsSync(rutaEnv)) return;
  const contenido = fs.readFileSync(rutaEnv, 'utf8');
  for (const lineaCruda of contenido.split(/\r?\n/)) {
    const linea = lineaCruda.trim();
    if (!linea || linea.startsWith('#')) continue;
    const eqIdx = linea.indexOf('=');
    if (eqIdx === -1) continue;
    const clave = linea.slice(0, eqIdx).trim();
    let valor = linea.slice(eqIdx + 1).trim();
    if (
      (valor.startsWith('"') && valor.endsWith('"')) ||
      (valor.startsWith("'") && valor.endsWith("'"))
    ) {
      valor = valor.slice(1, -1);
    }
    if (clave && env[clave] === undefined) {
      env[clave] = valor;
    }
  }
}

/**
 * Parsea argumentos CLI para el script de healthcheck.
 *
 * @param {string[]} argv - Argumentos (sin node ni script path)
 * @param {Record<string, string|undefined>} [env=process.env] - Variables de entorno
 * @returns {{
 *   baseUrl: string,
 *   originSecret: string,
 *   bearerToken: string,
 *   region: string,
 *   iteraciones: number,
 *   slaLatenciaMs: number,
 *   timeoutMs: number,
 *   json: boolean
 * }}
 */
export function parsearArgumentosCli(argv = [], env = process.env) {
  const opciones = {
    baseUrl: env.OSRM_GATEWAY_URL || '',
    originSecret: env.INTERNAL_ORIGIN_SECRET || env.OSRM_ORIGIN_SECRET || '',
    bearerToken: env.OSRM_BEARER_TOKEN || '',
    region: env.OSRM_REGION || 'europe',
    iteraciones: Number(env.OSRM_HEALTHCHECK_ITERATIONS || 3),
    slaLatenciaMs: Number(env.OSRM_SLA_MS || SLA_LATENCIA_OSRM_MS),
    timeoutMs: Number(env.OSRM_TIMEOUT_MS || 5000),
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      opciones.json = true;
    } else if (arg === '--url' && argv[i + 1]) {
      opciones.baseUrl = argv[++i];
    } else if (arg === '--secret' && argv[i + 1]) {
      opciones.originSecret = argv[++i];
    } else if (arg === '--bearer' && argv[i + 1]) {
      opciones.bearerToken = argv[++i];
    } else if (arg === '--region' && argv[i + 1]) {
      opciones.region = argv[++i];
    } else if (arg === '--iterations' && argv[i + 1]) {
      opciones.iteraciones = Number(argv[++i]);
    } else if (arg === '--sla-ms' && argv[i + 1]) {
      opciones.slaLatenciaMs = Number(argv[++i]);
    } else if (arg === '--timeout-ms' && argv[i + 1]) {
      opciones.timeoutMs = Number(argv[++i]);
    }
  }

  return opciones;
}

async function main() {
  cargarEnvLocal(path.resolve(process.cwd(), '.env'));
  const config = parsearArgumentosCli(process.argv.slice(2), process.env);

  if (!config.baseUrl) {
    console.error(
      'ERROR: Debe proporcionar OSRM_GATEWAY_URL (en entorno/.env) o el parámetro --url https://...'
    );
    process.exitCode = 2;
    return;
  }

  if (!config.originSecret && !config.bearerToken) {
    console.error(
      'ERROR: Debe proporcionar INTERNAL_ORIGIN_SECRET (o --secret) para validar el endpoint OSRM protegido.'
    );
    process.exitCode = 2;
    return;
  }

  const informe = await ejecutarHealthcheckOsrm({
    baseUrl: config.baseUrl,
    originSecret: config.originSecret,
    bearerToken: config.bearerToken,
    region: config.region,
    iteraciones: config.iteraciones,
    slaLatenciaMs: config.slaLatenciaMs,
    timeoutMs: config.timeoutMs,
  });

  if (config.json) {
    console.log(JSON.stringify(informe, null, 2));
  } else {
    console.log(formatearInformeHealthcheck(informe));
  }

  process.exitCode = informe.estadoGlobal === ESTADO_HEALTHCHECK.HEALTHY ? 0 : 1;
}

const esEjecucionDirecta =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (esEjecucionDirecta) {
  main().catch((err) => {
    console.error('Error inesperado ejecutando healthcheck OSRM:', err?.message || err);
    process.exitCode = 1;
  });
}
