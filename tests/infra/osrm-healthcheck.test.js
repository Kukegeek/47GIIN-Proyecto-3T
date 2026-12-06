import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SLA_LATENCIA_OSRM_MS,
  ESTADO_HEALTHCHECK,
  RUTA_TESTIGO_PENINSULAR,
  calcularEstadisticasLatencia,
  ejecutarHealthcheckOsrm,
  formatearInformeHealthcheck,
} from '../../src/rutas/osrm-healthcheck.js';
import { parsearArgumentosCli } from '../../scripts/healthcheck-osrm.js';

function crearFetchSimulado({
  secretoEsperado = 'secreto-ok',
  permitirBypass = false,
  healthzOk = true,
  latenciaSimuladaMs = 5,
  forzarErrorRuta = false,
} = {}) {
  return async (url, init = {}) => {
    const parsed = new URL(url);
    const headers = init.headers || {};

    if (parsed.pathname === '/healthz') {
      return new Response(healthzOk ? 'OK' : 'DOWN', { status: healthzOk ? 200 : 503 });
    }

    const secreto = headers['X-Origin-Secret'] ?? headers['x-origin-secret'] ?? '';
    if (!permitirBypass && secreto !== secretoEsperado) {
      return new Response(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (forzarErrorRuta) {
      return new Response('Bad Gateway', { status: 502 });
    }

    if (latenciaSimuladaMs > 0) {
      await new Promise((r) => setTimeout(r, latenciaSimuladaMs));
    }

    return new Response(
      JSON.stringify({
        code: 'Ok',
        routes: [
          {
            distance: 795420.5,
            duration: 28620.0,
            geometry: 'm~{fF~`~Fv@kAoBsCqD_TestPolyline',
            legs: [
              { distance: 401820.2, duration: 14510.0 },
              { distance: 393600.3, duration: 14110.0 },
            ],
          },
        ],
        waypoints: [
          { name: 'Murcia' },
          { name: 'Madrid' },
          { name: 'Bilbao' },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
}

describe('TTTRUCKS-46 Subtarea TTTRUCKS-49 - Script de Healthcheck y Monitorización del Endpoint OSRM Protegido', () => {
  describe('Cálculo estadístico de latencias', () => {
    it('calcularEstadisticasLatencia devuelve ceros para array vacío y calcula min, media, P50, P95 y max', () => {
      assert.deepEqual(calcularEstadisticasLatencia([]), {
        muestras: 0,
        minMs: 0,
        mediaMs: 0,
        p50Ms: 0,
        p95Ms: 0,
        maxMs: 0,
      });

      const stats = calcularEstadisticasLatencia([120, 80, 95, 210, 85]);
      assert.equal(stats.muestras, 5);
      assert.equal(stats.minMs, 80);
      assert.equal(stats.mediaMs, 118);
      assert.equal(stats.p50Ms, 95);
      assert.equal(stats.p95Ms, 210);
      assert.equal(stats.maxMs, 210);
    });
  });

  describe('Ciclo completo de Healthcheck y Monitorización (ejecutarHealthcheckOsrm)', () => {
    it('reporta HEALTHY cuando /healthz=200, anti-bypass=403 y las iteraciones OSRM pasan en < 1.000 ms', async () => {
      assert.equal(SLA_LATENCIA_OSRM_MS, 1000);
      assert.equal(RUTA_TESTIGO_PENINSULAR.length, 3);

      const informe = await ejecutarHealthcheckOsrm({
        baseUrl: 'https://routes.example.com',
        originSecret: 'secreto-ok',
        iteraciones: 3,
        fetchFn: crearFetchSimulado({ secretoEsperado: 'secreto-ok', latenciaSimuladaMs: 5 }),
      });

      assert.equal(informe.estadoGlobal, ESTADO_HEALTHCHECK.HEALTHY);
      assert.equal(informe.cumpleSla, true);
      assert.equal(informe.checks.healthz.ok, true);
      assert.equal(informe.checks.antiBypass403.ok, true);
      assert.equal(informe.checks.antiBypass403.status, 403);
      assert.equal(informe.checks.rutaProtegida.ok, true);
      assert.equal(informe.checks.rutaProtegida.disponibilidadPct, 100);
      assert.equal(informe.metricasLatencia.muestras, 3);
      assert.ok(informe.metricasLatencia.maxMs < 1000);
      assert.equal(informe.rutaMuestra.distanciaKm, 795.42);
      assert.equal(informe.rutaMuestra.tienePolilinea, true);

      const texto = formatearInformeHealthcheck(informe);
      assert.match(texto, /HEALTHY/);
      assert.match(texto, /795\.42 km/);
    });

    it('reporta DEGRADED si el gateway permite bypass sin X-Origin-Secret (falla sonda 403)', async () => {
      const informe = await ejecutarHealthcheckOsrm({
        baseUrl: 'https://routes.example.com',
        originSecret: 'secreto-ok',
        iteraciones: 1,
        fetchFn: crearFetchSimulado({ permitirBypass: true }),
      });

      assert.equal(informe.estadoGlobal, ESTADO_HEALTHCHECK.DEGRADED);
      assert.equal(informe.cumpleSla, false);
      assert.equal(informe.checks.antiBypass403.ok, false);
      assert.equal(informe.checks.antiBypass403.status, 200);
    });

    it('reporta DEGRADED si la latencia supera el umbral SLA configurado', async () => {
      const informe = await ejecutarHealthcheckOsrm({
        baseUrl: 'https://routes.example.com',
        originSecret: 'secreto-ok',
        iteraciones: 1,
        slaLatenciaMs: 10,
        fetchFn: crearFetchSimulado({ latenciaSimuladaMs: 30 }),
      });

      assert.equal(informe.estadoGlobal, ESTADO_HEALTHCHECK.DEGRADED);
      assert.equal(informe.checks.rutaProtegida.cumpleSlaLatencia, false);
    });

    it('reporta UNHEALTHY si /healthz cae o el motor OSRM devuelve error HTTP', async () => {
      const informeHealthzCaido = await ejecutarHealthcheckOsrm({
        baseUrl: 'https://routes.example.com',
        originSecret: 'secreto-ok',
        iteraciones: 1,
        fetchFn: crearFetchSimulado({ healthzOk: false }),
      });
      assert.equal(informeHealthzCaido.estadoGlobal, ESTADO_HEALTHCHECK.UNHEALTHY);
      assert.equal(informeHealthzCaido.checks.healthz.ok, false);

      const informeRutaCaida = await ejecutarHealthcheckOsrm({
        baseUrl: 'https://routes.example.com',
        originSecret: 'secreto-ok',
        iteraciones: 2,
        fetchFn: crearFetchSimulado({ forzarErrorRuta: true }),
      });
      assert.equal(informeRutaCaida.estadoGlobal, ESTADO_HEALTHCHECK.UNHEALTHY);
      assert.equal(informeRutaCaida.checks.rutaProtegida.ok, false);
      assert.equal(informeRutaCaida.checks.rutaProtegida.disponibilidadPct, 0);
      assert.equal(informeRutaCaida.checks.rutaProtegida.errores.length, 2);
    });
  });

  describe('Parser de argumentos CLI (scripts/healthcheck-osrm.js)', () => {
    it('prioriza flags CLI sobre variables de entorno y soporta --json', () => {
      const env = {
        OSRM_GATEWAY_URL: 'https://env.example.com',
        INTERNAL_ORIGIN_SECRET: 'env-secret',
        OSRM_REGION: 'europe',
      };

      const cfg = parsearArgumentosCli(
        ['--url', 'https://cli.example.com', '--secret', 'cli-secret', '--iterations', '5', '--sla-ms', '800', '--json'],
        env
      );

      assert.equal(cfg.baseUrl, 'https://cli.example.com');
      assert.equal(cfg.originSecret, 'cli-secret');
      assert.equal(cfg.region, 'europe');
      assert.equal(cfg.iteraciones, 5);
      assert.equal(cfg.slaLatenciaMs, 800);
      assert.equal(cfg.json, true);
    });
  });
});
