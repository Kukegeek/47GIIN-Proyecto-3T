/**
 * Tests unitarios de TTTRUCKS-92 (Subtarea 4 de TTTRUCKS-88):
 * CRUD 04 (`estacion_serv`) + Proceso Automatizado 2 (Gasolinera Óptima en Ruta).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import {
  FEATURE_FLAG_TTTRUCKS_92,
  ESTADOS_PROCESO_COMBUSTIBLE,
  crearEstacionServicio,
  obtenerEstacionPorId,
  listarEstacionesServicio,
  actualizarTarifasEstacion,
  eliminarEstacionServicio,
  crearEstacionServicioAuditada,
  ejecutarProcesoGasolineraOptima,
} from '../../src/combustible/estacion-serv-crud.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

function crearDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  return db;
}

describe('TTTRUCKS-88 Subtarea TTTRUCKS-92 — CRUD 04 (estacion_serv) y Proceso Automatizado 2', () => {
  it('ejecuta el ciclo CRUD 04 completo ordenado por coste_neto y actualiza tarifas diésel/AdBlue', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_92.flag, 'FF_TTTRUCKS_92_CRUD_ESTACION_SERV');
    const db = crearDb();

    const e1 = await crearEstacionServicio(db, {
      codigo_miteco: '4375',
      rotulo: 'Repsol A-1',
      direccion: 'KM 91',
      localidad: 'Somosierra',
      provincia: 'MADRID',
      lat: 41.1325,
      lon: -3.5818,
      precio_gasoleo_a: 1.589,
      precio_adblue: 0.99,
      desvio_km: 2.5,
      coste_neto: 478.95,
      vigencia_precios: '2026-12-22T10:00:00.000Z',
    });

    const e2 = await crearEstacionServicio(db, {
      codigo_miteco: '5122',
      rotulo: 'Plenoil Aranda',
      direccion: 'POL. PRADO MARINA',
      localidad: 'Aranda de Duero',
      provincia: 'BURGOS',
      lat: 41.6704,
      lon: -3.6892,
      precio_gasoleo_a: 1.439,
      precio_adblue: 0.85,
      desvio_km: 1.2,
      coste_neto: 432.80,
      vigencia_precios: '2026-12-22T10:00:00.000Z',
    });

    const ordenadas = await listarEstacionesServicio(db);
    assert.equal(ordenadas.length, 2);
    assert.equal(ordenadas[0].id_estacion, e2.id_estacion);

    const act = await actualizarTarifasEstacion(db, e1.id_estacion, {
      precio_gasoleo_a: 1.399,
      precio_adblue: 0.79,
      coste_neto: 421.10,
    });
    assert.equal(act.precio_gasoleo_a, 1.399);
    assert.equal(act.precio_adblue, 0.79);

    const trasUpdate = await listarEstacionesServicio(db);
    assert.equal(trasUpdate[0].id_estacion, e1.id_estacion);

    await eliminarEstacionServicio(db, e2.id_estacion);
    const activas = await listarEstacionesServicio(db);
    assert.equal(activas.length, 1);
    const borrada = await obtenerEstacionPorId(db, e2.id_estacion);
    assert.equal(borrada.activo, 0);
  });

  it('ejecuta el Proceso Automatizado 2 seleccionando e insertando autónomamente la estación óptima en estacion_serv', async () => {
    const db = crearDb();
    await inicializarMatrizPermisos(db);
    const sesionAdmin = { id_usuario: null, username: 'admin', rol: 'ROL_ADMIN' };

    const polilinea = [
      [37.9922, -1.1307],
      [40.4168, -3.7038],
      [43.2630, -2.9350],
    ];
    const catalogo = {
      vigencia: { vigente: true, vigenciaIso: '2026-12-22T10:00:00.000Z', antiguedadHoras: 2 },
      estaciones: [
        {
          codigo_miteco: 'OPT-01',
          rotulo: 'Plenoil A-1 Óptima',
          direccion: 'Autovía A-1 km 45',
          localidad: 'El Molar',
          provincia: 'MADRID',
          lat: 40.73,
          lon: -3.58,
          precio_gasoleo_a: 1.419,
          precio_adblue: 0.85,
          vigencia_precios: '2026-12-22T10:00:00.000Z',
        },
        {
          codigo_miteco: 'CARA-02',
          rotulo: 'Estación Cara A-1',
          direccion: 'Autovía A-1 km 46',
          localidad: 'El Molar',
          provincia: 'MADRID',
          lat: 40.74,
          lon: -3.58,
          precio_gasoleo_a: 1.659,
          precio_adblue: 1.05,
          vigencia_precios: '2026-12-22T10:00:00.000Z',
        },
        {
          codigo_miteco: 'FUERA-03',
          rotulo: 'Barata en Galicia',
          direccion: 'Vigo',
          localidad: 'Vigo',
          provincia: 'PONTEVEDRA',
          lat: 42.2406,
          lon: -8.7207,
          precio_gasoleo_a: 1.199,
          precio_adblue: 0.70,
          vigencia_precios: '2026-12-22T10:00:00.000Z',
        },
      ],
    };

    const marcadoresRecibidos = [];
    const renderMock = {
      actualizarMarcadores(capa, elems) {
        marcadoresRecibidos.push({ capa, total: elems.length, elems });
      },
    };

    const res = await ejecutarProcesoGasolineraOptima(db, {
      polilinea,
      catalogo,
      radioKm: 20,
      litrosRepostaje: 350,
      topAPersistir: 1,
      renderizadorCapas: renderMock,
      sesion: sesionAdmin,
    });

    assert.equal(res.estado, ESTADOS_PROCESO_COMBUSTIBLE.COMPLETADO);
    assert.equal(res.estacionOptima.codigo_miteco, 'OPT-01');
    assert.equal(res.persistidas.length, 1);

    const enBd = await listarEstacionesServicio(db);
    assert.equal(enBd.length, 1);
    assert.equal(enBd[0].codigo_miteco, 'OPT-01');
    assert.equal(marcadoresRecibidos[0].capa, 'estaciones');

    // Alta auditada manual también registra en log_auditoria
    await crearEstacionServicioAuditada(db, sesionAdmin, {
      codigo_miteco: 'AUD-09',
      rotulo: 'Cepsa Auditada',
      direccion: 'N-301',
      lat: 38.5,
      lon: -1.5,
      precio_gasoleo_a: 1.52,
    });
    const logs = db.prepare("SELECT * FROM log_auditoria WHERE entidad = 'estacion_serv';").all();
    assert.ok(logs.length >= 2);
  });
});
