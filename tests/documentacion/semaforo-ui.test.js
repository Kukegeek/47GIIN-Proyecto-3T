/**
 * Pruebas unitarias y de integración — TTTRUCKS-66 (Subtarea 3 de TTTRUCKS-63)
 * Interfaz visual tipo semáforo con filtros por estado de urgencia documental y vehículo,
 * renderizado HTML seguro (anti-XSS), carga desde SQLite, suscripción reactiva y feature flag.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FEATURE_FLAG_TTTRUCKS_66,
  PanelSemaforoDocumental,
  escaparHtmlDocumental,
  renderizarPanelSemaforoHtml,
} from '../../src/documentacion/semaforo-ui.js';

function crearBaseUiSemaforo() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(resolve(process.cwd(), 'sql/schema.sql'), 'utf8'));
  db.exec(`
    INSERT INTO vehiculo (matricula, marca, modelo, mma) VALUES
      ('1111-AAA', 'Volvo', 'FH 500', 40.0),
      ('2222-BBB', 'Scania', 'R 450', 40.0);

    INSERT INTO documento (id_vehiculo, tipo_documento, numero_poliza_o_doc, fecha_vencimiento, estado_semaforo, activo) VALUES
      (1, 'ITV', 'ITV-1111', '2026-12-24', 'AMARILLO', 1),
      (1, 'SEGURO', 'SEG-1111', '2027-07-01', 'VERDE', 1),
      (2, 'TACOGRAFO_CALIBRACION', 'TAC-2222', '2026-11-20', 'ROJO', 1),
      (2, 'ITV', '<script>alert(1)</script>', '2026-12-18', 'AMARILLO', 1);
  `);
  return db;
}

describe('TTTRUCKS-63 Subtarea TTTRUCKS-66 - Interfaz visual tipo semáforo con filtros', () => {
  const FECHA_REF = '2026-12-09T09:00:00.000Z';
  let db;

  beforeEach(() => {
    db = crearBaseUiSemaforo();
  });

  it('expone feature flag FF_TTTRUCKS_66_UI_SEMAFORO y bloquea si está deshabilitado', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_66.flag, 'FF_TTTRUCKS_66_UI_SEMAFORO');
    assert.throws(
      () => new PanelSemaforoDocumental({ flags: { FF_TTTRUCKS_66_UI_SEMAFORO: false } }),
      /FF_TTTRUCKS_66_UI_SEMAFORO.*deshabilitado/i
    );
  });

  it('carga desde SQLite, calcula contadores tri-color y aplica filtros combinables por urgencia, vehículo y tipo', async () => {
    const panel = new PanelSemaforoDocumental({ fechaReferencia: FECHA_REF });
    const eventos = [];
    panel.suscribir((e) => eventos.push(e.evento));

    const vistaInicial = await panel.cargarDesdeDB(db);
    assert.equal(vistaInicial.contadoresGlobales.total, 4);
    assert.equal(vistaInicial.contadoresGlobales.rojo, 1);
    assert.equal(vistaInicial.contadoresGlobales.amarillo, 2);
    assert.equal(vistaInicial.contadoresGlobales.verde, 1);
    assert.equal(vistaInicial.vehiculosDisponibles.length, 2);
    // Orden por prioridad: ROJO primero
    assert.equal(vistaInicial.documentosVisibles[0].estado_visual, 'ROJO');

    // Filtrar por estado AMARILLO
    const soloAmarillo = panel.filtrarPorEstado('AMARILLO');
    assert.equal(soloAmarillo.totalVisibles, 2);
    assert.ok(soloAmarillo.documentosVisibles.every((d) => d.estado_visual === 'AMARILLO'));

    // Combinar con filtro por vehículo #1 (1111-AAA)
    const amarilloVeh1 = panel.filtrarPorVehiculo(1);
    assert.equal(amarilloVeh1.totalVisibles, 1);
    assert.equal(amarilloVeh1.documentosVisibles[0].numero_poliza_o_doc, 'ITV-1111');

    // Limpiar filtros y filtrar por búsqueda textual + tipo
    panel.limpiarFiltros();
    const soloItv = panel.filtrarPorTipoDocumento('ITV');
    assert.equal(soloItv.totalVisibles, 2);

    const buscaMat = panel.filtrarPorBusqueda('2222-BBB');
    assert.equal(buscaMat.totalVisibles, 1);
    assert.equal(buscaMat.documentosVisibles[0].id_vehiculo, 2);

    assert.ok(eventos.includes('documentos:cargados'));
    assert.ok(eventos.includes('filtro:estado'));
    assert.ok(eventos.includes('filtro:vehiculo'));
  });

  it('renderiza HTML accesible del panel semáforo, monta en contenedor DOM y escapa XSS', async () => {
    const panel = new PanelSemaforoDocumental({ fechaReferencia: FECHA_REF });
    const contenedorDom = { innerHTML: '' };

    panel.montarEn(contenedorDom);
    await panel.cargarDesdeDB(db);

    const html = panel.renderizarHtml();
    assert.equal(contenedorDom.innerHTML, html);
    assert.match(html, /data-count-rojo="1"/);
    assert.match(html, /data-count-amarillo="2"/);
    assert.match(html, /data-count-verde="1"/);
    assert.match(html, /1111-AAA/);
    assert.match(html, /2222-BBB/);
    assert.equal(html.includes('<script>'), false, 'Debe escapar etiquetas script para prevenir XSS');
    assert.ok(html.includes(escaparHtmlDocumental('<script>alert(1)</script>')));

    // Renderizado con estado vacío al filtrar una combinación sin resultados
    panel.filtrarPorEstado('ROJO');
    panel.filtrarPorVehiculo(1);
    const htmlVacio = renderizarPanelSemaforoHtml(panel.obtenerVista());
    assert.match(htmlVacio, /No hay documentos que coincidan/i);
  });
});
