/**
 * Tests unitarios de TTTRUCKS-107 (Subtarea 2 de TTTRUCKS-105):
 * Motor de exportación a CSV RFC 4180 con inyección de cabecera fiscal de `organizacion`.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { inicializarMatrizPermisos } from '../../src/auth/permisos.js';
import {
  FEATURE_FLAG_TTTRUCKS_107,
  escaparCeldaCsv,
  generarCsvCorporativo,
  exportarReporteACsv,
} from '../../src/reportes/exportador-csv.js';

const SCHEMA_SQL = readFileSync(resolve('sql/schema.sql'), 'utf8');

function crearDbConOrg() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(`
    INSERT INTO organizacion (cif, razon_social, direccion, cp, ciudad, provincia, telefono, email)
    VALUES ('B12345674', 'Transportes 3T Ibérica S.L.', 'Pol. Ind. Oeste 14', '30169', 'San Ginés', 'Murcia', '+34 968 123 456', 'info@3t.es');
    INSERT INTO usuario (username, password_hash, salt, nombre, apellidos, email, rol)
    VALUES ('admin1', 'h', 's', 'Jesús', 'Navarro', 'a@3t.es', 'ROL_ADMIN');
  `);
  return db;
}

describe('TTTRUCKS-105 Subtarea TTTRUCKS-107 — Exportador CSV Corporativo RFC 4180', () => {
  it('escapa delimitadores, comillas, saltos de línea y previene inyección de fórmulas', () => {
    assert.equal(FEATURE_FLAG_TTTRUCKS_107.flag, 'FF_TTTRUCKS_107_EXPORTADOR_CSV');
    assert.equal(escaparCeldaCsv('Normal', ';'), 'Normal');
    assert.equal(escaparCeldaCsv('A;B', ';'), '"A;B"');
    assert.equal(escaparCeldaCsv('Estación "Norte"', ';'), '"Estación ""Norte"""');
    assert.equal(escaparCeldaCsv('Linea1\nLinea2', ';'), '"Linea1\nLinea2"');
    assert.equal(escaparCeldaCsv('=SUM(A1:A2)', ';'), "'=SUM(A1:A2)");
    assert.equal(escaparCeldaCsv('-12.50', ';'), '-12.50');
    assert.equal(escaparCeldaCsv(null, ';'), '');
  });

  it('genera CSV RFC 4180 con BOM UTF-8, CRLF y cabecera fiscal completa de la organización', () => {
    const org = {
      id_organizacion: 1,
      razon_social: 'Transportes 3T Ibérica S.L.',
      cif: 'B12345674',
      direccion: 'Pol. Ind. Oeste 14',
      cp: '30169',
      ciudad: 'San Ginés',
      provincia: 'Murcia',
      telefono: '+34 968 123 456',
      email: 'info@3t.es',
    };

    const res = generarCsvCorporativo({
      organizacion: org,
      titulo: 'Consumos Mensuales Diciembre',
      tipoReporte: 'CONSUMOS',
      filtros: { desde: '2026-12-01', hasta: '2026-12-31' },
      fechaEmision: '2026-12-31T12:00:00.000Z',
      columnas: [
        { key: 'matricula', label: 'Matrícula' },
        { key: 'litros', label: 'Litros' },
        { key: 'importe', label: 'Importe (€)' },
      ],
      filas: [
        { matricula: '4821-MCD', litros: 300, importe: '440,70' },
        { matricula: '7390-NBJ', litros: 250, importe: '372,25' },
      ],
    });

    assert.equal(res.cabeceraFiscalIncluida, true);
    assert.equal(res.totalFilas, 2);
    assert.equal(res.nombreArchivo, '3t-consumos-mensuales-diciembre-2026-12-31.csv');
    assert.ok(res.csv.startsWith('\uFEFF'));
    assert.ok(res.csv.includes('RAZON_SOCIAL;Transportes 3T Ibérica S.L.\r\n'));
    assert.ok(res.csv.includes('CIF;B12345674\r\n'));
    assert.ok(res.csv.includes('TITULO_REPORTE;Consumos Mensuales Diciembre\r\n'));
    assert.ok(res.csv.includes('Matrícula;Litros;Importe (€)\r\n'));
    assert.ok(res.csv.includes('4821-MCD;300;440,70\r\n'));
  });

  it('exporta desde SQLite leyendo organizacion activa y guarda opcionalmente en tabla reporte', async () => {
    const db = crearDbConOrg();
    await inicializarMatrizPermisos(db);
    const sesion = { id_usuario: 1, username: 'admin1', rol: 'ROL_ADMIN', origen_sesion: 'test' };

    const res = await exportarReporteACsv(db, sesion, {
      titulo: 'Informe Rutas Diciembre',
      tipoReporte: 'RUTAS',
      columnas: ['ruta', 'km'],
      filas: [['Murcia -> Bilbao', 782]],
      guardarEnReporte: true,
    });

    assert.equal(res.organizacion.cif, 'B12345674');
    assert.equal(res.totalFilas, 1);
    assert.ok(res.reporte && res.reporte.id_reporte === 1);
    assert.ok(res.reporte.datos_csv.includes('B12345674'));

    assert.throws(
      () => generarCsvCorporativo({ columnas: ['a'], filas: [] }, { flags: { FF_TTTRUCKS_107_EXPORTADOR_CSV: false } }),
      /FF_TTTRUCKS_107_EXPORTADOR_CSV/
    );
  });
});
