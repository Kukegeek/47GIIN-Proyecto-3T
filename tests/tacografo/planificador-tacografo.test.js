/**
 * Pruebas unitarias y de integración — TTTRUCKS-79 (Subtarea 3 de TTTRUCKS-76)
 * Cálculo dinámico de tiempos acumulados e inserción automática de pausas (45m cada 4h30)
 * y descansos diarios (11h normal / 9h reducido) en rutas individuales con overrides del conductor
 * y persistencia transaccional en SQLite (`reg_tacografo`).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_79,
  planificarTacografoRuta,
  calcularYPersistirTacografoRuta,
} from '../../src/tacografo/planificador-tacografo.js';

describe('TTTRUCKS-76 Subtarea TTTRUCKS-79 - Planificador dinámico de tacógrafo por ruta', () => {
  it('expone feature flag FF_TTTRUCKS_79_PLANIFICADOR_TACOGRAFO y bloquea si está deshabilitado', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_79.flag, 'FF_TTTRUCKS_79_PLANIFICADOR_TACOGRAFO');
    assert.throws(
      () =>
        planificarTacografoRuta(
          { duracionConduccionSegundos: 3600 },
          { flags: { FF_TTTRUCKS_79_PLANIFICADOR_TACOGRAFO: false } }
        ),
      /FF_TTTRUCKS_79_PLANIFICADOR_TACOGRAFO.*deshabilitado/i
    );
  });

  it('Escenario BDD CP-06: ruta de 6h inserta pausa obligatoria de 45 min exactamente a las 4h 30m', () => {
    const plan = planificarTacografoRuta({
      id_usuario: 2,
      id_ruta: 1,
      duracionConduccionSegundos: 6 * 3600, // 21.600 s
      fechaSalida: '2026-12-14T06:00:00.000Z',
    });

    assert.equal(plan.cumpleNormativa, true);
    assert.equal(plan.pausas45mInsertadas, 1);
    assert.equal(plan.descansosDiarios11hInsertados, 0);
    assert.equal(plan.bloques.length, 3);

    assert.equal(plan.bloques[0].tipo_actividad, 'CONDUCCION');
    assert.equal(plan.bloques[0].duracion_segundos, 16200); // 4h 30m
    assert.equal(plan.bloques[0].fin_utc, '2026-12-14T10:30:00.000Z');

    assert.equal(plan.bloques[1].tipo_actividad, 'PAUSA_45M');
    assert.equal(plan.bloques[1].duracion_segundos, 2700); // 45m
    assert.equal(plan.bloques[1].inicio_utc, '2026-12-14T10:30:00.000Z');
    assert.equal(plan.bloques[1].fin_utc, '2026-12-14T11:15:00.000Z');

    assert.equal(plan.bloques[2].tipo_actividad, 'CONDUCCION');
    assert.equal(plan.bloques[2].duracion_segundos, 5400); // 1h 30m
    assert.equal(plan.fechaLlegadaConTacografoUtc, '2026-12-14T12:45:00.000Z');

    // Estado final: quedan 4h diarias (sobre 10h) y 50h semanales (sobre 56h)
    assert.equal(plan.estadoFinal.disponibilidad.diariaRestanteSeg, 4 * 3600);
    assert.equal(plan.estadoFinal.disponibilidad.semanalRestanteSeg, 50 * 3600);
    assert.equal(plan.estadoFinal.disponibilidad.tramoRestanteSeg, 3 * 3600);
  });

  it('ruta de 12h por defecto calcula hasta 10h diarias + 2 pausas de 45m + descanso diario de 11h + 2h restantes', () => {
    const plan = planificarTacografoRuta({
      duracionConduccionSegundos: 12 * 3600,
      fechaSalida: '2026-12-14T06:00:00.000Z',
    });

    assert.equal(plan.cumpleNormativa, true);
    assert.equal(plan.pausas45mInsertadas, 2);
    assert.equal(plan.descansosDiarios11hInsertados, 1);
    assert.equal(plan.descansosDiarios9hInsertados, 0);
    assert.deepEqual(
      plan.bloques.map((b) => [b.tipo_actividad, b.duracion_segundos]),
      [
        ['CONDUCCION', 16200], // 4h 30m
        ['PAUSA_45M', 2700], // 45m
        ['CONDUCCION', 16200], // 4h 30m (9h)
        ['PAUSA_45M', 2700], // 45m
        ['CONDUCCION', 3600], // 1h (10h -> consume 1 extensión de 10h)
        ['DESCANSO_DIARIO_11H', 39600], // 11h
        ['CONDUCCION', 7200], // 2h día 2
      ]
    );
    assert.equal(plan.estadoFinal.extensiones10hDisponibles, 1);
    assert.equal(plan.estadoFinal.disponibilidad.semanalRestanteSeg, 44 * 3600);
  });

  it('respeta los overrides manuales del conductor (tramo, diario, semanal, sin 10h y con descansos reducidos de 9h)', () => {
    const plan = planificarTacografoRuta(
      {
        duracionConduccionSegundos: 6 * 3600,
        fechaSalida: '2026-12-14T14:00:00.000Z',
      },
      {
        ajustesConductor: {
          tramoRestanteSeg: 1.5 * 3600, // Solo 1h 30m en este tramo
          diariaRestanteSeg: 3.5 * 3600, // Solo 3h 30m hoy
          semanalRestanteSeg: 20 * 3600, // 20h semanales
          permiteConduccion10h: false, // Sin ampliación a 10h
          permiteDescansoReducido9h: true, // Quiere usar descanso reducido de 9h
          descansosReducidos9hDisponibles: 2,
        },
      }
    );

    assert.equal(plan.cumpleNormativa, true);
    assert.equal(plan.pausas45mInsertadas, 1);
    assert.equal(plan.descansosDiarios9hInsertados, 1);
    assert.equal(plan.descansosDiarios11hInsertados, 0);
    assert.deepEqual(
      plan.bloques.map((b) => [b.tipo_actividad, b.duracion_segundos]),
      [
        ['CONDUCCION', 5400], // 1h 30m (agota tramo)
        ['PAUSA_45M', 2700], // 45m
        ['CONDUCCION', 7200], // 2h (agota las 3h 30m diarias)
        ['DESCANSO_DIARIO_9H', 32400], // 9h reducido
        ['CONDUCCION', 9000], // 2h 30m restantes al día siguiente
      ]
    );
    assert.equal(plan.estadoFinal.descansosReducidos9hDisponibles, 1);
    assert.equal(plan.estadoFinal.disponibilidad.semanalRestanteSeg, 14 * 3600);
  });

  it('detecta agotamiento de conducción semanal disponible y genera alerta explícita', () => {
    const plan = planificarTacografoRuta(
      {
        duracionConduccionSegundos: 5 * 3600,
        fechaSalida: '2026-12-18T08:00:00.000Z',
      },
      {
        ajustesConductor: {
          semanalRestanteSeg: 3 * 3600, // Solo 3h semanales disponibles
        },
      }
    );

    assert.equal(plan.cumpleNormativa, false);
    assert.equal(plan.requiereDescansoSemanal, true);
    assert.equal(plan.conduccionNoCubiertaSeg, 2 * 3600);
    assert.equal(plan.duracionConduccionPlanificadaSeg, 3 * 3600);
    assert.equal(plan.alertas.length, 1);
    assert.match(plan.alertas[0].codigo, /SEMANAL/);
  });

  it('calcularYPersistirTacografoRuta guarda los bloques en SQLite (reg_tacografo) y ajusta hitos de la ruta', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8'));
    db.exec(`
      INSERT INTO usuario (username, password_hash, salt, nombre, rol) VALUES
        ('chofer1', 'h1', 's1', 'Carlos Gómez', 'ROL_CONDUCTOR');

      INSERT INTO ruta (
        id_usuario, nombre_ruta, origen_texto, origen_lat, origen_lon,
        destino_texto, destino_lat, destino_lon, distancia_km, duracion_segundos,
        fecha_salida, fecha_llegada_estimada, estado, activo
      ) VALUES (
        1, 'Murcia - Bilbao', 'Murcia', 37.9922, -1.1307,
        'Bilbao', 43.263, -2.935, 788.0, 21600,
        '2026-12-14T06:00:00.000Z', '2026-12-14T12:00:00.000Z', 'PLANIFICADA', 1
      );

      INSERT INTO hito_ruta (id_ruta, orden, tipo_hito, poblacion, lat, lon, eta_estimada) VALUES
        (1, 1, 'ORIGEN', 'Murcia', 37.9922, -1.1307, '2026-12-14T06:00:00.000Z'),
        (1, 2, 'PARADA', 'Madrid', 40.4168, -3.7038, '2026-12-14T09:00:00.000Z'),
        (1, 3, 'DESTINO', 'Bilbao', 43.263, -2.935, '2026-12-14T12:00:00.000Z');
    `);

    const { plan, registrosGuardados } = await calcularYPersistirTacografoRuta(db, 1, {
      actualizarLlegadaRuta: true,
    });

    assert.equal(registrosGuardados.length, 3);
    assert.equal(plan.hitosAjustados.length, 3);
    assert.equal(plan.hitosAjustados[1].eta_con_tacografo, '2026-12-14T09:00:00.000Z'); // Antes de las 4h30
    assert.equal(plan.hitosAjustados[2].eta_con_tacografo, '2026-12-14T12:45:00.000Z'); // +45m tras la pausa
    assert.equal(plan.hitosDescansoInsertados.length, 1);
    assert.equal(plan.hitosDescansoInsertados[0].tipo_actividad, 'PAUSA_45M');

    const filasDb = db.prepare('SELECT tipo_actividad, duracion_segundos FROM reg_tacografo WHERE id_ruta = 1 ORDER BY id_tacografo ASC;').all();
    assert.deepEqual(
      filasDb.map((r) => [r.tipo_actividad, r.duracion_segundos]),
      [
        ['CONDUCCION', 16200],
        ['PAUSA_45M', 2700],
        ['CONDUCCION', 5400],
      ]
    );

    const rutaAct = db.prepare('SELECT fecha_llegada_estimada FROM ruta WHERE id_ruta = 1;').get();
    assert.equal(rutaAct.fecha_llegada_estimada, '2026-12-14T12:45:00.000Z');
  });
});
