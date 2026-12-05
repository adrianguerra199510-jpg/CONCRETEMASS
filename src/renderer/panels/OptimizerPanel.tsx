import type { OptimizerSettings } from '../../shared/types';
import { countCandidates, estimateSeconds, fmtDuration, poolWorkers } from '../optimizerUi';
import { validateProject } from '../validation';
import { useProjectActions, useRunOptimizer, useStore } from '../store';
import { CheckField, ListField, NumField, Section } from './fields';

type Mode = OptimizerSettings['circuitModes'][number];

/** Panel "8. Optimizador del enfriamiento" (ARQUITECTURA §4.2). Los resultados se muestran en el panel derecho. */
export function OptimizerPanel() {
  const { state } = useStore();
  const act = useProjectActions();
  const { run, cancel } = useRunOptimizer();
  const o = state.project.optimizer;
  const opt = state.opt;
  const runs = countCandidates(o);
  const workers = poolWorkers();
  const est = estimateSeconds(runs, workers);
  const errors = validateProject({ ...state.project, cooling: { ...state.project.cooling, enabled: true } });
  const blocked = opt.running || runs === 0 || errors.length > 0;
  const setMode = (m: Mode, on: boolean) => {
    const next = on ? [...o.circuitModes, m] : o.circuitModes.filter((x) => x !== m);
    if (next.length > 0) act.patchOptimizer({ circuitModes: next });
  };
  /** Activa/desactiva un valor de una lista opcional del espacio (siempre queda al menos uno). */
  const toggle = <K extends 'circuitsPerLayerOptions' | 'alternateFlowOptions'>(key: K, val: NonNullable<OptimizerSettings[K]>[number], on: boolean, dflt: NonNullable<OptimizerSettings[K]>) => {
    const cur = (o[key] ?? dflt) as NonNullable<OptimizerSettings[K]>;
    const next = (on ? [...cur, val] : cur.filter((x) => x !== val)) as NonNullable<OptimizerSettings[K]>;
    if (next.length > 0) act.patchOptimizer({ [key]: next } as Partial<OptimizerSettings>);
  };
  const c = o.costs;
  const patchCosts = (x: Partial<OptimizerSettings['costs']>) => act.patchOptimizer({ costs: { ...c, ...x } });
  return (
    <Section title="8. Optimizador del enfriamiento">
      <p className="hint">
        Busca el diseño de menor costo que cumple los criterios del proyecto (sección 5). Cada combinación se evalúa con una malla gruesa y los mejores se verifican con la malla del análisis.
      </p>
      <h4>Espacio de búsqueda</h4>
      <ListField label="Espaciamientos" unit="m" values={o.spacings} minExclusive onChange={(v) => act.patchOptimizer({ spacings: v })} />
      <ListField label="Caudales por circuito" unit="L/min" values={o.flows} minExclusive onChange={(v) => act.patchOptimizer({ flows: v })} />
      <ListField label="T del agua de entrada" unit="°C" values={o.inletTemperatures} onChange={(v) => act.patchOptimizer({ inletTemperatures: v })} />
      <div className="field-label" style={{ marginTop: 4 }}>Circuitos</div>
      <CheckField label="Uno por capa" checked={o.circuitModes.includes('perLayer')} onChange={(v) => setMode('perLayer', v)} />
      <CheckField label="En serie (todas las capas)" checked={o.circuitModes.includes('series')} onChange={(v) => setMode('series', v)} />
      <div className="field-label" style={{ marginTop: 4 }}>Circuitos por capa</div>
      {[1, 2].map((k) => (
        <CheckField key={k} label={k === 1 ? '1 circuito por capa' : '2 circuitos por capa'} checked={(o.circuitsPerLayerOptions ?? [1]).includes(k)} onChange={(v) => toggle('circuitsPerLayerOptions', k, v, [1])} />
      ))}
      <div className="field-label" style={{ marginTop: 4 }}>Sentido del agua (solo con 2 circuitos)</div>
      <CheckField label="Todos igual" checked={(o.alternateFlowOptions ?? ['none']).includes('none')} onChange={(v) => toggle('alternateFlowOptions', 'none', v, ['none'])} />
      <CheckField label="Alternar circuitos vecinos (contraflujo)" checked={(o.alternateFlowOptions ?? ['none']).includes('circuits')} onChange={(v) => toggle('alternateFlowOptions', 'circuits', v, ['none'])} />
      <ListField label="Aislamiento adicional R (0 = ninguno)" unit="m²K/W" values={o.insulationOptions} onChange={(v) => act.patchOptimizer({ insulationOptions: v })} />
      <ListField label="T de colocación (pre-enfriamiento)" unit="°C" values={o.placementTemperatures} onChange={(v) => act.patchOptimizer({ placementTemperatures: v })} />
      <h4>Costos unitarios</h4>
      <NumField label="Tubería instalada" unit="$/m" value={c.pipePerM} onChange={(v) => patchCosts({ pipePerM: v })} />
      <NumField label="Por circuito (manifold, accesorios)" unit="$/circuito" value={c.perCircuit ?? 0} onChange={(v) => patchCosts({ perCircuit: v })} />
      <NumField label="Aislamiento" unit="$/m²" value={c.insulationPerM2} onChange={(v) => patchCosts({ insulationPerM2: v })} />
      <NumField label="Enfriar el agua" unit="$/kWh" value={c.chillingPerKWh} onChange={(v) => patchCosts({ chillingPerKWh: v })} />
      <NumField label="Pre-enfriamiento" unit="$/(°C·m³)" value={c.precoolingPerDegM3} onChange={(v) => patchCosts({ precoolingPerDegM3: v })} />
      <h4>Cribado y verificación</h4>
      <NumField label="Malla gruesa dx" unit="m" value={o.screeningDx} minExclusive onChange={(v) => act.patchOptimizer({ screeningDx: v })} />
      <NumField label="Paso de tiempo grueso" unit="h" value={o.screeningDtH} minExclusive onChange={(v) => act.patchOptimizer({ screeningDtH: v })} />
      <NumField label="Candidatos a verificar" unit="–" value={o.verifyTop} min={1} onChange={(v) => act.patchOptimizer({ verifyTop: Math.max(1, Math.round(v)) })} />

      <div className={`est-box ${runs > 400 ? 'warn' : ''}`} data-testid="opt-estimate">
        <b>{runs.toLocaleString('es')}</b> corridas · tiempo estimado ≈ <b>{fmtDuration(est)}</b> ({workers} worker{workers > 1 ? 's' : ''}, ≈ 1.5 s por corrida)
        {runs > 400 && <div>Más de 400 candidatos: reduzca las listas para acortar la búsqueda.</div>}
      </div>
      {errors.length > 0 && (
        <ul className="msg-error">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <div className="run-buttons">
        <button className="btn big primary" disabled={blocked} onClick={run}>
          Ejecutar optimizador
        </button>
        {opt.running && (
          <button className="btn" onClick={cancel}>
            Cancelar
          </button>
        )}
      </div>
      {(opt.running || (opt.total > 0 && !opt.result)) && (
        <div className="progress-row">
          <span>Evaluados</span>
          <progress max={Math.max(1, opt.total)} value={opt.done} />
          <span>
            {opt.done}/{opt.total}
          </span>
        </div>
      )}
      {opt.error && <p className="msg-error">Error: {opt.error}</p>}
      {opt.result && !opt.running && <p className="hint">Resultados en el panel derecho («Optimizador del enfriamiento»).</p>}
    </Section>
  );
}
