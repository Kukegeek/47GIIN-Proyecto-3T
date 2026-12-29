/**
 * Generador de enlaces profundos (deep links) y exportación GPX para enviar rutas
 * planificadas a navegadores externos: Google Maps, Apple Maps, Waze y navegadores
 * profesionales de camión vía GPX 1.1.
 */

export const PLATAFORMAS_NAVEGACION = Object.freeze({
  GOOGLE_MAPS: Object.freeze({
    id: 'GOOGLE_MAPS',
    etiqueta: 'Google Maps',
    soportaParadas: true,
    esPerfilCamion: false,
  }),
  APPLE_MAPS: Object.freeze({
    id: 'APPLE_MAPS',
    etiqueta: 'Apple Maps',
    soportaParadas: true,
    esPerfilCamion: false,
  }),
  WAZE: Object.freeze({
    id: 'WAZE',
    etiqueta: 'Waze',
    soportaParadas: false,
    esPerfilCamion: false,
  }),
  GPX: Object.freeze({
    id: 'GPX',
    etiqueta: 'GPX (Camión)',
    soportaParadas: true,
    esPerfilCamion: true,
  }),
});

export const IDS_PLATAFORMAS_VALIDAS = Object.freeze(Object.keys(PLATAFORMAS_NAVEGACION));

function coordTexto(pt) {
  const lat = Number(pt?.lat);
  const lon = Number(pt?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new RangeError('Coordenada inválida para generar enlace de navegación.');
  }
  return `${lat.toFixed(6)},${lon.toFixed(6)}`;
}

function escaparXml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Construye el deep link universal de Google Maps con soporte de paradas intermedias.
 */
export function construirDeepLinkGoogleMaps(hitos = []) {
  if (!Array.isArray(hitos) || hitos.length < 2) {
    throw new RangeError('Se necesitan al menos origen y destino para Google Maps.');
  }
  const origen = coordTexto(hitos[0]);
  const destino = coordTexto(hitos[hitos.length - 1]);
  const params = new URLSearchParams({
    api: '1',
    origin: origen,
    destination: destino,
    travelmode: 'driving',
  });
  if (hitos.length > 2) {
    const waypoints = hitos.slice(1, -1).map(coordTexto).join('|');
    params.set('waypoints', waypoints);
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/**
 * Construye el deep link de Apple Maps encadenando paradas intermedias con `+to:`.
 */
export function construirDeepLinkAppleMaps(hitos = []) {
  if (!Array.isArray(hitos) || hitos.length < 2) {
    throw new RangeError('Se necesitan al menos origen y destino para Apple Maps.');
  }
  const saddr = coordTexto(hitos[0]);
  const destinos = hitos.slice(1).map(coordTexto).join('+to:');
  return `https://maps.apple.com/?saddr=${encodeURIComponent(saddr)}&daddr=${destinos}&dirflg=d`;
}

/**
 * Construye el deep link universal de Waze hacia el destino final
 * (Waze UL no admite múltiples waypoints en un solo enlace).
 */
export function construirDeepLinkWaze(hitos = []) {
  if (!Array.isArray(hitos) || hitos.length < 1) {
    throw new RangeError('Se necesita al menos un destino para Waze.');
  }
  const destino = hitos[hitos.length - 1];
  const ll = coordTexto(destino);
  return `https://waze.com/ul?ll=${encodeURIComponent(ll)}&navigate=yes`;
}

/**
 * Genera el contenido XML en formato GPX 1.1 con los hitos, paradas de tacógrafo
 * y trazado real de carretera (para importar en navegadores de camión).
 */
export function generarContenidoGpx({
  nombreRuta = 'Ruta 47GIIN',
  hitos = [],
  paradasTacografo = [],
  geometria = null,
} = {}) {
  let puntosLinea;
  if (geometria && !Array.isArray(geometria) && Array.isArray(geometria.coordinates) && geometria.coordinates.length >= 2) {
    puntosLinea = geometria.coordinates.map((pt) => ({ lat: Number(pt[1]), lon: Number(pt[0]) }));
  } else if (Array.isArray(geometria) && geometria.length >= 2) {
    puntosLinea = geometria.map((pt) =>
      Array.isArray(pt) ? { lat: Number(pt[0]), lon: Number(pt[1]) } : { lat: Number(pt.lat), lon: Number(pt.lon) }
    );
  } else {
    puntosLinea = hitos.map((h) => ({ lat: Number(h.lat), lon: Number(h.lon) }));
  }

  const wpts = [];
  hitos.forEach((h, i) => {
    const tipo = i === 0 ? 'Origen' : i === hitos.length - 1 ? 'Destino' : 'Parada';
    wpts.push(
      `  <wpt lat="${Number(h.lat).toFixed(6)}" lon="${Number(h.lon).toFixed(6)}">\n` +
        `    <name>${escaparXml(h.poblacion || tipo)}</name>\n` +
        `    <desc>${escaparXml(tipo)}</desc>\n` +
        `  </wpt>`
    );
  });

  (paradasTacografo || []).forEach((p, i) => {
    if (Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon))) {
      wpts.push(
        `  <wpt lat="${Number(p.lat).toFixed(6)}" lon="${Number(p.lon).toFixed(6)}">\n` +
          `    <name>${escaparXml(p.titulo || `Pausa tacógrafo ${i + 1}`)}</name>\n` +
          `    <desc>${escaparXml(`Km aprox. ${p.kmAprox || 0} km · ${p.duracion || ''}`)}</desc>\n` +
          `  </wpt>`
      );
    }
  });

  const trkpts = puntosLinea
    .filter((pt) => Number.isFinite(pt.lat) && Number.isFinite(pt.lon))
    .map((pt) => `      <trkpt lat="${pt.lat.toFixed(6)}" lon="${pt.lon.toFixed(6)}"></trkpt>`);

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<gpx version="1.1" creator="47GIIN-TTTRUCKS" xmlns="http://www.topografix.com/GPX/1/1">\n` +
    `  <metadata>\n` +
    `    <name>${escaparXml(nombreRuta)}</name>\n` +
    `    <time>${new Date().toISOString()}</time>\n` +
    `  </metadata>\n` +
    `${wpts.join('\n')}\n` +
    `  <trk>\n` +
    `    <name>${escaparXml(nombreRuta)}</name>\n` +
    `    <trkseg>\n` +
    `${trkpts.join('\n')}\n` +
    `    </trkseg>\n` +
    `  </trk>\n` +
    `</gpx>\n`
  );
}

/**
 * Devuelve la URL de navegación externa (o nombre de archivo lógico para GPX).
 */
export function generarUrlPlataforma(plataforma, hitos = [], nombreRuta = 'ruta') {
  const id = String(plataforma || '').trim().toUpperCase();
  if (id === 'GOOGLE_MAPS') return construirDeepLinkGoogleMaps(hitos);
  if (id === 'APPLE_MAPS') return construirDeepLinkAppleMaps(hitos);
  if (id === 'WAZE') return construirDeepLinkWaze(hitos);
  if (id === 'GPX') {
    const slug = String(nombreRuta || 'ruta')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'ruta';
    return `${slug}.gpx`;
  }
  throw new RangeError(`Plataforma no soportada: ${plataforma}`);
}
