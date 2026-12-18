/**
 * Certificación Formal CP-03 — TTTRUCKS-85 (Subtarea 1 de TTTRUCKS-84)
 * Validación extremo a extremo del Proceso Automatizado 1 de Clima Predictivo:
 *   - Confirmación de ruta definitiva con hitos horarios en SQLite (CRUD 01 y CRUD 02)
 *   - Disparo desasistido en segundo plano (`DisparadorProcesoClima` / `confirmarRutaYDispararProcesoClima`)
 *   - Consulta al Cloudflare Weather Worker (`ClienteClimaCloudflare`) con cuadrícula 0.08° y selección por ETA
 *   - Persistencia automática de variables meteorológicas en `clima_hito` (CRUD 03)
 *   - Clasificación determinista de severidad (`VERDE`, `AMARILLO`, `NARANJA`, `ROJO`) y pintado reactivo en Leaflet
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { crearRuta } from '../../src/rutas/ruta-crud.js';
import { crearHitoRuta } from '../../src/rutas/hito-ruta-crud.js';
import {
  ESTADOS_PROCESO_CLIMA,
  DisparadorProcesoClima,
  confirmarRutaYDispararProcesoClima,
} from '../../src/clima/proceso-clima-disparador.js';
import { ClienteClimaCloudflare } from '../../src/clima/weather-worker-client.js';
import {
  listarClimaPorRuta,
  listarAlertasActivas,
  crearClimaHito,
} from '../../src/clima/clima-hito-crud.js';
import {
  clasificarSeveridadClima,
  RenderizadorAlertasClimaMapa,
} from '../../src/clima/severidad-mapa.js';
import { RouteLayerRenderer } from '../../src/mapa/route-layers.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

function crearMockLeaflet() {
  const capasMapa = new Set();
  const mapa = {
    addLayer(l) { capasMapa.add(l); },
    removeLayer(l) { capasMapa.delete(l); },
    _capas: capasMapa,
  };
  const leaflet = {
    layerGroup() {
      const items = [];
      return {
        items,
        addTo(m) { m.addLayer(this); return this; },
        addLayer(l) { items.push(l); return this; },
        clearLayers() { items.length = 0; return this; },
      };
    },
    polyline(pts, opts) { return { pts, opts, on() {} }; },
    divIcon(opts) { return opts; },
    marker(coords, opts) {
      return {
        coords,
        opts,
        popupHtml: '',
        bindPopup(html) { this.popupHtml = html; return this; },
        on() { return this; },
      };
    },
  };
  return { mapa, leaflet };
}

function crearFetchWorkerSimulado(registroPeticiones = []) {
  return async (url) => {
    const u = new URL(url);
    const lat = Number(u.searchParams.get('lat'));
    registroPeticiones.push({
      pathname: u.pathname,
      lat,
      lon: Number(u.searchParams.get('lon')),
      cell: u.searchParams.get('cell'),
    });

    // 3 escenarios realistas a lo largo del corredor Murcia -> Somosierra -> Bilbao:
    //   Murcia (~37.99): despejado VERDE
    //   Somosierra (~41.13): nieve intensa + viento fuerte ROJO
    //   Bilbao (~43.26): niebla densa AMARILLO
    let payloadHourly;
    if (lat < 39.5) {
      payloadHourly = {
        time: ['2026-12-15T06:00', '2026-12-15T10:00', '2026-12-15T15:00'],
        temperature_2m: [17.5, 19.2, 21.0],
        wind_speed_10m: [10.0, 12.5, 14.0],
        wind_gusts_10m: [18.0, 20.0, 22.0],
        precipitation: [0.0, 0.0, 0.0],
        precipitation_probability: [5, 5, 10],
        weather_code: [0, 1, 1],
      };
    } else if (lat < 42.0) {
      payloadHourly = {
        time: ['2026-12-15T06:00', '2026-12-15T10:00', '2026-12-15T15:00'],
        temperature_2m: [-1.0, -3.5, -2.0],
        wind_speed_10m: [50.0, 84.0, 62.0],
        wind_gusts_10m: [70.0, 102.0, 80.0],
        precipitation: [6.0, 22.0, 10.0],
        precipitation_probability: [60, 90, 75],
        weather_code: [71, 75, 73],
      };
    } else {
      payloadHourly = {
        time: ['2026-12-15T06:00', '2026-12-15T10:00', '2026-12-15T15:00'],
        temperature_2m: [9.0, 10.0, 7.5],
        wind_speed_10m: [18.0, 20.0, 16.0],
        wind_gusts_10m: [25.0, 28.0, 24.0],
        precipitation: [0.2, 0.5, 1.0],
        precipitation_probability: [20, 30, 35],
        weather_code: [3, 3, 45],
      };
    }

    return {
      ok: true,
      status: 200,
      json: async () => ({
        location: { lat, lon: Number(u.searchParams.get('lon')) },
        cached_at: '2026-12-15T05:30:00.000Z',
        forecast: { raw: { hourly: payloadHourly } },
      }),
    };
  };
}

async function prepararRutaPeninsular() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol)
    VALUES ('cp03_admin', 'h', 's', 'Admin CP03', 'ROL_ADMIN');
  `);
  const [usuario] = db.prepare("SELECT * FROM usuario WHERE username = 'cp03_admin'").all();

  const ruta = await crearRuta(db, {
    id_usuario: usuario.id_usuario,
    nombre_ruta: 'CP-03 Murcia - Somosierra - Bilbao',
    origen_texto: 'Murcia (30001)',
    origen_cp: '30001',
    origen_lat: 37.9922,
    origen_lon: -1.1307,
    destino_texto: 'Bilbao (48001)',
    destino_cp: '48001',
    destino_lat: 43.263,
    destino_lon: -2.935,
    distancia_km: 788.75,
    duracion_segundos: 32130,
    fecha_salida: '2026-12-15T06:00:00.000Z',
    estado: 'PLANIFICADA',
  });

  await crearHitoRuta(db, {
    id_ruta: ruta.id_ruta,
    orden: 1,
    tipo_hito: 'ORIGEN',
    poblacion: 'Murcia',
    lat: 37.9922,
    lon: -1.1307,
    eta_estimada: '2026-12-15T06:00:00.000Z',
  });
  await crearHitoRuta(db, {
    id_ruta: ruta.id_ruta,
    orden: 2,
    tipo_hito: 'PARADA',
    poblacion: 'Somosierra',
    lat: 41.1325,
    lon: -3.5818,
    eta_estimada: '2026-12-15T10:00:00.000Z',
    tiempo_estancia_min: 45,
  });
  await crearHitoRuta(db, {
    id_ruta: ruta.id_ruta,
    orden: 3,
    tipo_hito: 'DESTINO',
    poblacion: 'Bilbao',
    lat: 43.263,
    lon: -2.935,
    eta_estimada: '2026-12-15T15:00:00.000Z',
  });

  return { db, usuario, ruta };
}

describe('CP-03: Confirmación de ruta y disparo autónomo del Proceso Automatizado 1 de Clima por hito horario (TTTRUCKS-85)', () => {
  it('Fase 1 y 2: al confirmar ruta dispara en segundo plano la consulta por hito horario e inserta automáticamente en clima_hito', async () => {
    const { db, ruta } = await prepararRutaPeninsular();
    const peticiones = [];
    const eventos = [];

    const cliente = new ClienteClimaCloudflare({
      fetchFn: crearFetchWorkerSimulado(peticiones),
    });

    const disparador = new DisparadorProcesoClima({
      clienteClima: cliente,
      clasificarSeveridad: (prevision) => clasificarSeveridadClima(prevision),
      persistirClima: (conn, reg) => crearClimaHito(conn, reg),
    });
    disparador.suscribir((ev) => eventos.push(ev.evento));

    const disparo = await confirmarRutaYDispararProcesoClima(db, ruta.id_ruta, {
      disparador,
    });

    assert.equal(disparo.confirmada, true);
    assert.ok(disparo.jobId);
    const resultado = await disparo.promesaProceso;

    assert.equal(resultado.estado, ESTADOS_PROCESO_CLIMA.COMPLETADO);
    assert.equal(resultado.totalHitos, 3);
    assert.equal(resultado.procesados, 3);
    assert.equal(resultado.fallidos, 0);
    assert.equal(peticiones.length, 3);
    assert.ok(peticiones.every((p) => p.pathname === '/api/weather/bundle' && p.cell.startsWith('cell_008_')));
    assert.ok(eventos.includes('proceso:encolado'));
    assert.ok(eventos.includes('proceso:finalizado'));

    // Verificar persistencia autónoma en clima_hito (CRUD 03)
    const registros = await listarClimaPorRuta(db, ruta.id_ruta);
    assert.equal(registros.length, 3);
    assert.equal(registros[0].hito_poblacion, 'Murcia');
    assert.equal(registros[0].nivel_alerta, 'VERDE');
    assert.equal(registros[1].hito_poblacion, 'Somosierra');
    assert.equal(registros[1].nivel_alerta, 'ROJO');
    assert.ok(registros[1].viento_kmh >= 80);
    assert.ok(registros[1].prob_nieve >= 70);
    assert.equal(registros[2].hito_poblacion, 'Bilbao');
    assert.equal(registros[2].nivel_alerta, 'AMARILLO');
    assert.equal(registros[2].niebla, 1);

    const alertasActivas = await listarAlertasActivas(db, { id_ruta: ruta.id_ruta });
    assert.equal(alertasActivas.length, 2);
    assert.equal(alertasActivas[0].nivel_alerta, 'ROJO');
    assert.equal(alertasActivas[1].nivel_alerta, 'AMARILLO');
  });

  it('Fase 3: las alertas insertadas por CP-03 se proyectan reactivamente en la capa alertas de Leaflet', async () => {
    const { db, ruta } = await prepararRutaPeninsular();
    const cliente = new ClienteClimaCloudflare({ fetchFn: crearFetchWorkerSimulado() });
    const disparador = new DisparadorProcesoClima({
      clienteClima: cliente,
      clasificarSeveridad: (p) => clasificarSeveridadClima(p),
      persistirClima: (conn, reg) => crearClimaHito(conn, reg),
    });

    const disparo = await confirmarRutaYDispararProcesoClima(db, ruta.id_ruta, { disparador });
    await disparo.promesaProceso;

    const { mapa, leaflet } = crearMockLeaflet();
    const layerRenderer = new RouteLayerRenderer({ mapa, leaflet });
    const renderizadorClima = new RenderizadorAlertasClimaMapa({
      routeRenderer: layerRenderer,
    });

    const proyeccion = await renderizadorClima.sincronizarDesdeBaseDatos(db, ruta.id_ruta);
    assert.equal(proyeccion.resumen.nivelMaximo, 'ROJO');
    assert.equal(proyeccion.resumen.totalAlertasActivas, 2);
    assert.equal(proyeccion.marcadores.length, 2);
    assert.equal(proyeccion.marcadores[0].nivelAlerta, 'ROJO');
    assert.equal(proyeccion.marcadores[1].nivelAlerta, 'AMARILLO');
  });

  it('Fase 4: resiliencia ante fallo puntual de red — aísla el hito fallido sin abortar los hitos restantes', async () => {
    const { db, ruta } = await prepararRutaPeninsular();
    let intentos = 0;
    const fetchConFalloParcial = async (url) => {
      intentos += 1;
      if (intentos === 2) {
        return { ok: false, status: 503, text: async () => 'Service Unavailable' };
      }
      return crearFetchWorkerSimulado()(url);
    };

    const cliente = new ClienteClimaCloudflare({
      fetchFn: fetchConFalloParcial,
      habilitarFallback: false,
    });
    const disparador = new DisparadorProcesoClima({
      clienteClima: cliente,
      clasificarSeveridad: (p) => clasificarSeveridadClima(p),
      persistirClima: (conn, reg) => crearClimaHito(conn, reg),
    });

    const disparo = await confirmarRutaYDispararProcesoClima(db, ruta.id_ruta, { disparador });
    const resultado = await disparo.promesaProceso;

    assert.equal(resultado.estado, ESTADOS_PROCESO_CLIMA.COMPLETADO_PARCIAL);
    assert.equal(resultado.procesados, 2);
    assert.equal(resultado.fallidos, 1);

    const guardados = await listarClimaPorRuta(db, ruta.id_ruta);
    assert.equal(guardados.length, 2);
  });
});
