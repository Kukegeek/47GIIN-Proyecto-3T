/**
 * Disparador del Proceso Automatizado 1 de Clima tras Confirmación de Ruta en SQLite
 * Componente: M02-Clima; M04-Persistencia-SQLite | Tarea: TTTRUCKS-72 (Subtarea 1 de TTTRUCKS-71)
 *
 * Orquesta en segundo plano (desasistido y no bloqueante) la consulta meteorológica
 * para cada hito horario registrado en `hito_ruta` inmediatamente después de confirmar
 * y guardar una ruta definitiva en SQLite, insertando automáticamente las previsiones
 * y alertas en la tabla `clima_hito`.
 *
 * Características:
 *   - Ejecución asíncrona en segundo plano con seguimiento de estado por trabajo (`jobId`)
 *   - Deduplicación de ejecuciones concurrentes sobre la misma `id_ruta`
 *   - Aislamiento de fallos por hito (un fallo puntual no aborta los hitos restantes)
 *   - Inyección desacoplada de cliente de clima, clasificador y persistencia (con fallback SQLite nativo)
 *   - Suscripción reactiva a eventos del ciclo de vida del Proceso Automatizado 1
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_72_PROCESO_CLIMA_TRIGGER`.
 */

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-72 */
export const FEATURE_FLAG_TTTRUCKS_72 = Object.freeze({
  flag: 'FF_TTTRUCKS_72_PROCESO_CLIMA_TRIGGER',
  subtarea: 'TTTRUCKS-72',
  historia: 'TTTRUCKS-71',
  proceso: 'PROCESO-AUTOMATIZADO-1',
  componente: 'M02-Clima;M04-Persistencia-SQLite',
  habilitadoPorDefecto: true,
});

/** Estados posibles de una ejecución del Proceso Automatizado 1 */
export const ESTADOS_PROCESO_CLIMA = Object.freeze({
  ENCOLADO: 'ENCOLADO',
  EN_PROGRESO: 'EN_PROGRESO',
  COMPLETADO: 'COMPLETADO',
  COMPLETADO_PARCIAL: 'COMPLETADO_PARCIAL',
  SIN_HITOS: 'SIN_HITOS',
  ERROR: 'ERROR',
});

/** Niveles de alerta meteorológica admitidos en `clima_hito.nivel_alerta` */
export const NIVELES_ALERTA_DEFECTO = Object.freeze(['VERDE', 'AMARILLO', 'NARANJA', 'ROJO']);

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-72 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagProcesoClima(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_72.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_72.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_72.flag} (TTTRUCKS-72) deshabilitado.`
      );
    }
  }
  return true;
}

function esc(val) {
  return val == null ? 'NULL' : `'${String(val).replace(/'/g, "''")}'`;
}

function numONull(val) {
  if (val === undefined || val === null || val === '') return 'NULL';
  const n = Number(val);
  return Number.isFinite(n) ? String(n) : 'NULL';
}

async function consultarDB(db, sql, params = []) {
  if (typeof db.consultar === 'function') {
    return db.consultar(sql, params);
  }
  if (typeof db.prepare === 'function') {
    return db.prepare(sql).all(...params);
  }
  throw new Error('Cliente de base de datos no compatible.');
}

async function ejecutarDB(db, sql) {
  if (typeof db.ejecutar === 'function') {
    return db.ejecutar(sql);
  }
  if (typeof db.exec === 'function') {
    return db.exec(sql);
  }
  throw new Error('Cliente de base de datos no compatible.');
}

/**
 * Clasificación base por defecto cuando no se inyecta un clasificador especializado (TTTRUCKS-75).
 *
 * @param {object} prevision
 * @returns {'VERDE'|'AMARILLO'|'NARANJA'|'ROJO'}
 */
export function clasificarSeveridadBase(prevision = {}) {
  const viento = Number(prevision.viento_kmh ?? 0);
  const precip = Number(prevision.precipitacion_mm ?? 0);
  const nieve = Number(prevision.prob_nieve ?? 0);
  const niebla = Number(prevision.niebla ?? 0) ? 1 : 0;
  const temp = prevision.temperatura != null ? Number(prevision.temperatura) : 15;

  if (viento >= 80 || precip >= 30 || nieve >= 70 || (temp <= -5 && precip > 0)) {
    return 'ROJO';
  }
  if (viento >= 60 || precip >= 15 || nieve >= 40 || (niebla === 1 && temp <= 0)) {
    return 'NARANJA';
  }
  if (viento >= 40 || precip >= 5 || nieve >= 15 || niebla === 1 || temp <= 1) {
    return 'AMARILLO';
  }
  return 'VERDE';
}

function normalizarNivelAlerta(nivel, prevision) {
  if (nivel) {
    const norm = String(nivel).trim().toUpperCase();
    if (NIVELES_ALERTA_DEFECTO.includes(norm)) {
      return norm;
    }
  }
  return clasificarSeveridadBase(prevision);
}

/**
 * Inserta directamente un registro en la tabla `clima_hito` de SQLite (persistencia nativa por defecto).
 *
 * @param {object} db
 * @param {object} registro
 * @returns {Promise<object>}
 */
async function persistirClimaHitoNativo(db, registro) {
  const consultadoEn = registro.consultado_en || new Date().toISOString();
  const nieblaBit = registro.niebla ? 1 : 0;
  const probNieve =
    registro.prob_nieve == null
      ? 'NULL'
      : String(Math.max(0, Math.min(100, Math.round(Number(registro.prob_nieve)))));

  const sql = `
    INSERT INTO clima_hito (
      id_hito, temperatura, viento_kmh, precipitacion_mm,
      prob_nieve, niebla, nivel_alerta, descripcion_tiempo, consultado_en
    ) VALUES (
      ${Number(registro.id_hito)},
      ${numONull(registro.temperatura)},
      ${numONull(registro.viento_kmh)},
      ${numONull(registro.precipitacion_mm)},
      ${probNieve},
      ${nieblaBit},
      ${esc(registro.nivel_alerta)},
      ${esc(registro.descripcion_tiempo ?? null)},
      ${esc(consultadoEn)}
    );
  `.trim();

  await ejecutarDB(db, sql);
  const rows = await consultarDB(
    db,
    'SELECT * FROM clima_hito WHERE id_clima = last_insert_rowid();'
  );
  return rows[0] || { ...registro, consultado_en: consultadoEn };
}

/**
 * Orquestador del Proceso Automatizado 1 (Clima por Hito Horario).
 * Se dispara tras la confirmación/registro de una ruta definitiva en SQLite y procesa
 * sus hitos en segundo plano sin bloquear el hilo de confirmación de la ruta.
 */
export class DisparadorProcesoClima {
  /**
   * @param {object} [config]
   * @param {object|Function|null} [config.clienteClima=null] - Cliente con `obtenerPrevisionPorHito(hito)` o función `(hito) => Promise<object>`
   * @param {Function|null} [config.persistirClima=null] - Función `(db, registro) => Promise<object>` (opcional; usa INSERT SQLite por defecto)
   * @param {Function|null} [config.clasificarSeveridad=null] - Función `(prevision) => 'VERDE'|'AMARILLO'|'NARANJA'|'ROJO'|{ nivelAlerta }`
   * @param {boolean} [config.reemplazarExistentes=true] - Si `true`, limpia registros previos del hito antes de insertar los nuevos
   * @param {Function} [config.planificadorSegundoPlano] - Scheduler de segundo plano (por defecto `queueMicrotask`)
   * @param {Record<string, boolean>} [config.flags={}] - Feature flags
   */
  constructor({
    clienteClima = null,
    persistirClima = null,
    clasificarSeveridad = null,
    reemplazarExistentes = true,
    planificadorSegundoPlano = (fn) => queueMicrotask(fn),
    flags = {},
  } = {}) {
    this._clienteClima = clienteClima;
    this._persistirClima = typeof persistirClima === 'function' ? persistirClima : null;
    this._clasificarSeveridad = typeof clasificarSeveridad === 'function' ? clasificarSeveridad : null;
    this._reemplazarExistentes = Boolean(reemplazarExistentes);
    this._planificador = typeof planificadorSegundoPlano === 'function'
      ? planificadorSegundoPlano
      : (fn) => queueMicrotask(fn);
    this._flags = flags;

    this._secuenciaJob = 0;
    /** @type {Map<string, object>} */
    this._trabajos = new Map();
    /** @type {Map<string, Promise<object>>} */
    this._promesas = new Map();
    /** @type {Map<number, string>} */
    this._activosPorRuta = new Map();
    /** @type {Set<Function>} */
    this._suscriptores = new Set();
  }

  /**
   * Suscribe un listener a los eventos del Proceso Automatizado 1
   * (`proceso:encolado`, `proceso:iniciado`, `hito:procesado`, `hito:error`, `proceso:finalizado`).
   *
   * @param {Function} listener
   * @returns {Function} Función `unsubscribe`
   */
  suscribir(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('El listener del disparador de clima debe ser una función.');
    }
    this._suscriptores.add(listener);
    return () => {
      this._suscriptores.delete(listener);
    };
  }

  _emitir(evento, payload) {
    for (const listener of this._suscriptores) {
      try {
        listener({ evento, timestampUtc: new Date().toISOString(), ...payload });
      } catch {
        // Los errores de un listener de UI/telemetría nunca deben interrumpir el proceso en segundo plano
      }
    }
  }

  /**
   * Resuelve la función de consulta meteorológica a partir de un cliente o callback.
   */
  _resolverProveedor(clienteOverride = null) {
    const proveedor = clienteOverride ?? this._clienteClima;
    if (!proveedor) {
      throw new Error(
        'DisparadorProcesoClima requiere un clienteClima (con método obtenerPrevisionPorHito) o función proveedora.'
      );
    }
    if (typeof proveedor === 'function') {
      return proveedor;
    }
    if (typeof proveedor.obtenerPrevisionPorHito === 'function') {
      return (hito, ctx) => proveedor.obtenerPrevisionPorHito(hito, ctx);
    }
    throw new TypeError(
      'clienteClima inválido: debe ser una función o exponer el método obtenerPrevisionPorHito(hito).'
    );
  }

  /**
   * Encola la ejecución desasistida del Proceso Automatizado 1 en segundo plano para una ruta
   * ya persistida en SQLite. Devuelve inmediatamente un handle no bloqueante con `jobId` y `promesa`.
   *
   * @param {object} db - Cliente `SqliteClient` o `DatabaseSync`
   * @param {number} id_ruta - ID de la ruta confirmada en SQLite
   * @param {object} [opciones]
   * @param {object|Function} [opciones.clienteClima] - Override puntual del cliente de clima
   * @param {boolean} [opciones.forzar=false] - Si `false`, reutiliza el trabajo en curso para esa ruta
   * @param {boolean} [opciones.reemplazarExistentes] - Override de limpieza previa en `clima_hito`
   * @param {Record<string, boolean>} [opciones.flags]
   * @returns {{ jobId: string, id_ruta: number, estado: string, duplicado: boolean, promesa: Promise<object> }}
   */
  dispararTrasConfirmacion(db, id_ruta, opciones = {}) {
    verificarFlagProcesoClima(opciones.flags ?? this._flags);

    const idRutaNum = Number(id_ruta);
    if (!Number.isInteger(idRutaNum) || idRutaNum <= 0) {
      throw new RangeError(`id_ruta inválido para disparar Proceso Automatizado 1: '${id_ruta}'.`);
    }

    // Validar que haya proveedor configurado antes de encolar
    const consultarProveedor = this._resolverProveedor(opciones.clienteClima);

    // Deduplicación si ya hay un trabajo activo para la misma ruta y no se fuerza relanzamiento
    if (!opciones.forzar && this._activosPorRuta.has(idRutaNum)) {
      const existingJobId = this._activosPorRuta.get(idRutaNum);
      const existingJob = this._trabajos.get(existingJobId);
      const existingPromesa = this._promesas.get(existingJobId);
      if (existingJob && existingPromesa) {
        return {
          jobId: existingJobId,
          id_ruta: idRutaNum,
          estado: existingJob.estado,
          duplicado: true,
          promesa: existingPromesa,
        };
      }
    }

    this._secuenciaJob += 1;
    const jobId = `clima-job-${idRutaNum}-${this._secuenciaJob}`;
    const ahoraIso = new Date().toISOString();

    const estadoTrabajo = {
      jobId,
      id_ruta: idRutaNum,
      estado: ESTADOS_PROCESO_CLIMA.ENCOLADO,
      encoladoEn: ahoraIso,
      iniciadoEn: null,
      finalizadoEn: null,
      totalHitos: 0,
      procesados: 0,
      fallidos: 0,
      registrosInsertados: [],
      errores: [],
      duracionMs: 0,
    };

    this._trabajos.set(jobId, estadoTrabajo);
    this._activosPorRuta.set(idRutaNum, jobId);
    this._emitir('proceso:encolado', { jobId, id_ruta: idRutaNum });

    const promesa = new Promise((resolve) => {
      this._planificador(async () => {
        const resultado = await this._ejecutarTrabajo(db, estadoTrabajo, consultarProveedor, opciones);
        resolve(resultado);
      });
    });

    this._promesas.set(jobId, promesa);

    return {
      jobId,
      id_ruta: idRutaNum,
      estado: estadoTrabajo.estado,
      duplicado: false,
      promesa,
    };
  }

  /**
   * Ejecuta internamente el flujo del Proceso Automatizado 1 sobre los hitos de la ruta.
   */
  async _ejecutarTrabajo(db, trabajo, consultarProveedor, opciones) {
    const t0 = performance.now();
    trabajo.estado = ESTADOS_PROCESO_CLIMA.EN_PROGRESO;
    trabajo.iniciadoEn = new Date().toISOString();
    this._emitir('proceso:iniciado', { jobId: trabajo.jobId, id_ruta: trabajo.id_ruta });

    try {
      const rutas = await consultarDB(
        db,
        'SELECT id_ruta, nombre_ruta, estado, fecha_salida FROM ruta WHERE id_ruta = ?;',
        [trabajo.id_ruta]
      );
      const ruta = rutas[0];
      if (!ruta) {
        throw new Error(`No existe la ruta con ID ${trabajo.id_ruta} en SQLite.`);
      }

      const hitos = await consultarDB(
        db,
        'SELECT * FROM hito_ruta WHERE id_ruta = ? ORDER BY orden ASC, id_hito ASC;',
        [trabajo.id_ruta]
      );

      trabajo.totalHitos = hitos.length;

      if (hitos.length === 0) {
        trabajo.estado = ESTADOS_PROCESO_CLIMA.SIN_HITOS;
        trabajo.finalizadoEn = new Date().toISOString();
        trabajo.duracionMs = Number((performance.now() - t0).toFixed(2));
        this._emitir('proceso:finalizado', { trabajo: { ...trabajo } });
        return { ...trabajo };
      }

      const reemplazar =
        opciones.reemplazarExistentes !== undefined
          ? Boolean(opciones.reemplazarExistentes)
          : this._reemplazarExistentes;

      const persistirFn = opciones.persistirClima || this._persistirClima || persistirClimaHitoNativo;
      const clasificarFn = opciones.clasificarSeveridad || this._clasificarSeveridad;

      for (const hito of hitos) {
        try {
          const prevision = await consultarProveedor(hito, {
            id_ruta: trabajo.id_ruta,
            ruta,
            jobId: trabajo.jobId,
          });

          if (!prevision || typeof prevision !== 'object') {
            throw new Error(`El proveedor de clima devolvió una respuesta vacía para el hito ${hito.id_hito}.`);
          }

          let nivelCalculado = prevision.nivel_alerta ?? prevision.nivelAlerta ?? null;
          if (!nivelCalculado && clasificarFn) {
            const evalSev = clasificarFn(prevision);
            nivelCalculado = typeof evalSev === 'string' ? evalSev : evalSev?.nivelAlerta ?? evalSev?.nivel_alerta;
          }

          const registroAInsertar = {
            id_hito: hito.id_hito,
            temperatura: prevision.temperatura ?? null,
            viento_kmh: prevision.viento_kmh ?? null,
            precipitacion_mm: prevision.precipitacion_mm ?? null,
            prob_nieve: prevision.prob_nieve ?? 0,
            niebla: prevision.niebla ? 1 : 0,
            nivel_alerta: normalizarNivelAlerta(nivelCalculado, prevision),
            descripcion_tiempo: prevision.descripcion_tiempo ?? prevision.descripcion ?? null,
            consultado_en: prevision.consultado_en || new Date().toISOString(),
          };

          if (reemplazar) {
            await ejecutarDB(db, `DELETE FROM clima_hito WHERE id_hito = ${Number(hito.id_hito)};`);
          }

          const guardado = await persistirFn(db, registroAInsertar);
          trabajo.registrosInsertados.push(guardado);
          trabajo.procesados += 1;

          this._emitir('hito:procesado', {
            jobId: trabajo.jobId,
            id_ruta: trabajo.id_ruta,
            id_hito: hito.id_hito,
            registro: guardado,
          });
        } catch (errorHito) {
          trabajo.fallidos += 1;
          const detalleError = {
            id_hito: hito.id_hito,
            orden: hito.orden,
            poblacion: hito.poblacion,
            mensaje: errorHito?.message || String(errorHito),
          };
          trabajo.errores.push(detalleError);
          this._emitir('hito:error', {
            jobId: trabajo.jobId,
            id_ruta: trabajo.id_ruta,
            error: detalleError,
          });
        }
      }

      if (trabajo.fallidos === 0) {
        trabajo.estado = ESTADOS_PROCESO_CLIMA.COMPLETADO;
      } else if (trabajo.procesados > 0) {
        trabajo.estado = ESTADOS_PROCESO_CLIMA.COMPLETADO_PARCIAL;
      } else {
        trabajo.estado = ESTADOS_PROCESO_CLIMA.ERROR;
      }
    } catch (errorFatal) {
      trabajo.estado = ESTADOS_PROCESO_CLIMA.ERROR;
      trabajo.errores.push({
        id_hito: null,
        mensaje: errorFatal?.message || String(errorFatal),
      });
    } finally {
      trabajo.finalizadoEn = new Date().toISOString();
      trabajo.duracionMs = Number((performance.now() - t0).toFixed(2));
      if (this._activosPorRuta.get(trabajo.id_ruta) === trabajo.jobId) {
        this._activosPorRuta.delete(trabajo.id_ruta);
      }
      this._emitir('proceso:finalizado', { trabajo: { ...trabajo } });
    }

    return { ...trabajo };
  }

  /**
   * Consulta la instantánea de estado de un trabajo del Proceso Automatizado 1.
   *
   * @param {string} jobId
   * @returns {object|null}
   */
  obtenerEstadoTrabajo(jobId) {
    const job = this._trabajos.get(jobId);
    return job ? { ...job, registrosInsertados: [...job.registrosInsertados], errores: [...job.errores] } : null;
  }

  /**
   * Devuelve todos los trabajos registrados por este disparador.
   *
   * @returns {Array<object>}
   */
  listarTrabajos() {
    return Array.from(this._trabajos.values()).map((j) => ({
      ...j,
      registrosInsertados: [...j.registrosInsertados],
      errores: [...j.errores],
    }));
  }

  /**
   * Espera la finalización de un trabajo concreto o de todos los trabajos encolados.
   *
   * @param {string} [jobId]
   * @returns {Promise<object|Array<object>>}
   */
  async esperar(jobId = null) {
    if (jobId) {
      const p = this._promesas.get(jobId);
      if (!p) {
        throw new Error(`Trabajo de proceso clima no encontrado: '${jobId}'.`);
      }
      return p;
    }
    return Promise.all(Array.from(this._promesas.values()));
  }
}

/**
 * Helper de alto nivel: marca/confirma una ruta en SQLite (si aplica) y dispara de forma
 * inmediata y no bloqueante el Proceso Automatizado 1 de pronóstico climático para sus hitos.
 *
 * @param {object} db - Cliente SQLite (`DatabaseSync` o `SqliteClient`)
 * @param {number} id_ruta - Ruta definitiva ya guardada con sus hitos en `hito_ruta`
 * @param {object} opciones
 * @param {DisparadorProcesoClima} [opciones.disparador] - Instancia reutilizable de disparador
 * @param {object|Function} [opciones.clienteClima] - Proveedor de clima si no se aporta `disparador`
 * @param {boolean} [opciones.esperarFinalizacion=false] - Si `true`, aguarda a que terminen todos los hitos
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Promise<{ id_ruta: number, confirmada: boolean, jobId: string, estadoProceso: string, promesaProceso: Promise<object>, resultadoProceso: object|null }>}
 */
export async function confirmarRutaYDispararProcesoClima(
  db,
  id_ruta,
  {
    disparador = null,
    clienteClima = null,
    persistirClima = null,
    clasificarSeveridad = null,
    reemplazarExistentes = true,
    esperarFinalizacion = false,
    flags = {},
  } = {}
) {
  verificarFlagProcesoClima(flags);

  const filas = await consultarDB(
    db,
    'SELECT id_ruta, estado, activo FROM ruta WHERE id_ruta = ?;',
    [Number(id_ruta)]
  );
  const ruta = filas[0];
  if (!ruta) {
    throw new Error(`No se puede confirmar ni disparar clima: ruta ID ${id_ruta} no encontrada.`);
  }
  if (Number(ruta.activo) === 0 || ruta.estado === 'CANCELADA') {
    throw new Error(`La ruta ID ${id_ruta} está inactiva o cancelada y no admite disparo de clima.`);
  }

  const gestor =
    disparador instanceof DisparadorProcesoClima
      ? disparador
      : new DisparadorProcesoClima({
          clienteClima,
          persistirClima,
          clasificarSeveridad,
          reemplazarExistentes,
          flags,
        });

  const handle = gestor.dispararTrasConfirmacion(db, Number(id_ruta), { flags });
  const resultadoProceso = esperarFinalizacion ? await handle.promesa : null;

  return {
    id_ruta: Number(id_ruta),
    confirmada: true,
    jobId: handle.jobId,
    estadoProceso: resultadoProceso ? resultadoProceso.estado : handle.estado,
    promesaProceso: handle.promesa,
    resultadoProceso,
  };
}
