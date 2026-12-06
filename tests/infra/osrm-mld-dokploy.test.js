import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  OSRM_ALGORITMO,
  PLAN_A_HIGHWAYS,
  PLAN_A_HIGHWAYS_EXCLUIDAS,
  VPS_DOKPLOY_SPEC,
  REGIONES_OSRM_PLAN_A,
  calcularPresupuestoRamPlanA,
  obtenerRegionOsrm,
  formatearCoordenadasOsrm,
  construirUrlRutaOsrm,
} from '../../src/rutas/osrm-config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const INFRA_DIR = path.join(ROOT_DIR, 'infra', 'vps-osrm');

describe('TTTRUCKS-46 Subtarea TTTRUCKS-47 - Compilación OSRM MLD Plan A y Alojamiento en RAM sobre Dokploy', () => {
  describe('Artefactos de infraestructura reproducibles en infra/vps-osrm/', () => {
    it('existen todos los scripts y manifiestos requeridos para compilación MLD y despliegue Dokploy', () => {
      const archivosEsperados = [
        'compile-osrm-mld-plan-a.sh',
        'docker-compose.dokploy.yml',
        'setup-swap-nvme.sh',
        'sync-datasets-vps.sh',
        'inspect-osrm-mmap.py',
        '.env.example',
        'README.md',
      ];

      for (const archivo of archivosEsperados) {
        const rutaCompleta = path.join(INFRA_DIR, archivo);
        assert.ok(fs.existsSync(rutaCompleta), `Falta archivo de infraestructura: ${archivo}`);
        const contenido = fs.readFileSync(rutaCompleta, 'utf8');
        assert.ok(contenido.trim().length > 0, `El archivo ${archivo} está vacío`);
      }
    });

    it('compile-osrm-mld-plan-a.sh ejecuta el pipeline completo Plan A + MLD (extract, partition, customize)', () => {
      const script = fs.readFileSync(path.join(INFRA_DIR, 'compile-osrm-mld-plan-a.sh'), 'utf8');

      assert.match(script, /osmium tags-filter/);
      assert.match(script, /motorway.*trunk.*primary.*secondary/);
      assert.match(script, /osrm-extract/);
      assert.match(script, /osrm-partition/);
      assert.match(script, /osrm-customize/);
      assert.doesNotMatch(script, /osrm-contract/, 'Plan A en producción utiliza MLD, no CH');
    });

    it('docker-compose.dokploy.yml configura los 7 contenedores OSRM MLD en solo lectura, red privada y sin puertos públicos', () => {
      const compose = fs.readFileSync(path.join(INFRA_DIR, 'docker-compose.dokploy.yml'), 'utf8');

      const contenedoresEsperados = [
        'osrm-europe',
        'osrm-north-america',
        'osrm-asia',
        'osrm-south-america',
        'osrm-africa',
        'osrm-oceania',
        'osrm-central-america',
      ];

      for (const contenedor of contenedoresEsperados) {
        assert.ok(compose.includes(`container_name: ${contenedor}`), `Falta contenedor ${contenedor}`);
      }

      assert.ok(compose.includes('--algorithm mld'), 'Debe ejecutar osrm-routed con algoritmo MLD');
      assert.ok(compose.includes('/opt/osrm/data:/data:ro'), 'Debe montar los grafos en modo solo lectura (:ro) para mmap compartido');
      assert.ok(compose.includes('osrm-net:'), 'Debe aislar los contenedores en la red privada osrm-net');
      assert.doesNotMatch(compose, /^\s+ports:\s*$/m, 'No debe exponer puertos públicos en el host VPS');

      // Verifica límites de memoria clave definidos en Dokploy
      assert.ok(compose.includes('memory: 3200M'));
      assert.ok(compose.includes('memory: 2800M'));
      assert.ok(compose.includes('memory: 1800M'));
    });

    it('setup-swap-nvme.sh aprovisiona Swapfile NVMe de 8 GiB con swappiness=10 y vfs_cache_pressure=50', () => {
      const swapScript = fs.readFileSync(path.join(INFRA_DIR, 'setup-swap-nvme.sh'), 'utf8');

      assert.match(swapScript, /SWAP_SIZE="\$\{SWAP_SIZE:-8G\}"/);
      assert.match(swapScript, /chmod 600/);
      assert.match(swapScript, /SWAPPINESS="\$\{SWAPPINESS:-10\}"/);
      assert.match(swapScript, /VFS_CACHE_PRESSURE="\$\{VFS_CACHE_PRESSURE:-50\}"/);
      assert.match(swapScript, /\/etc\/fstab/);
    });

    it('sync-datasets-vps.sh usa rsync parametrizado y no contiene contraseñas ni IPs productivas hardcodeadas', () => {
      const syncScript = fs.readFileSync(path.join(INFRA_DIR, 'sync-datasets-vps.sh'), 'utf8');

      assert.match(syncScript, /rsync -avz/);
      assert.match(syncScript, /VPS_HOST=/);
      assert.doesNotMatch(syncScript, /SSHPASS=/i, 'No debe incluir contraseñas SSH embebidas');
      assert.doesNotMatch(syncScript, /157\.173\.115\.113/, 'No debe hardcodear la IP del VPS en el código');
    });

    it('inspect-osrm-mmap.py analiza /proc/<pid>/status y /proc/<pid>/maps para auditar RAM residente', () => {
      const pyScript = fs.readFileSync(path.join(INFRA_DIR, 'inspect-osrm-mmap.py'), 'utf8');

      assert.match(pyScript, /\/proc\/\{pid\}\/status/);
      assert.match(pyScript, /\/proc\/\{pid\}\/maps/);
      assert.match(pyScript, /VmRSS:/);
      assert.match(pyScript, /RssFile:/);
    });
  });

  describe('Módulo src/rutas/osrm-config.js (Perfil Plan A, Presupuesto RAM y Constructor URL)', () => {
    it('expone algoritmo MLD y jerarquía vial Plan A sin vías terciarias ni residenciales', () => {
      assert.equal(OSRM_ALGORITMO, 'mld');
      assert.ok(PLAN_A_HIGHWAYS.includes('motorway'));
      assert.ok(PLAN_A_HIGHWAYS.includes('secondary'));
      assert.ok(!PLAN_A_HIGHWAYS.includes('tertiary'));
      assert.ok(PLAN_A_HIGHWAYS_EXCLUIDAS.includes('tertiary'));
      assert.ok(PLAN_A_HIGHWAYS_EXCLUIDAS.includes('residential'));
      assert.equal(VPS_DOKPLOY_SPEC.puertosPublicosHost, 0);
      assert.equal(VPS_DOKPLOY_SPEC.modoMontajeDatos, 'ro');
    });

    it('certifica que los 7 continentes Plan A suman ~7,58 GB y caben en los 9,7 GiB físicos del VPS', () => {
      const presupuesto = calcularPresupuestoRamPlanA();

      assert.equal(presupuesto.totalRegiones, 7);
      assert.ok(presupuesto.totalPbfMB >= 1880 && presupuesto.totalPbfMB <= 1890);
      assert.ok(presupuesto.totalNvmeGB >= 15.7 && presupuesto.totalNvmeGB <= 15.9);
      assert.ok(presupuesto.totalRamEstimadaGB >= 7.5 && presupuesto.totalRamEstimadaGB <= 7.7);
      assert.equal(presupuesto.totalLimiteMemoriaMB, 9650);
      assert.equal(presupuesto.cabeEnRamFisicaVps, true);
    });

    it('obtenerRegionOsrm resuelve Europa/España por defecto y rechaza regiones inválidas', () => {
      const europa = obtenerRegionOsrm();
      assert.equal(europa.id, 'europe');
      assert.equal(europa.contenedor, 'osrm-europe');
      assert.equal(europa.prefijo, '/europe');
      assert.equal(europa.dataset, '/data/osrm_a/europe_a.osrm');
      assert.equal(REGIONES_OSRM_PLAN_A.europe.limiteMemoriaMB, 3200);

      assert.throws(() => obtenerRegionOsrm('antarctica'), RangeError);
    });

    it('formatearCoordenadasOsrm convierte coordenadas WGS-84 al orden lon,lat de OSRM', () => {
      const murcia = { lat: 37.99224, lon: -1.130654 };
      const madrid = { lat: 40.416775, lon: -3.70379 };
      const bilbao = { lat: 43.263013, lon: -2.934985 };

      const formateado = formatearCoordenadasOsrm([murcia, madrid, bilbao]);
      assert.equal(formateado, '-1.130654,37.99224;-3.70379,40.416775;-2.934985,43.263013');
    });

    it('formatearCoordenadasOsrm rechaza menos de 2 puntos o coordenadas fuera de rango', () => {
      assert.throws(() => formatearCoordenadasOsrm([]), RangeError);
      assert.throws(() => formatearCoordenadasOsrm([{ lat: 40.4, lon: -3.7 }]), RangeError);
      assert.throws(
        () => formatearCoordenadasOsrm([{ lat: 95, lon: -3.7 }, { lat: 40.4, lon: -3.7 }]),
        RangeError
      );
    });

    it('construirUrlRutaOsrm genera la URL completa para corredor peninsular Murcia-Madrid-Bilbao', () => {
      const url = construirUrlRutaOsrm({
        baseUrl: 'https://routes.example.com/',
        region: 'europe',
        puntos: [
          { lat: 37.99224, lon: -1.130654 },
          { lat: 40.416775, lon: -3.70379 },
          { lat: 43.263013, lon: -2.934985 },
        ],
        overview: 'full',
        geometries: 'polyline',
        steps: false,
      });

      assert.equal(
        url,
        'https://routes.example.com/europe/route/v1/driving/-1.130654,37.99224;-3.70379,40.416775;-2.934985,43.263013?overview=full&geometries=polyline&steps=false'
      );
    });

    it('construirUrlRutaOsrm soporta modo sin prefijo regional y rechaza baseUrl inválida', () => {
      const urlLocal = construirUrlRutaOsrm({
        baseUrl: 'http://osrm-europe:5000',
        usarPrefijoRegion: false,
        puntos: [
          { lat: 40.416775, lon: -3.70379 },
          { lat: 41.387015, lon: 2.170047 },
        ],
      });

      assert.ok(urlLocal.startsWith('http://osrm-europe:5000/route/v1/driving/'));
      assert.throws(() => construirUrlRutaOsrm({ baseUrl: '', puntos: [] }), TypeError);
    });
  });
});
