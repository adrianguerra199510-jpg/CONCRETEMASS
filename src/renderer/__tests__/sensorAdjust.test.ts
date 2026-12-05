import { describe, expect, it } from 'vitest';
import { adjustCoresToPeak, ADJUST_NOTE, unrepresentativeEntries } from '../sensorAdjust';
import { niceTicks, layoutLegendRows } from '../report/chartCanvas';
import { buildReportHtml } from '../report/report';
import { CELL_CONCRETE, type ScenarioResult } from '../../shared/types';
import { syntheticProject, syntheticResult, withSensors } from './fixtures';

/** Resultado sintético sobre una malla 4×4×4 (dx = 0.25) con el máximo de T en la celda (3, 1, 2). */
function hotResult(): ScenarioResult {
  const n = 4;
  const r = syntheticResult('conEnfriamiento');
  const T = new Float32Array(n * n * n).fill(30);
  T[3 + n * (1 + n * 2)] = 60;
  return {
    ...r,
    grid: { origin: [0, 0, 0], dx: 0.25, nx: n, ny: n, nz: n, mask: new Uint8Array(n * n * n).fill(CELL_CONCRETE), soilLayers: 0 },
    snapshots: [{ timeH: 0, temperature: new Float32Array(n * n * n).fill(25), waterTemperature: [] }, { timeH: 1, temperature: T, waterTemperature: [] }],
    peak: { temperature: 60, timeH: 0.9, cell: [3, 1, 2] },
  };
}

describe('ajuste del núcleo al pico simulado', () => {
  const p = withSensors(syntheticProject());
  const adj = adjustCoresToPeak(p, { conEnfriamiento: hotResult() })!;
  it('mueve el núcleo al centro de la celda del pico y re-deriva el set', () => {
    const by = (role: string) => adj.sensors.find((s) => s.role === role)!;
    expect(adj.scenario).toBe('conEnfriamiento');
    expect(by('nucleo').position).toEqual([0.875, 0.375, 0.625]);
    expect(by('superficieSuperior').position).toEqual([0.875, 0.375, 0.95]);
    expect(by('fondo').position).toEqual([0.875, 0.375, 0.05]);
    for (const role of ['nucleo', 'superficieSuperior', 'superficieLateral', 'fondo']) {
      expect(by(role).auto).toBe(false);
      expect(by(role).description).toContain(ADJUST_NOTE);
    }
    expect(by('esquina').auto).toBe(true);
    expect(by('ambiente').position).toEqual([0.5, -1, 1]);
  });
  it('el reporte indica la ubicación ajustada', () => {
    const html = buildReportHtml({ ...p, sensors: adj.sensors }, { conEnfriamiento: hotResult() });
    expect(html).toContain('Ubicación ajustada al pico simulado');
    expect(html).not.toContain('(ubicación manual)</td></tr><tr><td><span class="dot" style="background:#d62828"></span>TC-01');
  });
  it('sin resultados devuelve null; detecta entradas no representativas', () => {
    expect(adjustCoresToPeak(p, {})).toBeNull();
    const r = hotResult();
    r.calcLog = r.calcLog.map((e) => (e.section === 'Termocuplas' ? { ...e, pass: false } : e));
    expect(unrepresentativeEntries({ conEnfriamiento: r })).toHaveLength(1);
    expect(unrepresentativeEntries({ conEnfriamiento: hotResult() })).toHaveLength(0);
  });
});

describe('gráficas del reporte: utilidades', () => {
  it('niceTicks y layoutLegendRows', () => {
    expect(niceTicks(0, 100)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(20.3, 61.7).every((v) => v >= 20.3 && v <= 61.7 + 1e-9)).toBe(true);
    expect(layoutLegendRows([100, 100, 100, 100], 250)).toEqual([0, 0, 1, 1]);
  });
  it('una figura por escenario en la sección de termocuplas', () => {
    const html = buildReportHtml(withSensors(syntheticProject()), { sinEnfriamiento: syntheticResult('sinEnfriamiento'), conEnfriamiento: syntheticResult('conEnfriamiento') },
      { 'termocuplas-sinEnfriamiento': 'data:image/png;base64,SIN', 'termocuplas-conEnfriamiento': 'data:image/png;base64,CON' });
    expect(html).toContain('base64,SIN');
    expect(html).toContain('base64,CON');
    expect(html).toContain('Temperatura predicha en las termocuplas — Con enfriamiento');
  });
});
