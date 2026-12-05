/**
 * Ajuste del sensor de núcleo al pico simulado (ARQUITECTURA 3.8 punto 11). Sin dependencias de DOM.
 * Mueve cada núcleo al centro de la celda más caliente de su franja (en el snapshot más cercano al instante del pico del
 * escenario de referencia) y re-deriva superficie superior/lateral/fondo del set con `deriveSetSensors`.
 */
import { CELL_CONCRETE, type ProjectInput, type ScenarioId, type ScenarioResult, type Sensor, type Vec3 } from '../shared/types';
import { deriveSetSensors } from '../core/sensors';
import { concreteBBox } from '../core/voxelize';

export const ADJUST_NOTE = '(ajustado al pico simulado)';

/** Entradas de la memoria de cálculo 'Termocuplas' no representativas, por escenario. */
export function unrepresentativeEntries(results: Partial<Record<ScenarioId, ScenarioResult>>): { scenario: ScenarioId; titles: string[] }[] {
  const out: { scenario: ScenarioId; titles: string[] }[] = [];
  for (const sc of ['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]) {
    const r = results[sc];
    if (!r) continue;
    const titles = r.calcLog.filter((e) => e.section === 'Termocuplas' && e.pass === false).map((e) => e.title);
    if (titles.length) out.push({ scenario: sc, titles });
  }
  return out;
}

/** Índice del snapshot más cercano a timeH (-1 si no hay). */
export function nearestSnapshot(r: ScenarioResult, timeH: number): number {
  let best = -1;
  for (let i = 0; i < r.snapshots.length; i++)
    if (best < 0 || Math.abs(r.snapshots[i].timeH - timeH) < Math.abs(r.snapshots[best].timeH - timeH)) best = i;
  return best;
}

/**
 * Nuevas termocuplas con los sets de núcleo movidos al pico simulado; null si no hay resultados o núcleos.
 * Escenario de referencia: con enfriamiento si existe, si no sin enfriamiento.
 */
export function adjustCoresToPeak(
  project: Pick<ProjectInput, 'sensors' | 'faces' | 'sensorSettings'>,
  results: Partial<Record<ScenarioId, ScenarioResult>>,
): { sensors: Sensor[]; scenario: ScenarioId } | null {
  const ref = results.conEnfriamiento ?? results.sinEnfriamiento;
  if (!ref) return null;
  const cores = project.sensors.filter((s) => s.role === 'nucleo' && s.set > 0);
  if (!cores.length) return null;
  const { grid } = ref;
  const { nx, ny, nz, dx, mask, origin } = grid;
  const snap = ref.snapshots[nearestSnapshot(ref, ref.peak.timeH)];
  const bb = concreteBBox(grid);
  const Lx = bb.max[0] - bb.min[0];
  const Ly = bb.max[1] - bb.min[1];
  const axis = Lx >= Ly ? 0 : 1;
  const L = axis === 0 ? Lx : Ly;
  const nSets = Math.max(1, ...cores.map((c) => c.set));
  const stripLen = L / nSets;
  const centre = (i: number, j: number, k: number): Vec3 => [origin[0] + (i + 0.5) * dx, origin[1] + (j + 0.5) * dx, origin[2] + (k + 0.5) * dx];
  const E = 1e-9;

  const sensors = project.sensors.map((s) => ({ ...s }));
  for (const core of cores) {
    const s = core.set;
    const lo = bb.min[axis] + (s - 1) * stripLen;
    const hi = lo + stripLen;
    let pos: Vec3 | null = null;
    if (nSets === 1) {
      const [i, j, k] = ref.peak.cell;
      if (mask[i + nx * (j + ny * k)] === CELL_CONCRETE) pos = centre(i, j, k);
    }
    if (!pos && snap) {
      let bt = -Infinity;
      for (let k = 0; k < nz; k++)
        for (let j = 0; j < ny; j++)
          for (let i = 0; i < nx; i++) {
            const c = i + nx * (j + ny * k);
            if (mask[c] !== CELL_CONCRETE) continue;
            const a = origin[axis] + ((axis === 0 ? i : j) + 0.5) * dx;
            if (a < lo - E || (a >= hi - E && s < nSets) || a > hi + E) continue;
            const t = snap.temperature[c];
            if (t > bt) { bt = t; pos = centre(i, j, k); }
          }
    }
    if (!pos) continue;
    for (const d of deriveSetSensors(grid, project.faces, pos, s, project.sensorSettings)) {
      const target = sensors.find((x) => x.set === s && x.role === d.role);
      if (!target) continue;
      target.position = d.position;
      target.auto = false;
      target.description = `${d.description} ${ADJUST_NOTE}`;
    }
  }
  return { sensors, scenario: results.conEnfriamiento ? 'conEnfriamiento' : 'sinEnfriamiento' };
}
