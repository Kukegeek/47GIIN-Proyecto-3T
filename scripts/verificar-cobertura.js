/**
 * Script de verificación automatizada de cobertura de pruebas unitarias (> 25%) — TTTRUCKS-100 (Subtarea 3 de TTTRUCKS-97)
 * Ejecuta la batería oficial `node --test --experimental-test-coverage` y certifica que la cobertura
 * global de líneas de `src/` supera el umbral mínimo contractual del 25%.
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const UMBRAL_MINIMO_PCT = Number(process.env.COVERAGE_MIN_PCT || 25);

function recogerTests(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      recogerTests(full, acc);
    } else if (entry.endsWith('.test.js') && entry !== 'cobertura-sprint4.test.js') {
      acc.push(full);
    }
  }
  return acc;
}

const archivosTest = recogerTests(resolve('tests'));
const res = spawnSync(
  process.execPath,
  ['--test', '--experimental-test-coverage', ...archivosTest],
  { encoding: 'utf8', maxBuffer: 25 * 1024 * 1024 }
);

const salida = `${res.stdout || ''}\n${res.stderr || ''}`;
const match = salida.match(/all files\s*\|\s*([0-9]+(?:\.[0-9]+)?)\s*\|\s*([0-9]+(?:\.[0-9]+)?)\s*\|\s*([0-9]+(?:\.[0-9]+)?)/i);

if (res.status !== 0) {
  console.error(salida);
  console.error(`ERROR: La suite de tests falló con código ${res.status}.`);
  process.exit(res.status || 1);
}

if (!match) {
  console.error(salida);
  console.error('ERROR: No se pudo extraer la línea de resumen "all files" del reporte de cobertura.');
  process.exit(1);
}

const linePct = Number(match[1]);
const branchPct = Number(match[2]);
const funcsPct = Number(match[3]);

console.log(
  JSON.stringify(
    {
      subtarea: 'TTTRUCKS-100',
      archivos_test: archivosTest.length,
      umbral_minimo_pct: UMBRAL_MINIMO_PCT,
      cobertura_lineas_pct: linePct,
      cobertura_ramas_pct: branchPct,
      cobertura_funciones_pct: funcsPct,
      cumple_umbral: linePct >= UMBRAL_MINIMO_PCT,
    },
    null,
    2
  )
);

if (linePct < UMBRAL_MINIMO_PCT) {
  console.error(
    `ERROR: Cobertura de líneas (${linePct}%) inferior al umbral mínimo requerido (${UMBRAL_MINIMO_PCT}%).`
  );
  process.exit(1);
}
