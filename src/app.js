/**
 * Tick Tock Trucks (3T) — Interfaz Web Funcional (Alcance Sprints 1, 2 y 3)
 * Conecta sobre `wa-sqlite` WebAssembly (15 tablas 3FN reales) los módulos de:
 *  - Sprint 1: Login con email validado y auditoría (aciertos/errores), RBAC, Organización (CIF AEAT), Usuarios (DNI/NIE), Log Inmutable
 *  - Sprint 2: Buscador CP/Población (ES.json), Planificador Híbrido (TortuosityEngine + CRUD 01/02), Mapa interactivo, Flota (Matrícula DGT), Semáforo Documental
 *  - Sprint 3: Clima Predictivo (Cloudflare Weather Worker 0.08° + CRUD 03), Tacógrafo CE 561/2006 (overrides manuales + CRUD 10), Mantenimiento y Taller (CRUD 09 + Alertas)
 */

import { BrowserSqliteClient } from './db/browser-sqlite.js';
import { activarInmutabilidad } from './audit/inmutabilidad.js';
import {
  TIPOS_INCIDENCIA_AUDITORIA,
  registrarIncidenciaAuditoria,
  enriquecerRegistroAuditoria,
  filtrarLogsAuditoria,
  filtrarLogsAuditoriaPorRol,
  formatearDatosIntroducidos,
} from './audit/filtros-auditoria.js';
import { inicializarMatrizPermisos, listarTodosPermisos, actualizarPermiso } from './auth/permisos.js';
import { crearUsuario, listarUsuarios, bajaLogicaUsuario, obtenerUsuarioPorId, obtenerUsuarioPorEmail } from './auth/usuarios.js';
import { autenticarConEmail, cerrarSesion, gestorSesion } from './auth/autenticacion.js';
import {
  crearOrganizacionAuditada,
  obtenerOrganizacionActiva,
  actualizarOrganizacionAuditada,
} from './organizacion/organizacion.js';
import { construirCabeceraInforme } from './organizacion/personalizacion.js';
import { TortuosityEngine } from './rutas/tortuosity.js';
import { calcularDistanciaHaversine } from './rutas/haversine.js';
import { ajustarDuracionCamionOsrm } from './rutas/osrm-config.js';
import { crearRutaAuditada, listarRutas, obtenerRutaPorId, actualizarRuta } from './rutas/ruta-crud.js';
import {
  PLATAFORMAS_NAVEGACION,
  generarUrlPlataforma,
  generarContenidoGpx,
} from './rutas/navegadores-externos.js';
import {
  registrarEnvioRuta,
  listarEnviosRuta,
  listarConductoresConEnvios,
} from './rutas/envio-ruta-crud.js';
import { ClienteCatalogoMiteco, FUEL_ENDPOINTS } from './combustible/miteco-catalogo.js';
import {
  listarEstacionesServicio,
  upsertEstacionServicio,
  ejecutarProcesoGasolineraOptima,
} from './combustible/estacion-serv-crud.js';
import {
  calcularImporteRepostaje,
  crearRepostaje,
  crearRepostajeAuditado,
  listarRepostajes,
  anularRepostajeAuditado,
} from './combustible/repostaje-crud.js';
import { generarAuditoriaHistoricaConsumos } from './combustible/auditoria-consumos.js';
import { auditarDiscrepanciasFlota } from './combustible/detector-discrepancias.js';
import { listarHitosPorRuta } from './rutas/hito-ruta-crud.js';
import { RouteLayerRenderer } from './mapa/route-layers.js';
import { BuscadorCPWeb } from './ui/buscador-cp-web.js';
import { crearVehiculoAuditado, listarVehiculos } from './flota/vehiculo-crud.js';
import { crearRemolqueAuditado, listarRemolques } from './flota/remolque-crud.js';
import { vincularRemolqueATractora } from './flota/vinculacion-flota.js';
import { crearDocumentoAuditado, renovarDocumento } from './documentacion/documento-crud.js';
import { sincronizarSemaforosEnBaseDatos } from './documentacion/semaforo-motor.js';
import { PanelSemaforoDocumental } from './documentacion/semaforo-ui.js';
import { ClienteClimaCloudflare, calcularCeldasCuadricula } from './clima/weather-worker-client.js';
import { DisparadorProcesoClima } from './clima/proceso-clima-disparador.js';
import { listarClimaPorRuta } from './clima/clima-hito-crud.js';
import {
  crearEstadoConductorTacografo,
  actualizarEstadoConductorManual,
  formatearDuracionTacografo,
} from './tacografo/motor-reglas-ce561.js';
import { calcularYPersistirTacografoRuta, planificarTacografoRuta } from './tacografo/planificador-tacografo.js';
import { listarRegistrosTacografo, regularizarRegistroTacografo } from './tacografo/reg-tacografo-crud.js';
import { crearMantenimientoAuditado, listarMantenimientos, actualizarMantenimientoAuditado } from './taller/mantenimiento-crud.js';
import { cerrarOrdenTallerAuditado, resumirCostesTallerVehiculo } from './taller/cierre-orden-taller.js';
import { evaluarAlertasFlota, procesarRutaCompletadaYNotificarMantenimiento } from './taller/alertas-mantenimiento.js';
import {
  validarDniNieCif,
  validarEmailEstricto,
  validarPasswordSegura,
  validarMatriculaEuropeaES,
  ajustarFechaValida,
  SERIE_MAXIMA_ACTUAL_DGT,
} from './validacion/validadores-espanoles.js';

const db = new BrowserSqliteClient();
const buscadorCP = new BuscadorCPWeb();

let sesionActual = null;
let ipPublicaCliente = '127.0.0.1';
let vistaActiva = 'resumen';
let climaCliente = null;
let clienteCombustible = null;
let ultimoResultadoCombustibleRuta = null;
let formRepostajePrefill = null;
let subTabCombustible = 'tickets'; // 'tickets' | 'vehiculos' | 'conductores' | 'rutas'
let filtroVehiculoCombustible = 'TODOS';
let parametrosCombustibleRuta = { litros: 300, radioKm: 20, cadaHoras: 2, modoIntervalo: false, criterio: 'ahorro_real' };
let intervaloClimaMin = 60; // Muestreo meteorológico en ruta: mín. 30 min, máx. 60 min (por defecto 1 h)
let subTabRutas = 'planificador'; // 'planificador' | 'gasolineras' | 'hitos'
let capasVisiblesMapa = { clima: true, gasolineras: true, tacografo: true };
let filtrosServiciosFuel = {
  abiertasAhora: false,
  abiertaAlPasar: false,
  solo24h: false,
  toilets: false,
  cafe: false,
  shop: false,
  carWash: false,
  air: false,
};
let escandalloRuta = { tarifaPorte: '', peajes: 0 };
let fotoTicketBorradorDataUrl = null;
let intervaloCabinaId = null;
let vistaAntesDeCabina = 'rutas';
let previewPlan = null;
let ultimoResultadoClima = null;
let ultimoPlanTacografo = null;
let estadoDocFiltro = 'TODOS';
let mapaLeafletInstancia = null;
let capaBaseLeaflet = null;
let renderizadorCapasRuta = null;
let grupoCapasExtraMapa = null;
let grupoClimaMapa = null;
let grupoTacografoMapa = null;
let marcadoresPorClaveMapa = new Map();
let hitosTimelineActual = [];
let temaMapa = 'light'; // 'light' | 'dark'
let cacheGeometriasOsrm = new Map();
let cachePuntosClimaRuta = new Map(); // claveRuta -> Map<minutoConduccion, objetoClima>
let ultimoAnalisisRuta = null; // { hitos, osrm, tortuosity, clima2h, paradasTacografo }
let formRutaActual = {
  origen: '30001 Murcia',
  parada: '28756 Somosierra',
  destino: '48001 Bilbao',
  idVehiculo: null,
};
let filtroAudit = {
  fechaDesde: '',
  fechaHasta: '',
  tipoIncidencia: 'TODOS',
  textoBusqueda: '',
};

const STORAGE_SESION_KEY = 'tt_3t_sesion_activa_v1';
const STORAGE_VISTA_KEY = 'tt_3t_vista_activa_v1';

function guardarSesionLocal(sesion) {
  try {
    if (sesion) {
      const json = JSON.stringify(sesion);
      localStorage.setItem(STORAGE_SESION_KEY, json);
      sessionStorage.setItem(STORAGE_SESION_KEY, json);
    } else {
      localStorage.removeItem(STORAGE_SESION_KEY);
      sessionStorage.removeItem(STORAGE_SESION_KEY);
    }
  } catch {}
}

function leerSesionLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_SESION_KEY) || sessionStorage.getItem(STORAGE_SESION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function enmascararIp(ip) {
  const s = String(ip ?? '').trim();
  if (!s || s === 'No disponible') return s || 'No disponible';
  const partes = s.split('.');
  if (partes.length === 4) {
    return `${partes[0]}.${partes[1]}.xxx.xxx`;
  }
  return s;
}

async function obtenerIpPublicaCliente() {
  try {
    const r = await fetch('/api/client-ip', { headers: { Accept: 'application/json' } });
    if (r.ok) {
      const data = await r.json();
      if (data?.ip) {
        ipPublicaCliente = String(data.ip).trim();
      }
    }
  } catch {}
  const pill = document.getElementById('ip-status-pill');
  if (pill) pill.textContent = `IP: ${enmascararIp(ipPublicaCliente)}`;
  return ipPublicaCliente;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isoDiasDesdeHoy(dias) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

// =====================================================================
// 1. BOOTSTRAP REAL EN WA-SQLITE + SEED DE DATOS DEMO (SPRINTS 1–3)
// =====================================================================
async function bootstrapSistema() {
  const bootEl = document.getElementById('boot-status');
  try {
    const info = await db.inicializar();
    // Resolver IP pública en segundo plano sin bloquear el arranque ni la restauración de sesión en F5
    obtenerIpPublicaCliente().then((ip) => {
      if (sesionActual) {
        sesionActual.ip_publica = ip;
        guardarSesionLocal(sesionActual);
      }
    });
    const ddlRes = await fetch('/sql/schema.sql');
    const ddlSql = await ddlRes.text();
    await db.ejecutar(ddlSql);
    await activarInmutabilidad(db);
    await inicializarMatrizPermisos(db);
    // En la SPA operativa, el conductor puede planificar, guardar y enviar sus rutas (sin eliminar)
    await actualizarPermiso(db, 'ROL_CONDUCTOR', 'rutas', {
      puede_crear: 1,
      puede_leer: 1,
      puede_actualizar: 1,
      puede_eliminar: 0,
    });

    // Seed inicial realista si la BD está vacía
    const users = await listarUsuarios(db);
    if (users.length === 0) {
      const admin = await crearUsuario(
        db,
        {
          username: 'admin_3t',
          password: 'Admin3T2026!',
          nombre: 'Jesús',
          apellidos: 'Navarro Cuquejo',
          email: 'admin@ticktocktrucks.es',
          rol: 'ROL_ADMIN',
          dni: '12345678Z',
        },
        { validacionEstricta: true }
      );
      const conductor = await crearUsuario(
        db,
        {
          username: 'conductor_1',
          password: 'Ruta3T2026!',
          nombre: 'Carlos',
          apellidos: 'Martínez López',
          email: 'conductor@ticktocktrucks.es',
          rol: 'ROL_CONDUCTOR',
          dni: '00000000T',
        },
        { validacionEstricta: true }
      );

      const sesionSeed = {
        id_usuario: admin.id_usuario,
        username: admin.username,
        rol: admin.rol,
        origen_sesion: 'seed_inicial',
        ip_publica: ipPublicaCliente,
      };

      await crearOrganizacionAuditada(
        db,
        sesionSeed,
        {
          cif: 'B12345674',
          razon_social: 'Transportes Tick Tock Trucks Ibérica S.L.',
          direccion: 'Polígono Industrial Oeste, Parcela 14',
          cp: '30169',
          ciudad: 'San Ginés',
          provincia: 'Murcia',
          telefono: '+34 968 123 456',
          email: 'contacto@ticktocktrucks.es',
        },
        { validacionEstricta: true }
      );

      const v1 = await crearVehiculoAuditado(
        db,
        sesionSeed,
        {
          matricula: '4821-MCD',
          marca: 'Scania',
          modelo: 'R450 Highline',
          mma: 40,
          consumo_medio: 29.4,
          km_actuales: 148200,
          id_conductor: conductor.id_usuario,
          estado: 'ACTIVO',
        },
        { validacionEstricta: true }
      );
      const v2 = await crearVehiculoAuditado(
        db,
        sesionSeed,
        {
          matricula: '7390-NBJ',
          marca: 'Volvo',
          modelo: 'FH 500 Aero',
          mma: 40,
          consumo_medio: 28.8,
          km_actuales: 91500,
          estado: 'ACTIVO',
        },
        { validacionEstricta: true }
      );

      const r1 = await crearRemolqueAuditado(
        db,
        sesionSeed,
        {
          matricula: 'R-1240-BCD',
          tipo_caja: 'FRIGORIFICO',
          num_ejes: 3,
          carga_max: 26,
          id_vehiculo: v1.id_vehiculo,
        },
        { validacionEstricta: true }
      );

      // Documentos iniciales para Semáforo (CP-05: ITV +15 días AMARILLO)
      await crearDocumentoAuditado(db, sesionSeed, {
        id_vehiculo: v1.id_vehiculo,
        tipo_documento: 'ITV',
        numero_poliza_o_doc: 'ITV-MU-2026-4821',
        fecha_vencimiento: isoDiasDesdeHoy(15),
        coste: 89.5,
      });
      await crearDocumentoAuditado(db, sesionSeed, {
        id_vehiculo: v1.id_vehiculo,
        tipo_documento: 'SEGURO',
        numero_poliza_o_doc: 'POL-RC-902184',
        fecha_vencimiento: isoDiasDesdeHoy(180),
        coste: 1850,
      });
      await crearDocumentoAuditado(db, sesionSeed, {
        id_vehiculo: v2.id_vehiculo,
        tipo_documento: 'TACOGRAFO_CALIBRACION',
        numero_poliza_o_doc: 'REV-TACO-7390',
        fecha_vencimiento: isoDiasDesdeHoy(-4),
        coste: 145,
      });

      // Mantenimientos preventivos iniciales (CRUD 09)
      await crearMantenimientoAuditado(db, sesionSeed, {
        id_vehiculo: v1.id_vehiculo,
        tipo: 'PREVENTIVO',
        descripcion: 'Revisión integral 150.000 km (aceite, filtros y válvulas)',
        km_programado: 150000,
        fecha_programada: isoDiasDesdeHoy(22),
      });
      await crearMantenimientoAuditado(db, sesionSeed, {
        id_vehiculo: v2.id_vehiculo,
        tipo: 'FRENOS',
        descripcion: 'Sustitución discos y pastillas eje tractor',
        km_programado: 95000,
        fecha_programada: isoDiasDesdeHoy(45),
      });

      // Ruta inicial Murcia -> Somosierra -> Bilbao con hitos horarios
      const salidaIso = new Date().toISOString();
      const etaSom = new Date(Date.now() + 4 * 3600 * 1000).toISOString();
      const etaBil = new Date(Date.now() + 8.5 * 3600 * 1000).toISOString();

      await crearRutaAuditada(db, sesionSeed, {
        id_usuario: conductor.id_usuario,
        id_vehiculo: v1.id_vehiculo,
        id_remolque: r1.id_remolque,
        nombre_ruta: 'Corredor Murcia → Somosierra → Bilbao',
        origen_texto: 'Murcia (30001)',
        origen_cp: '30001',
        origen_lat: 37.9922,
        origen_lon: -1.1307,
        destino_texto: 'Bilbao (48001)',
        destino_cp: '48001',
        destino_lat: 43.263,
        destino_lon: -2.935,
        distancia_km: 788.75,
        duracion_segundos: 32130,
        fecha_salida: salidaIso,
        estado: 'PLANIFICADA',
        hitos: [
          { orden: 1, tipo_hito: 'ORIGEN', poblacion: 'Murcia (30001)', lat: 37.9922, lon: -1.1307, eta_estimada: salidaIso },
          { orden: 2, tipo_hito: 'PARADA', poblacion: 'Puerto de Somosierra', lat: 41.1325, lon: -3.5818, eta_estimada: etaSom, tiempo_estancia_min: 30 },
          { orden: 3, tipo_hito: 'DESTINO', poblacion: 'Bilbao (48001)', lat: 43.263, lon: -2.935, eta_estimada: etaBil },
        ],
      });
    }

    // Seed idempotente ampliado: 23 cabezas tractoras y 35 semirremolques en estados variados (auditados en log_auditoria)
    const vehExistentes = await listarVehiculos(db);
    const remExistentes = await listarRemolques(db);
    if (vehExistentes.length < 23 || remExistentes.length < 35) {
      const usuariosSeed = await listarUsuarios(db);
      const adminSeed = usuariosSeed.find((u) => u.rol === 'ROL_ADMIN') || usuariosSeed[0];
      const condSeed = usuariosSeed.find((u) => u.rol === 'ROL_CONDUCTOR') || adminSeed;
      const sesionFlotaSeed = {
        id_usuario: adminSeed?.id_usuario ?? 1,
        username: adminSeed?.username || 'admin_3t',
        rol: adminSeed?.rol || 'ROL_ADMIN',
        origen_sesion: 'seed_flota_ampliada',
        ip_publica: ipPublicaCliente,
      };

      const matsVeh = new Set(vehExistentes.map((v) => v.matricula));
      const catalogoTractoras = [
        { matricula: '1042-LBC', marca: 'Scania', modelo: 'S500 V8', mma: 40, consumo_medio: 30.1, km_actuales: 184300, estado: 'ACTIVO' },
        { matricula: '1185-LDF', marca: 'Volvo', modelo: 'FH 460 Globetrotter', mma: 40, consumo_medio: 28.4, km_actuales: 212400, estado: 'OCUPADO', id_conductor: condSeed?.id_usuario ?? null },
        { matricula: '1520-LFG', marca: 'Mercedes-Benz', modelo: 'Actros 1848', mma: 40, consumo_medio: 29.0, km_actuales: 164800, estado: 'EN_REVISION' },
        { matricula: '1894-LGH', marca: 'DAF', modelo: 'XF 480 FT', mma: 40, consumo_medio: 27.9, km_actuales: 198100, estado: 'DOC_PENDIENTE' },
        { matricula: '2140-LJK', marca: 'MAN', modelo: 'TGX 18.510', mma: 40, consumo_medio: 29.8, km_actuales: 132700, estado: 'EN_TALLER' },
        { matricula: '2478-LKM', marca: 'Iveco', modelo: 'S-Way 490', mma: 40, consumo_medio: 29.2, km_actuales: 175600, estado: 'ACTIVO' },
        { matricula: '2831-LMN', marca: 'Renault Trucks', modelo: 'T High 480', mma: 40, consumo_medio: 28.6, km_actuales: 144900, estado: 'OCUPADO' },
        { matricula: '3105-LNP', marca: 'Scania', modelo: 'R410 LNG', mma: 40, consumo_medio: 26.5, km_actuales: 98400, estado: 'ACTIVO' },
        { matricula: '3492-LPR', marca: 'Volvo', modelo: 'FH16 540', mma: 40, consumo_medio: 31.2, km_actuales: 241000, estado: 'EN_REVISION' },
        { matricula: '3820-LRS', marca: 'Mercedes-Benz', modelo: 'Actros 1851', mma: 40, consumo_medio: 29.6, km_actuales: 118500, estado: 'DOC_PENDIENTE' },
        { matricula: '4167-LST', marca: 'DAF', modelo: 'XG+ 530', mma: 40, consumo_medio: 28.2, km_actuales: 87300, estado: 'ACTIVO' },
        { matricula: '4512-LTV', marca: 'MAN', modelo: 'TGX 18.470', mma: 40, consumo_medio: 28.9, km_actuales: 159200, estado: 'OCUPADO' },
        { matricula: '4903-LVW', marca: 'Iveco', modelo: 'S-Way 460', mma: 40, consumo_medio: 29.1, km_actuales: 204700, estado: 'EN_TALLER' },
        { matricula: '5284-LWX', marca: 'Renault Trucks', modelo: 'T440 Evo', mma: 40, consumo_medio: 28.5, km_actuales: 171300, estado: 'ACTIVO' },
        { matricula: '5619-LXY', marca: 'Scania', modelo: 'R500 Super', mma: 40, consumo_medio: 27.6, km_actuales: 63800, estado: 'OCUPADO' },
        { matricula: '5940-LYZ', marca: 'Volvo', modelo: 'FM 460', mma: 40, consumo_medio: 28.7, km_actuales: 149500, estado: 'EN_REVISION' },
        { matricula: '6328-MBD', marca: 'Mercedes-Benz', modelo: 'Actros 1845', mma: 40, consumo_medio: 28.3, km_actuales: 189400, estado: 'ACTIVO' },
        { matricula: '6751-MCF', marca: 'DAF', modelo: 'XF 450', mma: 40, consumo_medio: 27.8, km_actuales: 121600, estado: 'DOC_PENDIENTE' },
        { matricula: '7084-MDG', marca: 'MAN', modelo: 'TGS 18.430', mma: 40, consumo_medio: 29.4, km_actuales: 168000, estado: 'ACTIVO' },
        { matricula: '7612-MFH', marca: 'Iveco', modelo: 'S-Way 530', mma: 40, consumo_medio: 30.0, km_actuales: 95200, estado: 'EN_TALLER' },
        { matricula: '8095-MGJ', marca: 'Renault Trucks', modelo: 'T520 High', mma: 40, consumo_medio: 29.7, km_actuales: 112300, estado: 'OCUPADO' },
      ];

      for (const item of catalogoTractoras) {
        if (!matsVeh.has(item.matricula)) {
          try {
            await crearVehiculoAuditado(db, sesionFlotaSeed, item, { validacionEstricta: true });
            matsVeh.add(item.matricula);
          } catch {}
        }
      }

      const todosVeh = await listarVehiculos(db);
      const matsRem = new Set(remExistentes.map((r) => r.matricula));
      const tiposCaja = ['FRIGORIFICO', 'LONA', 'FURGON', 'CISTERNA', 'PLATAFORMA'];
      const seriesRem = [
        'BCF', 'BDG', 'BFH', 'BGJ', 'BHK', 'BJL', 'BKM', 'BLN', 'BMP', 'BNR',
        'BPS', 'BRT', 'BSV', 'BTW', 'BVX', 'BWY', 'BXZ', 'CBD', 'CDF', 'CFG',
        'CGH', 'CHJ', 'CJK', 'CKL', 'CLM', 'CMN', 'CNP', 'CPR', 'CRS', 'CST',
        'CTV', 'CVW', 'CWX', 'CXY',
      ];
      for (let i = 0; i < seriesRem.length; i++) {
        const mat = `R-${String(2100 + i * 73).slice(0, 4)}-${seriesRem[i]}`;
        if (!matsRem.has(mat)) {
          const vehAsig = i < 16 && todosVeh[i] ? todosVeh[i].id_vehiculo : null;
          try {
            await crearRemolqueAuditado(
              db,
              sesionFlotaSeed,
              {
                matricula: mat,
                tipo_caja: tiposCaja[i % tiposCaja.length],
                num_ejes: i % 4 === 0 ? 2 : 3,
                carga_max: i % 5 === 0 ? 24 : 26,
                id_vehiculo: vehAsig,
              },
              { validacionEstricta: true }
            );
            matsRem.add(mat);
          } catch {}
        }
      }
    }

    climaCliente = new ClienteClimaCloudflare({
      baseUrl: window.location.origin,
      fetchFn: (...args) => window.fetch(...args),
    });
    clienteCombustible = new ClienteCatalogoMiteco({
      endpoints: [
        `${window.location.origin}/api/combustible/catalogo`,
        FUEL_ENDPOINTS.ZENTINELL_CATALOG_GZ,
        FUEL_ENDPOINTS.ZENTINELL_CATALOG_LEGACY,
      ],
      timeoutMs: 25000,
      cacheTtlMs: 30 * 60 * 1000,
      fetchFn: (...args) => window.fetch(...args),
    });

    // Seed idempotente Sprint 4: estaciones MITECO de referencia y tickets de repostaje reales para auditoría y discrepancias
    const ticketsExistentes = await listarRepostajes(db, { soloActivos: false });
    if (ticketsExistentes.length === 0) {
      const vehSeedComb = await listarVehiculos(db, { soloActivos: true });
      const usersSeedComb = await listarUsuarios(db);
      const rutasSeedComb = await listarRutas(db);
      const condComb = usersSeedComb.find((u) => u.rol === 'ROL_CONDUCTOR') || usersSeedComb[0];
      const adminComb = usersSeedComb.find((u) => u.rol === 'ROL_ADMIN') || usersSeedComb[0];
      if (vehSeedComb.length >= 2 && condComb) {
        const vA = vehSeedComb[0];
        const vB = vehSeedComb[1];
        const rA = rutasSeedComb[0] || null;
        const e1 = await upsertEstacionServicio(db, {
          codigo_miteco: '4375',
          rotulo: 'Plenoil A-1 Aranda',
          direccion: 'Polígono Prado Marina, Autovía A-1 km 160',
          localidad: 'Aranda de Duero',
          provincia: 'BURGOS',
          lat: 41.6704,
          lon: -3.6892,
          precio_gasoleo_a: 1.429,
          precio_adblue: 0.85,
          desvio_km: 1.4,
          coste_neto: 429.96,
          vigencia_precios: new Date().toISOString(),
        });
        const e2 = await upsertEstacionServicio(db, {
          codigo_miteco: '5122',
          rotulo: 'Repsol Área Somosierra',
          direccion: 'Autovía A-1 km 91',
          localidad: 'Somosierra',
          provincia: 'MADRID',
          lat: 41.1325,
          lon: -3.5818,
          precio_gasoleo_a: 1.549,
          precio_adblue: 0.96,
          desvio_km: 0.8,
          coste_neto: 465.45,
          vigencia_precios: new Date().toISOString(),
        });
        const baseA = Math.max(100000, Number(vA.km_actuales || 100000));
        const baseB = Math.max(85000, Number(vB.km_actuales || 85000));
        // Vehículo A: consumo nominal (~30.8 L/100 km -> NORMAL)
        await crearRepostaje(db, {
          id_ruta: rA?.id_ruta ?? null,
          id_vehiculo: vA.id_vehiculo,
          id_usuario: condComb.id_usuario,
          id_estacion: e1.id_estacion,
          litros: 300,
          precio_litro: 1.429,
          odometro_km: baseA,
          num_ticket: 'TK-2026-4101',
          fecha_hora: new Date(Date.now() - 48 * 3600000).toISOString(),
        }, { sincronizarOdometro: false });
        await crearRepostaje(db, {
          id_ruta: rA?.id_ruta ?? null,
          id_vehiculo: vA.id_vehiculo,
          id_usuario: condComb.id_usuario,
          id_estacion: e1.id_estacion,
          litros: 241,
          precio_litro: 1.429,
          odometro_km: baseA + 782,
          num_ticket: 'TK-2026-4102',
          fecha_hora: new Date(Date.now() - 20 * 3600000).toISOString(),
        });
        // Vehículo B: sobreconsumo crítico (~38.6 L/100 km -> ALERTA_CRITICA frente a ficha)
        await crearRepostaje(db, {
          id_vehiculo: vB.id_vehiculo,
          id_usuario: adminComb.id_usuario,
          id_estacion: e2.id_estacion,
          litros: 290,
          precio_litro: 1.549,
          odometro_km: baseB,
          num_ticket: 'TK-2026-4103',
          fecha_hora: new Date(Date.now() - 36 * 3600000).toISOString(),
        }, { sincronizarOdometro: false });
        await crearRepostaje(db, {
          id_vehiculo: vB.id_vehiculo,
          id_usuario: adminComb.id_usuario,
          id_estacion: e2.id_estacion,
          litros: 348,
          precio_litro: 1.549,
          odometro_km: baseB + 900,
          num_ticket: 'TK-2026-4104',
          fecha_hora: new Date(Date.now() - 8 * 3600000).toISOString(),
        });
      }
    }

    bootEl.className = 'alert ok';
    bootEl.innerHTML = '<strong>Plataforma lista:</strong> todos los servicios operativos.';
    const dbPill = document.getElementById('db-status-pill');
    if (dbPill) dbPill.textContent = 'Sistema activo';

    // Cargar índice de códigos postales en segundo plano de forma transparente
    buscadorCP.cargarCatalogoCompleto().catch(() => {});

    // Restaurar sesión persistida tras recarga (F5) si el usuario sigue activo en base de datos
    const sesionGuardada = leerSesionLocal();
    if (sesionGuardada?.id_usuario || sesionGuardada?.email) {
      let usuarioDb = sesionGuardada.id_usuario
        ? await obtenerUsuarioPorId(db, sesionGuardada.id_usuario)
        : null;
      if (!usuarioDb && sesionGuardada.email) {
        usuarioDb = await obtenerUsuarioPorEmail(db, sesionGuardada.email);
      }
      if (usuarioDb && Number(usuarioDb.activo) === 1) {
        const sesionRestaurada = gestorSesion.iniciar({
          ...sesionGuardada,
          id_usuario: usuarioDb.id_usuario,
          username: usuarioDb.username,
          nombre: usuarioDb.nombre,
          apellidos: usuarioDb.apellidos,
          email: usuarioDb.email,
          rol: usuarioDb.rol,
          ip_publica: ipPublicaCliente,
        });
        sesionActual = { ...sesionRestaurada, ip_publica: ipPublicaCliente };
        guardarSesionLocal(sesionActual);
        const vistaDefecto = sesionRestaurada.rol === 'ROL_ADMIN' ? 'resumen' : 'rutas';
        const vistaGuardada = localStorage.getItem(STORAGE_VISTA_KEY) || sessionStorage.getItem(STORAGE_VISTA_KEY);
        await mostrarAppAutenticada(vistaGuardada || vistaDefecto);
      } else {
        guardarSesionLocal(null);
        document.getElementById('app-shell').classList.add('hidden');
        document.getElementById('login-screen').classList.remove('hidden');
      }
    } else {
      document.getElementById('app-shell').classList.add('hidden');
      document.getElementById('login-screen').classList.remove('hidden');
    }
  } catch (err) {
    bootEl.className = 'alert err';
    bootEl.textContent = `No se pudieron inicializar los servicios: ${err.message}`;
  }
}

// =====================================================================
// 2. ACCESO DE USUARIOS CON VALIDACIÓN DE EMAIL Y AUDITORÍA
// =====================================================================
function setupLoginHandlers() {
  const emailInput = document.getElementById('login-email');
  const passInput = document.getElementById('login-password');
  const emailHint = document.getElementById('login-email-hint');
  const passHint = document.getElementById('login-password-hint');
  const feedback = document.getElementById('login-feedback');

  emailInput.addEventListener('input', () => {
    const val = emailInput.value;
    if (!val.trim()) {
      emailInput.className = '';
      emailHint.className = 'field-hint info';
      emailHint.textContent = 'Introduce tu correo corporativo registrado.';
      return;
    }
    const r = validarEmailEstricto(val);
    emailInput.className = r.valido ? 'is-valid' : 'is-invalid';
    emailHint.className = r.valido ? 'field-hint ok' : 'field-hint err';
    emailHint.textContent = r.valido
      ? `✓ Formato de correo válido (.${r.tld})`
      : `✕ ${r.error}`;
  });

  if (passHint) {
    passInput.addEventListener('input', () => {
      const val = passInput.value;
      if (!val) {
        passInput.className = '';
        passHint.className = 'field-hint info';
        passHint.textContent = 'Mín. 8 caracteres: mayúscula, minúscula, número y carácter especial.';
        return;
      }
      const r = validarPasswordSegura(val);
      passInput.className = r.valido ? 'is-valid' : 'is-invalid';
      passHint.className = r.valido ? 'field-hint ok' : 'field-hint err';
      passHint.textContent = r.valido
        ? '✓ Contraseña segura (≥8 chars, Mayús, minús, número y especial)'
        : `✕ ${r.error}`;
    });
  }

  document.getElementById('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    feedback.innerHTML = '';
    try {
      const sesion = await autenticarConEmail(db, emailInput.value, passInput.value, {
        origen_sesion: 'web_app',
        gestor: gestorSesion,
        ip_publica: ipPublicaCliente,
      });
      sesionActual = { ...sesion, ip_publica: ipPublicaCliente };
      guardarSesionLocal(sesionActual);
      const vistaInicial = sesion.rol === 'ROL_ADMIN' ? 'resumen' : 'rutas';
      await mostrarAppAutenticada(vistaInicial);
    } catch (err) {
      feedback.innerHTML = `<div class="alert err"><strong>Acceso denegado:</strong> ${esc(err.message)}</div>`;
    }
  });

  const btnModoCabina = document.getElementById('btn-modo-cabina');
  if (btnModoCabina) {
    btnModoCabina.addEventListener('click', async () => {
      if (vistaActiva === 'cabina') {
        vistaActiva = vistaAntesDeCabina || 'rutas';
      } else {
        vistaAntesDeCabina = vistaActiva;
        vistaActiva = 'cabina';
      }
      renderSidebar();
      await renderVistaActual();
    });
  }

  const btnAlertas = document.getElementById('btn-centro-alertas');
  const panelAlertas = document.getElementById('centro-alertas-panel');
  if (btnAlertas && panelAlertas) {
    btnAlertas.addEventListener('click', async (e) => {
      e.stopPropagation();
      const abierto = !panelAlertas.classList.contains('hidden');
      if (abierto) {
        panelAlertas.classList.add('hidden');
      } else {
        await actualizarCentroAlertas();
        panelAlertas.classList.remove('hidden');
      }
    });
    document.addEventListener('click', (e) => {
      if (!panelAlertas.classList.contains('hidden') && !panelAlertas.contains(e.target) && e.target !== btnAlertas) {
        panelAlertas.classList.add('hidden');
      }
    });
  }

  const btnLogout = document.getElementById('btn-logout');
  btnLogout.addEventListener('click', async () => {
    btnLogout.disabled = true;
    try {
      const sesionSaliente = sesionActual || gestorSesion.obtener() || leerSesionLocal();
      if (sesionSaliente) {
        await registrarIncidenciaAuditoria(
          db,
          {
            tipo_incidencia: 'LOGOUT',
            entidad: 'usuario',
            accion: 'LOGIN',
            id_registro: sesionSaliente.id_usuario ?? null,
            resultado: 'INFO',
            motivo: 'CIERRE_SESION_USUARIO',
            ip_publica: ipPublicaCliente,
            datos_introducidos: {
              email: sesionSaliente.email || '',
              username: sesionSaliente.username || '',
              rol: sesionSaliente.rol || '',
            },
          },
          sesionSaliente
        );
      }
    } catch (err) {
      console.error('Error registrando cierre de sesión en auditoría:', err);
    } finally {
      cerrarSesion(gestorSesion);
      sesionActual = null;
      guardarSesionLocal(null);
      try { localStorage.removeItem(STORAGE_VISTA_KEY); } catch {}
      if (mapaLeafletInstancia) {
        mapaLeafletInstancia.remove();
        mapaLeafletInstancia = null;
      }
      document.getElementById('app-shell').classList.add('hidden');
      document.getElementById('login-screen').classList.remove('hidden');
      btnLogout.disabled = false;
    }
  });
}

// =====================================================================
// 3. NAVEGACIÓN PRINCIPAL
// =====================================================================
const VISTAS = [
  { id: 'rutas', titulo: 'Rutas y Mapa', soloAdmin: false },
  { id: 'combustible', titulo: 'Combustible', soloAdmin: false },
  { id: 'viajes', titulo: 'Viajes', soloAdmin: false },
  { id: 'tacografo', titulo: 'Tacógrafo', soloAdmin: false },
  { id: 'flota', titulo: 'Flota', soloAdmin: false },
  { id: 'documentos', titulo: 'Docs', soloAdmin: false },
  { id: 'taller', titulo: 'Taller', soloAdmin: false },
  { id: 'resumen', titulo: 'Auditoría', soloAdmin: false },
  { id: 'admin', titulo: 'Empresa', soloAdmin: true },
];

async function mostrarAppAutenticada(vistaInicial = null) {
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  document.getElementById('user-name-lbl').textContent = `${sesionActual.nombre} ${sesionActual.apellidos || ''}`.trim();
  document.getElementById('user-email-lbl').textContent = sesionActual.email || sesionActual.username;
  document.getElementById('user-role-lbl').textContent = sesionActual.rol === 'ROL_ADMIN' ? 'Administrador' : 'Conductor';

  const org = await obtenerOrganizacionActiva(db);
  if (org) {
    document.getElementById('side-org-name').textContent = `${org.razon_social} · ${org.cif}`;
  }

  const esAdmin = sesionActual?.rol === 'ROL_ADMIN';
  const fallbackVista = esAdmin ? 'resumen' : 'rutas';
  const targetVista = vistaInicial || fallbackVista;
  const permitida = VISTAS.find((v) => v.id === targetVista && (!v.soloAdmin || esAdmin));
  vistaActiva = permitida ? permitida.id : fallbackVista;
  renderSidebar();
  await renderVistaActual();
  actualizarCentroAlertas();
}

function renderSidebar() {
  const nav = document.getElementById('nav-list');
  const esAdmin = sesionActual?.rol === 'ROL_ADMIN';
  nav.innerHTML = VISTAS.filter((v) => !v.soloAdmin || esAdmin)
    .map(
      (v) => `<button type="button" class="nav-item ${v.id === vistaActiva ? 'active' : ''}" data-view="${v.id}">
        <span>${v.titulo}</span>
      </button>`
    )
    .join('');

  const btnCab = document.getElementById('btn-modo-cabina');
  if (btnCab) {
    btnCab.classList.toggle('active', vistaActiva === 'cabina');
    btnCab.textContent = vistaActiva === 'cabina' ? '↩️ Salir Cabina' : '🚛 Modo Cabina';
  }

  nav.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      vistaActiva = btn.dataset.view;
      try { localStorage.setItem(STORAGE_VISTA_KEY, vistaActiva); } catch {}
      renderSidebar();
      await renderVistaActual();
    });
  });
}

async function renderVistaActual() {
  if (intervaloCabinaId) {
    clearInterval(intervaloCabinaId);
    intervaloCabinaId = null;
  }
  const meta = VISTAS.find((v) => v.id === vistaActiva) || VISTAS[0];
  const topTitle = document.getElementById('topbar-title');
  if (topTitle) topTitle.textContent = vistaActiva === 'cabina' ? 'Modo Cabina' : meta.titulo;
  const cont = document.getElementById('view-container');
  cont.innerHTML = '<div class="alert">Cargando vista...</div>';

  try {
    if (vistaActiva === 'cabina') await renderVistaCabina(cont);
    else if (vistaActiva === 'resumen') await renderVistaResumen(cont);
    else if (vistaActiva === 'rutas') await renderVistaRutasClima(cont);
    else if (vistaActiva === 'combustible') await renderVistaCombustible(cont);
    else if (vistaActiva === 'viajes') await renderVistaViajes(cont);
    else if (vistaActiva === 'tacografo') await renderVistaTacografo(cont);
    else if (vistaActiva === 'flota') await renderVistaFlota(cont);
    else if (vistaActiva === 'documentos') await renderVistaDocumentos(cont);
    else if (vistaActiva === 'taller') await renderVistaTaller(cont);
    else if (vistaActiva === 'admin') await renderVistaAdmin(cont);
  } catch (err) {
    console.error('Error en vista ' + vistaActiva + ':', err);
    cont.innerHTML = `<div class="alert err"><strong>Error en vista ${esc(meta.titulo)}:</strong> ${esc(err.message)}</div>`;
  }
}

// =====================================================================
// VISTA 1: RESUMEN GLOBAL Y LOG DE AUDITORÍA INMUTABLE (SPRINT 1)
// =====================================================================
async function renderVistaResumen(cont) {
  const [vehiculos, rutas, logsTodos, alertasTaller] = await Promise.all([
    listarVehiculos(db, { soloActivos: true }),
    listarRutas(db),
    db.consultar('SELECT * FROM log_auditoria ORDER BY id_log DESC LIMIT 250;'),
    evaluarAlertasFlota(db),
  ]);

  const esAdmin = sesionActual?.rol === 'ROL_ADMIN';
  const logsCrudos = filtrarLogsAuditoriaPorRol(logsTodos, sesionActual);

  const enriquecidosTodos = logsCrudos.map(enriquecerRegistroAuditoria);
  const okLogins = enriquecidosTodos.filter((l) => l.tipo_incidencia === 'LOGIN_CORRECTO').length;
  const errLogins = enriquecidosTodos.filter((l) => l.tipo_incidencia === 'LOGIN_INCORRECTO').length;
  const errValidaciones = enriquecidosTodos.filter((l) =>
    ['MATRICULA_ERRONEA', 'DNI_NIE_ERRONEO', 'CIF_ERRONEO', 'EMAIL_ERRONEO', 'PASSWORD_ERRONEA'].includes(l.tipo_incidencia)
  ).length;

  const conteosPorTipo = new Map();
  for (const item of enriquecidosTodos) {
    conteosPorTipo.set(item.tipo_incidencia, (conteosPorTipo.get(item.tipo_incidencia) || 0) + 1);
  }

  const tiposVisibles = esAdmin
    ? TIPOS_INCIDENCIA_AUDITORIA
    : TIPOS_INCIDENCIA_AUDITORIA.filter((t) => t.id !== 'LOGIN_INCORRECTO');
  if (!esAdmin && filtroAudit.tipoIncidencia === 'LOGIN_INCORRECTO') {
    filtroAudit.tipoIncidencia = 'TODOS';
  }

  cont.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card green"><div class="kpi-val">${vehiculos.length}</div><div class="kpi-lbl">Tractoras activas</div></div>
      <div class="kpi-card"><div class="kpi-val">${rutas.length}</div><div class="kpi-lbl">Rutas planificadas</div></div>
      <div class="kpi-card ${errValidaciones > 0 ? 'amber' : 'green'}"><div class="kpi-val">${errValidaciones}</div><div class="kpi-lbl">Incidencias de validación</div></div>
      <div class="kpi-card ${errLogins > 0 ? 'red' : 'green'}"><div class="kpi-val">${esAdmin ? `${okLogins} OK / ${errLogins} ERR` : `${okLogins} OK`}</div><div class="kpi-lbl">${esAdmin ? 'Accesos registrados' : 'Mis accesos correctos'}</div></div>
    </div>

    <div class="card">
      <h3>
        <span>${esAdmin ? 'Registro de Auditoría e Incidencias' : 'Mi Actividad y Auditoría'}</span>
        <span class="pill VERDE">${esAdmin ? 'Registro protegido (solo lectura)' : 'Solo tu actividad (sin logins erróneos)'}</span>
      </h3>

      <div class="audit-filters">
        <div class="field">
          <label for="audit-f-desde">Fecha desde</label>
          <input id="audit-f-desde" type="date" value="${esc(filtroAudit.fechaDesde)}" />
        </div>
        <div class="field">
          <label for="audit-f-hasta">Fecha hasta</label>
          <input id="audit-f-hasta" type="date" value="${esc(filtroAudit.fechaHasta)}" />
        </div>
        <div class="field">
          <label for="audit-f-tipo">Tipo de incidencia</label>
          <select id="audit-f-tipo">
            ${tiposVisibles.map((t) => {
              const cnt = t.id === 'TODOS' ? enriquecidosTodos.length : (conteosPorTipo.get(t.id) || 0);
              const sel = filtroAudit.tipoIncidencia === t.id ? 'selected' : '';
              return `<option value="${esc(t.id)}" ${sel}>${esc(t.etiqueta)} (${cnt})</option>`;
            }).join('')}
          </select>
        </div>
        <div class="field">
          <label for="audit-f-q">Buscar (IP, matrícula, DNI/CIF, email, usuario...)</label>
          <input id="audit-f-q" type="search" placeholder="Ej. 5120 TDS, B12345678, 12345678A, intruso@..." value="${esc(filtroAudit.textoBusqueda)}" />
        </div>
        <div>
          <button type="button" class="btn sm" id="audit-f-reset" style="height:34px;">Limpiar filtros</button>
        </div>
      </div>

      <div class="audit-meta-bar">
        <span id="audit-count-lbl">Cargando registros...</span>
        <span>IP pública actual de sesión: <span class="ip-tag">${esc(enmascararIp(ipPublicaCliente))}</span></span>
      </div>

      <div class="table-wrap">
        <table class="tbl">
          <thead>
            <tr>
              <th>ID</th>
              <th>Fecha / Hora UTC</th>
              <th>IP Pública</th>
              <th>Tipo de Incidencia</th>
              <th>Usuario / Rol</th>
              <th>Datos Introducidos</th>
              <th>Motivo / Detalle</th>
            </tr>
          </thead>
          <tbody id="audit-tbody"></tbody>
        </table>
      </div>
    </div>
  `;

  const tbody = document.getElementById('audit-tbody');
  const countLbl = document.getElementById('audit-count-lbl');
  const fDesde = document.getElementById('audit-f-desde');
  const fHasta = document.getElementById('audit-f-hasta');
  const fTipo = document.getElementById('audit-f-tipo');
  const fQ = document.getElementById('audit-f-q');

  const pintarTabla = () => {
    const filtrados = filtrarLogsAuditoria(logsCrudos, filtroAudit);
    countLbl.textContent = `Mostrando ${filtrados.length} de ${logsCrudos.length} registros auditados`;

    if (filtrados.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#94a3b8;padding:18px;">No existen registros de auditoría que coincidan con los filtros seleccionados.</td></tr>';
      return;
    }

    tbody.innerHTML = filtrados
      .map((l) => {
        const pillClass = l.resultado === 'ERROR' ? 'ERROR' : l.resultado === 'EXITO' ? 'EXITO' : 'INFO';
        const datosTexto = formatearDatosIntroducidos(l.datos_introducidos);
        const motivoTexto = l.motivo || `${l.accion} sobre ${l.entidad}${l.id_registro ? ` #${l.id_registro}` : ''}`;
        return `<tr>
          <td>#${l.id_log}</td>
          <td style="white-space:nowrap;"><code>${esc((l.timestamp_utc || '').replace('T', ' ').slice(0, 19))}</code></td>
          <td><span class="ip-tag">${esc(enmascararIp(l.ip_publica))}</span></td>
          <td><span class="pill ${pillClass}">${esc(l.etiqueta_tipo)}</span></td>
          <td>
            <div style="font-weight:600;color:#e2e8f0;">${esc(l.username)}</div>
            <div style="font-size:10.5px;color:#94a3b8;">${esc(l.rol_ejecutor)}</div>
          </td>
          <td class="audit-data-cell">${esc(datosTexto)}</td>
          <td style="font-size:11.6px;max-width:260px;">${esc(motivoTexto)}</td>
        </tr>`;
      })
      .join('');
  };

  const aplicarFiltros = () => {
    filtroAudit = {
      fechaDesde: fDesde.value,
      fechaHasta: fHasta.value,
      tipoIncidencia: fTipo.value,
      textoBusqueda: fQ.value,
    };
    pintarTabla();
  };

  fDesde.addEventListener('change', aplicarFiltros);
  fHasta.addEventListener('change', aplicarFiltros);
  fTipo.addEventListener('change', aplicarFiltros);
  fQ.addEventListener('input', aplicarFiltros);
  document.getElementById('audit-f-reset').addEventListener('click', () => {
    fDesde.value = '';
    fHasta.value = '';
    fTipo.value = 'TODOS';
    fQ.value = '';
    aplicarFiltros();
  });

  pintarTabla();
}

// =====================================================================
// VISTA 2: PLANIFICADOR DE RUTAS, MAPA INTERACTIVO LEAFLET Y CLIMA
// =====================================================================
async function consultarRutaVialReal(hitos) {
  if (!Array.isArray(hitos) || hitos.length < 2) return null;
  const coordsStr = hitos.map((h) => `${Number(h.lon).toFixed(5)},${Number(h.lat).toFixed(5)}`).join(';');
  if (cacheGeometriasOsrm.has(coordsStr)) {
    return cacheGeometriasOsrm.get(coordsStr);
  }
  try {
    const r = await fetch(`/api/osrm/route/${coordsStr}?overview=full&geometries=geojson&steps=false&annotations=distance,duration`, {
      headers: { Accept: 'application/json' },
    });
    if (!r.ok) return null;
    const data = await r.json();
    const ruta = data?.routes?.[0];
    if (!ruta?.geometry) return null;
    const ajusteCamion = ajustarDuracionCamionOsrm(ruta);
    const legsAjustados = (ruta.legs || []).map((leg, idx) => ({
      ...leg,
      duration: ajusteCamion.legsDuracionSeg[idx] ?? leg.duration,
    }));
    const resultado = {
      geometria: ruta.geometry,
      distancia_km: Number((ruta.distance / 1000).toFixed(2)),
      duracion_segundos: ajusteCamion.duracionSegundos,
      velocidad_media_kmh: ajusteCamion.velocidadMediaKmh,
      legs: legsAjustados,
      fuente: data._fuente || 'OSRM',
    };
    cacheGeometriasOsrm.set(coordsStr, resultado);
    return resultado;
  } catch {
    return null;
  }
}

function aplicarCapaBaseMapa(mapa, tema) {
  const L = window.L;
  if (!L || !mapa) return;

  const atribucionZentinel = 'Mapas, clima y EE. SS. ofrecidos por <strong>ZentinelGas</strong>';
  if (mapa.attributionControl && typeof mapa.attributionControl.setPrefix === 'function') {
    mapa.attributionControl.setPrefix(false);
  }

  const esOscuro = tema === 'dark';
  const zentinellUrl = 'https://zentinell-maps-worker.jnavarro-83.workers.dev/europe/es/{z}/{x}/{y}.mvt';

  if (capaBaseLeaflet) {
    try { mapa.removeLayer(capaBaseLeaflet); } catch {}
    capaBaseLeaflet = null;
  }

  if (window.protomapsL && typeof window.protomapsL.leafletLayer === 'function') {
    capaBaseLeaflet = window.protomapsL.leafletLayer({
      url: zentinellUrl,
      maxDataZoom: 15,
      maxZoom: 18,
      minZoom: 4,
      lang: 'es',
      flavor: esOscuro ? 'dark' : 'light',
      attribution: atribucionZentinel,
    }).addTo(mapa);
  } else {
    capaBaseLeaflet = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      minZoom: 4,
      attribution: atribucionZentinel,
    }).addTo(mapa);
  }

  const cont = document.getElementById('mapa-leaflet');
  if (cont) {
    cont.classList.toggle('map-dark-tiles', esOscuro && !window.protomapsL);
  }
}

/**
 * Interpola la coordenada exacta [lat, lon] a lo largo de la polilínea vial real (GeoJSON LineString)
 * o, en su defecto, entre los hitos de la ruta, para una fracción 0..1 del recorrido.
 */
function interpolarEnPolilinea(geometriaGeoJson, hitos, fraccion) {
  const f = Math.max(0, Math.min(1, Number(fraccion) || 0));
  let pts = [];
  if (geometriaGeoJson?.type === 'LineString' && Array.isArray(geometriaGeoJson.coordinates) && geometriaGeoJson.coordinates.length >= 2) {
    pts = geometriaGeoJson.coordinates.map(([lon, lat]) => ({ lat: Number(lat), lon: Number(lon) }));
  } else if (Array.isArray(hitos) && hitos.length >= 2) {
    pts = hitos.map((h) => ({ lat: Number(h.lat), lon: Number(h.lon) }));
  }
  if (pts.length === 0) return { lat: 40.4168, lon: -3.7038 };
  if (f <= 0) return pts[0];
  if (f >= 1) return pts[pts.length - 1];

  const acum = [0];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += calcularDistanciaHaversine(pts[i - 1], pts[i]);
    acum.push(total);
  }
  if (total <= 0) return pts[0];

  const objetivo = total * f;
  for (let i = 1; i < acum.length; i++) {
    if (acum[i] >= objetivo) {
      const seg = Math.max(1e-9, acum[i] - acum[i - 1]);
      const t = (objetivo - acum[i - 1]) / seg;
      return {
        lat: Number((pts[i - 1].lat + (pts[i].lat - pts[i - 1].lat) * t).toFixed(5)),
        lon: Number((pts[i - 1].lon + (pts[i].lon - pts[i - 1].lon) * t).toFixed(5)),
      };
    }
  }
  return pts[pts.length - 1];
}

/**
 * Calcula la estimación instantánea Tortuosity Engine sobre los hitos indicados.
 */
function formatearDesgloseTiempoRuta(condSeg, totalConPausaSeg) {
  const cond = Math.max(0, Math.round(Number(condSeg || 0)));
  const total = Math.max(cond, Math.round(Number(totalConPausaSeg || cond)));
  const pausaSeg = total - cond;
  if (pausaSeg > 0) {
    return `Conducción: ${formatearDuracionTacografo(cond)} + Pausa ${formatearDuracionTacografo(pausaSeg)} = <strong>Total ruta: ${formatearDuracionTacografo(total)}</strong>`;
  }
  return `Conducción: ${formatearDuracionTacografo(cond)} (sin pausa) = <strong>Total ruta: ${formatearDuracionTacografo(total)}</strong>`;
}

function calcularTortuosityRuta(hitos) {
  if (!Array.isArray(hitos) || hitos.length < 2) return null;
  const t0 = performance.now();
  let dist = 0;
  let dur = 0;
  for (let i = 1; i < hitos.length; i++) {
    const est = TortuosityEngine.estimar(hitos[i - 1], hitos[i], { calibradoOsrm: true });
    dist += Number(est.distanciaEstimadaKm || 0);
    dur += Number(est.duracionEstimadaSegundos || 0);
  }
  const durRedondeada = Math.round(dur);
  const planTaco = planificarTacografoRuta({
    duracionConduccionSegundos: durRedondeada,
    fechaSalida: new Date().toISOString(),
    hitos,
  });
  return {
    distancia_km: Number(dist.toFixed(2)),
    duracion_segundos: durRedondeada,
    duracion_con_tacografo_seg: planTaco.duracionTotalConTacografoSeg || durRedondeada,
    pausas_45m: planTaco.pausas45mInsertadas || 0,
    descansos_diarios: (planTaco.descansosDiarios11hInsertados || 0) + (planTaco.descansosDiarios9hInsertados || 0),
    velocidad_media_kmh: durRedondeada > 0 ? Number((dist / (durRedondeada / 3600)).toFixed(1)) : 0,
    latencia_ms: Number((performance.now() - t0).toFixed(2)),
  };
}

/**
 * Calcula las paradas obligatorias de tacógrafo (pausa 45 min cada máx. 4,5 h de conducción
 * y descanso diario 11h) proyectadas exactamente sobre la polilínea de carretera.
 */
function calcularParadasTacografoEnMapa(hitos, osrm, duracionConduccionSeg, fechaSalidaIso) {
  if (!duracionConduccionSeg || duracionConduccionSeg <= 0) return [];
  const plan = planificarTacografoRuta({
    duracionConduccionSegundos: duracionConduccionSeg,
    fechaSalida: fechaSalidaIso || new Date().toISOString(),
    hitos,
  });

  const paradas = [];
  let condAcumSeg = 0;
  for (const bloque of plan.bloques || []) {
    if (bloque.tipo_actividad === 'CONDUCCION') {
      condAcumSeg += Number(bloque.duracion_segundos || 0);
    } else if (
      bloque.tipo_actividad === 'PAUSA_45M' ||
      bloque.tipo_actividad === 'DESCANSO_DIARIO_11H' ||
      bloque.tipo_actividad === 'DESCANSO_DIARIO_9H'
    ) {
      const fraccion = Math.min(0.98, Math.max(0.02, condAcumSeg / duracionConduccionSeg));
      const coord = interpolarEnPolilinea(osrm?.geometria, hitos, fraccion);
      const kmAprox = Math.round((osrm?.distancia_km || 0) * fraccion);
      const esPausa = bloque.tipo_actividad === 'PAUSA_45M';
      paradas.push({
        tipo: bloque.tipo_actividad,
        etiquetaCorta: esPausa ? '⏸ 45m' : bloque.tipo_actividad === 'DESCANSO_DIARIO_9H' ? '🛏 9h' : '🛏 11h',
        titulo: esPausa
          ? 'Pausa obligatoria tacógrafo (45 min)'
          : bloque.tipo_actividad === 'DESCANSO_DIARIO_9H'
            ? 'Descanso diario reducido (9 h)'
            : 'Descanso diario obligatorio (11 h)',
        conduccionPrevia: formatearDuracionTacografo(condAcumSeg),
        duracion: formatearDuracionTacografo(bloque.duracion_segundos),
        inicio_utc: bloque.inicio_utc,
        kmAprox,
        lat: coord.lat,
        lon: coord.lon,
      });
    }
  }
  return paradas;
}

/**
 * Dada una duración de conducción acumulada (segundos), devuelve el instante ISO real
 * teniendo en cuenta las pausas/descansos de tacógrafo ya insertados antes de ese punto.
 */
function calcularInstanteConTacografo(plan, segConduccion, salidaMs) {
  const objetivo = Math.max(0, Number(segConduccion || 0));
  if (!plan?.bloques?.length) {
    return new Date(salidaMs + objetivo * 1000).toISOString();
  }
  let condAcum = 0;
  for (const b of plan.bloques) {
    const dur = Number(b.duracion_segundos || 0);
    const iniMs = new Date(b.inicio_utc).getTime();
    if (b.tipo_actividad === 'CONDUCCION') {
      if (objetivo <= condAcum + dur) {
        return new Date(iniMs + (objetivo - condAcum) * 1000).toISOString();
      }
      condAcum += dur;
    }
  }
  return plan.fechaLlegadaConTacografoUtc || new Date(salidaMs + objetivo * 1000).toISOString();
}

/**
 * Calcula amanecer y atardecer astronómicos (UTC) para una fecha y coordenadas dadas
 * usando la aproximación solar estándar (precisión ±1–2 min en España).
 */
function calcularAmanecerAtardecer(fechaIso, lat, lon) {
  const fecha = new Date(fechaIso || Date.now());
  const latNum = Number(lat);
  const lonNum = Number(lon);
  if (Number.isNaN(fecha.getTime()) || !Number.isFinite(latNum) || !Number.isFinite(lonNum)) {
    return null;
  }

  const rad = Math.PI / 180;
  const startOfYearUtc = Date.UTC(fecha.getUTCFullYear(), 0, 1);
  const dayStartUtc = Date.UTC(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate());
  const diaDelAnio = Math.floor((dayStartUtc - startOfYearUtc) / 86400000) + 1;

  // Ángulo fraccional del año (gamma) en radianes
  const gamma = ((2 * Math.PI) / 365) * (diaDelAnio - 1);
  // Ecuación del tiempo (minutos)
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  // Declinación solar (radianes)
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const zenith = 90.833 * rad;
  const cosHa =
    Math.cos(zenith) / (Math.cos(latNum * rad) * Math.cos(decl)) -
    Math.tan(latNum * rad) * Math.tan(decl);

  if (cosHa > 1) return { esDeDia: false, amanecerIso: null, atardecerIso: null }; // Noche polar
  if (cosHa < -1) return { esDeDia: true, amanecerIso: null, atardecerIso: null }; // Sol de medianoche

  const haDeg = Math.acos(cosHa) / rad;
  const amanecerMinUtc = 720 - 4 * (lonNum + haDeg) - eqTime;
  const atardecerMinUtc = 720 - 4 * (lonNum - haDeg) - eqTime;

  const amanecerMs = dayStartUtc + Math.round(amanecerMinUtc * 60000);
  const atardecerMs = dayStartUtc + Math.round(atardecerMinUtc * 60000);
  const ahoraMs = fecha.getTime();

  return {
    amanecerMs,
    atardecerMs,
    amanecerIso: new Date(amanecerMs).toISOString(),
    atardecerIso: new Date(atardecerMs).toISOString(),
    esDeDia: ahoraMs >= amanecerMs && ahoraMs < atardecerMs,
  };
}

/**
 * Determina si un evento meteorológico ocurre de noche usando, por orden de prioridad:
 * 1) `es_de_dia` del Worker, 2) `amanecer`/`atardecer` diarios del Worker,
 * 3) cálculo astronómico real por fecha + lat/lon.
 */
function obtenerInfoSolarClima(w = {}) {
  const fechaRef = w.hora_paso_iso || w.eta_estimada || w.hora_pronostico || new Date().toISOString();
  const calc =
    w.lat != null && w.lon != null ? calcularAmanecerAtardecer(fechaRef, w.lat, w.lon) : null;

  let esDeNoche = false;
  if (w.es_de_dia === 0 || w.es_de_dia === 1) {
    esDeNoche = w.es_de_dia === 0;
  } else if (w.amanecer && w.atardecer) {
    const parseIso = (s) => new Date(/(?:Z|[+-]\d{2}:\d{2})$/i.test(String(s)) ? String(s) : `${s}Z`).getTime();
    const refMs = new Date(fechaRef).getTime();
    const aMs = parseIso(w.amanecer);
    const bMs = parseIso(w.atardecer);
    if (!Number.isNaN(refMs) && !Number.isNaN(aMs) && !Number.isNaN(bMs)) {
      esDeNoche = refMs < aMs || refMs >= bMs;
    } else if (calc) {
      esDeNoche = !calc.esDeDia;
    }
  } else if (calc) {
    esDeNoche = !calc.esDeDia;
  }

  const normalizarIsoUtc = (s) => {
    if (!s) return null;
    const str = String(s);
    return /(?:Z|[+-]\d{2}:\d{2})$/i.test(str) ? str : `${str}Z`;
  };

  return {
    esDeNoche,
    amanecerIso: normalizarIsoUtc(w.amanecer) || calc?.amanecerIso || null,
    atardecerIso: normalizarIsoUtc(w.atardecer) || calc?.atardecerIso || null,
  };
}

/**
 * Devuelve un icono representativo según código WMO, niebla, nieve, precipitación,
 * nubosidad y si es de día o de noche en esa fecha/coordenada exacta.
 */
function obtenerIconoClima(w = {}) {
  const code = Number(w.codigo_wmo ?? -1);
  const niebla = Number(w.niebla ?? 0) === 1;
  const probNieve = Number(w.prob_nieve ?? 0);
  const precip = Number(w.precipitacion_mm ?? w.lluvia_mm ?? 0);
  const nubosidad = w.nubosidad != null ? Number(w.nubosidad) : null;
  const { esDeNoche } = obtenerInfoSolarClima(w);

  if ([95, 96, 99].includes(code)) return '⛈️';
  if ([71, 73, 75, 77, 85, 86].includes(code) || probNieve >= 55) return '❄️';
  if (niebla || code === 45 || code === 48) return '🌫️';
  if ([63, 65, 67, 81, 82].includes(code) || precip >= 4) return '🌧️';
  if ([51, 53, 55, 56, 57, 61, 66, 80].includes(code) || precip > 0.1) {
    return esDeNoche ? '🌧️' : '🌦️';
  }
  if (code === 3 || (nubosidad != null && nubosidad >= 80)) return '☁️';
  if (code === 2 || (nubosidad != null && nubosidad >= 35)) {
    return esDeNoche ? '☁️' : '⛅';
  }
  if (code === 1) return esDeNoche ? '🌙' : '🌤️';
  return esDeNoche ? '🌙' : '☀️';
}

/**
 * Explica los motivos exactos de la severidad meteorológica en texto breve.
 */
function obtenerMotivoAlertaClima(w = {}) {
  const razones = [];
  const temp = Number(w.temperatura ?? 15);
  const viento = Number(w.viento_kmh ?? 0);
  const rachas = Number(w.rachas_viento_kmh ?? 0);
  const precip = Number(w.precipitacion_mm ?? w.lluvia_mm ?? 0);
  const probNieve = Number(w.prob_nieve ?? 0);
  const niebla = Number(w.niebla ?? 0) === 1;
  const vis = w.visibilidad_m != null ? Number(w.visibilidad_m) : null;

  if (probNieve >= 40) razones.push(`Prob. nieve ${probNieve}%`);
  if (niebla) razones.push(vis != null && vis < 1500 ? `Niebla (vis. ${vis} m)` : 'Niebla');
  if (temp <= 0) razones.push(`Helada (${temp.toFixed(1)} °C)`);
  else if (temp <= 3) razones.push(`Frío / riesgo helada (${temp.toFixed(1)} °C)`);
  if (viento >= 35) razones.push(`Viento fuerte (${viento.toFixed(0)} km/h)`);
  else if (rachas >= 45) razones.push(`Rachas ${rachas.toFixed(0)} km/h`);
  if (precip >= 4) razones.push(`Lluvia ${precip.toFixed(1)} mm`);

  if (razones.length > 0) return razones.join(' · ');
  if (w.descripcion_tiempo) return w.descripcion_tiempo;
  return descripcionNivel(w.nivel_alerta || 'VERDE');
}

function construirHtmlHudEvento(ev) {
  if (!ev) return '';
  const claseAlerta = ev.tipo === 'clima' && ev.alerta ? esc(ev.alerta) : 'VERDE';
  const pillClase =
    ev.tipo === 'clima' ? esc(ev.alerta || 'VERDE') : ev.tipo === 'tacografo' ? 'AMARILLO' : 'INFO';
  const kvs = Array.isArray(ev.metricas) ? ev.metricas : [];
  return `
    <div class="hud-head">
      <div class="hud-title"><span>${esc(ev.icono || '📍')}</span><span>${esc(ev.titulo)}</span></div>
      <button type="button" class="hud-close" id="btn-hud-close" title="Cerrar">×</button>
    </div>
    <div class="hud-sub">${esc(ev.subtitulo || ev.detalle || '')}</div>
    ${ev.badge ? `<span class="pill ${pillClase}">${esc(ev.badge)}</span>` : ''}
    ${
      kvs.length > 0
        ? `<div class="hud-grid">
            ${kvs
              .map(
                (kv) => `<div class="hud-kv"><span>${esc(kv.label)}</span><strong>${esc(kv.value)}</strong></div>`
              )
              .join('')}
          </div>`
        : ''
    }
    ${
      ev.motivo
        ? `<div class="hud-reason ${claseAlerta}">${esc(ev.motivo)}</div>`
        : ''
    }
  `;
}

function mostrarHudEnMapa(ev) {
  const hud = document.getElementById('map-hito-hud');
  if (!hud || !ev) return;
  hud.innerHTML = construirHtmlHudEvento(ev);
  hud.classList.remove('hidden');
  const btnClose = document.getElementById('btn-hud-close');
  if (btnClose) {
    btnClose.addEventListener('click', (e) => {
      e.stopPropagation();
      hud.classList.add('hidden');
    });
  }
}

function activarHitoDesdeMapa(claveMapa) {
  const ev = hitosTimelineActual.find((item) => item.claveMapa === claveMapa);
  if (!ev) return;
  const contHitosTimeline = document.getElementById('taco-paradas-box');
  if (contHitosTimeline) {
    contHitosTimeline.querySelectorAll('.rt-item.is-active').forEach((el) => el.classList.remove('is-active'));
    const idxEv = hitosTimelineActual.indexOf(ev);
    const card = contHitosTimeline.querySelector(`[data-hito-idx="${idxEv}"]`);
    if (card) {
      card.classList.add('is-active');
      if (typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }
  mostrarHudEnMapa(ev);
  if (mapaLeafletInstancia) {
    mapaLeafletInstancia.closePopup();
    const lat = Number(ev.lat);
    const lon = Number(ev.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      mapaLeafletInstancia.flyTo([lat, lon], 10, { duration: 0.65 });
    }
  }
}

function enfocarHitoEnMapa(ev) {
  if (!ev) return;
  mostrarHudEnMapa(ev);
  if (!mapaLeafletInstancia) return;
  mapaLeafletInstancia.closePopup();
  const lat = Number(ev.lat);
  const lon = Number(ev.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    mapaLeafletInstancia.flyTo([lat, lon], 10, { duration: 0.65 });
  }
}

/**
 * Construye la lista cronológica de hitos de la ruta:
 * comienzo, paradas intermedias, paradas obligatorias de tacógrafo, eventos de clima y fin de ruta.
 */
function construirHitosDeRuta({
  hitos = [],
  paradasTacografo = [],
  clima2h = [],
  osrm = null,
  fechaSalidaIso = null,
  duracionConduccionSeg = 0,
  distanciaKm = 0,
} = {}) {
  const salidaIso = fechaSalidaIso || hitos[0]?.eta_estimada || new Date().toISOString();
  const salidaMs = new Date(salidaIso).getTime();
  const durSeg = Math.max(0, Number(duracionConduccionSeg || 0));
  const distTotal = Math.round(Number(distanciaKm || 0));

  const plan =
    durSeg > 0
      ? planificarTacografoRuta({
          duracionConduccionSegundos: durSeg,
          fechaSalida: salidaIso,
          hitos,
        })
      : null;

  const eventos = [];

  // 1. Comienzo de la ruta
  if (hitos.length > 0) {
    const h0 = hitos[0];
    eventos.push({
      tipo: 'inicio',
      icono: '🟢',
      claveMapa: 'hito-0',
      lat: Number(h0.lat),
      lon: Number(h0.lon),
      prioridad: 0,
      tsMs: salidaMs,
      titulo: 'Comienzo de la ruta',
      badge: 'SALIDA',
      subtitulo: `${h0.poblacion || 'Origen'} · ${formatearFechaHoraLocalYUtc(salidaIso)}`,
      detalle: `${h0.poblacion || 'Origen'} · Km 0 · Salida: ${formatearHoraLocalYUtc(salidaIso)}`,
      metricas: [
        { label: 'Lugar', value: h0.poblacion || 'Origen' },
        { label: 'Km', value: '0 km' },
        { label: 'Salida', value: formatearHoraLocalYUtc(salidaIso) },
        { label: 'Coordenadas', value: `${Number(h0.lat).toFixed(3)}, ${Number(h0.lon).toFixed(3)}` },
      ],
    });
  }

  // 2. Paradas intermedias definidas por el usuario (usando distancia y duración REALES de los legs OSRM o Haversine acumulado)
  if (hitos.length > 2) {
    const legs = Array.isArray(osrm?.legs) && osrm.legs.length >= hitos.length - 1 ? osrm.legs : null;
    const totalLegsDur = legs ? legs.reduce((s, l) => s + Number(l?.duration || 0), 0) : 0;
    const totalLegsDistM = legs ? legs.reduce((s, l) => s + Number(l?.distance || 0), 0) : 0;

    // Fallback Haversine acumulado si todavía no hay legs OSRM
    const acumHav = [0];
    for (let k = 1; k < hitos.length; k++) {
      acumHav.push(acumHav[k - 1] + calcularDistanciaHaversine(hitos[k - 1], hitos[k]));
    }
    const totalHav = acumHav[acumHav.length - 1] || 0;

    let acumDistM = 0;
    let acumDurS = 0;
    for (let i = 1; i < hitos.length - 1; i++) {
      const h = hitos[i];
      let kmAprox;
      let segConduccionParada;
      if (legs) {
        acumDistM += Number(legs[i - 1]?.distance || 0);
        acumDurS += Number(legs[i - 1]?.duration || 0);
        kmAprox =
          totalLegsDistM > 0 && distTotal > 0
            ? Math.round((acumDistM / totalLegsDistM) * distTotal)
            : Math.round(acumDistM / 1000);
        segConduccionParada =
          totalLegsDur > 0 && durSeg > 0
            ? Math.round((acumDurS / totalLegsDur) * durSeg)
            : Math.round(acumDurS);
      } else {
        const frac = totalHav > 0 ? acumHav[i] / totalHav : i / (hitos.length - 1);
        kmAprox = Math.round(distTotal * frac);
        segConduccionParada = Math.round(durSeg * frac);
      }

      const horaParada = calcularInstanteConTacografo(plan, segConduccionParada, salidaMs);
      eventos.push({
        tipo: 'parada',
        icono: '📍',
        claveMapa: `hito-${i}`,
        lat: Number(h.lat),
        lon: Number(h.lon),
        prioridad: 2,
        tsMs: new Date(horaParada).getTime(),
        titulo: `Parada intermedia · ${h.poblacion || `Parada ${i}`}`,
        badge: h.tiempo_estancia_min ? `${h.tiempo_estancia_min} min` : 'PARADA',
        subtitulo: `Estancia prevista · ${formatearFechaHoraLocalYUtc(horaParada)}`,
        detalle: `Km aprox. ${kmAprox} km · Paso: ${formatearHoraLocalYUtc(horaParada)}`,
        metricas: [
          { label: 'Lugar', value: h.poblacion || `Parada ${i}` },
          { label: 'Km aprox.', value: `${kmAprox} km` },
          { label: 'Paso estimado', value: formatearHoraLocalYUtc(horaParada) },
          { label: 'Estancia', value: `${h.tiempo_estancia_min || 0} min` },
        ],
      });
    }
  }

  // 3. Paradas obligatorias de tacógrafo
  (paradasTacografo || []).forEach((p, idx) => {
    const tsMs = new Date(p.inicio_utc).getTime();
    const esPausa = p.tipo === 'PAUSA_45M';
    eventos.push({
      tipo: 'tacografo',
      icono: esPausa ? '⏸️' : '🛏️',
      claveMapa: `taco-${idx}`,
      lat: Number(p.lat),
      lon: Number(p.lon),
      prioridad: 2,
      tsMs: Number.isNaN(tsMs) ? salidaMs : tsMs,
      titulo: p.titulo,
      badge: p.duracion || null,
      subtitulo: `Reglamento CE 561/2006 · ${formatearFechaHoraLocalYUtc(p.inicio_utc)}`,
      detalle: `Tras ${p.conduccionPrevia} · Km aprox. ${p.kmAprox} km · Inicio: ${formatearHoraLocalYUtc(p.inicio_utc)}`,
      metricas: [
        { label: 'Conducción previa', value: p.conduccionPrevia },
        { label: 'Duración pausa', value: p.duracion || '—' },
        { label: 'Km aprox.', value: `${p.kmAprox} km` },
        { label: 'Inicio', value: formatearHoraLocalYUtc(p.inicio_utc) },
      ],
      motivo: esPausa ? 'Pausa obligatoria tras máximo 4h 30m de conducción.' : 'Descanso diario reglamentario.',
    });
  });

  // 4. Eventos de clima cada 2 h de conducción (con datos enriquecidos del Cloudflare Worker)
  (clima2h || []).forEach((c, idx) => {
    const seg = Math.round(Number(c.horas || 0) * 3600);
    const horaClima = calcularInstanteConTacografo(plan, seg, salidaMs);
    const tsMs = new Date(horaClima).getTime();
    const esFinal = c.indice != null && c.indice === (clima2h.length - 1) && c.horas > 0;
    const infoSolar = obtenerInfoSolarClima({ ...c, hora_paso_iso: horaClima });
    const icono = obtenerIconoClima({ ...c, hora_paso_iso: horaClima });
    const precip = Number(c.precipitacion_mm ?? c.lluvia_mm ?? 0);
    const rachas = Number(c.rachas_viento_kmh ?? c.viento_kmh ?? 0);
    const motivo = c.motivo_alerta || obtenerMotivoAlertaClima(c);
    const tags = [];
    if (c.descripcion_tiempo) tags.push(c.descripcion_tiempo);
    tags.push(infoSolar.esDeNoche ? 'Noche' : 'Día');
    if (c.humedad_relativa != null) tags.push(`Hum. ${c.humedad_relativa}%`);
    if (precip > 0 || (c.prob_precipitacion ?? 0) > 0) {
      tags.push(`Lluvia ${precip.toFixed(1)} mm (${c.prob_precipitacion ?? 0}%)`);
    }
    if ((c.prob_nieve ?? 0) > 0) tags.push(`Nieve ${c.prob_nieve}%`);
    if (Number(c.niebla) === 1) tags.push('Niebla');
    if (rachas > Number(c.viento_kmh ?? 0) + 5) tags.push(`Rachas ${rachas.toFixed(0)} km/h`);
    if (c.visibilidad_m != null && c.visibilidad_m < 5000) tags.push(`Vis. ${c.visibilidad_m} m`);
    if (c.calidad_aire?.european_aqi != null) tags.push(`AQI ${c.calidad_aire.european_aqi}`);

    const metricas = [
      { label: 'Temperatura', value: `${Number(c.temperatura).toFixed(1)} °C` },
      { label: 'Viento / Rachas', value: `${Number(c.viento_kmh).toFixed(0)} / ${rachas.toFixed(0)} km/h` },
      { label: 'Precipitación', value: `${precip.toFixed(1)} mm (${c.prob_precipitacion ?? 0}%)` },
      { label: 'Prob. Nieve', value: `${c.prob_nieve ?? 0}%` },
    ];
    if (c.humedad_relativa != null) metricas.push({ label: 'Humedad', value: `${c.humedad_relativa}%` });
    if (c.nubosidad != null) metricas.push({ label: 'Nubosidad', value: `${c.nubosidad}%` });
    if (c.visibilidad_m != null) {
      metricas.push({
        label: 'Visibilidad',
        value: c.visibilidad_m >= 1000 ? `${(c.visibilidad_m / 1000).toFixed(1)} km` : `${c.visibilidad_m} m`,
      });
    }
    if (c.calidad_aire?.european_aqi != null) {
      metricas.push({
        label: 'Calidad aire (AQI)',
        value: `${c.calidad_aire.european_aqi}${c.calidad_aire.pm2_5 != null ? ` · PM2.5 ${c.calidad_aire.pm2_5}` : ''}`,
      });
    }
    if (infoSolar.amanecerIso && infoSolar.atardecerIso) {
      metricas.push({
        label: 'Amanecer / Atardecer',
        value: `${formatearHoraLocalYUtc(infoSolar.amanecerIso).slice(0, 5)} / ${formatearHoraLocalYUtc(infoSolar.atardecerIso).slice(0, 5)}`,
      });
    }

    eventos.push({
      tipo: 'clima',
      icono,
      alerta: c.nivel_alerta || 'VERDE',
      claveMapa: `clima-${c.indice ?? idx}`,
      lat: Number(c.lat),
      lon: Number(c.lon),
      prioridad: c.horas === 0 ? 1 : esFinal ? 3 : 2,
      tsMs: Number.isNaN(tsMs) ? salidaMs : tsMs,
      titulo: `Clima · ${c.etiqueta}`,
      badge: c.nivel_alerta || 'VERDE',
      subtitulo: `${c.descripcion_tiempo || 'Previsión'} · ${formatearFechaHoraLocalYUtc(horaClima)}`,
      detalle: `${Number(c.temperatura).toFixed(1)} °C · Viento ${Number(c.viento_kmh).toFixed(0)} km/h · Paso: ${formatearHoraLocalYUtc(horaClima)}`,
      tags,
      motivo: `${c.nivel_alerta === 'VERDE' ? 'OK' : 'Motivo alerta'}: ${motivo}`,
      metricas,
    });
  });

  // 5. Fin de la ruta
  if (hitos.length > 1) {
    const hFin = hitos[hitos.length - 1];
    const llegadaIso =
      plan?.fechaLlegadaConTacografoUtc || new Date(salidaMs + durSeg * 1000).toISOString();
    const totalSeg = plan?.duracionTotalConTacografoSeg ?? durSeg;
    eventos.push({
      tipo: 'fin',
      icono: '🏁',
      claveMapa: `hito-${hitos.length - 1}`,
      lat: Number(hFin.lat),
      lon: Number(hFin.lon),
      prioridad: 4,
      tsMs: new Date(llegadaIso).getTime(),
      titulo: 'Fin de la ruta (llegada estimada)',
      badge: 'LLEGADA',
      subtitulo: `${hFin.poblacion || 'Destino'} · ${formatearFechaHoraLocalYUtc(llegadaIso)}`,
      detalle: `${hFin.poblacion || 'Destino'} · ${distTotal} km · Duración total: ${formatearDuracionTacografo(totalSeg)} · Llegada: ${formatearHoraLocalYUtc(llegadaIso)}`,
      metricas: [
        { label: 'Destino', value: hFin.poblacion || 'Destino' },
        { label: 'Distancia total', value: `${distTotal} km` },
        { label: 'Duración total', value: formatearDuracionTacografo(totalSeg) },
        { label: 'Llegada', value: formatearHoraLocalYUtc(llegadaIso) },
      ],
    });
  }

  eventos.sort((a, b) => a.tsMs - b.tsMs || a.prioridad - b.prioridad);
  return eventos;
}

/**
 * Renderiza el HTML de la línea temporal de hitos de la ruta, destacando
 * siempre las alertas meteorológicas activas en un resumen superior navegable.
 */
function renderHitosDeRuta(eventos = []) {
  hitosTimelineActual = Array.isArray(eventos) ? eventos : [];
  if (!eventos || eventos.length === 0) {
    return '<div class="alert" style="margin:0;">Calcula o selecciona una ruta para ver sus hitos.</div>';
  }
  const alertasClima = hitosTimelineActual
    .map((ev, idx) => ({ ev, idx }))
    .filter(({ ev }) => ev.tipo === 'clima' && ['AMARILLO', 'NARANJA', 'ROJO'].includes(ev.alerta));
  const numRojo = alertasClima.filter(({ ev }) => ev.alerta === 'ROJO').length;
  const numNaranja = alertasClima.filter(({ ev }) => ev.alerta === 'NARANJA').length;
  const numAmarillo = alertasClima.filter(({ ev }) => ev.alerta === 'AMARILLO').length;
  const esCritico = numRojo > 0 || numNaranja > 0;

  const bannerAlertas =
    alertasClima.length > 0
      ? `<div class="weather-alerts-banner${esCritico ? ' has-critical' : ''}">
          <strong>${esCritico ? '🚨' : '⚠️'} ${alertasClima.length} alerta(s) de clima en el recorrido</strong>
          (${[
            numRojo ? `${numRojo} roja${numRojo > 1 ? 's' : ''}` : '',
            numNaranja ? `${numNaranja} naranja${numNaranja > 1 ? 's' : ''}` : '',
            numAmarillo ? `${numAmarillo} amarilla${numAmarillo > 1 ? 's' : ''}` : '',
          ]
            .filter(Boolean)
            .join(' · ')}) — pulsa para ir al mapa:
          <div class="weather-alerts-chips">
            ${alertasClima
              .map(({ ev, idx }) => {
                const limpio = String(ev.titulo || '')
                  .replace(/^Clima\s*·\s*/i, '')
                  .replace(/\s*en ruta\s*/i, ' ')
                  .replace(/\((km\s*\d+)\)/i, '· $1')
                  .trim();
                return `<button type="button" class="wa-chip ${esc(ev.alerta)}" data-jump-alerta-idx="${idx}" title="${esc(ev.motivo || ev.titulo)}">${esc(ev.alerta === 'ROJO' ? '🚨' : '⚠️')} ${esc(ev.badge || ev.alerta)} · ${esc(limpio)}</button>`;
              })
              .join('')}
          </div>
        </div>`
      : '';

  return `
    ${bannerAlertas}
    <div class="route-timeline">
      ${eventos
        .map((ev, idx) => {
          const claseAlerta = ev.tipo === 'clima' && ev.alerta ? ` ${esc(ev.alerta)}` : '';
          const clasePill =
            ev.tipo === 'clima'
              ? esc(ev.alerta || 'VERDE')
              : ev.tipo === 'tacografo'
                ? 'AMARILLO'
                : 'INFO';
          const prefijoBadge =
            ev.tipo === 'clima' && ev.alerta === 'ROJO'
              ? '🚨 '
              : ev.tipo === 'clima' && ['NARANJA', 'AMARILLO'].includes(ev.alerta)
                ? '⚠️ '
                : '';
          const tagsHtml =
            Array.isArray(ev.tags) && ev.tags.length > 0
              ? `<div class="rt-tags">${ev.tags.map((t) => `<span class="rt-tag">${esc(t)}</span>`).join('')}</div>`
              : '';
          const motivoHtml =
            ev.tipo === 'clima' && ev.motivo
              ? `<div class="rt-motivo">${esc(ev.motivo)}</div>`
              : '';
          return `<div class="rt-item clickable ${esc(ev.tipo)}${claseAlerta}" data-hito-idx="${idx}" title="Pulsa para hacer zoom y ver HUD en el mapa">
            <div class="rt-icon">${esc(ev.icono || '•')}</div>
            <div>
              <div class="rt-head">
                <strong>${esc(ev.titulo)}</strong>
                ${ev.badge ? `<span class="pill ${clasePill}">${prefijoBadge}${esc(ev.badge)}</span>` : ''}
              </div>
              <div class="rt-meta">${esc(ev.detalle)}</div>
              ${tagsHtml}
              ${motivoHtml}
            </div>
          </div>`;
        })
        .join('')}
    </div>
  `;
}

/**
 * Formatea una fecha ISO mostrando la hora local del sistema y la hora UTC entre paréntesis.
 * Ejemplo: `18:10 (17:10 UTC)`
 */
function formatearHoraLocalYUtc(isoString) {
  if (!isoString) return '—';
  const fecha = new Date(isoString);
  if (Number.isNaN(fecha.getTime())) return String(isoString);
  const hhLocal = String(fecha.getHours()).padStart(2, '0');
  const mmLocal = String(fecha.getMinutes()).padStart(2, '0');
  const hhUtc = String(fecha.getUTCHours()).padStart(2, '0');
  const mmUtc = String(fecha.getUTCMinutes()).padStart(2, '0');
  return `${hhLocal}:${mmLocal} (${hhUtc}:${mmUtc} UTC)`;
}

/**
 * Formatea fecha y hora ISO con la hora local del sistema y la hora UTC entre paréntesis.
 * Ejemplo: `2026-12-22 18:10 (17:10 UTC)`
 */
function formatearFechaHoraLocalYUtc(isoString) {
  if (!isoString) return '—';
  const fecha = new Date(isoString);
  if (Number.isNaN(fecha.getTime())) return String(isoString);
  const y = fecha.getFullYear();
  const m = String(fecha.getMonth() + 1).padStart(2, '0');
  const d = String(fecha.getDate()).padStart(2, '0');
  return `${y}-${m}-${d} ${formatearHoraLocalYUtc(isoString)}`;
}

function etiquetaIntervaloClima(min = intervaloClimaMin) {
  const m = Math.max(30, Math.min(60, Number(min) || 60));
  return m === 60 ? '1 h' : `${m} min`;
}

function construirClaveRutaClima(hitos = [], fechaSalidaIso = '') {
  const coords = (hitos || []).map((h) => `${Number(h.lat).toFixed(3)},${Number(h.lon).toFixed(3)}`).join('|');
  const f = fechaSalidaIso ? new Date(fechaSalidaIso).toISOString().slice(0, 16) : '';
  return `${coords}@${f}`;
}

function calcularMarcasClimaSeg(durTotalSeg, intervaloMin = intervaloClimaMin) {
  const durTotal = Math.max(1800, Number(durTotalSeg || 7200));
  const pasoMin = Math.max(30, Math.min(60, Number(intervaloMin) || 60));
  const pasoSeg = pasoMin * 60;
  const marcasSeg = [0];
  for (let s = pasoSeg; s < durTotal - 600; s += pasoSeg) {
    marcasSeg.push(s);
  }
  marcasSeg.push(durTotal);
  return marcasSeg;
}

function contarPuntosClimaFaltantes(hitos, osrm, duracionConduccionSeg, fechaSalidaIso, intervaloMin = intervaloClimaMin) {
  const durTotal = Math.max(1800, Number(duracionConduccionSeg || osrm?.duracion_segundos || 7200));
  const salidaIso = fechaSalidaIso || hitos?.[0]?.eta_estimada || new Date().toISOString();
  const clave = construirClaveRutaClima(hitos, salidaIso);
  const cache = cachePuntosClimaRuta.get(clave);
  const marcas = calcularMarcasClimaSeg(durTotal, intervaloMin);
  if (!cache) return marcas.length;
  return marcas.filter((s) => !cache.has(Math.round(s / 60))).length;
}

/**
 * Genera puntos de consulta meteorológica a lo largo de la carretera real OSRM
 * (nunca línea recta) aprovechando la rejilla fina del Worker (0.08° ≈ 8,9 × 6,8 km).
 * Reutiliza de forma incremental los puntos ya descargados para la misma ruta:
 *   - Pasar a intervalos mayores (ej. 30 min → 1 h) es instantáneo (0 peticiones).
 *   - Pasar a intervalos más finos (ej. 1 h → 30 min) solicita ÚNICAMENTE los puntos que faltan.
 * Además alinea `eta_estimada` incluyendo las pausas obligatorias de tacógrafo CE 561/2006.
 */
async function consultarClimaCada2Horas(
  hitos,
  osrm,
  duracionConduccionSeg,
  fechaSalidaIso,
  { forzarRed = false, intervaloMin = intervaloClimaMin } = {}
) {
  if (!Array.isArray(hitos) || hitos.length < 2) return [];
  const durTotal = Math.max(1800, Number(duracionConduccionSeg || osrm?.duracion_segundos || 7200));
  const salidaIso = fechaSalidaIso || hitos[0]?.eta_estimada || new Date().toISOString();
  const salidaMs = new Date(salidaIso).getTime();

  const claveRuta = construirClaveRutaClima(hitos, salidaIso);
  if (forzarRed || !cachePuntosClimaRuta.has(claveRuta)) {
    cachePuntosClimaRuta.set(claveRuta, new Map());
  }
  const cacheRuta = cachePuntosClimaRuta.get(claveRuta);

  const planTaco = planificarTacografoRuta({
    duracionConduccionSegundos: durTotal,
    fechaSalida: salidaIso,
    hitos,
  });

  const marcasSeg = calcularMarcasClimaSeg(durTotal, intervaloMin);

  const fmtTiempo = (seg) => {
    const min = Math.round(seg / 60);
    if (min === 0) return '0h';
    if (min % 60 === 0) return `${min / 60}h`;
    const hh = Math.floor(min / 60);
    const mm = min % 60;
    return hh > 0 ? `${hh}h ${mm}m` : `${mm}m`;
  };

  const puntosMuestra = marcasSeg.map((seg, idx) => {
    const fraccion = durTotal > 0 ? seg / durTotal : 0;
    const coord = interpolarEnPolilinea(osrm?.geometria, hitos, fraccion);
    const minKey = Math.round(seg / 60);
    const horas = Number((seg / 3600).toFixed(2));
    // Incluye pausas obligatorias de tacógrafo para pedir al Worker la hora REAL de paso
    const etaIso = calcularInstanteConTacografo(planTaco, seg, salidaMs);
    const tLabel = fmtTiempo(seg);
    const etiqueta =
      idx === 0
        ? `0h · ${hitos[0].poblacion || 'Origen'}`
        : idx === marcasSeg.length - 1
          ? `${tLabel} · ${hitos[hitos.length - 1].poblacion || 'Destino'}`
          : `${tLabel} en ruta (km ${Math.round((osrm?.distancia_km || 0) * fraccion)})`;
    return {
      minKey,
      indice: idx,
      horas,
      etiquetaCorta: tLabel,
      etiqueta,
      lat: coord.lat,
      lon: coord.lon,
      eta_estimada: etaIso,
    };
  });

  const resultados = await Promise.all(
    puntosMuestra.map(async (p) => {
      if (!forzarRed && cacheRuta.has(p.minKey)) {
        const prev = cacheRuta.get(p.minKey);
        return { ...prev, indice: p.indice, etiqueta: p.etiqueta, etiquetaCorta: p.etiquetaCorta };
      }
      try {
        const res = await climaCliente.obtenerPrevisionPorHito(p, { forzarRed });
        const nivel = res.nivel_alerta || clasificarSeveridadSimple(res);
        const precip = Number(res.precipitacion_mm ?? res.lluvia_mm ?? 0);
        const objetoClima = {
          ...p,
          ...res,
          temperatura: Number(res.temperatura ?? 12),
          viento_kmh: Number(res.viento_kmh ?? 10),
          rachas_viento_kmh: Number(res.rachas_viento_kmh ?? res.viento_kmh ?? 10),
          precipitacion_mm: precip,
          lluvia_mm: precip,
          prob_precipitacion: Number(res.prob_precipitacion ?? 0),
          prob_nieve: Number(res.prob_nieve ?? 0),
          nieve_cm: Number(res.nieve_cm ?? 0),
          niebla: Number(res.niebla ?? 0),
          codigo_wmo: res.codigo_wmo ?? null,
          humedad_relativa: res.humedad_relativa ?? null,
          punto_rocio: res.punto_rocio ?? null,
          nubosidad: res.nubosidad ?? null,
          visibilidad_m: res.visibilidad_m ?? null,
          descripcion_tiempo: res.descripcion_tiempo || null,
          calidad_aire: res.calidad_aire || null,
          celda_clima: res.celda_clima || null,
          nivel_alerta: nivel,
        };
        objetoClima.icono = obtenerIconoClima(objetoClima);
        objetoClima.motivo_alerta = obtenerMotivoAlertaClima(objetoClima);
        objetoClima.descripcion_alerta =
          res.descripcion_alerta || objetoClima.motivo_alerta || descripcionNivel(nivel);
        cacheRuta.set(p.minKey, objetoClima);
        return objetoClima;
      } catch {
        const nivel = p.lat > 40.8 ? 'AMARILLO' : 'VERDE';
        const fallbackClima = {
          ...p,
          temperatura: p.lat > 40.8 ? 2.1 : 13.5,
          viento_kmh: p.lat > 40.8 ? 34 : 11,
          rachas_viento_kmh: p.lat > 40.8 ? 48 : 16,
          precipitacion_mm: 0,
          lluvia_mm: 0,
          prob_precipitacion: 0,
          prob_nieve: 0,
          nieve_cm: 0,
          niebla: p.lat > 40.8 ? 1 : 0,
          descripcion_tiempo: p.lat > 40.8 ? 'Niebla / ambiente frío' : 'Mayormente despejado',
          nivel_alerta: nivel,
          motivo_alerta:
            nivel === 'AMARILLO'
              ? 'Estimación local: frío/niebla en puerto'
              : 'Condiciones favorables',
          descripcion_alerta:
            nivel === 'AMARILLO' ? 'Precaución por frío/niebla en puerto' : 'Condiciones favorables',
        };
        fallbackClima.icono = obtenerIconoClima(fallbackClima);
        cacheRuta.set(p.minKey, fallbackClima);
        return fallbackClima;
      }
    })
  );

  return resultados;
}

function clasificarSeveridadSimple(c) {
  const temp = Number(c.temperatura ?? 15);
  const viento = Number(c.viento_kmh ?? 0);
  const rachas = Number(c.rachas_viento_kmh ?? 0);
  const nieve = Number(c.nieve_cm ?? 0);
  const probNieve = Number(c.prob_nieve ?? 0);
  const lluvia = Number(c.precipitacion_mm ?? c.lluvia_mm ?? 0);
  if (nieve >= 5 || probNieve >= 85 || viento >= 75 || rachas >= 95 || lluvia >= 25 || temp <= -4) return 'ROJO';
  if (nieve >= 1 || probNieve >= 60 || viento >= 55 || rachas >= 75 || lluvia >= 12 || temp <= 0) return 'NARANJA';
  if (viento >= 35 || rachas >= 45 || lluvia >= 4 || temp <= 3 || Number(c.niebla) === 1) return 'AMARILLO';
  return 'VERDE';
}

function descripcionNivel(nivel) {
  if (nivel === 'ROJO') return 'Alerta severa en carretera';
  if (nivel === 'NARANJA') return 'Fenómeno adverso en tramo';
  if (nivel === 'AMARILLO') return 'Precaución meteorológica';
  return 'Condiciones favorables';
}

function pintarMarcadoresClimaEnMapa(puntosClima = []) {
  if (!mapaLeafletInstancia || !grupoClimaMapa || !window.L) return;
  const L = window.L;
  grupoClimaMapa.clearLayers();
  for (const [k] of [...marcadoresPorClaveMapa.entries()]) {
    if (k.startsWith('clima-')) marcadoresPorClaveMapa.delete(k);
  }

  (puntosClima || []).forEach((c, idx) => {
    const clave = `clima-${c.indice ?? idx}`;
    const icono = c.icono || obtenerIconoClima(c);
    const nivel = c.nivel_alerta || 'VERDE';
    const prefijo = nivel === 'ROJO' ? '🚨 ' : nivel === 'NARANJA' || nivel === 'AMARILLO' ? '⚠️ ' : '';
    const tTxt = c.etiquetaCorta || `${c.horas}h`;
    const zIdx = nivel === 'ROJO' ? 500 : nivel === 'NARANJA' ? 420 : nivel === 'AMARILLO' ? 360 : 200;
    const icon = L.divIcon({
      className: 'tt-custom-icon',
      html: `<div class="weather-2h-pin ${esc(nivel)}">${prefijo}${esc(icono)} ${esc(tTxt)} · ${Number(c.temperatura).toFixed(0)}°C</div>`,
      iconSize: [0, 0],
      iconAnchor: [-10, 11],
    });
    const m = L.marker([c.lat, c.lon], { icon, zIndexOffset: zIdx });
    m.on('click', () => activarHitoDesdeMapa(clave));
    grupoClimaMapa.addLayer(m);
    marcadoresPorClaveMapa.set(clave, m);
  });
}

async function montarYActualizarMapaReal({
  hitos = [],
  osrm = null,
  clima2h = [],
  paradasTacografo = [],
  esConfirmada = true,
} = {}) {
  const L = window.L;
  const contMapa = document.getElementById('mapa-leaflet');
  if (!L || !contMapa) return null;

  if (mapaLeafletInstancia) {
    mapaLeafletInstancia.remove();
    mapaLeafletInstancia = null;
    capaBaseLeaflet = null;
    renderizadorCapasRuta = null;
    grupoCapasExtraMapa = null;
    grupoClimaMapa = null;
    grupoTacografoMapa = null;
    grupoEstacionesCombustibleMapa = null;
  }

  mapaLeafletInstancia = L.map(contMapa, {
    center: [40.4168, -3.7038],
    zoom: 6,
    zoomControl: true,
  });

  aplicarCapaBaseMapa(mapaLeafletInstancia, temaMapa);

  renderizadorCapasRuta = new RouteLayerRenderer({
    mapa: mapaLeafletInstancia,
    leaflet: L,
  });
  grupoCapasExtraMapa = L.layerGroup().addTo(mapaLeafletInstancia);
  grupoClimaMapa = L.layerGroup();
  if (capasVisiblesMapa.clima) grupoClimaMapa.addTo(mapaLeafletInstancia);
  grupoTacografoMapa = L.layerGroup();
  if (capasVisiblesMapa.tacografo) grupoTacografoMapa.addTo(mapaLeafletInstancia);
  marcadoresPorClaveMapa = new Map();

  let infoOsrm = osrm;
  if (!infoOsrm && hitos.length >= 2) {
    infoOsrm = await consultarRutaVialReal(hitos);
  }

  if (infoOsrm?.geometria) {
    renderizadorCapasRuta.renderizarRutaOsrm(infoOsrm.geometria, {
      estilo: esConfirmada ? 'confirmada' : 'preview',
      ajustarVista: true,
    });
  } else if (hitos.length >= 2) {
    renderizadorCapasRuta.renderizarPrevisualizacion(
      hitos.map((h) => ({ lat: Number(h.lat), lon: Number(h.lon) }))
    );
  }

  // Marcadores de origen, parada intermedia y destino
  const marcadoresHitos = hitos.map((h, idx) => ({
    id: `hito-${h.id_hito || idx}`,
    lat: Number(h.lat),
    lon: Number(h.lon),
    orden: h.orden || idx + 1,
    tipo: idx === 0 ? 'origen' : idx === hitos.length - 1 ? 'destino' : 'hito',
    titulo: h.poblacion || `Parada ${idx + 1}`,
    eta: h.eta_estimada ? formatearFechaHoraLocalYUtc(h.eta_estimada) : '',
    sinPopup: true,
    onClick: () => activarHitoDesdeMapa(`hito-${idx}`),
  }));
  renderizadorCapasRuta.actualizarMarcadores('hitos', marcadoresHitos, { sinPopup: true });

  // Marcadores de clima (destacando alertas AMARILLO/NARANJA/ROJO) en su coordenada EXACTA
  pintarMarcadoresClimaEnMapa(clima2h);

  // Marcadores de paradas obligatorias de tacógrafo en su coordenada EXACTA (anclaje superior en píxeles)
  (paradasTacografo || []).forEach((p, idx) => {
    const clave = `taco-${idx}`;
    const icon = L.divIcon({
      className: 'tt-custom-icon',
      html: `<div class="tacho-stop-badge">${esc(p.etiquetaCorta)} · ${esc(p.conduccionPrevia)}</div>`,
      iconSize: [110, 24],
      iconAnchor: [55, 28],
    });
    const m = L.marker([p.lat, p.lon], { icon, zIndexOffset: 250 });
    m.on('click', () => activarHitoDesdeMapa(clave));
    grupoTacografoMapa.addLayer(m);
    marcadoresPorClaveMapa.set(clave, m);
  });

  setTimeout(() => {
    if (mapaLeafletInstancia) {
      mapaLeafletInstancia.invalidateSize();
      if (hitos.length >= 2) {
        const bounds = L.latLngBounds(hitos.map((h) => [Number(h.lat), Number(h.lon)]));
        mapaLeafletInstancia.fitBounds(bounds, { padding: [44, 44] });
      }
    }
  }, 120);

  return infoOsrm;
}

async function auditarConsultaRuta(origenTxt, paradaTxt, destinoTxt, vehTxt, analisis, modo = 'CALCULO') {
  try {
    await registrarIncidenciaAuditoria(
      db,
      {
        tipo_incidencia: 'CONSULTA_RUTA',
        entidad: 'ruta',
        accion: 'INSERT',
        resultado: 'EXITO',
        motivo: modo === 'GUARDADO' ? 'RUTA_GUARDADA_Y_CONSULTADA' : 'CONSULTA_CALCULO_RUTA',
        ip_publica: ipPublicaCliente,
        datos_introducidos: {
          origen: origenTxt,
          parada: paradaTxt || '(directa)',
          destino: destinoTxt,
          vehiculo: vehTxt || '—',
          tortuosity_km: analisis?.tortuosity?.distancia_km ?? null,
          vial_km: analisis?.osrm?.distancia_km ?? null,
          duracion_vial: analisis?.osrm ? formatearDuracionTacografo(analisis.osrm.duracion_segundos) : null,
          puntos_clima_2h: analisis?.clima2h?.length ?? 0,
          paradas_tacografo_4h30: analisis?.paradasTacografo?.length ?? 0,
        },
      },
      sesionActual
    );
  } catch {}
}

async function analizarCorredorCompleto(hitos, fechaSalidaIso, { forzarRed = false } = {}) {
  const salidaIso = fechaSalidaIso || new Date().toISOString();
  const tortuosity = calcularTortuosityRuta(hitos);
  const osrm = await consultarRutaVialReal(hitos);
  const durReal = osrm?.duracion_segundos || tortuosity?.duracion_segundos || 0;
  const paradasTacografo = calcularParadasTacografoEnMapa(hitos, osrm, durReal, salidaIso);
  const clima2h = await consultarClimaCada2Horas(hitos, osrm, durReal, salidaIso, { forzarRed });
  return { hitos, tortuosity, osrm, paradasTacografo, clima2h, fechaSalida: salidaIso };
}

async function renderVistaRutasClima(cont) {
  const [rutas, vehiculos] = await Promise.all([
    listarRutas(db),
    listarVehiculos(db, { soloActivos: true }),
  ]);

  const rutaActiva = rutas[0] || null;
  let analisis = ultimoAnalisisRuta;
  let cargarClimaEnSegundoPlano = false;
  if (!analisis && rutaActiva) {
    const hitosInit = await listarHitosPorRuta(db, rutaActiva.id_ruta);
    const tortInit = calcularTortuosityRuta(hitosInit);
    const osrmInit = await consultarRutaVialReal(hitosInit);
    const durInit = osrmInit?.duracion_segundos || tortInit?.duracion_segundos || 0;
    const paradasInit = calcularParadasTacografoEnMapa(hitosInit, osrmInit, durInit, rutaActiva.fecha_salida);
    analisis = {
      idRuta: rutaActiva.id_ruta,
      nombreRuta: rutaActiva.nombre_ruta,
      hitos: hitosInit,
      tortuosity: tortInit,
      osrm: osrmInit,
      paradasTacografo: paradasInit,
      clima2h: [],
      fechaSalida: rutaActiva.fecha_salida,
    };
    ultimoAnalisisRuta = analisis;
    cargarClimaEnSegundoPlano = true;
  }

  const hitosMapa = analisis?.hitos || [];
  const tort = analisis?.tortuosity || null;
  const osrm = analisis?.osrm || null;
  const paradasTaco = analisis?.paradasTacografo || [];
  const clima2h = analisis?.clima2h || [];
  const desvPct =
    tort && osrm && osrm.distancia_km > 0
      ? (((tort.distancia_km - osrm.distancia_km) / osrm.distancia_km) * 100).toFixed(1)
      : null;

  const durActivaSeg = osrm?.duracion_segundos || tort?.duracion_segundos || 0;
  const distActivaKm = osrm?.distancia_km || tort?.distancia_km || 0;
  const hitosTimeline = construirHitosDeRuta({
    hitos: hitosMapa,
    paradasTacografo: paradasTaco,
    clima2h,
    osrm,
    fechaSalidaIso: analisis?.fechaSalida || hitosMapa[0]?.eta_estimada || new Date().toISOString(),
    duracionConduccionSeg: durActivaSeg,
    distanciaKm: distActivaKm,
  });

  const osrmTacoTotalSeg = osrm
    ? planificarTacografoRuta({
        duracionConduccionSegundos: osrm.duracion_segundos,
        fechaSalida: analisis?.fechaSalida || new Date().toISOString(),
        hitos: hitosMapa,
      }).duracionTotalConTacografoSeg
    : null;

  cont.innerHTML = `
    <div class="routes-workspace">
      <!-- PANEL IZQUIERDO CON 3 SUB-PESTAÑAS LIMPIAS: PLANIFICADOR | GASOLINERAS | HITOS Y CLIMA -->
      <div class="routes-left-panel">
        <div class="left-subtabs" role="tablist">
          <button type="button" class="left-subtab-btn ${subTabRutas === 'planificador' ? 'active' : ''}" data-rutas-tab="planificador">🗺️ Planificador</button>
          <button type="button" class="left-subtab-btn ${subTabRutas === 'gasolineras' ? 'active' : ''}" data-rutas-tab="gasolineras">⛽ Gasolineras</button>
          <button type="button" class="left-subtab-btn ${subTabRutas === 'hitos' ? 'active' : ''}" data-rutas-tab="hitos">🌦️ Hitos (${hitosTimeline.length})</button>
        </div>

        <!-- SUB-PESTAÑA 1: PLANIFICADOR, ESCANDALLO, NAVEGADORES Y RUTAS GUARDADAS -->
        <div data-rutas-panel="planificador" class="${subTabRutas === 'planificador' ? '' : 'hidden'}" style="display:${subTabRutas === 'planificador' ? 'flex' : 'none'};flex-direction:column;gap:12px;">
          <div class="card">
            <h3><span>Planificador de Rutas</span><span class="pill INFO">Auditado</span></h3>
            <div class="form-grid">
              <div class="field cp-ac-wrap">
                <label for="ruta-origen">Origen (CP o población)</label>
                <input id="ruta-origen" autocomplete="off" value="${esc(formRutaActual.origen)}" placeholder="Ej. 30001 Murcia" />
                <div class="cp-ac-list hidden" id="ac-ruta-origen"></div>
              </div>
              <div class="field cp-ac-wrap">
                <label for="ruta-parada">Parada intermedia (opcional)</label>
                <input id="ruta-parada" autocomplete="off" value="${esc(formRutaActual.parada)}" placeholder="Ej. 28756 Somosierra" />
                <div class="cp-ac-list hidden" id="ac-ruta-parada"></div>
              </div>
              <div class="field cp-ac-wrap">
                <label for="ruta-destino">Destino (CP o población)</label>
                <input id="ruta-destino" autocomplete="off" value="${esc(formRutaActual.destino)}" placeholder="Ej. 48001 Bilbao" />
                <div class="cp-ac-list hidden" id="ac-ruta-destino"></div>
              </div>
              <div class="field">
                <label for="ruta-vehiculo">Cabeza Tractora</label>
                <select id="ruta-vehiculo">
                  ${vehiculos
                    .filter((v) => v.estado === 'ACTIVO')
                    .map((v) => `<option value="${v.id_vehiculo}" ${Number(formRutaActual.idVehiculo) === v.id_vehiculo ? 'selected' : ''}>${esc(v.matricula)} — ${esc(v.marca)}</option>`)
                    .join('')}
                </select>
              </div>
            </div>

            <div class="btn-row">
              <button type="button" class="btn" id="btn-paso1" style="flex:1;">Calcular y trazar ruta</button>
              <button type="button" class="btn primary" id="btn-paso2" style="flex:1;">Guardar ruta</button>
            </div>
            <div id="ruta-feedback"></div>

            <div class="compare-strip" id="compare-strip">
              <div class="compare-box" id="cmp-tortuosity">
                <strong>Estimación Tortuosity Engine (Calibrado)</strong>
                <div class="cmp-val">${tort ? `${tort.distancia_km} km` : '—'}${tort?.velocidad_media_kmh ? ` <span style="font-size:11px;font-weight:600;color:#94a3b8;">(${tort.velocidad_media_kmh} km/h)</span>` : ''}</div>
                <div class="cmp-sub">${
                  tort
                    ? formatearDesgloseTiempoRuta(tort.duracion_segundos, tort.duracion_con_tacografo_seg)
                    : 'Introduce origen y destino'
                }</div>
              </div>
              <div class="compare-box" id="cmp-osrm">
                <strong>Trazado Vial Real (Perfil Camión)</strong>
                <div class="cmp-val">${osrm ? `${osrm.distancia_km} km` : '—'}${osrm?.velocidad_media_kmh ? ` <span style="font-size:11px;font-weight:600;color:#94a3b8;">(${osrm.velocidad_media_kmh} km/h)</span>` : ''}</div>
                <div class="cmp-sub">${
                  osrm
                    ? `${formatearDesgloseTiempoRuta(osrm.duracion_segundos, osrmTacoTotalSeg || osrm.duracion_segundos)}${desvPct !== null ? ` · desv. ${Number(desvPct) >= 0 ? '+' : ''}${desvPct}%` : ''}`
                    : 'Pulsa Calcular para trazar'
                }</div>
              </div>
            </div>
          </div>

          <div class="card">
            <h3><span>Escandallo y Coste del Viaje</span><span class="pill VERDE">Rentabilidad</span></h3>
            <div class="escandallo-box">
              <div class="escandallo-inputs">
                <div class="field" style="margin:0;">
                  <label for="esc-tarifa">Tarifa porte (€ opcional)</label>
                  <input id="esc-tarifa" type="number" min="0" step="10" placeholder="Ej. 1250" value="${esc(escandalloRuta.tarifaPorte)}" />
                </div>
                <div class="field" style="margin:0;">
                  <label for="esc-peajes">Peajes estimados (€)</label>
                  <input id="esc-peajes" type="number" min="0" step="5" value="${Number(escandalloRuta.peajes || 0)}" />
                </div>
              </div>
              <div id="escandallo-resultado"></div>
            </div>
          </div>

          <div class="card">
            <h3><span>Enviar ruta a navegador</span><span class="pill INFO">Deep Links + QR</span></h3>
            <div class="nav-dispatch-grid">
              <button type="button" class="btn sm nav-btn gmaps" data-enviar-nav="GOOGLE_MAPS">Google Maps</button>
              <button type="button" class="btn sm nav-btn amaps" data-enviar-nav="APPLE_MAPS">Apple Maps</button>
              <button type="button" class="btn sm nav-btn waze" data-enviar-nav="WAZE">Waze</button>
              <button type="button" class="btn sm nav-btn gpx" data-enviar-nav="GPX">GPX (Camión)</button>
            </div>
            <button type="button" class="btn sm nav-btn qr" id="btn-qr-movil" style="width:100%;margin-bottom:8px;">📱 Generar Código QR para móvil</button>
            <p class="nav-dispatch-note">
              Al enviar se marca la ruta como <strong>COMPLETADA</strong> y se registra en <strong>Registro de Viajes</strong> con conductor, vehículo, plataforma y hora. <strong>GPX</strong> conserva el trazado de camión.
            </p>
            <div id="envio-nav-feedback"></div>
          </div>

          <div class="card">
            <h3>Rutas Guardadas (${rutas.length})</h3>
            <div class="table-wrap">
              <table class="tbl">
                <thead><tr><th>Ruta</th><th>Dist.</th><th>Duración</th><th>Estado</th><th></th></tr></thead>
                <tbody>
                  ${rutas
                    .map(
                      (r) => `<tr>
                      <td><strong>${esc(r.nombre_ruta)}</strong></td>
                      <td>${Number(r.distancia_km).toFixed(0)} km</td>
                      <td>${formatearDuracionTacografo(r.duracion_segundos)}</td>
                      <td><span class="pill ${r.estado === 'COMPLETADA' ? 'COMPLETADO' : 'INFO'}">${esc(r.estado || 'PLANIFICADA')}</span></td>
                      <td><button type="button" class="btn sm" data-clima-ruta="${r.id_ruta}">Ver</button></td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- SUB-PESTAÑA 2: GASOLINERA ÓPTIMA MITECO (ZENTINELGAS) CON FILTROS EN CORREDOR VIAL REAL -->
        <div data-rutas-panel="gasolineras" class="${subTabRutas === 'gasolineras' ? '' : 'hidden'}" style="display:${subTabRutas === 'gasolineras' ? 'flex' : 'none'};flex-direction:column;gap:12px;">
          <div class="card" id="card-combustible-ruta">
            <h3><span>Gasolinera Óptima MITECO (Corredor)</span><span class="pill VERDE" id="fuel-corredor-badge">${
              ultimoResultadoCombustibleRuta?.estadisticasCorredor?.dentroCorredor
                ? `${ultimoResultadoCombustibleRuta.ranking?.length || 0} / ${ultimoResultadoCombustibleRuta.estadisticasCorredor.dentroCorredor} en ruta`
                : 'Proceso Auto 2'
            }</span></h3>
            <div class="fuel-controls-row" style="grid-template-columns:1fr 1fr;">
              <div class="field" style="margin:0;">
                <label for="fuel-litros-ruta">Litros</label>
                <input id="fuel-litros-ruta" type="number" min="50" max="1500" step="25" value="${parametrosCombustibleRuta.litros}" />
              </div>
              <div class="field" style="margin:0;">
                <label for="fuel-radio-ruta">Radio en ruta (km)</label>
                <input id="fuel-radio-ruta" type="number" min="2" max="50" step="2" value="${parametrosCombustibleRuta.radioKm}" />
              </div>
            </div>
            <div class="field" style="margin:0 0 8px 0;">
              <label for="fuel-criterio-ruta">Criterio de selección</label>
              <select id="fuel-criterio-ruta">
                <option value="ahorro_real" ${parametrosCombustibleRuta.criterio !== 'precio' ? 'selected' : ''}>Ahorro real (coste neto incluyendo desvío km × consumo)</option>
                <option value="precio" ${parametrosCombustibleRuta.criterio === 'precio' ? 'selected' : ''}>Precio más bajo (€/L en surtidor)</option>
              </select>
            </div>
            <div class="fuel-interval-bar" title="Cuando está activo, selecciona la gasolinera más económica en cada tramo horario con ventana ±50% (ej. 1h → ±30m, 2h → ±1h)">
              <label>
                <input type="checkbox" id="fuel-modo-intervalo" ${parametrosCombustibleRuta.modoIntervalo ? 'checked' : ''} />
                <span>Más económica cada</span>
              </label>
              <div style="display:flex;align-items:center;gap:5px;">
                <input id="fuel-cada-horas" type="number" min="0.5" max="8" step="0.5" value="${parametrosCombustibleRuta.cadaHoras}" ${parametrosCombustibleRuta.modoIntervalo ? '' : 'disabled'} />
                <span>h</span>
                <span class="fuel-ventana-badge" id="fuel-ventana-badge">(±${Math.round(Number(parametrosCombustibleRuta.cadaHoras || 2) * 30)} min)</span>
              </div>
            </div>
            <div class="fuel-filter-chips" id="fuel-filter-chips" title="Filtros aplicados exclusivamente sobre la polilínea vial real de la ruta">
              <button type="button" class="chip-toggle ${filtrosServiciosFuel.abiertasAhora ? 'active' : ''}" data-fuel-filter="abiertasAhora">🟢 Abiertas ahora</button>
              <button type="button" class="chip-toggle ${filtrosServiciosFuel.abiertaAlPasar ? 'active' : ''}" data-fuel-filter="abiertaAlPasar" title="Calcula la hora exacta de paso desde tu hora de salida (incl. pausas tacógrafo)">🕒 Abierta al pasar</button>
              <button type="button" class="chip-toggle ${filtrosServiciosFuel.solo24h ? 'active' : ''}" data-fuel-filter="solo24h">🕐 24/7</button>
              <button type="button" class="chip-toggle ${filtrosServiciosFuel.toilets ? 'active' : ''}" data-fuel-filter="toilets">🚻 Aseos</button>
              <button type="button" class="chip-toggle ${filtrosServiciosFuel.cafe ? 'active' : ''}" data-fuel-filter="cafe">☕ Cafetería</button>
              <button type="button" class="chip-toggle ${filtrosServiciosFuel.shop ? 'active' : ''}" data-fuel-filter="shop">🛒 Tienda</button>
              <button type="button" class="chip-toggle ${filtrosServiciosFuel.carWash ? 'active' : ''}" data-fuel-filter="carWash">🚿 Lavado</button>
              <button type="button" class="chip-toggle ${filtrosServiciosFuel.air ? 'active' : ''}" data-fuel-filter="air">💨 Aire</button>
            </div>
            <button type="button" class="btn primary sm" id="btn-buscar-gasolinera-optima" style="width:100%;margin-bottom:8px;">Buscar gasolineras en ruta</button>
            <div id="fuel-ruta-resultado">${renderTarjetaCombustibleRuta(ultimoResultadoCombustibleRuta)}</div>
          </div>
        </div>

        <!-- SUB-PESTAÑA 3: HITOS DE RUTA Y CLIMA POR INTERVALO (30 MIN - 1 H) -->
        <div data-rutas-panel="hitos" class="${subTabRutas === 'hitos' ? '' : 'hidden'}" style="display:${subTabRutas === 'hitos' ? 'flex' : 'none'};flex-direction:column;gap:12px;">
          <div class="card">
            <h3><span>Hitos de la Ruta</span><span class="pill INFO" id="hitos-ruta-count">${hitosTimeline.length} hito(s)</span></h3>
            <div class="weather-interval-bar" title="Rejilla fina del Cloudflare Weather Worker: 0.08° ≈ 8,9 × 6,8 km (~7 min en camión). Intervalo ajustable entre 30 min y 1 h.">
              <span>Muestreo clima · rejilla Worker <code>0.08°</code> (≈ 8,9 × 6,8 km · ~7 min/celda):</span>
              <div class="weather-interval-row">
                <select id="clima-intervalo-min">
                  <option value="60" ${intervaloClimaMin === 60 ? 'selected' : ''}>Cada 1 hora (≈80 km · por defecto)</option>
                  <option value="45" ${intervaloClimaMin === 45 ? 'selected' : ''}>Cada 45 min (≈60 km · intermedio)</option>
                  <option value="30" ${intervaloClimaMin === 30 ? 'selected' : ''}>Cada 30 min (≈40 km · alta precisión)</option>
                </select>
                <button type="button" class="btn sm primary" id="btn-recalcular-clima">Actualizar</button>
              </div>
            </div>
            <div id="taco-paradas-box">
              ${renderHitosDeRuta(hitosTimeline)}
            </div>
          </div>

          <div class="card">
            <h3><span id="clima-card-title">Clima cada ${esc(etiquetaIntervaloClima(intervaloClimaMin))} de Conducción</span><span class="pill VERDE" id="clima-puntos-count">${clima2h.length} puntos</span></h3>
            <div id="clima-resultados">
              ${renderTablaClima2h(clima2h)}
            </div>
          </div>
        </div>
      </div>

      <!-- PANEL DERECHO: MAPA INTERACTIVO A PANTALLA COMPLETA -->
      <div class="routes-right-map">
        <div class="map-toolbar" style="margin-top:0;flex-wrap:wrap;gap:6px;">
          <span id="map-route-status">
            ${
              osrm
                ? `Trazado real: <strong>${osrm.distancia_km} km</strong> · ${formatearDuracionTacografo(osrm.duracion_segundos)} · ${paradasTaco.length} parada(s) tacógrafo · clima cada ${esc(etiquetaIntervaloClima(intervaloClimaMin))}`
                : 'Mapa interactivo cargado'
            }
          </span>
          <div class="map-layer-toggles">
            <button type="button" class="layer-toggle-btn ${capasVisiblesMapa.clima ? 'active' : ''}" data-toggle-capa="clima">🌦️ Clima</button>
            <button type="button" class="layer-toggle-btn ${capasVisiblesMapa.gasolineras ? 'active' : ''}" data-toggle-capa="gasolineras">⛽ Gasolineras</button>
            <button type="button" class="layer-toggle-btn ${capasVisiblesMapa.tacografo ? 'active' : ''}" data-toggle-capa="tacografo">⏸️ Tacógrafo</button>
            <button type="button" class="btn sm" id="btn-map-theme">${temaMapa === 'dark' ? 'Mapa Claro' : 'Mapa Nocturno'}</button>
            <button type="button" class="btn sm" id="btn-map-fit">Centrar ruta</button>
          </div>
        </div>
        <div class="map-box">
          <div id="mapa-leaflet"></div>
          <div id="map-hito-hud" class="map-hito-hud hidden"></div>
          <div class="map-legend">
            <span><strong style="color:#16a34a;">●</strong> Origen / Clima OK</span>
            <span><strong style="color:#2563eb;">●</strong> Parada</span>
            <span><strong style="color:#dc2626;">●</strong> Destino</span>
            <span><strong style="color:#f59e0b;">●</strong> Alerta clima (30m–1h)</span>
            <span><strong style="color:#7c3aed;">●</strong> Pausa tacógrafo (4,5h)</span>
          </div>
        </div>
      </div>
    </div>
  `;

  await montarYActualizarMapaReal({
    hitos: hitosMapa,
    osrm,
    clima2h,
    paradasTacografo: paradasTaco,
    esConfirmada: true,
  });

  if (ultimoResultadoCombustibleRuta?.modoIntervalo && ultimoResultadoCombustibleRuta?.porTramo2h?.length) {
    pintarEstacionesCombustibleEnMapa(
      ultimoResultadoCombustibleRuta.porTramo2h,
      ultimoResultadoCombustibleRuta.estacionOptima?.codigo_miteco
    );
  } else if (ultimoResultadoCombustibleRuta?.ranking?.length) {
    const longKmInit =
      ultimoResultadoCombustibleRuta.estadisticasCorredor?.longitudPolilineaKm ||
      ultimoAnalisisRuta?.osrm?.distancia_km ||
      0;
    pintarEstacionesCombustibleEnMapa(
      seleccionarMuestraDistribuidaEstaciones(
        ultimoResultadoCombustibleRuta.ranking,
        longKmInit,
        10,
        ultimoResultadoCombustibleRuta.criterio || 'ahorro_real'
      ),
      ultimoResultadoCombustibleRuta.estacionOptima?.codigo_miteco
    );
  }

  // 1. Sub-pestañas del panel izquierdo (Planificador | Gasolineras | Hitos y Clima) sin recargar el mapa
  cont.querySelectorAll('[data-rutas-tab]').forEach((btnTab) => {
    btnTab.addEventListener('click', () => {
      subTabRutas = btnTab.dataset.rutasTab;
      cont.querySelectorAll('[data-rutas-tab]').forEach((b) =>
        b.classList.toggle('active', b.dataset.rutasTab === subTabRutas)
      );
      cont.querySelectorAll('[data-rutas-panel]').forEach((panel) => {
        const visible = panel.dataset.rutasPanel === subTabRutas;
        panel.classList.toggle('hidden', !visible);
        panel.style.display = visible ? 'flex' : 'none';
      });
    });
  });

  // 2. Capas del mapa (Clima, Gasolineras, Tacógrafo)
  const sincronizarCapasMapa = () => {
    if (!mapaLeafletInstancia) return;
    if (grupoClimaMapa) {
      if (capasVisiblesMapa.clima) grupoClimaMapa.addTo(mapaLeafletInstancia);
      else mapaLeafletInstancia.removeLayer(grupoClimaMapa);
    }
    if (grupoEstacionesCombustibleMapa) {
      if (capasVisiblesMapa.gasolineras) grupoEstacionesCombustibleMapa.addTo(mapaLeafletInstancia);
      else mapaLeafletInstancia.removeLayer(grupoEstacionesCombustibleMapa);
    }
    if (grupoTacografoMapa) {
      if (capasVisiblesMapa.tacografo) grupoTacografoMapa.addTo(mapaLeafletInstancia);
      else mapaLeafletInstancia.removeLayer(grupoTacografoMapa);
    }
  };
  cont.querySelectorAll('[data-toggle-capa]').forEach((btnCapa) => {
    btnCapa.addEventListener('click', () => {
      const capa = btnCapa.dataset.toggleCapa;
      capasVisiblesMapa[capa] = !capasVisiblesMapa[capa];
      btnCapa.classList.toggle('active', capasVisiblesMapa[capa]);
      sincronizarCapasMapa();
    });
  });

  // 3. Escandallo / Coste estimado del viaje (en vivo)
  const actualizarEscandalloUI = () => {
    const boxEsc = document.getElementById('escandallo-resultado');
    if (!boxEsc) return;
    const distKm = Number(ultimoAnalisisRuta?.osrm?.distancia_km || ultimoAnalisisRuta?.tortuosity?.distancia_km || 0);
    if (distKm <= 0) {
      boxEsc.innerHTML = '<div class="alert" style="margin:0;">Calcula una ruta para estimar el escandallo.</div>';
      return;
    }
    const vehSelId = Number(document.getElementById('ruta-vehiculo')?.value || formRutaActual.idVehiculo);
    const vehObj = vehiculos.find((v) => Number(v.id_vehiculo) === vehSelId) || vehiculos[0];
    const consumoL100 = Number(vehObj?.consumo_medio || 30.0);
    const precioL = Number(ultimoResultadoCombustibleRuta?.estacionOptima?.precio_gasoleo_a || 1.50);
    const origenPrecio = ultimoResultadoCombustibleRuta?.estacionOptima
      ? `óptima ZentinelGas (${precioL.toFixed(3)} €/L)`
      : `ref. (${precioL.toFixed(3)} €/L)`;
    const peajes = Math.max(0, Number(document.getElementById('esc-peajes')?.value || 0));
    const tarifaRaw = document.getElementById('esc-tarifa')?.value;
    const tarifa = tarifaRaw !== '' && tarifaRaw != null ? Math.max(0, Number(tarifaRaw)) : null;
    escandalloRuta = { tarifaPorte: tarifaRaw ?? '', peajes };

    const litrosEst = (distKm * consumoL100) / 100;
    const costeFuel = litrosEst * precioL;
    const costeOp = distKm * 0.45;
    const costeTotal = costeFuel + costeOp + peajes;
    const costePorKm = costeTotal / distKm;
    const margenEur = tarifa != null && tarifa > 0 ? tarifa - costeTotal : null;
    const margenPct = margenEur != null && tarifa > 0 ? (margenEur / tarifa) * 100 : null;

    boxEsc.innerHTML = `
      <div style="font-size:10.8px;color:#94a3b8;margin-bottom:6px;">
        Base: ${distKm.toFixed(0)} km · ${consumoL100.toFixed(1)} L/100 (${litrosEst.toFixed(0)} L) · ${origenPrecio}
      </div>
      <div class="escandallo-grid">
        <div class="escandallo-kv"><span>Combustible est.</span><strong>${costeFuel.toFixed(2)} €</strong></div>
        <div class="escandallo-kv"><span>Operativo (0,45 €/km)</span><strong>${costeOp.toFixed(2)} €</strong></div>
        <div class="escandallo-kv total"><span>Coste total viaje</span><strong style="color:#38bdf8;">${costeTotal.toFixed(2)} €</strong></div>
        <div class="escandallo-kv"><span>Coste por km</span><strong>${costePorKm.toFixed(3)} €/km</strong></div>
        ${
          margenEur != null
            ? `<div class="escandallo-kv ${margenEur >= 0 ? 'margen-ok' : 'margen-neg'}" style="grid-column:1 / -1;">
                <span>Margen estimado del porte</span>
                <strong style="color:${margenEur >= 0 ? '#4ade80' : '#fca5a5'};">${margenEur >= 0 ? '+' : ''}${margenEur.toFixed(2)} € (${margenPct.toFixed(1)}%)</strong>
              </div>`
            : ''
        }
      </div>
    `;
  };
  actualizarEscandalloUI();
  document.getElementById('esc-tarifa')?.addEventListener('input', actualizarEscandalloUI);
  document.getElementById('esc-peajes')?.addEventListener('input', actualizarEscandalloUI);
  document.getElementById('ruta-vehiculo')?.addEventListener('change', actualizarEscandalloUI);

  // 4. Botón Código QR para enviar ruta al móvil
  document.getElementById('btn-qr-movil')?.addEventListener('click', () => {
    const hitosEnvio = ultimoAnalisisRuta?.hitos || [];
    if (hitosEnvio.length < 2) {
      const fbNav = document.getElementById('envio-nav-feedback');
      if (fbNav) fbNav.innerHTML = '<div class="alert err">Calcula o selecciona primero una ruta para generar su QR.</div>';
      return;
    }
    abrirModalQrRuta(hitosEnvio, ultimoAnalisisRuta?.nombreRuta || 'Ruta 3T');
  });

  // 5. Filtros de disponibilidad, hora de paso, servicios OSM y modo por intervalo (±50%) sobre la polilínea vial real OSRM
  const actualizarBadgeVentana = () => {
    const hVal = Math.max(0.5, Math.min(8, Number(String(document.getElementById('fuel-cada-horas')?.value || parametrosCombustibleRuta.cadaHoras || '2').replace(',', '.')) || 2));
    const minMitad = Math.round(hVal * 30);
    const badgeV = document.getElementById('fuel-ventana-badge');
    if (badgeV) {
      badgeV.textContent = minMitad >= 60 && minMitad % 60 === 0 ? `(±${minMitad / 60} h)` : `(±${minMitad} min)`;
    }
  };

  const aplicarFiltrosGasolinerasUI = () => {
    actualizarBadgeVentana();
    if (!ultimoResultadoCombustibleRuta) return;
    const base = ultimoResultadoCombustibleRuta.rankingCompleto || ultimoResultadoCombustibleRuta.ranking || [];
    const criterio = document.getElementById('fuel-criterio-ruta')?.value === 'precio' ? 'precio' : 'ahorro_real';
    const modoIntervalo = Boolean(document.getElementById('fuel-modo-intervalo')?.checked);
    const cadaHorasRaw = String(document.getElementById('fuel-cada-horas')?.value || parametrosCombustibleRuta.cadaHoras || '2').replace(',', '.');
    const cadaHoras = Math.max(0.5, Math.min(8, Number(cadaHorasRaw) || 2));
    parametrosCombustibleRuta.criterio = criterio;
    parametrosCombustibleRuta.modoIntervalo = modoIntervalo;
    parametrosCombustibleRuta.cadaHoras = cadaHoras;

    const longPoliKm =
      ultimoResultadoCombustibleRuta.estadisticasCorredor?.longitudPolilineaKm ||
      ultimoAnalisisRuta?.osrm?.distancia_km ||
      ultimoAnalisisRuta?.tortuosity?.distancia_km ||
      0;

    // Enriquecer cada estación del corredor con su hora exacta de paso (salida + tacógrafo) y estado "abierta al pasar"
    enriquecerEtasEstacionesEnRuta(base, ultimoAnalisisRuta, longPoliKm);

    const filtradas = filtrarEstacionesPorServicios(base, filtrosServiciosFuel);
    filtradas.sort((a, b) =>
      criterio === 'precio'
        ? a.precio_gasoleo_a - b.precio_gasoleo_a || a.coste_neto - b.coste_neto || a.desvio_km - b.desvio_km
        : a.coste_neto - b.coste_neto || a.precio_gasoleo_a - b.precio_gasoleo_a || a.desvio_km - b.desvio_km
    );

    ultimoResultadoCombustibleRuta.ranking = filtradas;
    ultimoResultadoCombustibleRuta.estacionOptima = filtradas[0] || null;
    ultimoResultadoCombustibleRuta.criterio = criterio;
    ultimoResultadoCombustibleRuta.modoIntervalo = modoIntervalo;
    ultimoResultadoCombustibleRuta.cadaHoras = cadaHoras;

    const puntosClimaActivos = ultimoAnalisisRuta?.clima2h || [];
    const durRutaSeg = ultimoAnalisisRuta?.osrm?.duracion_segundos || ultimoAnalisisRuta?.tortuosity?.duracion_segundos || 0;

    ultimoResultadoCombustibleRuta.porTramo2h = modoIntervalo
      ? seleccionarGasolinerasPorIntervaloHorario(
          filtradas,
          longPoliKm,
          durRutaSeg,
          cadaHoras,
          puntosClimaActivos,
          criterio
        )
      : [];

    const boxRes = document.getElementById('fuel-ruta-resultado');
    const badgeEl = document.getElementById('fuel-corredor-badge');
    if (boxRes) boxRes.innerHTML = renderTarjetaCombustibleRuta(ultimoResultadoCombustibleRuta);
    if (badgeEl) {
      badgeEl.textContent = `${filtradas.length} / ${base.length} en ruta`;
    }
    if (modoIntervalo && ultimoResultadoCombustibleRuta.porTramo2h.length > 0) {
      pintarEstacionesCombustibleEnMapa(
        ultimoResultadoCombustibleRuta.porTramo2h,
        ultimoResultadoCombustibleRuta.estacionOptima?.codigo_miteco
      );
    } else if (filtradas.length > 0) {
      pintarEstacionesCombustibleEnMapa(
        seleccionarMuestraDistribuidaEstaciones(filtradas, longPoliKm, 10, criterio),
        filtradas[0]?.codigo_miteco
      );
    } else {
      pintarEstacionesCombustibleEnMapa([], null);
    }
    actualizarEscandalloUI();
  };

  document.getElementById('fuel-modo-intervalo')?.addEventListener('change', (ev) => {
    const inpCada = document.getElementById('fuel-cada-horas');
    if (inpCada) inpCada.disabled = !ev.target.checked;
    aplicarFiltrosGasolinerasUI();
  });
  document.getElementById('fuel-cada-horas')?.addEventListener('input', aplicarFiltrosGasolinerasUI);
  document.getElementById('fuel-criterio-ruta')?.addEventListener('change', aplicarFiltrosGasolinerasUI);

  cont.querySelectorAll('[data-fuel-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const k = chip.dataset.fuelFilter;
      filtrosServiciosFuel[k] = !filtrosServiciosFuel[k];
      chip.classList.toggle('active', filtrosServiciosFuel[k]);
      aplicarFiltrosGasolinerasUI();
    });
  });

  // Botón Proceso Automatizado 2 — Gasolinera Óptima MITECO (ZentinelGas Worker)
  const btnBuscarFuel = document.getElementById('btn-buscar-gasolinera-optima');
  if (btnBuscarFuel) {
    btnBuscarFuel.addEventListener('click', async () => {
      const boxRes = document.getElementById('fuel-ruta-resultado');
      const badgeEl = document.getElementById('fuel-corredor-badge');
      const litros = Math.max(50, Number(document.getElementById('fuel-litros-ruta')?.value || 300));
      const radioKm = Math.max(2, Number(document.getElementById('fuel-radio-ruta')?.value || 20));
      const modoIntervalo = Boolean(document.getElementById('fuel-modo-intervalo')?.checked);
      const cadaHorasRaw = String(document.getElementById('fuel-cada-horas')?.value || '2').replace(',', '.');
      const cadaHoras = Math.max(0.5, Math.min(8, Number(cadaHorasRaw) || 2));
      const criterio = document.getElementById('fuel-criterio-ruta')?.value === 'precio' ? 'precio' : 'ahorro_real';
      parametrosCombustibleRuta = { litros, radioKm, cadaHoras, modoIntervalo, criterio };

      const geomOsrm = ultimoAnalisisRuta?.osrm?.geometria;
      const tieneGeomReal =
        (Array.isArray(geomOsrm) && geomOsrm.length >= 2) ||
        (geomOsrm && Array.isArray(geomOsrm.coordinates) && geomOsrm.coordinates.length >= 2);
      const poli = tieneGeomReal
        ? geomOsrm
        : (ultimoAnalisisRuta?.hitos || []).map((h) => [Number(h.lat), Number(h.lon)]);

      const numPuntosPoli = Array.isArray(poli) ? poli.length : poli?.coordinates?.length || 0;
      if (numPuntosPoli < 2) {
        if (boxRes) boxRes.innerHTML = '<div class="alert err">Calcula o selecciona primero una ruta.</div>';
        return;
      }

      btnBuscarFuel.disabled = true;
      btnBuscarFuel.textContent = 'Escaneando...';
      if (boxRes) {
        boxRes.innerHTML = '<div class="alert">Escaneando catálogo MITECO (>11.500 estaciones) vía ZentinelGas en corredor de ' + radioKm + ' km...</div>';
      }

      try {
        const vehSelId = Number(document.getElementById('ruta-vehiculo')?.value || formRutaActual.idVehiculo);
        const vehObj = vehiculos.find((v) => Number(v.id_vehiculo) === vehSelId) || vehiculos[0];
        const consumoVeh = Number(vehObj?.consumo_medio || 31.5);

        const resFuel = await ejecutarProcesoGasolineraOptima(db, {
          polilinea: poli,
          clienteCatalogo: clienteCombustible,
          radioKm,
          litrosRepostaje: litros,
          consumoL100Km: consumoVeh,
          costeOperativoKm: 0.45,
          topAPersistir: 5,
          validarVigenciaEstricta: false,
          sesion: sesionActual,
        });

        // Preservar el conjunto completo ya filtrado sobre la polilínea vial real OSRM para filtros instantáneos
        resFuel.rankingCompleto = [...(resFuel.ranking || [])];
        resFuel.cadaHoras = cadaHoras;
        resFuel.criterio = criterio;
        ultimoResultadoCombustibleRuta = resFuel;
        aplicarFiltrosGasolinerasUI();

        // Persistir también en estacion_serv las gasolineras seleccionadas por tramo
        for (const tramo of ultimoResultadoCombustibleRuta.porTramo2h || []) {
          if (tramo.estacion) {
            const g = await upsertEstacionServicio(db, tramo.estacion);
            tramo.estacion.id_estacion = g?.id_estacion ?? tramo.estacion.id_estacion;
          }
        }
        if (ultimoResultadoCombustibleRuta.estacionOptima) {
          enfocarHitoEnMapa(construirEventoHudEstacion(ultimoResultadoCombustibleRuta.estacionOptima, true));
        }
      } catch (err) {
        if (boxRes) boxRes.innerHTML = `<div class="alert err">Error consultando catálogo MITECO: ${esc(err.message)}</div>`;
      } finally {
        btnBuscarFuel.disabled = false;
        btnBuscarFuel.textContent = 'Buscar gasolineras en ruta';
      }
    });
  }

  // Clics delegados dentro de la tarjeta de combustible en ruta (zoom + HUD, añadir como parada o registrar repostaje)
  const anadirEstacionComoParada = async (est) => {
    if (!est || !ultimoAnalisisRuta?.hitos || ultimoAnalisisRuta.hitos.length < 2) return;
    const hitosActuales = [...ultimoAnalisisRuta.hitos];
    const nuevaParada = {
      orden: hitosActuales.length,
      tipo_hito: 'PARADA',
      poblacion: `⛽ ${est.rotulo}${est.localidad ? ` (${est.localidad})` : ''}`,
      lat: Number(est.lat),
      lon: Number(est.lon),
      eta_estimada: new Date().toISOString(),
      tiempo_estancia_min: 20,
    };
    // Insertar en el orden real a lo largo de la ruta según km acumulado (evitando zig-zag si ya hay paradas)
    const kmNueva = Number.isFinite(Number(est.km_ruta_aprox))
      ? Number(est.km_ruta_aprox)
      : calcularDistanciaHaversine(hitosActuales[0], nuevaParada);
    const legsPrev = ultimoAnalisisRuta?.osrm?.legs;
    let insertIdx = hitosActuales.length - 1;
    let acumKmLeg = 0;
    for (let i = 1; i < hitosActuales.length - 1; i++) {
      const kmExistente =
        Array.isArray(legsPrev) && legsPrev[i - 1]
          ? (acumKmLeg += Number(legsPrev[i - 1].distance || 0) / 1000)
          : calcularDistanciaHaversine(hitosActuales[0], hitosActuales[i]);
      if (kmNueva < kmExistente) {
        insertIdx = i;
        break;
      }
    }
    hitosActuales.splice(insertIdx, 0, nuevaParada);
    hitosActuales.forEach((h, i) => {
      h.orden = i + 1;
      h.tipo_hito = i === 0 ? 'ORIGEN' : i === hitosActuales.length - 1 ? 'DESTINO' : 'PARADA';
    });
    const boxRes = document.getElementById('fuel-ruta-resultado');
    if (boxRes) {
      boxRes.insertAdjacentHTML('afterbegin', `<div class="alert">Recalculando trazado vial real OSRM pasando por <strong>${esc(est.rotulo)}</strong>...</div>`);
    }
    const salidaIso = ultimoAnalisisRuta.fechaSalida || new Date().toISOString();
    const nuevoAnalisis = await analizarCorredorCompleto(hitosActuales, salidaIso);
    nuevoAnalisis.idRuta = ultimoAnalisisRuta.idRuta || null;
    nuevoAnalisis.nombreRuta = ultimoAnalisisRuta.nombreRuta || `${hitosActuales[0].poblacion} → ${hitosActuales[hitosActuales.length - 1].poblacion}`;
    ultimoAnalisisRuta = nuevoAnalisis;
    formRutaActual.parada = `${est.cp || ''} ${est.localidad || est.rotulo}`.trim();
    subTabRutas = 'hitos';
    await renderVistaRutasClima(cont);
  };

  const fuelBoxCont = document.getElementById('fuel-ruta-resultado');
  if (fuelBoxCont) {
    fuelBoxCont.addEventListener('click', async (e) => {
      const btnParadaOpt = e.target.closest('[data-anadir-parada-optima]');
      if (btnParadaOpt) {
        e.stopPropagation();
        await anadirEstacionComoParada(ultimoResultadoCombustibleRuta?.estacionOptima);
        return;
      }
      const btnParadaAlt = e.target.closest('[data-anadir-parada-rank-idx]');
      if (btnParadaAlt) {
        e.stopPropagation();
        const rIdx = Number(btnParadaAlt.dataset.anadirParadaRankIdx);
        await anadirEstacionComoParada(ultimoResultadoCombustibleRuta?.ranking?.[rIdx]);
        return;
      }
      const btnParadaTramo = e.target.closest('[data-anadir-parada-tramo-idx]');
      if (btnParadaTramo) {
        e.stopPropagation();
        const tIdx = Number(btnParadaTramo.dataset.anadirParadaTramoIdx);
        await anadirEstacionComoParada(ultimoResultadoCombustibleRuta?.porTramo2h?.[tIdx]?.estacion);
        return;
      }
      const btnRepTramo = e.target.closest('[data-registrar-tramo-idx]');
      if (btnRepTramo) {
        e.stopPropagation();
        const tIdx = Number(btnRepTramo.dataset.registrarTramoIdx);
        const est = ultimoResultadoCombustibleRuta?.porTramo2h?.[tIdx]?.estacion;
        if (est) {
          formRepostajePrefill = {
            id_estacion: est.id_estacion || null,
            precio_litro: est.precio_gasoleo_a,
            litros: parametrosCombustibleRuta.litros,
            id_ruta: ultimoAnalisisRuta?.idRuta || null,
            id_vehiculo: Number(document.getElementById('ruta-vehiculo')?.value || formRutaActual.idVehiculo) || null,
            estacion_rotulo: est.rotulo,
          };
          vistaActiva = 'combustible';
          try { localStorage.setItem(STORAGE_VISTA_KEY, vistaActiva); } catch {}
          renderSidebar();
          await renderVistaActual();
        }
        return;
      }
      const btnRep = e.target.closest('[data-registrar-repostaje-idx]');
      if (btnRep) {
        const idx = Number(btnRep.dataset.registrarRepostajeIdx);
        const est = ultimoResultadoCombustibleRuta?.ranking?.[idx];
        if (est) {
          formRepostajePrefill = {
            id_estacion: est.id_estacion || null,
            precio_litro: est.precio_gasoleo_a,
            litros: parametrosCombustibleRuta.litros,
            id_ruta: ultimoAnalisisRuta?.idRuta || null,
            id_vehiculo: Number(document.getElementById('ruta-vehiculo')?.value || formRutaActual.idVehiculo) || null,
            estacion_rotulo: est.rotulo,
          };
          vistaActiva = 'combustible';
          try { localStorage.setItem(STORAGE_VISTA_KEY, vistaActiva); } catch {}
          renderSidebar();
          await renderVistaActual();
        }
        return;
      }
      const btnVerTramo = e.target.closest('[data-ver-tramo-idx]');
      if (btnVerTramo) {
        const tIdx = Number(btnVerTramo.dataset.verTramoIdx);
        const tramo = ultimoResultadoCombustibleRuta?.porTramo2h?.[tIdx];
        if (tramo?.estacion) {
          fuelBoxCont.querySelectorAll('.fuel-alt-item.is-active').forEach((el) => el.classList.remove('is-active'));
          if (btnVerTramo.classList.contains('fuel-alt-item')) btnVerTramo.classList.add('is-active');
          const esGlobalOpt =
            tramo.estacion.codigo_miteco === ultimoResultadoCombustibleRuta?.estacionOptima?.codigo_miteco;
          enfocarHitoEnMapa(construirEventoHudEstacion(tramo.estacion, esGlobalOpt, tramo));
        }
        return;
      }
      const btnVer = e.target.closest('[data-ver-estacion-idx]');
      if (btnVer) {
        const idx = Number(btnVer.dataset.verEstacionIdx);
        const est = ultimoResultadoCombustibleRuta?.ranking?.[idx];
        if (est) {
          fuelBoxCont.querySelectorAll('.fuel-alt-item.is-active').forEach((el) => el.classList.remove('is-active'));
          if (btnVer.classList.contains('fuel-alt-item')) btnVer.classList.add('is-active');
          enfocarHitoEnMapa(construirEventoHudEstacion(est, idx === 0));
        }
      }
    });
  }

  // Helper para actualizar solo la capa de clima, hitos, tabla y campana sin recargar el mapa
  const aplicarPuntosClimaEnUI = (ptsClima) => {
    if (ultimoAnalisisRuta) ultimoAnalisisRuta.clima2h = ptsClima;
    const box = document.getElementById('clima-resultados');
    if (box) box.innerHTML = renderTablaClima2h(ptsClima);
    const lblTit = document.getElementById('clima-card-title');
    if (lblTit) lblTit.textContent = `Clima cada ${etiquetaIntervaloClima(intervaloClimaMin)} de Conducción`;
    const lblCnt = document.getElementById('clima-puntos-count');
    if (lblCnt) lblCnt.textContent = `${ptsClima.length} puntos`;
    const statusMap = document.getElementById('map-route-status');
    if (statusMap && ultimoAnalisisRuta?.osrm) {
      statusMap.innerHTML = `Trazado real: <strong>${ultimoAnalisisRuta.osrm.distancia_km} km</strong> · ${formatearDuracionTacografo(ultimoAnalisisRuta.osrm.duracion_segundos)} · ${(ultimoAnalisisRuta.paradasTacografo || []).length} parada(s) tacógrafo · clima cada ${esc(etiquetaIntervaloClima(intervaloClimaMin))}`;
    }
    const durBaseAct = ultimoAnalisisRuta?.osrm?.duracion_segundos || ultimoAnalisisRuta?.tortuosity?.duracion_segundos || 0;
    const hitosActualizados = construirHitosDeRuta({
      hitos: ultimoAnalisisRuta?.hitos || hitosMapa,
      paradasTacografo: ultimoAnalisisRuta?.paradasTacografo || paradasTaco,
      clima2h: ptsClima,
      osrm: ultimoAnalisisRuta?.osrm || osrm,
      fechaSalidaIso: ultimoAnalisisRuta?.fechaSalida || hitosMapa[0]?.eta_estimada || new Date().toISOString(),
      duracionConduccionSeg: durBaseAct,
      distanciaKm: ultimoAnalisisRuta?.osrm?.distancia_km || ultimoAnalisisRuta?.tortuosity?.distancia_km || 0,
    });
    const tacoBoxBg = document.getElementById('taco-paradas-box');
    if (tacoBoxBg) tacoBoxBg.innerHTML = renderHitosDeRuta(hitosActualizados);
    const hitosCountBg = document.getElementById('hitos-ruta-count');
    if (hitosCountBg) hitosCountBg.textContent = `${hitosActualizados.length} hito(s)`;
    pintarMarcadoresClimaEnMapa(ptsClima);
    actualizarCentroAlertas();
  };

  // Selector de intervalo de muestreo de clima (30 min - 1 hora, por defecto 1 h)
  // Reutiliza puntos ya descargados; solo pide al Worker los que falten.
  const refrescarClimaPorIntervalo = async (forzarRed = false) => {
    const sel = document.getElementById('clima-intervalo-min');
    const btn = document.getElementById('btn-recalcular-clima');
    intervaloClimaMin = Math.max(30, Math.min(60, Number(sel?.value || intervaloClimaMin) || 60));
    const hitosAct = ultimoAnalisisRuta?.hitos || hitosMapa;
    if (!hitosAct || hitosAct.length < 2) return;
    const osrmAct = ultimoAnalisisRuta?.osrm || osrm;
    const durBase = osrmAct?.duracion_segundos || ultimoAnalisisRuta?.tortuosity?.duracion_segundos || 0;
    const faltan = forzarRed
      ? -1
      : contarPuntosClimaFaltantes(hitosAct, osrmAct, durBase, ultimoAnalisisRuta?.fechaSalida, intervaloClimaMin);

    if (faltan === 0) {
      // Todos los puntos ya están cacheados -> filtrado instantáneo sin estado de carga ni red
      const pts = await consultarClimaCada2Horas(hitosAct, osrmAct, durBase, ultimoAnalisisRuta?.fechaSalida, {
        forzarRed: false,
        intervaloMin: intervaloClimaMin,
      });
      aplicarPuntosClimaEnUI(pts);
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = faltan > 0 ? `+${faltan} ptos...` : 'Actualizando...';
    }
    try {
      const pts = await consultarClimaCada2Horas(hitosAct, osrmAct, durBase, ultimoAnalisisRuta?.fechaSalida, {
        forzarRed,
        intervaloMin: intervaloClimaMin,
      });
      aplicarPuntosClimaEnUI(pts);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Actualizar';
      }
    }
  };
  document.getElementById('clima-intervalo-min')?.addEventListener('change', () => refrescarClimaPorIntervalo(false));
  document.getElementById('btn-recalcular-clima')?.addEventListener('click', () => refrescarClimaPorIntervalo(true));

  // Si entramos por primera vez, cargar clima en segundo plano sin bloquear el mapa
  if (cargarClimaEnSegundoPlano && hitosMapa.length >= 2) {
    const durBase = osrm?.duracion_segundos || tort?.duracion_segundos || 0;
    consultarClimaCada2Horas(hitosMapa, osrm, durBase, analisis?.fechaSalida, { intervaloMin: intervaloClimaMin }).then((ptsClima) => {
      if (ultimoAnalisisRuta === analisis) {
        aplicarPuntosClimaEnUI(ptsClima);
      }
    });
  }

  document.getElementById('btn-map-theme').addEventListener('click', (ev) => {
    temaMapa = temaMapa === 'dark' ? 'light' : 'dark';
    aplicarCapaBaseMapa(mapaLeafletInstancia, temaMapa);
    ev.target.textContent = temaMapa === 'dark' ? 'Mapa Claro' : 'Mapa Nocturno';
  });

  document.getElementById('btn-map-fit').addEventListener('click', () => {
    if (mapaLeafletInstancia && window.L && hitosMapa.length >= 2) {
      const bounds = window.L.latLngBounds(hitosMapa.map((h) => [Number(h.lat), Number(h.lon)]));
      mapaLeafletInstancia.fitBounds(bounds, { padding: [44, 44] });
    }
  });

  // Clic en cualquier hito de la ruta o chip de alerta meteorológica -> zoom en mapa + HUD
  const contHitosTimeline = document.getElementById('taco-paradas-box');
  if (contHitosTimeline) {
    contHitosTimeline.addEventListener('click', (e) => {
      const chipAlerta = e.target.closest('[data-jump-alerta-idx]');
      if (chipAlerta) {
        const idx = Number(chipAlerta.dataset.jumpAlertaIdx);
        const ev = hitosTimelineActual[idx];
        if (!ev) return;
        contHitosTimeline.querySelectorAll('.rt-item.is-active').forEach((el) => el.classList.remove('is-active'));
        const card = contHitosTimeline.querySelector(`[data-hito-idx="${idx}"]`);
        if (card) {
          card.classList.add('is-active');
          if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        enfocarHitoEnMapa(ev);
        return;
      }
      const card = e.target.closest('[data-hito-idx]');
      if (!card) return;
      const idx = Number(card.dataset.hitoIdx);
      const ev = hitosTimelineActual[idx];
      if (!ev) return;
      contHitosTimeline.querySelectorAll('.rt-item.is-active').forEach((el) => el.classList.remove('is-active'));
      card.classList.add('is-active');
      enfocarHitoEnMapa(ev);
    });
  }

  // Clic en cualquier fila de la tabla Clima cada 2 h -> zoom en mapa + HUD de ese punto
  const contTablaClima = document.getElementById('clima-resultados');
  if (contTablaClima) {
    contTablaClima.addEventListener('click', (e) => {
      const row = e.target.closest('[data-clima-idx]');
      if (!row) return;
      const cIdx = Number(row.dataset.climaIdx);
      const ev = hitosTimelineActual.find((item) => item.claveMapa === `clima-${cIdx}`);
      if (ev) {
        if (contHitosTimeline) {
          contHitosTimeline.querySelectorAll('.rt-item.is-active').forEach((el) => el.classList.remove('is-active'));
          const idxEv = hitosTimelineActual.indexOf(ev);
          const card = contHitosTimeline.querySelector(`[data-hito-idx="${idxEv}"]`);
          if (card) card.classList.add('is-active');
        }
        enfocarHitoEnMapa(ev);
      }
    });
  }

  // Cálculo instantáneo automático con Tortuosity Engine + pausas 45m/4h30 al escribir CP/población
  const actualizarEstimacionInstantanea = () => {
    const origVal = document.getElementById('ruta-origen').value.trim();
    const paradaTxt = document.getElementById('ruta-parada').value.trim();
    const destVal = document.getElementById('ruta-destino').value.trim();
    const pOrig = buscadorCP.resolver(origVal);
    const pParada = paradaTxt ? buscadorCP.resolver(paradaTxt) : null;
    const pDest = buscadorCP.resolver(destVal);
    const boxTort = document.getElementById('cmp-tortuosity');
    if (!pOrig || !pDest || !boxTort) return;

    const pts = pParada ? [pOrig, pParada, pDest] : [pOrig, pDest];
    const hitosTemp = pts.map((pt, i) => ({
      orden: i + 1,
      poblacion: `${pt.poblacion} (${pt.cp})`,
      lat: pt.lat,
      lon: pt.lon,
    }));
    const t = calcularTortuosityRuta(hitosTemp);
    if (!t) return;
    boxTort.innerHTML = `
      <strong>Estimación Tortuosity Engine (en vivo)</strong>
      <div class="cmp-val">${t.distancia_km} km <span style="font-size:11px;font-weight:600;color:#94a3b8;">(${t.velocidad_media_kmh} km/h)</span></div>
      <div class="cmp-sub">${formatearDesgloseTiempoRuta(t.duracion_segundos, t.duracion_con_tacografo_seg)}</div>
    `;
    const ahoraIso = new Date().toISOString();
    const paradasLive = calcularParadasTacografoEnMapa(
      hitosTemp,
      { distancia_km: t.distancia_km, geometria: null },
      t.duracion_segundos,
      ahoraIso
    );
    const hitosLive = construirHitosDeRuta({
      hitos: hitosTemp,
      paradasTacografo: paradasLive,
      clima2h: [],
      fechaSalidaIso: ahoraIso,
      duracionConduccionSeg: t.duracion_segundos,
      distanciaKm: t.distancia_km,
    });
    const tacoBox = document.getElementById('taco-paradas-box');
    if (tacoBox) {
      tacoBox.innerHTML = renderHitosDeRuta(hitosLive);
    }
    const hitosCount = document.getElementById('hitos-ruta-count');
    if (hitosCount) hitosCount.textContent = `${hitosLive.length} hito(s)`;
  };
  ['ruta-origen', 'ruta-parada', 'ruta-destino'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', actualizarEstimacionInstantanea);
      el.addEventListener('change', actualizarEstimacionInstantanea);
      vincularAutocompletadoCP(id, () => {
        actualizarEstimacionInstantanea();
        actualizarEscandalloUI();
      });
    }
  });

  // Calcular y trazar ruta (Tortuosity + Vial Real + Paradas 4.5h + Clima 2h + Auditoría CONSULTA_RUTA)
  const calcularRutaActual = async (modoAuditoria = 'CALCULO') => {
    const fb = document.getElementById('ruta-feedback');
    const origVal = document.getElementById('ruta-origen').value.trim();
    const paradaTxt = document.getElementById('ruta-parada').value.trim();
    const destVal = document.getElementById('ruta-destino').value.trim();
    const vehSel = document.getElementById('ruta-vehiculo');
    const vehId = Number(vehSel?.value) || null;
    const vehLabel = vehSel?.selectedOptions?.[0]?.textContent || '';

    formRutaActual = {
      origen: origVal,
      parada: paradaTxt,
      destino: destVal,
      idVehiculo: vehId,
    };

    const pOrig = buscadorCP.resolver(origVal);
    const pParada = paradaTxt ? buscadorCP.resolver(paradaTxt) : null;
    const pDest = buscadorCP.resolver(destVal);

    if (!pOrig || !pDest) {
      fb.innerHTML = '<div class="alert err">Introduce un origen y destino válidos de España (código postal de 5 dígitos o población).</div>';
      return null;
    }

    const puntos = pParada ? [pOrig, pParada, pDest] : [pOrig, pDest];
    const salidaIso = new Date().toISOString();
    const hitosBase = puntos.map((pt, i) => ({
      orden: i + 1,
      tipo_hito: i === 0 ? 'ORIGEN' : i === puntos.length - 1 ? 'DESTINO' : 'PARADA',
      poblacion: `${pt.poblacion} (${pt.cp})`,
      lat: pt.lat,
      lon: pt.lon,
      eta_estimada: salidaIso,
      tiempo_estancia_min: i > 0 && i < puntos.length - 1 ? 30 : 0,
    }));

    fb.innerHTML = '<div class="alert">Calculando trazado vial, paradas de tacógrafo (4,5 h) y clima cada 2 h...</div>';
    const nuevoAnalisis = await analizarCorredorCompleto(hitosBase, salidaIso);

    // Recalcular ETAs exactas
    const salidaMs = new Date(salidaIso).getTime();
    let acumSeg = 0;
    const durBase = nuevoAnalisis.osrm?.duracion_segundos || nuevoAnalisis.tortuosity?.duracion_segundos || 0;
    for (let i = 1; i < hitosBase.length; i++) {
      acumSeg += Math.round(nuevoAnalisis.osrm?.legs?.[i - 1]?.duration || durBase / (hitosBase.length - 1));
      hitosBase[i].eta_estimada = new Date(salidaMs + acumSeg * 1000).toISOString();
    }

    previewPlan = {
      claveInputs: `${origVal}|${paradaTxt}|${destVal}`,
      puntos,
      hitos: hitosBase,
      distancia_km: nuevoAnalisis.osrm?.distancia_km || nuevoAnalisis.tortuosity?.distancia_km || 0,
      duracion_segundos: durBase,
      osrm: nuevoAnalisis.osrm,
    };
    ultimoAnalisisRuta = nuevoAnalisis;

    await auditarConsultaRuta(origVal, paradaTxt, destVal, vehLabel, nuevoAnalisis, modoAuditoria);
    return { previewPlan, analisis: nuevoAnalisis };
  };

  document.getElementById('btn-paso1').addEventListener('click', async () => {
    const res = await calcularRutaActual('CALCULO');
    if (res) await renderVistaRutasClima(cont);
  });

  document.getElementById('btn-paso2').addEventListener('click', async () => {
    const fb = document.getElementById('ruta-feedback');
    const origVal = document.getElementById('ruta-origen').value.trim();
    const paradaTxt = document.getElementById('ruta-parada').value.trim();
    const destVal = document.getElementById('ruta-destino').value.trim();
    const claveActual = `${origVal}|${paradaTxt}|${destVal}`;

    if (!previewPlan || !previewPlan.puntos || previewPlan.claveInputs !== claveActual) {
      const calc = await calcularRutaActual('GUARDADO');
      if (!calc) return;
    } else {
      formRutaActual = {
        origen: origVal,
        parada: paradaTxt,
        destino: destVal,
        idVehiculo: Number(document.getElementById('ruta-vehiculo')?.value) || null,
      };
    }
    try {
      const idVeh = Number(document.getElementById('ruta-vehiculo').value) || null;
      const orig = previewPlan.puntos[0];
      const dest = previewPlan.puntos[previewPlan.puntos.length - 1];

      const rutaCreada = await crearRutaAuditada(db, sesionActual, {
        id_usuario: sesionActual.id_usuario,
        id_vehiculo: idVeh,
        nombre_ruta: `${orig.poblacion} → ${dest.poblacion}`,
        origen_texto: `${orig.poblacion} (${orig.cp})`,
        origen_cp: orig.cp,
        origen_lat: orig.lat,
        origen_lon: orig.lon,
        destino_texto: `${dest.poblacion} (${dest.cp})`,
        destino_cp: dest.cp,
        destino_lat: dest.lat,
        destino_lon: dest.lon,
        distancia_km: previewPlan.distancia_km,
        duracion_segundos: previewPlan.duracion_segundos,
        fecha_salida: previewPlan.hitos[0].eta_estimada,
        estado: 'PLANIFICADA',
        hitos: previewPlan.hitos,
      });

      await ejecutarClimaParaRuta(rutaCreada.id_ruta, previewPlan.osrm);
      await renderVistaRutasClima(cont);
    } catch (err) {
      fb.innerHTML = `<div class="alert err">Error al guardar la ruta: ${esc(err.message)}</div>`;
    }
  });

  cont.querySelectorAll('[data-enviar-nav]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const plataforma = btn.dataset.enviarNav;
      const fbNav = document.getElementById('envio-nav-feedback');
      const hitosEnvio = ultimoAnalisisRuta?.hitos || [];
      if (hitosEnvio.length < 2) {
        if (fbNav) fbNav.innerHTML = '<div class="alert err">Calcula o selecciona primero una ruta con origen y destino.</div>';
        return;
      }

      const orig = hitosEnvio[0];
      const dest = hitosEnvio[hitosEnvio.length - 1];
      const nombreRuta =
        ultimoAnalisisRuta?.nombreRuta ||
        `${orig.poblacion || 'Origen'} → ${dest.poblacion || 'Destino'}`;
      const vehSel = document.getElementById('ruta-vehiculo');
      const idVehiculo = Number(vehSel?.value) || Number(formRutaActual.idVehiculo) || null;
      const vehObj = vehiculos.find((v) => Number(v.id_vehiculo) === Number(idVehiculo)) || null;
      const matriculaVeh = vehObj?.matricula || null;
      const distKm = ultimoAnalisisRuta?.osrm?.distancia_km || ultimoAnalisisRuta?.tortuosity?.distancia_km || 0;
      const durSeg = ultimoAnalisisRuta?.osrm?.duracion_segundos || ultimoAnalisisRuta?.tortuosity?.duracion_segundos || 0;
      const numParadasTaco = ultimoAnalisisRuta?.paradasTacografo?.length || 0;
      const ahoraIso = new Date().toISOString();

      let idRutaFinal = ultimoAnalisisRuta?.idRuta || null;
      try {
        if (idRutaFinal) {
          await actualizarRuta(db, idRutaFinal, { estado: 'COMPLETADA', id_vehiculo: idVehiculo });
        } else {
          const creada = await crearRutaAuditada(db, sesionActual, {
            id_usuario: sesionActual.id_usuario,
            id_vehiculo: idVehiculo,
            nombre_ruta: nombreRuta,
            origen_texto: orig.poblacion || 'Origen',
            origen_cp: null,
            origen_lat: Number(orig.lat),
            origen_lon: Number(orig.lon),
            destino_texto: dest.poblacion || 'Destino',
            destino_cp: null,
            destino_lat: Number(dest.lat),
            destino_lon: Number(dest.lon),
            distancia_km: distKm,
            duracion_segundos: durSeg,
            fecha_salida: ahoraIso,
            estado: 'COMPLETADA',
            hitos: hitosEnvio,
          });
          idRutaFinal = creada?.id_ruta || null;
          if (ultimoAnalisisRuta) {
            ultimoAnalisisRuta.idRuta = idRutaFinal;
            ultimoAnalisisRuta.nombreRuta = nombreRuta;
          }
        }

        const url = generarUrlPlataforma(plataforma, hitosEnvio, nombreRuta);

        await registrarEnvioRuta(db, {
          id_ruta: idRutaFinal,
          nombre_ruta: nombreRuta,
          origen_texto: orig.poblacion || 'Origen',
          destino_texto: dest.poblacion || 'Destino',
          id_conductor: sesionActual.id_usuario,
          nombre_conductor: `${sesionActual.nombre || ''} ${sesionActual.apellidos || ''}`.trim() || sesionActual.username,
          email_conductor: sesionActual.email || null,
          id_vehiculo: idVehiculo,
          matricula_vehiculo: matriculaVeh,
          plataforma,
          url_enviada: url,
          distancia_km: distKm,
          duracion_segundos: durSeg,
          paradas_tacografo: numParadasTaco,
          estado_ruta: 'COMPLETADA',
          enviado_en_utc: ahoraIso,
        });

        await registrarIncidenciaAuditoria(
          db,
          {
            tipo_incidencia: 'ENVIO_RUTA_PLATAFORMA',
            entidad: 'envio_ruta',
            accion: 'INSERT',
            resultado: 'EXITO',
            motivo: `RUTA_ENVIADA_${plataforma}`,
            ip_publica: ipPublicaCliente,
            id_registro: idRutaFinal,
            datos_introducidos: {
              plataforma,
              id_ruta: idRutaFinal,
              nombre_ruta: nombreRuta,
              conductor: `${sesionActual.nombre || ''} ${sesionActual.apellidos || ''}`.trim(),
              vehiculo: matriculaVeh || '—',
              hora_envio: formatearFechaHoraLocalYUtc(ahoraIso),
              estado_ruta: 'COMPLETADA',
              url_enviada: url,
            },
          },
          sesionActual
        );

        if (plataforma === 'GPX') {
          const xml = generarContenidoGpx({
            nombreRuta,
            hitos: hitosEnvio,
            paradasTacografo: ultimoAnalisisRuta?.paradasTacografo || [],
            geometria: ultimoAnalisisRuta?.osrm?.geometria || null,
          });
          const blob = new Blob([xml], { type: 'application/gpx+xml;charset=utf-8' });
          const href = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = href;
          a.download = url;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(href), 2000);
        } else {
          window.open(url, '_blank', 'noopener,noreferrer');
        }

        const labelPlat = PLATAFORMAS_NAVEGACION[plataforma]?.etiqueta || plataforma;
        await renderVistaRutasClima(cont);
        const fbPost = document.getElementById('envio-nav-feedback');
        if (fbPost) {
          fbPost.innerHTML = `<div class="alert ok">Enviada a <strong>${esc(labelPlat)}</strong> y registrada como <strong>COMPLETADA</strong> (${esc(formatearHoraLocalYUtc(ahoraIso))}).</div>`;
        }
      } catch (err) {
        if (fbNav) fbNav.innerHTML = `<div class="alert err">No se pudo enviar/registrar la ruta: ${esc(err.message)}</div>`;
      }
    });
  });

  cont.querySelectorAll('[data-clima-ruta]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idRuta = Number(btn.dataset.climaRuta);
      const rutaSel = rutas.find((r) => r.id_ruta === idRuta);
      const hitosSel = await listarHitosPorRuta(db, idRuta);
      if (rutaSel) {
        formRutaActual = {
          origen: rutaSel.origen_texto || formRutaActual.origen,
          parada: hitosSel.length > 2 ? (hitosSel[1].poblacion || '') : '',
          destino: rutaSel.destino_texto || formRutaActual.destino,
          idVehiculo: rutaSel.id_vehiculo || formRutaActual.idVehiculo,
        };
      }
      const fechaSalidaActual = new Date().toISOString();
      const nuevoAnalisis = await analizarCorredorCompleto(hitosSel, fechaSalidaActual, { forzarRed: true });
      const salidaMs = new Date(fechaSalidaActual).getTime();
      const durBase = nuevoAnalisis.osrm?.duracion_segundos || nuevoAnalisis.tortuosity?.duracion_segundos || 0;
      let acumSeg = 0;
      nuevoAnalisis.hitos = hitosSel.map((h, i) => {
        if (i === 0) return { ...h, eta_estimada: fechaSalidaActual };
        acumSeg += Math.round(nuevoAnalisis.osrm?.legs?.[i - 1]?.duration || durBase / Math.max(1, hitosSel.length - 1));
        return { ...h, eta_estimada: new Date(salidaMs + acumSeg * 1000).toISOString() };
      });
      nuevoAnalisis.idRuta = rutaSel?.id_ruta || idRuta;
      nuevoAnalisis.nombreRuta = rutaSel?.nombre_ruta || `${rutaSel?.origen_texto || ''} → ${rutaSel?.destino_texto || ''}`;
      ultimoAnalisisRuta = nuevoAnalisis;
      await auditarConsultaRuta(
        rutaSel?.origen_texto || '',
        hitosSel.length > 2 ? hitosSel[1].poblacion : '',
        rutaSel?.destino_texto || '',
        '',
        nuevoAnalisis,
        'CONSULTA_GUARDADA'
      );
      await renderVistaRutasClima(cont);
    });
  });
}

async function ejecutarClimaParaRuta(idRuta, osrmPrevio = null) {
  const hitos = await listarHitosPorRuta(db, idRuta);
  const disparador = new DisparadorProcesoClima({
    clienteClima: async (hito) => {
      const t0 = performance.now();
      try {
        const res = await climaCliente.obtenerPrevisionPorHito(hito);
        const ms = Number((performance.now() - t0).toFixed(1));
        return { ...res, latencia_ms: ms, origen: 'Servicio Meteorológico' };
      } catch {
        const celdas = calcularCeldasCuadricula(hito.lat, hito.lon);
        return {
          temperatura: hito.lat > 40.8 ? 1.8 : 11.4,
          viento_kmh: hito.lat > 40.8 ? 42 : 14,
          lluvia_mm: 0.2,
          nieve_cm: 0,
          niebla: hito.lat > 40.8 ? 1 : 0,
          celda_008: celdas.claveFina,
          descripcion_alerta: hito.lat > 40.8 ? 'Posible niebla o helada en puerto' : 'Condiciones favorables',
          latencia_ms: 0.5,
          origen: 'Estimación local',
        };
      }
    },
  });

  const job = disparador.dispararTrasConfirmacion(db, idRuta, { forzar: true });
  await job.promesa;
  const registros = await listarClimaPorRuta(db, idRuta);
  ultimoResultadoClima = { idRuta, registros };
}

function renderTablaClima2h(puntosClima = []) {
  const lblInt = etiquetaIntervaloClima(intervaloClimaMin);
  if (!puntosClima || puntosClima.length === 0) {
    return `<div class="alert" style="margin:0;">Calcula una ruta para consultar la previsión meteorológica cada ${esc(lblInt)} de conducción.</div>`;
  }
  return `
    <div class="table-wrap">
      <table class="tbl">
        <thead><tr><th>Tramo (cada ${esc(lblInt)})</th><th>Temp.</th><th>Viento</th><th>Alerta</th></tr></thead>
        <tbody>
          ${puntosClima
            .map((c, idx) => {
              const nivel = c.nivel_alerta || 'VERDE';
              const pref = nivel === 'ROJO' ? '🚨 ' : nivel === 'NARANJA' || nivel === 'AMARILLO' ? '⚠️ ' : '';
              return `<tr class="clima-row-clickable ${esc(nivel)}" data-clima-idx="${c.indice ?? idx}" title="Pulsa para hacer zoom y ver HUD en el mapa">
              <td><strong>${esc(c.icono || obtenerIconoClima(c))} ${esc(c.etiqueta)}</strong></td>
              <td>${Number(c.temperatura).toFixed(1)} °C</td>
              <td>${Number(c.viento_kmh).toFixed(0)} km/h</td>
              <td><span class="pill ${esc(nivel)}" title="${esc(c.motivo_alerta || obtenerMotivoAlertaClima(c))}">${pref}${esc(nivel)}</span></td>
            </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderTablaClima(registros, hitos = []) {
  const porId = new Map(hitos.map((h) => [h.id_hito, h.poblacion]));
  return `
    <div class="table-wrap">
      <table class="tbl">
        <thead><tr><th>Hito</th><th>Temp.</th><th>Viento</th><th>Alerta</th><th>Descripción</th></tr></thead>
        <tbody>
          ${registros
            .map(
              (c) => `<tr>
              <td><strong>${esc(c.poblacion || porId.get(c.id_hito) || `Hito #${c.id_hito}`)}</strong></td>
              <td>${Number(c.temperatura).toFixed(1)} °C</td>
              <td>${Number(c.viento_kmh).toFixed(1)} km/h</td>
              <td><span class="pill ${esc(c.nivel_alerta)}">${esc(c.nivel_alerta)}</span></td>
              <td style="font-size:11.5px;">${esc(c.descripcion_alerta || 'Condiciones favorables')}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

// =====================================================================
// VISTA 3: MOTOR NORMATIVO DE TACÓGRAFO CE 561/2006 (SPRINT 3)
// =====================================================================
let grupoEstacionesCombustibleMapa = null;

/**
 * Genera puntos cada `cadaHoras` de conducción a lo largo del kilometraje real de la ruta
 * (`est.km_ruta_aprox`) y selecciona la gasolinera más económica dentro de una ventana
 * del ±50% del intervalo seleccionado (ej. 1h → -30m/+30m; 2h → -1h/+1h).
 */
function seleccionarGasolinerasPorIntervaloHorario(
  ranking = [],
  longitudRutaKm = 0,
  duracionSeg = 0,
  cadaHoras = 2,
  clima2h = [],
  criterio = 'ahorro_real'
) {
  if (!Array.isArray(ranking) || ranking.length === 0) return [];
  const durTotal = Math.max(3600, Number(duracionSeg || 7200));
  const durTotalHoras = durTotal / 3600;
  const intervaloHoras = Math.max(0.5, Number(cadaHoras || 2));
  const pasoSeg = Math.round(intervaloHoras * 3600);

  const maxKmEst = ranking.reduce((m, e) => Math.max(m, Number(e.km_ruta_aprox || 0)), 0);
  const distTotalKm = Math.max(1, Number(longitudRutaKm || 0), maxKmEst);
  const velMediaKmH = distTotalKm / durTotalHoras;
  const ventanaHoras = intervaloHoras * 0.5; // ±50% del intervalo: 1h -> ±30m, 2h -> ±1h, 1.5h -> ±45m
  const ventanaKm = ventanaHoras * velMediaKmH;

  const marcasSeg = [0];
  for (let s = pasoSeg; s < durTotal - 900; s += pasoSeg) {
    marcasSeg.push(s);
  }
  marcasSeg.push(durTotal);

  const tramos = [];
  const usadas = new Set();

  for (let idx = 0; idx < marcasSeg.length; idx += 1) {
    const seg = marcasSeg[idx];
    const horas = Number((seg / 3600).toFixed(1));
    const fraccion = durTotal > 0 ? seg / durTotal : 0;
    const kmObjetivo = distTotalKm * fraccion;
    const kmMin = Math.max(0, kmObjetivo - ventanaKm);
    const kmMax = Math.min(distTotalKm, kmObjetivo + ventanaKm);

    // Asociar el punto de clima más cercano en horas si existe
    let climaCercano = null;
    let mejorDiffH = Infinity;
    for (const c of clima2h || []) {
      const diff = Math.abs(Number(c.horas || 0) - horas);
      if (diff < mejorDiffH) {
        mejorDiffH = diff;
        climaCercano = c;
      }
    }

    // Estaciones dentro del corredor cuya proyección sobre la ruta está en ±30 min
    let candidatas = ranking.filter((est) => {
      const kmE = Number(est.km_ruta_aprox);
      return Number.isFinite(kmE) && kmE >= kmMin && kmE <= kmMax;
    });

    // Si en un tramo muy despoblado no hubiera en ±30 min, ampliar progresivamente a ±60 min
    if (candidatas.length === 0) {
      candidatas = ranking.filter((est) => {
        const kmE = Number(est.km_ruta_aprox);
        return Number.isFinite(kmE) && kmE >= kmObjetivo - ventanaKm * 2 && kmE <= kmObjetivo + ventanaKm * 2;
      });
    }
    if (candidatas.length === 0) continue;

    // Preferir no repetir exactamente la misma estación de un tramo anterior si hay otra candidata en la ventana
    const noRepetidas = candidatas.filter((est) => !usadas.has(est.codigo_miteco));
    const pool = noRepetidas.length > 0 ? noRepetidas : candidatas;

    pool.sort((a, b) => {
      if (criterio === 'precio') {
        return (
          a.precio_gasoleo_a - b.precio_gasoleo_a ||
          a.coste_neto - b.coste_neto ||
          Math.abs(Number(a.km_ruta_aprox || 0) - kmObjetivo) - Math.abs(Number(b.km_ruta_aprox || 0) - kmObjetivo)
        );
      }
      return (
        a.coste_neto - b.coste_neto ||
        a.precio_gasoleo_a - b.precio_gasoleo_a ||
        Math.abs(Number(a.km_ruta_aprox || 0) - kmObjetivo) - Math.abs(Number(b.km_ruta_aprox || 0) - kmObjetivo)
      );
    });

    const ganadora = pool[0];
    if (ganadora.codigo_miteco) usadas.add(ganadora.codigo_miteco);
    const kmReal = Math.round(Number(ganadora.km_ruta_aprox || kmObjetivo));
    const diffMin = Math.round(((Number(ganadora.km_ruta_aprox || kmObjetivo) - kmObjetivo) / Math.max(1, velMediaKmH)) * 60);

    tramos.push({
      horas,
      kmObjetivo: Math.round(kmObjetivo),
      kmEstacion: kmReal,
      diffMin,
      etiquetaClima: climaCercano?.etiqueta || `${horas}h en ruta`,
      iconoClima: climaCercano ? climaCercano.icono || obtenerIconoClima(climaCercano) : '🛣️',
      tempClima: climaCercano?.temperatura ?? null,
      alertaClima: climaCercano?.nivel_alerta || 'VERDE',
      distanciaAlClimaKm: Math.abs(Math.round(kmReal - kmObjetivo)),
      estacion: ganadora,
    });
  }

  return tramos;
}

function construirEventoHudEstacion(est, esOptima = false, tramo2h = null) {
  if (!est) return null;
  const desg = est.desglose_coste || {};
  const servicios = [];
  if (est.servicios) {
    if (est.servicios.shop) servicios.push('Tienda');
    if (est.servicios.cafe) servicios.push('Cafetería');
    if (est.servicios.toilets) servicios.push('Aseos');
    if (est.servicios.carWash) servicios.push('Lavado');
    if (est.servicios.air) servicios.push('Aire');
  }
  const precioTotalRepostaje =
    desg.coste_repostaje_eur != null
      ? Number(desg.coste_repostaje_eur)
      : Number((Number(est.precio_gasoleo_a) * Number(parametrosCombustibleRuta.litros || 300)).toFixed(2));
  const costeDesvioEur = Number(desg.coste_desvio_total_eur ?? Math.max(0, Number(est.coste_neto) - precioTotalRepostaje));

  const metricas = [
    { label: 'Precio real (€/L)', value: `${Number(est.precio_gasoleo_a).toFixed(3)} €/L` },
    { label: `Precio total (${desg.litros_repostaje || parametrosCombustibleRuta.litros} L)`, value: `${precioTotalRepostaje.toFixed(2)} €` },
    { label: 'Precio neto total (+desvío)', value: `${Number(est.coste_neto).toFixed(2)} €` },
    { label: 'Desvío (km · coste)', value: `${Number(est.desvio_km || 0).toFixed(1)} km (+${costeDesvioEur.toFixed(2)} €)` },
  ];
  if (desg.coste_efectivo_litro_eur != null) {
    metricas.push({ label: 'Coste efectivo/L', value: `${Number(desg.coste_efectivo_litro_eur).toFixed(3)} €/L` });
  }
  if (tramo2h) {
    metricas.push({
      label: `Tramo (${tramo2h.horas}h)`,
      value: `${tramo2h.iconoClima} ${tramo2h.tempClima != null ? `${Number(tramo2h.tempClima).toFixed(1)} °C · ` : ''}km ${tramo2h.kmEstacion ?? tramo2h.kmObjetivo}`,
    });
  }
  if (est.ahorro_vs_media_eur != null) {
    metricas.push({ label: 'Ahorro vs media', value: `${est.ahorro_vs_media_eur >= 0 ? '+' : ''}${Number(est.ahorro_vs_media_eur).toFixed(2)} €` });
  }
  if (est.eta_paso_iso) {
    const estPasoTxt =
      est.abierta_al_pasar === true
        ? '🟢 Abierta al pasar'
        : est.abierta_al_pasar === false
          ? '🔴 Cerrada al pasar'
          : 'Sin confirmar';
    metricas.push({ label: 'Paso estimado', value: `${formatearHoraLocalYUtc(est.eta_paso_iso)} · ${estPasoTxt}` });
  }
  if (est.horario) {
    metricas.push({ label: 'Horario', value: String(est.horario).slice(0, 26) });
  }
  if (servicios.length > 0) {
    metricas.push({ label: 'Servicios OSM', value: servicios.join(', ') });
  }
  return {
    tipo: esOptima ? 'inicio' : 'parada',
    icono: esOptima ? '⭐⛽' : '⛽',
    lat: Number(est.lat),
    lon: Number(est.lon),
    titulo: `${tramo2h ? `${tramo2h.horas}h · ` : esOptima ? 'Óptima · ' : ''}${est.rotulo}`,
    badge: esOptima ? 'ÓPTIMA GLOBAL' : tramo2h ? `MÁS ECONÓMICA ${tramo2h.horas}H` : `#${est.posicion_ranking || ''} EN CORREDOR`,
    subtitulo: `${est.direccion || ''} · ${est.localidad || ''}${est.provincia ? ` (${est.provincia})` : ''}`,
    metricas,
    motivo: esOptima
      ? `Selección óptima global MITECO (cód. ${est.codigo_miteco || '—'}): ahorra ${Number(est.ahorro_vs_maximo_eur || 0).toFixed(2)} € frente a la más cara del corredor.`
      : tramo2h
        ? `Más económica cerca del hito meteorológico ${tramo2h.etiquetaClima} (a ${tramo2h.distanciaAlClimaKm} km · cód. MITECO ${est.codigo_miteco || '—'}).`
        : `Alternativa en corredor a ${Number(est.distancia_corredor_km || 0).toFixed(1)} km del trazado (cód. MITECO ${est.codigo_miteco || '—'}).`,
  };
}

/**
 * Cuando no hay intervalo horario activo, distribuye los pines del mapa de forma
 * uniforme a lo largo de toda la ruta (incluyendo siempre la más barata absoluta)
 * para evitar zonas vacías si las más baratas globales se concentran en pocas provincias.
 */
function seleccionarMuestraDistribuidaEstaciones(
  ranking = [],
  longitudRutaKm = 0,
  numTramos = 10,
  criterio = 'ahorro_real'
) {
  if (!Array.isArray(ranking) || ranking.length === 0) return [];
  const maxKmEst = ranking.reduce((m, e) => Math.max(m, Number(e.km_ruta_aprox || 0)), 0);
  const distTotal = Math.max(1, Number(longitudRutaKm || 0), maxKmEst);
  const ancho = distTotal / Math.max(1, numTramos);
  const seleccion = [];
  const usadas = new Set();

  // Siempre incluir la óptima global (#1 más barata absoluta)
  const optima = ranking[0];
  if (optima) {
    seleccion.push(optima);
    if (optima.codigo_miteco) usadas.add(optima.codigo_miteco);
  }

  for (let i = 0; i < numTramos; i++) {
    const kMin = i * ancho;
    const kMax = (i + 1) * ancho;
    const candidatas = ranking.filter((est) => {
      const k = Number(est.km_ruta_aprox);
      return Number.isFinite(k) && k >= kMin && (i === numTramos - 1 ? k <= kMax + 1 : k < kMax);
    });
    if (candidatas.length === 0) continue;
    candidatas.sort((a, b) =>
      criterio === 'precio'
        ? a.precio_gasoleo_a - b.precio_gasoleo_a || a.coste_neto - b.coste_neto
        : a.coste_neto - b.coste_neto || a.precio_gasoleo_a - b.precio_gasoleo_a
    );
    const mejor = candidatas[0];
    const key = mejor.codigo_miteco || `${mejor.lat},${mejor.lon}`;
    if (!usadas.has(key)) {
      usadas.add(key);
      seleccion.push(mejor);
    }
  }
  return seleccion;
}

function pintarEstacionesCombustibleEnMapa(items = [], codigoOptimaGlobal = null) {
  if (!mapaLeafletInstancia || !window.L) return;
  const L = window.L;
  if (grupoEstacionesCombustibleMapa) {
    mapaLeafletInstancia.removeLayer(grupoEstacionesCombustibleMapa);
    grupoEstacionesCombustibleMapa = null;
  }
  grupoEstacionesCombustibleMapa = L.layerGroup();
  if (capasVisiblesMapa.gasolineras) {
    grupoEstacionesCombustibleMapa.addTo(mapaLeafletInstancia);
  }

  const pintadas = new Set();
  items.forEach((item, idx) => {
    const esTramo = Boolean(item?.estacion);
    const est = esTramo ? item.estacion : item;
    if (!est) return;
    const clave = est.codigo_miteco || `${est.lat},${est.lon}`;
    if (pintadas.has(clave)) return;
    pintadas.add(clave);

    const esOptima = codigoOptimaGlobal ? est.codigo_miteco === codigoOptimaGlobal : idx === 0;
    const etiquetaHora = esTramo ? `${item.horas}h · ` : '';
    const icon = L.divIcon({
      className: 'tt-custom-icon',
      html: `<div class="fuel-pin${esOptima ? ' optima' : ''}">${esOptima ? '★ ' : ''}⛽ ${etiquetaHora}${Number(est.precio_gasoleo_a).toFixed(3)}€</div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
    // Coordenada REAL exacta de la gasolinera; el CSS sitúa el pin justo a la izquierda de la ruta
    const m = L.marker([Number(est.lat), Number(est.lon)], { icon, zIndexOffset: esOptima ? 400 : 320 });
    m.on('click', () => enfocarHitoEnMapa(construirEventoHudEstacion(est, esOptima, esTramo ? item : null)));
    grupoEstacionesCombustibleMapa.addLayer(m);
  });
}

function renderTarjetaCombustibleRuta(res) {
  if (!res) {
    return '<div class="alert" style="margin:0;">Pulsa <strong>Buscar gasolineras en ruta</strong> para escanear todas las estaciones del corredor y localizar la más económica absoluta · <em>Ofrecido por ZentinelGas</em>.</div>';
  }
  if (!res.estacionOptima) {
    return '<div class="alert warn" style="margin:0;">No se encontraron estaciones que cumplan los filtros activos dentro del corredor vial. Prueba desactivando algún filtro o ampliando el radio.</div>';
  }
  const opt = res.estacionOptima;
  const optDesg = opt.desglose_coste || {};
  const optTotalSinDesvio =
    optDesg.coste_repostaje_eur != null
      ? Number(optDesg.coste_repostaje_eur)
      : Number((Number(opt.precio_gasoleo_a) * Number(parametrosCombustibleRuta.litros || 300)).toFixed(2));
  const optCosteDesvio = Number(optDesg.coste_desvio_total_eur ?? Math.max(0, Number(opt.coste_neto) - optTotalSinDesvio));
  const tramos2h = res.modoIntervalo ? (res.porTramo2h || []) : [];
  const alternativas = (res.ranking || []).slice(1, 9);
  const etiquetaCriterio = res.criterio === 'precio' ? 'por precio €/L' : 'por ahorro real';
  const minVentana = Math.round(Number(res.cadaHoras || parametrosCombustibleRuta.cadaHoras || 2) * 30);
  const txtVentana = minVentana >= 60 && minVentana % 60 === 0 ? `±${minVentana / 60} h` : `±${minVentana} min`;
  const tagPasoOpt = opt.eta_paso_iso
    ? ` · Paso ${formatearHoraLocalYUtc(opt.eta_paso_iso).slice(0, 5)}${opt.abierta_al_pasar === true ? ' (🟢 abierta)' : opt.abierta_al_pasar === false ? ' (🔴 cerrada)' : ''}`
    : '';
  return `
    <div class="fuel-opt-box">
      <div class="fuel-opt-head">
        <strong>⭐ ${esc(opt.rotulo)}</strong>
        <span class="pill VERDE">Más barata absoluta · Ahorro ${Number(res.resumen?.ahorroVsPeorEur || 0).toFixed(2)} €</span>
      </div>
      <div style="font-size:11.3px;color:#cbd5e1;">${esc(opt.localidad || opt.direccion || '')}${opt.provincia ? ` (${esc(opt.provincia)})` : ''} · km ${Math.round(Number(opt.km_ruta_aprox || 0))}${tagPasoOpt}</div>
      <div class="fuel-opt-metrics">
        <div class="fuel-opt-kv"><span>Precio real</span><strong>${Number(opt.precio_gasoleo_a).toFixed(3)} €/L</strong></div>
        <div class="fuel-opt-kv"><span>Precio total (${optDesg.litros_repostaje || parametrosCombustibleRuta.litros} L)</span><strong>${optTotalSinDesvio.toFixed(2)} €</strong></div>
        <div class="fuel-opt-kv"><span>Precio neto total</span><strong style="color:#4ade80;">${Number(opt.coste_neto).toFixed(2)} €</strong></div>
        <div class="fuel-opt-kv"><span>Desvío (km × consumo)</span><strong>${Number(opt.desvio_km || 0).toFixed(1)} km (+${optCosteDesvio.toFixed(2)} €)</strong></div>
      </div>
      <div class="btn-row" style="margin-top:4px;gap:5px;">
        <button type="button" class="btn sm" data-ver-estacion-idx="0" style="flex:1;">Ver HUD</button>
        <button type="button" class="btn sm" data-anadir-parada-optima="1" style="flex:1;" title="Añadir esta estación como parada intermedia y recalcular trazado OSRM">+ Parada</button>
        <button type="button" class="btn sm green" data-registrar-repostaje-idx="0" style="flex:1;">Repostar</button>
      </div>
    </div>
    ${
      tramos2h.length > 0
        ? `<div style="font-size:11px;font-weight:700;color:#7dd3fc;text-transform:uppercase;letter-spacing:0.3px;margin:8px 0 4px 0;">Más económica cada ${res.cadaHoras || parametrosCombustibleRuta.cadaHoras} h (ventana ${txtVentana} · ${etiquetaCriterio})</div>
          <div class="fuel-alt-list">
            ${tramos2h
              .map((t, i) => {
                const td = t.estacion.desglose_coste || {};
                const totalTramo =
                  td.coste_repostaje_eur != null
                    ? Number(td.coste_repostaje_eur)
                    : Number((Number(t.estacion.precio_gasoleo_a) * Number(parametrosCombustibleRuta.litros || 300)).toFixed(2));
                const desvioTramo = Number(td.coste_desvio_total_eur ?? Math.max(0, Number(t.estacion.coste_neto) - totalTramo));
                const pasoT = t.estacion.eta_paso_iso ? ` · Paso ${formatearHoraLocalYUtc(t.estacion.eta_paso_iso).slice(0, 5)}` : '';
                return `<div class="fuel-alt-item" data-ver-tramo-idx="${i}" title="Pulsa para hacer zoom y ver HUD en el mapa">
                <div>
                  <strong>⛽ ${t.horas}h · ${esc(t.estacion.rotulo)}</strong>
                  <div style="font-size:10.6px;color:#94a3b8;">${esc(t.iconoClima)} ${t.tempClima != null ? `${Number(t.tempClima).toFixed(1)}°C · ` : ''}${esc(t.estacion.localidad || '')} · km ${t.kmEstacion ?? t.kmObjetivo}${pasoT}</div>
                  <div style="font-size:10.4px;color:#94a3b8;">Total: <strong>${totalTramo.toFixed(2)} €</strong> · Desvío ${Number(t.estacion.desvio_km || 0).toFixed(1)} km (+${desvioTramo.toFixed(2)} €)</div>
                </div>
                <div style="display:flex;align-items:center;gap:4px;white-space:nowrap;">
                  <div style="text-align:right;">
                    <strong>${Number(t.estacion.precio_gasoleo_a).toFixed(3)} €/L</strong>
                    <div style="font-size:10.8px;color:#4ade80;" title="Precio neto total incluyendo desvío">Neto ${Number(t.estacion.coste_neto).toFixed(2)} €</div>
                  </div>
                  <button type="button" class="btn sm" data-anadir-parada-tramo-idx="${i}" title="Añadir como parada intermedia en la ruta" style="padding:3px 6px;">📍</button>
                  <button type="button" class="btn sm green" data-registrar-tramo-idx="${i}" title="Registrar repostaje en esta estación" style="padding:3px 6px;">+</button>
                </div>
              </div>`;
              })
              .join('')}
          </div>`
        : alternativas.length > 0
          ? `<div style="font-size:11px;font-weight:700;color:#7dd3fc;text-transform:uppercase;letter-spacing:0.3px;margin:8px 0 4px 0;">Otras más económicas en el corredor (${(res.ranking || []).length} coinciden · ${etiquetaCriterio})</div>
            <div class="fuel-alt-list">
              ${alternativas
                .map((a, i) => {
                  const ad = a.desglose_coste || {};
                  const totAlt =
                    ad.coste_repostaje_eur != null
                      ? Number(ad.coste_repostaje_eur)
                      : Number((Number(a.precio_gasoleo_a) * Number(parametrosCombustibleRuta.litros || 300)).toFixed(2));
                  const desvAlt = Number(ad.coste_desvio_total_eur ?? Math.max(0, Number(a.coste_neto) - totAlt));
                  const pasoAlt = a.eta_paso_iso ? ` · Paso ${formatearHoraLocalYUtc(a.eta_paso_iso).slice(0, 5)}` : '';
                  return `<div class="fuel-alt-item" data-ver-estacion-idx="${i + 1}" title="Pulsa para ver en mapa">
                  <div>
                    <strong>#${i + 2} ${esc(a.rotulo)}</strong>
                    <div style="font-size:10.6px;color:#94a3b8;">${esc(a.localidad || '')} · km ${Math.round(Number(a.km_ruta_aprox || 0))}${pasoAlt}</div>
                    <div style="font-size:10.4px;color:#94a3b8;">Total: <strong>${totAlt.toFixed(2)} €</strong> · Desvío ${Number(a.desvio_km || 0).toFixed(1)} km (+${desvAlt.toFixed(2)} €)</div>
                  </div>
                  <div style="display:flex;align-items:center;gap:4px;white-space:nowrap;">
                    <div style="text-align:right;">
                      <strong>${Number(a.precio_gasoleo_a).toFixed(3)} €/L</strong>
                      <div style="font-size:10.8px;color:#4ade80;">Neto ${Number(a.coste_neto).toFixed(2)} €</div>
                    </div>
                    <button type="button" class="btn sm" data-anadir-parada-rank-idx="${i + 1}" title="Añadir como parada intermedia en la ruta" style="padding:3px 6px;">📍</button>
                    <button type="button" class="btn sm green" data-registrar-repostaje-idx="${i + 1}" title="Registrar repostaje en esta estación" style="padding:3px 6px;">+</button>
                  </div>
                </div>`;
                })
                .join('')}
            </div>`
          : ''
    }
  `;
}

// =====================================================================
// VISTA SPRINT 4: COMBUSTIBLE MITECO, REPOSTAJES (CRUD 05) Y CONSUMOS
// =====================================================================
async function renderVistaCombustible(cont) {
  const esAdmin = sesionActual?.rol === 'ROL_ADMIN';
  const [vehiculos, rutas, estaciones, ticketsTodos, auditoria, discrepancias] = await Promise.all([
    listarVehiculos(db, { soloActivos: true }),
    listarRutas(db),
    listarEstacionesServicio(db, { limite: 40 }),
    listarRepostajes(db, esAdmin ? {} : { id_usuario: sesionActual.id_usuario }),
    generarAuditoriaHistoricaConsumos(db, esAdmin ? {} : { id_usuario: sesionActual.id_usuario }),
    auditarDiscrepanciasFlota(db),
  ]);

  const ticketsFiltrados =
    filtroVehiculoCombustible === 'TODOS'
      ? ticketsTodos
      : ticketsTodos.filter((t) => String(t.id_vehiculo) === String(filtroVehiculoCombustible));

  const pre = formRepostajePrefill || {};
  const vehDefecto =
    vehiculos.find((v) => String(v.id_vehiculo) === String(pre.id_vehiculo)) || vehiculos[0] || null;
  const litrosDef = pre.litros || 300;
  const precioDef = pre.precio_litro || estaciones[0]?.precio_gasoleo_a || 1.449;
  const importeDef = (Number(litrosDef) * Number(precioDef)).toFixed(2);
  const odoDef = vehDefecto ? Math.round(Number(vehDefecto.km_actuales || 0) + 500) : 100000;

  const badgeDiscrep = (nivel) => {
    if (nivel === 'ALERTA_CRITICA') return 'ROJO';
    if (nivel === 'AVISO_SOBRECONSUMO') return 'AMARILLO';
    if (nivel === 'ANOMALIA_SUBCONSUMO') return 'INFO';
    return 'VERDE';
  };

  cont.innerHTML = `
    <div class="kpi-grid" style="grid-template-columns: repeat(5, 1fr); margin-bottom: 14px;">
      <div class="kpi-card"><div class="kpi-val">${auditoria.resumen_global.total_tickets}</div><div class="kpi-lbl">Tickets registrados</div></div>
      <div class="kpi-card"><div class="kpi-val" style="color:#38bdf8;">${auditoria.resumen_global.total_litros.toLocaleString('es-ES')} L</div><div class="kpi-lbl">Litros repostados</div></div>
      <div class="kpi-card green"><div class="kpi-val" style="color:#4ade80;">${auditoria.resumen_global.total_importe_eur.toLocaleString('es-ES')} €</div><div class="kpi-lbl">Importe total</div></div>
      <div class="kpi-card"><div class="kpi-val">${auditoria.resumen_global.precio_medio_ponderado_eur_l.toFixed(3)} €</div><div class="kpi-lbl">Precio medio €/L</div></div>
      <div class="kpi-card ${discrepancias.criticos > 0 ? 'red' : 'amber'}"><div class="kpi-val" style="color:${discrepancias.criticos > 0 ? '#fca5a5' : '#fbbf24'};">${discrepancias.con_discrepancia}</div><div class="kpi-lbl">Alertas consumo (${discrepancias.criticos} críticas)</div></div>
    </div>

    <div class="grid-60-40" style="margin-bottom: 14px;">
      <div class="card">
        <h3><span>Registrar Ticket de Repostaje (CRUD 05)</span><span class="pill INFO">Auditado RBAC</span></h3>
        ${pre.estacion_rotulo ? `<div class="alert ok" style="margin-top:0;">Estación precargada desde el optimizador MITECO: <strong>${esc(pre.estacion_rotulo)}</strong> (${Number(pre.precio_litro).toFixed(3)} €/L).</div>` : ''}
        <form id="form-repostaje">
          <div class="form-grid">
            <div class="field">
              <label for="rep-vehiculo">Vehículo</label>
              <select id="rep-vehiculo" required>
                ${vehiculos
                  .map(
                    (v) => `<option value="${v.id_vehiculo}" data-km="${Number(v.km_actuales || 0)}" ${vehDefecto && v.id_vehiculo === vehDefecto.id_vehiculo ? 'selected' : ''}>${esc(v.matricula)} — ${esc(v.marca)} (${Number(v.consumo_medio).toFixed(1)} L/100)</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label for="rep-estacion">Estación MITECO (opcional)</label>
              <select id="rep-estacion">
                <option value="">— Otra / manual —</option>
                ${estaciones
                  .map(
                    (e) => `<option value="${e.id_estacion}" data-precio="${e.precio_gasoleo_a}" ${String(pre.id_estacion) === String(e.id_estacion) ? 'selected' : ''}>${esc(e.rotulo)} · ${Number(e.precio_gasoleo_a).toFixed(3)} €/L (${esc(e.localidad || e.provincia || '')})</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label for="rep-ruta">Ruta vinculada (opcional)</label>
              <select id="rep-ruta">
                <option value="">— Sin ruta específica —</option>
                ${rutas
                  .map(
                    (r) => `<option value="${r.id_ruta}" ${String(pre.id_ruta) === String(r.id_ruta) ? 'selected' : ''}>${esc(r.nombre_ruta)} (${Number(r.distancia_km).toFixed(0)} km)</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label for="rep-ticket">Nº Ticket / Factura</label>
              <input id="rep-ticket" type="text" placeholder="TK-2026-4201" value="TK-${new Date().getFullYear()}-${String(ticketsTodos.length + 4101)}" />
            </div>
            <div class="field">
              <label for="rep-litros">Litros repostados (L)</label>
              <input id="rep-litros" type="number" min="1" max="1500" step="0.5" value="${litrosDef}" required />
            </div>
            <div class="field">
              <label for="rep-precio">Precio por litro (€/L)</label>
              <input id="rep-precio" type="number" min="0.5" max="4" step="0.001" value="${Number(precioDef).toFixed(3)}" required />
            </div>
            <div class="field">
              <label for="rep-odometro">Lectura de odómetro (km)</label>
              <input id="rep-odometro" type="number" min="0" step="1" value="${odoDef}" required />
            </div>
            <div class="field">
              <label for="rep-foto">Foto del ticket (opcional)</label>
              <input id="rep-foto" type="file" accept="image/*" />
              <div id="rep-foto-preview"></div>
            </div>
          </div>

          <div class="fuel-live-total">
            <span style="font-size:12.5px;color:#cbd5e1;">Importe total calculado automáticamente</span>
            <strong id="rep-importe-live">${importeDef} €</strong>
          </div>

          <button type="submit" class="btn primary" style="width:100%;">Guardar ticket de repostaje</button>
          <div id="rep-feedback"></div>
        </form>
      </div>

      <div class="card">
        <h3><span>Discrepancias vs Ficha Técnica (L/100 km)</span><span class="pill ${discrepancias.criticos > 0 ? 'ROJO' : 'VERDE'}">TTTRUCKS-96</span></h3>
        <div class="discrep-list">
          ${discrepancias.resultados
            .filter((r) => r.total_tickets > 0)
            .slice(0, 6)
            .map((r) => {
              const ev = r.evaluacion_global;
              const pctBarra = ev.consumo_real_l100km
                ? Math.min(100, Math.round((ev.consumo_real_l100km / 45) * 100))
                : 0;
              return `<div class="discrep-card ${esc(ev.nivel)}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <strong>${esc(r.matricula)}</strong>
                  <span class="pill ${badgeDiscrep(ev.nivel)}">${esc(ev.nivel)}</span>
                </div>
                <div style="font-size:11.6px;color:#cbd5e1;margin-top:3px;">
                  Real: <strong>${ev.consumo_real_l100km != null ? `${ev.consumo_real_l100km} L/100 km` : 'Sin tramos'}</strong>
                  · Ficha: <strong>${r.consumo_ficha_l100km} L/100 km</strong>
                  ${ev.desviacion_pct != null ? ` · Desv.: <strong>${ev.desviacion_pct >= 0 ? '+' : ''}${ev.desviacion_pct}%</strong>` : ''}
                </div>
                <div class="discrep-bar"><div class="discrep-fill" style="width:${pctBarra}%;"></div></div>
                <div style="font-size:11px;color:#94a3b8;">${esc(ev.mensaje)}</div>
              </div>`;
            })
            .join('') || '<div class="alert" style="margin:0;">Registra al menos 2 tickets en un vehículo para analizar su consumo real.</div>'}
        </div>
      </div>
    </div>

    <div class="card">
      <h3>
        <span>Auditoría Histórica de Consumos y Tickets</span>
        <span class="pill INFO">${esAdmin ? 'Vista Global Flota' : 'Mis Repostajes'}</span>
      </h3>

      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
        <div class="tabs-inline" style="margin:0;">
          <button type="button" class="btn sm ${subTabCombustible === 'tickets' ? 'active-tab' : ''}" data-subtab-comb="tickets">Tickets (${ticketsFiltrados.length})</button>
          <button type="button" class="btn sm ${subTabCombustible === 'vehiculos' ? 'active-tab' : ''}" data-subtab-comb="vehiculos">Por Vehículo (${auditoria.por_vehiculo.length})</button>
          <button type="button" class="btn sm ${subTabCombustible === 'conductores' ? 'active-tab' : ''}" data-subtab-comb="conductores">Por Conductor (${auditoria.por_conductor.length})</button>
          <button type="button" class="btn sm ${subTabCombustible === 'rutas' ? 'active-tab' : ''}" data-subtab-comb="rutas">Por Ruta (${auditoria.por_ruta.length})</button>
        </div>
        ${
          subTabCombustible === 'tickets'
            ? `<select id="filtro-comb-vehiculo" style="background:#0c1526;border:1px solid rgba(148,163,184,0.3);border-radius:7px;color:#f8fafc;padding:5px 9px;font-size:12px;">
                <option value="TODOS" ${filtroVehiculoCombustible === 'TODOS' ? 'selected' : ''}>Todos los vehículos</option>
                ${vehiculos
                  .map(
                    (v) => `<option value="${v.id_vehiculo}" ${String(filtroVehiculoCombustible) === String(v.id_vehiculo) ? 'selected' : ''}>${esc(v.matricula)} — ${esc(v.marca)}</option>`
                  )
                  .join('')}
              </select>`
            : ''
        }
      </div>

      <div class="table-wrap">
        ${
          subTabCombustible === 'tickets'
            ? `<table class="tbl">
                <thead><tr><th>Fecha / Hora</th><th>Ticket</th><th>Vehículo</th><th>Conductor</th><th>Estación</th><th>Litros</th><th>€/L</th><th>Importe</th><th>Odómetro</th><th>Foto</th>${esAdmin ? '<th></th>' : ''}</tr></thead>
                <tbody>
                  ${ticketsFiltrados
                    .map(
                      (t) => `<tr>
                      <td style="white-space:nowrap;"><code>${esc(formatearFechaHoraLocalYUtc(t.fecha_hora))}</code></td>
                      <td><code>${esc(t.num_ticket || `#${t.id_repostaje}`)}</code></td>
                      <td><strong>${esc(t.vehiculo_matricula || `#${t.id_vehiculo}`)}</strong></td>
                      <td>${esc(`${t.conductor_nombre || ''} ${t.conductor_apellidos || ''}`.trim() || '—')}</td>
                      <td>${esc(t.estacion_rotulo || 'Manual')}</td>
                      <td>${Number(t.litros).toFixed(1)} L</td>
                      <td>${Number(t.precio_litro).toFixed(3)} €</td>
                      <td><strong style="color:#4ade80;">${Number(t.importe_total).toFixed(2)} €</strong></td>
                      <td>${Number(t.odometro_km).toLocaleString('es-ES')} km</td>
                      <td>${t.foto_ticket ? `<button type="button" class="btn sm" data-ver-foto-ticket="${t.id_repostaje}">📷 Ver</button>` : '<span style="color:#64748b;">—</span>'}</td>
                      ${esAdmin ? `<td><button type="button" class="btn sm danger" data-anular-ticket="${t.id_repostaje}">Anular</button></td>` : ''}
                    </tr>`
                    )
                    .join('') || '<tr><td colspan="11">Sin tickets registrados.</td></tr>'}
                </tbody>
              </table>`
            : subTabCombustible === 'vehiculos'
              ? `<table class="tbl">
                  <thead><tr><th>Vehículo</th><th>Tickets</th><th>Total Litros</th><th>Importe Total</th><th>€/L Ponderado</th><th>Km Odómetro</th><th>Ficha L/100</th></tr></thead>
                  <tbody>
                    ${auditoria.por_vehiculo
                      .map(
                        (v) => `<tr>
                        <td><strong>${esc(v.matricula)}</strong> · ${esc(v.marca)} ${esc(v.modelo)}</td>
                        <td>${v.total_tickets}</td>
                        <td>${v.total_litros.toFixed(1)} L</td>
                        <td><strong>${v.total_importe_eur.toFixed(2)} €</strong></td>
                        <td>${v.precio_medio_ponderado_eur_l.toFixed(3)} €/L</td>
                        <td>${v.km_recorridos_odometro.toLocaleString('es-ES')} km</td>
                        <td>${v.consumo_ficha_l100km} L/100</td>
                      </tr>`
                      )
                      .join('') || '<tr><td colspan="7">Sin datos de vehículos.</td></tr>'}
                  </tbody>
                </table>`
              : subTabCombustible === 'conductores'
                ? `<table class="tbl">
                    <thead><tr><th>Conductor</th><th>Tickets</th><th>Vehículos</th><th>Total Litros</th><th>Importe Total</th><th>€/L Ponderado</th></tr></thead>
                    <tbody>
                      ${auditoria.por_conductor
                        .map(
                          (c) => `<tr>
                          <td><strong>${esc(c.nombre_completo)}</strong></td>
                          <td>${c.total_tickets}</td>
                          <td>${c.vehiculos_distintos}</td>
                          <td>${c.total_litros.toFixed(1)} L</td>
                          <td><strong>${c.total_importe_eur.toFixed(2)} €</strong></td>
                          <td>${c.precio_medio_ponderado_eur_l.toFixed(3)} €/L</td>
                        </tr>`
                        )
                        .join('') || '<tr><td colspan="6">Sin datos de conductores.</td></tr>'}
                    </tbody>
                  </table>`
                : `<table class="tbl">
                    <thead><tr><th>Ruta</th><th>Distancia</th><th>Tickets</th><th>Litros</th><th>Importe</th><th>Consumo Est.</th><th>Coste/km</th></tr></thead>
                    <tbody>
                      ${auditoria.por_ruta
                        .map(
                          (r) => `<tr>
                          <td><strong>${esc(r.nombre_ruta)}</strong></td>
                          <td>${r.distancia_km} km</td>
                          <td>${r.total_tickets}</td>
                          <td>${r.total_litros.toFixed(1)} L</td>
                          <td><strong>${r.total_importe_eur.toFixed(2)} €</strong></td>
                          <td>${r.consumo_estimado_ruta_l100km != null ? `${r.consumo_estimado_ruta_l100km} L/100` : '—'}</td>
                          <td>${r.coste_por_km_eur != null ? `${r.coste_por_km_eur} €/km` : '—'}</td>
                        </tr>`
                        )
                        .join('') || '<tr><td colspan="7">Sin repostajes vinculados a rutas.</td></tr>'}
                    </tbody>
                  </table>`
        }
      </div>
    </div>
  `;

  // Limpiar prefill tras renderizar
  formRepostajePrefill = null;

  // Cálculo en vivo del importe total y autocompletado por estación/vehículo
  const inpLitros = document.getElementById('rep-litros');
  const inpPrecio = document.getElementById('rep-precio');
  const lblImporte = document.getElementById('rep-importe-live');
  const actualizarImporteLive = () => {
    const l = Number(inpLitros?.value || 0);
    const p = Number(inpPrecio?.value || 0);
    if (lblImporte) {
      lblImporte.textContent = l > 0 && p > 0 ? `${calcularImporteRepostaje(l, p).toFixed(2)} €` : '0.00 €';
    }
  };
  inpLitros?.addEventListener('input', actualizarImporteLive);
  inpPrecio?.addEventListener('input', actualizarImporteLive);

  document.getElementById('rep-estacion')?.addEventListener('change', (ev) => {
    const opt = ev.target.selectedOptions?.[0];
    const p = Number(opt?.dataset?.precio);
    if (Number.isFinite(p) && p > 0 && inpPrecio) {
      inpPrecio.value = p.toFixed(3);
      actualizarImporteLive();
    }
  });

  document.getElementById('rep-vehiculo')?.addEventListener('change', (ev) => {
    const opt = ev.target.selectedOptions?.[0];
    const km = Number(opt?.dataset?.km);
    const inpOdo = document.getElementById('rep-odometro');
    if (Number.isFinite(km) && inpOdo) {
      inpOdo.value = Math.round(km + 500);
    }
  });

  // Adjuntar y comprimir foto del ticket de repostaje
  fotoTicketBorradorDataUrl = null;
  document.getElementById('rep-foto')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    const prevBox = document.getElementById('rep-foto-preview');
    if (!file) {
      fotoTicketBorradorDataUrl = null;
      if (prevBox) prevBox.innerHTML = '';
      return;
    }
    try {
      fotoTicketBorradorDataUrl = await comprimirImagenADataUrl(file, 900, 0.72);
      if (prevBox) {
        prevBox.innerHTML = `<div class="ticket-upload-preview"><img src="${fotoTicketBorradorDataUrl}" alt="Vista previa ticket" /><span>Foto lista (${Math.round((fotoTicketBorradorDataUrl.length * 3) / 4 / 1024)} KB)</span></div>`;
      }
    } catch {
      fotoTicketBorradorDataUrl = null;
      if (prevBox) prevBox.innerHTML = '<span style="color:#fca5a5;font-size:11px;">No se pudo procesar la imagen.</span>';
    }
  });

  document.getElementById('form-repostaje')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fb = document.getElementById('rep-feedback');
    try {
      const creado = await crearRepostajeAuditado(db, sesionActual, {
        id_vehiculo: Number(document.getElementById('rep-vehiculo').value),
        id_usuario: sesionActual.id_usuario,
        id_estacion: document.getElementById('rep-estacion').value ? Number(document.getElementById('rep-estacion').value) : null,
        id_ruta: document.getElementById('rep-ruta').value ? Number(document.getElementById('rep-ruta').value) : null,
        litros: Number(inpLitros.value),
        precio_litro: Number(inpPrecio.value),
        odometro_km: Number(document.getElementById('rep-odometro').value),
        num_ticket: document.getElementById('rep-ticket').value.trim() || null,
        foto_ticket: fotoTicketBorradorDataUrl,
      });
      fotoTicketBorradorDataUrl = null;
      await renderVistaCombustible(cont);
      actualizarCentroAlertas();
      const fbPost = document.getElementById('rep-feedback');
      if (fbPost) {
        fbPost.innerHTML = `<div class="alert ok">Ticket <strong>${esc(creado.num_ticket || `#${creado.id_repostaje}`)}</strong> guardado (${Number(creado.importe_total).toFixed(2)} €) y auditado en <code>log_auditoria</code>.</div>`;
      }
    } catch (err) {
      if (fb) fb.innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
    }
  });

  cont.querySelectorAll('[data-ver-foto-ticket]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idRep = Number(btn.dataset.verFotoTicket);
      const tk = ticketsTodos.find((t) => Number(t.id_repostaje) === idRep);
      if (tk?.foto_ticket) {
        abrirModalApp(
          `Foto del Ticket ${tk.num_ticket || `#${tk.id_repostaje}`}`,
          `<div style="font-size:12px;color:#94a3b8;margin-bottom:8px;">${esc(tk.vehiculo_matricula || '')} · ${Number(tk.litros).toFixed(1)} L · <strong>${Number(tk.importe_total).toFixed(2)} €</strong></div>
           <img class="ticket-img-preview" src="${tk.foto_ticket}" alt="Foto del ticket de repostaje" />`
        );
      }
    });
  });

  cont.querySelectorAll('[data-subtab-comb]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      subTabCombustible = btn.dataset.subtabComb;
      await renderVistaCombustible(cont);
    });
  });

  document.getElementById('filtro-comb-vehiculo')?.addEventListener('change', async (ev) => {
    filtroVehiculoCombustible = ev.target.value;
    await renderVistaCombustible(cont);
  });

  cont.querySelectorAll('[data-anular-ticket]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await anularRepostajeAuditado(db, sesionActual, Number(btn.dataset.anularTicket));
        await renderVistaCombustible(cont);
      } catch (err) {
        alert(err.message);
      }
    });
  });
}

let filtroViajes = {
  idConductor: 'TODOS',
  plataforma: 'TODAS',
};

async function renderVistaViajes(cont) {
  const esAdmin = sesionActual?.rol === 'ROL_ADMIN';
  const [enviosTodos, conductores] = await Promise.all([
    listarEnviosRuta(db, { sesion: sesionActual }),
    esAdmin ? listarConductoresConEnvios(db) : Promise.resolve([]),
  ]);

  const enviosFiltrados = enviosTodos.filter((e) => {
    if (esAdmin && filtroViajes.idConductor !== 'TODOS' && Number(e.id_conductor) !== Number(filtroViajes.idConductor)) {
      return false;
    }
    if (filtroViajes.plataforma !== 'TODAS' && e.plataforma !== filtroViajes.plataforma) {
      return false;
    }
    return true;
  });

  const contarPlat = (p) => enviosTodos.filter((e) => e.plataforma === p).length;
  const labelPlat = (p) => PLATAFORMAS_NAVEGACION[p]?.etiqueta || p;
  const clasePlat = (p) =>
    p === 'GOOGLE_MAPS' ? 'INFO' : p === 'APPLE_MAPS' ? 'VERDE' : p === 'WAZE' ? 'AMARILLO' : 'COMPLETADO';

  cont.innerHTML = `
    <div class="kpi-grid" style="grid-template-columns: repeat(5, 1fr); margin-bottom: 14px;">
      <div class="kpi-card"><div class="kpi-val">${enviosTodos.length}</div><div class="kpi-lbl">${esAdmin ? 'Total Viajes' : 'Mis Viajes'}</div></div>
      <div class="kpi-card"><div class="kpi-val" style="color:#60a5fa;">${contarPlat('GOOGLE_MAPS')}</div><div class="kpi-lbl">Google Maps</div></div>
      <div class="kpi-card"><div class="kpi-val" style="color:#e2e8f0;">${contarPlat('APPLE_MAPS')}</div><div class="kpi-lbl">Apple Maps</div></div>
      <div class="kpi-card amber"><div class="kpi-val" style="color:#22d3ee;">${contarPlat('WAZE')}</div><div class="kpi-lbl">Waze</div></div>
      <div class="kpi-card green"><div class="kpi-val" style="color:#4ade80;">${contarPlat('GPX')}</div><div class="kpi-lbl">GPX (Camión)</div></div>
    </div>

    <div class="card">
      <h3>
        <span>${esAdmin ? 'Registro de Viajes por Conductor' : 'Mis Viajes Enviados'}</span>
        <span class="pill ${esAdmin ? 'INFO' : 'VERDE'}">${esAdmin ? 'Vista Administrador' : 'Solo tus viajes'}</span>
      </h3>

      <div class="form-grid" style="grid-template-columns: ${esAdmin ? '1fr 1fr auto' : '1fr auto'}; margin-bottom: 12px;">
        ${
          esAdmin
            ? `<div class="field" style="margin:0;">
                <label for="filtro-viaje-conductor">Conductor</label>
                <select id="filtro-viaje-conductor">
                  <option value="TODOS" ${filtroViajes.idConductor === 'TODOS' ? 'selected' : ''}>Todos los conductores</option>
                  ${conductores
                    .map(
                      (c) => `<option value="${c.id_conductor}" ${String(filtroViajes.idConductor) === String(c.id_conductor) ? 'selected' : ''}>${esc(c.nombre_conductor)}${c.email_conductor ? ` (${esc(c.email_conductor)})` : ''}</option>`
                    )
                    .join('')}
                </select>
              </div>`
            : ''
        }
        <div class="field" style="margin:0;">
          <label for="filtro-viaje-plataforma">Plataforma</label>
          <select id="filtro-viaje-plataforma">
            <option value="TODAS" ${filtroViajes.plataforma === 'TODAS' ? 'selected' : ''}>Todas las plataformas</option>
            <option value="GOOGLE_MAPS" ${filtroViajes.plataforma === 'GOOGLE_MAPS' ? 'selected' : ''}>Google Maps</option>
            <option value="APPLE_MAPS" ${filtroViajes.plataforma === 'APPLE_MAPS' ? 'selected' : ''}>Apple Maps</option>
            <option value="WAZE" ${filtroViajes.plataforma === 'WAZE' ? 'selected' : ''}>Waze</option>
            <option value="GPX" ${filtroViajes.plataforma === 'GPX' ? 'selected' : ''}>GPX (Camión)</option>
          </select>
        </div>
        <div class="field" style="margin:0; justify-content:flex-end;">
          <button type="button" class="btn sm" id="btn-limpiar-filtros-viajes" style="height: 36px;">Limpiar filtros</button>
        </div>
      </div>

      ${
        enviosFiltrados.length === 0
          ? '<div class="alert" style="margin:0;">Todavía no hay viajes registrados con este filtro. Envía una ruta a Google Maps, Apple Maps, Waze o GPX desde <strong>Rutas, Mapa y Clima</strong>.</div>'
          : `<div class="table-wrap">
              <table class="tbl">
                <thead>
                  <tr>
                    <th>Fecha / Hora envío</th>
                    <th>Ruta</th>
                    ${esAdmin ? '<th>Conductor</th>' : ''}
                    <th>Vehículo</th>
                    <th>Plataforma</th>
                    <th>Dist. / Duración</th>
                    <th>Tacógrafo</th>
                    <th>Estado</th>
                    <th>Enlace</th>
                  </tr>
                </thead>
                <tbody>
                  ${enviosFiltrados
                    .map(
                      (e) => `<tr>
                      <td style="white-space:nowrap;"><code>${esc(formatearFechaHoraLocalYUtc(e.enviado_en_utc))}</code></td>
                      <td><strong>${esc(e.nombre_ruta)}</strong></td>
                      ${esAdmin ? `<td>${esc(e.nombre_conductor)}</td>` : ''}
                      <td>${esc(e.matricula_vehiculo || '—')}</td>
                      <td><span class="pill ${clasePlat(e.plataforma)}">${esc(labelPlat(e.plataforma))}</span></td>
                      <td style="white-space:nowrap;">${Number(e.distancia_km || 0).toFixed(0)} km · ${formatearDuracionTacografo(e.duracion_segundos || 0)}</td>
                      <td>${Number(e.paradas_tacografo || 0)} pausa(s)</td>
                      <td><span class="pill COMPLETADO">${esc(e.estado_ruta || 'COMPLETADA')}</span></td>
                      <td>${
                        e.plataforma !== 'GPX' && e.url_enviada
                          ? `<a class="btn sm" href="${esc(e.url_enviada)}" target="_blank" rel="noopener noreferrer">Abrir</a>`
                          : `<span style="font-size:11px;color:#94a3b8;">${esc(e.url_enviada || 'GPX')}</span>`
                      }</td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
      }
    </div>
  `;

  const selCond = document.getElementById('filtro-viaje-conductor');
  if (selCond) {
    selCond.addEventListener('change', async () => {
      filtroViajes.idConductor = selCond.value;
      await renderVistaViajes(cont);
    });
  }
  const selPlat = document.getElementById('filtro-viaje-plataforma');
  if (selPlat) {
    selPlat.addEventListener('change', async () => {
      filtroViajes.plataforma = selPlat.value;
      await renderVistaViajes(cont);
    });
  }
  const btnLimpiar = document.getElementById('btn-limpiar-filtros-viajes');
  if (btnLimpiar) {
    btnLimpiar.addEventListener('click', async () => {
      filtroViajes = { idConductor: 'TODOS', plataforma: 'TODAS' };
      await renderVistaViajes(cont);
    });
  }
}

async function renderVistaTacografo(cont) {
  const rutas = await listarRutas(db);
  const registros = await listarRegistrosTacografo(db);

  cont.innerHTML = `
    <div class="grid-60-40">
      <div class="card">
        <h3><span>Configuración del Conductor · Reglamento CE 561/2006</span><span class="pill INFO">4h30 / 45m · 9h/10h · 11h/9h</span></h3>
        <div class="form-grid">
          <div class="field full">
            <label for="taco-ruta">Ruta planificada a calcular</label>
            <select id="taco-ruta">
              ${rutas.map((r) => `<option value="${r.id_ruta}">#${r.id_ruta} ${esc(r.nombre_ruta)} (${formatearDuracionTacografo(r.duracion_segundos)})</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="taco-tramo">Disponible en tramo actual (horas, máx. 4.5)</label>
            <input id="taco-tramo" type="number" step="0.5" min="0.5" max="4.5" value="4.5" />
          </div>
          <div class="field">
            <label for="taco-diario">Disponible en jornada diaria (horas, máx. 10)</label>
            <input id="taco-diario" type="number" step="0.5" min="1" max="10" value="10" />
          </div>
          <div class="field">
            <label for="taco-semanal">Disponible semanal (horas, máx. 56)</label>
            <input id="taco-semanal" type="number" step="1" min="1" max="56" value="56" />
          </div>
          <div class="field">
            <label for="taco-dur-custom">Conducción simulada extra (h, 0 = usar ruta)</label>
            <input id="taco-dur-custom" type="number" step="1" min="0" max="24" value="0" />
          </div>
        </div>

        <div class="check-row">
          <label><input type="checkbox" id="taco-10h" checked /> Permitir conducción extendida de 10 h (máx. 2/sem)</label>
          <label><input type="checkbox" id="taco-9h" /> Usar descansos diarios reducidos de 9 h (máx. 3/sem)</label>
        </div>

        <div class="btn-row">
          <button type="button" class="btn primary" id="btn-calc-taco">Calcular y guardar planificación</button>
        </div>
        <div id="taco-feedback"></div>
        <div id="taco-visual">${ultimoPlanTacografo ? renderVisualTacografo(ultimoPlanTacografo) : ''}</div>
      </div>

      <div class="card">
        <h3>Registro de Bloques de Conducción y Descanso</h3>
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>ID</th><th>Actividad</th><th>Duración</th><th>Infracción</th><th>Acción</th></tr></thead>
            <tbody>
              ${
                registros.length === 0
                  ? '<tr><td colspan="5" style="color:#64748b;">Pulsa calcular para generar y guardar los bloques CE 561/2006.</td></tr>'
                  : registros
                      .slice(0, 14)
                      .map(
                        (r) => `<tr>
                    <td>#${r.id_tacografo}</td>
                    <td><span class="pill ${r.tipo_actividad === 'CONDUCCION' ? 'INFO' : r.tipo_actividad === 'PAUSA_45M' ? 'AMARILLO' : 'VERDE'}">${esc(r.tipo_actividad)}</span></td>
                    <td>${formatearDuracionTacografo(r.duracion_segundos)}</td>
                    <td>${r.es_infraccion ? '<span class="pill ROJO">SÍ</span>' : '<span class="pill VERDE">NO</span>'}</td>
                    <td>${r.es_infraccion && sesionActual.rol === 'ROL_ADMIN' ? `<button type="button" class="btn sm amber" data-reg-taco="${r.id_tacografo}">Regularizar Art.12</button>` : '—'}</td>
                  </tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  document.getElementById('btn-calc-taco').addEventListener('click', async () => {
    const fb = document.getElementById('taco-feedback');
    try {
      const idRuta = Number(document.getElementById('taco-ruta').value);
      const tramoH = Number(document.getElementById('taco-tramo').value);
      const diarioH = Number(document.getElementById('taco-diario').value);
      const semanalH = Number(document.getElementById('taco-semanal').value);
      const durCustomH = Number(document.getElementById('taco-dur-custom').value);
      const permitir10h = document.getElementById('taco-10h').checked;
      const permitir9h = document.getElementById('taco-9h').checked;

      let estado = crearEstadoConductorTacografo({
        permiteConduccion10h: permitir10h,
        permiteDescansoReducido9h: permitir9h,
      });
      estado = actualizarEstadoConductorManual(estado, {
        tramoRestanteSeg: Math.round(tramoH * 3600),
        diariaRestanteSeg: Math.round(diarioH * 3600),
        semanalRestanteSeg: Math.round(semanalH * 3600),
        permiteConduccion10h: permitir10h,
        permiteDescansoReducido9h: permitir9h,
      });

      const opciones = {
        sesion: sesionActual,
        id_usuario: sesionActual.id_usuario,
        estadoConductor: estado,
      };
      if (durCustomH > 0) {
        opciones.duracionConduccionSegundos = Math.round(durCustomH * 3600);
      }

      const res = await calcularYPersistirTacografoRuta(db, idRuta, opciones);
      ultimoPlanTacografo = res.plan;
      await renderVistaTacografo(cont);
    } catch (err) {
      fb.innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
    }
  });

  cont.querySelectorAll('[data-reg-taco]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await regularizarRegistroTacografo(
        db,
        Number(btn.dataset.regTaco),
        { es_infraccion: 0, motivo_regularizacion: 'Regularización Art. 12 CE 561/2006 por seguridad vial' },
        { sesion: sesionActual }
      );
      await renderVistaTacografo(cont);
    });
  });
}

function renderVisualTacografo(plan) {
  const total = Math.max(1, plan.duracionTotalConTacografoSeg || 1);
  const numDescansos = (plan.descansosDiarios11hInsertados || 0) + (plan.descansosDiarios9hInsertados || 0);
  return `
    <div class="alert ok" style="margin-top:10px;">
      <strong>Planificación CE 561/2006 certificada:</strong>
      Conducción <strong>${formatearDuracionTacografo(plan.duracionConduccionPlanificadaSeg)}</strong> ·
      Pausas 45m: <strong>${plan.pausas45mInsertadas || 0}</strong> ·
      Descansos diarios: <strong>${numDescansos}</strong> ·
      Total: <strong>${formatearDuracionTacografo(plan.duracionTotalConTacografoSeg)}</strong>
    </div>
    <div class="tacho-bar">
      ${(plan.bloques || [])
        .map((b) => {
          const pct = Math.max(8, (b.duracion_segundos / total) * 100);
          const lbl = b.tipo_actividad === 'PAUSA_45M'
            ? '45m'
            : b.tipo_actividad === 'DESCANSO_DIARIO_11H'
              ? 'Desc. 11h'
              : b.tipo_actividad === 'DESCANSO_DIARIO_9H'
                ? 'Desc. 9h'
                : formatearDuracionTacografo(b.duracion_segundos).replace(' 00m', '');
          return `<div class="tacho-seg ${esc(b.tipo_actividad)}" style="width:${pct.toFixed(1)}%;" title="${esc(b.tipo_actividad)} (${formatearDuracionTacografo(b.duracion_segundos)})">
            ${lbl}
          </div>`;
        })
        .join('')}
    </div>
  `;
}

// =====================================================================
// VISTA 4: FLOTA CON VALIDACIÓN ESTRICTA DE MATRÍCULA EUROPEA DGT (SPRINT 2)
// =====================================================================
async function renderVistaFlota(cont) {
  const [vehiculos, remolques] = await Promise.all([listarVehiculos(db), listarRemolques(db)]);
  const esAdmin = sesionActual.rol === 'ROL_ADMIN';

  const nombresConductoresOcupados = [
    'Carlos Martínez',
    'Diego Fernández',
    'Laura Sánchez',
    'Javier Morales',
    'Marta Gómez',
    'Sergio Navarro',
    'Lucía Herrera',
    'Raúl Domínguez',
  ];
  const obtenerNombreOcupante = (veh, idxFallback = 0) => {
    if (veh?.conductor_nombre) return `${veh.conductor_nombre} ${veh.conductor_apellidos || ''}`.trim();
    if (veh?.id_conductor && Number(veh.id_conductor) === Number(sesionActual?.id_usuario)) {
      return `${sesionActual.nombre} ${sesionActual.apellidos || ''}`.trim();
    }
    return nombresConductoresOcupados[Math.abs(Number(veh?.id_vehiculo ?? idxFallback)) % nombresConductoresOcupados.length];
  };

  const formatoEstadoFlota = (estado, nombreConductor = null) => {
    const e = String(estado || 'ACTIVO').toUpperCase();
    if (e === 'ACTIVO') return { label: 'DISPONIBLE', cls: 'ACTIVO' };
    if (e === 'EN_TALLER' || e === 'TALLER') return { label: 'EN REPARACIÓN', cls: 'ROJO' };
    if (e === 'EN_REVISION' || e === 'REVISION') return { label: 'EN REVISIÓN', cls: 'AMARILLO' };
    if (e === 'DOC_PENDIENTE') return { label: 'DOC. PENDIENTE', cls: 'AMARILLO' };
    if (e === 'OCUPADO') return { label: `OCUPADO (${nombreConductor || 'En ruta'})`, cls: 'INFO' };
    return { label: e === 'BAJA' ? 'INACTIVO' : e, cls: 'ROJO' };
  };

  const estadosRemolqueFallback = ['ACTIVO', 'OCUPADO', 'EN_REVISION', 'DOC_PENDIENTE', 'EN_TALLER', 'ACTIVO'];
  const estadoRemolque = (r, idx) => {
    if (r.id_vehiculo) {
      const v = vehiculos.find((x) => x.id_vehiculo === r.id_vehiculo);
      if (v) return v.estado;
    }
    return r.estado || estadosRemolqueFallback[idx % estadosRemolqueFallback.length];
  };

  const histKey = `tt_3t_flota_hist_${sesionActual.id_usuario}`;
  let historialFlota = [];
  try {
    const rawH = localStorage.getItem(histKey);
    if (rawH) historialFlota = JSON.parse(rawH);
  } catch {}
  if (!esAdmin && historialFlota.length === 0 && vehiculos.length > 0) {
    const v0 = vehiculos[0];
    historialFlota = [
      {
        fecha: new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 16).replace('T', ' '),
        vehiculo: `${v0.matricula} — ${v0.marca} ${v0.modelo}`,
        remolque: remolques[0] ? `${remolques[0].matricula} (${remolques[0].tipo_caja})` : 'Sin remolque',
        estado: 'Finalizado',
      },
    ];
  }

  const selKey = `tt_3t_flota_sel_${sesionActual.id_usuario}`;
  let seleccionConductor = { idVehiculo: formRutaActual.idVehiculo || (vehiculos[0]?.id_vehiculo ?? null), idRemolque: null };
  try {
    const raw = localStorage.getItem(selKey);
    if (raw) seleccionConductor = { ...seleccionConductor, ...JSON.parse(raw) };
  } catch {}
  const vehSel = vehiculos.find((x) => Number(x.id_vehiculo) === Number(seleccionConductor.idVehiculo)) || vehiculos[0] || null;
  const remSel = remolques.find((x) => Number(x.id_remolque) === Number(seleccionConductor.idRemolque)) || null;
  const estVehSel = vehSel ? formatoEstadoFlota(vehSel.estado, obtenerNombreOcupante(vehSel)) : null;

  cont.innerHTML = `
    ${esAdmin ? `
    <div class="grid-2">
      <div class="card">
        <h3><span>Alta de Cabeza Tractora</span><span class="pill INFO">Formato europeo (máx. serie ${SERIE_MAXIMA_ACTUAL_DGT})</span></h3>
        <form id="form-vehiculo" novalidate>
          <div class="form-grid">
            <div class="field">
              <label for="v-mat">Matrícula europea (4 números + 3 consonantes)</label>
              <input id="v-mat" placeholder="Ej. 5120 MCD" />
              <span id="v-mat-hint" class="field-hint info">Sin vocales, Ñ ni Q · Serie emitida ≤ ${SERIE_MAXIMA_ACTUAL_DGT}.</span>
            </div>
            <div class="field">
              <label for="v-marca">Marca</label>
              <input id="v-marca" value="Mercedes-Benz" />
            </div>
            <div class="field">
              <label for="v-modelo">Modelo</label>
              <input id="v-modelo" value="Actros 1848" />
            </div>
            <div class="field">
              <label for="v-mma">MMA (toneladas)</label>
              <input id="v-mma" type="number" value="40" />
            </div>
            <div class="field">
              <label for="v-km">Kilómetros actuales</label>
              <input id="v-km" type="number" value="45200" />
            </div>
            <div class="field">
              <label for="v-cons">Consumo medio (L/100 km)</label>
              <input id="v-cons" type="number" step="0.1" value="29.5" />
            </div>
          </div>
          <div id="veh-feedback"></div>
          <div class="btn-row">
            <button type="submit" class="btn primary">Registrar Tractora</button>
          </div>
        </form>
      </div>

      <div class="card">
        <h3><span>Alta de Semirremolque</span><span class="pill INFO">Prefijo R + 4 números + 3 letras</span></h3>
        <form id="form-remolque" novalidate>
          <div class="form-grid">
            <div class="field">
              <label for="r-mat">Matrícula Semirremolque (ej. R-4020-MCD)</label>
              <input id="r-mat" placeholder="R-4020-MCD" />
              <span id="r-mat-hint" class="field-hint info">Mismas reglas DGT sin vocales ni series futuras.</span>
            </div>
            <div class="field">
              <label for="r-tipo">Tipo de caja</label>
              <select id="r-tipo">
                <option value="FRIGORIFICO">FRIGORIFICO</option>
                <option value="LONA">LONA</option>
                <option value="FURGON">FURGON</option>
                <option value="CISTERNA">CISTERNA</option>
                <option value="PLATAFORMA">PLATAFORMA</option>
              </select>
            </div>
            <div class="field">
              <label for="r-carga">Carga máxima (t)</label>
              <input id="r-carga" type="number" value="25" />
            </div>
            <div class="field">
              <label for="r-veh">Vincular a Tractora</label>
              <select id="r-veh">
                <option value="">(Sin vincular)</option>
                ${vehiculos
                  .filter((v) => v.activo)
                  .map((v) => `<option value="${v.id_vehiculo}">${esc(v.matricula)} — ${esc(v.marca)}</option>`)
                  .join('')}
              </select>
            </div>
          </div>
          <div id="rem-feedback"></div>
          <div class="btn-row">
            <button type="submit" class="btn primary">Registrar Semirremolque</button>
          </div>
        </form>
      </div>
    </div>
    ` : `
    <div class="card">
      <h3>
        <span>Seleccionar Mi Vehículo y Semirremolque</span>
        <span class="pill INFO">Modo Conductor (solo selección)</span>
      </h3>
      <form id="form-sel-flota">
        <div class="form-grid">
          <div class="field">
            <label for="sel-veh">Cabeza Tractora en uso</label>
            <select id="sel-veh">
              ${vehiculos.map((v, idx) => {
                const st = formatoEstadoFlota(v.estado, obtenerNombreOcupante(v, idx));
                const selected = vehSel && Number(v.id_vehiculo) === Number(vehSel.id_vehiculo) ? 'selected' : '';
                return `<option value="${v.id_vehiculo}" ${selected}>${esc(v.matricula)} — ${esc(v.marca)} ${esc(v.modelo)} [${st.label}]</option>`;
              }).join('')}
            </select>
          </div>
          <div class="field">
            <label for="sel-rem">Semirremolque en uso</label>
            <select id="sel-rem">
              <option value="">(Sin semirremolque)</option>
              ${remolques.map((r, idx) => {
                const vLink = r.id_vehiculo ? vehiculos.find((x) => x.id_vehiculo === r.id_vehiculo) : null;
                const st = formatoEstadoFlota(estadoRemolque(r, idx), obtenerNombreOcupante(vLink, idx));
                const selected = remSel && Number(r.id_remolque) === Number(remSel.id_remolque) ? 'selected' : '';
                return `<option value="${r.id_remolque}" ${selected}>${esc(r.matricula)} — ${esc(r.tipo_caja)} (${r.carga_max} t) [${st.label}]</option>`;
              }).join('')}
            </select>
          </div>
        </div>
        <div id="sel-flota-feedback" style="margin-top:8px;">
          ${vehSel ? `<div class="alert ${estVehSel.cls === 'ACTIVO' ? 'ok' : ''}">Tractora seleccionada: <strong>${esc(vehSel.matricula)}</strong> (${esc(vehSel.marca)} ${esc(vehSel.modelo)}) · Estado: <strong>${estVehSel.label}</strong>${remSel ? ` · Remolque: <strong>${esc(remSel.matricula)}</strong> (${esc(remSel.tipo_caja)})` : ''}</div>` : ''}
        </div>
        <div class="btn-row">
          <button type="submit" class="btn primary">Guardar selección</button>
        </div>
      </form>
    </div>

    <div class="card">
      <h3>
        <span>Historial de Vehículos Utilizados (${historialFlota.length})</span>
        <span class="pill VERDE">Mi registro de flota</span>
      </h3>
      <div class="table-wrap" style="max-height:190px;overflow-y:auto;">
        <table class="tbl">
          <thead><tr><th>Fecha / Hora</th><th>Cabeza Tractora</th><th>Semirremolque</th><th>Estado</th></tr></thead>
          <tbody>
            ${historialFlota
              .map(
                (h) => `<tr>
              <td><code>${esc(h.fecha)}</code></td>
              <td><strong>${esc(h.vehiculo)}</strong></td>
              <td>${esc(h.remolque)}</td>
              <td><span class="pill ${h.estado === 'En uso' ? 'INFO' : 'ACTIVO'}">${esc(h.estado)}</span></td>
            </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
    `}

    <div class="grid-2">
      <div class="card">
        <h3>Parque de Cabezas Tractoras (${vehiculos.length})</h3>
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Matrícula</th><th>Vehículo</th><th>MMA</th><th>Odómetro</th><th>Estado</th></tr></thead>
            <tbody>
              ${vehiculos
                .map((v, idx) => {
                  const st = formatoEstadoFlota(v.estado, obtenerNombreOcupante(v, idx));
                  const esMia = !esAdmin && vehSel && Number(v.id_vehiculo) === Number(vehSel.id_vehiculo);
                  return `<tr${esMia ? ' style="background:rgba(56,189,248,0.08);"' : ''}>
                <td><strong><code>${esc(v.matricula)}</code></strong>${esMia ? ' <span class="pill INFO">En uso</span>' : ''}</td>
                <td>${esc(v.marca)} ${esc(v.modelo)}</td>
                <td>${v.mma} t</td>
                <td>${Number(v.km_actuales).toLocaleString('es-ES')} km</td>
                <td><span class="pill ${st.cls}">${st.label}</span></td>
              </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3>Inventario de Semirremolques (${remolques.length})</h3>
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Matrícula</th><th>Caja</th><th>Carga máx.</th><th>Tractora</th><th>Estado</th></tr></thead>
            <tbody>
              ${remolques
                .map((r, idx) => {
                  const v = vehiculos.find((x) => x.id_vehiculo === r.id_vehiculo);
                  const st = formatoEstadoFlota(estadoRemolque(r, idx), obtenerNombreOcupante(v, idx));
                  const esMio = !esAdmin && remSel && Number(r.id_remolque) === Number(remSel.id_remolque);
                  return `<tr${esMio ? ' style="background:rgba(56,189,248,0.08);"' : ''}>
                    <td><strong><code>${esc(r.matricula)}</code></strong>${esMio ? ' <span class="pill INFO">En uso</span>' : ''}</td>
                    <td>${esc(r.tipo_caja)}</td>
                    <td>${r.carga_max} t</td>
                    <td>${v ? esc(v.matricula) : '<span style="color:#64748b;">Libre</span>'}</td>
                    <td><span class="pill ${st.cls}">${st.label}</span></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  if (!esAdmin) {
    const formSel = document.getElementById('form-sel-flota');
    if (formSel) {
      formSel.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const idVeh = Number(document.getElementById('sel-veh').value);
        const idRemRaw = document.getElementById('sel-rem').value;
        const idRem = idRemRaw ? Number(idRemRaw) : null;
        formRutaActual.idVehiculo = idVeh;
        try {
          localStorage.setItem(selKey, JSON.stringify({ idVehiculo: idVeh, idRemolque: idRem }));
          const vObj = vehiculos.find((x) => Number(x.id_vehiculo) === idVeh);
          const rObj = idRem ? remolques.find((x) => Number(x.id_remolque) === idRem) : null;
          const prevHist = historialFlota.map((h) => ({ ...h, estado: 'Finalizado' }));
          prevHist.unshift({
            fecha: new Date().toISOString().slice(0, 16).replace('T', ' '),
            vehiculo: vObj ? `${vObj.matricula} — ${vObj.marca} ${vObj.modelo}` : `VEH #${idVeh}`,
            remolque: rObj ? `${rObj.matricula} (${rObj.tipo_caja})` : 'Sin remolque',
            estado: 'En uso',
          });
          localStorage.setItem(histKey, JSON.stringify(prevHist.slice(0, 30)));
        } catch {}
        await registrarIncidenciaAuditoria(
          db,
          {
            tipo_incidencia: 'NUEVO_VEHICULO',
            entidad: 'vehiculo',
            accion: 'UPDATE',
            id_registro: idVeh,
            resultado: 'EXITO',
            motivo: 'Selección de vehículo/remolque por el conductor',
            ip_publica: ipPublicaCliente,
            datos_introducidos: { id_vehiculo: idVeh, id_remolque: idRem },
          },
          sesionActual
        );
        await renderVistaFlota(cont);
      });
    }
    return;
  }

  const vMat = document.getElementById('v-mat');
  const vMatHint = document.getElementById('v-mat-hint');
  vMat.addEventListener('input', () => {
    if (!vMat.value.trim()) {
      vMat.className = '';
      vMatHint.className = 'field-hint info';
      vMatHint.textContent = `Sin vocales (A,E,I,O,U), Ñ ni Q · Serie ≤ ${SERIE_MAXIMA_ACTUAL_DGT}.`;
      return;
    }
    const r = validarMatriculaEuropeaES(vMat.value, { tipo: 'TRACTORA' });
    vMat.className = r.valido ? 'is-valid' : 'is-invalid';
    vMatHint.className = r.valido ? 'field-hint ok' : 'field-hint err';
    vMatHint.textContent = r.valido ? `✓ Matrícula DGT válida: ${r.normalizado}` : `✕ ${r.error}`;
  });

  cont.querySelectorAll('[data-mat-demo]').forEach((b) => {
    b.addEventListener('click', () => {
      vMat.value = b.dataset.matDemo;
      vMat.dispatchEvent(new Event('input'));
    });
  });

  const rMat = document.getElementById('r-mat');
  const rMatHint = document.getElementById('r-mat-hint');
  rMat.addEventListener('input', () => {
    if (!rMat.value.trim()) {
      rMat.className = '';
      rMatHint.className = 'field-hint info';
      rMatHint.textContent = 'Mismas reglas DGT sin vocales ni series futuras.';
      return;
    }
    const r = validarMatriculaEuropeaES(rMat.value, { tipo: 'REMOLQUE' });
    rMat.className = r.valido ? 'is-valid' : 'is-invalid';
    rMatHint.className = r.valido ? 'field-hint ok' : 'field-hint err';
    rMatHint.textContent = r.valido ? `✓ Matrícula remolque válida: ${r.normalizado}` : `✕ ${r.error}`;
  });

  document.getElementById('form-vehiculo').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fb = document.getElementById('veh-feedback');
    const payloadVehiculo = {
      matricula: vMat.value,
      marca: document.getElementById('v-marca').value,
      modelo: document.getElementById('v-modelo').value,
      mma: Number(document.getElementById('v-mma').value),
      km_actuales: Number(document.getElementById('v-km').value),
      consumo_medio: Number(document.getElementById('v-cons').value),
    };
    try {
      const creado = await crearVehiculoAuditado(
        db,
        sesionActual,
        payloadVehiculo,
        { validacionEstricta: true }
      );
      fb.innerHTML = `<div class="alert ok">Tractora <strong>${esc(creado.matricula)}</strong> registrada correctamente.</div>`;
      await renderVistaFlota(cont);
    } catch (err) {
      await registrarIncidenciaAuditoria(
        db,
        {
          tipo_incidencia: 'MATRICULA_ERRONEA',
          entidad: 'vehiculo',
          accion: 'INSERT',
          resultado: 'ERROR',
          motivo: err.message,
          ip_publica: ipPublicaCliente,
          datos_introducidos: payloadVehiculo,
        },
        sesionActual
      );
      fb.innerHTML = `<div class="alert err"><strong>Registro rechazado:</strong> ${esc(err.message)}</div>`;
    }
  });

  document.getElementById('form-remolque').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fb = document.getElementById('rem-feedback');
    const idVeh = document.getElementById('r-veh').value ? Number(document.getElementById('r-veh').value) : null;
    const payloadRemolque = {
      matricula: rMat.value,
      tipo_caja: document.getElementById('r-tipo').value,
      carga_max: Number(document.getElementById('r-carga').value),
      id_vehiculo: idVeh,
    };
    try {
      const creado = await crearRemolqueAuditado(
        db,
        sesionActual,
        payloadRemolque,
        { validacionEstricta: true }
      );
      if (idVeh) {
        await vincularRemolqueATractora(db, idVeh, creado.id_remolque, { reemplazarPrevio: true, sesion: sesionActual });
      }
      await renderVistaFlota(cont);
    } catch (err) {
      await registrarIncidenciaAuditoria(
        db,
        {
          tipo_incidencia: 'MATRICULA_ERRONEA',
          entidad: 'remolque',
          accion: 'INSERT',
          resultado: 'ERROR',
          motivo: err.message,
          ip_publica: ipPublicaCliente,
          datos_introducidos: payloadRemolque,
        },
        sesionActual
      );
      fb.innerHTML = `<div class="alert err"><strong>Registro rechazado:</strong> ${esc(err.message)}</div>`;
    }
  });
}

// =====================================================================
// VISTA 5: SEMÁFORO DOCUMENTAL (SPRINT 2 · CRUD 08 + PANEL REACTIVO)
// =====================================================================
async function renderVistaDocumentos(cont) {
  await sincronizarSemaforosEnBaseDatos(db);
  const [vehiculos, remolques] = await Promise.all([
    listarVehiculos(db, { soloActivos: true }),
    listarRemolques(db),
  ]);
  const panel = new PanelSemaforoDocumental();
  await panel.cargarDesdeDB(db);
  panel.filtrarPorEstado(estadoDocFiltro);
  const vista = panel.obtenerVista();
  const esAdmin = sesionActual.rol === 'ROL_ADMIN';

  const calcularDiasDoc = (fechaIso) => {
    if (!fechaIso) return null;
    const hoy = new Date();
    const utcHoy = Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate());
    const [y, m, day] = String(fechaIso).slice(0, 10).split('-').map(Number);
    if (!y || !m || !day) return null;
    return Math.round((Date.UTC(y, m - 1, day) - utcHoy) / 86400000);
  };

  const IMAGENES_DOC = {
    'REV-TACO-7390': '/src/assets/docs/rev-taco-7390.jpg',
    'ITV-MU-2026-4821': '/src/assets/docs/itv-mu-2026-4821.jpg',
    'POL-RC-902184': '/src/assets/docs/pol-rc-902184.jpg',
  };
  const obtenerImagenDoc = (doc) => {
    if (IMAGENES_DOC[doc.numero_poliza_o_doc]) return IMAGENES_DOC[doc.numero_poliza_o_doc];
    if (doc.tipo_documento === 'TACOGRAFO_CALIBRACION') return '/src/assets/docs/rev-taco-7390.jpg';
    if (doc.tipo_documento === 'ITV') return '/src/assets/docs/itv-mu-2026-4821.jpg';
    if (doc.tipo_documento === 'SEGURO') return '/src/assets/docs/pol-rc-902184.jpg';
    return null;
  };

  cont.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card red"><div class="kpi-val">${vista.contadoresGlobales.rojo}</div><div class="kpi-lbl">Documentos VENCIDOS (ROJO)</div></div>
      <div class="kpi-card amber"><div class="kpi-val">${vista.contadoresGlobales.amarillo}</div><div class="kpi-lbl">Próximos &lt; 30 días (AMARILLO)</div></div>
      <div class="kpi-card green"><div class="kpi-val">${vista.contadoresGlobales.verde}</div><div class="kpi-lbl">Vigentes ≥ 30 días (VERDE)</div></div>
      <div class="kpi-card"><div class="kpi-val">${vista.contadoresGlobales.total}</div><div class="kpi-lbl">Total documentos activos</div></div>
    </div>

    <div class="grid-60-40">
      <div class="card">
        <h3>
          <span>Control de Documentación y Vencimientos</span>
          <div class="btn-row" style="margin:0;">
            ${['TODOS', 'ROJO', 'AMARILLO', 'VERDE']
              .map((st) => `<button type="button" class="btn sm ${estadoDocFiltro === st ? 'primary' : ''}" data-doc-filtro="${st}">${st}</button>`)
              .join('')}
          </div>
        </h3>
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Vehículo</th><th>Tipo</th><th style="text-align:center;">Img</th><th>Nº Documento</th><th>Caducidad</th><th>Semáforo</th><th>Acción</th></tr></thead>
            <tbody>
              ${vista.documentosVisibles
                .map((d) => {
                  const dias = d.dias_restantes ?? calcularDiasDoc(d.fecha_vencimiento);
                  let diasLabel = '—';
                  let diasClase = 'verde';
                  if (dias !== null) {
                    if (dias < 0) {
                      diasLabel = `Caducado hace ${Math.abs(dias)} ${Math.abs(dias) === 1 ? 'día' : 'días'}`;
                      diasClase = 'rojo';
                    } else if (dias === 0) {
                      diasLabel = 'Caduca hoy';
                      diasClase = 'rojo';
                    } else if (dias < 30) {
                      diasLabel = `Caduca en ${dias} ${dias === 1 ? 'día' : 'días'}`;
                      diasClase = 'amarillo';
                    } else {
                      diasLabel = `Vigente · ${dias} días`;
                      diasClase = 'verde';
                    }
                  }
                  const imgUrl = obtenerImagenDoc(d);
                  const matRem = d.id_remolque ? (remolques.find((r) => Number(r.id_remolque) === Number(d.id_remolque))?.matricula || `REM #${d.id_remolque}`) : null;
                  const unidadLbl = d.vehiculo_matricula || matRem || '—';
                  return `<tr>
                <td><code>${esc(unidadLbl)}</code>${matRem && !d.vehiculo_matricula ? ' <span class="pill INFO">Rem</span>' : ''}</td>
                <td><strong>${esc(d.tipo_documento)}</strong></td>
                <td style="text-align:center;width:54px;">
                  ${imgUrl ? `<button type="button" class="doc-img-btn" title="Ver documento escaneado" data-ver-doc-img="${esc(imgUrl)}" data-ver-doc-titulo="${esc(`${d.tipo_documento} · ${d.numero_poliza_o_doc || ''} (${unidadLbl})`)}">📷</button>` : '—'}
                </td>
                <td><code>${esc(d.numero_poliza_o_doc || '—')}</code></td>
                <td>
                  <div class="doc-exp-date">${esc(d.fecha_vencimiento)}</div>
                  <div class="doc-exp-badge ${diasClase}">${diasLabel}</div>
                </td>
                <td><span class="pill ${esc(d.estado_visual)}">${esc(d.estado_visual)}</span></td>
                <td>${esAdmin ? `<div class="btn-row" style="margin:0;gap:4px;">
                  <button type="button" class="btn sm" data-editar-doc="${d.id_documento}">Editar</button>
                  <button type="button" class="btn sm danger" data-borrar-doc="${d.id_documento}">Borrar</button>
                  <button type="button" class="btn sm green" data-renovar-doc="${d.id_documento}">+1 año</button>
                </div>` : 'Solo lectura'}</td>
              </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3 id="doc-form-title">Registrar Documento Legal</h3>
        <form id="form-doc">
          <input type="hidden" id="d-id" value="" />
          <div class="field">
            <label>Vehículo o Semirremolque</label>
            <select id="d-veh">
              <optgroup label="Cabezas Tractoras">
                ${vehiculos.map((v) => `<option value="veh:${v.id_vehiculo}">${esc(v.matricula)} — ${esc(v.marca)} ${esc(v.modelo || '')}</option>`).join('')}
              </optgroup>
              ${remolques.length > 0 ? `<optgroup label="Semirremolques">
                ${remolques.map((r) => `<option value="rem:${r.id_remolque}">${esc(r.matricula)} — ${esc(r.tipo_caja)} (${r.carga_max} t)</option>`).join('')}
              </optgroup>` : ''}
            </select>
          </div>
          <div class="field">
            <label>Tipo de documento</label>
            <select id="d-tipo">
              <option value="ITV">ITV</option>
              <option value="SEGURO">SEGURO</option>
              <option value="TARJETA_TRANSPORTE">TARJETA_TRANSPORTE</option>
              <option value="CAP">CAP</option>
              <option value="ADR">ADR</option>
              <option value="TACOGRAFO_CALIBRACION">TACOGRAFO_CALIBRACION</option>
            </select>
          </div>
          <div class="field">
            <label>Número de póliza / documento</label>
            <input id="d-num" value="DOC-2026-099" />
          </div>
          <div class="field">
            <label>Fecha de vencimiento</label>
            <input id="d-fecha" type="date" value="${isoDiasDesdeHoy(15)}" />
          </div>
          <div id="doc-feedback"></div>
          <div class="btn-row">
            <button type="submit" class="btn primary" id="d-submit-btn" ${esAdmin ? '' : 'disabled'}>Guardar Documento</button>
            <button type="button" class="btn sm hidden" id="d-cancel-btn">Cancelar edición</button>
          </div>
        </form>
      </div>
    </div>
  `;

  cont.querySelectorAll('[data-ver-doc-img]').forEach((b) => {
    b.addEventListener('click', () => {
      const url = b.dataset.verDocImg;
      const titulo = b.dataset.verDocTitulo || 'Documento';
      const modal = document.createElement('div');
      modal.className = 'doc-modal-backdrop';
      modal.innerHTML = `
        <div class="doc-modal-card">
          <div class="doc-modal-head">
            <strong>${esc(titulo)}</strong>
            <button type="button" class="btn sm danger" id="doc-modal-close">Cerrar ✕</button>
          </div>
          <div class="doc-modal-body">
            <img src="${esc(url)}" alt="${esc(titulo)}" />
          </div>
        </div>
      `;
      modal.addEventListener('click', (ev) => {
        if (ev.target === modal || ev.target.id === 'doc-modal-close') modal.remove();
      });
      document.body.appendChild(modal);
    });
  });

  cont.querySelectorAll('[data-doc-filtro]').forEach((b) => {
    b.addEventListener('click', async () => {
      estadoDocFiltro = b.dataset.docFiltro;
      await renderVistaDocumentos(cont);
    });
  });

  cont.querySelectorAll('[data-renovar-doc]').forEach((b) => {
    b.addEventListener('click', async () => {
      await renovarDocumento(db, Number(b.dataset.renovarDoc), isoDiasDesdeHoy(365));
      await renderVistaDocumentos(cont);
    });
  });

  cont.querySelectorAll('[data-editar-doc]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = Number(b.dataset.editarDoc);
      const doc = vista.documentosVisibles.find((x) => Number(x.id_documento) === id);
      if (!doc) return;
      document.getElementById('d-id').value = String(doc.id_documento);
      document.getElementById('d-veh').value = doc.id_remolque ? `rem:${doc.id_remolque}` : `veh:${doc.id_vehiculo}`;
      document.getElementById('d-tipo').value = doc.tipo_documento;
      document.getElementById('d-num').value = doc.numero_poliza_o_doc || '';
      document.getElementById('d-fecha').value = String(doc.fecha_vencimiento || '').slice(0, 10);
      document.getElementById('doc-form-title').textContent = `Editar Documento #${doc.id_documento}`;
      document.getElementById('d-submit-btn').textContent = 'Guardar Cambios';
      document.getElementById('d-cancel-btn').classList.remove('hidden');
      document.getElementById('doc-feedback').innerHTML = '';
    });
  });

  cont.querySelectorAll('[data-borrar-doc]').forEach((b) => {
    b.addEventListener('click', async () => {
      const id = Number(b.dataset.borrarDoc);
      if (!window.confirm(`¿Seguro que deseas borrar el documento #${id}?`)) return;
      const doc = vista.documentosVisibles.find((x) => Number(x.id_documento) === id);
      await db.ejecutar(`DELETE FROM documento WHERE id_documento = ${id};`);
      await registrarIncidenciaAuditoria(
        db,
        {
          tipo_incidencia: 'TALLER_DOCS',
          entidad: 'documento',
          accion: 'DELETE',
          id_registro: id,
          resultado: 'EXITO',
          motivo: `Documento #${id} (${doc?.tipo_documento || ''}) eliminado`,
          ip_publica: ipPublicaCliente,
          datos_introducidos: doc ? { tipo_documento: doc.tipo_documento, numero: doc.numero_poliza_o_doc, fecha_vencimiento: doc.fecha_vencimiento } : { id_documento: id },
        },
        sesionActual
      );
      await renderVistaDocumentos(cont);
    });
  });

  const cancelBtn = document.getElementById('d-cancel-btn');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      document.getElementById('d-id').value = '';
      document.getElementById('doc-form-title').textContent = 'Registrar Documento Legal';
      document.getElementById('d-submit-btn').textContent = 'Guardar Documento';
      cancelBtn.classList.add('hidden');
      document.getElementById('doc-feedback').innerHTML = '';
    });
  }

  document.getElementById('form-doc').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const idEdit = document.getElementById('d-id').value;
    const fechaInput = document.getElementById('d-fecha');
    const resFecha = ajustarFechaValida(fechaInput.value);
    if (!resFecha.valido) {
      document.getElementById('doc-feedback').innerHTML = `<div class="alert err">${esc(resFecha.error)}</div>`;
      return;
    }
    if (resFecha.ajustada) fechaInput.value = resFecha.normalizado;
    const rawTarget = String(document.getElementById('d-veh').value || '');
    const esRemolque = rawTarget.startsWith('rem:');
    const targetId = Number(rawTarget.replace(/^(veh|rem):/, ''));
    const payload = {
      id_vehiculo: esRemolque ? null : targetId,
      id_remolque: esRemolque ? targetId : null,
      tipo_documento: document.getElementById('d-tipo').value,
      numero_poliza_o_doc: document.getElementById('d-num').value,
      fecha_vencimiento: resFecha.normalizado,
    };
    const sqlEsc = (v) => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
    try {
      if (idEdit) {
        await db.ejecutar(
          `UPDATE documento SET id_vehiculo = ${payload.id_vehiculo ?? 'NULL'}, id_remolque = ${payload.id_remolque ?? 'NULL'}, tipo_documento = ${sqlEsc(payload.tipo_documento)}, numero_poliza_o_doc = ${sqlEsc(payload.numero_poliza_o_doc)}, fecha_vencimiento = ${sqlEsc(payload.fecha_vencimiento)} WHERE id_documento = ${Number(idEdit)};`
        );
        await registrarIncidenciaAuditoria(
          db,
          {
            tipo_incidencia: 'TALLER_DOCS',
            entidad: 'documento',
            accion: 'UPDATE',
            id_registro: Number(idEdit),
            resultado: 'EXITO',
            motivo: `Documento #${idEdit} actualizado`,
            ip_publica: ipPublicaCliente,
            datos_introducidos: payload,
          },
          sesionActual
        );
      } else {
        await crearDocumentoAuditado(db, sesionActual, payload);
      }
      await renderVistaDocumentos(cont);
    } catch (err) {
      document.getElementById('doc-feedback').innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
    }
  });
}

// =====================================================================
// VISTA 6: MANTENIMIENTO PREVENTIVO Y ÓRDENES DE TALLER (SPRINT 3)
// =====================================================================
async function renderVistaTaller(cont) {
  const [ordenes, vehiculos, alertasFlota, rutas] = await Promise.all([
    listarMantenimientos(db),
    listarVehiculos(db),
    evaluarAlertasFlota(db),
    listarRutas(db),
  ]);
  const esAdmin = sesionActual.rol === 'ROL_ADMIN';
  const v1 = vehiculos[0];
  const resumenCostes = v1 ? await resumirCostesTallerVehiculo(db, v1.id_vehiculo) : null;

  cont.innerHTML = `
    <div class="grid-60-40">
      <div class="card">
        <h3>
          <span>Órdenes de Mantenimiento y Taller</span>
          ${rutas[0] ? `<button type="button" class="btn sm amber" id="btn-sim-ruta-km">Completar ruta #${rutas[0].id_ruta} (+${Math.round(rutas[0].distancia_km)} km)</button>` : ''}
        </h3>
        <div id="taller-feedback"></div>
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>ID</th><th>Vehículo</th><th>Descripción</th><th>Umbral</th><th>Estado</th><th>Acciones</th></tr></thead>
            <tbody>
              ${ordenes
                .map((m) => {
                  const v = vehiculos.find((x) => x.id_vehiculo === m.id_vehiculo);
                  return `<tr>
                    <td>#${m.id_mantenimiento}</td>
                    <td><code>${esc(v ? v.matricula : m.id_vehiculo)}</code> (${v ? Number(v.km_actuales).toLocaleString('es-ES') : 0} km)</td>
                    <td>${esc(m.descripcion)}</td>
                    <td>${m.km_programado ? `${Number(m.km_programado).toLocaleString('es-ES')} km` : esc(m.fecha_programada || '—')}</td>
                    <td><span class="pill ${esc(m.estado)}">${esc(m.estado)}</span></td>
                    <td>
                      ${
                        esAdmin && m.estado === 'PROGRAMADO'
                          ? `<button type="button" class="btn sm amber" data-taller-in="${m.id_mantenimiento}">Ingresar Taller</button>`
                          : esAdmin && m.estado === 'EN_TALLER'
                            ? `<button type="button" class="btn sm green" data-taller-close="${m.id_mantenimiento}" data-taller-km="${(v?.km_actuales || 0) + 50}">Cerrar + IVA</button>`
                            : m.estado === 'COMPLETADO'
                              ? `<strong>${Number(m.coste || 0).toFixed(2)} €</strong>`
                              : '—'
                      }
                    </td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3>Alertas Preventivas Activas (${alertasFlota.totalAlertas})</h3>
        ${
          alertasFlota.alertas.length === 0
            ? '<div class="alert ok">Toda la flota está al día sin mantenimientos urgentes.</div>'
            : alertasFlota.alertas
                .map(
                  (a) => `<div class="alert ${a.nivel === 'VENCIDO' ? 'err' : 'warn'}">
                <span class="pill ${esc(a.nivel)}">${esc(a.nivel)}</span>
                <strong>${esc(a.vehiculo_matricula || `Vehículo #${a.id_vehiculo}`)}</strong> — ${esc(a.mensaje || a.descripcion || 'Revisión preventiva')}
                ${a.km_restantes != null ? ` (restan <strong>${Math.round(a.km_restantes)} km</strong>)` : ''}
              </div>`
                )
                .join('')
        }

        <h3 style="margin-top:14px;">Programar Nueva Orden</h3>
        <form id="form-taller">
          <div class="form-grid">
            <div class="field">
              <label>Vehículo</label>
              <select id="t-veh">${vehiculos.map((v) => `<option value="${v.id_vehiculo}">${esc(v.matricula)}</option>`).join('')}</select>
            </div>
            <div class="field">
              <label>Tipo</label>
              <select id="t-tipo">
                <option value="PREVENTIVO">PREVENTIVO</option>
                <option value="FRENOS">FRENOS</option>
                <option value="NEUMATICOS">NEUMATICOS</option>
                <option value="ACEITE_FILTROS">ACEITE_FILTROS</option>
                <option value="CORRECTIVO">CORRECTIVO</option>
              </select>
            </div>
            <div class="field full">
              <label>Descripción</label>
              <input id="t-desc" value="Revisión preventiva sistema AdBlue y neumáticos" />
            </div>
            <div class="field">
              <label>Km programado</label>
              <input id="t-km" type="number" value="155000" />
            </div>
            <div class="field">
              <label>Fecha programada</label>
              <input id="t-fecha" type="date" value="${isoDiasDesdeHoy(30)}" />
            </div>
          </div>
          <div class="btn-row">
            <button type="submit" class="btn primary" ${esAdmin ? '' : 'disabled'}>Crear Orden Preventiva</button>
          </div>
        </form>
        ${resumenCostes ? `<div class="alert" style="margin-top:10px;">Coste acumulado ${esc(v1.matricula)}: <strong>${Number(resumenCostes.costeTotal || 0).toFixed(2)} €</strong> (${resumenCostes.ordenesCompletadas || 0} órdenes cerradas).</div>` : ''}
      </div>
    </div>
  `;

  const btnSim = document.getElementById('btn-sim-ruta-km');
  if (btnSim && rutas[0]) {
    btnSim.addEventListener('click', async () => {
      try {
        const res = await procesarRutaCompletadaYNotificarMantenimiento(db, rutas[0].id_ruta, { sesion: sesionActual });
        document.getElementById('taller-feedback').innerHTML = `<div class="alert ok">Odómetro actualizado a <strong>${res.kmNuevo} km</strong>. Alertas detectadas: <strong>${res.totalNotificaciones}</strong>.</div>`;
        await renderVistaTaller(cont);
      } catch (err) {
        document.getElementById('taller-feedback').innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
      }
    });
  }

  cont.querySelectorAll('[data-taller-in]').forEach((b) => {
    b.addEventListener('click', async () => {
      await actualizarMantenimientoAuditado(db, sesionActual, Number(b.dataset.tallerIn), { estado: 'EN_TALLER' });
      await renderVistaTaller(cont);
    });
  });

  cont.querySelectorAll('[data-taller-close]').forEach((b) => {
    b.addEventListener('click', async () => {
      const kmNuevo = Number(b.dataset.tallerKm);
      await cerrarOrdenTallerAuditado(db, sesionActual, Number(b.dataset.tallerClose), {
        mano_obra: 180,
        iva_porcentaje: 21,
        piezas: [
          { nombre: 'Filtro aceite motor', cantidad: 1, precio_unitario: 48 },
          { nombre: 'Aceite sintético 10W40 (20L)', cantidad: 2, precio_unitario: 95 },
        ],
        km_ejecucion: kmNuevo,
        proximo_km: kmNuevo + 30000,
        restaurar_vehiculo_activo: true,
        programar_siguiente: true,
      });
      await renderVistaTaller(cont);
    });
  });

  document.getElementById('form-taller').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const tFechaEl = document.getElementById('t-fecha');
    const resFechaT = tFechaEl?.value ? ajustarFechaValida(tFechaEl.value) : { valido: true, normalizado: null };
    if (tFechaEl?.value && resFechaT.valido && resFechaT.ajustada) {
      tFechaEl.value = resFechaT.normalizado;
    }
    await crearMantenimientoAuditado(db, sesionActual, {
      id_vehiculo: Number(document.getElementById('t-veh').value),
      tipo: document.getElementById('t-tipo').value,
      descripcion: document.getElementById('t-desc').value,
      km_programado: Number(document.getElementById('t-km').value),
      fecha_programada: resFechaT.normalizado || tFechaEl.value,
    });
    await renderVistaTaller(cont);
  });
}

// =====================================================================
// VISTA 7: ORGANIZACIÓN (CIF AEAT) Y USUARIOS (DNI/NIE + EMAIL) (SPRINT 1 ADMIN)
// =====================================================================
async function renderVistaAdmin(cont) {
  const [org, usuarios, permisos] = await Promise.all([
    obtenerOrganizacionActiva(db),
    listarUsuarios(db),
    listarTodosPermisos(db),
  ]);
  const cabecera = org ? construirCabeceraInforme(org) : null;

  cont.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <h3><span>Datos de la Empresa</span><span class="pill VERDE">Administración</span></h3>
        <form id="form-org" novalidate>
          <div class="form-grid">
            <div class="field">
              <label for="org-cif">CIF / DNI / NIE</label>
              <input id="org-cif" value="${esc(org?.cif || 'B12345674')}" />
              <span id="org-cif-hint" class="field-hint ok">✓ Identificación fiscal verificada</span>
            </div>
            <div class="field">
              <label for="org-email">Correo corporativo</label>
              <input id="org-email" value="${esc(org?.email || 'contacto@ticktocktrucks.es')}" />
              <span id="org-email-hint" class="field-hint info">Debe incluir @ y extensión válida (.es, .com...)</span>
            </div>
            <div class="field full">
              <label for="org-razon">Razón social</label>
              <input id="org-razon" value="${esc(org?.razon_social || '')}" />
            </div>
            <div class="field">
              <label for="org-ciudad">Ciudad</label>
              <input id="org-ciudad" value="${esc(org?.ciudad || '')}" />
            </div>
            <div class="field">
              <label for="org-tel">Teléfono</label>
              <input id="org-tel" value="${esc(org?.telefono || '')}" />
            </div>
          </div>
          <div id="org-feedback"></div>
          <div class="btn-row">
            <button type="submit" class="btn primary">Guardar Datos Fiscales</button>
          </div>
        </form>

        ${
          cabecera
            ? `<div class="corp-preview">
            <h4>${esc(cabecera.empresa.razon_social)}</h4>
            <p><strong>CIF/NIF:</strong> ${esc(cabecera.empresa.cif)} · ${esc(cabecera.empresa.direccion_completa)}</p>
            <p>${esc(cabecera.empresa.contacto)}</p>
          </div>`
            : ''
        }
      </div>

      <div class="card">
        <h3><span>Alta de Usuario</span><span class="pill INFO">Acceso verificado</span></h3>
        <form id="form-user" novalidate>
          <div class="form-grid">
            <div class="field">
              <label for="u-dni">DNI / NIE</label>
              <input id="u-dni" placeholder="Ej. 12345678Z o X1234567L" />
              <span id="u-dni-hint" class="field-hint info">Documento nacional de identidad válido.</span>
            </div>
            <div class="field">
              <label for="u-email">Correo electrónico</label>
              <input id="u-email" placeholder="nuevo@empresa.es" />
              <span id="u-email-hint" class="field-hint info">Correo corporativo con dominio válido.</span>
            </div>
            <div class="field">
              <label for="u-user">Usuario</label>
              <input id="u-user" placeholder="operador_2" />
            </div>
            <div class="field">
              <label for="u-nombre">Nombre completo</label>
              <input id="u-nombre" placeholder="Elena Ruiz" />
            </div>
            <div class="field">
              <label for="u-pass">Contraseña (mín. 8: Mayús, minús, núm, especial)</label>
              <input id="u-pass" type="password" value="Clave3T2026!" />
              <span id="u-pass-hint" class="field-hint info">Mín. 8 caracteres, mayúscula, minúscula, número y especial.</span>
            </div>
            <div class="field">
              <label for="u-rol">Perfil de acceso</label>
              <select id="u-rol">
                <option value="ROL_CONDUCTOR">Conductor</option>
                <option value="ROL_ADMIN">Administrador</option>
              </select>
            </div>
          </div>
          <div id="user-feedback"></div>
          <div class="btn-row">
            <button type="submit" class="btn primary">Crear Usuario</button>
          </div>
        </form>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h3>Usuarios Registrados (${usuarios.length})</h3>
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Usuario</th><th>Email</th><th>Perfil</th><th>Estado</th><th>Acción</th></tr></thead>
            <tbody>
              ${usuarios
                .map(
                  (u) => `<tr>
                <td><strong>${esc(u.username)}</strong></td>
                <td>${esc(u.email)}</td>
                <td>${u.rol === 'ROL_ADMIN' ? 'Administrador' : 'Conductor'}</td>
                <td><span class="pill ${u.activo ? 'ACTIVO' : 'INACTIVO'}">${u.activo ? 'ACTIVO' : 'BAJA'}</span></td>
                <td>${u.activo && u.id_usuario !== sesionActual.id_usuario ? `<button type="button" class="btn sm danger" data-baja-u="${u.id_usuario}">Desactivar</button>` : '—'}</td>
              </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3>Permisos por Perfil (${permisos.length} reglas)</h3>
        <div class="table-wrap" style="max-height:220px;overflow-y:auto;">
          <table class="tbl">
            <thead><tr><th>Rol</th><th>Módulo</th><th>C</th><th>R</th><th>U</th><th>D</th></tr></thead>
            <tbody>
              ${permisos
                .map(
                  (p) => `<tr>
                <td>${esc(p.rol)}</td>
                <td><code>${esc(p.modulo)}</code></td>
                <td>${p.puede_crear ? '✓' : '—'}</td>
                <td>${p.puede_leer ? '✓' : '—'}</td>
                <td>${p.puede_actualizar ? '✓' : '—'}</td>
                <td>${p.puede_eliminar ? '✓' : '—'}</td>
              </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  // Validación live CIF/DNI/NIE
  const orgCif = document.getElementById('org-cif');
  const orgCifHint = document.getElementById('org-cif-hint');
  orgCif.addEventListener('input', () => {
    const r = validarDniNieCif(orgCif.value);
    orgCif.className = r.valido ? 'is-valid' : 'is-invalid';
    orgCifHint.className = r.valido ? 'field-hint ok' : 'field-hint err';
    orgCifHint.textContent = r.valido ? `✓ ${r.tipo} válido: ${r.normalizado}` : `✕ ${r.error}`;
  });
  cont.querySelectorAll('[data-cif-demo]').forEach((b) => {
    b.addEventListener('click', () => {
      orgCif.value = b.dataset.cifDemo;
      orgCif.dispatchEvent(new Event('input'));
    });
  });

  const orgEmail = document.getElementById('org-email');
  const orgEmailHint = document.getElementById('org-email-hint');
  orgEmail.addEventListener('input', () => {
    const r = validarEmailEstricto(orgEmail.value);
    orgEmail.className = r.valido ? 'is-valid' : 'is-invalid';
    orgEmailHint.className = r.valido ? 'field-hint ok' : 'field-hint err';
    orgEmailHint.textContent = r.valido ? `✓ Email válido (.${r.tld})` : `✕ ${r.error}`;
  });

  const uDni = document.getElementById('u-dni');
  const uDniHint = document.getElementById('u-dni-hint');
  uDni.addEventListener('input', () => {
    const r = validarDniNieCif(uDni.value, { tiposPermitidos: ['DNI', 'NIE'] });
    uDni.className = r.valido ? 'is-valid' : 'is-invalid';
    uDniHint.className = r.valido ? 'field-hint ok' : 'field-hint err';
    uDniHint.textContent = r.valido ? `✓ ${r.tipo} válido (${r.normalizado})` : `✕ ${r.error}`;
  });

  const uEmail = document.getElementById('u-email');
  const uEmailHint = document.getElementById('u-email-hint');
  uEmail.addEventListener('input', () => {
    const r = validarEmailEstricto(uEmail.value);
    uEmail.className = r.valido ? 'is-valid' : 'is-invalid';
    uEmailHint.className = r.valido ? 'field-hint ok' : 'field-hint err';
    uEmailHint.textContent = r.valido ? `✓ Email válido (.${r.tld})` : `✕ ${r.error}`;
  });

  const uPass = document.getElementById('u-pass');
  const uPassHint = document.getElementById('u-pass-hint');
  if (uPass && uPassHint) {
    uPass.addEventListener('input', () => {
      const r = validarPasswordSegura(uPass.value);
      uPass.className = r.valido ? 'is-valid' : 'is-invalid';
      uPassHint.className = r.valido ? 'field-hint ok' : 'field-hint err';
      uPassHint.textContent = r.valido
        ? '✓ Contraseña segura (≥8 chars, Mayús, minús, número y especial)'
        : `✕ ${r.error}`;
    });
  }

  document.getElementById('form-org').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fb = document.getElementById('org-feedback');
    const payloadOrg = {
      cif: orgCif.value,
      razon_social: document.getElementById('org-razon').value,
      ciudad: document.getElementById('org-ciudad').value,
      telefono: document.getElementById('org-tel').value,
      email: orgEmail.value,
    };
    try {
      await actualizarOrganizacionAuditada(
        db,
        sesionActual,
        org.id_organizacion,
        payloadOrg,
        { validacionEstricta: true }
      );
      fb.innerHTML = '<div class="alert ok">Organización actualizada y auditada con CIF AEAT verificado.</div>';
      await renderVistaAdmin(cont);
    } catch (err) {
      const esEmailErr = /correo|email|@|extensi/i.test(err.message);
      await registrarIncidenciaAuditoria(
        db,
        {
          tipo_incidencia: esEmailErr ? 'EMAIL_ERRONEO' : 'CIF_ERRONEO',
          entidad: 'organizacion',
          accion: 'UPDATE',
          id_registro: org.id_organizacion,
          resultado: 'ERROR',
          motivo: err.message,
          ip_publica: ipPublicaCliente,
          datos_introducidos: payloadOrg,
        },
        sesionActual
      );
      fb.innerHTML = `<div class="alert err"><strong>Operación rechazada:</strong> ${esc(err.message)}</div>`;
    }
  });

  document.getElementById('form-user').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fb = document.getElementById('user-feedback');
    const payloadUser = {
      username: document.getElementById('u-user').value,
      nombre: document.getElementById('u-nombre').value,
      email: uEmail.value,
      rol: document.getElementById('u-rol').value,
      dni: uDni.value,
    };
    try {
      const creado = await crearUsuario(
        db,
        {
          ...payloadUser,
          password: document.getElementById('u-pass').value,
        },
        { validacionEstricta: true }
      );
      await registrarIncidenciaAuditoria(
        db,
        {
          tipo_incidencia: 'ALTA_USUARIO',
          entidad: 'usuario',
          accion: 'INSERT',
          id_registro: creado.id_usuario,
          resultado: 'EXITO',
          motivo: `Usuario ${creado.username} registrado con DNI y email verificados`,
          ip_publica: ipPublicaCliente,
          datos_introducidos: payloadUser,
        },
        sesionActual
      );
      fb.innerHTML = `<div class="alert ok">Usuario <strong>${esc(creado.username)}</strong> creado con DNI y email verificados.</div>`;
      await renderVistaAdmin(cont);
    } catch (err) {
      const esDniErr = /dni|nie|letra de control|documento/i.test(err.message);
      const esEmailErr = /correo|email|@|extensi/i.test(err.message);
      const esPassErr = /contraseña|insegura|carácter especial|mayúscula/i.test(err.message);
      await registrarIncidenciaAuditoria(
        db,
        {
          tipo_incidencia: esDniErr ? 'DNI_NIE_ERRONEO' : esEmailErr ? 'EMAIL_ERRONEO' : esPassErr ? 'PASSWORD_ERRONEA' : 'ALTA_USUARIO',
          entidad: 'usuario',
          accion: 'INSERT',
          resultado: 'ERROR',
          motivo: err.message,
          ip_publica: ipPublicaCliente,
          datos_introducidos: payloadUser,
        },
        sesionActual
      );
      fb.innerHTML = `<div class="alert err"><strong>Operación rechazada:</strong> ${esc(err.message)}</div>`;
    }
  });

  cont.querySelectorAll('[data-baja-u]').forEach((b) => {
    b.addEventListener('click', async () => {
      await bajaLogicaUsuario(db, Number(b.dataset.bajaU));
      await renderVistaAdmin(cont);
    });
  });
}

// =====================================================================
// UTILIDADES OPCIÓN 1 Y OPCIÓN 2 (FILTROS OSM, AUTOCOMPLETADO CP,
// MODAL QR / TICKETS, CENTRO DE ALERTAS UNIFICADO Y MODO CABINA)
// =====================================================================

function estacionEs24h(est) {
  const h = String(est?.horario || '');
  return /24\s*h|24\/7|00:00\s*-\s*24:00|l-d:\s*24/i.test(h);
}

/**
 * Evalúa si una estación de servicio con horario MITECO / OSM (ej. "L-D: 06:00-22:00",
 * "L-V: 24H; S-D: 07:00-22:00", "24/7", "Mo-Fr 07:00-21:00") estará abierta en `fechaDate`.
 */
function estaAbiertaEnFecha(horarioRaw, fechaDate) {
  const txt = String(horarioRaw || '').trim();
  if (!txt || !(fechaDate instanceof Date) || Number.isNaN(fechaDate.getTime())) return null;
  if (/^\s*(24\s*\/?\s*7|l\s*-\s*d\s*:?\s*24\s*h?|00:00\s*-\s*24:00|24\s*h)\s*$/i.test(txt)) {
    return true;
  }

  // Día de la semana: L=1, M=2, X=3, J=4, V=5, S=6, D=7
  const dowJs = fechaDate.getDay(); // 0=Dom .. 6=Sab
  const dow = dowJs === 0 ? 7 : dowJs;
  const minDia = fechaDate.getHours() * 60 + fechaDate.getMinutes();

  const mapDia = {
    l: 1, lu: 1, lun: 1, mo: 1, mon: 1,
    m: 2, ma: 2, mar: 2, tu: 2, tue: 2,
    x: 3, mi: 3, mie: 3, we: 3, wed: 3,
    j: 4, ju: 4, jue: 4, th: 4, thu: 4,
    v: 5, vi: 5, vie: 5, fr: 5, fri: 5,
    s: 6, sa: 6, sab: 6,
    d: 7, do: 7, dom: 7, su: 7, sun: 7,
  };

  const diaEnEspecificacion = (spec) => {
    const limpio = spec.toLowerCase().replace(/[^a-z,-]/g, '');
    if (!limpio) return true;
    const partes = limpio.split(',').filter(Boolean);
    for (const p of partes) {
      if (p.includes('-')) {
        const [a, b] = p.split('-');
        const da = mapDia[a];
        const db = mapDia[b];
        if (!da || !db) continue;
        if (da <= db ? dow >= da && dow <= db : dow >= da || dow <= db) return true;
      } else if (mapDia[p] === dow) {
        return true;
      }
    }
    return false;
  };

  const segmentos = txt.split(';').map((s) => s.trim()).filter(Boolean);
  let evaluado = false;

  for (const seg of segmentos) {
    // Extraer prefijo de días si existe (ej. "L-V:", "S-D:", "L-S", "Mo-Fr")
    const mPref = /^([a-zA-Z,\-\s]+?)(?::|\s+(?=\d{1,2}:\d{2}|24))/i.exec(seg);
    const diasSpec = mPref ? mPref[1].trim() : '';
    const horasSpec = mPref ? seg.slice(mPref[0].length).trim() : seg;

    if (diasSpec && !diaEnEspecificacion(diasSpec)) continue;
    evaluado = true;

    if (/24\s*h|24\/7|00:00\s*-\s*24:00/i.test(horasSpec)) return true;
    if (/cerrad|off|closed/i.test(horasSpec)) return false;

    const rangos = [...horasSpec.matchAll(/(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/g)];
    for (const m of rangos) {
      const ini = Number(m[1]) * 60 + Number(m[2]);
      let fin = Number(m[3]) * 60 + Number(m[4]);
      if (fin === 0 && ini === 0) return true;
      if (fin === 0) fin = 24 * 60;
      if (fin >= ini) {
        if (minDia >= ini && minDia <= fin) return true;
      } else {
        // Horario nocturno que cruza medianoche (ej. 22:00-06:00)
        if (minDia >= ini || minDia <= fin) return true;
      }
    }
  }

  return evaluado ? false : null;
}

/**
 * Calcula para cada estación del corredor su hora estimada de paso (`eta_paso_iso`)
 * contando la hora real de salida de la ruta y las pausas obligatorias de tacógrafo,
 * y determina si estará abierta al pasar (`abierta_al_pasar`).
 */
function enriquecerEtasEstacionesEnRuta(estaciones = [], analisis = null, longitudPoliKm = 0) {
  if (!Array.isArray(estaciones) || estaciones.length === 0) return;
  const salidaIso = analisis?.fechaSalida || analisis?.hitos?.[0]?.eta_estimada || new Date().toISOString();
  const salidaMs = new Date(salidaIso).getTime();
  const durSeg = Math.max(0, Number(analisis?.osrm?.duracion_segundos || analisis?.tortuosity?.duracion_segundos || 0));
  const distKm = Math.max(1, Number(longitudPoliKm || analisis?.osrm?.distancia_km || analisis?.tortuosity?.distancia_km || 1));

  const plan =
    durSeg > 0
      ? planificarTacografoRuta({
          duracionConduccionSegundos: durSeg,
          fechaSalida: salidaIso,
          hitos: analisis?.hitos || [],
        })
      : null;

  for (const est of estaciones) {
    const kmE = Math.max(0, Math.min(distKm, Number(est.km_ruta_aprox || 0)));
    const segCond = durSeg > 0 ? Math.round((kmE / distKm) * durSeg) : 0;
    const etaIso = calcularInstanteConTacografo(plan, segCond, salidaMs);
    est.eta_paso_iso = etaIso;
    const estHorario = estaAbiertaEnFecha(est.horario, new Date(etaIso));
    est.abierta_al_pasar = estHorario !== null ? estHorario : estacionEs24h(est) ? true : null;
  }
}

/**
 * Filtra estaciones YA seleccionadas dentro del corredor vial real OSRM
 * por disponibilidad (abiertas ahora / abierta al pasar / 24h) y servicios OSM.
 */
function filtrarEstacionesPorServicios(estaciones = [], filtros = {}) {
  return (estaciones || []).filter((est) => {
    if (filtros.abiertasAhora) {
      const abierta = est.abierta_ahora === true || estacionEs24h(est);
      if (!abierta) return false;
    }
    if (filtros.abiertaAlPasar) {
      if (est.abierta_al_pasar !== true) return false;
    }
    if (filtros.solo24h && !estacionEs24h(est)) return false;
    const srv = est.servicios || {};
    if (filtros.toilets && !srv.toilets) return false;
    if (filtros.cafe && !srv.cafe) return false;
    if (filtros.shop && !srv.shop) return false;
    if (filtros.carWash && !srv.carWash) return false;
    if (filtros.air && !srv.air) return false;
    return true;
  });
}

function vincularAutocompletadoCP(inputId, onSelect) {
  const inp = document.getElementById(inputId);
  const list = document.getElementById(`ac-${inputId}`);
  if (!inp || !list) return;

  let idxSel = -1;
  let resultadosActuales = [];

  const cerrar = () => {
    list.classList.add('hidden');
    idxSel = -1;
  };

  const renderLista = (q) => {
    resultadosActuales = buscadorCP.buscar(q, 8);
    if (!resultadosActuales.length) {
      cerrar();
      return;
    }
    list.innerHTML = resultadosActuales
      .map(
        (r, i) => `<div class="cp-ac-item ${i === idxSel ? 'active' : ''}" data-ac-idx="${i}">
          <span><strong>${esc(r.cp)}</strong> · ${esc(r.poblacion)}</span>
          <small>${esc(r.provincia || '')}</small>
        </div>`
      )
      .join('');
    list.classList.remove('hidden');
  };

  const elegir = (i) => {
    const r = resultadosActuales[i];
    if (!r) return;
    inp.value = `${r.cp} ${r.poblacion}`;
    cerrar();
    if (typeof onSelect === 'function') onSelect(r);
  };

  inp.addEventListener('input', () => {
    idxSel = -1;
    renderLista(inp.value);
  });
  inp.addEventListener('focus', () => renderLista(inp.value));
  inp.addEventListener('blur', () => setTimeout(cerrar, 160));
  inp.addEventListener('keydown', (e) => {
    if (list.classList.contains('hidden')) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      idxSel = (idxSel + 1) % resultadosActuales.length;
      renderLista(inp.value);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      idxSel = (idxSel - 1 + resultadosActuales.length) % resultadosActuales.length;
      renderLista(inp.value);
    } else if (e.key === 'Enter' && idxSel >= 0) {
      e.preventDefault();
      elegir(idxSel);
    } else if (e.key === 'Escape') {
      cerrar();
    }
  });

  list.addEventListener('mousedown', (e) => {
    const item = e.target.closest('[data-ac-idx]');
    if (!item) return;
    e.preventDefault();
    elegir(Number(item.dataset.acIdx));
  });
}

function cerrarModalApp() {
  const ov = document.getElementById('app-modal-overlay');
  if (!ov) return;
  ov.classList.add('hidden');
  ov.setAttribute('aria-hidden', 'true');
  ov.innerHTML = '';
}

function abrirModalApp(titulo, contenidoHtml) {
  const ov = document.getElementById('app-modal-overlay');
  if (!ov) return;
  ov.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h3>${esc(titulo)}</h3>
        <button type="button" class="hud-close" id="btn-modal-close" title="Cerrar">×</button>
      </div>
      <div class="modal-body">${contenidoHtml}</div>
    </div>
  `;
  ov.classList.remove('hidden');
  ov.setAttribute('aria-hidden', 'false');
  document.getElementById('btn-modal-close')?.addEventListener('click', cerrarModalApp);
  ov.onclick = (e) => {
    if (e.target === ov) cerrarModalApp();
  };
}

function abrirModalQrRuta(hitos, nombreRuta) {
  let platActual = 'GOOGLE_MAPS';
  const renderContenido = () => {
    const url = generarUrlPlataforma(platActual, hitos, nombreRuta);
    const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=6&data=${encodeURIComponent(url)}`;
    abrirModalApp(
      `Enviar ruta al móvil · ${nombreRuta}`,
      `
        <div class="tabs-inline" style="justify-content:center;">
          <button type="button" class="btn sm ${platActual === 'GOOGLE_MAPS' ? 'active-tab' : ''}" data-qr-plat="GOOGLE_MAPS">Google Maps</button>
          <button type="button" class="btn sm ${platActual === 'APPLE_MAPS' ? 'active-tab' : ''}" data-qr-plat="APPLE_MAPS">Apple Maps</button>
          <button type="button" class="btn sm ${platActual === 'WAZE' ? 'active-tab' : ''}" data-qr-plat="WAZE">Waze</button>
        </div>
        <div class="qr-box">
          <img src="${qrSrc}" alt="Código QR de navegación" />
        </div>
        <div style="font-size:11.5px;color:#94a3b8;text-align:center;margin-bottom:10px;">
          Escanea con la cámara del móvil del conductor para abrir la ruta directamente en <strong>${esc(PLATAFORMAS_NAVEGACION[platActual]?.etiqueta || platActual)}</strong>.
        </div>
        <div class="btn-row">
          <button type="button" class="btn sm" id="btn-qr-copiar" style="flex:1;">📋 Copiar enlace</button>
          <a class="btn sm primary" href="${esc(url)}" target="_blank" rel="noopener noreferrer" style="flex:1;text-align:center;text-decoration:none;">Abrir enlace</a>
        </div>
        <div id="qr-copy-fb" style="margin-top:6px;"></div>
      `
    );
    document.querySelectorAll('[data-qr-plat]').forEach((b) => {
      b.addEventListener('click', () => {
        platActual = b.dataset.qrPlat;
        renderContenido();
      });
    });
    document.getElementById('btn-qr-copiar')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(url);
        const fb = document.getElementById('qr-copy-fb');
        if (fb) fb.innerHTML = '<div class="alert ok" style="margin:0;">Enlace copiado al portapapeles.</div>';
      } catch {}
    });
  };
  renderContenido();
}

function comprimirImagenADataUrl(file, maxAncho = 900, calidad = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo de imagen.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagen no válido.'));
      img.onload = () => {
        const escala = img.width > maxAncho ? maxAncho / img.width : 1;
        const w = Math.max(1, Math.round(img.width * escala));
        const h = Math.max(1, Math.round(img.height * escala));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', calidad));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function actualizarCentroAlertas() {
  const badge = document.getElementById('alertas-badge-count');
  const panel = document.getElementById('centro-alertas-panel');
  if (!badge || !panel || !sesionActual) return;

  const alertas = [];
  try {
    // 1. Documentos caducados o próximos a caducar (ROJO / AMARILLO)
    const docs = await db.consultar(
      `SELECT d.tipo_documento, d.fecha_vencimiento, d.estado_semaforo, v.matricula
       FROM documento d
       LEFT JOIN vehiculo v ON v.id_vehiculo = d.id_vehiculo
       WHERE d.activo = 1 AND d.estado_semaforo IN ('ROJO', 'AMARILLO')
       ORDER BY d.fecha_vencimiento ASC LIMIT 8;`
    );
    for (const d of docs || []) {
      alertas.push({
        nivel: d.estado_semaforo === 'ROJO' ? 'ROJO' : 'AMARILLO',
        icono: d.estado_semaforo === 'ROJO' ? '🚨' : '📄',
        titulo: `${d.tipo_documento} · ${d.matricula || 'Flota'}`,
        detalle: `Vence el ${d.fecha_vencimiento} (${d.estado_semaforo})`,
        vista: 'documentos',
      });
    }

    // 2. Mantenimiento preventivo / taller
    const alertasTaller = await evaluarAlertasFlota(db);
    for (const a of (alertasTaller?.alertas || []).slice(0, 6)) {
      if (a.nivel === 'OK') continue;
      alertas.push({
        nivel: a.nivel === 'VENCIDO' ? 'ROJO' : a.nivel === 'URGENTE' ? 'NARANJA' : 'AMARILLO',
        icono: '🔧',
        titulo: `Taller · ${a.matricula || 'Vehículo'}`,
        detalle: a.mensaje || a.motivo || 'Revisión preventiva pendiente',
        vista: 'taller',
      });
    }

    // 3. Discrepancias de consumo L/100 km
    const disc = await auditarDiscrepanciasFlota(db);
    for (const r of (disc?.resultados || [])) {
      const n = r.evaluacion_global?.nivel;
      if (n === 'ALERTA_CRITICA' || n === 'AVISO_SOBRECONSUMO') {
        alertas.push({
          nivel: n === 'ALERTA_CRITICA' ? 'ROJO' : 'AMARILLO',
          icono: '⛽',
          titulo: `Consumo ${r.matricula} (${r.evaluacion_global.desviacion_pct >= 0 ? '+' : ''}${r.evaluacion_global.desviacion_pct}%)`,
          detalle: r.evaluacion_global.mensaje,
          vista: 'combustible',
        });
      }
    }

    // 4. Alertas meteorológicas activas en la ruta actual (ROJO / NARANJA primero, después AMARILLO)
    const climaAlertasOrden = [...(ultimoAnalisisRuta?.clima2h || [])]
      .filter((c) => ['ROJO', 'NARANJA', 'AMARILLO'].includes(c.nivel_alerta))
      .sort((a, b) => {
        const peso = { ROJO: 0, NARANJA: 1, AMARILLO: 2 };
        return (peso[a.nivel_alerta] ?? 9) - (peso[b.nivel_alerta] ?? 9);
      })
      .slice(0, 8);
    for (const c of climaAlertasOrden) {
      alertas.push({
        nivel: c.nivel_alerta,
        icono: c.nivel_alerta === 'ROJO' ? '🚨' : c.icono || '⚠️',
        titulo: `Clima en ruta (${c.etiquetaCorta || `${c.horas}h`}) · ${c.nivel_alerta}`,
        detalle: c.motivo_alerta || c.descripcion_alerta || 'Precaución meteorológica en tramo',
        vista: 'rutas',
      });
    }
  } catch {}

  if (alertas.length > 0) {
    badge.textContent = String(alertas.length);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }

  panel.innerHTML = `
    <div class="alerts-pop-head">
      <strong>🔔 Centro de Alertas (${alertas.length})</strong>
      <small style="color:#94a3b8;">Pulsa para ir al módulo</small>
    </div>
    ${
      alertas.length > 0
        ? alertas
            .map(
              (a) => `<div class="alert-pop-item ${esc(a.nivel)}" data-alert-vista="${esc(a.vista)}">
                <span style="font-size:16px;line-height:1.1;">${esc(a.icono)}</span>
                <div>
                  <strong>${esc(a.titulo)}</strong>
                  <small>${esc(a.detalle)}</small>
                </div>
              </div>`
            )
            .join('')
        : '<div class="alert ok" style="margin:0;">Sin alertas activas en flota, clima ni combustible.</div>'
    }
  `;

  panel.querySelectorAll('[data-alert-vista]').forEach((item) => {
    item.addEventListener('click', async () => {
      const target = item.dataset.alertVista;
      panel.classList.add('hidden');
      vistaActiva = target;
      try { localStorage.setItem(STORAGE_VISTA_KEY, vistaActiva); } catch {}
      renderSidebar();
      await renderVistaActual();
    });
  });
}

// =====================================================================
// VISTA OPCIÓN 2: MODO CABINA (ALTO CONTRASTE PARA CONDUCTOR)
// =====================================================================
async function renderVistaCabina(cont) {
  const [rutas, vehiculos] = await Promise.all([
    listarRutas(db),
    listarVehiculos(db, { soloActivos: true }),
  ]);

  if (!ultimoAnalisisRuta && rutas[0]) {
    const hitosInit = await listarHitosPorRuta(db, rutas[0].id_ruta);
    const tortInit = calcularTortuosityRuta(hitosInit);
    const osrmInit = await consultarRutaVialReal(hitosInit);
    const durInit = osrmInit?.duracion_segundos || tortInit?.duracion_segundos || 0;
    const paradasInit = calcularParadasTacografoEnMapa(hitosInit, osrmInit, durInit, rutas[0].fecha_salida);
    ultimoAnalisisRuta = {
      idRuta: rutas[0].id_ruta,
      nombreRuta: rutas[0].nombre_ruta,
      hitos: hitosInit,
      tortuosity: tortInit,
      osrm: osrmInit,
      paradasTacografo: paradasInit,
      clima2h: [],
      fechaSalida: rutas[0].fecha_salida || new Date().toISOString(),
    };
  }

  const analisis = ultimoAnalisisRuta;
  const hitos = analisis?.hitos || [];
  const nombreRuta = analisis?.nombreRuta || (hitos.length >= 2 ? `${hitos[0].poblacion} → ${hitos[hitos.length - 1].poblacion}` : 'Sin ruta activa');
  const distKm = analisis?.osrm?.distancia_km || analisis?.tortuosity?.distancia_km || 0;
  const veh = vehiculos.find((v) => Number(v.id_vehiculo) === Number(formRutaActual.idVehiculo)) || vehiculos[0];

  // Objetivo de cuenta atrás hasta próxima pausa de tacógrafo (4h 30m)
  const primeraPausa = analisis?.paradasTacografo?.[0] || null;
  const targetPausaMs = primeraPausa?.inicio_utc
    ? new Date(primeraPausa.inicio_utc).getTime()
    : Date.now() + 4.5 * 3600 * 1000;

  // Próxima alerta meteorológica o primer punto de clima
  const climas = analisis?.clima2h || [];
  const proxClima =
    climas.find((c) => ['ROJO', 'NARANJA', 'AMARILLO'].includes(c.nivel_alerta)) || climas[0] || null;

  // Gasolinera recomendada en ruta
  const optFuel = ultimoResultadoCombustibleRuta?.estacionOptima || null;

  cont.innerHTML = `
    <div class="cabina-shell">
      <div class="cabina-banner">
        <div>
          <h2>🚛 ${esc(nombreRuta)}</h2>
          <p>${veh ? `${esc(veh.matricula)} (${esc(veh.marca)})` : 'Vehículo asignado'} · ${distKm ? `${Number(distKm).toFixed(0)} km` : 'Calcula ruta'} · <span id="cabina-reloj">${esc(formatearHoraLocalYUtc(new Date().toISOString()))}</span></p>
        </div>
        <span class="pill VERDE" style="font-size:13px;padding:6px 12px;">MODO CABINA ACTIVO</span>
      </div>

      <div class="cabina-grid">
        <div class="cabina-card taco">
          <div class="cabina-card-lbl">⏸️ Próxima pausa obligatoria (4h 30m)</div>
          <div class="cabina-timer" id="cabina-taco-countdown">--:--:--</div>
          <div class="cabina-sub">${
            primeraPausa
              ? `<strong>${esc(primeraPausa.titulo)}</strong> · Km aprox. ${primeraPausa.kmAprox} km`
              : 'Reglamento CE 561/2006 · Descanso 45 min tras 4h 30m de conducción.'
          }</div>
        </div>

        <div class="cabina-card clima">
          <div class="cabina-card-lbl">🌦️ Próximo punto meteorológico</div>
          ${
            proxClima
              ? `<div class="cabina-val-xl">${esc(proxClima.icono || obtenerIconoClima(proxClima))} ${Number(proxClima.temperatura).toFixed(0)} °C · ${esc(proxClima.nivel_alerta)}</div>
                 <div class="cabina-sub">Tramo <strong>${proxClima.horas}h</strong> · Viento ${Number(proxClima.viento_kmh || 0).toFixed(0)} km/h · ${esc(proxClima.motivo_alerta || proxClima.descripcion_tiempo || 'Condiciones favorables')}</div>`
              : `<div class="cabina-val-xl">☀️ Sin alertas</div>
                 <div class="cabina-sub">Abre <strong>Rutas y Mapa</strong> para actualizar la predicción en corredor.</div>`
          }
        </div>

        <div class="cabina-card fuel">
          <div class="cabina-card-lbl">⛽ Gasolinera recomendada · ZentinelGas</div>
          ${
            optFuel
              ? `<div class="cabina-val-xl">${Number(optFuel.precio_gasoleo_a).toFixed(3)} €/L</div>
                 <div class="cabina-sub"><strong>${esc(optFuel.rotulo)}</strong> (${esc(optFuel.localidad || '')}) · Desvío ${Number(optFuel.desvio_km || 0).toFixed(1)} km · Neto <strong>${Number(optFuel.coste_neto).toFixed(2)} €</strong></div>`
              : `<div class="cabina-val-xl">Sin escanear</div>
                 <div class="cabina-sub">Pulsa «Buscar gasolinera óptima» en <strong>Rutas y Mapa</strong> para obtener la estación más económica del corredor.</div>`
          }
        </div>
      </div>

      <div class="cabina-actions">
        <button type="button" class="cabina-btn-xl gmaps" id="cab-btn-gmaps">🗺️ Google Maps</button>
        <button type="button" class="cabina-btn-xl waze" id="cab-btn-waze">🧭 Waze</button>
        <button type="button" class="cabina-btn-xl fuel" id="cab-btn-fuel">⛽ Registrar Repostaje</button>
        <button type="button" class="cabina-btn-xl exit" id="cab-btn-exit">↩️ Salir Modo Cabina</button>
      </div>
    </div>
  `;

  const actualizarRelojYCuentaAtras = () => {
    const relojEl = document.getElementById('cabina-reloj');
    if (relojEl) relojEl.textContent = formatearHoraLocalYUtc(new Date().toISOString());
    const cdEl = document.getElementById('cabina-taco-countdown');
    if (cdEl) {
      const remSeg = Math.max(0, Math.floor((targetPausaMs - Date.now()) / 1000));
      const hh = String(Math.floor(remSeg / 3600)).padStart(2, '0');
      const mm = String(Math.floor((remSeg % 3600) / 60)).padStart(2, '0');
      const ss = String(remSeg % 60).padStart(2, '0');
      cdEl.textContent = `${hh}:${mm}:${ss}`;
    }
  };
  actualizarRelojYCuentaAtras();
  intervaloCabinaId = setInterval(actualizarRelojYCuentaAtras, 1000);

  document.getElementById('cab-btn-gmaps')?.addEventListener('click', () => {
    if (hitos.length >= 2) {
      window.open(generarUrlPlataforma('GOOGLE_MAPS', hitos, nombreRuta), '_blank', 'noopener,noreferrer');
    }
  });
  document.getElementById('cab-btn-waze')?.addEventListener('click', () => {
    if (hitos.length >= 2) {
      window.open(generarUrlPlataforma('WAZE', hitos, nombreRuta), '_blank', 'noopener,noreferrer');
    }
  });
  document.getElementById('cab-btn-fuel')?.addEventListener('click', async () => {
    if (optFuel) {
      formRepostajePrefill = {
        id_estacion: optFuel.id_estacion || null,
        precio_litro: optFuel.precio_gasoleo_a,
        litros: parametrosCombustibleRuta.litros,
        id_ruta: analisis?.idRuta || null,
        id_vehiculo: veh?.id_vehiculo || null,
        estacion_rotulo: optFuel.rotulo,
      };
    }
    vistaActiva = 'combustible';
    renderSidebar();
    await renderVistaActual();
  });
  document.getElementById('cab-btn-exit')?.addEventListener('click', async () => {
    vistaActiva = vistaAntesDeCabina || 'rutas';
    renderSidebar();
    await renderVistaActual();
  });
}

// Arranque
document.addEventListener('DOMContentLoaded', () => {
  // Monitorización global de campos de fecha: ajusta automáticamente días fuera de rango (28/29/30/31)
  document.addEventListener(
    'change',
    (ev) => {
      const el = ev.target;
      if (el && el.tagName === 'INPUT' && el.type === 'date' && el.value) {
        const res = ajustarFechaValida(el.value);
        if (res.valido && res.ajustada) {
          el.value = res.normalizado;
        }
      }
    },
    true
  );

  setupLoginHandlers();
  bootstrapSistema();
});
