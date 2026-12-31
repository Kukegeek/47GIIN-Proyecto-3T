/**
 * Motor de exportación a CSV con serialización RFC 4180 e inyección de cabecera fiscal corporativa
 * Componente: M11-Reportes | Tarea: TTTRUCKS-107 (Subtarea 2 de TTTRUCKS-105)
 *
 * Reutiliza `construirCabeceraInforme` (`src/organizacion/personalizacion.js`) para inyectar
 * razón social, CIF, dirección fiscal y contacto de la entidad `organizacion`.
 * Feature flag: `FF_TTTRUCKS_107_EXPORTADOR_CSV`
 */

import { obtenerOrganizacionActiva, obtenerOrganizacionPorId } from '../organizacion/organizacion.js';
import { construirCabeceraInforme } from '../organizacion/personalizacion.js';
import { crearReporteAuditado } from './reporte-crud.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-107 */
export const FEATURE_FLAG_TTTRUCKS_107 = Object.freeze({
  flag: 'FF_TTTRUCKS_107_EXPORTADOR_CSV',
  subtarea: 'TTTRUCKS-107',
  historia: 'TTTRUCKS-105',
  componente: 'M11-Reportes',
  habilitadoPorDefecto: true,
});

export const CONFIG_CSV_DEFECTO = Object.freeze({
  delimitador: ';', // Estándar para Excel en configuración regional española
  saltoLinea: '\r\n', // RFC 4180
  incluirBomUtf8: true,
  incluirCabeceraFiscal: true,
  protegerInyeccionFormula: true,
});

export function verificarFlagExportadorCsv(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_107.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_107.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_107.flag} (TTTRUCKS-107) deshabilitado.`
      );
    }
  }
  return true;
}

/**
 * Escapa un valor individual según RFC 4180 y previene inyección de fórmulas en hojas de cálculo.
 */
export function escaparCeldaCsv(
  valor,
  delimitador = CONFIG_CSV_DEFECTO.delimitador,
  { protegerInyeccionFormula = CONFIG_CSV_DEFECTO.protegerInyeccionFormula } = {}
) {
  if (valor === null || valor === undefined) return '';
  let texto = valor instanceof Date ? valor.toISOString() : String(valor);

  if (protegerInyeccionFormula && typeof valor === 'string' && texto.length > 0) {
    const primerChar = texto[0];
    const esNumeroNegativo = /^-\d+(?:[.,]\d+)?$/.test(texto.trim());
    if (['=', '+', '-', '@', '\t', '\r'].includes(primerChar) && !esNumeroNegativo) {
      texto = `'${texto}`;
    }
  }

  const requiereComillas =
    texto.includes(delimitador) ||
    texto.includes('"') ||
    texto.includes('\n') ||
    texto.includes('\r');

  if (requiereComillas) {
    return `"${texto.replace(/"/g, '""')}"`;
  }
  return texto;
}

/**
 * Serializa una fila de valores a una línea CSV RFC 4180.
 */
export function serializarFilaCsv(valores = [], delimitador = CONFIG_CSV_DEFECTO.delimitador, opciones = {}) {
  return valores.map((v) => escaparCeldaCsv(v, delimitador, opciones)).join(delimitador);
}

/**
 * Construye las líneas de cabecera fiscal corporativa a partir del modelo canónico de `organizacion`.
 */
export function construirBloqueCabeceraFiscalCsv(
  organizacion,
  {
    titulo = 'Reporte Operativo',
    tipoReporte = 'MIXTO',
    filtros = null,
    delimitador = CONFIG_CSV_DEFECTO.delimitador,
    fechaEmision = null,
  } = {}
) {
  const cabecera = construirCabeceraInforme(organizacion);
  const emision = fechaEmision || cabecera.presentacion.fecha_emision_utc || new Date().toISOString();

  const lineas = [
    serializarFilaCsv(['RAZON_SOCIAL', cabecera.empresa.razon_social], delimitador),
    serializarFilaCsv(['CIF', cabecera.empresa.cif], delimitador),
    serializarFilaCsv(['DIRECCION_FISCAL', cabecera.empresa.direccion_completa], delimitador),
    serializarFilaCsv(['CONTACTO', cabecera.empresa.contacto], delimitador),
    serializarFilaCsv(['TITULO_REPORTE', titulo], delimitador),
    serializarFilaCsv(['TIPO_REPORTE', String(tipoReporte).toUpperCase()], delimitador),
    serializarFilaCsv(['FECHA_EMISION_UTC', emision], delimitador),
  ];

  if (filtros && typeof filtros === 'object' && Object.keys(filtros).length > 0) {
    lineas.push(serializarFilaCsv(['FILTROS', JSON.stringify(filtros)], delimitador));
  }

  return lineas;
}

/**
 * Serializa un conjunto de columnas y filas en un documento CSV completo RFC 4180
 * con cabecera fiscal opcional de la organización.
 *
 * @param {object} entrada
 * @param {Array<{ key: string, label?: string }|string>} entrada.columnas
 * @param {Array<object|Array>} entrada.filas
 * @param {object} [entrada.organizacion]
 * @param {string} [entrada.titulo]
 * @param {string} [entrada.tipoReporte]
 * @param {object} [entrada.filtros]
 * @param {object} [opciones]
 * @returns {{ csv: string, nombreArchivo: string, totalFilas: number, cabeceraFiscalIncluida: boolean }}
 */
export function generarCsvCorporativo(
  {
    columnas = [],
    filas = [],
    organizacion = null,
    titulo = 'Reporte Operativo',
    tipoReporte = 'MIXTO',
    filtros = null,
    fechaEmision = null,
  } = {},
  opciones = {}
) {
  verificarFlagExportadorCsv(opciones.flags);

  if (!Array.isArray(columnas) || columnas.length === 0) {
    throw new RangeError('Se requiere al menos una columna para generar el CSV.');
  }
  if (!Array.isArray(filas)) {
    throw new TypeError('filas debe ser un array.');
  }

  const cfg = { ...CONFIG_CSV_DEFECTO, ...opciones };
  const eol = cfg.saltoLinea;
  const delim = cfg.delimitador;

  const colsNorm = columnas.map((c) =>
    typeof c === 'string' ? { key: c, label: c } : { key: c.key, label: c.label || c.key }
  );

  const lineas = [];
  let cabeceraFiscalIncluida = false;

  if (cfg.incluirCabeceraFiscal && organizacion) {
    lineas.push(
      ...construirBloqueCabeceraFiscalCsv(organizacion, {
        titulo,
        tipoReporte,
        filtros,
        delimitador: delim,
        fechaEmision,
      })
    );
    lineas.push(''); // Separador visual entre cabecera fiscal y tabla de datos
    cabeceraFiscalIncluida = true;
  }

  // Fila de encabezados de columna
  lineas.push(serializarFilaCsv(colsNorm.map((c) => c.label), delim, cfg));

  // Filas de datos
  for (const fila of filas) {
    const vals = Array.isArray(fila)
      ? colsNorm.map((_, idx) => fila[idx])
      : colsNorm.map((c) => (fila && typeof fila === 'object' ? fila[c.key] : ''));
    lineas.push(serializarFilaCsv(vals, delim, cfg));
  }

  const cuerpo = lineas.join(eol) + eol;
  const csv = cfg.incluirBomUtf8 ? `\uFEFF${cuerpo}` : cuerpo;

  const slug = String(titulo || tipoReporte)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'reporte';
  const fechaTag = String(fechaEmision || new Date().toISOString()).slice(0, 10);

  return {
    csv,
    nombreArchivo: `3t-${slug}-${fechaTag}.csv`,
    totalFilas: filas.length,
    cabeceraFiscalIncluida,
  };
}

/**
 * Genera el CSV corporativo leyendo la organización directamente desde SQLite y,
 * opcionalmente, persiste el reporte generado en la tabla `reporte` (CRUD 15).
 */
export async function exportarReporteACsv(db, sesion, entrada = {}, opciones = {}) {
  verificarFlagExportadorCsv(opciones.flags);

  const org = entrada.id_organizacion
    ? await obtenerOrganizacionPorId(db, Number(entrada.id_organizacion))
    : await obtenerOrganizacionActiva(db);

  if (!org) {
    throw new Error('No se encontró una organización activa para inyectar la cabecera fiscal en el CSV.');
  }

  const resultado = generarCsvCorporativo(
    {
      ...entrada,
      organizacion: org,
    },
    opciones
  );

  let reporteGuardado = null;
  if (entrada.guardarEnReporte && sesion) {
    reporteGuardado = await crearReporteAuditado(
      db,
      sesion,
      {
        id_usuario: sesion.id_usuario,
        id_organizacion: org.id_organizacion,
        titulo: entrada.titulo || 'Reporte Exportado CSV',
        tipo_reporte: entrada.tipoReporte || entrada.tipo_reporte || 'MIXTO',
        filtros: entrada.filtros || {},
        kpis: entrada.kpis || null,
        datos_csv: resultado.csv,
      },
      opciones
    );
  }

  return {
    ...resultado,
    organizacion: {
      id_organizacion: org.id_organizacion,
      razon_social: org.razon_social,
      cif: org.cif,
    },
    reporte: reporteGuardado,
  };
}
