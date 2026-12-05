import type { ProjectInput, ScenarioId, ScenarioResult, WorkerMessage } from '../shared/types';

export interface RunHandlers {
  onProgress(scenario: ScenarioId, fraction: number, timeH: number): void;
  onResult(result: ScenarioResult): void;
  onError(message: string): void;
  onDone(): void;
}

export interface RunHandle {
  cancel(): void;
}

/** Lanza el worker de análisis. Termina el worker al completar los escenarios pedidos, al fallar o al cancelar. */
export function runAnalysis(input: ProjectInput, scenarios: ScenarioId[], h: RunHandlers): RunHandle {
  const worker = new Worker(new URL('../worker/analysis.worker.ts', import.meta.url), { type: 'module' });
  let pending = scenarios.length;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    worker.terminate();
  };
  worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
    const m = e.data;
    if (m.type === 'progress') h.onProgress(m.scenario, m.fraction, m.timeH);
    else if (m.type === 'result') {
      h.onResult(m.result);
      if (--pending === 0) {
        close();
        h.onDone();
      }
    } else {
      close();
      h.onError(m.message);
    }
  };
  worker.onerror = (e) => {
    close();
    h.onError(e.message || 'Error inesperado en el worker de análisis.');
  };
  worker.postMessage({ type: 'run', input, scenarios });
  return {
    cancel() {
      close();
    },
  };
}
