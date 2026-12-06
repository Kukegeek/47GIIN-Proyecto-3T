import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { calcularEstadisticasPrecision } from '../../scripts/benchmark-vps-osrm.js';

describe('TTTRUCKS-46 Subtarea TTTRUCKS-49 - Estadísticas de precisión VPS OSRM vs TortuosityEngine', () => {
  it('calcula MAE, RMSE, MAPE, sesgo y bandas ±5/±10/±15% correctamente', () => {
    const stats = calcularEstadisticasPrecision([
      { osrmKm: 100, tortuosityKm: 103 }, // +3%
      { osrmKm: 200, tortuosityKm: 184 }, // -8%
      { osrmKm: 500, tortuosityKm: 560 }, // +12%
      { osrmKm: 400, tortuosityKm: 400 }, // 0%
    ]);

    assert.equal(stats.muestras, 4);
    assert.equal(stats.maeKm, 19.75);
    assert.equal(stats.mapePct, 5.75);
    assert.equal(stats.sesgoMedioPct, 1.75);
    assert.equal(stats.dentro5Pct, 50);
    assert.equal(stats.dentro10Pct, 75);
    assert.equal(stats.dentro15Pct, 100);
  });

  it('devuelve ceros ante conjunto vacío sin lanzar excepción', () => {
    const stats = calcularEstadisticasPrecision([]);
    assert.equal(stats.muestras, 0);
    assert.equal(stats.maeKm, 0);
    assert.equal(stats.mapePct, 0);
  });
});
