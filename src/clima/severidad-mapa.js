/**
 * Clasificación de Severidad Meteorológica y Renderizado Reactivo de Alertas sobre el Mapa
 * Componente: M02-Clima; M05-UI-Mapa | Tarea: TTTRUCKS-75 (Subtarea 4 de TTTRUCKS-71)
 *
 * Implementa:
 *   1. Motor determinista de clasificación de severidad meteorológica orientado a transporte pesado
 *      (camiones de hasta 40t): niveles `VERDE`, `AMARILLO`, `NARANJA` y `ROJO` a partir de
 *      viento, rachas, precipitación, nieve, niebla, helada/calor extremo y código WMO.
 *   2. Recomendaciones operativas de conducción y resumen consolidado por ruta.
 *   3. Adaptador y controlador reactivo (`RenderizadorAlertasClimaMapa`) conectado a la capa
 *      `'alertas'` de `RouteLayerRenderer` (M05 Leaflet) con filtrado por severidad mínima,
 *      suscripción reactiva, sincronización desde SQLite y renderizado HTML seguro (anti-XSS).
 *
 * Módulo independiente controlado por feature flag `FF_TTTRUCKS_75_SEVERIDAD_MAPA_CLIMA`.
 */

import { escaparHtml, TIPOS_CAPA_MARCADORES } from '../mapa/route-layers.js';

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-75 */
export const FEATURE_FLAG_TTTRUCKS_75 = Object.freeze({
  flag: 'FF_TTTRUCKS_75_SEVERIDAD_MAPA_CLIMA',
  subtarea: 'TTTRUCKS-75',
  historia: 'TTTRUCKS-71',
  componente: 'M02-Clima;M05-UI-Mapa',
  habilitadoPorDefecto: true,
});

/** Catálogo inmutable de niveles de severidad climática y su mapeo a M05 (`RouteLayerRenderer`) */
export const NIVELES_SEVERIDAD_CLIMA = Object.freeze({
  ROJO: Object.freeze({
    codigo: 'ROJO',
    prioridad: 1,
    severidadMapa: 'peligro',
    etiqueta: 'Alerta extrema',
    colorHex: '#dc2626',
    claseCss: 'tt-clima-rojo',
  }),
  NARANJA: Object.freeze({
    codigo: 'NARANJA',
    prioridad: 2,
    severidadMapa: 'peligro',
    etiqueta: 'Riesgo importante',
    colorHex: '#ea580c',
    claseCss: 'tt-clima-naranja',
  }),
  AMARILLO: Object.freeze({
    codigo: 'AMARILLO',
    prioridad: 3,
    severidadMapa: 'aviso',
    etiqueta: 'Aviso meteorológico',
    colorHex: '#f59e0b',
    claseCss: 'tt-clima-amarillo',
  }),
  VERDE: Object.freeze({
    codigo: 'VERDE',
    prioridad: 4,
    severidadMapa: 'info',
    etiqueta: 'Sin riesgo',
    colorHex: '#16a34a',
    claseCss: 'tt-clima-verde',
  }),
});

/** Umbrales de severidad orientados a vehículos pesados (AEMET + seguridad vial transporte 40t) */
export const UMBRALES_SEVERIDAD_CLIMA = Object.freeze({
  ROJO: Object.freeze({
    vientoKmh: 80,
    rachasKmh: 95,
    precipitacionMm: 30,
    probNieve: 70,
    tempHeladaExtremaC: -5,
  }),
  NARANJA: Object.freeze({
    vientoKmh: 60,
    rachasKmh: 75,
    precipitacionMm: 15,
    probNieve: 40,
    tempFrioC: -3,
    tempCalorC: 40,
  }),
  AMARILLO: Object.freeze({
    vientoKmh: 40,
    rachasKmh: 55,
    precipitacionMm: 5,
    probNieve: 15,
    tempFrioC: 1,
    tempCalorC: 36,
  }),
});

/**
 * Verifica que el feature flag de la subtarea TTTRUCKS-75 esté habilitado.
 *
 * @param {Record<string, boolean>} [flags]
 * @returns {boolean}
 */
export function verificarFlagSeveridadMapaClima(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_75.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_75.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_75.flag} (TTTRUCKS-75) deshabilitado.`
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

function elevarNivel(actual, candidato) {
  return NIVELES_SEVERIDAD_CLIMA[candidato].prioridad < NIVELES_SEVERIDAD_CLIMA[actual].prioridad
    ? candidato
    : actual;
}

/**
 * Evalúa las variables meteorológicas de un hito y determina su nivel de severidad (`VERDE`,
 * `AMARILLO`, `NARANJA`, `ROJO`), los factores de riesgo detectados y recomendaciones de conducción.
 *
 * @param {object} datosClima
 * @param {object} [opciones]
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {{
 *   nivelAlerta: 'VERDE'|'AMARILLO'|'NARANJA'|'ROJO',
 *   nivel: Readonly<object>,
 *   severidadMapa: 'info'|'aviso'|'peligro',
 *   esAlertaActiva: boolean,
 *   factoresRiesgo: Array<string>,
 *   recomendaciones: Array<string>,
 *   resumen: string
 * }}
 */
export function clasificarSeveridadClima(datosClima = {}, { flags } = {}) {
  verificarFlagSeveridadMapaClima(flags);

  const temperatura = datosClima.temperatura != null ? Number(datosClima.temperatura) : null;
  const viento = Number(datosClima.viento_kmh ?? 0);
  const rachas = Number(datosClima.rachas_viento_kmh ?? viento);
  const precip = Number(datosClima.precipitacion_mm ?? 0);
  const probNieve = Number(datosClima.prob_nieve ?? 0);
  const niebla = datosClima.niebla ? 1 : 0;
  const wmo = datosClima.codigo_wmo != null ? Number(datosClima.codigo_wmo) : null;

  let nivelCodigo = 'VERDE';
  const factoresRiesgo = [];
  const recomendaciones = [];

  // 1. Viento lateral y rachas (crítico en semirremolques y lonas)
  if (viento >= UMBRALES_SEVERIDAD_CLIMA.ROJO.vientoKmh || rachas >= UMBRALES_SEVERIDAD_CLIMA.ROJO.rachasKmh) {
    nivelCodigo = elevarNivel(nivelCodigo, 'ROJO');
    factoresRiesgo.push(`Viento extremo (${viento} km/h, rachas ${rachas} km/h)`);
    recomendaciones.push('Evaluar detención en área segura por riesgo de vuelco lateral.');
  } else if (viento >= UMBRALES_SEVERIDAD_CLIMA.NARANJA.vientoKmh || rachas >= UMBRALES_SEVERIDAD_CLIMA.NARANJA.rachasKmh) {
    nivelCodigo = elevarNivel(nivelCodigo, 'NARANJA');
    factoresRiesgo.push(`Viento muy fuerte (${viento} km/h)`);
    recomendaciones.push('Reducir velocidad en viaductos, puertos y adelantamientos.');
  } else if (viento >= UMBRALES_SEVERIDAD_CLIMA.AMARILLO.vientoKmh || rachas >= UMBRALES_SEVERIDAD_CLIMA.AMARILLO.rachasKmh) {
    nivelCodigo = elevarNivel(nivelCodigo, 'AMARILLO');
    factoresRiesgo.push(`Viento moderado-fuerte (${viento} km/h)`);
    recomendaciones.push('Extremar atención al viento lateral en tramos expuestos.');
  }

  // 2. Nieve y placas de hielo
  if (
    probNieve >= UMBRALES_SEVERIDAD_CLIMA.ROJO.probNieve ||
    (probNieve >= 50 && temperatura != null && temperatura <= 0) ||
    (temperatura != null && temperatura <= UMBRALES_SEVERIDAD_CLIMA.ROJO.tempHeladaExtremaC && precip > 0)
  ) {
    nivelCodigo = elevarNivel(nivelCodigo, 'ROJO');
    factoresRiesgo.push(`Riesgo extremo de nieve/hielo (${probNieve}% nieve${temperatura != null ? `, ${temperatura}°C` : ''})`);
    recomendaciones.push('Verificar restricciones DGT (nivel rojo/negro) y obligatoriedad de cadenas.');
  } else if (probNieve >= UMBRALES_SEVERIDAD_CLIMA.NARANJA.probNieve) {
    nivelCodigo = elevarNivel(nivelCodigo, 'NARANJA');
    factoresRiesgo.push(`Probabilidad importante de nieve (${probNieve}%)`);
    recomendaciones.push('Comprobar puertos de montaña y llevar cadenas disponibles.');
  } else if (probNieve >= UMBRALES_SEVERIDAD_CLIMA.AMARILLO.probNieve) {
    nivelCodigo = elevarNivel(nivelCodigo, 'AMARILLO');
    factoresRiesgo.push(`Posible nieve (${probNieve}%)`);
    recomendaciones.push('Vigilar evolución térmica y adherencia en cotas altas.');
  }

  // 3. Precipitación intensa / tormentas
  if (precip >= UMBRALES_SEVERIDAD_CLIMA.ROJO.precipitacionMm || wmo === 96 || wmo === 99) {
    nivelCodigo = elevarNivel(nivelCodigo, 'ROJO');
    factoresRiesgo.push(`Lluvia torrencial o granizo (${precip} mm/h)`);
    recomendaciones.push('Evitar zonas inundables y aumentar drásticamente distancia de seguridad.');
  } else if (precip >= UMBRALES_SEVERIDAD_CLIMA.NARANJA.precipitacionMm || wmo === 95) {
    nivelCodigo = elevarNivel(nivelCodigo, 'NARANJA');
    factoresRiesgo.push(`Lluvia intensa / tormenta (${precip} mm/h)`);
    recomendaciones.push('Riesgo de aquaplaning: moderar velocidad y encender luces de cruce.');
  } else if (precip >= UMBRALES_SEVERIDAD_CLIMA.AMARILLO.precipitacionMm) {
    nivelCodigo = elevarNivel(nivelCodigo, 'AMARILLO');
    factoresRiesgo.push(`Lluvia moderada (${precip} mm/h)`);
    recomendaciones.push('Aumentar distancia de frenado en firme mojado.');
  }

  // 4. Niebla y niebla engelante
  if (niebla === 1) {
    if ((temperatura != null && temperatura <= 0) || wmo === 48) {
      nivelCodigo = elevarNivel(nivelCodigo, 'NARANJA');
      factoresRiesgo.push('Niebla engelante (visibilidad reducida y hielo en calzada)');
      recomendaciones.push('Activar antinieblas y reducir velocidad por posible hielo negro.');
    } else {
      nivelCodigo = elevarNivel(nivelCodigo, 'AMARILLO');
      factoresRiesgo.push('Niebla con visibilidad reducida');
      recomendaciones.push('Activar luces antiniebla y mantener separación constante.');
    }
  }

  // 5. Temperaturas extremas (helada seca / ola de calor en cabina y neumáticos)
  if (temperatura != null) {
    if (temperatura <= UMBRALES_SEVERIDAD_CLIMA.NARANJA.tempFrioC) {
      nivelCodigo = elevarNivel(nivelCodigo, 'NARANJA');
      factoresRiesgo.push(`Helada fuerte (${temperatura}°C)`);
      recomendaciones.push('Precaución por placas de hielo en sombrías y puentes.');
    } else if (temperatura <= UMBRALES_SEVERIDAD_CLIMA.AMARILLO.tempFrioC) {
      nivelCodigo = elevarNivel(nivelCodigo, 'AMARILLO');
      factoresRiesgo.push(`Temperatura cercana a helada (${temperatura}°C)`);
    } else if (temperatura >= UMBRALES_SEVERIDAD_CLIMA.NARANJA.tempCalorC) {
      nivelCodigo = elevarNivel(nivelCodigo, 'NARANJA');
      factoresRiesgo.push(`Calor extremo (${temperatura}°C)`);
      recomendaciones.push('Vigilar temperatura de frenos, motor y presión de neumáticos.');
    } else if (temperatura >= UMBRALES_SEVERIDAD_CLIMA.AMARILLO.tempCalorC) {
      nivelCodigo = elevarNivel(nivelCodigo, 'AMARILLO');
      factoresRiesgo.push(`Temperatura elevada (${temperatura}°C)`);
    }
  }

  const nivel = NIVELES_SEVERIDAD_CLIMA[nivelCodigo];
  const resumen =
    factoresRiesgo.length > 0
      ? `${nivel.etiqueta}: ${factoresRiesgo.join('; ')}.`
      : datosClima.descripcion_tiempo || 'Condiciones meteorológicas favorables.';

  return {
    nivelAlerta: nivel.codigo,
    nivel,
    severidadMapa: nivel.severidadMapa,
    esAlertaActiva: nivel.codigo !== 'VERDE',
    factoresRiesgo,
    recomendaciones,
    resumen,
  };
}

/**
 * Clasifica el lote completo de previsiones de una ruta, determina la severidad global máxima
 * y agrupa conteos por nivel.
 *
 * @param {Array<object>} registrosClimaHito
 * @param {object} [opciones]
 * @returns {object}
 */
export function clasificarPronosticoRuta(registrosClimaHito, { flags } = {}) {
  verificarFlagSeveridadMapaClima(flags);
  if (!Array.isArray(registrosClimaHito)) {
    throw new TypeError('registrosClimaHito debe ser un array.');
  }

  const conteos = { ROJO: 0, NARANJA: 0, AMARILLO: 0, VERDE: 0 };
  let nivelMaximo = 'VERDE';

  const evaluados = registrosClimaHito.map((reg) => {
    const evalClima = clasificarSeveridadClima(reg, { flags });
    // Respetar una severidad ya elevada manualmente en BBDD si es más estricta que la calculada
    let nivelFinal = evalClima.nivelAlerta;
    if (reg.nivel_alerta && NIVELES_SEVERIDAD_CLIMA[String(reg.nivel_alerta).toUpperCase()]) {
      nivelFinal = elevarNivel(nivelFinal, String(reg.nivel_alerta).toUpperCase());
    }
    const metaFinal = NIVELES_SEVERIDAD_CLIMA[nivelFinal];
    conteos[nivelFinal] += 1;
    nivelMaximo = elevarNivel(nivelMaximo, nivelFinal);

    return {
      ...reg,
      nivel_alerta_calculado: nivelFinal,
      severidad_mapa: metaFinal.severidadMapa,
      color_hex: metaFinal.colorHex,
      prioridad: metaFinal.prioridad,
      factores_riesgo: evalClima.factoresRiesgo,
      recomendaciones: evalClima.recomendaciones,
      resumen_alerta: evalClima.resumen,
    };
  });

  const alertasOrdenadas = evaluados
    .filter((e) => e.nivel_alerta_calculado !== 'VERDE')
    .sort((a, b) => a.prioridad - b.prioridad || (a.hito_orden ?? 0) - (b.hito_orden ?? 0));

  return {
    evaluados,
    alertasOrdenadas,
    resumen: {
      totalHitos: evaluados.length,
      totalAlertasActivas: alertasOrdenadas.length,
      nivelMaximo,
      colorMaximo: NIVELES_SEVERIDAD_CLIMA[nivelMaximo].colorHex,
      conteos,
    },
  };
}

/**
 * Proyecta registros `clima_hito` enriquecidos con coordenadas de hito al formato exacto de
 * marcadores de la capa `'alertas'` de `RouteLayerRenderer` (M05).
 *
 * @param {Array<object>} registrosClimaConHito
 * @param {object} [opciones]
 * @param {boolean} [opciones.incluirVerdes=false]
 * @param {'VERDE'|'AMARILLO'|'NARANJA'|'ROJO'} [opciones.severidadMinima='AMARILLO']
 * @param {Record<string, boolean>} [opciones.flags]
 * @returns {Array<object>}
 */
export function construirMarcadoresAlertaMapa(
  registrosClimaConHito,
  { incluirVerdes = false, severidadMinima = 'AMARILLO', flags } = {}
) {
  verificarFlagSeveridadMapaClima(flags);
  const { evaluados } = clasificarPronosticoRuta(registrosClimaConHito, { flags });

  const minNorm = incluirVerdes
    ? 'VERDE'
    : NIVELES_SEVERIDAD_CLIMA[String(severidadMinima || 'AMARILLO').toUpperCase()]
      ? String(severidadMinima).toUpperCase()
      : 'AMARILLO';
  const prioridadMaximaAceptada = NIVELES_SEVERIDAD_CLIMA[minNorm].prioridad;

  const marcadores = [];
  for (let i = 0; i < evaluados.length; i += 1) {
    const item = evaluados[i];
    if (item.prioridad > prioridadMaximaAceptada) continue;

    const lat = item.hito_lat ?? item.lat;
    const lon = item.hito_lon ?? item.lon;
    if (lat == null || lon == null) continue;

    const poblacion = item.hito_poblacion || item.poblacion || `Hito #${item.hito_orden ?? i + 1}`;
    const detalles = [];
    if (item.temperatura != null) detalles.push(`${item.temperatura}°C`);
    if (item.viento_kmh != null) detalles.push(`Viento ${item.viento_kmh} km/h`);
    if (item.precipitacion_mm != null && Number(item.precipitacion_mm) > 0) {
      detalles.push(`Lluvia ${item.precipitacion_mm} mm`);
    }
    if (item.prob_nieve != null && Number(item.prob_nieve) > 0) {
      detalles.push(`Nieve ${item.prob_nieve}%`);
    }
    if (item.niebla) detalles.push('Niebla');

    marcadores.push({
      id: `alerta-clima-${item.id_clima ?? item.id_hito ?? i + 1}`,
      id_clima: item.id_clima ?? null,
      id_hito: item.id_hito ?? null,
      id_ruta: item.id_ruta ?? null,
      lat: Number(lat),
      lon: Number(lon),
      severidad: item.severidad_mapa,
      nivelAlerta: item.nivel_alerta_calculado,
      colorHex: item.color_hex,
      titulo: `${poblacion} (${item.nivel_alerta_calculado})`,
      subtitulo: detalles.length > 0 ? `${item.resumen_alerta} (${detalles.join(' · ')})` : item.resumen_alerta,
      eta: item.hito_eta ?? item.eta_estimada ?? null,
      factoresRiesgo: item.factores_riesgo,
      recomendaciones: item.recomendaciones,
    });
  }

  return marcadores;
}

/**
 * Controlador reactivo que enlaza los pronósticos meteorológicos (`clima_hito`) con la capa
 * `'alertas'` de `RouteLayerRenderer` (M05 Leaflet) y emite actualizaciones de estado a la UI.
 */
export class RenderizadorAlertasClimaMapa {
  /**
   * @param {object} [config]
   * @param {object|null} [config.routeRenderer=null] - Instancia de `RouteLayerRenderer` (M05)
   * @param {'VERDE'|'AMARILLO'|'NARANJA'|'ROJO'} [config.severidadMinima='AMARILLO']
   * @param {boolean} [config.incluirVerdes=false]
   * @param {Record<string, boolean>} [config.flags={}]
   */
  constructor({
    routeRenderer = null,
    severidadMinima = 'AMARILLO',
    incluirVerdes = false,
    flags = {},
  } = {}) {
    this._routeRenderer = routeRenderer;
    this._severidadMinima = severidadMinima;
    this._incluirVerdes = Boolean(incluirVerdes);
    this._flags = flags;
    this._ultimosRegistros = [];
    this._ultimoClasificado = null;
    this._marcadoresActivos = [];
    this._visible = true;
    /** @type {Set<Function>} */
    this._suscriptores = new Set();
  }

  suscribir(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('El listener debe ser una función.');
    }
    this._suscriptores.add(listener);
    return () => {
      this._suscriptores.delete(listener);
    };
  }

  _notificar(evento) {
    const estado = { evento, ...this.obtenerEstado() };
    for (const listener of this._suscriptores) {
      listener(estado);
    }
  }

  /**
   * Clasifica los registros proporcionados y actualiza de forma reactiva la capa `'alertas'`
   * sobre el mapa Leaflet (`RouteLayerRenderer`).
   *
   * @param {Array<object>} registrosClimaConHito
   * @returns {object} Estado actualizado
   */
  sincronizarDesdeRegistros(registrosClimaConHito) {
    verificarFlagSeveridadMapaClima(this._flags);
    this._ultimosRegistros = Array.isArray(registrosClimaConHito) ? [...registrosClimaConHito] : [];
    this._ultimoClasificado = clasificarPronosticoRuta(this._ultimosRegistros, { flags: this._flags });
    this._marcadoresActivos = construirMarcadoresAlertaMapa(this._ultimosRegistros, {
      incluirVerdes: this._incluirVerdes,
      severidadMinima: this._severidadMinima,
      flags: this._flags,
    });

    if (this._routeRenderer && typeof this._routeRenderer.actualizarMarcadores === 'function') {
      this._routeRenderer.actualizarMarcadores(
        TIPOS_CAPA_MARCADORES.ALERTAS,
        this._marcadoresActivos
      );
    }

    this._notificar('alertas_clima:sincronizadas');
    return this.obtenerEstado();
  }

  /**
   * Lee los pronósticos más recientes de una ruta desde SQLite (`clima_hito` JOIN `hito_ruta`)
   * y los renderiza automáticamente en el mapa.
   *
   * @param {object} db
   * @param {number} id_ruta
   * @returns {Promise<object>}
   */
  async sincronizarDesdeBaseDatos(db, id_ruta) {
    verificarFlagSeveridadMapaClima(this._flags);
    const filas = await consultarDB(
      db,
      `
        SELECT c.*,
               h.id_ruta,
               h.orden AS hito_orden,
               h.poblacion AS hito_poblacion,
               h.lat AS hito_lat,
               h.lon AS hito_lon,
               h.eta_estimada AS hito_eta
        FROM clima_hito c
        INNER JOIN hito_ruta h ON h.id_hito = c.id_hito
        WHERE h.id_ruta = ?
          AND c.id_clima = (
            SELECT c2.id_clima FROM clima_hito c2
            WHERE c2.id_hito = c.id_hito
            ORDER BY c2.consultado_en DESC, c2.id_clima DESC
            LIMIT 1
          )
        ORDER BY h.orden ASC;
      `.trim(),
      [Number(id_ruta)]
    );

    return this.sincronizarDesdeRegistros(filas);
  }

  /**
   * Cambia el filtro de severidad mínima (`VERDE` | `AMARILLO` | `NARANJA` | `ROJO`) y re-renderiza el mapa.
   */
  aplicarFiltroSeveridad(severidadMinima, { incluirVerdes = severidadMinima === 'VERDE' } = {}) {
    const norm = String(severidadMinima || 'AMARILLO').trim().toUpperCase();
    if (!NIVELES_SEVERIDAD_CLIMA[norm]) {
      throw new RangeError(`Severidad mínima inválida: '${severidadMinima}'.`);
    }
    this._severidadMinima = norm;
    this._incluirVerdes = Boolean(incluirVerdes);
    return this.sincronizarDesdeRegistros(this._ultimosRegistros);
  }

  /**
   * Alterna la visibilidad de la capa `'alertas'` en el visor cartográfico.
   */
  alternarVisibilidad(visible) {
    const nuevo = typeof visible === 'boolean' ? visible : !this._visible;
    this._visible = nuevo;
    if (this._routeRenderer && typeof this._routeRenderer.alternarVisibilidadCapa === 'function') {
      this._routeRenderer.alternarVisibilidadCapa(TIPOS_CAPA_MARCADORES.ALERTAS, nuevo);
    }
    this._notificar('alertas_clima:visibilidad');
    return { visible: this._visible };
  }

  /**
   * Renderiza un banner resumen HTML escapado (protección XSS) de las alertas de la ruta.
   *
   * @returns {string}
   */
  renderizarResumenHtml() {
    const resumen = this._ultimoClasificado?.resumen || {
      totalHitos: 0,
      totalAlertasActivas: 0,
      nivelMaximo: 'VERDE',
      colorMaximo: NIVELES_SEVERIDAD_CLIMA.VERDE.colorHex,
      conteos: { ROJO: 0, NARANJA: 0, AMARILLO: 0, VERDE: 0 },
    };

    const itemsHtml = this._marcadoresActivos
      .map(
        (m) =>
          `<li class="tt-alerta-item" data-nivel="${escaparHtml(m.nivelAlerta)}" style="border-left:4px solid ${escaparHtml(m.colorHex)}">` +
            `<strong>${escaparHtml(m.titulo)}</strong>: ${escaparHtml(m.subtitulo)}` +
          `</li>`
      )
      .join('');

    return (
      `<section class="tt-clima-resumen" data-nivel-maximo="${escaparHtml(resumen.nivelMaximo)}">` +
        `<header class="tt-clima-resumen-header" style="color:${escaparHtml(resumen.colorMaximo)}">` +
          `<strong>Alertas Meteorológicas (${resumen.totalAlertasActivas}/${resumen.totalHitos} hitos)</strong>` +
          `<span>ROJO: ${resumen.conteos.ROJO} · NARANJA: ${resumen.conteos.NARANJA} · AMARILLO: ${resumen.conteos.AMARILLO}</span>` +
        `</header>` +
        `<ul class="tt-clima-alertas-lista">${itemsHtml}</ul>` +
      `</section>`
    );
  }

  obtenerEstado() {
    return {
      visible: this._visible,
      severidadMinima: this._severidadMinima,
      incluirVerdes: this._incluirVerdes,
      totalMarcadoresMapa: this._marcadoresActivos.length,
      marcadores: [...this._marcadoresActivos],
      resumen: this._ultimoClasificado ? { ...this._ultimoClasificado.resumen } : null,
    };
  }
}
