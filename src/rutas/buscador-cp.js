/**
 * Buscador Local de Códigos Postales y Poblaciones de España (zipcodes/ES.json)
 * Componente: M01-Rutas | Tarea: TTTRUCKS-55 (Subtarea 1 de TTTRUCKS-54)
 *
 * Indexa el dataset local de códigos postales y poblaciones de España (`zipcodes/ES.json`)
 * para proporcionar búsqueda instantánea offline (Local-First) por código postal exacto,
 * prefijo de CP, nombre de población/municipio/provincia (insensible a tildes y mayúsculas)
 * y resolución geográfica más cercana por coordenadas WGS-84.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { calcularDistanciaHaversine, validarCoordenada } from './haversine.js';
import { identificarZonaGeografica, ZONAS_GEOGRAFICAS } from './tortuosity.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Ruta absoluta por defecto al dataset oficial local de códigos postales de España */
export const RUTA_DATASET_ES_DEFECTO = resolve(__dirname, '../../zipcodes/ES.json');

/** Límite por defecto de resultados devueltos por búsqueda */
export const LIMITE_RESULTADOS_DEFECTO = 15;

/** Límite máximo de resultados permitidos en una consulta interactiva */
export const LIMITE_RESULTADOS_MAX = 100;

/** Patrón canónico de código postal español (5 dígitos: 01000-52999) */
export const PATRON_CP_ESPANA = /^(?:0[1-9]|[1-4]\d|5[0-2])\d{3}$/;

/** Caché en memoria del índice por defecto para evitar re-parsear ES.json en cada consulta */
let instanciaDefectoCache = null;

/**
 * Normaliza una cadena eliminando diacríticos/tildes, pasando a minúsculas y colapsando espacios.
 *
 * @param {unknown} texto
 * @returns {string}
 */
export function normalizarTextoBusqueda(texto) {
  if (texto == null) return '';
  return String(texto)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Valida si una cadena corresponde a un código postal español válido de 5 dígitos (01000–52999).
 *
 * @param {unknown} cp
 * @returns {boolean}
 */
export function esCodigoPostalEspanaValido(cp) {
  if (typeof cp !== 'string' && typeof cp !== 'number') return false;
  return PATRON_CP_ESPANA.test(String(cp).trim());
}

/**
 * Aplana la estructura jerárquica de `zipcodes/ES.json` (CCAA -> Provincia -> Municipio -> places)
 * o normaliza un array plano de registros ya preprocesados.
 *
 * @param {object|Array<object>} fuente - JSON jerárquico de ES.json o array de registros
 * @returns {Array<object>} Lista normalizada de poblaciones con metadatos geográficos y de búsqueda
 */
export function aplanarDatasetEspanya(fuente) {
  if (!fuente) {
    throw new TypeError('La fuente de datos geográficos de España es obligatoria.');
  }

  const registros = [];

  if (Array.isArray(fuente)) {
    for (const item of fuente) {
      if (!item || typeof item !== 'object') continue;
      const lat = Number(item.lat ?? item.latitude);
      const lon = Number(item.lon ?? item.lng ?? item.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const cp = String(item.cp ?? item.postal_code ?? '').trim();
      const poblacion = String(item.poblacion ?? item.place_name ?? item.nombre ?? '').trim();
      if (!cp && !poblacion) continue;

      const municipio = String(item.municipio ?? poblacion).trim();
      const provincia = String(item.provincia ?? '').trim();
      const comunidad = String(item.comunidad ?? '').trim();
      const { zona, subzona } = identificarZonaGeografica({ lat, lon });

      registros.push(
        construirRegistroNormalizado({
          cp,
          poblacion,
          municipio,
          provincia,
          comunidad,
          lat,
          lon,
          accuracy: item.accuracy ?? null,
          zona,
          subzona,
        })
      );
    }
    return registros;
  }

  function recorrer(nodo, comunidad = '', provincia = '', municipio = '') {
    if (!nodo || typeof nodo !== 'object') return;
    const comActual = nodo.level === 1 ? String(nodo.name || '').trim() : comunidad;
    const provActual = nodo.level === 2 ? String(nodo.name || '').trim() : provincia;
    const munActual = nodo.level === 3 ? String(nodo.name || '').trim() : municipio;

    if (Array.isArray(nodo.places)) {
      for (const p of nodo.places) {
        const lat = Number(p?.latitude);
        const lon = Number(p?.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

        const cp = String(p.postal_code ?? '').trim();
        const poblacion = String(p.place_name ?? munActual ?? '').trim();
        if (!cp && !poblacion) continue;

        const { zona, subzona } = identificarZonaGeografica({ lat, lon });
        registros.push(
          construirRegistroNormalizado({
            cp,
            poblacion,
            municipio: munActual || poblacion,
            provincia: provActual,
            comunidad: comActual,
            lat,
            lon,
            accuracy: p.accuracy ?? null,
            zona,
            subzona,
          })
        );
      }
    }

    if (Array.isArray(nodo.subdivisions)) {
      for (const sub of nodo.subdivisions) {
        recorrer(sub, comActual, provActual, munActual);
      }
    }
  }

  recorrer(fuente);
  return registros;
}

function construirRegistroNormalizado({
  cp,
  poblacion,
  municipio,
  provincia,
  comunidad,
  lat,
  lon,
  accuracy,
  zona,
  subzona,
}) {
  const poblacionNorm = normalizarTextoBusqueda(poblacion);
  const municipioNorm = normalizarTextoBusqueda(municipio);
  const provinciaNorm = normalizarTextoBusqueda(provincia);
  const comunidadNorm = normalizarTextoBusqueda(comunidad);
  const partesEtiqueta = [cp, poblacion];
  if (provincia && normalizarTextoBusqueda(provincia) !== poblacionNorm) {
    partesEtiqueta.push(`(${provincia})`);
  }

  return Object.freeze({
    cp,
    poblacion,
    municipio,
    provincia,
    comunidad,
    lat,
    lon,
    accuracy,
    zona,
    subzona,
    etiqueta: partesEtiqueta.filter(Boolean).join(' '),
    _poblacionNorm: poblacionNorm,
    _municipioNorm: municipioNorm,
    _provinciaNorm: provinciaNorm,
    _comunidadNorm: comunidadNorm,
  });
}

function proyectarSalida(registro, extras = {}) {
  return {
    cp: registro.cp,
    poblacion: registro.poblacion,
    municipio: registro.municipio,
    provincia: registro.provincia,
    comunidad: registro.comunidad,
    lat: registro.lat,
    lon: registro.lon,
    zona: registro.zona,
    subzona: registro.subzona,
    etiqueta: registro.etiqueta,
    ...extras,
  };
}

/**
 * Motor de búsqueda local indexado para códigos postales y poblaciones de España.
 */
export class BuscadorLocalCP {
  /**
   * @param {object|Array<object>} fuenteDatos - Contenido JSON de ES.json o array de registros
   */
  constructor(fuenteDatos) {
    const inicio = performance.now();
    this._registros = aplanarDatasetEspanya(fuenteDatos);

    /** @type {Map<string, Array<object>>} */
    this._indicePorCp = new Map();
    /** @type {Map<string, Array<object>>} */
    this._indicePorPrefijo2 = new Map();

    for (const reg of this._registros) {
      if (reg.cp) {
        let lista = this._indicePorCp.get(reg.cp);
        if (!lista) {
          lista = [];
          this._indicePorCp.set(reg.cp, lista);
        }
        lista.push(reg);

        const pref2 = reg.cp.slice(0, 2);
        let listaPref = this._indicePorPrefijo2.get(pref2);
        if (!listaPref) {
          listaPref = [];
          this._indicePorPrefijo2.set(pref2, listaPref);
        }
        listaPref.push(reg);
      }
    }

    this._tiempoIndexacionMs = Number((performance.now() - inicio).toFixed(2));
  }

  /**
   * Crea una instancia cargando directamente un archivo JSON en disco (`zipcodes/ES.json`).
   *
   * @param {string} [rutaArchivo=RUTA_DATASET_ES_DEFECTO]
   * @returns {BuscadorLocalCP}
   */
  static desdeArchivo(rutaArchivo = RUTA_DATASET_ES_DEFECTO) {
    const contenido = JSON.parse(readFileSync(rutaArchivo, 'utf8'));
    return new BuscadorLocalCP(contenido);
  }

  /**
   * Devuelve estadísticas de cobertura del índice local.
   *
   * @returns {{ totalRegistros: number, totalCodigosPostalesUnicos: number, tiempoIndexacionMs: number }}
   */
  obtenerEstadisticas() {
    return {
      totalRegistros: this._registros.length,
      totalCodigosPostalesUnicos: this._indicePorCp.size,
      tiempoIndexacionMs: this._tiempoIndexacionMs,
    };
  }

  /**
   * Consulta O(1) por código postal exacto de 5 dígitos.
   *
   * @param {string|number} cp
   * @returns {Array<object>}
   */
  buscarPorCp(cp) {
    const cpLimpio = String(cp ?? '').trim();
    if (!cpLimpio) return [];
    const encontrados = this._indicePorCp.get(cpLimpio) || [];
    return encontrados.map((r) => proyectarSalida(r, { puntuacion: 100, tipoCoincidencia: 'cp_exacto' }));
  }

  /**
   * Busca poblaciones y códigos postales en España por texto libre (CP exacto, prefijo CP,
   * nombre de población, municipio o provincia, combinables).
   *
   * @param {string} consulta
   * @param {object} [opciones]
   * @param {number} [opciones.limite=15]
   * @param {string} [opciones.provincia]
   * @param {string} [opciones.comunidad]
   * @param {string} [opciones.zona]
   * @param {boolean} [opciones.soloPeninsula=false]
   * @returns {Array<object>}
   */
  buscar(
    consulta,
    {
      limite = LIMITE_RESULTADOS_DEFECTO,
      provincia = '',
      comunidad = '',
      zona = '',
      soloPeninsula = false,
    } = {}
  ) {
    const textoCrudo = String(consulta ?? '').trim();
    if (!textoCrudo) return [];

    const limiteEfectivo = Math.max(
      1,
      Math.min(Number.isFinite(limite) ? Math.floor(limite) : LIMITE_RESULTADOS_DEFECTO, LIMITE_RESULTADOS_MAX)
    );

    const provFiltro = normalizarTextoBusqueda(provincia);
    const comFiltro = normalizarTextoBusqueda(comunidad);
    const zonaFiltro = String(zona || '').trim().toUpperCase();

    const cumpleFiltros = (reg) => {
      if (soloPeninsula && reg.zona !== ZONAS_GEOGRAFICAS.PENINSULA) return false;
      if (zonaFiltro && reg.zona !== zonaFiltro) return false;
      if (provFiltro && !reg._provinciaNorm.includes(provFiltro)) return false;
      if (comFiltro && !reg._comunidadNorm.includes(comFiltro)) return false;
      return true;
    };

    // Caso 1: Búsqueda puramente numérica (código postal exacto o prefijo de CP)
    if (/^\d{1,5}$/.test(textoCrudo)) {
      if (textoCrudo.length === 5) {
        const exactos = (this._indicePorCp.get(textoCrudo) || [])
          .filter(cumpleFiltros)
          .slice(0, limiteEfectivo)
          .map((r) => proyectarSalida(r, { puntuacion: 100, tipoCoincidencia: 'cp_exacto' }));
        return exactos;
      }

      const candidatos =
        textoCrudo.length >= 2
          ? this._indicePorPrefijo2.get(textoCrudo.slice(0, 2)) || []
          : this._registros;

      const resultados = [];
      for (const reg of candidatos) {
        if (!reg.cp.startsWith(textoCrudo)) continue;
        if (!cumpleFiltros(reg)) continue;
        resultados.push(proyectarSalida(reg, { puntuacion: 90, tipoCoincidencia: 'cp_prefijo' }));
        if (resultados.length >= limiteEfectivo) break;
      }
      return resultados;
    }

    // Caso 2: Búsqueda textual o mixta (ej. "Murcia", "Almeria", "28001 Madrid", "Palma Baleares")
    const consultaNorm = normalizarTextoBusqueda(textoCrudo);
    if (!consultaNorm) return [];
    const tokens = consultaNorm.split(' ').filter(Boolean);

    const puntuados = [];
    for (const reg of this._registros) {
      if (!cumpleFiltros(reg)) continue;

      let puntuacion = 0;
      let tipoCoincidencia = '';

      if (reg._poblacionNorm === consultaNorm) {
        puntuacion = 100;
        tipoCoincidencia = 'poblacion_exacta';
      } else if (reg._poblacionNorm.startsWith(consultaNorm)) {
        puntuacion = 85;
        tipoCoincidencia = 'poblacion_prefijo';
      } else if (reg._municipioNorm === consultaNorm) {
        puntuacion = 80;
        tipoCoincidencia = 'municipio_exacto';
      } else if (reg._poblacionNorm.includes(consultaNorm)) {
        puntuacion = 70;
        tipoCoincidencia = 'poblacion_parcial';
      } else if (tokens.length > 1) {
        const textoCombinado = `${reg.cp} ${reg._poblacionNorm} ${reg._municipioNorm} ${reg._provinciaNorm} ${reg._comunidadNorm}`;
        const todosCoinciden = tokens.every((tk) => textoCombinado.includes(tk));
        if (todosCoinciden) {
          const coincideCpExacto = tokens.some((tk) => tk === reg.cp);
          puntuacion = coincideCpExacto ? 95 : 65;
          tipoCoincidencia = coincideCpExacto ? 'cp_y_texto' : 'multitermino';
        }
      } else if (reg._municipioNorm.startsWith(consultaNorm) || reg._provinciaNorm === consultaNorm) {
        puntuacion = 60;
        tipoCoincidencia = 'provincia_o_municipio';
      }

      if (puntuacion > 0) {
        // Prioridad leve a códigos postales capitalinos (terminados en 001) y nombres más breves
        const bonusCapital = reg.cp.endsWith('001') ? 3 : 0;
        const penalizacionLongitud = Math.min(5, reg._poblacionNorm.length * 0.05);
        puntuados.push({
          reg,
          puntuacion: Number((puntuacion + bonusCapital - penalizacionLongitud).toFixed(2)),
          tipoCoincidencia,
        });
      }
    }

    puntuados.sort((a, b) => {
      if (b.puntuacion !== a.puntuacion) return b.puntuacion - a.puntuacion;
      return a.reg.cp.localeCompare(b.reg.cp);
    });

    return puntuados.slice(0, limiteEfectivo).map(({ reg, puntuacion, tipoCoincidencia }) =>
      proyectarSalida(reg, { puntuacion, tipoCoincidencia })
    );
  }

  /**
   * Localiza las poblaciones más cercanas a una coordenada WGS-84 usando Haversine.
   *
   * @param {object|Array} coordenada
   * @param {object} [opciones]
   * @param {number} [opciones.limite=5]
   * @param {number} [opciones.radioMaxKm=Infinity]
   * @returns {Array<object>}
   */
  buscarMasCercana(coordenada, { limite = 5, radioMaxKm = Infinity } = {}) {
    const coord = validarCoordenada(coordenada, 'Coordenada de búsqueda');
    const limiteEfectivo = Math.max(1, Math.min(Math.floor(limite) || 5, LIMITE_RESULTADOS_MAX));
    const candidatos = [];

    for (const reg of this._registros) {
      const distanciaKm = calcularDistanciaHaversine(coord, reg, { unidad: 'km' });
      if (distanciaKm <= radioMaxKm) {
        candidatos.push({ reg, distanciaKm: Number(distanciaKm.toFixed(3)) });
      }
    }

    candidatos.sort((a, b) => a.distanciaKm - b.distanciaKm);
    return candidatos.slice(0, limiteEfectivo).map(({ reg, distanciaKm }) =>
      proyectarSalida(reg, { distanciaKm, tipoCoincidencia: 'proximidad' })
    );
  }

  /**
   * Resuelve una entrada polimórfica (CP string, nombre de población, objeto `{ cp }`,
   * `{ poblacion }`, `{ lat, lon }`, o `[lat, lon]`) a un punto geográfico normalizado
   * listo para `TortuosityEngine` y `OsrmGatewayClient`.
   *
   * @param {string|object|Array} entrada
   * @param {string} [etiquetaCampo='Punto']
   * @returns {{
   *   lat: number,
   *   lon: number,
   *   cp: string|null,
   *   poblacion: string,
   *   provincia: string|null,
   *   comunidad: string|null,
   *   zona: string,
   *   subzona: string|null,
   *   etiqueta: string,
   *   fuenteResolucion: 'coordenadas'|'cp'|'poblacion'
   * }}
   */
  resolverPunto(entrada, etiquetaCampo = 'Punto') {
    if (entrada == null) {
      throw new TypeError(`${etiquetaCampo} es obligatorio.`);
    }

    // 1. Tupla numérica [lat, lon]
    if (Array.isArray(entrada)) {
      const { lat, lon } = validarCoordenada(entrada, etiquetaCampo);
      const { zona, subzona } = identificarZonaGeografica({ lat, lon });
      return {
        lat,
        lon,
        cp: null,
        poblacion: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
        provincia: null,
        comunidad: null,
        zona,
        subzona,
        etiqueta: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
        fuenteResolucion: 'coordenadas',
      };
    }

    // 2. Objeto con coordenadas explícitas
    if (typeof entrada === 'object' && (entrada.lat != null || entrada.latitude != null)) {
      const { lat, lon } = validarCoordenada(entrada, etiquetaCampo);
      const { zona, subzona } = identificarZonaGeografica({ lat, lon });
      const poblacion = String(entrada.poblacion || entrada.nombre || entrada.texto || `${lat.toFixed(4)}, ${lon.toFixed(4)}`).trim();
      const cp = entrada.cp ? String(entrada.cp).trim() : null;
      return {
        lat,
        lon,
        cp,
        poblacion,
        provincia: entrada.provincia ? String(entrada.provincia).trim() : null,
        comunidad: entrada.comunidad ? String(entrada.comunidad).trim() : null,
        zona,
        subzona,
        etiqueta: entrada.etiqueta || [cp, poblacion].filter(Boolean).join(' '),
        fuenteResolucion: 'coordenadas',
      };
    }

    // 3. Objeto con { cp } o { poblacion / consulta }
    let consultaTexto = '';
    let opcionesBusqueda = { limite: 1 };
    if (typeof entrada === 'object') {
      if (entrada.cp) {
        consultaTexto = String(entrada.cp).trim();
      } else if (entrada.consulta || entrada.poblacion || entrada.texto) {
        consultaTexto = String(entrada.consulta || entrada.poblacion || entrada.texto).trim();
      }
      if (entrada.provincia) opcionesBusqueda.provincia = entrada.provincia;
      if (entrada.comunidad) opcionesBusqueda.comunidad = entrada.comunidad;
    } else {
      consultaTexto = String(entrada).trim();
    }

    if (!consultaTexto) {
      throw new TypeError(`${etiquetaCampo} no contiene un código postal, población ni coordenadas válidas.`);
    }

    const coincidencias = this.buscar(consultaTexto, opcionesBusqueda);
    if (coincidencias.length === 0) {
      throw new RangeError(`${etiquetaCampo} no encontrado en el catálogo local de España: '${consultaTexto}'.`);
    }

    const mejor = coincidencias[0];
    return {
      lat: mejor.lat,
      lon: mejor.lon,
      cp: mejor.cp,
      poblacion: mejor.poblacion,
      provincia: mejor.provincia || null,
      comunidad: mejor.comunidad || null,
      zona: mejor.zona,
      subzona: mejor.subzona,
      etiqueta: mejor.etiqueta,
      fuenteResolucion: /^\d{5}$/.test(consultaTexto) ? 'cp' : 'poblacion',
    };
  }
}

/**
 * Devuelve la instancia singleton cacheada del buscador local cargada desde `zipcodes/ES.json`.
 *
 * @param {string} [rutaArchivo=RUTA_DATASET_ES_DEFECTO]
 * @returns {BuscadorLocalCP}
 */
export function obtenerBuscadorLocalCP(rutaArchivo = RUTA_DATASET_ES_DEFECTO) {
  if (rutaArchivo !== RUTA_DATASET_ES_DEFECTO) {
    return BuscadorLocalCP.desdeArchivo(rutaArchivo);
  }
  if (!instanciaDefectoCache) {
    instanciaDefectoCache = BuscadorLocalCP.desdeArchivo(RUTA_DATASET_ES_DEFECTO);
  }
  return instanciaDefectoCache;
}

/**
 * Helper funcional directo para buscar por CP o población sobre `zipcodes/ES.json`.
 *
 * @param {string} consulta
 * @param {object} [opciones]
 * @returns {Array<object>}
 */
export function buscarCpOPoblacion(consulta, opciones = {}) {
  return obtenerBuscadorLocalCP().buscar(consulta, opciones);
}
