import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { FaceId } from '../../shared/types';
import { voxelize } from '../../core/voxelize';
import { generatePipeLayoutDetailed, validatePipeLayout } from '../../core/pipeLayout';
import { placeSensors } from '../../core/sensors';
import { assignStages } from '../../core/stages';
import { FACE_IDS, FACE_LABELS } from '../defaults';
import { useProjectActions, useStore } from '../store';
import { CheckField, NumField, SelectField, Section } from './fields';

// Aviso del trazado (sin circuitos o con violaciones de recubrimiento), compartido entre el hook de vista previa y el panel.
let pipeWarning: string | null = null;
const warnSubs = new Set<() => void>();
function setPipeWarning(w: string | null) { if (w !== pipeWarning) { pipeWarning = w; warnSubs.forEach((f) => f()); } }
const usePipeWarning = () => useSyncExternalStore((f) => { warnSubs.add(f); return () => { warnSubs.delete(f); }; }, () => pipeWarning);

/** Resumen 'n circuitos por capa' (valor común o rango) de los circuitos de la vista previa. */
function perLayerSummary(cs: { id: string; layer?: number; stage?: number }[]): string {
  const m = new Map<string, number>();
  for (const c of cs) { const k = `${c.stage ?? 0}:${c.layer ?? 0}`; m.set(k, (m.get(k) ?? 0) + 1); }
  const v = [...m.values()];
  return Math.min(...v) === Math.max(...v) ? `${v[0]}` : `${Math.min(...v)}–${Math.max(...v)}`;
}

const faceOptions = FACE_IDS.map((f) => ({ value: f, label: FACE_LABELS[f] }));

/**
 * Recalcula con debounce de 300 ms (hilo principal) la vista previa del trazado (voxelize + generatePipeLayout)
 * y, si sensorSettings.autoPlace, la ubicación de termocuplas (placeSensors). Las termocuplas se guardan con
 * 'sensors/set', que no marca el proyecto como modificado (no hay ciclo de renders: la clave no incluye sensors).
 */
export function usePipePreview() {
  const { state, dispatch } = useStore();
  const { bodies, soil, settings, cooling, faces, sensorSettings, stages, placementTemperature } = state.project;
  const key = JSON.stringify([soil, settings.dx, cooling.enabled, cooling.layout, faces, sensorSettings, state.sensorNonce, stages, placementTemperature]);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const sel = bodies.filter((b) => b.selected);
      if (sel.length === 0 || !(settings.dx > 0)) {
        dispatch({ type: 'preview/set', circuits: [], length: 0, stages: [] });
        setPipeWarning(null);
        if (sensorSettings.autoPlace) dispatch({ type: 'sensors/set', sensors: [] });
        return;
      }
      try {
        const grid = voxelize(sel, settings.dx, soil);
        // Etapas efectivas (llena grid.stageOf): el trazado y las termocuplas de la vista previa son por etapa, como en el análisis.
        const eff = assignStages(grid, sel, state.project);
        const lay = cooling.enabled ? generatePipeLayoutDetailed(grid, cooling.layout, { outerDiameter: cooling.pipe.outerDiameter }) : { circuits: [], warnings: [] as string[] };
        const circuits = lay.circuits;
        let length = 0;
        for (const c of circuits)
          for (let i = 1; i < c.points.length; i++) {
            const a = c.points[i - 1];
            const b = c.points[i];
            length += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
          }
        dispatch({ type: 'preview/set', circuits, length, stages: eff });
        const viol = cooling.enabled && circuits.length ? validatePipeLayout(grid, circuits, { ...cooling.layout, outerDiameter: cooling.pipe.outerDiameter }).violations.length : 0;
        setPipeWarning(!cooling.enabled ? null : !circuits.length ? 'No hay región del concreto con el recubrimiento indicado: reduzca el recubrimiento o el espaciamiento.' : viol ? `Aviso: ${viol} puntos del trazado quedan a menos del recubrimiento o del despeje mínimo entre tuberías.` : lay.warnings.length ? lay.warnings.slice(0, 3).join(' ') : null);
        if (sensorSettings.autoPlace) dispatch({ type: 'sensors/set', sensors: placeSensors(grid, faces, circuits, sensorSettings) });
      } catch {
        dispatch({ type: 'preview/set', circuits: [], length: 0, stages: [] });
      }
    }, 300);
    return () => window.clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodies, key]);
}

export function CoolingPanel() {
  const { state, dispatch } = useStore();
  const act = useProjectActions();
  const c = state.project.cooling;
  const L = c.layout;
  const off = !c.enabled;
  const warn = usePipeWarning();
  const pick = (mode: 'inlet' | 'outlet') =>
    dispatch({ type: 'pick/set', mode: state.pickMode === mode ? 'none' : mode });

  return (
    <Section title="4. Enfriamiento con tuberías">
      <CheckField label="Activar sistema de enfriamiento" checked={c.enabled} onChange={(v) => act.patchCooling({ enabled: v })} />
      <h4>Tubería</h4>
      <NumField label="Diámetro interior D_i" unit="m" value={c.pipe.innerDiameter} minExclusive disabled={off} onChange={(v) => act.patchPipe({ innerDiameter: v })} />
      <NumField
        label="Diámetro exterior D_o"
        unit="m"
        value={c.pipe.outerDiameter}
        minExclusive
        disabled={off}
        error={c.pipe.outerDiameter > c.pipe.innerDiameter ? null : 'D_o debe ser > D_i'}
        onChange={(v) => act.patchPipe({ outerDiameter: v })}
      />
      <NumField label="Conductividad k (HDPE 0.4, acero 45)" unit="W/(m·K)" value={c.pipe.pipeConductivity} minExclusive disabled={off} onChange={(v) => act.patchPipe({ pipeConductivity: v })} />
      <h4>Operación</h4>
      <NumField label="Caudal por circuito" unit="L/min" value={c.flowLpm} minExclusive disabled={off} onChange={(v) => act.patchCooling({ flowLpm: v })} />
      <NumField label="T del agua de entrada" unit="°C" value={c.inletTemperature} min={0} disabled={off} onChange={(v) => act.patchCooling({ inletTemperature: v })} />
      <NumField label="Inicio" unit="h" value={c.startH} disabled={off} onChange={(v) => act.patchCooling({ startH: v })} />
      <NumField label="Fin" unit="h" value={c.endH} disabled={off} error={c.endH > c.startH ? null : 'Fin debe ser > inicio'} onChange={(v) => act.patchCooling({ endH: v })} />
      <NumField label="Invertir flujo cada (0 = nunca)" unit="h" value={c.reverseEveryH} disabled={off} onChange={(v) => act.patchCooling({ reverseEveryH: v })} />
      <h4>Trazado</h4>
      <NumField label="Espaciamiento horizontal" unit="m" value={L.spacing} minExclusive disabled={off} onChange={(v) => act.patchLayout({ spacing: v })} />
      <NumField label="Espaciamiento entre capas" unit="m" value={L.layerSpacing} minExclusive disabled={off} onChange={(v) => act.patchLayout({ layerSpacing: v })} />
      <NumField label="Recubrimiento" unit="m" value={L.cover} disabled={off} onChange={(v) => act.patchLayout({ cover: v })} />
      <SelectField label="Eje de los tramos" value={L.runAxis} disabled={off} options={[{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }]} onChange={(v) => act.patchLayout({ runAxis: v })} />
      <SelectField
        label="Circuitos"
        value={L.circuitMode}
        disabled={off}
        options={[
          { value: 'perLayer', label: 'Uno por capa' },
          { value: 'series', label: 'En serie (todas las capas)' },
        ]}
        onChange={(v) => act.patchLayout({ circuitMode: v })}
      />
      <NumField
        label="Circuitos por capa"
        value={L.circuitsPerLayer ?? 1}
        min={1}
        max={6}
        disabled={off}
        title="La capa se divide en franjas contiguas de líneas; cada franja es un serpentín independiente con su propia entrada y salida."
        onChange={(v) => act.patchLayout({ circuitsPerLayer: Math.min(6, Math.max(1, Math.round(v))) })}
      />
      <SelectField
        label="Sentido del agua"
        value={L.alternateFlow ?? 'none'}
        disabled={off}
        options={[
          { value: 'none', label: 'Todos igual' },
          { value: 'circuits', label: 'Alternar circuitos vecinos (contraflujo)' },
          { value: 'layers', label: 'Alternar por capa' },
          { value: 'both', label: 'Damero' },
        ]}
        onChange={(v) => act.patchLayout({ alternateFlow: v })}
      />
      <NumField label="Tramo hasta manifold" unit="m" value={L.stubLength} disabled={off} onChange={(v) => act.patchLayout({ stubLength: v })} />
      <h4>Entrada y salida</h4>
      {(['inlet', 'outlet'] as const).map((mode) => {
        const key = mode === 'inlet' ? 'inletFace' : 'outletFace';
        const active = state.pickMode === mode;
        return (
          <div key={mode} className="pick-row">
            <SelectField
              label={mode === 'inlet' ? 'Entrada' : 'Salida'}
              value={L[key] as FaceId}
              disabled={off}
              options={faceOptions}
              onChange={(v) => act.patchLayout({ [key]: v })}
            />
            <button className={`btn ${active ? 'active' : ''}`} disabled={off} onClick={() => pick(mode)}>
              {active ? 'Haga clic en una cara del visor… (cancelar)' : 'Elegir en el visor'}
            </button>
          </div>
        );
      })}
      <div className="precheck">
        <strong>Vista previa del trazado</strong>
        <div>Longitud total de tubería: {state.previewLength.toFixed(1)} m</div>
        <div>Número de circuitos: {state.previewCircuits.length}</div>
        {state.previewCircuits.length > 0 && <div>Circuitos por capa: {perLayerSummary(state.previewCircuits)}</div>}
        {state.previewCircuits.length > 0 && <div>Caudal total = {state.previewCircuits.length} × {c.flowLpm} = {(state.previewCircuits.length * c.flowLpm).toFixed(0)} L/min</div>}
        {c.enabled && warn && <div className="msg-error">{warn}</div>}
      </div>
    </Section>
  );
}
