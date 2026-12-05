/** Cliente del optimizador: pool de workers que solo despacha; la lógica de fases vive en core/optimizer.ts. */
import type { CandidateSpec, OptimizerCandidate, OptimizerResult, ProjectInput } from '../shared/types';
import {
  assembleResult,
  enumerateCandidates,
  selectForVerification,
  type Mode,
  type OptimizerRequest,
  type OptimizerResponse,
} from '../core/optimizer';

export interface OptimizerHandlers {
  onProgress(done: number, total: number, last?: OptimizerCandidate): void;
  onResult(r: OptimizerResult): void;
  onError(msg: string): void;
}

/** N = clamp(hardwareConcurrency − 1, 1, 6). */
export function poolSize(): number {
  const hc = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.min(6, Math.max(1, hc - 1));
}

export function runOptimizer(input: ProjectInput, handlers: OptimizerHandlers): { cancel(): void } {
  let cancelled = false;
  let failed = false;
  const workers: Worker[] = [];
  const idle: Worker[] = [];
  type Job = { req: OptimizerRequest; resolve: (r: OptimizerResponse) => void };
  const queue: Job[] = [];
  const running = new Map<Worker, Job>();
  let nextId = 1;

  const shutdown = () => {
    for (const w of workers) w.terminate();
    workers.length = 0;
    idle.length = 0;
    queue.length = 0;
    running.clear();
  };
  const fail = (msg: string) => {
    if (cancelled || failed) return;
    failed = true;
    shutdown();
    handlers.onError(msg);
  };
  const pump = () => {
    while (!cancelled && !failed && idle.length > 0 && queue.length > 0) {
      const w = idle.pop() as Worker;
      const job = queue.shift() as Job;
      running.set(w, job);
      w.postMessage(job.req);
    }
  };
  const dispatch = (req: OptimizerRequest): Promise<OptimizerResponse> =>
    new Promise((resolve) => {
      queue.push({ req, resolve });
      pump();
    });

  try {
    const n = poolSize();
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('../worker/optimizer.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<OptimizerResponse>) => {
        const job = running.get(w);
        running.delete(w);
        if (cancelled || failed) return;
        if (e.data.type === 'error') return fail(e.data.message);
        idle.push(w);
        job?.resolve(e.data);
        pump();
      };
      w.onerror = (e) => fail(e.message || 'Error inesperado en el worker del optimizador.');
      workers.push(w);
      idle.push(w);
    }
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
    return { cancel() {} };
  }

  const evalAll = async (specs: CandidateSpec[], mode: Mode, onEach: (c: OptimizerCandidate) => void): Promise<OptimizerCandidate[]> => {
    const out: OptimizerCandidate[] = [];
    await Promise.all(
      specs.map(async (spec) => {
        const r = await dispatch({ type: 'eval', id: nextId++, input, spec, mode });
        if (r.type === 'done') {
          out.push(r.candidate);
          onEach(r.candidate);
        }
      }),
    );
    return out;
  };

  void (async () => {
    const t0 = Date.now();
    try {
      const specs = enumerateCandidates(input.optimizer);
      let total = specs.length;
      let done = 0;
      handlers.onProgress(0, total);
      const screened = await evalAll(specs, 'screen', (c) => !cancelled && handlers.onProgress(++done, total, c));
      if (cancelled || failed) return;
      // Verificación en lotes de verifyTop: continúa con los siguientes que pasaron el cribado hasta que uno verificado cumpla.
      const verified: OptimizerCandidate[] = [];
      let base: OptimizerResponse | null = null;
      const baseP = dispatch({ type: 'baseline', id: nextId++, input }).then((b) => (base = b));
      total += 1; // baseline
      for (let batch = selectForVerification(screened, input.optimizer.verifyTop, verified); batch.length > 0; batch = selectForVerification(screened, input.optimizer.verifyTop, verified)) {
        total += batch.length;
        verified.push(...(await evalAll(batch, 'verify', (c) => !cancelled && handlers.onProgress(++done, total, c))));
        if (cancelled || failed) return;
      }
      await baseP;
      const baseRes = base as OptimizerResponse | null;
      if (cancelled || failed || !baseRes || baseRes.type !== 'baseline') return;
      handlers.onProgress(++done, total);
      const result = assembleResult(input, screened, verified, baseRes.baseline, done, (Date.now() - t0) / 1000);
      shutdown();
      handlers.onResult(result);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  })();

  return {
    cancel() {
      cancelled = true;
      shutdown();
    },
  };
}
