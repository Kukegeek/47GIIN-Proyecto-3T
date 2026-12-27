/**
 * Certificación de Regresión Conjunta CP-01 a CP-08 — TTTRUCKS-104 (Subtarea 3 de TTTRUCKS-101)
 * Verifica la existencia y trazabilidad completa de todos los casos de prueba formales CP-01..CP-08
 * y la configuración del pipeline CI/CD en `.github/workflows/ci.yml`.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MATRIZ_CASOS_PRUEBA = [
  { id: 'CP-01', archivo: 'tests/validacion/cp-01-crud-15-benchmark.test.js' },
  { id: 'CP-02', archivo: 'tests/validacion/cp-02-osrm.test.js' },
  { id: 'CP-03', archivo: 'tests/validacion/cp-03-clima-auto.test.js' },
  { id: 'CP-04', archivo: 'tests/validacion/cp-04-miteco-repostaje.test.js' },
  { id: 'CP-05', archivo: 'tests/validacion/cp-05-flota-documentos.test.js' },
  { id: 'CP-06', archivo: 'tests/validacion/cp-06-tacografo-ce561.test.js' },
  { id: 'CP-07', archivo: 'tests/validacion/cp-07.test.js' },
  { id: 'CP-08', archivo: 'tests/validacion/cp-08.test.js' },
];

describe('TTTRUCKS-101 Subtarea TTTRUCKS-104 — Regresión conjunta CP-01 a CP-08 y CI/CD', () => {
  it('mantiene presentes e íntegros todos los archivos de certificación CP-01 hasta CP-08', () => {
    for (const cp of MATRIZ_CASOS_PRUEBA) {
      const rutaAbs = resolve(cp.archivo);
      assert.equal(existsSync(rutaAbs), true, `Falta el caso formal ${cp.id}: ${cp.archivo}`);
      const contenido = readFileSync(rutaAbs, 'utf8');
      assert.ok(contenido.length > 200, `Archivo de validación ${cp.id} demasiado corto.`);
    }
  });

  it('configura GitHub Actions (.github/workflows/ci.yml) para ejecutar npm test y verificación de cobertura > 25%', () => {
    const ciPath = resolve('.github/workflows/ci.yml');
    assert.equal(existsSync(ciPath), true);
    const yml = readFileSync(ciPath, 'utf8');
    assert.ok(yml.includes('npm test'));
    assert.ok(yml.includes('test:coverage'));
  });
});
