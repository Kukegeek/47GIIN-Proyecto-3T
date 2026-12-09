/**
 * Interfaz Visual Tipo Semáforo Documental con Filtros por Urgencia y Vehículo
 * Componente: M07-Documentacion | Tarea: TTTRUCKS-66 (Subtarea 3 de TTTRUCKS-63)
 *
 * Proporciona el controlador reactivo (`PanelSemaforoDocumental`) y los renderizadores
 * HTML seguros (protección XSS) para monitorizar los vencimientos de la flota (ITV, seguros,
 * tarjetas de transporte, CAP/ADR y tacógrafo) mediante:
 *   - Tarjetas resumen tipo semáforo (ROJO vencido, AMARILLO < 30 días, VERDE vigente)
 *   - Filtros combinables por estado de urgencia, vehículo (`id_vehiculo`), tipo de documento y búsqueda
 *   - Carga directa desde SQLite (`documento` + `vehiculo` + `remolque`) o desde colección en memoria
 *   - Suscripción reactiva y montaje opcional sobre contenedor DOM
 *
 * Módulo 100% independiente (sin acoplamiento a TTTRUCKS-64 ni TTTRUCKS-65) controlado por el
 * feature flag `FF_TTTRUCKS_66_UI_SEMAFORO`.
 */

/** Bandera de aislamiento y trazabilidad de la subtarea técnica TTTRUCKS-66 */
export const FEATURE_FLAG_TTTRUCKS_66 = Object.freeze({
  flag: 'FF_TTTRUCKS_66_UI_SEMAFORO',
  subtarea: 'TTTRUCKS-66',
  historia: 'TTTRUCKS-63',
  componente: 'M07-Documentacion',
  habilitadoPorDefecto: true,
});

export const FILTROS_ESTADO_SEMAFORO = Object.freeze(['TODOS', 'ROJO', 'AMARILLO', 'VERDE']);

const META_VISUAL_SEMAFORO = Object.freeze({
  ROJO: Object.freeze({ etiqueta: 'Vencido', icono: '●', color: '#dc2626', clase: 'tt-badge-rojo', prioridad: 1 }),
  AMARILLO: Object.freeze({ etiqueta: 'Próximo (< 30 días)', icono: '●', color: '#f59e0b', clase: 'tt-badge-amarillo', prioridad: 2 }),
  VERDE: Object.freeze({ etiqueta: 'Vigente', icono: '●', color: '#16a34a', clase: 'tt-badge-verde', prioridad: 3 }),
});

export function verificarFlagUiSemaforo(flags = {}) {
  if (flags && Object.prototype.hasOwnProperty.call(flags, FEATURE_FLAG_TTTRUCKS_66.flag)) {
    if (!flags[FEATURE_FLAG_TTTRUCKS_66.flag]) {
      throw new Error(
        `Feature flag ${FEATURE_FLAG_TTTRUCKS_66.flag} (TTTRUCKS-66) deshabilitado.`
      );
    }
  }
  return true;
}

/** Escapa caracteres HTML para evitar inyección XSS en la UI documental */
export function escaparHtmlDocumental(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolverEstadoVisual(doc, fechaReferencia = null) {
  if (fechaReferencia && doc.fecha_vencimiento) {
    const msDia = 24 * 60 * 60 * 1000;
    const ref = new Date(fechaReferencia);
    const venc = new Date(doc.fecha_vencimiento);
    if (!Number.isNaN(ref.getTime()) && !Number.isNaN(venc.getTime())) {
      const refUtc = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate());
      const vencUtc = Date.UTC(venc.getUTCFullYear(), venc.getUTCMonth(), venc.getUTCDate());
      const dias = Math.round((vencUtc - refUtc) / msDia);
      if (dias < 0) return { estado: 'ROJO', diasRestantes: dias };
      if (dias < 30) return { estado: 'AMARILLO', diasRestantes: dias };
      return { estado: 'VERDE', diasRestantes: dias };
    }
  }
  const est = String(doc.estado_semaforo || 'VERDE').trim().toUpperCase();
  return {
    estado: META_VISUAL_SEMAFORO[est] ? est : 'VERDE',
    diasRestantes: doc.dias_restantes ?? null,
  };
}

/**
 * Renderiza el HTML de una tarjeta individual de documento con su indicador semafórico.
 */
export function renderizarTarjetaDocumentoHtml(doc) {
  const meta = META_VISUAL_SEMAFORO[doc.estado_visual] || META_VISUAL_SEMAFORO.VERDE;
  const vehiculoTexto = doc.vehiculo_matricula || doc.remolque_matricula || doc.usuario_nombre || 'Flota';
  const poliza = doc.numero_poliza_o_doc
    ? `<span class="tt-doc-ref">${escaparHtmlDocumental(doc.numero_poliza_o_doc)}</span>`
    : '';
  const diasTexto =
    doc.dias_restantes != null
      ? doc.dias_restantes < 0
        ? `Vencido hace ${Math.abs(doc.dias_restantes)} d`
        : `${doc.dias_restantes} d restantes`
      : '';

  return `<article class="tt-doc-card ${meta.clase}" data-id="${escaparHtmlDocumental(doc.id_documento)}" data-semaforo="${meta.clase}" data-estado="${escaparHtmlDocumental(doc.estado_visual)}">` +
    `<header class="tt-doc-header">` +
      `<span class="tt-semaforo-dot" style="color:${meta.color}" aria-label="${escaparHtmlDocumental(meta.etiqueta)}">${meta.icono}</span>` +
      `<strong>${escaparHtmlDocumental(doc.tipo_documento)}</strong>` +
      `<span class="tt-doc-badge">${escaparHtmlDocumental(meta.etiqueta)}</span>` +
    `</header>` +
    `<div class="tt-doc-body">` +
      `<span class="tt-doc-vehiculo">${escaparHtmlDocumental(vehiculoTexto)}</span>` +
      `${poliza}` +
      `<time datetime="${escaparHtmlDocumental(doc.fecha_vencimiento)}">${escaparHtmlDocumental(doc.fecha_vencimiento)}</time>` +
      `${diasTexto ? `<span class="tt-doc-dias">${escaparHtmlDocumental(diasTexto)}</span>` : ''}` +
    `</div>` +
  `</article>`;
}

/**
 * Renderiza el HTML completo del panel semáforo con contadores, selectores de filtro y listado.
 */
export function renderizarPanelSemaforoHtml(vista) {
  const { contadoresGlobales, filtros, documentosVisibles, vehiculosDisponibles } = vista;

  const botonesFiltro = FILTROS_ESTADO_SEMAFORO.map((est) => {
    const activo = filtros.estado === est ? ' is-active' : '';
    const count =
      est === 'TODOS'
        ? contadoresGlobales.total
        : contadoresGlobales[est.toLowerCase()];
    return `<button type="button" class="tt-filter-btn${activo}" data-filter-estado="${est}">${est} (${count})</button>`;
  }).join('');

  const opcionesVehiculo = [
    `<option value="">Todos los vehículos</option>`,
    ...vehiculosDisponibles.map((v) => {
      const sel = filtros.id_vehiculo === v.id_vehiculo ? ' selected' : '';
      return `<option value="${escaparHtmlDocumental(v.id_vehiculo)}"${sel}>${escaparHtmlDocumental(v.matricula)}</option>`;
    }),
  ].join('');

  const tarjetas =
    documentosVisibles.length > 0
      ? documentosVisibles.map(renderizarTarjetaDocumentoHtml).join('')
      : '<p class="tt-doc-empty">No hay documentos que coincidan con los filtros seleccionados.</p>';

  return `<section class="tt-panel-semaforo" role="region" aria-label="Semáforo Documental de Flota">` +
    `<div class="tt-semaforo-summary" role="status">` +
      `<span class="tt-kpi-rojo" data-count-rojo="${contadoresGlobales.rojo}">Vencidos: ${contadoresGlobales.rojo}</span>` +
      `<span class="tt-kpi-amarillo" data-count-amarillo="${contadoresGlobales.amarillo}">Próximos: ${contadoresGlobales.amarillo}</span>` +
      `<span class="tt-kpi-verde" data-count-verde="${contadoresGlobales.verde}">Vigentes: ${contadoresGlobales.verde}</span>` +
    `</div>` +
    `<div class="tt-semaforo-controls">` +
      `<div class="tt-filter-group">${botonesFiltro}</div>` +
      `<select class="tt-filter-vehiculo" aria-label="Filtrar por vehículo">${opcionesVehiculo}</select>` +
    `</div>` +
    `<div class="tt-doc-list">${tarjetas}</div>` +
  `</section>`;
}

async function consultarDB(db, sql, params = []) {
  if (typeof db.consultar === 'function') return db.consultar(sql, params);
  if (typeof db.prepare === 'function') return db.prepare(sql).all(...params);
  throw new Error('Cliente de base de datos no compatible.');
}

/**
 * Controlador de interfaz visual tipo semáforo con filtros reactivos por urgencia documental y vehículo.
 */
export class PanelSemaforoDocumental {
  /**
   * @param {object} [opciones]
   * @param {string|Date|null} [opciones.fechaReferencia=null]
   * @param {Record<string, boolean>} [opciones.flags]
   */
  constructor({ fechaReferencia = null, flags = {} } = {}) {
    verificarFlagUiSemaforo(flags);
    this._flags = flags;
    this._fechaReferencia = fechaReferencia;
    this._documentos = [];
    this._filtros = {
      estado: 'TODOS',
      id_vehiculo: null,
      tipo_documento: null,
      busqueda: '',
    };
    this._suscriptores = new Set();
    this._contenedorDom = null;
  }

  suscribir(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('listener debe ser una función.');
    }
    this._suscriptores.add(listener);
    return () => this._suscriptores.delete(listener);
  }

  _notificar(evento) {
    const vista = this.obtenerVista();
    if (this._contenedorDom && 'innerHTML' in this._contenedorDom) {
      this._contenedorDom.innerHTML = renderizarPanelSemaforoHtml(vista);
    }
    for (const fn of this._suscriptores) {
      fn({ evento, ...vista });
    }
  }

  /** Monta el panel sobre un nodo DOM compatible (`innerHTML`) y realiza el primer render */
  montarEn(contenedor) {
    verificarFlagUiSemaforo(this._flags);
    this._contenedorDom = contenedor;
    this._notificar('panel:montado');
    return this.obtenerVista();
  }

  /** Carga una colección de documentos en memoria y refresca la vista */
  cargarDocumentos(documentos, { fechaReferencia = this._fechaReferencia } = {}) {
    verificarFlagUiSemaforo(this._flags);
    if (!Array.isArray(documentos)) {
      throw new TypeError('documentos debe ser un array.');
    }
    this._fechaReferencia = fechaReferencia;
    this._documentos = documentos.map((doc) => {
      const { estado, diasRestantes } = resolverEstadoVisual(doc, this._fechaReferencia);
      return {
        ...doc,
        estado_visual: estado,
        dias_restantes: diasRestantes,
      };
    });
    this._notificar('documentos:cargados');
    return this.obtenerVista();
  }

  /** Carga documentos activos directamente desde SQLite con matrícula de vehículo/remolque */
  async cargarDesdeDB(db, { fechaReferencia = this._fechaReferencia } = {}) {
    verificarFlagUiSemaforo(this._flags);
    const filas = await consultarDB(
      db,
      `
        SELECT d.*,
               v.matricula AS vehiculo_matricula,
               r.matricula AS remolque_matricula,
               u.nombre AS usuario_nombre
        FROM documento d
        LEFT JOIN vehiculo v ON v.id_vehiculo = d.id_vehiculo
        LEFT JOIN remolque r ON r.id_remolque = d.id_remolque
        LEFT JOIN usuario u ON u.id_usuario = d.id_usuario
        WHERE d.activo = 1
        ORDER BY d.fecha_vencimiento ASC;
      `.trim()
    );
    return this.cargarDocumentos(filas, { fechaReferencia });
  }

  filtrarPorEstado(estado = 'TODOS') {
    verificarFlagUiSemaforo(this._flags);
    const norm = String(estado || 'TODOS').trim().toUpperCase();
    if (!FILTROS_ESTADO_SEMAFORO.includes(norm)) {
      throw new RangeError(
        `Filtro de estado inválido: '${estado}'. Válidos: ${FILTROS_ESTADO_SEMAFORO.join(', ')}.`
      );
    }
    this._filtros.estado = norm;
    this._notificar('filtro:estado');
    return this.obtenerVista();
  }

  filtrarPorVehiculo(id_vehiculo = null) {
    verificarFlagUiSemaforo(this._flags);
    this._filtros.id_vehiculo = id_vehiculo == null || id_vehiculo === '' ? null : Number(id_vehiculo);
    this._notificar('filtro:vehiculo');
    return this.obtenerVista();
  }

  filtrarPorTipoDocumento(tipo = null) {
    verificarFlagUiSemaforo(this._flags);
    this._filtros.tipo_documento = tipo ? String(tipo).trim().toUpperCase() : null;
    this._notificar('filtro:tipo');
    return this.obtenerVista();
  }

  filtrarPorBusqueda(texto = '') {
    verificarFlagUiSemaforo(this._flags);
    this._filtros.busqueda = String(texto ?? '').trim();
    this._notificar('filtro:busqueda');
    return this.obtenerVista();
  }

  limpiarFiltros() {
    verificarFlagUiSemaforo(this._flags);
    this._filtros = { estado: 'TODOS', id_vehiculo: null, tipo_documento: null, busqueda: '' };
    this._notificar('filtro:limpiado');
    return this.obtenerVista();
  }

  /**
   * Devuelve el estado proyectado listo para pintar en la UI: contadores globales,
   * contadores filtrados, catálogo de vehículos y documentos ordenados por urgencia.
   */
  obtenerVista() {
    const contadoresGlobales = { total: this._documentos.length, rojo: 0, amarillo: 0, verde: 0 };
    const mapaVehiculos = new Map();

    for (const d of this._documentos) {
      if (d.estado_visual === 'ROJO') contadoresGlobales.rojo += 1;
      else if (d.estado_visual === 'AMARILLO') contadoresGlobales.amarillo += 1;
      else contadoresGlobales.verde += 1;

      if (d.id_vehiculo != null && !mapaVehiculos.has(d.id_vehiculo)) {
        mapaVehiculos.set(d.id_vehiculo, {
          id_vehiculo: d.id_vehiculo,
          matricula: d.vehiculo_matricula || `Vehículo #${d.id_vehiculo}`,
        });
      }
    }

    const q = this._filtros.busqueda.toLowerCase();
    const visibles = this._documentos
      .filter((d) => {
        if (this._filtros.estado !== 'TODOS' && d.estado_visual !== this._filtros.estado) return false;
        if (this._filtros.id_vehiculo != null && Number(d.id_vehiculo) !== this._filtros.id_vehiculo) return false;
        if (this._filtros.tipo_documento && String(d.tipo_documento).toUpperCase() !== this._filtros.tipo_documento) {
          return false;
        }
        if (q) {
          const texto = `${d.tipo_documento || ''} ${d.numero_poliza_o_doc || ''} ${d.vehiculo_matricula || ''} ${d.remolque_matricula || ''}`.toLowerCase();
          if (!texto.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const pa = (META_VISUAL_SEMAFORO[a.estado_visual] || META_VISUAL_SEMAFORO.VERDE).prioridad;
        const pb = (META_VISUAL_SEMAFORO[b.estado_visual] || META_VISUAL_SEMAFORO.VERDE).prioridad;
        if (pa !== pb) return pa - pb;
        return String(a.fecha_vencimiento || '').localeCompare(String(b.fecha_vencimiento || ''));
      });

    return {
      filtros: { ...this._filtros },
      contadoresGlobales,
      totalVisibles: visibles.length,
      vehiculosDisponibles: Array.from(mapaVehiculos.values()),
      documentosVisibles: visibles,
    };
  }

  renderizarHtml() {
    verificarFlagUiSemaforo(this._flags);
    return renderizarPanelSemaforoHtml(this.obtenerVista());
  }
}
