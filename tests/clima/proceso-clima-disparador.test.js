/**
 * Pruebas unitarias y de integración — TTTRUCKS-72 (Subtarea 1 de TTTRUCKS-71)
 * Disparador del Proceso Automatizado 1 de pronóstico meteorológico por hito horario
 * tras la confirmación de una ruta definitiva en SQLite (`clima_hito`).
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_72,
  ESTADOS_PROCESO_CLIMA,
  clasificarSeveridadBase,
  DisparadorProcesoClima,
  confirmarRutaYDispararProcesoClima,
} from '../../src/clima/proceso-clima-disparador.js';

function crearBasePruebaConRuta() {
  const db = new DatabaseSync(':memory:');
  const schemaSql = readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8');
  db.exec(schemaSql);

  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
      ('chofer1', 'h1', 's1', 'Carlos Gómez', 'ROL_CONDUCTOR');

    INSERT INTO ruta (
      id_usuario, nombre_ruta, origen_texto, origen_lat, origen_lon,
      destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos,
      fecha_salida, fecha_llegada_estimada, estado, activo
    ) VALUES (
      1, 'Murcia - Madrid - Burgos', 'Murcia', 37.9922, -1.1307,
      'Burgos', 42.3439, -3.6969, 645.0, 25200,
      '2026-12-13T07:00:00.000Z', '2026-12-13T14:00:00.000Z', 'PLANIFICADA', 1
    );

    INSERT INTO hito_ruta (id_ruta, orden, tipo_hito, poblacion, lat, lon, eta_estimada, tiempo_estancia_min) VALUES
      (1, 1, 'ORIGEN', 'Murcia', 37.9922, -1.1307, '2026-12-13T07:00:00.000Z', 0),
      (1, 2, 'PARADA', 'Madrid', 40.4168, -3.7038, '2026-12-13T11:00:00.000Z', 30),
      (1, 3, 'DESTINO', 'Burgos', 42.3439, -3.6969, '2026-12-13T14:30:00.000Z', 0);
  `);

  return db;
}

describe('TTTRUCKS-71 Subtarea TTTRUCKS-72 - Disparador del Proceso Automatizado 1 de Clima', () => {
  let db;

  beforeEach(() => {
    db = crearBasePruebaConRuta();
  });

  it('expone feature flag FF_TTTRUCKS_72_PROCESO_CLIMA_TRIGGER y bloquea si está deshabilitado', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_72.flag, 'FF_TTTRUCKS_72_PROCESO_CLIMA_TRIGGER');
    assert.equal(FEATURE_FLAG_TTTRUCKS_72.subtarea, 'TTTRUCKS-72');

    const disparador = new DisparadorProcesoClima({
      clienteClima: async () => ({ temperatura: 12 }),
    });

    assert.throws(
      () => disparador.dispararTrasConfirmacion(db, 1, { flags: { FF_TTTRUCKS_72_PROCESO_CLIMA_TRIGGER: false } }),
      /FF_TTTRUCKS_72_PROCESO_CLIMA_TRIGGER.*deshabilitado/i
    );
  });

  it('dispara en segundo plano sin bloquear y guarda alertas de cada hito en clima_hito', async () => {
    const eventos = [];
    const llamadasProveedor = [];

    const clienteMock = {
      async obtenerPrevisionPorHito(hito) {
        llamadasProveedor.push({ id_hito: hito.id_hito, poblacion: hito.poblacion, eta: hito.eta_estimada });
        if (hito.poblacion === 'Murcia') {
          return { temperatura: 16.5, viento_kmh: 12, precipitacion_mm: 0, prob_nieve: 0, niebla: 0, descripcion_tiempo: 'Despejado' };
        }
        if (hito.poblacion === 'Madrid') {
          return { temperatura: 3.0, viento_kmh: 45, precipitacion_mm: 8.5, prob_nieve: 10, niebla: 1, descripcion_tiempo: 'Niebla y lluvia moderada' };
        }
        return { temperatura: -2.0, viento_kmh: 85, precipitacion_mm: 18, prob_nieve: 80, niebla: 0, descripcion_tiempo: 'Temporal de nieve y viento fuerte' };
      },
    };

    const disparador = new DisparadorProcesoClima({ clienteClima: clienteMock });
    disparador.suscribir((ev) => eventos.push(ev.evento));

    // Disparo inmediato (no bloqueante): todavía encolado antes de ceder el microtask
    const handle = disparador.dispararTrasConfirmacion(db, 1);
    assert.equal(handle.estado, ESTADOS_PROCESO_CLIMA.ENCOLADO);
    assert.equal(handle.duplicado, false);
    assert.equal(llamadasProveedor.length, 0);

    const resultado = await handle.promesa;
    assert.equal(resultado.estado, ESTADOS_PROCESO_CLIMA.COMPLETADO);
    assert.equal(resultado.totalHitos, 3);
    assert.equal(resultado.procesados, 3);
    assert.equal(resultado.fallidos, 0);

    // Verificar persistencia automática real en SQLite (`clima_hito`)
    const filasClima = db.prepare('SELECT * FROM clima_hito ORDER BY id_hito ASC;').all();
    assert.equal(filasClima.length, 3);
    assert.equal(filasClima[0].nivel_alerta, 'VERDE');
    assert.equal(filasClima[1].nivel_alerta, 'AMARILLO');
    assert.equal(filasClima[1].niebla, 1);
    assert.equal(filasClima[2].nivel_alerta, 'ROJO');
    assert.equal(filasClima[2].prob_nieve, 80);

    assert.ok(eventos.includes('proceso:encolado'));
    assert.ok(eventos.includes('proceso:iniciado'));
    assert.ok(eventos.includes('hito:procesado'));
    assert.ok(eventos.includes('proceso:finalizado'));
  });

  it('deduplica disparos concurrentes para la misma ruta salvo que se indique forzar=true', async () => {
    const disparador = new DisparadorProcesoClima({
      clienteClima: async () => ({ temperatura: 15, viento_kmh: 10, precipitacion_mm: 0 }),
    });

    const h1 = disparador.dispararTrasConfirmacion(db, 1);
    const h2 = disparador.dispararTrasConfirmacion(db, 1);

    assert.equal(h2.duplicado, true);
    assert.equal(h2.jobId, h1.jobId);

    await disparador.esperar();

    // Tras finalizar, un nuevo disparo reemplaza las filas previas de forma idempotente (sin duplicar filas)
    const h3 = disparador.dispararTrasConfirmacion(db, 1);
    assert.equal(h3.duplicado, false);
    await h3.promesa;

    const totalFilas = db.prepare('SELECT COUNT(*) AS n FROM clima_hito;').get().n;
    assert.equal(totalFilas, 3);
  });

  it('aisla fallos por hito completando parcialmente los demás hitos sin abortar el proceso', async () => {
    const disparador = new DisparadorProcesoClima({
      clienteClima: async (hito) => {
        if (hito.orden === 2) {
          throw new Error('Timeout en celda meteorológica de Madrid');
        }
        return { temperatura: 14, viento_kmh: 15, precipitacion_mm: 0, prob_nieve: 0, niebla: 0 };
      },
    });

    const handle = disparador.dispararTrasConfirmacion(db, 1);
    const res = await handle.promesa;

    assert.equal(res.estado, ESTADOS_PROCESO_CLIMA.COMPLETADO_PARCIAL);
    assert.equal(res.procesados, 2);
    assert.equal(res.fallidos, 1);
    assert.equal(res.errores.length, 1);
    assert.match(res.errores[0].mensaje, /Timeout/);

    const filas = db.prepare('SELECT id_hito FROM clima_hito ORDER BY id_hito ASC;').all();
    assert.deepEqual(filas.map((f) => f.id_hito), [1, 3]);
  });

  it('confirmarRutaYDispararProcesoClima rechaza rutas canceladas/inexistentes y ejecuta el flujo completo', async () => {
    await assert.rejects(
      () => confirmarRutaYDispararProcesoClima(db, 999, { clienteClima: async () => ({}) }),
      /no encontrada/i
    );

    db.exec("UPDATE ruta SET estado = 'CANCELADA' WHERE id_ruta = 1;");
    await assert.rejects(
      () => confirmarRutaYDispararProcesoClima(db, 1, { clienteClima: async () => ({}) }),
      /inactiva o cancelada/i
    );

    db.exec("UPDATE ruta SET estado = 'PLANIFICADA' WHERE id_ruta = 1;");
    const res = await confirmarRutaYDispararProcesoClima(db, 1, {
      clienteClima: async () => ({
        temperatura: 10,
        viento_kmh: 65,
        precipitacion_mm: 2,
        prob_nieve: 0,
        niebla: 0,
        descripcion_tiempo: 'Viento fuerte',
      }),
      esperarFinalizacion: true,
    });

    assert.equal(res.confirmada, true);
    assert.equal(res.estadoProceso, ESTADOS_PROCESO_CLIMA.COMPLETADO);
    assert.equal(res.resultadoProceso.registrosInsertados.length, 3);
    assert.equal(res.resultadoProceso.registrosInsertados[0].nivel_alerta, 'NARANJA');
    assert.equal(clasificarSeveridadBase({ viento_kmh: 5, precipitacion_mm: 0 }), 'VERDE');
  });
});
