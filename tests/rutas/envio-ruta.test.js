import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  construirDeepLinkGoogleMaps,
  construirDeepLinkAppleMaps,
  construirDeepLinkWaze,
  generarContenidoGpx,
  generarUrlPlataforma,
} from '../../src/rutas/navegadores-externos.js';
import {
  registrarEnvioRuta,
  listarEnviosRuta,
  listarConductoresConEnvios,
} from '../../src/rutas/envio-ruta-crud.js';

function crearDbEnMemoriaMock() {
  const filas = [];
  let nextId = 1;
  return {
    async ejecutar(sql) {
      if (/CREATE TABLE/i.test(sql)) return;
      const match = sql.match(/VALUES\s*\(([\s\S]*)\)\s*;/i);
      if (match) {
        // Parser sencillo solo para los INSERT generados por envio-ruta-crud.js
        const raw = match[1].trim();
        const valores = [];
        let buf = '';
        let enComillas = false;
        for (let i = 0; i < raw.length; i++) {
          const ch = raw[i];
          if (ch === "'" && raw[i + 1] === "'") {
            buf += "'";
            i++;
          } else if (ch === "'") {
            enComillas = !enComillas;
          } else if (ch === ',' && !enComillas) {
            valores.push(buf.trim());
            buf = '';
          } else {
            buf += ch;
          }
        }
        valores.push(buf.trim());
        const limpiar = (v) => (v === 'NULL' ? null : v);
        filas.push({
          id_envio: nextId++,
          id_ruta: limpiar(valores[0]) != null ? Number(valores[0]) : null,
          nombre_ruta: limpiar(valores[1]),
          origen_texto: limpiar(valores[2]),
          destino_texto: limpiar(valores[3]),
          id_conductor: Number(valores[4]),
          nombre_conductor: limpiar(valores[5]),
          email_conductor: limpiar(valores[6]),
          id_vehiculo: limpiar(valores[7]) != null ? Number(valores[7]) : null,
          matricula_vehiculo: limpiar(valores[8]),
          plataforma: limpiar(valores[9]),
          url_enviada: limpiar(valores[10]),
          distancia_km: Number(valores[11]),
          duracion_segundos: Number(valores[12]),
          paradas_tacografo: Number(valores[13]),
          estado_ruta: limpiar(valores[14]),
          enviado_en_utc: limpiar(valores[15]),
        });
      }
    },
    async consultar(sql) {
      if (/ORDER BY id_envio DESC LIMIT 1/i.test(sql)) {
        return filas.length ? [filas[filas.length - 1]] : [];
      }
      if (/SELECT DISTINCT id_conductor/i.test(sql)) {
        const vistos = new Map();
        for (const f of filas) {
          if (!vistos.has(f.id_conductor)) {
            vistos.set(f.id_conductor, {
              id_conductor: f.id_conductor,
              nombre_conductor: f.nombre_conductor,
              email_conductor: f.email_conductor,
            });
          }
        }
        return Array.from(vistos.values()).sort((a, b) =>
          a.nombre_conductor.localeCompare(b.nombre_conductor)
        );
      }
      let out = [...filas];
      const condMatch = sql.match(/id_conductor\s*=\s*(\d+)/i);
      if (condMatch) {
        const id = Number(condMatch[1]);
        out = out.filter((f) => f.id_conductor === id);
      }
      const platMatch = sql.match(/plataforma\s*=\s*'([^']+)'/i);
      if (platMatch) {
        out = out.filter((f) => f.plataforma === platMatch[1]);
      }
      return out.sort((a, b) => b.id_envio - a.id_envio);
    },
  };
}

const hitosEjemplo = [
  { poblacion: 'Murcia (30001)', lat: 37.9922, lon: -1.1307 },
  { poblacion: 'Puerto de Somosierra', lat: 41.1325, lon: -3.5818 },
  { poblacion: 'Bilbao (48001)', lat: 43.263, lon: -2.935 },
];

describe('Envío de rutas a navegadores externos (deep links + GPX)', () => {
  it('genera deep link de Google Maps con origen, destino y paradas intermedias', () => {
    const url = construirDeepLinkGoogleMaps(hitosEjemplo);
    assert.ok(url.startsWith('https://www.google.com/maps/dir/?'));
    assert.ok(url.includes('origin=37.992200%2C-1.130700'));
    assert.ok(url.includes('destination=43.263000%2C-2.935000'));
    assert.ok(url.includes('waypoints=41.132500%2C-3.581800'));
    assert.ok(url.includes('travelmode=driving'));
  });

  it('genera deep link de Apple Maps con paradas encadenadas (+to:)', () => {
    const url = construirDeepLinkAppleMaps(hitosEjemplo);
    assert.ok(url.startsWith('https://maps.apple.com/?'));
    assert.ok(url.includes('daddr=41.132500,-3.581800+to:43.263000,-2.935000'));
    assert.ok(url.includes('dirflg=d'));
  });

  it('genera deep link de Waze hacia el destino final', () => {
    const url = construirDeepLinkWaze(hitosEjemplo);
    assert.equal(url, 'https://waze.com/ul?ll=43.263000%2C-2.935000&navigate=yes');
  });

  it('genera GPX 1.1 válido con waypoints, pausas de tacógrafo y trazado', () => {
    const gpx = generarContenidoGpx({
      nombreRuta: 'Murcia → Bilbao',
      hitos: hitosEjemplo,
      paradasTacografo: [
        { titulo: 'Pausa 45 min', lat: 41.0, lon: -3.5, kmAprox: 369, duracion: '0h 45m' },
      ],
      geometria: [
        [37.9922, -1.1307],
        [41.1325, -3.5818],
        [43.263, -2.935],
      ],
    });
    assert.ok(gpx.includes('<gpx version="1.1"'));
    assert.ok(gpx.includes('Murcia (30001)'));
    assert.ok(gpx.includes('Pausa 45 min'));
    assert.ok(gpx.includes('<trkpt lat="43.263000" lon="-2.935000"></trkpt>'));
    assert.equal(generarUrlPlataforma('GPX', hitosEjemplo, 'Murcia → Bilbao'), 'murcia-bilbao.gpx');
  });
});

describe('Registro de viajes por conductor con aislamiento por rol', () => {
  it('permite al admin ver todos los viajes y al conductor solo los suyos', async () => {
    const db = crearDbEnMemoriaMock();

    await registrarEnvioRuta(db, {
      id_ruta: 1,
      nombre_ruta: 'Murcia → Bilbao',
      id_conductor: 10,
      nombre_conductor: 'Ana López',
      email_conductor: 'ana@47giin.es',
      id_vehiculo: 5,
      matricula_vehiculo: '1234ABC',
      plataforma: 'GOOGLE_MAPS',
      url_enviada: 'https://www.google.com/maps/dir/?api=1',
      distancia_km: 788,
      duracion_segundos: 32000,
      paradas_tacografo: 2,
    });

    await registrarEnvioRuta(db, {
      id_ruta: 2,
      nombre_ruta: 'Madrid → Valencia',
      id_conductor: 20,
      nombre_conductor: 'Carlos Ruiz',
      email_conductor: 'carlos@47giin.es',
      id_vehiculo: 6,
      matricula_vehiculo: '5678DEF',
      plataforma: 'WAZE',
      url_enviada: 'https://waze.com/ul?ll=39.47,-0.37&navigate=yes',
      distancia_km: 356,
      duracion_segundos: 14500,
      paradas_tacografo: 0,
    });

    const sesionAdmin = { id_usuario: 1, rol: 'ROL_ADMIN' };
    const sesionAna = { id_usuario: 10, rol: 'ROL_CONDUCTOR' };
    const sesionCarlos = { id_usuario: 20, rol: 'ROL_CONDUCTOR' };

    const todosAdmin = await listarEnviosRuta(db, { sesion: sesionAdmin });
    assert.equal(todosAdmin.length, 2);

    const filtroAdminPlat = await listarEnviosRuta(db, {
      sesion: sesionAdmin,
      plataforma: 'WAZE',
    });
    assert.equal(filtroAdminPlat.length, 1);
    assert.equal(filtroAdminPlat[0].nombre_conductor, 'Carlos Ruiz');

    // Aislamiento estricto: aunque Ana intente pasar idConductor: 20, solo recibe los suyos
    const viajesAna = await listarEnviosRuta(db, { sesion: sesionAna, idConductor: 20 });
    assert.equal(viajesAna.length, 1);
    assert.equal(viajesAna[0].id_conductor, 10);

    const viajesCarlos = await listarEnviosRuta(db, { sesion: sesionCarlos });
    assert.equal(viajesCarlos.length, 1);
    assert.equal(viajesCarlos[0].id_conductor, 20);

    const conductores = await listarConductoresConEnvios(db);
    assert.equal(conductores.length, 2);
  });
});
