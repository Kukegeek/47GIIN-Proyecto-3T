/**
 * Certificación Formal CP-06 — TTTRUCKS-86 (Subtarea 2 de TTTRUCKS-84)
 * Validación normativa del Motor de Tacógrafo CE 561/2006:
 *   - Criterio BDD oficial: trayecto de 6 horas de conducción (21.600 s) con inserción obligatoria
 *     de pausa de 45 minutos (`PAUSA_45M`, 2.700 s) exactamente al cumplirse 4h 30m (16.200 s)
 *     y persistencia en `reg_tacografo` (CRUD 10)
 *   - Descanso diario obligatorio de 11h (`DESCANSO_DIARIO_11H`, 39.600 s) al agotar la conducción diaria
 *   - Opciones configurables por el conductor: tramo restante, diario 10h, descansos reducidos 9h
 *     (`DESCANSO_DIARIO_9H`, 32.400 s) y cuota semanal de 56h
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  REGLAS_CE_561_2006,
  evaluarCumplimientoActividad,
} from '../../src/tacografo/motor-reglas-ce561.js';
import {
  planificarTacografoRuta,
  calcularYPersistirTacografoRuta,
} from '../../src/tacografo/planificador-tacografo.js';
import {
  listarRegistrosTacografo,
  consultarAcumuladosConductor,
  consultarInfraccionesTacografo,
  crearRegistroTacografo,
} from '../../src/tacografo/reg-tacografo-crud.js';
import { crearRuta } from '../../src/rutas/ruta-crud.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

async function crearEntornoCp06() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol)
    VALUES ('cp06_cond', 'h', 's', 'Conductor CP06', 'ROL_CONDUCTOR');
  `);
  const [conductor] = db.prepare("SELECT * FROM usuario WHERE username = 'cp06_cond'").all();

  const ruta6h = await crearRuta(db, {
    id_usuario: conductor.id_usuario,
    nombre_ruta: 'CP-06 Trayecto 6 horas (Murcia - Zaragoza)',
    origen_texto: 'Murcia',
    origen_lat: 37.9922,
    origen_lon: -1.1307,
    destino_texto: 'Zaragoza',
    destino_lat: 41.6488,
    destino_lon: -0.8891,
    distancia_km: 520,
    duracion_segundos: 6 * 3600, // Exactamente 6 horas = 21.600 s
    fecha_salida: '2026-12-15T06:00:00.000Z',
  });

  const ruta14h = await crearRuta(db, {
    id_usuario: conductor.id_usuario,
    nombre_ruta: 'CP-06 Larga Distancia 14 horas (Algeciras - Irún)',
    origen_texto: 'Algeciras',
    origen_lat: 36.1408,
    origen_lon: -5.4562,
    destino_texto: 'Irún',
    destino_lat: 43.3378,
    destino_lon: -1.7888,
    distancia_km: 1120,
    duracion_segundos: 14 * 3600, // 14 horas = 50.400 s -> exige descanso diario 11h
    fecha_salida: '2026-12-16T06:00:00.000Z',
  });

  return { db, conductor, ruta6h, ruta14h };
}

describe('CP-06: Planificación normativa de tacógrafo CE 561/2006 (6h -> pausa 45m a 4h30m y descanso 11h) (TTTRUCKS-86)', () => {
  it('Fase 1 (Escenario BDD CP-06): ruta de 6 horas inserta pausa obligatoria de 45 min exactamente a las 4h 30m y persiste en reg_tacografo', async () => {
    const { db, conductor, ruta6h } = await crearEntornoCp06();

    const resultado = await calcularYPersistirTacografoRuta(db, ruta6h.id_ruta, {
      id_usuario: conductor.id_usuario,
    });

    const { plan, registrosGuardados } = resultado;
    assert.equal(plan.bloques.length, 3);

    // Bloque 1: Conducción 4h 30m (16.200 s) de 06:00 a 10:30 UTC
    assert.equal(plan.bloques[0].tipo_actividad, 'CONDUCCION');
    assert.equal(plan.bloques[0].duracion_segundos, REGLAS_CE_561_2006.CONDUCCION_CONTINUA_MAX_SEG);
    assert.equal(plan.bloques[0].inicio_utc, '2026-12-15T06:00:00.000Z');
    assert.equal(plan.bloques[0].fin_utc, '2026-12-15T10:30:00.000Z');

    // Bloque 2: Pausa obligatoria 45 min (2.700 s) de 10:30 a 11:15 UTC
    assert.equal(plan.bloques[1].tipo_actividad, 'PAUSA_45M');
    assert.equal(plan.bloques[1].duracion_segundos, REGLAS_CE_561_2006.PAUSA_REGLAMENTARIA_SEG);
    assert.equal(plan.bloques[1].inicio_utc, '2026-12-15T10:30:00.000Z');
    assert.equal(plan.bloques[1].fin_utc, '2026-12-15T11:15:00.000Z');

    // Bloque 3: Restante 1h 30m (5.400 s) de 11:15 a 12:45 UTC
    assert.equal(plan.bloques[2].tipo_actividad, 'CONDUCCION');
    assert.equal(plan.bloques[2].duracion_segundos, 5400);
    assert.equal(plan.bloques[2].fin_utc, '2026-12-15T12:45:00.000Z');

    // Verificación directa en tabla reg_tacografo de SQLite
    assert.equal(registrosGuardados.length, 3);
    const filasDb = await listarRegistrosTacografo(db, { id_ruta: ruta6h.id_ruta });
    assert.equal(filasDb.length, 3);
    assert.equal(filasDb.filter((f) => f.tipo_actividad === 'PAUSA_45M').length, 1);

    // Acumulados del conductor actualizados correctamente (6h = 21.600 s)
    const acum = await consultarAcumuladosConductor(db, conductor.id_usuario, {
      fechaReferenciaUtc: '2026-12-15T12:45:00.000Z',
    });
    assert.equal(acum.conduccionDiariaUsadaSeg, 21600);
    assert.equal(acum.conduccionSemanalUsadaSeg, 21600);
  });

  it('Fase 2: trayecto largo de 14 horas inserta descanso diario obligatorio de 11 horas (39.600 s) al agotar el límite diario', async () => {
    const { db, conductor, ruta14h } = await crearEntornoCp06();

    // Con límite diario extendido de 10h por defecto -> 4h30 + 45m + 4h30 + 45m + 1h + DESCANSO 11h + 4h
    const { plan } = await calcularYPersistirTacografoRuta(db, ruta14h.id_ruta, {
      id_usuario: conductor.id_usuario,
      reemplazarExistentes: true,
    });

    const descansos11h = plan.bloques.filter((b) => b.tipo_actividad === 'DESCANSO_DIARIO_11H');
    assert.equal(descansos11h.length, 1);
    assert.equal(descansos11h[0].duracion_segundos, REGLAS_CE_561_2006.DESCANSO_DIARIO_NORMAL_SEG);

    const conduccionTotal = plan.bloques
      .filter((b) => b.tipo_actividad === 'CONDUCCION')
      .reduce((acc, b) => acc + b.duracion_segundos, 0);
    assert.equal(conduccionTotal, 14 * 3600);
  });

  it('Fase 3: respeta la disponibilidad configurable marcada por el conductor (tramo, diario 9h/10h, semanal y descanso reducido 9h)', () => {
    // Conductor indica que le queda 1h en este tramo, 5h diarias y habilita descanso reducido de 9h
    const plan = planificarTacografoRuta(
      {
        duracionConduccionSegundos: 7 * 3600,
        fechaSalida: '2026-12-15T08:00:00.000Z',
      },
      {
        ajustesConductor: {
          tramoRestanteSeg: 3600,
          diariaRestanteSeg: 5 * 3600,
          permiteDescansoReducido9h: true,
        },
      }
    );

    // Primer bloque dura exactamente 1h (3.600 s), luego PAUSA_45M
    assert.equal(plan.bloques[0].tipo_actividad, 'CONDUCCION');
    assert.equal(plan.bloques[0].duracion_segundos, 3600);
    assert.equal(plan.bloques[1].tipo_actividad, 'PAUSA_45M');

    // Al agotar las 5h diarias restantes, inserta DESCANSO_DIARIO_9H (32.400 s)
    const descanso9h = plan.bloques.find((b) => b.tipo_actividad === 'DESCANSO_DIARIO_9H');
    assert.ok(descanso9h);
    assert.equal(descanso9h.duracion_segundos, REGLAS_CE_561_2006.DESCANSO_DIARIO_REDUCIDO_SEG);
  });

  it('Fase 4: detecta y registra infracción normativa ante exceso de conducción continua (> 4h 30m sin pausa)', async () => {
    const { db, conductor, ruta6h } = await crearEntornoCp06();

    const evalExceso = evaluarCumplimientoActividad({
      tipo_actividad: 'CONDUCCION',
      duracion_segundos: 5 * 3600,
      acumulado_conduccion_seg: 5 * 3600,
    });
    assert.equal(evalExceso.cumple, false);
    assert.equal(evalExceso.codigoInfraccion, 'EXCESO_CONDUCCION_CONTINUA_4H30');

    await crearRegistroTacografo(db, {
      id_usuario: conductor.id_usuario,
      id_ruta: ruta6h.id_ruta,
      tipo_actividad: 'CONDUCCION',
      inicio_utc: '2026-12-15T06:00:00.000Z',
      duracion_segundos: 5 * 3600,
      acumulado_conduccion_seg: 5 * 3600,
      alerta_infraccion: `${evalExceso.codigoInfraccion}: ${evalExceso.descripcion}`,
    });

    const infracciones = await consultarInfraccionesTacografo(db, { id_usuario: conductor.id_usuario });
    assert.equal(infracciones.length, 1);
    assert.match(infracciones[0].alerta_infraccion, /EXCESO|4h 30m|continua/i);
  });
});
