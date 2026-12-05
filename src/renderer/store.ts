/** Estado global de la aplicación: useReducer + Context. */
import { createContext, createElement, useCallback, useContext, useMemo, useReducer, useRef } from 'react';
import type { ReactNode } from 'react';
import type {
  Climate,
  CoolingDesign,
  Criteria,
  AnalysisSettings,
  FaceBC,
  FaceId,
  MixDesign,
  PipeCircuit,
  PipeLayoutParams,
  PipeSpec,
  ProjectInput,
  ScenarioId,
  ScenarioResult,
  Sensor,
  SensorSettings,
  SoilProps,
} from '../shared/types';
import { createDefaultProject, defaultFaces } from './defaults';
import { deserializeProject, serializeProject } from './projectIO';
import { runAnalysis } from './analysisClient';
import type { RunHandle } from './analysisClient';

export type PickMode = 'none' | 'inlet' | 'outlet';

export interface AppState {
  project: ProjectInput;
  results: Partial<Record<ScenarioId, ScenarioResult>>;
  /** true si el proyecto cambió después de calcular los resultados. */
  stale: boolean;
  visibleScenario: ScenarioId;
  snapshotIndex: number;
  pickMode: PickMode;
  running: boolean;
  progress: Partial<Record<ScenarioId, number>>;
  error: string | null;
  previewCircuits: PipeCircuit[];
  previewLength: number; // m
  /** Se incrementa para forzar la reubicación automática de termocuplas. */
  sensorNonce: number;
}

export type Action =
  | { type: 'project/replace'; project: ProjectInput }
  | { type: 'project/update'; fn: (p: ProjectInput) => ProjectInput }
  | { type: 'view/scenario'; scenario: ScenarioId }
  | { type: 'view/snapshot'; index: number }
  | { type: 'pick/set'; mode: PickMode }
  | { type: 'run/start'; scenarios: ScenarioId[] }
  | { type: 'run/progress'; scenario: ScenarioId; fraction: number }
  | { type: 'run/result'; result: ScenarioResult; sensors?: Sensor[] }
  | { type: 'sensors/set'; sensors: Sensor[] }
  | { type: 'sensors/relocate' }
  | { type: 'run/finish' }
  | { type: 'run/error'; message: string }
  | { type: 'preview/set'; circuits: PipeCircuit[]; length: number };

export function initialState(project: ProjectInput = createDefaultProject()): AppState {
  return {
    project,
    results: {},
    stale: false,
    visibleScenario: 'sinEnfriamiento',
    snapshotIndex: 0,
    pickMode: 'none',
    running: false,
    progress: {},
    error: null,
    previewCircuits: [],
    previewLength: 0,
    sensorNonce: 0,
  };
}

/** Índice del snapshot más cercano al instante del pico de temperatura. */
function peakIndex(r: ScenarioResult | undefined): number {
  if (!r || !r.snapshots.length) return 0;
  let best = 0;
  for (let i = 1; i < r.snapshots.length; i++) {
    if (Math.abs(r.snapshots[i].timeH - r.peak.timeH) < Math.abs(r.snapshots[best].timeH - r.peak.timeH)) best = i;
  }
  return best;
}

export function reducer(s: AppState, a: Action): AppState {
  switch (a.type) {
    case 'project/replace':
      return { ...initialState(a.project) };
    case 'project/update':
      return { ...s, project: a.fn(s.project), stale: Object.keys(s.results).length > 0 ? true : s.stale };
    case 'view/scenario':
      return { ...s, visibleScenario: a.scenario, snapshotIndex: peakIndex(s.results[a.scenario]) };
    case 'view/snapshot':
      return { ...s, snapshotIndex: a.index };
    case 'pick/set':
      return { ...s, pickMode: a.mode };
    case 'run/start': {
      const results = { ...s.results };
      const progress: AppState['progress'] = {};
      for (const sc of a.scenarios) {
        delete results[sc];
        progress[sc] = 0;
      }
      return { ...s, results, progress, running: true, error: null };
    }
    case 'run/progress':
      return { ...s, progress: { ...s.progress, [a.scenario]: a.fraction } };
    case 'run/result':
      return {
        ...s,
        results: { ...s.results, [a.result.scenario]: a.result },
        progress: { ...s.progress, [a.result.scenario]: 1 },
        visibleScenario: a.result.scenario,
        snapshotIndex: peakIndex(a.result),
        stale: false,
        // Termocuplas realmente usadas por el worker (misma malla y trazado); no marca el proyecto como modificado.
        project: a.sensors ? { ...s.project, sensors: a.sensors } : s.project,
      };
    case 'sensors/set':
      return { ...s, project: { ...s.project, sensors: a.sensors } };
    case 'sensors/relocate':
      return { ...s, sensorNonce: s.sensorNonce + 1 };
    case 'run/finish':
      return { ...s, running: false };
    case 'run/error':
      return { ...s, running: false, error: a.message };
    case 'preview/set':
      return { ...s, previewCircuits: a.circuits, previewLength: a.length };
  }
}

interface Ctx {
  state: AppState;
  dispatch: (a: Action) => void;
}
const StoreContext = createContext<Ctx | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, () => initialState());
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return createElement(StoreContext.Provider, { value }, children);
}

export function useStore(): Ctx {
  const c = useContext(StoreContext);
  if (!c) throw new Error('useStore fuera de StoreProvider');
  return c;
}

/** Acciones de edición del proyecto (inmutables). */
export function useProjectActions() {
  const { dispatch } = useStore();
  return useMemo(() => {
    const update = (fn: (p: ProjectInput) => ProjectInput) => dispatch({ type: 'project/update', fn });
    return {
      update,
      patch: (partial: Partial<ProjectInput>) => update((p) => ({ ...p, ...partial })),
      patchMix: (m: Partial<MixDesign>) => update((p) => ({ ...p, mix: { ...p.mix, ...m } })),
      patchClimate: (c: Partial<Climate>) => update((p) => ({ ...p, climate: { ...p.climate, ...c } })),
      patchSoil: (c: Partial<SoilProps>) =>
        update((p) => {
          const soil = { ...p.soil, ...c };
          // La cara inferior es 'suelo' si hay suelo modelado (el fondo del suelo tiene T fija) y 'expuesta' si se desactiva.
          const faces =
            c.enabled !== undefined && c.enabled !== p.soil.enabled
              ? p.faces.map((f) =>
                  f.face === '-z'
                    ? { ...f, kind: soil.enabled ? ('suelo' as const) : ('expuesta' as const), contactTemperature: soil.deepTemperature }
                    : f,
                )
              : p.faces;
          return { ...p, soil, faces };
        }),
      patchFace: (face: FaceId, f: Partial<FaceBC>) =>
        update((p) => ({ ...p, faces: p.faces.map((x) => (x.face === face ? { ...x, ...f } : x)) })),
      patchCooling: (c: Partial<CoolingDesign>) => update((p) => ({ ...p, cooling: { ...p.cooling, ...c } })),
      patchPipe: (c: Partial<PipeSpec>) =>
        update((p) => ({ ...p, cooling: { ...p.cooling, pipe: { ...p.cooling.pipe, ...c } } })),
      patchLayout: (c: Partial<PipeLayoutParams>) =>
        update((p) => ({ ...p, cooling: { ...p.cooling, layout: { ...p.cooling.layout, ...c } } })),
      patchSettings: (c: Partial<AnalysisSettings>) => update((p) => ({ ...p, settings: { ...p.settings, ...c } })),
      setFace: (bc: FaceBC) => update((p) => ({ ...p, faces: p.faces.map((x) => (x.face === bc.face ? bc : x)) })),
      patchSensorSettings: (c: Partial<SensorSettings>) =>
        update((p) => ({ ...p, sensorSettings: { ...p.sensorSettings, ...c } })),
      /** Edición manual de una termocupla: la marca como manual y desactiva la ubicación automática. */
      patchSensor: (id: string, c: Partial<Sensor>) =>
        update((p) => ({
          ...p,
          sensors: p.sensors.map((x) => (x.id === id ? { ...x, ...c, auto: false } : x)),
          sensorSettings: { ...p.sensorSettings, autoPlace: false },
        })),
      patchCriteria: (c: Partial<Criteria>) => update((p) => ({ ...p, criteria: { ...p.criteria, ...c } })),
    };
  }, [dispatch]);
}

/** Ejecuta el análisis en el worker y despacha progreso/resultados. */
export function useRunAnalysis() {
  const { state, dispatch } = useStore();
  const handle = useRef<RunHandle | null>(null);
  const run = useCallback(
    (scenarios: ScenarioId[]) => {
      handle.current?.cancel();
      dispatch({ type: 'run/start', scenarios });
      handle.current = runAnalysis(state.project, scenarios, {
        onProgress: (scenario, fraction) => dispatch({ type: 'run/progress', scenario, fraction }),
        onResult: (result, sensors) => dispatch({ type: 'run/result', result, sensors }),
        onError: (message) => dispatch({ type: 'run/error', message }),
        onDone: () => dispatch({ type: 'run/finish' }),
      });
    },
    [state.project, dispatch],
  );
  const cancel = useCallback(() => {
    handle.current?.cancel();
    handle.current = null;
    dispatch({ type: 'run/finish' });
  }, [dispatch]);
  return { run, cancel };
}

// ─────────── Guardar / abrir proyecto ───────────

export function saveProjectFile(project: ProjectInput): void {
  const blob = new Blob([serializeProject(project)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${project.name.replace(/[^\w\-. ]+/g, '_') || 'proyecto'}.concretemass.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function openProjectFile(file: File): Promise<ProjectInput> {
  return deserializeProject(await file.text());
}

export { defaultFaces };
