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
  OptimizerCandidate,
  OptimizerResult,
  OptimizerSettings,
  PourStage,
  StageSettings,
  PipeCircuit,
  PipeLayoutParams,
  PipeSpec,
  ProjectInput,
  ScenarioId,
  ScenarioResult,
  Sensor,
  SensorSettings,
  FieldValidationSettings,
  SoilProps,
  StressSettings,
} from '../shared/types';
import { createDefaultProject, defaultFaces, defaultFieldValidation, defaultStressSettings } from './defaults';
import { deserializeProject, serializeProject } from './projectIO';
import { runAnalysis } from './analysisClient';
import type { RunHandle } from './analysisClient';
import { applyCandidateToProject } from './optimizerUi';
import { runOptimizer } from './optimizerClient';

export type PickMode = 'none' | 'inlet' | 'outlet';

export interface AppState {
  project: ProjectInput;
  results: Partial<Record<ScenarioId, ScenarioResult>>;
  /** true si el proyecto cambió después de calcular los resultados. */
  stale: boolean;
  visibleScenario: ScenarioId;
  snapshotIndex: number;
  /** Animación del visor 3D (§4.4): el mismo estado para el reproductor del panel derecho y la barra del visor. */
  playing: boolean;
  /** Velocidad de reproducción (× la base de 1 snapshot / 250 ms). */
  animSpeed: number;
  animLoop: boolean;
  pickMode: PickMode;
  running: boolean;
  progress: Partial<Record<ScenarioId, number>>;
  error: string | null;
  previewCircuits: PipeCircuit[];
  previewLength: number; // m
  /** Se incrementa para forzar la reubicación automática de termocuplas. */
  sensorNonce: number;
  /** Etapas efectivas (assignStages) de la vista previa, ordenadas por colocación. */
  previewStages: PourStage[];
  /** Optimizador del enfriamiento: último resultado (no se guarda en el proyecto). */
  opt: OptState;
}

export interface OptState {
  running: boolean;
  done: number;
  total: number;
  /** Último candidato evaluado (progreso). */
  last: OptimizerCandidate | null;
  result: OptimizerResult | null;
  error: string | null;
  /** id del candidato aplicado al proyecto (null si ninguno). */
  appliedId: string | null;
  /** true si el proyecto cambió después de calcular el resultado. */
  stale: boolean;
}

export const initialOptState = (): OptState => ({ running: false, done: 0, total: 0, last: null, result: null, error: null, appliedId: null, stale: false });

export type Action =
  | { type: 'project/replace'; project: ProjectInput }
  | { type: 'project/update'; fn: (p: ProjectInput) => ProjectInput }
  | { type: 'field/patch'; patch: Partial<FieldValidationSettings> }
  | { type: 'view/scenario'; scenario: ScenarioId }
  | { type: 'view/snapshot'; index: number }
  | { type: 'anim/play'; playing: boolean }
  | { type: 'anim/speed'; speed: number }
  | { type: 'anim/loop'; loop: boolean }
  | { type: 'pick/set'; mode: PickMode }
  | { type: 'run/start'; scenarios: ScenarioId[] }
  | { type: 'run/progress'; scenario: ScenarioId; fraction: number }
  | { type: 'run/result'; result: ScenarioResult; sensors?: Sensor[] }
  | { type: 'sensors/set'; sensors: Sensor[] }
  | { type: 'sensors/relocate' }
  | { type: 'run/finish' }
  | { type: 'run/error'; message: string }
  | { type: 'preview/set'; circuits: PipeCircuit[]; length: number; stages?: PourStage[] }
  | { type: 'opt/start' }
  | { type: 'opt/progress'; done: number; total: number; last?: OptimizerCandidate }
  | { type: 'opt/result'; result: OptimizerResult }
  | { type: 'opt/error'; message: string }
  | { type: 'opt/cancel' }
  | { type: 'opt/apply'; candidate: OptimizerCandidate };

export function initialState(project: ProjectInput = createDefaultProject()): AppState {
  return {
    project,
    results: {},
    stale: false,
    visibleScenario: 'sinEnfriamiento',
    snapshotIndex: 0,
    playing: false,
    animSpeed: 1,
    animLoop: true,
    pickMode: 'none',
    running: false,
    progress: {},
    error: null,
    previewCircuits: [],
    previewLength: 0,
    sensorNonce: 0,
    previewStages: [],
    opt: initialOptState(),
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
      return {
        ...s,
        project: a.fn(s.project),
        stale: Object.keys(s.results).length > 0 ? true : s.stale,
        opt: s.opt.result && !s.opt.stale ? { ...s.opt, stale: true } : s.opt,
      };
    case 'field/patch':
      // La validación en campo no altera el cálculo: no marca los resultados como desactualizados.
      return { ...s, project: { ...s.project, fieldValidation: { ...(s.project.fieldValidation ?? defaultFieldValidation(s.project.cooling.enabled)), ...a.patch } } };
    case 'view/scenario':
      return { ...s, visibleScenario: a.scenario, snapshotIndex: peakIndex(s.results[a.scenario]), playing: false };
    case 'view/snapshot':
      return { ...s, snapshotIndex: a.index };
    case 'anim/play':
      return s.playing === a.playing ? s : { ...s, playing: a.playing };
    case 'anim/speed':
      return { ...s, animSpeed: a.speed };
    case 'anim/loop':
      return { ...s, animLoop: a.loop };
    case 'pick/set':
      return { ...s, pickMode: a.mode };
    case 'run/start': {
      const results = { ...s.results };
      const progress: AppState['progress'] = {};
      for (const sc of a.scenarios) {
        delete results[sc];
        progress[sc] = 0;
      }
      return { ...s, results, progress, running: true, error: null, playing: false };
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
        playing: false,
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
      return { ...s, previewCircuits: a.circuits, previewLength: a.length, previewStages: a.stages ?? s.previewStages };
    case 'opt/start':
      return { ...s, opt: { ...initialOptState(), running: true } };
    case 'opt/progress':
      return { ...s, opt: { ...s.opt, done: a.done, total: a.total, last: a.last ?? s.opt.last } };
    case 'opt/result':
      return { ...s, opt: { ...s.opt, running: false, result: a.result, done: a.result.evaluations, error: null, stale: false, appliedId: null } };
    case 'opt/error':
      return { ...s, opt: { ...s.opt, running: false, error: a.message } };
    case 'opt/cancel':
      return { ...s, opt: { ...s.opt, running: false } };
    case 'opt/apply':
      // Escribe el diseño en el proyecto (marca los resultados del análisis como desactualizados).
      return {
        ...s,
        project: applyCandidateToProject(s.project, a.candidate),
        stale: Object.keys(s.results).length > 0 ? true : s.stale,
        opt: { ...s.opt, appliedId: a.candidate.id },
      };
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

/** Como `useStore` pero devuelve null fuera de StoreProvider (visor de demostración). */
export function useOptionalStore(): Ctx | null {
  return useContext(StoreContext);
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
      patchStages: (c: Partial<StageSettings>) => update((p) => ({ ...p, stages: { ...p.stages, ...c } })),
      patchOptimizer: (c: Partial<OptimizerSettings>) => update((p) => ({ ...p, optimizer: { ...p.optimizer, ...c } })),
      patchStress: (c: Partial<StressSettings>) => update((p) => ({ ...p, stress: { ...(p.stress ?? defaultStressSettings()), ...c } })),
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

/** Ejecuta el optimizador (pool de workers) y despacha progreso/resultado. */
export function useRunOptimizer() {
  const { state, dispatch } = useStore();
  const handle = useRef<{ cancel(): void } | null>(null);
  const run = useCallback(() => {
    handle.current?.cancel();
    dispatch({ type: 'opt/start' });
    handle.current = runOptimizer(state.project, {
      onProgress: (done, total, last) => dispatch({ type: 'opt/progress', done, total, last }),
      onResult: (result) => dispatch({ type: 'opt/result', result }),
      onError: (message) => dispatch({ type: 'opt/error', message }),
    });
  }, [state.project, dispatch]);
  const cancel = useCallback(() => {
    handle.current?.cancel();
    handle.current = null;
    dispatch({ type: 'opt/cancel' });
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
