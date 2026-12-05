import { useEffect, useMemo, useRef, useState } from 'react';
import type { BBox, ConcreteBody, FaceBC, FaceId, PipeCircuit, PourStage, ScenarioResult, Sensor, StageMode, Vec3 } from '../../shared/types';
import { sensorDimensions } from '../../core/sensors';
import { CONDITION_COLORS, CONDITION_LEGEND } from '../faceUi';
import { ROLE_COLORS, ROLE_LABELS, sensorTempAt } from '../sensorUi';
import { FaceContextMenu } from './FaceContextMenu';
import { stageColor } from '../stageUi';
import { ThermalViewer } from './ThermalViewer';
import type { ProbeInfo, StressFieldData, ViewerStages } from './ThermalViewer';
import { FIELD_LABELS, JCI_BELOW_COLOR, JCI_LEVELS, sigmaCssGradient, sigmaRange } from '../stressUi';
import type { FieldKind } from '../stressUi';
import { colormapCssGradient } from './colormap';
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

/** Rango de colores (°C): min/max sobre todos los snapshots, ignorando NaN, redondeado a enteros. */
function colorRange(result: ScenarioResult | null): [number, number] {
  if (!result) return [20, 60];
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of result.snapshots) {
    const t = s.temperature;
    for (let i = 0; i < t.length; i++) {
      const v = t[i];
      if (v < lo) lo = v; // NaN no cumple la comparación
      if (v > hi) hi = v;
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [20, 60];
  lo = Math.floor(lo);
  hi = Math.ceil(hi);
  if (hi <= lo) hi = lo + 1;
  return [lo, hi];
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

export function ViewerPanel(props: ViewerPanelProps) {
  const { bodies, circuits, pipeOuterDiameter, inletFace, outletFace, showInletOutlet, result, snapshotIndex, pickMode } =
    props;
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
  const [field, setField] = useState<FieldKind>('temperature');
  const [risk, setRisk] = useState(false);
  const [ready, setReady] = useState(false);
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

  const range = useMemo(() => colorRange(result), [result]);
  const wRange = useMemo(() => waterRange(result), [result]);
  const stress = result?.stress ?? null;
  const sigmaMax = useMemo(() => sigmaRange(result?.stress), [result]);
  const snap = result && result.snapshots.length ? result.snapshots[Math.min(Math.max(snapshotIndex, 0), result.snapshots.length - 1)] : null;

  const stressIdx = stress && stress.snapshots.length ? Math.min(Math.max(snapshotIndex, 0), stress.snapshots.length - 1) : -1;
  const stressData = useMemo<StressFieldData | null>(() => {
    if (!stress) return null;
    const sn = stressIdx >= 0 ? stress.snapshots[stressIdx] : null;
    return { elementGrid: stress.elementGrid, sigma1: sn?.sigma1 ?? null, crackIndex: sn?.crackIndex ?? null, minCrackIndex: stress.minCrackIndexField, sigmaMax };
  }, [stress, stressIdx, sigmaMax]);
  const effField: FieldKind = stress ? field : 'temperature';
  const riskThreshold = props.minCrackIndex ?? 1.45;

  // Montaje / desmontaje
  useEffect(() => {
    const v = new ThermalViewer(hostRef.current!);
    viewerRef.current = v;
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
    viewerRef.current?.setStageTime(snap ? snap.timeH : null);
  }, [snap, viewerStages, ready]);
  useEffect(() => {
    viewerRef.current?.setColorByStage(stageOn);
  }, [stageOn, bodies, viewerStages, ready]);
  useEffect(() => {
    viewerRef.current?.setConcreteOpacity(opacity);
  }, [opacity, ready]);
  useEffect(() => {
    viewerRef.current?.setCircuits(circuits, pipeOuterDiameter);
  }, [circuits, pipeOuterDiameter, ready]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    if (showInletOutlet) v.setInletOutlet(inletFace, outletFace, bodiesBBox(bodies));
    else v.clearInletOutlet();
  }, [inletFace, outletFace, showInletOutlet, bodies, ready]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    v.setTemperatureField(result?.grid ?? null, snap?.temperature ?? null, range);
    const wt = snap && snap.waterTemperature && snap.waterTemperature.length ? snap.waterTemperature : null;
    v.setWaterTemperatures(wt, wRange ?? range);
  }, [result, snap, range, wRange, ready]);
  useEffect(() => {
    viewerRef.current?.setStressField(stressData);
  }, [stressData, ready]);
  useEffect(() => {
    viewerRef.current?.setCapField(effField);
  }, [effField, ready]);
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

  const setS = (a: Axis, patch: Partial<Sec>) => setSec((s) => ({ ...s, [a]: { ...s[a], ...patch } }));
  const view = (p: 'iso' | 'top' | 'front' | 'side') => viewerRef.current?.setView(p);

  return (
    <div className="cmv-root">
      <div className="cmv-host" ref={hostRef} />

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

          <label className="cmv-row cmv-col">
            <span>Transparencia del concreto</span>
            <div className="cmv-inline">
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.01}
                value={opacity}
                onChange={(e) => setOpacity(parseFloat(e.target.value))}
              />
              <span className="cmv-val">{Math.round(opacity * 100)} %</span>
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
              <label className="cmv-row cmv-col">
                <span>Campo en las secciones</span>
                <select value={field} onChange={(e) => setField(e.target.value as FieldKind)} data-testid="field-select">
                  {(['temperature', 'sigma1', 'crackIndex', 'riskIndex'] as FieldKind[]).map((k) => (
                    <option key={k} value={k}>
                      {FIELD_LABELS[k]}
                    </option>
                  ))}
                </select>
              </label>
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
          <div className="cmv-legend-col">
            <div className="cmv-legend-title">
              t = {fmtT(snap.timeH)} h
              <small>{effField === 'temperature' ? 'Temperatura (°C)' : FIELD_LABELS[effField]}</small>
            </div>
            {effField === 'temperature' && (
              <div className="cmv-legend-body">
                <div className="cmv-bar" style={{ background: GRADIENT }} />
                <div className="cmv-ticks">
                  <span>{range[1]}</span>
                  <span>{Math.round((range[0] + range[1]) / 2)}</span>
                  <span>{range[0]}</span>
                </div>
              </div>
            )}
            {effField === 'sigma1' && (
              <div className="cmv-legend-body" data-testid="legend-sigma">
                <div className="cmv-bar" style={{ background: SIGMA_GRADIENT }} />
                <div className="cmv-ticks">
                  <span>+{sigmaMax.toFixed(1)} tracción</span>
                  <span>0</span>
                  <span>−{sigmaMax.toFixed(1)} compresión</span>
                </div>
              </div>
            )}
            {(effField === 'crackIndex' || effField === 'riskIndex') && (
              <div className="cmv-levels" data-testid="legend-icr">
                {[
                  { c: JCI_LEVELS[0].color, t: '> 1.75' },
                  { c: JCI_LEVELS[1].color, t: '1.45 – 1.75' },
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

      <div className="cmv-help">Rueda: zoom · Izq: rotar · Medio/Shift: desplazar · Der: condición de cara</div>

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
    </div>
  );
}

export default ViewerPanel;
