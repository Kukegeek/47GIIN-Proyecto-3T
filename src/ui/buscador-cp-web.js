/**
 * Buscador de Códigos Postales y Poblaciones de España para navegador (TTTRUCKS-55 Web)
 * Carga `/zipcodes/ES.json` (> 35.000 poblaciones reales) con respaldo inmediato de capitales troncales.
 */

const CAPITALES_BASE = [
  { cp: '30001', poblacion: 'Murcia', provincia: 'Murcia', lat: 37.9922, lon: -1.1307 },
  { cp: '28001', poblacion: 'Madrid', provincia: 'Madrid', lat: 40.4168, lon: -3.7038 },
  { cp: '48001', poblacion: 'Bilbao', provincia: 'Bizkaia', lat: 43.2630, lon: -2.9350 },
  { cp: '08001', poblacion: 'Barcelona', provincia: 'Barcelona', lat: 41.3851, lon: 2.1734 },
  { cp: '46001', poblacion: 'Valencia', provincia: 'Valencia', lat: 39.4699, lon: -0.3763 },
  { cp: '41001', poblacion: 'Sevilla', provincia: 'Sevilla', lat: 37.3891, lon: -5.9845 },
  { cp: '50001', poblacion: 'Zaragoza', provincia: 'Zaragoza', lat: 41.6488, lon: -0.8891 },
  { cp: '29001', poblacion: 'Málaga', provincia: 'Málaga', lat: 36.7213, lon: -4.4214 },
  { cp: '36201', poblacion: 'Vigo', provincia: 'Pontevedra', lat: 42.2406, lon: -8.7207 },
  { cp: '03001', poblacion: 'Alicante', provincia: 'Alicante', lat: 38.3452, lon: -0.4810 },
  { cp: '28756', poblacion: 'Somosierra', provincia: 'Madrid', lat: 41.1325, lon: -3.5818 },
  { cp: '11201', poblacion: 'Algeciras', provincia: 'Cádiz', lat: 36.1408, lon: -5.4562 },
  { cp: '20301', poblacion: 'Irún', provincia: 'Gipuzkoa', lat: 43.3378, lon: -1.7888 },
  { cp: '07001', poblacion: 'Palma de Mallorca', provincia: 'Illes Balears', lat: 39.5696, lon: 2.6502 },
  { cp: '47001', poblacion: 'Valladolid', provincia: 'Valladolid', lat: 41.6523, lon: -4.7245 },
];

function normTexto(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export class BuscadorCPWeb {
  constructor() {
    this.registros = [...CAPITALES_BASE];
    this.porCp = new Map();
    this.cargadoCompleto = false;
    this._reindexar();
  }

  _reindexar() {
    this.porCp.clear();
    for (const r of this.registros) {
      if (!this.porCp.has(r.cp)) this.porCp.set(r.cp, r);
    }
  }

  async cargarCatalogoCompleto() {
    if (this.cargadoCompleto) return this.registros.length;
    try {
      const res = await fetch('/zipcodes/ES.json');
      if (!res.ok) return this.registros.length;
      const raw = await res.json();
      const lista = [];
      const recorrer = (nodo, provActual = '') => {
        if (!nodo || typeof nodo !== 'object') return;
        const prov = nodo.level === 2 && nodo.name ? nodo.name : provActual;
        if (Array.isArray(nodo.places)) {
          for (const item of nodo.places) {
            const cp = String(item.postal_code || item.zipcode || item.cp || '').padStart(5, '0');
            const lat = Number(item.latitude ?? item.lat);
            const lon = Number(item.longitude ?? item.lon);
            if (!cp || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
            const pob = item.place_name || item.place || item.poblacion || cp;
            lista.push({
              cp,
              poblacion: pob,
              provincia: prov,
              lat,
              lon,
              _n: normTexto(`${cp} ${pob} ${prov}`),
            });
          }
        }
        if (Array.isArray(nodo.subdivisions)) {
          for (const sub of nodo.subdivisions) recorrer(sub, prov);
        }
      };
      if (Array.isArray(raw)) {
        for (const it of raw) recorrer({ places: [it] });
      } else {
        recorrer(raw);
      }
      if (lista.length > 0) {
        this.registros = [...CAPITALES_BASE, ...lista];
        this._reindexar();
        this.cargadoCompleto = true;
      }
    } catch {
      // Mantiene capitales base si no está disponible ES.json
    }
    return this.registros.length;
  }

  buscar(termino, limite = 12) {
    const q = normTexto(termino);
    if (!q) return CAPITALES_BASE.slice(0, limite);
    if (/^\d{5}$/.test(q) && this.porCp.has(q)) {
      return [this.porCp.get(q)];
    }
    const out = [];
    for (const r of this.registros) {
      const hay = r._n || normTexto(`${r.cp} ${r.poblacion} ${r.provincia}`);
      if (hay.includes(q)) {
        out.push(r);
        if (out.length >= limite) break;
      }
    }
    return out;
  }

  resolver(termino) {
    const q = String(termino || '').trim();
    const mCp = /\b(\d{5})\b/.exec(q);
    if (mCp && this.porCp.has(mCp[1])) {
      return this.porCp.get(mCp[1]);
    }
    const found = this.buscar(q, 1);
    return found[0] || null;
  }
}
