/// <reference lib="webworker" />
/** Worker del optimizador: evalúa un candidato (o el baseline) y devuelve solo el resumen, sin snapshots. */
import { evaluateBaseline, evaluateCandidate, type OptimizerRequest, type OptimizerResponse } from '../core/optimizer';

function post(msg: OptimizerResponse): void {
  (self as unknown as { postMessage(m: unknown): void }).postMessage(msg);
}

self.onmessage = (e: MessageEvent<OptimizerRequest>) => {
  const m = e.data;
  try {
    if (m.type === 'eval') post({ type: 'done', id: m.id, candidate: evaluateCandidate(m.input, m.spec, m.mode) });
    else if (m.type === 'baseline') post({ type: 'baseline', id: m.id, baseline: evaluateBaseline(m.input) });
  } catch (err) {
    post({ type: 'error', id: m.id, message: err instanceof Error ? err.message : String(err) });
  }
};
