/**
 * Tests de Integración Tacógrafo + Incidencias + Taller — TTTRUCKS-87 (Subtarea 3 de TTTRUCKS-84)
 * Valida la interoperabilidad completa entre los módulos del Sprint 3 y Sprint 2:
 *   1. Planificación de tacógrafo CE 561/2006 + incidencia climática/operativa -> regularización
 *      justificada (art. 12 CE 561/2006) auditada en `reg_tacografo` y `log_auditoria`
 *   2. Ruta completada -> incremento automático de odómetro -> alerta preventiva de mantenimiento
 *      -> ingreso del vehículo en `EN_TALLER` -> bloqueo de asignación a nuevas rutas activas
 *   3. Cierre transaccional de orden de taller (costes, piezas, nuevo odómetro y próximo km) ->
 *      restauración automática a `ACTIVO` -> vehículo nuevamente asignable a ruta y trazabilidad RBAC/auditoría
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import { ForbiddenError } from '../../src/auth/guardias.js';
import { crearVehiculo } from '../../src/flota/vehiculo-crud.js';
import { asignarConjuntoARuta } from '../../src/flota/vinculacion-flota.js';
import { crearRuta } from '../../src/rutas/ruta-crud.js';
import { crearHitoRuta } from '../../src/rutas/hito-ruta-crud.js';
import { crearClimaHito } from '../../src/clima/clima-hito-crud.js';
import { calcularYPersistirTacografoRuta } from '../../src/tacografo/planificador-tacografo.js';
import {
  regularizarRegistroTacografoAuditado,
  obtenerRegistroTacografoPorId,
} from '../../src/tacografo/reg-tacografo-crud.js';
import {
  crearMantenimientoAuditado,
  consultarHistorialVehiculo,
} from '../../src/taller/mantenimiento-crud.js';
import { cerrarOrdenTallerAuditado } from '../../src/taller/cierre-orden-taller.js';
import {
  GestorNotificacionesMantenimiento,
  evaluarAlertasMantenimientoVehiculo,
} from '../../src/taller/alertas-mantenimiento.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

async function crearEntornoIntegrado() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  await inicializarMatrizPermisos(db);

  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol)
    VALUES ('admin_int87', 'h1', 's1', 'Jefe Flota', 'ROL_ADMIN'),
           ('cond_int87', 'h2', 's2', 'Conductor Ruta', 'ROL_CONDUCTOR');
  `);
  const [admin] = db.prepare("SELECT * FROM usuario WHERE username = 'admin_int87'").all();
  const [conductor] = db.prepare("SELECT * FROM usuario WHERE username = 'cond_int87'").all();

  const vehiculo = await crearVehiculo(db, {
    matricula: '8700-INT',
    marca: 'Mercedes-Benz',
    modelo: 'Actros 1851',
    mma: 40000,
    km_actuales: 249100,
    id_conductor: conductor.id_usuario,
  });

  return {
    db,
    admin,
    conductor,
    vehiculo,
    sesionAdmin: { id_usuario: admin.id_usuario, username: admin.username, rol: 'ROL_ADMIN' },
    sesionConductor: { id_usuario: conductor.id_usuario, username: conductor.username, rol: 'ROL_CONDUCTOR' },
  };
}

describe('TTTRUCKS-84 Subtarea TTTRUCKS-87 - Integración Tacógrafo CE 561/2006, Incidencias y Órdenes de Taller', () => {
  it('Fase 1: ruta con alerta meteorológica ROJA e incidencia de conducción -> regularización justificada art. 12 en reg_tacografo y auditoría', async () => {
    const { db, conductor, vehiculo, sesionAdmin } = await crearEntornoIntegrado();

    const ruta = await crearRuta(db, {
      id_usuario: conductor.id_usuario,
      id_vehiculo: vehiculo.id_vehiculo,
      nombre_ruta: 'Integración S3 Madrid - Bilbao',
      origen_texto: 'Madrid',
      origen_lat: 40.4168,
      origen_lon: -3.7038,
      destino_texto: 'Bilbao',
      destino_lat: 43.263,
      destino_lon: -2.935,
      distancia_km: 400,
      duracion_segundos: 5 * 3600,
      fecha_salida: '2026-12-15T07:00:00.000Z',
    });

    const hitoPuerto = await crearHitoRuta(db, {
      id_ruta: ruta.id_ruta,
      orden: 1,
      tipo_hito: 'PARADA',
      poblacion: 'Puerto de Somosierra',
      lat: 41.1325,
      lon: -3.5818,
      eta_estimada: '2026-12-15T09:00:00.000Z',
    });

    // Incidencia meteorológica ROJA en el puerto
    const alertaClima = await crearClimaHito(db, {
      id_hito: hitoPuerto.id_hito,
      temperatura: -4.2,
      viento_kmh: 88,
      precipitacion_mm: 24,
      prob_nieve: 90,
      niebla: 1,
      nivel_alerta: 'ROJO',
      descripcion_tiempo: 'Ventisca intensa y corte temporal en puerto',
    });
    assert.equal(alertaClima.nivel_alerta, 'ROJO');

    // Planificar y persistir tacógrafo para la ruta de 5h
    const { registrosGuardados } = await calcularYPersistirTacografoRuta(db, ruta.id_ruta, {
      id_usuario: conductor.id_usuario,
    });
    const primerTramo = registrosGuardados[0];
    assert.equal(primerTramo.tipo_actividad, 'CONDUCCION');

    // El temporal obliga a prolongar 15 min el primer tramo hasta área de servicio segura (art. 12 CE 561/2006)
    const regularizado = await regularizarRegistroTacografoAuditado(
      db,
      sesionAdmin,
      primerTramo.id_tacografo,
      {
        duracion_segundos: primerTramo.duracion_segundos + 900,
        motivo_regularizacion: 'Art. 12 CE 561/2006: alerta climática ROJA en Somosierra, desvío a área segura',
      }
    );

    const verificado = await obtenerRegistroTacografoPorId(db, regularizado.id_tacografo);
    assert.equal(verificado.duracion_segundos, 17100);
    assert.match(verificado.motivo_regularizacion, /Art\. 12 CE 561\/2006/);

    const logsTac = db
      .prepare("SELECT accion, entidad FROM log_auditoria WHERE entidad = 'reg_tacografo'")
      .all();
    assert.equal(logsTac.length, 1);
    assert.equal(logsTac[0].accion, 'UPDATE');
  });

  it('Fase 2 y 3: ruta completada dispara alerta preventiva -> vehículo entra EN_TALLER (bloquea rutas) -> cierre orden restaura ACTIVO y actualiza umbral', async () => {
    const { db, conductor, vehiculo, sesionAdmin, sesionConductor } = await crearEntornoIntegrado();

    // 1. Programar revisión preventiva a los 250.000 km (vehículo está en 249.100 km)
    const ordenPreventiva = await crearMantenimientoAuditado(db, sesionAdmin, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'ACEITE_FILTROS',
      descripcion: 'Mantenimiento preventivo 250.000 km y revisión tacógrafo',
      km_programado: 250000,
      fecha_programada: '2027-01-10',
    });

    // 2. Completar ruta de 750 km -> odómetro pasa de 249.100 a 249.850 km -> faltan 150 km -> URGENTE (NARANJA)
    const rutaCompletada = await crearRuta(db, {
      id_usuario: conductor.id_usuario,
      id_vehiculo: vehiculo.id_vehiculo,
      nombre_ruta: 'Murcia - Bilbao',
      origen_texto: 'Murcia',
      origen_lat: 37.9922,
      origen_lon: -1.1307,
      destino_texto: 'Bilbao',
      destino_lat: 43.263,
      destino_lon: -2.935,
      distancia_km: 750,
      duracion_segundos: 32000,
      fecha_salida: '2026-12-15T06:00:00.000Z',
    });

    const alertasRecibidas = [];
    const gestorAlertas = new GestorNotificacionesMantenimiento(db, {
      fechaReferenciaUtc: '2026-12-15',
    });
    gestorAlertas.suscribir((a) => alertasRecibidas.push(a));

    const resRuta = await gestorAlertas.registrarRutaCompletada(rutaCompletada.id_ruta, {
      sesion: sesionAdmin,
    });
    assert.equal(resRuta.kmNuevo, 249850);
    assert.equal(alertasRecibidas.length, 1);
    assert.equal(alertasRecibidas[0].nivel, 'URGENTE');

    // 3. Ingresar vehículo en taller (EN_TALLER -> vehiculo.estado = 'TALLER')
    const ordenTaller = await crearMantenimientoAuditado(db, sesionAdmin, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'TACOGRAFO_REVISION',
      descripcion: 'Entrada a taller por alerta urgente 250k + calibración tacógrafo',
      km_programado: 250000,
      estado: 'EN_TALLER',
      marcarVehiculoEnTaller: true,
    });

    // Mientras esté en TALLER, no se puede asignar a una nueva ruta
    const rutaSiguiente = await crearRuta(db, {
      id_usuario: conductor.id_usuario,
      nombre_ruta: 'Bilbao - Valencia',
      origen_texto: 'Bilbao',
      origen_lat: 43.263,
      origen_lon: -2.935,
      destino_texto: 'Valencia',
      destino_lat: 39.4699,
      destino_lon: -0.3763,
      distancia_km: 610,
      duracion_segundos: 24000,
      fecha_salida: '2026-12-16T08:00:00.000Z',
    });

    await assert.rejects(
      () => asignarConjuntoARuta(db, rutaSiguiente.id_ruta, { id_vehiculo: vehiculo.id_vehiculo }),
      /TALLER|no está operativa/i
    );

    // RBAC: ROL_CONDUCTOR no puede cerrar la orden de taller
    await assert.rejects(
      () =>
        cerrarOrdenTallerAuditado(db, sesionConductor, ordenTaller.id_mantenimiento, {
          coste: 640,
          nuevo_odometro_km: 249900,
        }),
      ForbiddenError
    );

    // 4. ROL_ADMIN cierra ambas órdenes de taller con costes, piezas y próximo umbral 280.000 km
    await cerrarOrdenTallerAuditado(db, sesionAdmin, ordenPreventiva.id_mantenimiento, {
      fecha_ejecucion: '2026-12-15',
      coste: 480,
      piezas_reemplazadas: [{ nombre: 'Kit mantenimiento 250k', cantidad: 1, precio_unitario: 310 }],
      nuevo_odometro_km: 249900,
      proximo_km: 280000,
    });

    const cierreTaller = await cerrarOrdenTallerAuditado(db, sesionAdmin, ordenTaller.id_mantenimiento, {
      fecha_ejecucion: '2026-12-15',
      piezas_reemplazadas: [{ nombre: 'Sensor velocidad tacógrafo VDO', cantidad: 1, precio_unitario: 195 }],
      mano_obra_coste: 120,
      iva_pct: 21,
      nuevo_odometro_km: 249900,
      proximo_km: 280000,
      programar_siguiente: true,
    });

    // Vehículo vuelve automáticamente a ACTIVO
    assert.equal(cierreTaller.vehiculo.estado, 'ACTIVO');
    assert.equal(cierreTaller.vehiculo.km_actuales, 249900);

    // Ahora sí puede asignarse a la nueva ruta y planificar su tacógrafo
    const asignacion = await asignarConjuntoARuta(db, rutaSiguiente.id_ruta, { id_vehiculo: vehiculo.id_vehiculo });
    assert.equal(asignacion.asignada, true);
    assert.equal(asignacion.ruta.id_vehiculo, vehiculo.id_vehiculo);

    // Ya no existen alertas urgentes (próxima revisión a 30.100 km vista)
    const postAlertas = await evaluarAlertasMantenimientoVehiculo(db, vehiculo.id_vehiculo, {
      fechaReferenciaUtc: '2026-12-15',
    });
    assert.equal(postAlertas.totalAlertas, 0);

    // Historial completo de taller y auditoría inmutable verificados
    const historial = await consultarHistorialVehiculo(db, vehiculo.id_vehiculo);
    assert.equal(historial.contadores.COMPLETADO, 2);
    assert.equal(historial.contadores.PROGRAMADO, 1);
    assert.ok(historial.costeAcumulado > 800);

    const logsAudit = db
      .prepare("SELECT entidad, accion FROM log_auditoria WHERE entidad IN ('mantenimiento', 'vehiculo')")
      .all();
    assert.ok(logsAudit.length >= 5);
  });
});
