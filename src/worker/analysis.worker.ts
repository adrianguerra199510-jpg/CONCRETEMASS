/// <reference lib="webworker" />
/** Worker de análisis: voxeliza, genera trazado y ejecuta los escenarios pedidos. */
import type { ProjectInput, ScenarioId, ScenarioResult, Sensor, WorkerRequest } from '../shared/types';
import type { WorkerMessageExt } from '../renderer/analysisClient';
import { voxelize } from '../core/voxelize';
import { generatePipeLayoutDetailed } from '../core/pipeLayout';
import { runScenario } from '../core/analysis';
import { placeSensors } from '../core/sensors';
import { assignStages } from '../core/stages';

function post(msg: WorkerMessageExt, transfer: Transferable[] = []): void {
  (self as unknown as { postMessage(m: unknown, o: { transfer: Transferable[] }): void }).postMessage(msg, {
    transfer,
  });
}

function run(input: ProjectInput, scenarios: ScenarioId[]): void {
  const bodies = input.bodies.filter((b) => b.selected);
  if (bodies.length === 0) throw new Error('No hay elementos de concreto seleccionados.');
  const grid = voxelize(bodies, input.settings.dx, input.soil);
  // Etapas de vaciado (§3.9): llena grid.stageOf antes del trazado y de las termocuplas (circuitos y sensores por etapa).
  assignStages(grid, bodies, input);
  const circuits = input.cooling.enabled ? generatePipeLayoutDetailed(grid, input.cooling.layout, { outerDiameter: input.cooling.pipe.outerDiameter }).circuits : [];
  // Termocuplas: con ubicación automática se recalculan con la misma malla y los mismos circuitos del análisis.
  let sensors: Sensor[] | undefined;
  let runInput = input;
  if (input.sensorSettings.autoPlace) {
    sensors = placeSensors(grid, input.faces, circuits, input.sensorSettings);
    runInput = { ...input, sensors };
  }
  for (const scenario of scenarios) {
    const result: ScenarioResult = runScenario(runInput, grid, circuits, scenario, (fraction, timeH) =>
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
    // Esfuerzos FEM: sigma1 e I_cr de cada snapshot y el mapa de mínimo I_cr por elemento.
    if (out.stress) {
      for (const s of out.stress.snapshots) {
        buffers.add(s.sigma1.buffer as ArrayBuffer);
        buffers.add(s.crackIndex.buffer as ArrayBuffer);
      }
      buffers.add(out.stress.minCrackIndexField.buffer as ArrayBuffer);
    }
    post({ type: 'result', result: out, sensors }, [...buffers]);
  }
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  try {
    if (e.data.type === 'run') run(e.data.input, e.data.scenarios);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
