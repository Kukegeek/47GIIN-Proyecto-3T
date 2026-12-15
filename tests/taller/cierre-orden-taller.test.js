/**
 * Pruebas unitarias e integración — TTTRUCKS-82 (Subtarea 2 de TTTRUCKS-80)
 * Cierre de órdenes de taller con imputación de costes, desglose de piezas y nuevo odómetro
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  FEATURE_FLAG_TTTRUCKS_82,
  verificarFlagCierreOrdenTaller,
  normalizarPiezasSustituidas,
  calcularDesgloseCosteTaller,
  cerrarOrdenTaller,
  resumirCostesTallerVehiculo,
  cerrarOrdenTallerAuditado,
} from '../../src/taller/cierre-orden-taller.js';
import { crearMantenimiento } from '../../src/taller/mantenimiento-crud.js';
import { crearVehiculo } from '../../src/flota/vehiculo-crud.js';
import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import { ForbiddenError } from '../../src/auth/guardias.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

async function crearEntorno() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  await inicializarMatrizPermisos(db);

  db.exec(`
    INSERT INTO usuario (username, password_hash, salt, nombre, rol)
    VALUES ('admin_t82', 'h1', 's1', 'Admin Taller', 'ROL_ADMIN'),
           ('cond_t82', 'h2', 's2', 'Conductor Taller', 'ROL_CONDUCTOR');
  `);
  const [admin] = db.prepare("SELECT * FROM usuario WHERE username = 'admin_t82'").all();
  const [conductor] = db.prepare("SELECT * FROM usuario WHERE username = 'cond_t82'").all();

  const vehiculo = await crearVehiculo(db, {
    matricula: '8200-TLR',
    marca: 'Scania',
    modelo: 'R500',
    mma: 40000,
    km_actuales: 150000,
    estado: 'ACTIVO',
  });

  return {
    db,
    vehiculo,
    sesionAdmin: { id_usuario: admin.id_usuario, username: admin.username, rol: 'ROL_ADMIN' },
    sesionConductor: { id_usuario: conductor.id_usuario, username: conductor.username, rol: 'ROL_CONDUCTOR' },
  };
}

describe('TTTRUCKS-80 Subtarea TTTRUCKS-82 - Cierre de Órdenes de Taller, Costes, Piezas y Odómetro', () => {
  it('expone feature flag FF_TTTRUCKS_82_CIERRE_ORDEN_TALLER y calcula desglose de piezas + mano de obra + IVA', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_82.flag, 'FF_TTTRUCKS_82_CIERRE_ORDEN_TALLER');
    assert.equal(verificarFlagCierreOrdenTaller({}), true);
    assert.throws(
      () => verificarFlagCierreOrdenTaller({ FF_TTTRUCKS_82_CIERRE_ORDEN_TALLER: false }),
      /FF_TTTRUCKS_82_CIERRE_ORDEN_TALLER/
    );

    const norm = normalizarPiezasSustituidas([
      { nombre: 'Filtro aceite Volvo/Scania', referencia: 'FIL-500', cantidad: 2, precio_unitario: 42.5 },
      { nombre: 'Aceite sintético 10W40 (20L)', referencia: 'OIL-20L', cantidad: 2, precio_unitario: 95.0 },
    ]);
    assert.equal(norm.totalUnidades, 4);
    assert.equal(norm.subtotalPiezas, 275);

    const desglose = calcularDesgloseCosteTaller({
      piezas_reemplazadas: norm.piezas,
      mano_obra_coste: 180,
      iva_pct: 21,
    });
    assert.equal(desglose.baseImponible, 455);
    assert.equal(desglose.ivaImporte, 95.55);
    assert.equal(desglose.costeTotal, 550.55);
  });

  it('cierra orden EN_TALLER transaccionalmente: imputa coste/piezas, actualiza odómetro, restaura ACTIVO y programa siguiente revisión', async () => {
    const { db, vehiculo } = await crearEntorno();

    const orden = await crearMantenimiento(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'ACEITE_FILTROS',
      descripcion: 'Revisión mayor 150.000 km',
      km_programado: 150000,
      estado: 'EN_TALLER',
      marcarVehiculoEnTaller: true,
    });

    const cierre = await cerrarOrdenTaller(db, orden.id_mantenimiento, {
      fecha_ejecucion: '2026-12-15',
      piezas_reemplazadas: [
        { nombre: 'Juego filtros motor', referencia: 'KIT-150K', cantidad: 1, precio_unitario: 120 },
        { nombre: 'Pastillas freno delanteras', referencia: 'BRK-40T', cantidad: 2, precio_unitario: 140 },
      ],
      mano_obra_coste: 200,
      iva_pct: 21,
      nuevo_odometro_km: 150420,
      proximo_km: 180420,
      programar_siguiente: true,
    });

    assert.equal(cierre.ordenCerrada.estado, 'COMPLETADO');
    assert.equal(cierre.ordenCerrada.coste, 726);
    assert.equal(cierre.ordenCerrada.proximo_km, 180420);
    assert.equal(cierre.ordenCerrada.piezas_lista.length, 2);
    assert.equal(cierre.vehiculo.km_actuales, 150420);
    assert.equal(cierre.vehiculo.estado, 'ACTIVO');
    assert.ok(cierre.siguienteOrden);
    assert.equal(cierre.siguienteOrden.km_programado, 180420);
    assert.equal(cierre.siguienteOrden.estado, 'PROGRAMADO');

    // No permite cerrar dos veces la misma orden
    await assert.rejects(
      () => cerrarOrdenTaller(db, orden.id_mantenimiento, { coste: 100 }),
      /ya se encuentra COMPLETADA/
    );
  });

  it('protege contra retroceso de odómetro y genera resumen financiero de costes de taller por vehículo', async () => {
    const { db, vehiculo } = await crearEntorno();

    const o1 = await crearMantenimiento(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'NEUMATICOS',
      descripcion: 'Sustitución 2 neumáticos eje direccional',
      km_programado: 150000,
    });

    await assert.rejects(
      () =>
        cerrarOrdenTaller(db, o1.id_mantenimiento, {
          nuevo_odometro_km: 145000, // inferior a 150000
          coste: 980,
        }),
      /no puede ser inferior/
    );

    await cerrarOrdenTaller(db, o1.id_mantenimiento, {
      fecha_ejecucion: '2026-12-12',
      nuevo_odometro_km: 151000,
      piezas_reemplazadas: [{ nombre: 'Neumático 315/80 R22.5', cantidad: 2, precio_unitario: 450 }],
      mano_obra_coste: 80,
      proximo_km: 231000,
    });

    const o2 = await crearMantenimiento(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'FRENOS',
      descripcion: 'Ajuste válvulas ABS',
      km_programado: 152000,
    });
    await cerrarOrdenTaller(db, o2.id_mantenimiento, {
      fecha_ejecucion: '2026-12-15',
      nuevo_odometro_km: 152200,
      coste: 220,
      intervalo_proximo_km: 40000,
    });

    const resumen = await resumirCostesTallerVehiculo(db, vehiculo.id_vehiculo);
    assert.equal(resumen.ordenesCompletadas, 2);
    assert.equal(resumen.costeTotal, 1200);
    assert.equal(resumen.costeMedio, 600);
    assert.equal(resumen.totalPiezasSustituidas, 2);
    assert.equal(resumen.costePorTipo.NEUMATICOS, 980);
    assert.equal(resumen.costePorTipo.FRENOS, 220);
  });

  it('RBAC y auditoría: bloquea cierre a ROL_CONDUCTOR (403) y registra UPDATE en log_auditoria para ROL_ADMIN', async () => {
    const { db, vehiculo, sesionAdmin, sesionConductor } = await crearEntorno();

    const orden = await crearMantenimiento(db, {
      id_vehiculo: vehiculo.id_vehiculo,
      tipo: 'PREVENTIVO',
      descripcion: 'Inspección general',
      km_programado: 151000,
    });

    await assert.rejects(
      () =>
        cerrarOrdenTallerAuditado(db, sesionConductor, orden.id_mantenimiento, {
          coste: 150,
          nuevo_odometro_km: 151100,
        }),
      ForbiddenError
    );

    const res = await cerrarOrdenTallerAuditado(db, sesionAdmin, orden.id_mantenimiento, {
      coste: 150,
      nuevo_odometro_km: 151100,
      proximo_km: 171100,
    });
    assert.equal(res.ordenCerrada.estado, 'COMPLETADO');

    const logs = db
      .prepare("SELECT accion, entidad FROM log_auditoria WHERE entidad = 'mantenimiento'")
      .all();
    assert.equal(logs.length, 1);
    assert.equal(logs[0].accion, 'UPDATE');
  });
});
