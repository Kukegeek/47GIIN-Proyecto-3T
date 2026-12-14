/**
 * Pruebas unitarias — TTTRUCKS-77 (Subtarea 1 de TTTRUCKS-76)
 * Motor de reglas del Reglamento (CE) 561/2006: límite continuo 4h 30m -> pausa 45m,
 * conducción diaria (9h normal / hasta 10h extendida), descanso diario (11h normal / 9h reducido),
 * límites semanal (56h) / bisemanal (90h) y marcaje manual de disponibilidad por el conductor.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  FEATURE_FLAG_TTTRUCKS_77,
  REGLAS_CE_561_2006,
  CODIGOS_INFRACCION_CE561,
  formatearDuracionTacografo,
  obtenerLimiteDiarioActualSeg,
  obtenerDuracionDescansoDiario,
  crearEstadoConductorTacografo,
  actualizarEstadoConductorManual,
  calcularDisponibilidadConductor,
  validarBloqueConduccion,
  aplicarConduccionAEstado,
  aplicarPausaAEstado,
  aplicarDescansoDiarioAEstado,
  evaluarCumplimientoActividad,
} from '../../src/tacografo/motor-reglas-ce561.js';

describe('TTTRUCKS-76 Subtarea TTTRUCKS-77 - Motor de reglas Reglamento (CE) 561/2006', () => {
  it('expone feature flag FF_TTTRUCKS_77_MOTOR_REGLAS_CE561 y constantes oficiales CE 561/2006', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_77.flag, 'FF_TTTRUCKS_77_MOTOR_REGLAS_CE561');
    assert.equal(REGLAS_CE_561_2006.CONDUCCION_CONTINUA_MAX_SEG, 16200);
    assert.equal(REGLAS_CE_561_2006.PAUSA_REGLAMENTARIA_SEG, 2700);
    assert.equal(REGLAS_CE_561_2006.CONDUCCION_DIARIA_NORMAL_SEG, 32400);
    assert.equal(REGLAS_CE_561_2006.CONDUCCION_DIARIA_EXTENDIDA_SEG, 36000);
    assert.equal(REGLAS_CE_561_2006.DESCANSO_DIARIO_NORMAL_SEG, 39600);
    assert.equal(REGLAS_CE_561_2006.DESCANSO_DIARIO_REDUCIDO_SEG, 32400);
    assert.equal(REGLAS_CE_561_2006.CONDUCCION_SEMANAL_MAX_SEG, 201600);

    assert.throws(
      () => crearEstadoConductorTacografo({ flags: { FF_TTTRUCKS_77_MOTOR_REGLAS_CE561: false } }),
      /FF_TTTRUCKS_77_MOTOR_REGLAS_CE561.*deshabilitado/i
    );
  });

  it('por defecto configura jornada de hasta 10h, tramo 4h30, pausa 45m, descanso 11h y 56h semanales', () => {
    const estado = crearEstadoConductorTacografo();
    const disp = calcularDisponibilidadConductor(estado);

    assert.equal(obtenerLimiteDiarioActualSeg(estado), 36000); // 10h
    assert.equal(disp.tramoRestanteSeg, 16200); // 4h 30m
    assert.equal(disp.diariaRestanteSeg, 36000); // 10h
    assert.equal(disp.semanalRestanteSeg, 201600); // 56h
    assert.equal(disp.proximoDescansoDiarioSeg, 39600); // 11h por defecto
    assert.equal(disp.proximoDescansoEsReducido, false);
    assert.equal(disp.extensiones10hDisponibles, 2);
    assert.equal(disp.descansosReducidos9hDisponibles, 3);
    assert.equal(formatearDuracionTacografo(disp.tramoRestanteSeg), '4h 30m');
  });

  it('permite al conductor marcar manualmente lo que le queda en tramo, diario, semanal, 10h y descansos 9h', () => {
    const base = crearEstadoConductorTacografo();

    // El conductor indica que le quedan 2h en este tramo, 5h hoy, 18h esta semana,
    // sin conducción de 10h disponible, pero con 2 descansos reducidos de 9h activos
    const manual = actualizarEstadoConductorManual(base, {
      tramoRestanteSeg: 2 * 3600,
      diariaRestanteSeg: 5 * 3600,
      semanalRestanteSeg: 18 * 3600,
      permiteConduccion10h: false,
      extensiones10hDisponibles: 0,
      permiteDescansoReducido9h: true,
      descansosReducidos9hDisponibles: 2,
    });

    assert.equal(manual.overrideManualActivo, true);
    const disp = calcularDisponibilidadConductor(manual);
    assert.equal(disp.tramoRestanteSeg, 2 * 3600);
    assert.equal(disp.diariaRestanteSeg, 5 * 3600);
    assert.equal(disp.semanalRestanteSeg, 18 * 3600);
    assert.equal(disp.limiteDiarioActualSeg, 9 * 3600);
    assert.equal(disp.limiteInmediatoSeg, 2 * 3600);
    assert.equal(disp.motivoProximoLimite, 'PAUSA_45M');

    const desc = obtenerDuracionDescansoDiario(manual);
    assert.equal(desc.duracionSeg, 9 * 3600);
    assert.equal(desc.esReducido, true);
    assert.equal(desc.tipoActividad, 'DESCANSO_DIARIO_9H');
  });

  it('detecta infracciones en bloques de conducción y aplica correctamente pausas y descansos (11h y 9h)', () => {
    let estado = crearEstadoConductorTacografo({
      permiteConduccion10h: true,
      extensiones10hDisponibles: 2,
      permiteDescansoReducido9h: true,
      descansosReducidos9hDisponibles: 1,
    });

    // 5h seguidas -> infracción de conducción continua (excede 4h 30m en 30 min)
    const valExceso = validarBloqueConduccion(estado, 5 * 3600);
    assert.equal(valExceso.valido, false);
    assert.equal(valExceso.infracciones[0].codigo, CODIGOS_INFRACCION_CE561.EXCESO_CONDUCCION_CONTINUA);
    assert.equal(valExceso.infracciones[0].excesoSeg, 1800);

    // 4h 30m válidas -> pausa de 45 min reinicia tramo continuo
    estado = aplicarConduccionAEstado(estado, 4.5 * 3600);
    const pausaInsuf = aplicarPausaAEstado(estado, 30 * 60);
    assert.equal(pausaInsuf.reinicioTramo, false);
    assert.equal(pausaInsuf.alerta, CODIGOS_INFRACCION_CE561.PAUSA_INSUFICIENTE);

    const pausaOk = aplicarPausaAEstado(estado, 45 * 60);
    assert.equal(pausaOk.reinicioTramo, true);
    estado = pausaOk.estado;

    // 4h 30m más + pausa + 1h -> alcanza 10h diarias y consume 1 extensión de 10h
    estado = aplicarConduccionAEstado(estado, 4.5 * 3600);
    estado = aplicarPausaAEstado(estado, 45 * 60).estado;
    estado = aplicarConduccionAEstado(estado, 1 * 3600);
    assert.equal(estado.conduccionDiariaUsadaSeg, 10 * 3600);
    assert.equal(estado.extensiones10hDisponibles, 1);

    // Descanso diario reducido de 9h permitido -> reinicia diaria/continua y consume la cuota de 9h
    const desc9 = aplicarDescansoDiarioAEstado(estado, 9 * 3600);
    assert.equal(desc9.valido, true);
    assert.equal(desc9.esReducido, true);
    assert.equal(desc9.estado.conduccionDiariaUsadaSeg, 0);
    assert.equal(desc9.estado.descansosReducidos9hDisponibles, 0);

    // Un segundo descanso de 9h ya no tiene cuota -> alerta de descanso insuficiente
    const desc9SinCuota = aplicarDescansoDiarioAEstado(desc9.estado, 9 * 3600);
    assert.equal(desc9SinCuota.valido, false);
    assert.equal(desc9SinCuota.alerta, CODIGOS_INFRACCION_CE561.DESCANSO_DIARIO_INSUFICIENTE);
  });

  it('evaluarCumplimientoActividad valida actividades individuales de reg_tacografo', () => {
    assert.equal(
      evaluarCumplimientoActividad({ tipo_actividad: 'PAUSA_45M', duracion_segundos: 2700 }).cumple,
      true
    );
    assert.equal(
      evaluarCumplimientoActividad({ tipo_actividad: 'PAUSA_45M', duracion_segundos: 1200 }).codigoInfraccion,
      CODIGOS_INFRACCION_CE561.PAUSA_INSUFICIENTE
    );
    assert.equal(
      evaluarCumplimientoActividad({ tipo_actividad: 'DESCANSO_DIARIO_11H', duracion_segundos: 39600 }).cumple,
      true
    );
    assert.equal(
      evaluarCumplimientoActividad({ tipo_actividad: 'CONDUCCION', duracion_segundos: 18000, acumulado_conduccion_seg: 18000 }).codigoInfraccion,
      CODIGOS_INFRACCION_CE561.EXCESO_CONDUCCION_CONTINUA
    );
  });
});
