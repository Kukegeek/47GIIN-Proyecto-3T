/**
 * Tests unitarios de TTTRUCKS-108 (Subtarea 3 de TTTRUCKS-105):
 * Cálculo y agregación de KPIs de flota, consumos, taller y costes operativos.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  FEATURE_FLAG_TTTRUCKS_108,
  calcularKpisFlota,
} from '../../src/reportes/kpis-flota.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

function crearDbConDatos() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, apellidos, email, rol)
    VALUES ('admin1', 'h', 's', 'Jesús', 'Navarro', 'a@3t.es', 'ROL_ADMIN');

    INSERT INTO vehiculo (matricula, marca, modelo, mma, consumo_medio, km_actuales, estado)
    VALUES ('4821-MCD', 'Scania', 'R450', 40, 29.4, 150000, 'ACTIVO'),
           ('7390-NBJ', 'Volvo', 'FH500', 40, 28.8, 92000, 'TALLER');

    INSERT INTO ruta (id_usuario, id_vehiculo, nombre_ruta, origen_texto, origen_lat, origen_lon, destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos, fecha_salida, estado)
    VALUES (1, 1, 'Murcia -> Bilbao', 'Murcia', 37.99, -1.13, 'Bilbao', 43.26, -2.93, 780, 32400, '2026-12-10T06:00:00.000Z', 'COMPLETADA'),
           (1, 2, 'Madrid -> Valencia', 'Madrid', 40.41, -3.70, 'Valencia', 39.46, -0.37, 360, 14400, '2026-12-20T08:00:00.000Z', 'PLANIFICADA');

    INSERT INTO repostaje (id_ruta, id_vehiculo, id_usuario, fecha_hora, litros, precio_litro, importe_total, odometro_km, num_ticket)
    VALUES (1, 1, 1, '2026-12-10T06:00:00.000Z', 300, 1.45, 435.00, 149000, 'TK-1'),
           (1, 1, 1, '2026-12-10T14:00:00.000Z', 290, 1.50, 435.00, 150000, 'TK-2'),
           (2, 2, 1, '2026-12-20T10:00:00.000Z', 200, 1.55, 310.00, 92000, 'TK-3');

    INSERT INTO mantenimiento (id_vehiculo, tipo, descripcion, coste, estado, fecha_ejecucion)
    VALUES (1, 'PREVENTIVO', 'Cambio aceite', 420.00, 'COMPLETADO', '2026-12-05'),
           (2, 'CORRECTIVO', 'Revisión frenos', 180.00, 'EN_TALLER', '2026-12-22');

    INSERT INTO documento (id_vehiculo, tipo_documento, numero_poliza_o_doc, fecha_vencimiento, estado_semaforo)
    VALUES (1, 'ITV', 'ITV-1', '2027-06-01', 'VERDE'),
           (1, 'SEGURO', 'SEG-1', '2027-01-10', 'AMARILLO'),
           (2, 'TACOGRAFO', 'TAC-1', '2026-12-01', 'ROJO');
  `);
  return db;
}

describe('TTTRUCKS-105 Subtarea TTTRUCKS-108 — KPIs de Flota, Consumos y Costes', () => {
  it('calcula correctamente todos los KPIs globales y el desglose por vehículo', async () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_108.flag, 'FF_TTTRUCKS_108_KPIS_FLOTA');
    const db = crearDbConDatos();

    const kpis = await calcularKpisFlota(db);

    assert.equal(kpis.flota.total_vehiculos, 2);
    assert.equal(kpis.flota.activos, 1);
    assert.equal(kpis.flota.en_taller, 1);
    assert.equal(kpis.flota.km_acumulados_total, 242000);

    assert.equal(kpis.rutas.total, 2);
    assert.equal(kpis.rutas.completadas, 1);
    assert.equal(kpis.rutas.planificadas, 1);
    assert.equal(kpis.rutas.distancia_total_km, 1140);
    assert.equal(kpis.rutas.duracion_total_horas, 13);

    assert.equal(kpis.combustible.total_tickets, 3);
    assert.equal(kpis.combustible.total_litros, 790);
    assert.equal(kpis.combustible.gasto_total_eur, 1180);
    assert.equal(kpis.combustible.precio_medio_ponderado_eur_l, 1.494);

    assert.equal(kpis.taller.total_ordenes, 2);
    assert.equal(kpis.taller.cerradas, 1);
    assert.equal(kpis.taller.abiertas, 1);
    assert.equal(kpis.taller.gasto_total_eur, 600);

    assert.equal(kpis.costes.coste_total_registrado_eur, 1780);
    assert.equal(kpis.costes.coste_operativo_estimado_eur, 513); // 1140 * 0.45
    assert.equal(kpis.costes.coste_total_con_operativo_eur, 2293);

    assert.equal(kpis.documentacion.verde, 1);
    assert.equal(kpis.documentacion.amarillo, 1);
    assert.equal(kpis.documentacion.rojo, 1);

    const scania = kpis.por_vehiculo.find((v) => v.matricula === '4821-MCD');
    assert.equal(scania.consumo_real_l100km, 29); // 290 L / 1000 km * 100
    assert.equal(scania.gasto_combustible_eur, 870);
    assert.equal(scania.gasto_taller_eur, 420);
  });

  it('soporta filtrado por vehículo, fechas y feature flag', async () => {
    const db = crearDbConDatos();

    const soloV1 = await calcularKpisFlota(db, { id_vehiculo: 1 });
    assert.equal(soloV1.flota.total_vehiculos, 1);
    assert.equal(soloV1.rutas.distancia_total_km, 780);
    assert.equal(soloV1.combustible.total_tickets, 2);
    assert.equal(soloV1.taller.gasto_total_eur, 420);

    const soloFinDic = await calcularKpisFlota(db, {
      fechaDesde: '2026-12-15',
      fechaHasta: '2026-12-31T23:59:59Z',
    });
    assert.equal(soloFinDic.rutas.total, 1);
    assert.equal(soloFinDic.combustible.total_tickets, 1);

    await assert.rejects(
      () => calcularKpisFlota(db, {}, { flags: { FF_TTTRUCKS_108_KPIS_FLOTA: false } }),
      /FF_TTTRUCKS_108_KPIS_FLOTA/
    );
  });
});
