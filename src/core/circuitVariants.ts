/**
 * Variantes (circuitos por capa k, sentido del agua) del espacio del optimizador. ARQUITECTURA 3.10.
 * Con k = 1 el sentido alternado no tiene efecto (un solo circuito por capa), así que solo se enumera 'none'.
 */
import type { OptimizerSettings } from '../shared/types';

export interface CircuitVariant { circuitsPerLayer: number; alternateFlow: 'none' | 'circuits'; }

export function circuitVariants(o: Pick<OptimizerSettings, 'circuitsPerLayerOptions' | 'alternateFlowOptions'>): CircuitVariant[] {
  const ks = o.circuitsPerLayerOptions && o.circuitsPerLayerOptions.length ? o.circuitsPerLayerOptions : [1];
  const alts = o.alternateFlowOptions && o.alternateFlowOptions.length ? o.alternateFlowOptions : ['none' as const];
  const out: CircuitVariant[] = [];
  for (const k of ks)
    for (const alt of alts) {
      if (k <= 1 && alt !== 'none') continue;
      out.push({ circuitsPerLayer: Math.max(1, Math.round(k)), alternateFlow: alt });
    }
  return out.length ? out : [{ circuitsPerLayer: 1, alternateFlow: 'none' }];
}
