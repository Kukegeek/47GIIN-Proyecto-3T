/**
 * Registro persistente de envíos de rutas a plataformas externas (Google Maps, Apple Maps, Waze, GPX)
 * con aislamiento por rol:
 *   - ROL_ADMIN: ve todos los viajes de todos los conductores y puede filtrar por conductor/plataforma.
 *   - ROL_CONDUCTOR: solo puede consultar sus propios viajes (`id_conductor = sesion.id_usuario`).
 */

import { IDS_PLATAFORMAS_VALIDAS } from './navegadores-externos.js';

function escSql(valor) {
  if (valor === null || valor === undefined) return 'NULL';
  return `'${String(valor).replace(/'/g, "''")}'`;
}

function numONull(valor) {
  if (valor === null || valor === undefined || valor === '') return 'NULL';
  const n = Number(valor);
  return Number.isFinite(n) ? String(n) : 'NULL';
}

/**
 * Crea de forma idempotente la tabla `envio_ruta` en SQLite.
 */
export async function asegurarTablaEnviosRuta(db) {
  await db.ejecutar(`
    CREATE TABLE IF NOT EXISTS envio_ruta (
      id_envio INTEGER PRIMARY KEY AUTOINCREMENT,
      id_ruta INTEGER,
      nombre_ruta TEXT NOT NULL,
      origen_texto TEXT,
      destino_texto TEXT,
      id_conductor INTEGER NOT NULL,
      nombre_conductor TEXT NOT NULL,
      email_conductor TEXT,
      id_vehiculo INTEGER,
      matricula_vehiculo TEXT,
      plataforma TEXT NOT NULL CHECK (plataforma IN ('GOOGLE_MAPS', 'APPLE_MAPS', 'WAZE', 'GPX')),
      url_enviada TEXT,
      distancia_km REAL DEFAULT 0,
      duracion_segundos INTEGER DEFAULT 0,
      paradas_tacografo INTEGER DEFAULT 0,
      estado_ruta TEXT NOT NULL DEFAULT 'COMPLETADA',
      enviado_en_utc TEXT NOT NULL
    );
  `);
}

/**
 * Registra un nuevo envío de ruta a una plataforma externa (marcada como COMPLETADA).
 */
export async function registrarEnvioRuta(db, datos = {}) {
  await asegurarTablaEnviosRuta(db);

  const plataforma = String(datos.plataforma || '').trim().toUpperCase();
  if (!IDS_PLATAFORMAS_VALIDAS.includes(plataforma)) {
    throw new RangeError(
      `Plataforma inválida: '${datos.plataforma}'. Válidas: ${IDS_PLATAFORMAS_VALIDAS.join(', ')}.`
    );
  }
  const idConductor = Number(datos.id_conductor);
  if (!Number.isInteger(idConductor) || idConductor <= 0) {
    throw new RangeError('id_conductor es obligatorio y debe ser un entero positivo.');
  }
  const nombreRuta = String(datos.nombre_ruta || '').trim();
  if (!nombreRuta) {
    throw new Error('nombre_ruta es obligatorio.');
  }
  const nombreConductor = String(datos.nombre_conductor || '').trim() || `Conductor #${idConductor}`;
  const enviadoEnUtc = datos.enviado_en_utc || new Date().toISOString();

  await db.ejecutar(`
    INSERT INTO envio_ruta (
      id_ruta, nombre_ruta, origen_texto, destino_texto,
      id_conductor, nombre_conductor, email_conductor,
      id_vehiculo, matricula_vehiculo,
      plataforma, url_enviada,
      distancia_km, duracion_segundos, paradas_tacografo,
      estado_ruta, enviado_en_utc
    ) VALUES (
      ${numONull(datos.id_ruta)},
      ${escSql(nombreRuta)},
      ${escSql(datos.origen_texto ?? null)},
      ${escSql(datos.destino_texto ?? null)},
      ${idConductor},
      ${escSql(nombreConductor)},
      ${escSql(datos.email_conductor ?? null)},
      ${numONull(datos.id_vehiculo)},
      ${escSql(datos.matricula_vehiculo ?? null)},
      ${escSql(plataforma)},
      ${escSql(datos.url_enviada ?? null)},
      ${Number(datos.distancia_km || 0)},
      ${Math.round(Number(datos.duracion_segundos || 0))},
      ${Math.round(Number(datos.paradas_tacografo || 0))},
      ${escSql(datos.estado_ruta || 'COMPLETADA')},
      ${escSql(enviadoEnUtc)}
    );
  `);

  const filas = await db.consultar('SELECT * FROM envio_ruta ORDER BY id_envio DESC LIMIT 1;');
  return filas[0] || null;
}

/**
 * Lista los viajes registrados respetando el control de acceso por rol:
 * - Si `sesion.rol !== 'ROL_ADMIN'`, solo devuelve los registros del propio conductor.
 * - Si `sesion.rol === 'ROL_ADMIN'`, devuelve todos y permite filtrar por `idConductor` y `plataforma`.
 */
export async function listarEnviosRuta(db, { sesion = null, idConductor = null, plataforma = null } = {}) {
  await asegurarTablaEnviosRuta(db);

  const where = [];
  const esAdmin = sesion?.rol === 'ROL_ADMIN';

  if (sesion && !esAdmin) {
    // Aislamiento estricto: un conductor solo puede ver sus propios viajes
    const idPropio = Number(sesion.id_usuario);
    if (!Number.isInteger(idPropio) || idPropio <= 0) return [];
    where.push(`id_conductor = ${idPropio}`);
  } else if (idConductor && Number(idConductor) > 0) {
    where.push(`id_conductor = ${Number(idConductor)}`);
  }

  if (plataforma && String(plataforma).toUpperCase() !== 'TODAS') {
    const platNorm = String(plataforma).trim().toUpperCase();
    if (IDS_PLATAFORMAS_VALIDAS.includes(platNorm)) {
      where.push(`plataforma = ${escSql(platNorm)}`);
    }
  }

  const sqlWhere = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  return db.consultar(`SELECT * FROM envio_ruta ${sqlWhere} ORDER BY enviado_en_utc DESC, id_envio DESC;`);
}

/**
 * Devuelve la lista de conductores con al menos un viaje registrado (solo para filtro admin).
 */
export async function listarConductoresConEnvios(db) {
  await asegurarTablaEnviosRuta(db);
  return db.consultar(`
    SELECT DISTINCT id_conductor, nombre_conductor, email_conductor
    FROM envio_ruta
    ORDER BY nombre_conductor ASC;
  `);
}
