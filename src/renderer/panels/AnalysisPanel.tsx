import type { ScenarioId } from '../../shared/types';
import { estimateCells, validateProject } from '../validation';
import { useProjectActions, useRunAnalysis, useStore } from '../store';
import { NumField, Section } from './fields';

const NAMES: Record<ScenarioId, string> = {
  sinEnfriamiento: 'Sin enfriamiento',
  conEnfriamiento: 'Con enfriamiento',
};

export function AnalysisPanel() {
  const { state } = useStore();
  const act = useProjectActions();
  const { run, cancel } = useRunAnalysis();
  const p = state.project;
  const errors = validateProject(p);
  const cells = estimateCells(p);
  const tooBig = cells > 4_000_000;
  const blocked = errors.length > 0 || tooBig || state.running;
  const coolOff = !p.cooling.enabled;
  const s = p.settings;
  const c = p.criteria;
  return (
    <Section title="5. Análisis" open>
      <NumField label="Duración" unit="h" value={s.durationH} minExclusive onChange={(v) => act.patchSettings({ durationH: v })} />
      <NumField label="Paso de tiempo dt" unit="h" value={s.dtH} minExclusive onChange={(v) => act.patchSettings({ dtH: v })} />
      <NumField label="Tamaño de celda dx" unit="m" value={s.dx} minExclusive onChange={(v) => act.patchSettings({ dx: v })} />
      <NumField label="Snapshots cada" unit="h" value={s.snapshotEveryH} minExclusive onChange={(v) => act.patchSettings({ snapshotEveryH: v })} />
      <div className={`hint ${tooBig ? 'msg-error' : ''}`}>
        Malla estimada: {cells.toLocaleString('es')} celdas{tooBig ? ' (demasiado grande: aumente dx)' : ''}
      </div>
      <h4>Criterios</h4>
      <NumField label="T máxima (ACI 301)" unit="°C" value={c.maxTemperature} onChange={(v) => act.patchCriteria({ maxTemperature: v })} />
      <NumField label="Diferencial máx. (ACI 301)" unit="°C" value={c.maxDifferential} onChange={(v) => act.patchCriteria({ maxDifferential: v })} />
      <NumField label="I_cr mínimo (JCI)" unit="–" value={c.minCrackIndex} onChange={(v) => act.patchCriteria({ minCrackIndex: v })} />
      {errors.length > 0 && (
        <ul className="msg-error">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <div className="run-buttons">
        <button className="btn big" disabled={blocked} onClick={() => run(['sinEnfriamiento'])}>
          1 · Análisis previo SIN enfriamiento
        </button>
        <button className="btn big" disabled={blocked || coolOff} title={coolOff ? 'Active el enfriamiento (sección 4)' : ''} onClick={() => run(['conEnfriamiento'])}>
          2 · Análisis CON enfriamiento
        </button>
        <button className="btn big primary" disabled={blocked || coolOff} onClick={() => run(['sinEnfriamiento', 'conEnfriamiento'])}>
          Ejecutar ambos
        </button>
        {state.running && (
          <button className="btn" onClick={cancel}>
            Cancelar
          </button>
        )}
      </div>
      {(Object.keys(state.progress) as ScenarioId[]).map((sc) => (
        <div key={sc} className="progress-row">
          <span>{NAMES[sc]}</span>
          <progress max={1} value={state.progress[sc] ?? 0} />
          <span>{Math.round((state.progress[sc] ?? 0) * 100)} %</span>
        </div>
      ))}
      {state.error && <p className="msg-error">Error: {state.error}</p>}
    </Section>
  );
}
