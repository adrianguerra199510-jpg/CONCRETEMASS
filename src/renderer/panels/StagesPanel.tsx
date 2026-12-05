import type { PourStage, StageMode } from '../../shared/types';
import { makeLiftStages } from '../../core/stages';
import { concreteBBox } from '../sensorUi';
import { STAGE_MODE_LABELS, durationWarning, stageColor } from '../stageUi';
import { useProjectActions, useStore } from '../store';
import { NumField, SelectField, Section } from './fields';

let counter = 0;
const newId = () => `stg-${Date.now().toString(36)}-${counter++}`;
const r3 = (v: number) => Number(v.toFixed(3));

/** Campo numérico compacto para tablas (sin etiqueta). */
function Cell({ value, onChange, min = 0 }: { value: number; onChange: (v: number) => void; min?: number }) {
  return <NumField label="" value={value} min={min} allowInfinity={false} onChange={onChange} />;
}

/** Panel "7. Etapas de vaciado" (ARQUITECTURA §4.2). */
export function StagesPanel() {
  const { state } = useStore();
  const act = useProjectActions();
  const p = state.project;
  const st = p.stages;
  const box = concreteBBox(p.bodies);
  const sel = p.bodies.filter((b) => b.selected);
  const patchStage = (i: number, c: Partial<PourStage>) =>
    act.patchStages({ stages: st.stages.map((s, k) => (k === i ? { ...s, ...c } : s)) });

  const genLifts = (lh = st.liftHeight, li = st.liftIntervalH) => {
    if (!box) return;
    act.patchStages({ stages: makeLiftStages(box.min[2], box.max[2], lh, li, p.placementTemperature) });
  };
  const perBody = (): PourStage[] =>
    sel.map((b, i) => ({
      id: newId(),
      name: `Etapa ${i + 1} — ${b.name}`,
      placementTimeH: i * st.liftIntervalH,
      placementTemperature: p.placementTemperature,
      bodyIds: [b.id],
    }));
  const setMode = (mode: StageMode) => {
    if (mode === st.mode) return;
    if (mode === 'capas' && box) {
      act.patchStages({ mode, stages: makeLiftStages(box.min[2], box.max[2], st.liftHeight, st.liftIntervalH, p.placementTemperature) });
    } else if (mode === 'elementos') {
      act.patchStages({ mode, stages: perBody() });
    } else act.patchStages({ mode, stages: mode === 'unico' ? st.stages : [] });
  };
  const bodyStage = (id: string) => st.stages.findIndex((s) => s.bodyIds?.includes(id));
  const assignBody = (id: string, k: number) =>
    act.patchStages({
      stages: st.stages.map((s, i) => {
        const ids = (s.bodyIds ?? []).filter((x) => x !== id);
        return { ...s, bodyIds: i === k ? [...ids, id] : ids };
      }),
    });
  const warn = st.mode === 'unico' ? null : durationWarning(st.stages, p.settings.durationH);

  return (
    <Section title="7. Etapas de vaciado">
      <SelectField
        label="Modo"
        value={st.mode}
        options={(Object.keys(STAGE_MODE_LABELS) as StageMode[]).map((m) => ({ value: m, label: STAGE_MODE_LABELS[m] }))}
        onChange={setMode}
      />
      {st.mode === 'unico' && <p className="hint">Todo el concreto se coloca a t = 0 con la temperatura de colocación del proyecto.</p>}

      {st.mode === 'capas' && (
        <>
          <NumField label="Altura de capa" unit="m" value={st.liftHeight} minExclusive onChange={(v) => act.patchStages({ liftHeight: v })} />
          <NumField label="Intervalo entre capas" unit="h" value={st.liftIntervalH} minExclusive onChange={(v) => act.patchStages({ liftIntervalH: v })} />
          <NumField label="T de colocación (proyecto)" unit="°C" value={p.placementTemperature} onChange={(v) => act.patch({ placementTemperature: v })} />
          <button className="btn" disabled={!box} onClick={() => genLifts()}>
            Generar capas
          </button>
          {st.stages.length === 0 && <p className="hint">Pulse «Generar capas» para crear las capas.</p>}
          {st.stages.length > 0 && (
            <table className="stage-table">
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>z mín (m)</th>
                  <th>z máx (m)</th>
                  <th>t (h)</th>
                  <th>T (°C)</th>
                </tr>
              </thead>
              <tbody>
                {st.stages.map((s, i) => (
                  <tr key={s.id}>
                    <td style={{ minWidth: 70 }}>
                      <span className="stage-dot" style={{ background: stageColor(i) }} />
                      <input type="text" style={{ width: 'calc(100% - 14px)' }} value={s.name} onChange={(e) => patchStage(i, { name: e.target.value })} />
                    </td>
                    <td><Cell value={r3(s.zMin ?? 0)} min={-1e6} onChange={(v) => patchStage(i, { zMin: v })} /></td>
                    <td><Cell value={r3(s.zMax ?? 0)} min={-1e6} onChange={(v) => patchStage(i, { zMax: v })} /></td>
                    <td><Cell value={s.placementTimeH} onChange={(v) => patchStage(i, { placementTimeH: v })} /></td>
                    <td><Cell value={s.placementTemperature} onChange={(v) => patchStage(i, { placementTemperature: v })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {st.mode === 'elementos' && (
        <>
          <NumField label="Intervalo sugerido entre etapas" unit="h" value={st.liftIntervalH} minExclusive onChange={(v) => act.patchStages({ liftIntervalH: v })} />
          <h4>Etapas</h4>
          <table className="stage-table">
            <thead>
              <tr>
                <th>Nombre</th>
                <th>t (h)</th>
                <th>T (°C)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {st.stages.map((s, i) => (
                <tr key={s.id}>
                  <td>
                    <span className="stage-dot" style={{ background: stageColor(i) }} />
                    <input type="text" style={{ width: 'calc(100% - 14px)' }} value={s.name} onChange={(e) => patchStage(i, { name: e.target.value })} />
                  </td>
                  <td><Cell value={s.placementTimeH} onChange={(v) => patchStage(i, { placementTimeH: v })} /></td>
                  <td><Cell value={s.placementTemperature} onChange={(v) => patchStage(i, { placementTemperature: v })} /></td>
                  <td>
                    <button className="btn" style={{ padding: '0 6px' }} title="Quitar etapa" onClick={() => act.patchStages({ stages: st.stages.filter((_, k) => k !== i) })}>
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            className="btn"
            onClick={() =>
              act.patchStages({
                stages: [
                  ...st.stages,
                  {
                    id: newId(),
                    name: `Etapa ${st.stages.length + 1}`,
                    placementTimeH: st.stages.length ? Math.max(...st.stages.map((s) => s.placementTimeH)) + st.liftIntervalH : 0,
                    placementTemperature: p.placementTemperature,
                    bodyIds: [],
                  },
                ],
              })
            }
          >
            Agregar etapa
          </button>
          <h4>Cuerpos</h4>
          <table className="stage-table">
            <thead>
              <tr>
                <th>Cuerpo</th>
                <th>Etapa</th>
              </tr>
            </thead>
            <tbody>
              {sel.map((b) => {
                const k = bodyStage(b.id);
                return (
                  <tr key={b.id}>
                    <td>{b.name}</td>
                    <td>
                      <select value={k} onChange={(e) => assignBody(b.id, Number(e.target.value))}>
                        <option value={-1}>(implícita, t = 0)</option>
                        {st.stages.map((s, i) => (
                          <option key={s.id} value={i}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="hint">Los cuerpos sin etapa se colocan a t = 0 con la T de colocación del proyecto.</p>
        </>
      )}
      {warn && <p className="msg-warn" data-testid="stage-duration-warning">{warn}</p>}
    </Section>
  );
}
