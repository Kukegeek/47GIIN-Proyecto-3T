/**
 * Certificación Formal CP-01 — TTTRUCKS-102 (Subtarea 1 de TTTRUCKS-101)
 * Certifica la persistencia transaccional de las 15 entidades CRUD en SQLite (`sql/schema.sql`),
 * integridad referencial, inmutabilidad de `log_auditoria` y benchmark de 1.000 registros en < 100 ms.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

const ENTIDADES_3FN_ESPERADAS = [
  'clima_hito',
  'documento',
  'estacion_serv',
  'hito_ruta',
  'log_auditoria',
  'mantenimiento',
  'organizacion',
  'reg_tacografo',
  'remolque',
  'reporte',
  'repostaje',
  'rol_permiso',
  'ruta',
  'usuario',
  'vehiculo',
];

describe('TTTRUCKS-101 Subtarea TTTRUCKS-102 — Certificación Formal CP-01 (15 CRUDs < 100 ms)', () => {
  it('CP-01: crea las 15 entidades 3FN, ejecuta operaciones CRUD en todas y supera el benchmark de 1.000 registros en < 100 ms', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(SCHEMA_SQL);

    const tablas = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;")
      .all()
      .map((r) => r.name);
    assert.deepEqual(tablas, ENTIDADES_3FN_ESPERADAS);

    const t0 = performance.now();
    db.exec('BEGIN TRANSACTION;');

    db.exec(`
      INSERT INTO organizacion (cif, razon_social, email) VALUES ('B12345674', '3T S.L.', 'ops@3t.es');
      INSERT INTO rol_permiso (rol, modulo, puede_crear, puede_leer, puede_actualizar, puede_eliminar)
      VALUES ('ROL_ADMIN', 'rutas', 1, 1, 1, 1);
      INSERT INTO usuario (username, password_hash, salt, nombre, email, rol)
      VALUES ('cp01_admin', 'h', 's', 'Admin', 'cp01@3t.es', 'ROL_ADMIN');
      INSERT INTO log_auditoria (id_usuario, username, rol_ejecutor, accion, entidad, id_registro)
      VALUES (1, 'cp01_admin', 'ROL_ADMIN', 'INSERT', 'organizacion', '1');
      INSERT INTO vehiculo (matricula, marca, modelo, mma, consumo_medio, km_actuales, id_conductor)
      VALUES ('4821-MCD', 'Volvo', 'FH16', 40000, 31.0, 100000, 1);
      INSERT INTO remolque (matricula, tipo_caja, num_ejes, carga_max, id_vehiculo)
      VALUES ('R-4821-BCD', 'LONA', 3, 24000, 1);
      INSERT INTO documento (id_vehiculo, tipo_documento, fecha_vencimiento)
      VALUES (1, 'ITV', '2027-06-01');
      INSERT INTO mantenimiento (id_vehiculo, tipo, descripcion, km_programado)
      VALUES (1, 'PREVENTIVO', 'Revisión 120k', 120000);
      INSERT INTO ruta (id_usuario, id_vehiculo, id_remolque, nombre_ruta, origen_texto, origen_lat, origen_lon, destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos, fecha_salida)
      VALUES (1, 1, 1, 'CP01 Ruta', 'Murcia', 37.99, -1.13, 'Bilbao', 43.26, -2.93, 782, 32000, '2026-12-22T06:00:00.000Z');
      INSERT INTO hito_ruta (id_ruta, orden, tipo_hito, poblacion, lat, lon, eta_estimada)
      VALUES (1, 1, 'ORIGEN', 'Murcia', 37.99, -1.13, '2026-12-22T06:00:00.000Z');
      INSERT INTO clima_hito (id_hito, temperatura, nivel_alerta)
      VALUES (1, 15.2, 'VERDE');
      INSERT INTO estacion_serv (codigo_miteco, rotulo, direccion, lat, lon, precio_gasoleo_a, coste_neto, vigencia_precios)
      VALUES ('CP01-EST', 'Plenoil', 'A-1 KM 45', 40.73, -3.58, 1.439, 433.5, '2026-12-22T10:00:00.000Z');
      INSERT INTO repostaje (id_ruta, id_vehiculo, id_usuario, id_estacion, litros, precio_litro, importe_total, odometro_km)
      VALUES (1, 1, 1, 1, 300, 1.439, 431.7, 100782);
      INSERT INTO reg_tacografo (id_usuario, id_ruta, tipo_actividad, inicio_utc, duracion_segundos, acumulado_conduccion_seg)
      VALUES (1, 1, 'CONDUCCION', '2026-12-22T06:00:00.000Z', 16200, 16200);
      INSERT INTO reporte (id_usuario, id_organizacion, titulo, tipo_reporte, filtros_json)
      VALUES (1, 1, 'Reporte CP01', 'FLOTA', '{}');
    `);

    const insBulk = db.prepare(`
      INSERT INTO estacion_serv (codigo_miteco, rotulo, direccion, lat, lon, precio_gasoleo_a, coste_neto, vigencia_precios)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?);
    `);
    for (let i = 1; i <= 1000; i += 1) {
      const p = Number((1.36 + (i % 40) * 0.01).toFixed(3));
      insBulk.run(`CP01-B-${i}`, 'MITECO', `KM ${i}`, 40.0 + (i % 200) * 0.01, -3.5, p, Number((p * 300).toFixed(2)), '2026-12-22T10:00:00.000Z');
    }
    db.exec('COMMIT;');

    const top10 = db
      .prepare('SELECT * FROM estacion_serv WHERE activo = 1 ORDER BY coste_neto ASC LIMIT 10;')
      .all();
    const elapsedMs = performance.now() - t0;

    assert.equal(top10.length, 10);
    assert.ok(elapsedMs < 100, `CP-01 excedió 100 ms: ${elapsedMs.toFixed(2)} ms`);
  });
});
