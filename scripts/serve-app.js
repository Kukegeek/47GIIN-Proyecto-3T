/**
 * Servidor HTTP local ligero (cero dependencias externas) para ejecutar la SPA web de Tick Tock Trucks (3T)
 * Sirve `src/index.html`, módulos ES2024 de `src/`, `sql/schema.sql`, `zipcodes/ES.json` y `node_modules/wa-sqlite/`.
 * Incluye proxy ligero `/api/clima` hacia Cloudflare Weather Worker para evitar restricciones CORS locales.
 */

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, resolve, normalize } from 'node:path';

const ROOT = resolve('.');
const PORT = Number(process.env.PORT || 4173);

// Carga opcional de variables locales (.env) para conectar con el VPS OSRM privado si está configurado
function cargarEnvOpcional() {
  const rutaEnv = resolve(ROOT, '.env');
  if (!existsSync(rutaEnv)) return;
  const txt = readFileSync(rutaEnv, 'utf8');
  for (const linea of txt.split(/\r?\n/)) {
    const t = linea.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (k && process.env[k] === undefined) process.env[k] = v;
  }
}
cargarEnvOpcional();

let cachedPublicIp = null;
let cachedPublicIpAt = 0;

async function resolvePublicIp(req) {
  const now = Date.now();
  if (cachedPublicIp && now - cachedPublicIpAt < 5 * 60 * 1000) {
    return cachedPublicIp;
  }
  const providers = [
    { url: 'https://api.ipify.org?format=json', parse: async (r) => (await r.json()).ip },
    { url: 'https://api64.ipify.org?format=json', parse: async (r) => (await r.json()).ip },
    { url: 'https://ifconfig.me/ip', parse: async (r) => (await r.text()).trim() },
  ];
  for (const p of providers) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      const r = await fetch(p.url, { signal: ctrl.signal, headers: { Accept: 'application/json, text/plain' } });
      clearTimeout(timer);
      if (r.ok) {
        const ip = (await p.parse(r) || '').trim();
        if (ip && /^[0-9a-fA-F:.]{3,45}$/.test(ip)) {
          cachedPublicIp = ip;
          cachedPublicIpAt = now;
          return ip;
        }
      }
    } catch {}
  }
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || '127.0.0.1';
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.sql': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const server = createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    let pathname = decodeURIComponent(reqUrl.pathname);

    // Endpoint de resolución de IP pública real para trazabilidad en log_auditoria
    if (pathname === '/api/client-ip') {
      const ip = await resolvePublicIp(req);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({ ip, timestamp_utc: new Date().toISOString() }));
      return;
    }

    // Proxy de enrutamiento vial real OSRM (VPS privado si está configurado en .env, con fallback a OSRM público)
    if (pathname.startsWith('/api/osrm/route/')) {
      const coordsPart = pathname.slice('/api/osrm/route/'.length);
      const query = reqUrl.search || '?overview=full&geometries=geojson&steps=false&annotations=distance,duration';
      const vpsUrl = (process.env.OSRM_GATEWAY_URL || '').replace(/\/+$/, '');
      const originSecret = process.env.INTERNAL_ORIGIN_SECRET || process.env.OSRM_ORIGIN_SECRET || '';
      const region = process.env.OSRM_REGION || 'europe';

      const targets = [];
      if (vpsUrl) {
        targets.push({
          fuente: 'VPS_OSRM',
          url: `${vpsUrl}/${region}/route/v1/driving/${coordsPart}${query}`,
          headers: {
            Accept: 'application/json',
            ...(originSecret ? { 'X-Origin-Secret': originSecret } : {}),
          },
        });
      }
      targets.push({
        fuente: 'OSRM_PUBLIC',
        url: `https://router.project-osrm.org/route/v1/driving/${coordsPart}${query}`,
        headers: { Accept: 'application/json' },
      });

      let ultimoError = 'No se pudo calcular la ruta vial';
      for (const target of targets) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 7000);
          const upRes = await fetch(target.url, { headers: target.headers, signal: ctrl.signal });
          clearTimeout(timer);
          if (upRes.ok) {
            const data = await upRes.json();
            if (data && data.code === 'Ok' && Array.isArray(data.routes) && data.routes.length > 0) {
              res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
              });
              res.end(JSON.stringify({ ...data, _fuente: target.fuente }));
              return;
            }
          }
          ultimoError = `HTTP ${upRes.status} desde ${target.fuente}`;
        } catch (err) {
          ultimoError = err.message;
        }
      }
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: ultimoError }));
      return;
    }

    // Proxy transparente para el Cloudflare Fuel Worker de Zentinell Energy (TTTRUCKS-89)
    if (pathname === '/api/combustible/catalogo') {
      const targets = [
        'https://zentinell-spain-fuel-worker.jnavarro-83.workers.dev/europe/es/gastations/fuel.json.gz',
        'https://zentinell-spain-fuel-worker.jnavarro-83.workers.dev/api/gastations/europe/es/fuel',
        'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/',
      ];
      let lastErr = 'Fuel worker unreachable';
      for (const upstream of targets) {
        try {
          const upRes = await fetch(upstream, { headers: { Accept: 'application/json' } });
          if (upRes.ok) {
            const body = await upRes.text();
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'public, max-age=1800',
              'Access-Control-Allow-Origin': '*',
            });
            res.end(body);
            return;
          }
          lastErr = `HTTP ${upRes.status} desde ${upstream}`;
        } catch (err) {
          lastErr = err.message;
        }
      }
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Upstream fuel worker unreachable', detail: lastErr }));
      return;
    }

    // Proxy transparente para el Cloudflare Weather Worker en producción (TTTRUCKS-73)
    if (pathname === '/api/weather/bundle' || pathname === '/api/weather') {
      const upstream = `https://zentinell-weather-worker.jnavarro-83.workers.dev${pathname}${reqUrl.search}`;
      try {
        const upRes = await fetch(upstream, { headers: { Accept: 'application/json' } });
        const body = await upRes.text();
        res.writeHead(upRes.status, {
          'Content-Type': upRes.headers.get('content-type') || 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(body);
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Upstream weather worker unreachable', detail: err.message }));
      }
      return;
    }

    if (pathname === '/' || pathname === '/index.html') {
      pathname = '/src/index.html';
    } else if (pathname === '/styles.css' || pathname === '/app.js') {
      pathname = `/src${pathname}`;
    }

    const safeRel = normalize(pathname).replace(/^(\.\.[\/\\])+/, '').replace(/^[\/\\]+/, '');
    const fullPath = resolve(ROOT, safeRel);

    if (!fullPath.startsWith(ROOT) || !existsSync(fullPath) || statSync(fullPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`404 Not Found: ${pathname}`);
      return;
    }

    const ext = extname(fullPath).toLowerCase();
    const content = readFileSync(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.json' || ext === '.wasm' ? 'public, max-age=3600' : 'no-store, no-cache, must-revalidate',
    });
    res.end(content);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`500 Internal Server Error: ${err.message}`);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Tick Tock Trucks (3T) Web App disponible en: http://127.0.0.1:${PORT}`);
});
