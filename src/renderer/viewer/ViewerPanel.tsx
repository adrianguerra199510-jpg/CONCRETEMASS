import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BBox, ConcreteBody, FaceBC, FaceId, PipeCircuit, PourStage, ScenarioId, ScenarioResult, Sensor, StageMode, Vec3 } from '../../shared/types';
import { sensorDimensions } from '../../core/sensors';
import { CONDITION_COLORS, CONDITION_LEGEND } from '../faceUi';
import { ROLE_COLORS, ROLE_LABELS, sensorTempAt } from '../sensorUi';
import { FaceContextMenu } from './FaceContextMenu';
import { stageColor } from '../stageUi';
import { ThermalViewer } from './ThermalViewer';
import type { AnimFrameInfo, ProbeInfo, ViewerStages } from './ThermalViewer';
import { FIELD_LABELS, JCI_BELOW_COLOR, JCI_LEVELS, sigmaCssGradient } from '../stressUi';
import type { FieldKind } from '../stressUi';
import { colormapCssGradient } from './colormap';
import { useOptionalStore } from '../store';
import { AnimationBar } from './AnimationBar';
import { ANIM_FIELD_LABELS, AnimationController, BASE_MS_PER_SNAPSHOT, playbackSignal, sigmaScale, temperatureRange, timelineMarks } from './animation';
import type { AnimField } from './animation';
import { downloadBlob, recordVideo, videoFileName } from './animationVideo';
import './viewer.css';
import { SectionIcon } from '../icons/SectionIcon';

export interface ViewerPanelProps {
  bodies: ConcreteBody[];
  circuits: PipeCircuit[];
  pipeOuterDiameter: number;
  inletFace: FaceId;
  outletFace: FaceId;
  showInletOutlet: boolean;
  result: ScenarioResult | null; // escenario mostrado
  snapshotIndex: number; // índice en result.snapshots
  pickMode: 'none' | 'inlet' | 'outlet';
  onFacePicked: (face: FaceId, mode: 'inlet' | 'outlet') => void;
  onCancelPick?: () => void;
  /** Condiciones de las 6 caras. */
  faces: FaceBC[];
  /** Se llama al aplicar una condición desde el menú contextual (clic derecho). */
  onFaceBCChange: (bc: FaceBC) => void;
  sensors: Sensor[];
  /** Caja envolvente del concreto analizado (para las medidas del tooltip). */
  concreteBox: BBox | null;
  /** Etapas efectivas (assignStages) y modo; con ≤ 1 etapa no hay visualización por etapa. */
  stages?: PourStage[];
  stageMode?: StageMode;
  /** I_cr mínimo del criterio (umbral de «Zonas con riesgo de fisura»). */
  minCrackIndex?: number;
}

type Axis = 'x' | 'y' | 'z';
interface Sec {
  on: boolean;
  pos: number;
  flip: boolean;
}

function bodiesBBox(bodies: ConcreteBody[]): BBox {
  const mn: Vec3 = [Infinity, Infinity, Infinity];
  const mx: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies)
    for (let i = 0; i < 3; i++) {
      mn[i] = Math.min(mn[i], b.bbox.min[i]);
      mx[i] = Math.max(mx[i], b.bbox.max[i]);
    }
  if (!bodies.length) return { min: [0, 0, 0], max: [1, 1, 1] };
  return { min: mn, max: mx };
}

/** Rango de colores del agua (°C): min/max de las temperaturas del agua en todos los snapshots, ignorando NaN. */
function waterRange(result: ScenarioResult | null): [number, number] | null {
  if (!result) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of result.snapshots) {
    for (const arr of s.waterTemperature ?? []) {
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  lo = Math.floor(lo);
  hi = Math.ceil(hi);
  if (hi <= lo) hi = lo + 1;
  return [lo, hi];
}

const fmtT = (h: number) => (Math.abs(h - Math.round(h)) < 0.05 ? String(Math.round(h)) : h.toFixed(1));
const GRADIENT = colormapCssGradient();
const SIGMA_GRADIENT = sigmaCssGradient();
const fmtMech = (kind: FieldKind, v: number) => (kind === 'sigma1' ? `σ₁ = ${v.toFixed(2)} MPa` : kind === 'temperature' ? `T = ${v.toFixed(1)} °C` : `${kind === 'riskIndex' ? 'mín I_cr' : 'I_cr'} = ${v >= 99 ? '> 10 (sin tracción)' : v.toFixed(2)}`);
const SECTION_LABEL: Record<Axis, string> = { x: 'Corte X', y: 'Corte Y', z: 'Corte Z' };

/** Comprueba que el navegador pueda crear un contexto WebGL (2 o 1). */
function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

/** Corte Y al centro por defecto al elegir por primera vez un campo mecánico (una vez por sesión). */
let autoSectionDone = false;
const MECH_FIELDS: AnimField[] = ['sigma1', 'crackIndex', 'cracking'];

const fmtV = (v: number, d: number) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const SCENARIO_NAMES: Record<ScenarioId, string> = { sinEnfriamiento: 'Sin enfriamiento', conEnfriamiento: 'Con enfriamiento' };

export function ViewerPanel(props: ViewerPanelProps) {
  const { bodies, circuits, pipeOuterDiameter, inletFace, outletFace, showInletOutlet, result, snapshotIndex, pickMode } =
    props;
  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ThermalViewer | null>(null);
  const cbRef = useRef(props.onFacePicked);
  cbRef.current = props.onFacePicked;

  const [collapsed, setCollapsed] = useState(false);
  const [opacity, setOpacity] = useState(1);
  const [sec, setSec] = useState<Record<Axis, Sec>>({
    x: { on: false, pos: 0.5, flip: false },
    y: { on: false, pos: 0.5, flip: false },
    z: { on: false, pos: 0.5, flip: false },
  });
  const [probe, setProbe] = useState<ProbeInfo | null>(null);
  const [field, setField] = useState<AnimField>('temperature');
  const [risk, setRisk] = useState(false);
  const [scaleInstant, setScaleInstant] = useState(false);
  const [accumulate, setAccumulate] = useState(false);
  const [smooth, setSmooth] = useState(true);
  const [surface, setSurface] = useState(true);
  const [pipesOn, setPipesOn] = useState(true); // estado del visor (no del proyecto)
  const [ioOn, setIoOn] = useState(true);
  const [elementMesh, setElementMesh] = useState(false);
  const [info, setInfo] = useState<AnimFrameInfo | null>(null);
  const [recProg, setRecProg] = useState<number | null>(null);
  const [recErr, setRecErr] = useState<string | null>(null);
  const cancelRec = useRef(false);
  // Estado de reproducción: el del store (compartido con el panel derecho) o, sin store (visor de demostración), local.
  const store = useOptionalStore();
  const dispatch = store?.dispatch;
  const [lPlaying, setLPlaying] = useState(false);
  const [lSpeed, setLSpeed] = useState(1);
  const [lLoop, setLLoop] = useState(true);
  const playing = store ? store.state.playing : lPlaying;
  const speed = store ? store.state.animSpeed : lSpeed;
  const loop = store ? store.state.animLoop : lLoop;
  const setPlaying = useCallback((b: boolean) => (dispatch ? dispatch({ type: 'anim/play', playing: b }) : setLPlaying(b)), [dispatch]);
  const setSpeed = useCallback((v: number) => (dispatch ? dispatch({ type: 'anim/speed', speed: v }) : setLSpeed(v)), [dispatch]);
  const setLoop = useCallback((b: boolean) => (dispatch ? dispatch({ type: 'anim/loop', loop: b }) : setLLoop(b)), [dispatch]);
  const ctrlRef = useRef<AnimationController | null>(null);
  if (!ctrlRef.current) ctrlRef.current = new AnimationController();
  const ctrl = ctrlRef.current;
  const [curIdx, setCurIdx] = useState(snapshotIndex);
  const curIdxRef = useRef(snapshotIndex);
  const latestIdx = useRef(snapshotIndex);
  latestIdx.current = snapshotIndex;
  const [ready, setReady] = useState(false);
  const [noGL, setNoGL] = useState(false);
  const [wire, setWire] = useState(false);
  const [colorMode, setColorMode] = useState<boolean | null>(null); // null = automático (activo sin resultado)
  const [showTC, setShowTC] = useState(true);
  const [colorStage, setColorStage] = useState(false);
  const [menu, setMenu] = useState<{ face: FaceId; x: number; y: number } | null>(null);
  const [tip, setTip] = useState<{ id: string; x: number; y: number } | null>(null);
  const colorOn = colorMode ?? !result;
  const { faces, sensors, concreteBox } = props;
  const stages = props.stages;
  const stageMode = props.stageMode ?? 'unico';
  // Configuración de etapas para el visor: solo con más de una etapa y, si hay resultados, coherente con ellos.
  const viewerStages = useMemo<ViewerStages | null>(() => {
    if (!stages || stages.length < 2 || stageMode === 'unico') return null;
    if (result && result.stagePeaks && result.stagePeaks.length !== stages.length) return null;
    return {
      mode: stageMode,
      stages: stages.map((s, i) => ({
        name: s.name,
        placementTimeH: s.placementTimeH,
        color: stageColor(i),
        zMin: s.zMin,
        zMax: s.zMax,
        bodyIds: s.bodyIds,
        implicit: s.id === 'etapa-resto',
      })),
    };
  }, [stages, stageMode, result]);
  const stageOn = colorStage && !!viewerStages;
  const menuBC = menu ? faces.find((f) => f.face === menu.face) ?? null : null;

  const range = useMemo(() => temperatureRange(result), [result]); // escala fija: mín/máx de todos los snapshots
  const wRange = useMemo(() => waterRange(result), [result]);
  const stress = result?.stress ?? null;
  const sigmaMax = useMemo(() => sigmaScale(result?.stress), [result]);
  const nSnap = result?.snapshots.length ?? 0;
  const snap = result && nSnap ? result.snapshots[Math.min(Math.max(curIdx, 0), nSnap - 1)] : null;
  const effField: AnimField = stress ? field : 'temperature';
  const mechOpaque = MECH_FIELDS.includes(effField); // en esfuerzos el concreto es opaco (el visor ignora el deslizador)
  const riskThreshold = props.minCrackIndex ?? 1.45;
  const times = useMemo(() => (result ? result.snapshots.map((s) => s.timeH) : []), [result]);
  const marks = useMemo(() => timelineMarks(result, viewerStages?.stages ?? []), [result, viewerStages]);
  const scenarios = useMemo(
    () => (store ? (['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]).filter((s) => store.state.results[s]).map((s) => ({ id: s, label: SCENARIO_NAMES[s] })) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store?.state.results],
  );

  // Montaje / desmontaje
  useEffect(() => {
    // Sin WebGL (controlador de video ausente o aceleración deshabilitada) el visor no se crea; el análisis y el reporte siguen disponibles.
    let v: ThermalViewer;
    try {
      if (!webglAvailable()) throw new Error('WebGL no disponible');
      v = new ThermalViewer(hostRef.current!);
    } catch (err) {
      console.warn('Visor 3D deshabilitado:', err);
      setNoGL(true);
      return;
    }
    viewerRef.current = v;
    if (import.meta.env.DEV) (window as unknown as { __cmViewer?: ThermalViewer }).__cmViewer = v; // gancho de pruebas e2e (solo desarrollo)
    v.onProbe((p) => setProbe(p));
    setReady(true);
    return () => {
      v.dispose();
      viewerRef.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    viewerRef.current?.setBodies(bodies);
  }, [bodies, ready]);
  useEffect(() => {
    viewerRef.current?.setStages(viewerStages);
  }, [viewerStages, bodies, ready]);
  useEffect(() => {
    viewerRef.current?.setColorByStage(stageOn);
  }, [stageOn, bodies, viewerStages, ready]);
  useEffect(() => {
    viewerRef.current?.setConcreteOpacity(opacity);
  }, [opacity, ready]);
  useEffect(() => {
    viewerRef.current?.setPipesVisible(pipesOn);
  }, [pipesOn, ready]);
  useEffect(() => {
    viewerRef.current?.setInletOutletVisible(ioOn);
  }, [ioOn, ready]);
  useEffect(() => {
    viewerRef.current?.setElementMesh(elementMesh);
  }, [elementMesh, ready]);
  useEffect(() => {
    if (!mechOpaque || autoSectionDone) return;
    autoSectionDone = true;
    setSec((s) => (s.x.on || s.y.on || s.z.on ? s : { ...s, y: { ...s.y, on: true, pos: 0.5 } }));
  }, [mechOpaque]);
  useEffect(() => {
    viewerRef.current?.setCircuits(circuits, pipeOuterDiameter);
  }, [circuits, pipeOuterDiameter, ready]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    if (showInletOutlet) v.setInletOutlet(inletFace, outletFace, bodiesBBox(bodies));
    else v.clearInletOutlet();
  }, [inletFace, outletFace, showInletOutlet, bodies, ready]);
  // Nuevo resultado: el reloj se reconfigura (detiene la reproducción y cancela su rAF) antes de entregar los datos al visor.
  useEffect(() => {
    const idx = Math.min(Math.max(latestIdx.current, 0), Math.max(0, nSnap - 1));
    playbackSignal.publish(idx, times); // tiempos del resultado para el reproductor del panel
    ctrl.configure(nSnap, idx);
    curIdxRef.current = idx;
    setCurIdx(idx);
    setInfo(null);
  }, [ctrl, result, nSnap, times]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    if (!result) v.setStageTime(null);
    v.setAnimationData(result ? { result, tRange: range, sigmaMax, crackCrit: riskThreshold } : null);
  }, [result, range, sigmaMax, riskThreshold, ready]);
  useEffect(() => {
    viewerRef.current?.setAnimOptions({ field: effField, scale: scaleInstant ? 'instant' : 'global', accumulate, smooth, surface });
  }, [effField, scaleInstant, accumulate, smooth, surface, ready, result]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    const wt = snap && snap.waterTemperature && snap.waterTemperature.length ? snap.waterTemperature : null;
    v.setWaterTemperatures(wt, wRange ?? range);
  }, [snap, range, wRange, ready]);
  // Reloj → visor (cada cuadro) y → store (solo al cambiar de snapshot entero)
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    let lastSync = 0;
    let lastPub = 0;
    const off = ctrl.onPos((pos) => {
      v.setAnimPosition(pos);
      const idx = Math.round(pos);
      const now = performance.now();
      // Al reproducir NO se despacha al store (re-renderizaría toda la app en cada snapshot y bajaría los fps a la mitad): el visor
      // se mueve por su cuenta, el reproductor del panel derecho sigue la señal `playbackSignal` y el store recibe el índice al pausar.
      if (idx !== curIdxRef.current && (!ctrl.playing || now - lastSync >= 250)) {
        lastSync = now;
        curIdxRef.current = idx;
        setCurIdx(idx);
        if (!ctrl.playing) dispatch?.({ type: 'view/snapshot', index: idx });
      }
      if (!ctrl.playing || now - lastPub >= 100) {
        lastPub = now;
        playbackSignal.publish(pos);
      }
    });
    const offEnd = ctrl.onEnd(() => setPlaying(false));
    v.onAnimFrame(setInfo);
    return () => {
      off();
      offEnd();
      v.onAnimFrame(null);
      ctrl.pause(); // sin rAF pendiente al desmontar
    };
  }, [ctrl, ready, dispatch, setPlaying]);
  // Índice del store (slider del panel derecho, cambio de escenario) → reloj, solo si no se está reproduciendo
  useEffect(() => {
    if (ctrl.playing || nSnap === 0) return;
    const idx = Math.min(Math.max(snapshotIndex, 0), nSnap - 1);
    if (Math.round(ctrl.pos) !== idx) ctrl.seek(idx);
  }, [ctrl, snapshotIndex, nSnap]);
  useEffect(() => {
    ctrl.setSpeed(speed);
    ctrl.setLoop(loop);
    if (playing && nSnap > 1) ctrl.play();
    else {
      ctrl.pause();
      // al detenerse, el índice del store/estado se alinea con la posición final
      const idx = Math.round(ctrl.pos);
      if (nSnap > 0 && idx !== curIdxRef.current) {
        curIdxRef.current = idx;
        setCurIdx(idx);
        dispatch?.({ type: 'view/snapshot', index: idx });
      }
    }
    viewerRef.current?.setAnimPlaying(playing && nSnap > 1, speed);
  }, [ctrl, playing, speed, loop, nSnap, ready, dispatch]);
  useEffect(() => {
    return () => {
      cancelRec.current = true; // aborta una grabación en curso al desmontar
    };
  }, []);
  useEffect(() => {
    viewerRef.current?.setRiskZones(risk && !!stress, riskThreshold);
  }, [risk, stress, riskThreshold, ready]);
  useEffect(() => {
    viewerRef.current?.setFaceConditions(faces);
  }, [faces, bodies, ready]);
  useEffect(() => {
    viewerRef.current?.setColorByCondition(colorOn);
  }, [colorOn, bodies, ready]);
  useEffect(() => {
    viewerRef.current?.setHighlightFace(menu ? menu.face : null);
  }, [menu, bodies, ready]);
  useEffect(() => {
    viewerRef.current?.setSensors(sensors);
  }, [sensors, bodies, ready]);
  useEffect(() => {
    viewerRef.current?.setShowSensors(showTC);
  }, [showTC, ready]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    v.onFaceContext((face, cx, cy) => {
      const r = hostRef.current!.getBoundingClientRect();
      setMenu({ face, x: cx - r.left, y: cy - r.top });
    });
    v.onSensorHover((h) => {
      if (!h) return setTip(null);
      const r = hostRef.current!.getBoundingClientRect();
      setTip({ id: h.id, x: h.clientX - r.left, y: h.clientY - r.top });
    });
  }, [ready]);
  useEffect(() => {
    viewerRef.current?.setWireframe(wire);
  }, [wire, ready]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    for (const a of ['x', 'y', 'z'] as Axis[]) v.setSection(a, sec[a].on, sec[a].pos, sec[a].flip);
  }, [sec, ready]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    v.setPickMode(pickMode, (f) => {
      if (pickMode !== 'none') cbRef.current(f, pickMode);
    });
  }, [pickMode, ready]);
  useEffect(() => {
    if (pickMode === 'none' || !props.onCancelPick) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onCancelPick?.();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [pickMode, props.onCancelPick, props]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!result || nSnap < 2 || recProg !== null) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return; // solo con el foco en el visor
    if (e.key === ' ') {
      e.preventDefault();
      setPlaying(!playing);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      setPlaying(false);
      ctrl.step(e.key === 'ArrowRight' ? 1 : -1);
    }
  };

  const record = async () => {
    const v = viewerRef.current;
    if (!v || !result || nSnap < 2) return;
    setPlaying(false);
    ctrl.pause();
    setRecErr(null);
    cancelRec.current = false;
    setRecProg(0);
    const saved = ctrl.pos;
    try {
      const blob = await recordVideo({
        canvas: v.canvas,
        nSnapshots: nSnap,
        durationMs: Math.max(3000, (nSnap * BASE_MS_PER_SNAPSHOT) / speed),
        fps: 30,
        scenarioLabel: SCENARIO_NAMES[result.scenario],
        renderAt: (pos) => {
          v.setAnimPosition(pos);
          v.renderNow();
          return v.frameInfo();
        },
        onProgress: (f) => setRecProg(f),
        isCancelled: () => cancelRec.current,
      });
      if (!cancelRec.current) downloadBlob(blob, videoFileName(effField, result.scenario));
    } catch (err) {
      setRecErr(err instanceof Error ? err.message : String(err));
    } finally {
      ctrl.seek(saved);
      setRecProg(null);
    }
  };

  const tScale: [number, number] = info?.tRange ?? range;
  const sScale = info?.sigmaMax ?? sigmaMax;

  const setS = (a: Axis, patch: Partial<Sec>) => setSec((s) => ({ ...s, [a]: { ...s[a], ...patch } }));
  const view = (p: 'iso' | 'top' | 'front' | 'side') => viewerRef.current?.setView(p);

  return (
    <div
      className="cmv-root"
      ref={rootRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDownCapture={(e) => {
        const tag = (e.target as HTMLElement).tagName;
        if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'BUTTON') rootRef.current?.focus({ preventScroll: true });
      }}
    >
      <div className="cmv-host" ref={hostRef} />
      {noGL && (
        <div className="cmv-nogl" role="alert" data-testid="viewer-nogl">
          <b>Visor 3D no disponible</b>
          <p>
            El visor 3D necesita aceleración gráfica (WebGL). Actualice el controlador de video o habilite la aceleración por hardware. El
            análisis y el reporte siguen disponibles.
          </p>
        </div>
      )}

      {pickMode !== 'none' && (
        <div className="cmv-banner">
          <span>
            {pickMode === 'inlet'
              ? 'Haz clic en la cara de ENTRADA del agua'
              : 'Haz clic en la cara de SALIDA del agua'}
          </span>
          {props.onCancelPick && (
            <button type="button" onClick={props.onCancelPick}>
              Cancelar
            </button>
          )}
        </div>
      )}

      {collapsed ? (
        <button type="button" className="cmv-expand" onClick={() => setCollapsed(false)} title="Mostrar herramientas">
          Herramientas
        </button>
      ) : (
        <div className="cmv-toolbar">
          <div className="cmv-title">
            <strong>Visor 3D</strong>
            <button type="button" className="cmv-icon" onClick={() => setCollapsed(true)} title="Ocultar herramientas">
              ×
            </button>
          </div>

          <label className="cmv-row cmv-col" title={mechOpaque ? 'En esfuerzos el concreto se muestra opaco' : undefined}>
            <span>Transparencia del concreto</span>
            <div className="cmv-inline">
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.01}
                value={mechOpaque ? 1 : opacity}
                disabled={mechOpaque}
                data-testid="opacity-slider"
                onChange={(e) => setOpacity(parseFloat(e.target.value))}
              />
              <span className="cmv-val">{Math.round((mechOpaque ? 1 : opacity) * 100)} %</span>
            </div>
          </label>

          <div className="cmv-sep" />
          {(['x', 'y', 'z'] as Axis[]).map((a) => (
            <div className="cmv-row cmv-section" key={a}>
              <label className="cmv-check">
                <input type="checkbox" checked={sec[a].on} onChange={(e) => setS(a, { on: e.target.checked })} />
                {SECTION_LABEL[a]}
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.005}
                value={sec[a].pos}
                disabled={!sec[a].on}
                onChange={(e) => setS(a, { pos: parseFloat(e.target.value) })}
                title="Posición del corte"
              />
              <button
                type="button"
                className="cmv-icon"
                disabled={!sec[a].on}
                onClick={() => setS(a, { flip: !sec[a].flip })}
                title="Invertir el lado conservado"
              >
                ⇄
              </button>
            </div>
          ))}

          <div className="cmv-sep" />
          {stress && (
            <>
              <label className="cmv-check" style={{ width: 'auto', marginTop: 4 }}>
                <input type="checkbox" checked={risk} onChange={(e) => setRisk(e.target.checked)} data-testid="risk-check" />
                Zonas con riesgo de fisura
              </label>
              <div className="cmv-sep" />
            </>
          )}
          <label className="cmv-check" style={{ width: 'auto' }}>
            <input
              type="checkbox"
              checked={colorOn && !stageOn}
              onChange={(e) => {
                setColorMode(e.target.checked);
                if (e.target.checked) setColorStage(false);
              }}
            />
            Colorear por condición
          </label>
          <label
            className="cmv-check"
            style={{ width: 'auto', marginTop: 4, opacity: viewerStages ? 1 : 0.5 }}
            title={viewerStages ? '' : 'Defina más de una etapa en «7. Etapas de vaciado»'}
          >
            <input
              type="checkbox"
              checked={stageOn}
              disabled={!viewerStages}
              onChange={(e) => {
                setColorStage(e.target.checked);
                if (e.target.checked) setColorMode(false);
              }}
            />
            Colorear por etapa
          </label>
          <label className="cmv-check" style={{ width: 'auto', marginTop: 4 }}>
            <input type="checkbox" checked={showTC} onChange={(e) => setShowTC(e.target.checked)} />
            Termocuplas
          </label>
          <label className="cmv-check" style={{ width: 'auto', marginTop: 4 }}>
            <input type="checkbox" checked={pipesOn} onChange={(e) => setPipesOn(e.target.checked)} data-testid="pipes-check" />
            Tuberías
          </label>
          <label className="cmv-check" style={{ width: 'auto', marginTop: 4 }}>
            <input type="checkbox" checked={ioOn} onChange={(e) => setIoOn(e.target.checked)} data-testid="io-check" />
            Entrada/Salida
          </label>
          {stress && (
            <label className="cmv-check" style={{ width: 'auto', marginTop: 4 }} title="Vista por elementos (colores por cara de elemento y cubos de fisuración) para revisión técnica">
              <input type="checkbox" checked={elementMesh} onChange={(e) => setElementMesh(e.target.checked)} data-testid="element-mesh-check" />
              Ver malla de elementos
            </label>
          )}
          <div className="cmv-sep" />
          <div className="cmv-views">
            <button type="button" onClick={() => view('iso')}>
              <SectionIcon name="vista-iso" size={14} />
              Iso
            </button>
            <button type="button" onClick={() => view('top')}>
              <SectionIcon name="vista-planta" size={14} />
              Planta
            </button>
            <button type="button" onClick={() => view('front')}>
              <SectionIcon name="vista-frontal" size={14} />
              Frontal
            </button>
            <button type="button" onClick={() => view('side')}>
              <SectionIcon name="vista-lateral" size={14} />
              Lateral
            </button>
            <button type="button" onClick={() => viewerRef.current?.fitToModel()}>
              <SectionIcon name="ajustar" size={14} />
              Ajustar
            </button>
            <button type="button" className={wire ? 'cmv-active' : ''} onClick={() => setWire((w) => !w)} title="Mostrar la malla del concreto">
              <SectionIcon name="alambre" size={14} />
              Alambre
            </button>
          </div>
        </div>
      )}

      {result && snap && (
        <div className="cmv-legend">
          <div className="cmv-legend-col" data-testid="legend-main">
            <div className="cmv-legend-title">
              t = {fmtT(info?.timeH ?? snap.timeH)} h
              <small>
                {ANIM_FIELD_LABELS[effField]}
                {scaleInstant ? ' · escala por instante' : ' · escala fija'}
              </small>
            </div>
            {effField === 'temperature' && (
              <div className="cmv-legend-body">
                <div className="cmv-bar" style={{ background: GRADIENT }} />
                <div className="cmv-ticks">
                  <span>{tScale[1]}</span>
                  <span>{Math.round((tScale[0] + tScale[1]) / 2)}</span>
                  <span>{tScale[0]}</span>
                </div>
              </div>
            )}
            {effField === 'sigma1' && (
              <div className="cmv-legend-body" data-testid="legend-sigma">
                <div className="cmv-bar" style={{ background: SIGMA_GRADIENT }} />
                <div className="cmv-ticks">
                  <span>+{sScale.toFixed(1)} tracción</span>
                  <span>0</span>
                  <span>−{sScale.toFixed(1)} compresión</span>
                </div>
              </div>
            )}
            {effField === 'crackIndex' && (
              <div className="cmv-levels" data-testid="legend-icr">
                {[
                  { c: JCI_LEVELS[0].color, t: '≥ 1.85' },
                  { c: JCI_LEVELS[1].color, t: '1.45 – 1.85' },
                  { c: JCI_LEVELS[2].color, t: '1.0 – 1.45' },
                  { c: JCI_BELOW_COLOR, t: '< 1.0' },
                ].map((l) => (
                  <div key={l.t}>
                    <i style={{ background: l.c }} />
                    {l.t}
                  </div>
                ))}
              </div>
            )}
            {effField === 'cracking' && (
              <div className="cmv-levels" data-testid="legend-cracking">
                <div>
                  <i style={{ background: JCI_BELOW_COLOR }} />I_cr &lt; 1.0 · fisuración probable (P ≥ 50 %)
                </div>
                <div>
                  <i style={{ background: JCI_LEVELS[2].color }} />I_cr &lt; {riskThreshold} · riesgo
                </div>
                <small>{accumulate ? 'Acumulado: mín I_cr hasta t' : 'Instantáneo'}</small>
              </div>
            )}
            {info && effField !== 'cracking' && (
              <small className="cmv-legend-inst" data-testid="legend-instant">
                Instante: {effField === 'crackIndex' ? `mín I_cr ${fmtV(info.instMin, 2)}` : `máx ${fmtV(info.instMax, effField === 'sigma1' ? 2 : 1)} · mín ${fmtV(info.instMin, effField === 'sigma1' ? 2 : 1)} ${effField === 'sigma1' ? 'MPa' : '°C'}`}
              </small>
            )}
          </div>
          {wRange && snap.waterTemperature && snap.waterTemperature.length > 0 && (
            <div className="cmv-legend-col cmv-legend-water">
              <div className="cmv-legend-title">
                <small>Agua (°C)</small>
              </div>
              <div className="cmv-legend-body" style={{ height: 90 }}>
                <div className="cmv-bar" style={{ background: GRADIENT }} />
                <div className="cmv-ticks">
                  <span>{wRange[1]}</span>
                  <span>{wRange[0]}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {stageOn && viewerStages && (
        <div className="cmv-conds" data-testid="stage-legend">
          <strong>Etapas de vaciado</strong>
          {viewerStages.stages.map((st) => (
            <div key={st.name + st.placementTimeH} style={{ opacity: snap && st.placementTimeH > snap.timeH + 1e-9 ? 0.45 : 1 }}>
              <i style={{ background: st.color }} />
              {st.name} · {fmtT(st.placementTimeH)} h
            </div>
          ))}
        </div>
      )}

      {colorOn && !stageOn && (
        <div className="cmv-conds">
          <strong>Condición de cara</strong>
          {CONDITION_LEGEND.map((c) => (
            <div key={c.key}>
              <i style={{ background: CONDITION_COLORS[c.key] }} />
              {c.label}
            </div>
          ))}
        </div>
      )}


      <div className={result && nSnap > 1 ? 'cmv-bottom' : 'cmv-bottom cmv-bottom-bare'}>
      {probe && (
        <div className="cmv-probe">
          {probe.field === 'temperature'
            ? probe.temperature !== null
              ? `T = ${probe.temperature.toFixed(1)} °C`
              : 'T = —'
            : probe.value !== null
              ? fmtMech(probe.field, probe.value)
              : `${FIELD_LABELS[probe.field].split(' (')[0]} = —`}{' '}
          en (
          {probe.point.map((c) => c.toFixed(2)).join(', ')}) m
        </div>
      )}
      <div className="cmv-help">Rueda: zoom · Izq: rotar · Medio/Shift: desplazar · Der: condición de cara</div>
      {result && nSnap > 1 && (
        <AnimationBar
          ctrl={ctrl}
          times={times}
          marks={marks}
          playing={playing}
          onPlay={setPlaying}
          speed={speed}
          onSpeed={setSpeed}
          loop={loop}
          onLoop={setLoop}
          field={effField}
          onField={setField}
          hasStress={!!stress}
          scaleInstant={scaleInstant}
          onScaleInstant={setScaleInstant}
          accumulate={accumulate}
          onAccumulate={setAccumulate}
          smooth={smooth}
          onSmooth={setSmooth}
          surface={surface}
          onSurface={setSurface}
          info={info}
          scenarios={scenarios}
          scenario={result.scenario}
          onScenario={(sc) => {
            setPlaying(false);
            dispatch?.({ type: 'view/scenario', scenario: sc });
          }}
          recording={recProg}
          onRecord={() => void record()}
          onCancelRecord={() => {
            cancelRec.current = true;
          }}
          recordError={recErr}
        />
      )}
      </div>

      {menu && menuBC && (
        <FaceContextMenu
          key={`${menu.face}-${menu.x}-${menu.y}`}
          bc={menuBC}
          x={menu.x}
          y={menu.y}
          bounds={{ w: hostRef.current?.clientWidth ?? 800, h: hostRef.current?.clientHeight ?? 600 }}
          onApply={(bc) => {
            props.onFaceBCChange(bc);
            setMenu(null);
          }}
          onCancel={() => setMenu(null)}
        />
      )}

      {tip && showTC && (() => {
        const sn = sensors.find((x) => x.id === tip.id);
        if (!sn) return null;
        const d = concreteBox ? sensorDimensions(sn.position, concreteBox) : null;
        const T = snap ? sensorTempAt(result, sn.id, snap.timeH) : null;
        return (
          <div className="cmv-tip" style={{ left: tip.x + 14, top: tip.y + 14 }}>
            <b>
              <span className="dot" style={{ background: ROLE_COLORS[sn.role] }} />
              {sn.label} · {ROLE_LABELS[sn.role]}
            </b>
            <div>
              X {sn.position[0].toFixed(2)} · Y {sn.position[1].toFixed(2)} · Z {sn.position[2].toFixed(2)} m
            </div>
            {d && (
              <div>
                Desde −X {d.fromMinX.toFixed(2)} · desde −Y {d.fromMinY.toFixed(2)} · sobre fondo {d.fromBottom.toFixed(2)} · prof.{' '}
                {d.depthFromTop.toFixed(2)} m
              </div>
            )}
            <div>
              {sn.redundancy} TC · set {sn.set}
            </div>
            {T !== null && snap && (
              <div>
                T predicha ({fmtT(snap.timeH)} h): <b>{T.toFixed(1)} °C</b>
              </div>
            )}
          </div>
        );
      })()}

    </div>
  );
}

export default ViewerPanel;
