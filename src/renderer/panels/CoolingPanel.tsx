import { useEffect, useRef } from 'react';
import type { FaceId } from '../../shared/types';
import { voxelize } from '../../core/voxelize';
import { generatePipeLayout } from '../../core/pipeLayout';
import { FACE_IDS, FACE_LABELS } from '../defaults';
import { useProjectActions, useStore } from '../store';
import { CheckField, NumField, SelectField, Section } from './fields';

const faceOptions = FACE_IDS.map((f) => ({ value: f, label: FACE_LABELS[f] }));

/** Recalcula la vista previa del trazado (voxelize + generatePipeLayout) con debounce de 300 ms en el hilo principal. */
export function usePipePreview() {
  const { state, dispatch } = useStore();
  const { bodies, soil, settings, cooling } = state.project;
  const key = JSON.stringify([soil, settings.dx, cooling.enabled, cooling.layout]);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const sel = bodies.filter((b) => b.selected);
      if (!cooling.enabled || sel.length === 0 || !(settings.dx > 0)) {
        dispatch({ type: 'preview/set', circuits: [], length: 0 });
        return;
      }
      try {
        const grid = voxelize(sel, settings.dx, soil);
        const circuits = generatePipeLayout(grid, cooling.layout);
        let length = 0;
        for (const c of circuits)
          for (let i = 1; i < c.points.length; i++) {
            const a = c.points[i - 1];
            const b = c.points[i];
            length += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
          }
        dispatch({ type: 'preview/set', circuits, length });
      } catch {
        dispatch({ type: 'preview/set', circuits: [], length: 0 });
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
      </div>
    </Section>
  );
}
