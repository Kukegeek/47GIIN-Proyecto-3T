/**
 * Lógica de Vinculación/Desvinculación de Cabeza Tractora y Semirremolque en Asignaciones de Ruta
 * Componente: M06-Flota | Tarea: TTTRUCKS-62 (Subtarea 3 de TTTRUCKS-59)
 *
 * Gestiona de forma transaccional y segura:
 *   - Validación de compatibilidad operativa del conjunto articulado (tractora + semirremolque)
 *   - Enganche y desenganche exclusivo (1 tractora <-> 1 semirremolque activo sin conflictos)
 *   - Asignación y desasignación de conjuntos completos a rutas protegiendo rutas `COMPLETADA`
 *   - Consulta consolidada de conjuntos operativos y disponibilidad en flota
 *
 * Módulo 100% independiente (sin acoplamiento a TTTRUCKS-60 ni TTTRUCKS-61) controlado por el
 * feature flag `FF_TTTRUCKS_62_VINCULACION_FLOTA`.
 */

import { ForbiddenError, UnauthorizedError } from '../auth/guardias.js';
import { tienePermiso } from '../auth/permisos.js';
import { InterceptorAuditoria } from '../audit/interceptor.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-62 */
export const FEATURE_FLAG_TTTRUCKS_62 = Object.freeze({
  flag: 'FF_TTTRUCKS_62_VINCULACION_FLOTA',
  subtarea: 'TTTRUCKS-62',
  historia: 'TTTRUCKS-59',
  componente: 'M06-Flota',
  habilitadoPorDefecto: true,
});

export function verificarFlagVinculacionFlota(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_62.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_62.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_62.flag} (TTTRUCKS-62) deshabilitado.`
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

async function ejecutarEnTransaccion(db, fn) {
  if (typeof db.transaccion === 'function') return db.transaccion(fn);
  await ejecutarDB(db, 'BEGIN TRANSACTION;');
  try {
    const res = await fn(db);
    await ejecutarDB(db, 'COMMIT;');
    return res;
  } catch (error) {
    try {
      await ejecutarDB(db, 'ROLLBACK;');
    } catch {
      // Ignorar si ya cerrada
    }
    throw error;
  }
}

/**
 * Valida las reglas operativas de compatibilidad entre una cabeza tractora y un semirremolque.
 *
 * @param {object} tractora
 * @param {object|null} remolque
 * @returns {{ compatible: boolean, motivos: string[] }}
 */
export function validarCompatibilidadConjunto(tractora, remolque = null) {
  const motivos = [];

  if (!tractora) {
    motivos.push('La cabeza tractora no existe.');
    return { compatible: false, motivos };
  }
  if (!tractora.activo) {
    motivos.push(`La tractora ${tractora.matricula} está dada de baja lógica.`);
  }
  if (tractora.estado !== 'ACTIVO') {
    motivos.push(`La tractora ${tractora.matricula} no está operativa (estado actual: ${tractora.estado}).`);
  }

  if (remolque) {
    if (!remolque.activo) {
      motivos.push(`El semirremolque ${remolque.matricula} está desactivado lógicamente.`);
    }
    if (Number(remolque.carga_max) > Number(tractora.mma)) {
      motivos.push(
        `La carga máxima del remolque (${remolque.carga_max} t) supera la MMA de la tractora (${tractora.mma} t).`
      );
    }
  }

  return { compatible: motivos.length === 0, motivos };
}

/**
 * Vincula un semirremolque activo a una cabeza tractora operativa de forma transaccional.
 * Si la tractora ya tenía otro remolque enganchado, requiere `reemplazarPrevio: true` para desengancharlo.
 */
export async function vincularRemolqueATractora(
  db,
  id_vehiculo,
  id_remolque,
  { reemplazarPrevio = false, sesion = null, flags } = {}
) {
  verificarFlagVinculacionFlota(flags);

  if (sesion) {
    await verificarPermisoFlota(db, sesion, 'actualizar');
  }

  const [tractora] = await consultarDB(db, 'SELECT * FROM vehiculo WHERE id_vehiculo = ?;', [Number(id_vehiculo)]);
  const [remolque] = await consultarDB(db, 'SELECT * FROM remolque WHERE id_remolque = ?;', [Number(id_remolque)]);

  if (!tractora) throw new Error(`Tractora con ID ${id_vehiculo} no encontrada.`);
  if (!remolque) throw new Error(`Semirremolque con ID ${id_remolque} no encontrado.`);

  const check = validarCompatibilidadConjunto(tractora, remolque);
  if (!check.compatible) {
    throw new RangeError(`Conjunto incompatible: ${check.motivos.join(' ')}`);
  }

  if (remolque.id_vehiculo != null && Number(remolque.id_vehiculo) !== Number(id_vehiculo)) {
    throw new RangeError(
      `El semirremolque ${remolque.matricula} ya está vinculado a la tractora ID ${remolque.id_vehiculo}. Desvincúlelo primero.`
    );
  }

  const previos = await consultarDB(
    db,
    'SELECT id_remolque, matricula FROM remolque WHERE id_vehiculo = ? AND activo = 1 AND id_remolque != ?;',
    [Number(id_vehiculo), Number(id_remolque)]
  );

  if (previos.length > 0 && !reemplazarPrevio) {
    throw new RangeError(
      `La tractora ${tractora.matricula} ya tiene vinculado el semirremolque ${previos[0].matricula}. Active reemplazarPrevio para sustituirlo.`
    );
  }

  await ejecutarEnTransaccion(db, async (tx) => {
    if (previos.length > 0 && reemplazarPrevio) {
      await ejecutarDB(
        tx,
        `UPDATE remolque SET id_vehiculo = NULL WHERE id_vehiculo = ${Number(id_vehiculo)} AND id_remolque != ${Number(id_remolque)};`
      );
    }
    await ejecutarDB(
      tx,
      `UPDATE remolque SET id_vehiculo = ${Number(id_vehiculo)} WHERE id_remolque = ${Number(id_remolque)};`
    );
  });

  const [remolqueActualizado] = await consultarDB(
    db,
    'SELECT * FROM remolque WHERE id_remolque = ?;',
    [Number(id_remolque)]
  );

  if (sesion) {
    await InterceptorAuditoria.registrarMutacion(
      db,
      {
        accion: 'UPDATE',
        entidad: 'remolque',
        id_registro: id_remolque,
        anterior: remolque,
        nuevo: remolqueActualizado,
      },
      sesion
    );
  }

  return {
    vinculado: true,
    tractora,
    remolque: remolqueActualizado,
    remolquesDesvinculados: previos.map((p) => p.id_remolque),
  };
}

/**
 * Desvincula un semirremolque de su tractora actual (`id_vehiculo = NULL`) preservando el historial de rutas.
 */
export async function desvincularRemolqueDeTractora(
  db,
  id_remolque,
  { sesion = null, flags } = {}
) {
  verificarFlagVinculacionFlota(flags);
  if (sesion) {
    await verificarPermisoFlota(db, sesion, 'actualizar');
  }

  const [anterior] = await consultarDB(db, 'SELECT * FROM remolque WHERE id_remolque = ?;', [Number(id_remolque)]);
  if (!anterior) {
    throw new Error(`Semirremolque con ID ${id_remolque} no encontrado.`);
  }

  const idTractoraAnterior = anterior.id_vehiculo;
  await ejecutarDB(db, `UPDATE remolque SET id_vehiculo = NULL WHERE id_remolque = ${Number(id_remolque)};`);

  const [nuevo] = await consultarDB(db, 'SELECT * FROM remolque WHERE id_remolque = ?;', [Number(id_remolque)]);

  if (sesion) {
    await InterceptorAuditoria.registrarMutacion(
      db,
      { accion: 'UPDATE', entidad: 'remolque', id_registro: id_remolque, anterior, nuevo },
      sesion
    );
  }

  return {
    desvinculado: true,
    id_remolque: Number(id_remolque),
    id_vehiculo_anterior: idTractoraAnterior,
    remolque: nuevo,
  };
}

/**
 * Asigna una cabeza tractora (y opcionalmente un semirremolque) a una ruta activa, validando
 * compatibilidad, disponibilidad frente a rutas `EN_CURSO` y sincronizando la vinculación del conjunto.
 */
export async function asignarConjuntoARuta(
  db,
  id_ruta,
  { id_vehiculo, id_remolque = null, autoVincular = true, reemplazarPrevio = false } = {},
  { sesion = null, flags } = {}
) {
  verificarFlagVinculacionFlota(flags);
  if (sesion) {
    await verificarPermisoFlota(db, sesion, 'actualizar');
  }

  const [ruta] = await consultarDB(db, 'SELECT * FROM ruta WHERE id_ruta = ?;', [Number(id_ruta)]);
  if (!ruta) throw new Error(`Ruta con ID ${id_ruta} no encontrada.`);
  if (ruta.estado === 'COMPLETADA' || ruta.estado === 'CANCELADA') {
    throw new RangeError(
      `No se puede modificar la asignación de flota de una ruta en estado ${ruta.estado}.`
    );
  }

  if (!id_vehiculo) {
    throw new Error('id_vehiculo es obligatorio para asignar un conjunto a la ruta.');
  }

  const [tractora] = await consultarDB(db, 'SELECT * FROM vehiculo WHERE id_vehiculo = ?;', [Number(id_vehiculo)]);
  let remolque = null;
  if (id_remolque != null) {
    const rowsRem = await consultarDB(db, 'SELECT * FROM remolque WHERE id_remolque = ?;', [Number(id_remolque)]);
    remolque = rowsRem[0] || null;
    if (!remolque) throw new Error(`Semirremolque con ID ${id_remolque} no encontrado.`);
  }

  const check = validarCompatibilidadConjunto(tractora, remolque);
  if (!check.compatible) {
    throw new RangeError(`Asignación rechazada: ${check.motivos.join(' ')}`);
  }

  // Comprobar conflictos con otras rutas EN_CURSO
  const conflictoTractora = await consultarDB(
    db,
    "SELECT id_ruta, nombre_ruta FROM ruta WHERE id_vehiculo = ? AND estado = 'EN_CURSO' AND activo = 1 AND id_ruta != ?;",
    [Number(id_vehiculo), Number(id_ruta)]
  );
  if (conflictoTractora.length > 0) {
    throw new RangeError(
      `La tractora ${tractora.matricula} ya está asignada a la ruta EN_CURSO #${conflictoTractora[0].id_ruta}.`
    );
  }

  if (remolque) {
    const conflictoRemolque = await consultarDB(
      db,
      "SELECT id_ruta, nombre_ruta FROM ruta WHERE id_remolque = ? AND estado = 'EN_CURSO' AND activo = 1 AND id_ruta != ?;",
      [Number(id_remolque), Number(id_ruta)]
    );
    if (conflictoRemolque.length > 0) {
      throw new RangeError(
        `El semirremolque ${remolque.matricula} ya está asignado a la ruta EN_CURSO #${conflictoRemolque[0].id_ruta}.`
      );
    }

    if (autoVincular) {
      if (remolque.id_vehiculo == null || Number(remolque.id_vehiculo) !== Number(id_vehiculo)) {
        await vincularRemolqueATractora(db, id_vehiculo, id_remolque, {
          reemplazarPrevio,
          flags,
        });
      }
    }
  }

  await ejecutarDB(
    db,
    `
      UPDATE ruta
      SET id_vehiculo = ${Number(id_vehiculo)},
          id_remolque = ${id_remolque != null ? Number(id_remolque) : 'NULL'}
      WHERE id_ruta = ${Number(id_ruta)};
    `.trim()
  );

  const [rutaActualizada] = await consultarDB(db, 'SELECT * FROM ruta WHERE id_ruta = ?;', [Number(id_ruta)]);

  if (sesion) {
    await InterceptorAuditoria.registrarMutacion(
      db,
      { accion: 'UPDATE', entidad: 'ruta', id_registro: id_ruta, anterior: ruta, nuevo: rutaActualizada },
      sesion
    );
  }

  return {
    asignada: true,
    ruta: rutaActualizada,
    tractora,
    remolque,
  };
}

/**
 * Desasigna tractora y semirremolque de una ruta que aún no ha sido completada.
 */
export async function desasignarFlotaDeRuta(
  db,
  id_ruta,
  { desvincularRemolque = false, sesion = null, flags } = {}
) {
  verificarFlagVinculacionFlota(flags);
  if (sesion) {
    await verificarPermisoFlota(db, sesion, 'actualizar');
  }

  const [ruta] = await consultarDB(db, 'SELECT * FROM ruta WHERE id_ruta = ?;', [Number(id_ruta)]);
  if (!ruta) throw new Error(`Ruta con ID ${id_ruta} no encontrada.`);
  if (ruta.estado === 'COMPLETADA') {
    throw new RangeError('No se puede desasignar la flota de una ruta COMPLETADA (integridad histórica).');
  }

  const idRemolquePrevio = ruta.id_remolque;
  await ejecutarEnTransaccion(db, async (tx) => {
    await ejecutarDB(
      tx,
      `UPDATE ruta SET id_vehiculo = NULL, id_remolque = NULL WHERE id_ruta = ${Number(id_ruta)};`
    );
    if (desvincularRemolque && idRemolquePrevio != null) {
      await ejecutarDB(
        tx,
        `UPDATE remolque SET id_vehiculo = NULL WHERE id_remolque = ${Number(idRemolquePrevio)};`
      );
    }
  });

  const [rutaActualizada] = await consultarDB(db, 'SELECT * FROM ruta WHERE id_ruta = ?;', [Number(id_ruta)]);

  if (sesion) {
    await InterceptorAuditoria.registrarMutacion(
      db,
      { accion: 'UPDATE', entidad: 'ruta', id_registro: id_ruta, anterior: ruta, nuevo: rutaActualizada },
      sesion
    );
  }

  return {
    desasignada: true,
    ruta: rutaActualizada,
  };
}

/**
 * Lista los conjuntos operativos (tractoras activas con su semirremolque enganchado y carga de rutas activas).
 */
export async function obtenerConjuntosOperativos(db, { soloDisponibles = false, flags } = {}) {
  verificarFlagVinculacionFlota(flags);

  const filas = await consultarDB(
    db,
    `
      SELECT v.id_vehiculo,
             v.matricula AS tractora_matricula,
             v.marca,
             v.modelo,
             v.mma,
             v.estado AS tractora_estado,
             r.id_remolque,
             r.matricula AS remolque_matricula,
             r.tipo_caja,
             r.carga_max,
             (
               SELECT COUNT(*) FROM ruta rt
               WHERE rt.id_vehiculo = v.id_vehiculo
                 AND rt.estado IN ('PLANIFICADA', 'EN_CURSO')
                 AND rt.activo = 1
             ) AS rutas_activas
      FROM vehiculo v
      LEFT JOIN remolque r ON r.id_vehiculo = v.id_vehiculo AND r.activo = 1
      WHERE v.activo = 1
      ORDER BY v.id_vehiculo ASC;
    `.trim()
  );

  if (soloDisponibles) {
    return filas.filter((f) => f.tractora_estado === 'ACTIVO' && Number(f.rutas_activas) === 0);
  }
  return filas;
}

async function verificarPermisoFlota(db, sesion, accion) {
  if (!sesion || !sesion.id_usuario || !sesion.rol) {
    throw new UnauthorizedError('401 Unauthorized: Sesión requerida para vincular flota.');
  }
  const ok = await tienePermiso(db, sesion.rol, 'flota', accion);
  if (!ok) {
    throw new ForbiddenError(
      `403 Forbidden: El rol "${sesion.rol}" no tiene permiso para "${accion}" en el módulo "flota".`
    );
  }
}
