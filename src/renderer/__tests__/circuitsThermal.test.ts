import { describe, expect, it } from 'vitest';
import { runScenario } from '../../core/analysis';
import { generatePipeLayout } from '../../core/pipeLayout';
import { voxelize } from '../../core/voxelize';
import { assignStages } from '../../core/stages';
import type { PipeLayoutParams, ProjectInput } from '../../shared/types';
import { createDefaultProject } from '../defaults';

/** Proyecto por defecto con k circuitos por capa y sentido del agua; solo se corre el escenario con enfriamiento. */
function run(over: Partial<PipeLayoutParams>) {
  const input: ProjectInput = createDefaultProject();
  input.stress = { ...input.stress!, enabled: false };
  input.cooling = { ...input.cooling, layout: { ...input.cooling.layout, ...over } };
  const bodies = input.bodies.filter((b) => b.selected);
  const grid = voxelize(bodies, input.settings.dx, input.soil);
  assignStages(grid, bodies, input);
  const circuits = generatePipeLayout(grid, input.cooling.layout);
  const res = runScenario({ ...input, sensors: [] }, grid, circuits, 'conEnfriamiento');
  return { input, circuits, res };
}

describe('circuitos por capa: térmico (PipeNetwork usa la entrada real de cada circuito)', () => {
  const k1 = run({});
  const k2 = run({ circuitsPerLayer: 2 });
  const k2a = run({ circuitsPerLayer: 2, alternateFlow: 'circuits' });

  it('k = 2 alternado: el agua del primer punto de cada circuito está a T de entrada y la entrada de cada uno es la fría', () => {
    const Tin = k2a.input.cooling.inletTemperature;
    const peak = k2a.res.snapshots.reduce((m, s) => (Math.abs(s.timeH - k2a.res.peak.timeH) < Math.abs(m.timeH - k2a.res.peak.timeH) ? s : m));
    expect(peak.waterTemperature.length).toBe(k2a.circuits.length);
    k2a.circuits.forEach((c, ci) => {
      const w = peak.waterTemperature[ci];
      expect(w[0]).toBeCloseTo(Tin, 6); // entrada: T de la cooling.inletTemperature
      expect(w[w.length - 1]).toBeGreaterThan(Tin); // la salida sale más caliente
      expect(w[0]).toBeLessThan(w[w.length - 1]);
      // El extremo de entrada está del lado de su cara de entrada.
      const sgn = c.inletFace![0] === '+' ? 1 : -1;
      expect(sgn * (c.points[0][0] - c.points[c.points.length - 1][0])).toBeGreaterThan(0);
    });
    const faces = new Set(k2a.circuits.map((c) => c.inletFace));
    expect(faces).toEqual(new Set(['-x', '+x']));
  });

  it('contraflujo: pico con k=2 alternado ≤ pico sin alternar + 0.5 °C', () => {
    const pk = (r: typeof k1) => r.res.peak.temperature;
    // eslint-disable-next-line no-console
    console.log(`T pico: k=1 ${pk(k1).toFixed(3)}, k=2 igual ${pk(k2).toFixed(3)}, k=2 alternado ${pk(k2a).toFixed(3)} °C; ` +
      `dif.máx.: ${k1.res.maxDifferential.value.toFixed(2)} / ${k2.res.maxDifferential.value.toFixed(2)} / ${k2a.res.maxDifferential.value.toFixed(2)} K; ` +
      `T salida agua máx.: ${[k1, k2, k2a].map((r) => Math.max(...r.res.series.waterOutlet.filter(Number.isFinite)).toFixed(2)).join(' / ')} °C; ` +
      `circuitos ${k1.circuits.length}/${k2.circuits.length}/${k2a.circuits.length}`);
    expect(pk(k2a)).toBeLessThanOrEqual(pk(k2) + 0.5);
    expect(k2.circuits.length).toBe(2 * k1.circuits.length);
  });
});
