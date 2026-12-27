/**
 * Certificación Formal CP-04 — TTTRUCKS-103 (Subtarea 2 de TTTRUCKS-101)
 * Validación extremo a extremo de:
 *   - Ingesta del catálogo MITECO/Zentinell Energy (> 10.000 estaciones) con vigencia < 24 h (TTTRUCKS-89)
 *   - Filtrado espacial sobre corredor de 20 km del trazado OSRM (TTTRUCKS-90)
 *   - Función de coste neto combinado (precio/L + desvío) seleccionando la estación óptima (TTTRUCKS-91)
 *   - Persistencia automática en `estacion_serv` (CRUD 04) + capa `estaciones` Leaflet (TTTRUCKS-92)
 *   - Alta de ticket en `repostaje` (CRUD 05), auditoría histórica y detección de discrepancias L/100 km (TTTRUCKS-94/95/96)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import { ClienteCatalogoMiteco } from '../../src/combustible/miteco-catalogo.js';
import {
  ESTADOS_PROCESO_COMBUSTIBLE,
  ejecutarProcesoGasolineraOptima,
  listarEstacionesServicio,
} from '../../src/combustible/estacion-serv-crud.js';
import { crearRepostajeAuditado } from '../../src/combustible/repostaje-crud.js';
import { generarAuditoriaHistoricaConsumos } from '../../src/combustible/auditoria-consumos.js';
import {
  NIVELES_DISCREPANCIA,
  analizarConsumoYDiscrepanciasVehiculo,
} from '../../src/combustible/detector-discrepancias.js';
import { RouteLayerRenderer } from '../../src/mapa/route-layers.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

function crearMockLeaflet() {
  const mapa = { addLayer() {}, removeLayer() {} };
  const leaflet = {
    layerGroup() {
      const items = [];
      return {
        items,
        addTo() { return this; },
        addLayer(l) { items.push(l); },
        clearLayers() { items.length = 0; },
      };
    },
    polyline(pts, opts) { return { pts, opts, on() {} }; },
    divIcon(opts) { return opts; },
    marker(coords, opts) {
      return { coords, opts, bindPopup() { return this; }, on() { return this; } };
    },
  };
  return { mapa, leaflet };
}

describe('TTTRUCKS-101 Subtarea TTTRUCKS-103 — Certificación Formal CP-04 (MITECO 20 km + Repostaje)', () => {
  it('CP-04: ingesta > 10.000 estaciones (< 24h), selecciona óptima en corredor 20 km, persiste y audita repostaje', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(SCHEMA_SQL);
    await inicializarMatrizPermisos(db);

    db.exec(`
      INSERT INTO usuario (username, password_hash, salt, nombre, apellidos, email, rol)
      VALUES ('cond_cp04', 'h', 's', 'Carlos', 'Sáez', 'cp04@3t.es', 'ROL_CONDUCTOR');
      INSERT INTO vehiculo (matricula, marca, modelo, mma, consumo_medio, km_actuales, id_conductor)
      VALUES ('4821-MCD', 'Volvo', 'FH16', 40000, 31.0, 150000, 1);
      INSERT INTO ruta (id_usuario, id_vehiculo, nombre_ruta, origen_texto, origen_lat, origen_lon, destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos, fecha_salida)
      VALUES (1, 1, 'Corredor Murcia -> Bilbao', 'Murcia', 37.9922, -1.1307, 'Bilbao', 43.2630, -2.9350, 782, 32000, '2026-12-22T06:00:00.000Z');
    `);

    const polilinea = [
      [37.9922, -1.1307],
      [38.9943, -1.8585],
      [40.4168, -3.7038],
      [41.1325, -3.5818],
      [42.3439, -3.6969],
      [43.2630, -2.9350],
    ];

    // Construimos > 10.200 estaciones en formato real Zentinell Energy Worker
    const estacionesWorker = [];
    for (let i = 1; i <= 10_200; i += 1) {
      estacionesWorker.push({
        id: `Z-${i}`,
        ideess: `Z-${i}`,
        brandClean: 'Estación Nacional',
        address: `Ctra. ${i}`,
        municipality: 'España',
        province: 'ESPAÑA',
        latitude: 36.2 + (i % 700) * 0.01,
        longitude: -8.5 + Math.floor(i / 700) * 0.65,
        saleType: 'P',
        prices: { dieselA: 1.56 + (i % 20) * 0.01, adblue: 0.95 },
      });
    }
    // 3 candidatas clave sobre el corredor Murcia -> Bilbao:
    // A) Óptima en autovía A-1 (1.42 €/L, desvío ~0.5 km) -> debe ganar
    estacionesWorker.push({
      ideess: 'CP04-OPTIMA',
      brandClean: 'Plenoil A-1 Aranda',
      address: 'Autovía A-1 km 160',
      municipality: 'Aranda de Duero',
      province: 'BURGOS',
      latitude: 41.68,
      longitude: -3.64,
      saleType: 'P',
      prices: { dieselA: 1.419, adblue: 0.85 },
    });
    // B) Ligeramente más barata (1.40 €/L) pero a ~18 km fuera de ruta (~45 km ida/vuelta) -> pierde por coste neto
    estacionesWorker.push({
      ideess: 'CP04-DESVIADA',
      brandClean: 'LowCost Desviada',
      address: 'Ctra. Secundaria',
      municipality: 'Pueblo Lejano',
      province: 'SEGOVIA',
      latitude: 41.1325,
      longitude: -3.37,
      saleType: 'P',
      prices: { dieselA: 1.405, adblue: 0.85 },
    });
    // C) Muy barata (1.15 €/L) pero en Sevilla (fuera del corredor de 20 km) -> descartada
    estacionesWorker.push({
      ideess: 'CP04-FUERA',
      brandClean: 'Barata Sevilla',
      address: 'SE-30',
      municipality: 'Sevilla',
      province: 'SEVILLA',
      latitude: 37.3891,
      longitude: -5.9845,
      saleType: 'P',
      prices: { dieselA: 1.150, adblue: 0.70 },
    });

    const ahoraMs = new Date('2026-12-22T12:00:00.000Z').getTime();
    const gzBuffer = gzipSync(
      Buffer.from(
        JSON.stringify({
          metadata: {
            country: 'ES',
            source: 'MITECO + OpenStreetMap + Comunidad Zentinell',
            generatedAt: '2026-12-22T09:00:00.000Z', // 3 h de antigüedad (< 24 h)
            counts: { terrestrial: estacionesWorker.length },
          },
          terrestrial: estacionesWorker,
          maritime: [],
        })
      )
    );

    const cliente = new ClienteCatalogoMiteco({
      fetchFn: async () => ({
        ok: true,
        status: 200,
        async arrayBuffer() {
          return gzBuffer.buffer.slice(gzBuffer.byteOffset, gzBuffer.byteOffset + gzBuffer.byteLength);
        },
      }),
    });

    const { mapa, leaflet } = crearMockLeaflet();
    const renderizador = new RouteLayerRenderer({ mapa, leaflet });
    const sesion = { id_usuario: 1, username: 'cond_cp04', rol: 'ROL_CONDUCTOR' };

    // Ejecutar Proceso Automatizado 2
    const resultado = await ejecutarProcesoGasolineraOptima(db, {
      polilinea,
      clienteCatalogo: cliente,
      radioKm: 20,
      litrosRepostaje: 350,
      consumoL100Km: 31.0,
      costeOperativoKm: 0.45,
      topAPersistir: 1,
      ahora: ahoraMs,
      renderizadorCapas: renderizador,
      sesion,
    });

    assert.equal(resultado.estado, ESTADOS_PROCESO_COMBUSTIBLE.COMPLETADO);
    assert.equal(resultado.vigencia.vigente, true);
    assert.ok(resultado.estadisticasCorredor.totalEvaluadas > 10_000);
    assert.equal(resultado.estacionOptima.codigo_miteco, 'CP04-OPTIMA');

    // Verificar persistencia autónoma en estacion_serv y proyección en capa Leaflet
    const enBd = await listarEstacionesServicio(db);
    assert.equal(enBd.length, 1);
    assert.equal(enBd[0].codigo_miteco, 'CP04-OPTIMA');
    assert.equal(renderizador.obtenerEstadoCapas().capas.estaciones.total, 1);

    // Registrar 2 tickets de repostaje y certificar cálculo exacto + auditoría + L/100 km
    const t1 = await crearRepostajeAuditado(db, sesion, {
      id_ruta: 1,
      id_vehiculo: 1,
      id_usuario: 1,
      id_estacion: enBd[0].id_estacion,
      litros: 300,
      precio_litro: enBd[0].precio_gasoleo_a,
      odometro_km: 150000,
      num_ticket: 'CP04-001',
    });
    assert.equal(t1.importe_total, 425.7);

    const t2 = await crearRepostajeAuditado(db, sesion, {
      id_ruta: 1,
      id_vehiculo: 1,
      id_usuario: 1,
      id_estacion: enBd[0].id_estacion,
      litros: 245,
      precio_litro: enBd[0].precio_gasoleo_a,
      odometro_km: 150782,
      num_ticket: 'CP04-002',
    });
    assert.equal(t2.importe_total, 347.66);

    const auditoria = await generarAuditoriaHistoricaConsumos(db);
    assert.equal(auditoria.resumen_global.total_tickets, 2);
    assert.equal(auditoria.resumen_global.total_litros, 545);

    const consumo = await analizarConsumoYDiscrepanciasVehiculo(db, 1);
    assert.equal(consumo.evaluacion_global.nivel, NIVELES_DISCREPANCIA.NORMAL);
    assert.ok(consumo.evaluacion_global.consumo_real_l100km > 30 && consumo.evaluacion_global.consumo_real_l100km < 33);
  });
});
