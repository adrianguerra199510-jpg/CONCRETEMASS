import type { ProjectInput, ScenarioId, ScenarioResult, Sensor, WorkerMessage } from '../shared/types';

/** Mensaje de resultado extendido del worker: incluye las termocuplas usadas (si se ubicaron automáticamente). */
export type ResultMessageExt = Extract<WorkerMessage, { type: 'result' }> & { sensors?: Sensor[] };
export type WorkerMessageExt = Exclude<WorkerMessage, { type: 'result' }> | ResultMessageExt;

export interface RunHandlers {
  onProgress(scenario: ScenarioId, fraction: number, timeH: number): void;
  onResult(result: ScenarioResult, sensors?: Sensor[]): void;
  onError(message: string): void;
  onDone(): void;
}

export interface RunHandle {
  cancel(): void;
}

/**
 * Lanza el análisis con un worker PROPIO por escenario, en paralelo (dos workers si se piden ambos). Cada worker recalcula
 * voxelize / etapas / trazado / termocuplas de forma determinista con la misma entrada, por lo que la malla, los circuitos y las
 * termocuplas resultantes son idénticos en ambos. El progreso se informa por escenario (el store lo mantiene por escenario).
 * Los resultados se entregan en el orden de `scenarios` (aunque terminen en otro orden) para que la vista final sea determinista.
 * Se terminan todos los workers al completar, al fallar uno o al cancelar.
 */
export function runAnalysis(input: ProjectInput, scenarios: ScenarioId[], h: RunHandlers): RunHandle {
  const workers: Worker[] = [];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const w of workers) w.terminate();
  };
  const ready = new Map<ScenarioId, { result: ScenarioResult; sensors?: Sensor[] }>();
  let delivered = 0;
  const flush = () => {
    while (!closed && delivered < scenarios.length) {
      const item = ready.get(scenarios[delivered]);
      if (!item) break;
      delivered++;
      h.onResult(item.result, item.sensors);
    }
    if (!closed && delivered === scenarios.length) {
      close();
      h.onDone();
    }
  };
  const fail = (message: string) => {
    if (closed) return;
    close();
    h.onError(message);
  };
  for (const scenario of scenarios) {
    const worker = new Worker(new URL('../worker/analysis.worker.ts', import.meta.url), { type: 'module' });
    workers.push(worker);
    worker.onmessage = (e: MessageEvent<WorkerMessageExt>) => {
      if (closed) return;
      const m = e.data;
      if (m.type === 'progress') h.onProgress(m.scenario, m.fraction, m.timeH);
      else if (m.type === 'result') {
        ready.set(m.result.scenario, { result: m.result, sensors: m.sensors });
        flush();
      } else fail(m.message);
    };
    worker.onerror = (e) => fail(e.message || 'Error inesperado en el worker de análisis.');
    worker.postMessage({ type: 'run', input, scenarios: [scenario] });
  }
  if (scenarios.length === 0) flush();
  return {
    cancel() {
      close();
    },
  };
}
