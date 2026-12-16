/**
 * Notificación de Proximidad de Mantenimiento Preventivo según Odómetro de Rutas Completadas
 * Componente: M08-Tacografo-Taller; M06-Flota | Tarea: TTTRUCKS-83 (Subtarea 3 de TTTRUCKS-80)
 *
 * Implementa el motor preventivo de alertas por odómetro y fecha límite:
 *   - Evaluación determinista de proximidad frente a umbrales configurables (km y días UTC):
 *       * `VENCIDO`  (ROJO)    : km restantes <= 0 o días restantes < 0
 *       * `URGENTE`  (NARANJA) : km restantes <= 500 km o días restantes <= 7 días
 *       * `PROXIMO`  (AMARILLO): km restantes <= 2.000 km o días restantes <= 30 días
 *       * `OK`       (VERDE)   : fuera de umbrales de aviso
 *   - Procesamiento automático al completarse una ruta (`procesarRutaCompletadaYNotificarMantenimiento`):
 *       1. Incrementa el odómetro del vehículo (`vehiculo.km_actuales += ruta.distancia_km`)
 *       2. Reevalúa las órdenes preventivas pendientes (`PROGRAMADO`) y umbrales `proximo_km`
 *       3. Emite notificaciones estructuradas a los suscriptores reactivos
 *   - Controlador reactivo `GestorNotificacionesMantenimiento` con bandeja de alertas por flota
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_83_ALERTAS_MANTENIMIENTO`.
 */

import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-83 */
export const FEATURE_FLAG_TTTRUCKS_83 = Object.freeze({
  flag: 'FF_TTTRUCKS_83_ALERTAS_MANTENIMIENTO',
  subtarea: 'TTTRUCKS-83',
  historia: 'TTTRUCKS-80',
  componente: 'M08-Tacografo-Taller;M06-Flota',
  habilitadoPorDefecto: true,
});

/** Umbrales preventivos por defecto para flota pesada (40t) */
export const UMBRALES_MANTENIMIENTO_DEFECTO = Object.freeze({
  avisoKm: 2000,
  criticoKm: 500,
  avisoDias: 30,
  criticoDias: 7,
});

/** Niveles de alerta ordenados por prioridad operativa */
export const NIVELES_ALERTA_MANTENIMIENTO = Object.freeze({
  VENCIDO: Object.freeze({ codigo: 'VENCIDO', semaforo: 'ROJO', prioridad: 1 }),
  URGENTE: Object.freeze({ codigo: 'URGENTE', semaforo: 'NARANJA', prioridad: 2 }),
  PROXIMO: Object.freeze({ codigo: 'PROXIMO', semaforo: 'AMARILLO', prioridad: 3 }),
  OK: Object.freeze({ codigo: 'OK', semaforo: 'VERDE', prioridad: 4 }),
});

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-83 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagAlertasMantenimiento(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_83.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_83.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_83.flag} (TTTRUCKS-83) deshabilitado.`
      );
    }
  }
  return true;
}

async function consultarDB(db, sql, params = []) {
  if (typeof db.consultar === 'function') return db.consultar(sql, params);
  if (typeof db.prepare === 'function') return db.prepare(sql).all(...params);
  throw new Error('Cliente de base de datos no compatible.');
}

async function ejecutarDB(db, sql) {
  if (typeof db.ejecutar === 'function') return db.ejecutar(sql);
  if (typeof db.exec === 'function') return db.exec(sql);
  throw new Error('Cliente de base de datos no compatible.');
}

function calcularDiasUtc(fechaObjetivo, fechaRef) {
  if (!fechaObjetivo) return null;
  const isoObj = String(fechaObjetivo).trim().slice(0, 10);
  const isoRef =
    fechaRef instanceof Date
      ? fechaRef.toISOString().slice(0, 10)
      : String(fechaRef || new Date().toISOString().slice(0, 10)).trim().slice(0, 10);

  const [y1, m1, d1] = isoObj.split('-').map(Number);
  const [y2, m2, d2] = isoRef.split('-').map(Number);
  const msObj = Date.UTC(y1, m1 - 1, d1);
  const msRef = Date.UTC(y2, m2 - 1, d2);
  if (Number.isNaN(msObj) || Number.isNaN(msRef)) return null;
  return Math.round((msObj - msRef) / 86_400_000);
}

/**
 * Evalúa de forma pura y determinista la proximidad de una orden o umbral preventivo
 * frente al odómetro actual del vehículo y una fecha de referencia UTC.
 *
 * @param {object} orden
 * @param {number} kmActuales
 * @param {string|Date} [fechaReferenciaUtc]
 * @param {object} [umbrales]
 * @returns {object}
 */
export function evaluarProximidadOrden(
  orden,
  kmActuales,
  fechaReferenciaUtc = new Date().toISOString().slice(0, 10),
  umbrales = {}
) {
  const cfg = { ...UMBRALES_MANTENIMIENTO_DEFECTO, ...umbrales };
  const kmVeh = Number(kmActuales ?? 0);
  const kmObjetivo =
    orden.estado === 'COMPLETADO' && orden.proximo_km != null
      ? Number(orden.proximo_km)
      : orden.km_programado != null
        ? Number(orden.km_programado)
        : null;

  const kmRestantes = kmObjetivo != null ? Number((kmObjetivo - kmVeh).toFixed(2)) : null;
  const diasRestantes =
    orden.estado !== 'COMPLETADO' && orden.fecha_programada
      ? calcularDiasUtc(orden.fecha_programada, fechaReferenciaUtc)
      : null;

  let nivelKm = NIVELES_ALERTA_MANTENIMIENTO.OK;
  if (kmRestantes != null) {
    if (kmRestantes <= 0) nivelKm = NIVELES_ALERTA_MANTENIMIENTO.VENCIDO;
    else if (kmRestantes <= cfg.criticoKm) nivelKm = NIVELES_ALERTA_MANTENIMIENTO.URGENTE;
    else if (kmRestantes <= cfg.avisoKm) nivelKm = NIVELES_ALERTA_MANTENIMIENTO.PROXIMO;
  }

  let nivelFecha = NIVELES_ALERTA_MANTENIMIENTO.OK;
  if (diasRestantes != null) {
    if (diasRestantes < 0) nivelFecha = NIVELES_ALERTA_MANTENIMIENTO.VENCIDO;
    else if (diasRestantes <= cfg.criticoDias) nivelFecha = NIVELES_ALERTA_MANTENIMIENTO.URGENTE;
    else if (diasRestantes <= cfg.avisoDias) nivelFecha = NIVELES_ALERTA_MANTENIMIENTO.PROXIMO;
  }

  const nivelFinal = nivelKm.prioridad <= nivelFecha.prioridad ? nivelKm : nivelFecha;
  const motivos = [];
  if (nivelKm.codigo !== 'OK') {
    motivos.push(
      kmRestantes <= 0
        ? `Umbral kilométrico superado por ${Math.abs(kmRestantes)} km (objetivo ${kmObjetivo} km)`
        : `Faltan ${kmRestantes} km para revisión (objetivo ${kmObjetivo} km)`
    );
  }
  if (nivelFecha.codigo !== 'OK') {
    motivos.push(
      diasRestantes < 0
        ? `Fecha programada vencida hace ${Math.abs(diasRestantes)} días (${orden.fecha_programada})`
        : `Faltan ${diasRestantes} días para revisión (${orden.fecha_programada})`
    );
  }

  return {
    id_mantenimiento: orden.id_mantenimiento,
    id_vehiculo: orden.id_vehiculo,
    tipo: orden.tipo,
    descripcion: orden.descripcion,
    estado_orden: orden.estado,
    km_actuales: kmVeh,
    km_objetivo: kmObjetivo,
    km_restantes: kmRestantes,
    fecha_programada: orden.fecha_programada || null,
    dias_restantes: diasRestantes,
    nivel: nivelFinal.codigo,
    semaforo: nivelFinal.semaforo,
    prioridad: nivelFinal.prioridad,
    requiereAtencion: nivelFinal.codigo !== 'OK',
    mensaje:
      motivos.length > 0
        ? motivos.join(' · ')
        : `Mantenimiento dentro de margen seguro (${kmRestantes != null ? `${kmRestantes} km` : `${diasRestantes} d`})`,
  };
}

/**
 * Evalúa todas las alertas preventivas pendientes (programadas y umbrales `proximo_km`) de un vehículo.
 *
 * @param {object} db
 * @param {number} idVehiculo
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function evaluarAlertasMantenimientoVehiculo(db, idVehiculo, opciones = {}) {
  verificarFlagAlertasMantenimiento(opciones.flags);
  const idVeh = Number(idVehiculo);
  if (!Number.isInteger(idVeh) || idVeh <= 0) {
    throw new RangeError('id_vehiculo debe ser un entero positivo.');
  }

  const [vehiculo] = await consultarDB(
    db,
    `SELECT id_vehiculo, matricula, marca, modelo, km_actuales, estado, activo
     FROM vehiculo WHERE id_vehiculo = ${idVeh};`
  );
  if (!vehiculo) {
    throw new Error(`El vehículo ${idVeh} no existe.`);
  }

  // Órdenes activas PROGRAMADO o última COMPLETADO con proximo_km si no hay orden PROGRAMADO para ese mismo km
  const programadas = await consultarDB(
    db,
    `SELECT * FROM mantenimiento
     WHERE id_vehiculo = ${idVeh} AND activo = 1 AND estado = 'PROGRAMADO';`
  );

  const kmProgramadosSet = new Set(
    programadas.filter((p) => p.km_programado != null).map((p) => Number(p.km_programado))
  );

  const ultimasConProximoKm = await consultarDB(
    db,
    `SELECT * FROM mantenimiento
     WHERE id_vehiculo = ${idVeh} AND activo = 1 AND estado = 'COMPLETADO' AND proximo_km IS NOT NULL
     ORDER BY id_mantenimiento DESC LIMIT 5;`
  );

  const candidatas = [...programadas];
  for (const c of ultimasConProximoKm) {
    if (!kmProgramadosSet.has(Number(c.proximo_km))) {
      candidatas.push(c);
      kmProgramadosSet.add(Number(c.proximo_km));
    }
  }

  const evaluaciones = candidatas
    .map((orden) =>
      evaluarProximidadOrden(
        orden,
        vehiculo.km_actuales,
        opciones.fechaReferenciaUtc,
        opciones.umbrales
      )
    )
    .sort((a, b) => a.prioridad - b.prioridad || (a.km_restantes ?? 1e9) - (b.km_restantes ?? 1e9));

  const alertasActivas = evaluaciones.filter((e) => e.requiereAtencion);

  return {
    vehiculo,
    totalEvaluadas: evaluaciones.length,
    totalAlertas: alertasActivas.length,
    alertas: alertasActivas,
    evaluaciones,
  };
}

/**
 * Evalúa las alertas preventivas de toda la flota activa ordenadas por urgencia.
 *
 * @param {object} db
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function evaluarAlertasFlota(db, opciones = {}) {
  verificarFlagAlertasMantenimiento(opciones.flags);
  const vehiculos = await consultarDB(
    db,
    'SELECT id_vehiculo FROM vehiculo WHERE activo = 1 ORDER BY id_vehiculo ASC;'
  );

  const todasAlertas = [];
  const porVehiculo = [];

  for (const v of vehiculos) {
    const res = await evaluarAlertasMantenimientoVehiculo(db, v.id_vehiculo, opciones);
    porVehiculo.push(res);
    for (const a of res.alertas) {
      todasAlertas.push({ ...a, vehiculo_matricula: res.vehiculo.matricula });
    }
  }

  todasAlertas.sort(
    (a, b) => a.prioridad - b.prioridad || (a.km_restantes ?? 1e9) - (b.km_restantes ?? 1e9)
  );

  return {
    vehiculosEvaluados: vehiculos.length,
    totalAlertas: todasAlertas.length,
    contadores: {
      VENCIDO: todasAlertas.filter((a) => a.nivel === 'VENCIDO').length,
      URGENTE: todasAlertas.filter((a) => a.nivel === 'URGENTE').length,
      PROXIMO: todasAlertas.filter((a) => a.nivel === 'PROXIMO').length,
    },
    alertas: todasAlertas,
    porVehiculo,
  };
}

/**
 * Procesa una ruta completada: incrementa el odómetro del vehículo asignado con la
 * distancia recorrida de la ruta, marca la ruta como `COMPLETADA` (si aún no lo estaba),
 * reevalúa los umbrales de mantenimiento preventivo y emite las notificaciones generadas.
 *
 * @param {object} db
 * @param {number} idRuta
 * @param {object} [opciones]
 * @returns {Promise<object>}
 */
export async function procesarRutaCompletadaYNotificarMantenimiento(db, idRuta, opciones = {}) {
  verificarFlagAlertasMantenimiento(opciones.flags);
  const id = Number(idRuta);
  if (!Number.isInteger(id) || id <= 0) {
    throw new RangeError('id_ruta debe ser un entero positivo.');
  }

  const [ruta] = await consultarDB(db, `SELECT * FROM ruta WHERE id_ruta = ${id};`);
  if (!ruta) {
    throw new Error(`La ruta ${id} no existe.`);
  }
  if (!ruta.id_vehiculo) {
    throw new Error(`La ruta ${id} no tiene un vehículo asignado.`);
  }

  const [vehiculo] = await consultarDB(
    db,
    `SELECT * FROM vehiculo WHERE id_vehiculo = ${ruta.id_vehiculo};`
  );
  if (!vehiculo) {
    throw new Error(`El vehículo ${ruta.id_vehiculo} asignado a la ruta no existe.`);
  }

  const distancia = Number(ruta.distancia_km ?? 0);
  if (!Number.isFinite(distancia) || distancia < 0) {
    throw new RangeError(`distancia_km inválida en ruta ${id}: ${ruta.distancia_km}`);
  }

  const kmAnterior = Number(vehiculo.km_actuales ?? 0);
  const kmNuevo = Number((kmAnterior + distancia).toFixed(2));

  if (ruta.estado !== 'COMPLETADA') {
    await ejecutarDB(db, `UPDATE ruta SET estado = 'COMPLETADA' WHERE id_ruta = ${id};`);
  }

  await ejecutarDB(
    db,
    `UPDATE vehiculo SET km_actuales = ${kmNuevo} WHERE id_vehiculo = ${vehiculo.id_vehiculo};`
  );

  if (opciones.sesion) {
    await InterceptorAuditoria.registrarMutacion(
      db,
      {
        accion: 'UPDATE',
        entidad: 'vehiculo',
        id_registro: vehiculo.id_vehiculo,
        anterior: { km_actuales: kmAnterior },
        nuevo: { km_actuales: kmNuevo, id_ruta_completada: id },
      },
      opciones.sesion
    );
  }

  const evaluacion = await evaluarAlertasMantenimientoVehiculo(db, vehiculo.id_vehiculo, opciones);

  const notificaciones = evaluacion.alertas.map((a) => ({
    tipo_notificacion: 'MANTENIMIENTO_PREVENTIVO',
    id_ruta: id,
    id_vehiculo: vehiculo.id_vehiculo,
    matricula: vehiculo.matricula,
    id_mantenimiento: a.id_mantenimiento,
    nivel: a.nivel,
    semaforo: a.semaforo,
    km_actuales: kmNuevo,
    km_restantes: a.km_restantes,
    dias_restantes: a.dias_restantes,
    mensaje: `[${a.nivel}] ${vehiculo.matricula}: ${a.mensaje}`,
    timestamp_utc: new Date().toISOString(),
  }));

  if (typeof opciones.onNotificacion === 'function') {
    for (const n of notificaciones) {
      opciones.onNotificacion(n);
    }
  }

  return {
    id_ruta: id,
    id_vehiculo: vehiculo.id_vehiculo,
    matricula: vehiculo.matricula,
    kmAnterior,
    distanciaSumadaKm: distancia,
    kmNuevo,
    totalNotificaciones: notificaciones.length,
    notificaciones,
  };
}

/**
 * Controlador reactivo de notificaciones de mantenimiento preventivo para la flota.
 */
export class GestorNotificacionesMantenimiento {
  constructor(db, opciones = {}) {
    verificarFlagAlertasMantenimiento(opciones.flags);
    this.db = db;
    this.opciones = opciones;
    this._listeners = new Set();
    this._historial = [];
  }

  suscribir(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('El suscriptor debe ser una función.');
    }
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  obtenerHistorial() {
    return [...this._historial];
  }

  async registrarRutaCompletada(idRuta, opcionesExtra = {}) {
    const res = await procesarRutaCompletadaYNotificarMantenimiento(this.db, idRuta, {
      ...this.opciones,
      ...opcionesExtra,
      onNotificacion: (notif) => {
        this._historial.push(notif);
        for (const fn of this._listeners) fn(notif);
      },
    });
    return res;
  }

  async escanearFlota(opcionesExtra = {}) {
    return evaluarAlertasFlota(this.db, { ...this.opciones, ...opcionesExtra });
  }
}
