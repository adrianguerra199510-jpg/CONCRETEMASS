/// <reference lib="webworker" />
/** Worker de análisis: voxeliza, genera trazado y ejecuta los escenarios pedidos. */
import type { ProjectInput, ScenarioId, ScenarioResult, WorkerMessage, WorkerRequest } from '../shared/types';
import { voxelize } from '../core/voxelize';
import { generatePipeLayout } from '../core/pipeLayout';
import { runScenario } from '../core/analysis';

function post(msg: WorkerMessage, transfer: Transferable[] = []): void {
  (self as unknown as { postMessage(m: unknown, o: { transfer: Transferable[] }): void }).postMessage(msg, {
    transfer,
  });
}

function run(input: ProjectInput, scenarios: ScenarioId[]): void {
  const bodies = input.bodies.filter((b) => b.selected);
  if (bodies.length === 0) throw new Error('No hay elementos de concreto seleccionados.');
  const grid = voxelize(bodies, input.settings.dx, input.soil);
  const circuits = input.cooling.enabled ? generatePipeLayout(grid, input.cooling.layout) : [];
  for (const scenario of scenarios) {
    const result: ScenarioResult = runScenario(input, grid, circuits, scenario, (fraction, timeH) =>
      post({ type: 'progress', scenario, fraction, timeH }),
    );
    // La malla se comparte entre escenarios: se copia la máscara para poder transferirla sin invalidar la otra.
    const out: ScenarioResult = { ...result, grid: { ...result.grid, mask: result.grid.mask.slice() } };
    const buffers = new Set<ArrayBuffer>();
    buffers.add(out.grid.mask.buffer as ArrayBuffer);
    for (const s of out.snapshots) {
      buffers.add(s.temperature.buffer as ArrayBuffer);
      for (const w of s.waterTemperature) buffers.add(w.buffer as ArrayBuffer);
    }
    post({ type: 'result', result: out }, [...buffers]);
  }
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  try {
    if (e.data.type === 'run') run(e.data.input, e.data.scenarios);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
