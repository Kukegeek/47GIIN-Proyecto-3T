import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CABECERA_ORIGIN_SECRET,
  RUTA_HEALTHZ_GATEWAY,
  OsrmGatewayError,
  OsrmGatewayClient,
  validarUrlGateway,
  crearCabecerasOsrm,
  consultarRutaOsrm,
} from '../../src/rutas/osrm-client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const INFRA_DIR = path.join(ROOT_DIR, 'infra', 'vps-osrm');

/**
 * Simulador del Nginx Gateway (`default.conf.template`) que replica:
 * - `/healthz` -> 200 OK sin cabecera secreta
 * - Rutas OSRM sin `X-Origin-Secret` válido -> 403 Forbidden inmediato
 * - Rutas OSRM con `X-Origin-Secret` válido -> 200 OK con polilínea, distancia y duración
 */
function crearMockNginxGateway({ secretoEsperado, retrasoMs = 5 }) {
  return async (url, init = {}) => {
    const parsed = new URL(url);
    const headers = init.headers || {};

    if (parsed.pathname === '/healthz') {
      return new Response('OK', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    const secretoRecibido =
      headers['X-Origin-Secret'] ?? headers['x-origin-secret'] ?? '';

    if (secretoRecibido !== secretoEsperado) {
      return new Response(
        JSON.stringify({ error: 'Forbidden - Cabecera X-Origin-Secret invalida o ausente' }),
        {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    if (retrasoMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retrasoMs));
    }

    // Respuesta realista OSRM para corredor peninsular Murcia -> Madrid -> Bilbao (~795 km)
    return new Response(
      JSON.stringify({
        code: 'Ok',
        routes: [
          {
            distance: 795420.5,
            duration: 28620.0,
            geometry: 'm~{fF~`~Fv@kAoBsCqD',
            legs: [
              { distance: 401820.2, duration: 14510.0 },
              { distance: 393600.3, duration: 14110.0 },
            ],
          },
        ],
        waypoints: [
          { name: 'A-30', location: [-1.130654, 37.99224] },
          { name: 'M-30', location: [-3.70379, 40.416775] },
          { name: 'A-8', location: [-2.934985, 43.263013] },
        ],
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  };
}

describe('TTTRUCKS-46 Subtarea TTTRUCKS-48 - Túnel Cloudflare Zero Trust y Validación X-Origin-Secret en Nginx Gateway', () => {
  const MURCIA = { lat: 37.99224, lon: -1.130654 };
  const MADRID = { lat: 40.416775, lon: -3.70379 };
  const BILBAO = { lat: 43.263013, lon: -2.934985 };

  describe('Contratos de seguridad en infra/vps-osrm/', () => {
    it('default.conf.template valida $http_x_origin_secret en los 7 continentes y /route/v1/, bloquea / con 403 y expone /healthz', () => {
      const nginxPath = path.join(INFRA_DIR, 'nginx', 'templates', 'default.conf.template');
      assert.ok(fs.existsSync(nginxPath), 'Falta plantilla Nginx default.conf.template');
      const tpl = fs.readFileSync(nginxPath, 'utf8');

      assert.match(tpl, /location = \/healthz/);
      assert.match(tpl, /return 200 'OK';/);
      assert.match(tpl, /location \/\s*\{[\s\S]*?return 403/);
      assert.match(tpl, /keepalive 32;/);

      const prefijosProtegidos = ['/europe/', '/na/', '/asia/', '/sa/', '/af/', '/oc/', '/ca/', '/route/v1/'];
      for (const prefijo of prefijosProtegidos) {
        const regexBloque = new RegExp(
          `location ${prefijo.replace(/\//g, '\\/')} \\{[\\s\\S]*?if \\(\\$http_x_origin_secret != "\\$\\{ORIGIN_SECRET\\}"\\)[\\s\\S]*?return 403`
        );
        assert.match(tpl, regexBloque, `La ruta ${prefijo} debe exigir X-Origin-Secret y devolver 403`);
      }
    });

    it('docker-compose.dokploy.yml integra osrm-gateway (Nginx) y osrm-cloudflared (Tunnel) en osrm-net sin puertos públicos ni secretos fijos', () => {
      const compose = fs.readFileSync(path.join(INFRA_DIR, 'docker-compose.dokploy.yml'), 'utf8');

      assert.ok(compose.includes('container_name: osrm-gateway'));
      assert.ok(compose.includes('image: nginx:alpine'));
      assert.ok(compose.includes('ORIGIN_SECRET=${INTERNAL_ORIGIN_SECRET'));
      assert.ok(compose.includes('/opt/osrm/nginx/templates:/etc/nginx/templates:ro'));

      assert.ok(compose.includes('container_name: osrm-cloudflared'));
      assert.ok(compose.includes('image: cloudflare/cloudflared:latest'));
      assert.ok(compose.includes('command: tunnel --no-autoupdate run'));
      assert.ok(compose.includes('TUNNEL_TOKEN=${TUNNEL_TOKEN'));

      assert.doesNotMatch(compose, /^\s+ports:\s*$/m, 'Cero puertos públicos en el host VPS');
      assert.doesNotMatch(compose, /zentinell_osrm_secret_2026/, 'No debe hardcodear secretos reales en el compose');
    });

    it('existen cloudflared-tunnel.config.example.yml y update-nginx-security.sh sin credenciales embebidas', () => {
      const tunnelCfg = fs.readFileSync(
        path.join(INFRA_DIR, 'cloudflared-tunnel.config.example.yml'),
        'utf8'
      );
      const updateScript = fs.readFileSync(
        path.join(INFRA_DIR, 'update-nginx-security.sh'),
        'utf8'
      );

      assert.match(tunnelCfg, /protocol:\s*quic/);
      assert.match(tunnelCfg, /service:\s*"http:\/\/osrm-gateway:80"/);
      assert.match(tunnelCfg, /http_status:404/);

      assert.match(updateScript, /default\.conf\.template/);
      assert.match(updateScript, /docker restart osrm-gateway/);
      assert.match(updateScript, /nginx -t/);
      assert.doesNotMatch(updateScript, /SSHPASS=/i);
      assert.doesNotMatch(updateScript, /157\.173\.115\.113/);
    });
  });

  describe('Cliente protegido src/rutas/osrm-client.js (Anti-Bypass 403 y Cálculo Sub-Segundo)', () => {
    it('validarUrlGateway exige HTTPS en orígenes remotos y permite HTTP solo en localhost/127.0.0.1', () => {
      assert.equal(validarUrlGateway('https://routes.example.com/'), 'https://routes.example.com');
      assert.equal(validarUrlGateway('http://127.0.0.1:5000/'), 'http://127.0.0.1:5000');
      assert.equal(validarUrlGateway('http://localhost:8080'), 'http://localhost:8080');

      assert.throws(() => validarUrlGateway('http://routes.example.com'), RangeError);
      assert.throws(() => validarUrlGateway(''), TypeError);
      assert.throws(() => validarUrlGateway('no-es-url'), TypeError);
    });

    it('crearCabecerasOsrm inyecta X-Origin-Secret y Bearer Token solo cuando tienen valor', () => {
      assert.equal(CABECERA_ORIGIN_SECRET, 'X-Origin-Secret');
      assert.equal(RUTA_HEALTHZ_GATEWAY, '/healthz');

      const h1 = crearCabecerasOsrm({ originSecret: 'sec-test-123' });
      assert.equal(h1['X-Origin-Secret'], 'sec-test-123');
      assert.equal(h1.Authorization, undefined);

      const h2 = crearCabecerasOsrm({ originSecret: 'sec-test-123', bearerToken: 'jwt.abc.xyz' });
      assert.equal(h2['X-Origin-Secret'], 'sec-test-123');
      assert.equal(h2.Authorization, 'Bearer jwt.abc.xyz');

      const h3 = crearCabecerasOsrm();
      assert.equal(h3['X-Origin-Secret'], undefined);
    });

    it('Escenario BDD Anti-Bypass: rechaza con 403 Forbidden cualquier petición sin X-Origin-Secret o con secreto inválido', async () => {
      const fetchMock = crearMockNginxGateway({ secretoEsperado: 'secreto-valido-3t' });

      const clienteSinSecreto = new OsrmGatewayClient({
        baseUrl: 'https://routes.example.com',
        fetchFn: fetchMock,
      });

      await assert.rejects(
        () => clienteSinSecreto.calcularRuta([MURCIA, MADRID, BILBAO]),
        (err) => {
          assert.ok(err instanceof OsrmGatewayError);
          assert.equal(err.status, 403);
          assert.equal(err.code, 'ORIGIN_SECRET_INVALIDO');
          return true;
        }
      );

      const clienteSecretoErroneo = new OsrmGatewayClient({
        baseUrl: 'https://routes.example.com',
        originSecret: 'secreto-falso',
        fetchFn: fetchMock,
      });

      await assert.rejects(
        () => clienteSecretoErroneo.calcularRuta([MURCIA, MADRID, BILBAO]),
        (err) => err instanceof OsrmGatewayError && err.status === 403
      );
    });

    it('Escenario BDD: devuelve polilínea, distancia (> 500 km), duración y latencia < 1.000 ms con X-Origin-Secret válido', async () => {
      const fetchMock = crearMockNginxGateway({ secretoEsperado: 'secreto-valido-3t', retrasoMs: 8 });

      const resultado = await consultarRutaOsrm({
        baseUrl: 'https://routes.example.com',
        originSecret: 'secreto-valido-3t',
        puntos: [MURCIA, MADRID, BILBAO],
        region: 'europe',
        fetchFn: fetchMock,
      });

      assert.ok(resultado.distanciaKm > 500, `Esperado > 500 km, recibido ${resultado.distanciaKm} km`);
      assert.equal(resultado.distanciaKm, 795.42);
      assert.equal(resultado.duracionMinutos, 477);
      assert.equal(resultado.geometria, 'm~{fF~`~Fv@kAoBsCqD');
      assert.equal(resultado.tramos.length, 2);
      assert.equal(resultado.waypoints.length, 3);
      assert.equal(resultado.fuente, 'osrm-vps-cloudflare-tunnel');
      assert.ok(resultado.latenciaMs < 1000, `Latencia debe ser < 1000 ms (recibida: ${resultado.latenciaMs} ms)`);
    });

    it('verificarSaludGateway valida /healthz devolviendo 200 OK sin necesidad de cabecera secreta', async () => {
      const fetchMock = crearMockNginxGateway({ secretoEsperado: 'secreto-valido-3t' });
      const cliente = new OsrmGatewayClient({
        baseUrl: 'https://routes.example.com',
        fetchFn: fetchMock,
      });

      const salud = await cliente.verificarSaludGateway();
      assert.equal(salud.ok, true);
      assert.equal(salud.status, 200);
      assert.equal(salud.body, 'OK');
      assert.equal(salud.endpoint, 'https://routes.example.com/healthz');
    });

    it('controla errores de timeout, 401 Unauthorized, exigirSecreto y respuesta OSRM NoRoute', async () => {
      const clienteGuardiaLocal = new OsrmGatewayClient({
        baseUrl: 'https://routes.example.com',
        fetchFn: async () => new Response(''),
      });
      await assert.rejects(
        () => clienteGuardiaLocal.calcularRuta([MURCIA, MADRID], { exigirSecreto: true }),
        (err) => err instanceof OsrmGatewayError && err.code === 'ORIGIN_SECRET_REQUERIDO' && err.status === 403
      );

      const cliente401 = new OsrmGatewayClient({
        baseUrl: 'https://routes.example.com',
        bearerToken: 'token-caducado',
        fetchFn: async () => new Response('Unauthorized', { status: 401 }),
      });
      await assert.rejects(
        () => cliente401.calcularRuta([MURCIA, MADRID]),
        (err) => err instanceof OsrmGatewayError && err.status === 401 && err.code === 'UNAUTHORIZED'
      );

      const clienteNoRoute = new OsrmGatewayClient({
        baseUrl: 'https://routes.example.com',
        originSecret: 'ok',
        fetchFn: async () =>
          new Response(JSON.stringify({ code: 'NoRoute', routes: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      });
      await assert.rejects(
        () => clienteNoRoute.calcularRuta([MURCIA, MADRID]),
        (err) => err instanceof OsrmGatewayError && err.code === 'NoRoute'
      );

      const clienteTimeout = new OsrmGatewayClient({
        baseUrl: 'https://routes.example.com',
        originSecret: 'ok',
        timeoutMs: 25,
        fetchFn: (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              const abortErr = new Error('The operation was aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          }),
      });
      await assert.rejects(
        () => clienteTimeout.calcularRuta([MURCIA, MADRID]),
        (err) => err instanceof OsrmGatewayError && err.code === 'TIMEOUT' && err.status === 504
      );
    });
  });
});
