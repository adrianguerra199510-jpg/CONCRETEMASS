/**
 * Visor 3D imperativo (three.js). Sistema de coordenadas: modelo con Z arriba (m).
 * API según docs/ARQUITECTURA.md §4.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { BBox, ConcreteBody, FaceBC, FaceId, PipeCircuit, ScenarioResult, Sensor, Vec3, VoxelGrid } from '../../shared/types';
import { CELL_AIR, CELL_CONCRETE, CELL_SOIL, NO_STAGE } from '../../shared/types';
import { sliceLoops, triangulateLoops } from './capSlice';
import { temperatureColor, turbo } from './colormap';
import { conditionColor } from '../faceUi';
import { ROLE_COLORS } from '../sensorUi';
import { crackIndexColor, crackIndexRgbInto, sigmaColor, sigmaRgbInto } from '../stressUi';
import type { FieldKind } from '../stressUi';
import {
  CumulativeMin,
  ICR_CAP,
  ICR_CRACKED,
  activeElementCount,
  arrayRange,
  crackedVolume,
  framePos,
  instantSigmaScale,
  instantTemperatureRange,
  lerpField,
  shouldInterpolate,
  timeAtPos,
} from './animation';
import type { AnimField, CrackVolume } from './animation';
import { buildShell, newRegionBuf, regionBoundary, shellFaceElements } from './animationGeometry';
import type { RegionBuf, Shell } from './animationGeometry';
import {
  NodalCumulativeMin,
  buildNodeMap,
  buildSurfaceSampler,
  crackingRgbInto,
  elemToNodes,
  elemToNodesIcr,
  icrSmoothRgbInto,
  sampleNodal,
  sampleSurface,
} from './smoothField';
import type { NodeMap, SurfaceSampler } from './smoothField';

type Axis = 'x' | 'y' | 'z';
export type FaceContextCb = (face: FaceId, clientX: number, clientY: number) => void;
export type SensorHoverCb = (h: { id: string; clientX: number; clientY: number } | null) => void;
/** Sonda: temperatura (°C) y valor del campo activo (σ₁ en MPa, I_cr o mín I_cr; igual a la temperatura si el campo es Temperatura). */
export interface ProbeInfo {
  point: Vec3;
  temperature: number | null;
  field: FieldKind;
  value: number | null;
}
type ProbeCb = (p: ProbeInfo | null) => void;
/** Campo de las tapas y de la corteza: los de FieldKind más 'cracking' (volúmenes fisurados, §4.4). */
type CapField = FieldKind | 'cracking';

/** Datos de la animación: escalas fijas (global de todos los snapshots) y criterio de I_cr. */
export interface AnimData {
  result: ScenarioResult;
  /** Rango fijo de temperatura, °C. */
  tRange: [number, number];
  /** Escala simétrica fija de σ₁ (±MPa). */
  sigmaMax: number;
  /** Criterio de I_cr mínimo (umbral «riesgo»). */
  crackCrit: number;
}
export interface AnimOptions {
  field: AnimField;
  /** 'global': escala fija (mín/máx de todos los snapshots); 'instant': escala del instante. */
  scale: 'global' | 'instant';
  /** Fisuración acumulada: mín I_cr hasta t (la fisura no se cierra). */
  accumulate: boolean;
  /** Interpolar entre snapshots. */
  smooth: boolean;
  /** Colorear la superficie exterior con el campo. */
  surface: boolean;
}
/** Información del cuadro actual para la leyenda y la barra. */
export interface AnimFrameInfo {
  pos: number;
  timeH: number;
  field: AnimField;
  scale: 'global' | 'instant';
  /** Escala en uso: temperatura [lo, hi] °C; σ₁ ±sigmaMax MPa; I_cr: JCI fijo. */
  tRange: [number, number];
  sigmaMax: number;
  /** Mín/máx del campo en el instante (NaN si no hay dato). */
  instMin: number;
  instMax: number;
  /** Volumen fisurado en el instante (o acumulado) si hay esfuerzos. */
  volume: CrackVolume | null;
  crackCrit: number;
}

const GRAY_RGB: [number, number, number] = [0.62, 0.64, 0.67];
const CRACK_GRAY = 0.82;
let turboLut: Float32Array | null = null;
const lut = (): Float32Array => {
  if (!turboLut) {
    turboLut = new Float32Array(256 * 3);
    for (let i = 0; i < 256; i++) turboLut.set(turbo(i / 255), 3 * i);
  }
  return turboLut;
};

/** Campos mecánicos (malla de elementos) para las tapas de sección y las zonas de riesgo. */
export interface StressFieldData {
  elementGrid: { origin: Vec3; size: number; nx: number; ny: number; nz: number };
  /** σ₁ (MPa) del snapshot actual (NaN = elemento inactivo). */
  sigma1: Float32Array | null;
  /** I_cr del snapshot actual. */
  crackIndex: Float32Array | null;
  /** Mínimo I_cr en el tiempo por elemento. */
  minCrackIndex: Float32Array | null;
  /** Rango simétrico de la escala de σ₁ (MPa). */
  sigmaMax: number;
}
const AXES: Axis[] = ['x', 'y', 'z'];
const AX_IDX: Record<Axis, number> = { x: 0, y: 1, z: 2 };
const CAP_RES = 256; // px del lado mayor de la textura de la tapa
const CAP_RES_PLAY = 160; // idem durante la reproducción (menos muestreo por cuadro)
const PIPE_BLUE = new THREE.Color(0x2f80ed);

/** Etapa de vaciado para el visor (orden = índice de etapa de la malla). */
export interface ViewerStage {
  name: string;
  placementTimeH: number;
  /** Color CSS al colorear por etapa. */
  color: string;
  /** Modo capas: rango de cotas [zMin, zMax) del modelo (m). */
  zMin?: number;
  zMax?: number;
  /** Modo elementos: ids de los cuerpos de la etapa. */
  bodyIds?: string[];
  /** Modo elementos: etapa que recibe los cuerpos no listados. */
  implicit?: boolean;
}
export interface ViewerStages {
  mode: 'capas' | 'elementos';
  stages: ViewerStage[];
}

interface BodyRec {
  id: string;
  selected: boolean;
  geo: THREE.BufferGeometry;
  edgesGeo: THREE.BufferGeometry;
  mesh: THREE.Mesh;
  lines: THREE.LineSegments;
  bbox: BBox;
  positions: Float32Array;
  indices: Uint32Array;
}

interface StageRec {
  stage: number;
  meshes: THREE.Mesh[];
  outlines: THREE.LineSegments[];
  caps: { mesh: THREE.Mesh; nbr: number }[];
  mat: THREE.MeshStandardMaterial;
  capMat: THREE.MeshStandardMaterial;
  planes: THREE.Plane[];
  /** Geometrías propias (tapas y cajas de contorno) a liberar. */
  owned: (THREE.Mesh | THREE.LineSegments)[];
}

interface SectionState {
  enabled: boolean;
  pos: number;
  flip: boolean;
}

interface PipeData {
  mesh: THREE.Mesh;
  cum: number[]; // longitud acumulada en cada vértice de la polilínea (m)
  total: number;
  rings: number; // número de anillos (N+1)
  ringVerts: number;
}

interface Sample {
  kind: 0 | 1 | 2; // 0 = nada, 1 = concreto, 2 = suelo
  t: number; // °C (NaN si no hay campo)
}

export class ThermalViewer {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private gizmoScene = new THREE.Scene();
  private gizmoCam = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 20);
  private resizeObs: ResizeObserver;
  private raf = 0;
  private dirty = true;
  private disposed = false;
  private width = 1;
  private height = 1;

  // Contenido
  private concreteGroup = new THREE.Group();
  private pipeGroup = new THREE.Group();
  private arrowGroup = new THREE.Group();
  private capGroup = new THREE.Group();
  private gridHelper: THREE.GridHelper | null = null;
  private matSel: THREE.MeshStandardMaterial;
  private matUnsel: THREE.MeshStandardMaterial;
  private edgeSel: THREE.LineBasicMaterial;
  private edgeUnsel: THREE.LineBasicMaterial;
  private edgeGhost: THREE.LineBasicMaterial;
  private opacity = 1;
  private bbox: BBox = { min: [0, 0, 0], max: [1, 1, 1] };
  private hasBodies = false;
  private pipes: PipeData[] = [];
  private circuits: PipeCircuit[] = [];
  private waterTemps: Float32Array[] | null = null;
  private waterRange: [number, number] = [0, 1];
  private inletOutlet: { inlet: FaceId; outlet: FaceId; bbox: BBox } | null = null;

  // Etapas de vaciado
  private stageGroup = new THREE.Group();
  private stageCfg: ViewerStages | null = null;
  private stageTime: number | null = null;
  private colorByStage = false;
  private bodyRecs: BodyRec[] = [];
  private stageRecs: StageRec[] = [];
  private placed: boolean[] = [];
  private placedSig = '';

  // Animación (§4.4)
  private shellMat!: THREE.MeshStandardMaterial;
  private crackMatRed!: THREE.MeshLambertMaterial;
  private crackMatOrange!: THREE.MeshLambertMaterial;
  private shell: { data: Shell; geo: THREE.BufferGeometry; mesh: THREE.Mesh; sig: string; grayed: boolean } | null = null;
  private faceElem: Int32Array | null = null;
  private animData: AnimData | null = null;
  private animTimes: number[] = [];
  private animPos = 0;
  private animPlaying = false;
  private animSpeed = 1;
  private animOpts: AnimOptions = { field: 'temperature', scale: 'global', accumulate: false, smooth: true, surface: true };
  private crackCrit = 1.45;
  private bufT: Float32Array | null = null;
  private bufS: Float32Array | null = null;
  private bufI: Float32Array | null = null;
  private bufC: Float32Array | null = null;
  private crackArr: Float32Array | null = null;
  private cumMin: CumulativeMin | null = null;
  private totalElems = 0;
  private crackRed: { mesh: THREE.Mesh; buf: RegionBuf } | null = null;
  private crackOrange: { mesh: THREE.Mesh; buf: RegionBuf } | null = null;
  private frameCb: ((info: AnimFrameInfo) => void) | null = null;
  private lastInfoMs = 0;
  private lastInfo: AnimFrameInfo | null = null;
  private activeSection: THREE.Plane[] = [];
  // Campo nodal continuo (σ₁, I_cr, Fisuración): promedio de elementos a nodos + interpolación trilineal (smoothField.ts)
  private elementMesh = false; // «Ver malla de elementos»: vista por elementos (colores por cara de elemento y cubos de fisuración)
  private nodeMap: NodeMap | null = null;
  private nodeMapGrid: object | null = null;
  private bufNS: Float32Array | null = null; // σ₁ nodal
  private bufNI: Float32Array | null = null; // I_cr nodal instantáneo
  private bufNC: Float32Array | null = null; // I_cr nodal acumulado
  private nodal: Float32Array | null = null; // campo nodal del campo activo
  private nodalCum: NodalCumulativeMin | null = null;
  private surfSampler: { s: SurfaceSampler; shell: Shell; eg: object } | null = null;
  private surfVals: Float32Array | null = null;

  // Condiciones de cara, resaltado y termocuplas
  private bodyGeos: { geo: THREE.BufferGeometry; selected: boolean }[] = [];
  private faceBCs: FaceBC[] | null = null;
  private colorByCondition = false;
  private highlightFace: FaceId | null = null;
  private highlightMesh: THREE.Mesh | null = null;
  private sensorGroup = new THREE.Group();
  private sensorList: Sensor[] = [];
  private sensorMeshes: THREE.Mesh[] = [];
  private showSensors = true;
  private faceContextCb: FaceContextCb | null = null;
  private sensorHoverCb: SensorHoverCb | null = null;
  private lastSensorHover: string | null = null;

  // Campos mecánicos
  private stressData: StressFieldData | null = null;
  private capField: CapField = 'temperature';
  private riskMesh: THREE.InstancedMesh | null = null;
  private riskOn = false;
  private riskThreshold = 1.45;
  private sensorObjs: { obj: THREE.Object3D; stage: number | undefined }[] = [];

  // Campo y secciones
  private grid: VoxelGrid | null = null;
  private field: Float32Array | null = null;
  private range: [number, number] = [0, 1];
  private sections: Record<Axis, SectionState> = {
    x: { enabled: false, pos: 0.5, flip: false },
    y: { enabled: false, pos: 0.5, flip: false },
    z: { enabled: false, pos: 0.5, flip: false },
  };
  private planes: Record<Axis, THREE.Plane> = {
    x: new THREE.Plane(new THREE.Vector3(1, 0, 0), 0),
    y: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
    z: new THREE.Plane(new THREE.Vector3(0, 0, 1), 0),
  };
  private caps: Record<Axis, { mesh: THREE.Mesh; tex: THREE.DataTexture | null; rect: number[] } | null> = {
    x: null,
    y: null,
    z: null,
  };
  private capDirty: Record<Axis, boolean> = { x: false, y: false, z: false };

  // Interacción
  private probeCb: ProbeCb | null = null;
  private lastProbeNull = true;
  private pickMode: 'none' | 'inlet' | 'outlet' = 'none';
  private onPick: ((f: FaceId) => void) | null = null;
  private hoverFace: FaceId | null = null;
  private hoverMesh: THREE.Mesh | null = null;
  private downXY: [number, number] | null = null;
  private raycaster = new THREE.Raycaster();
  private anim: {
    t0: number;
    dur: number;
    fromOff: THREE.Vector3;
    toOff: THREE.Vector3;
    fromT: THREE.Vector3;
    toT: THREE.Vector3;
  } | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
    container.style.background = 'linear-gradient(to bottom, #f7fafd 0%, #d3dde8 100%)';
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.localClippingEnabled = true;
    this.renderer.autoClear = false;
    const el = this.renderer.domElement;
    el.style.display = 'block';
    el.style.width = '100%';
    el.style.height = '100%';
    container.appendChild(el);

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(10, -10, 8);

    this.controls = new OrbitControls(this.camera, el);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = true;
    // Botón derecho reservado para el menú contextual de caras; desplazar con botón medio o Shift+izquierdo.
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: null as unknown as THREE.MOUSE };
    this.controls.addEventListener('change', this.markDirty);
    this.controls.addEventListener('start', this.cancelAnim);

    // Luces
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f96, 1.1));
    const dir = new THREE.DirectionalLight(0xffffff, 1.6);
    dir.position.set(-8, -12, 20);
    this.scene.add(dir);
    const dir2 = new THREE.DirectionalLight(0xffffff, 0.5);
    dir2.position.set(10, 8, 4);
    this.scene.add(dir2);

    this.matSel = new THREE.MeshStandardMaterial({
      color: 0xd2d4d8,
      roughness: 0.9,
      metalness: 0,
      side: THREE.DoubleSide,
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.matUnsel = this.matSel.clone();
    this.matUnsel.color.set(0xe6e7ea);
    this.edgeSel = new THREE.LineBasicMaterial({ color: 0x4a4f57, transparent: true });
    this.edgeUnsel = new THREE.LineBasicMaterial({ color: 0x8a8f98, transparent: true });
    this.edgeGhost = new THREE.LineBasicMaterial({ color: 0x6b7480, transparent: true, opacity: 0.4, depthWrite: false });

    this.concreteGroup.renderOrder = 1;
    this.sensorGroup.renderOrder = 11;
    this.shellMat = new THREE.MeshStandardMaterial({
      roughness: 0.9,
      metalness: 0,
      side: THREE.DoubleSide,
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.crackMatRed = new THREE.MeshLambertMaterial({ color: 0xd62828, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    this.crackMatOrange = new THREE.MeshLambertMaterial({ color: 0xf08a1c, side: THREE.DoubleSide, transparent: true, opacity: 0.5, depthWrite: false });
    this.stageGroup.renderOrder = 1;
    this.scene.add(this.concreteGroup, this.stageGroup, this.pipeGroup, this.arrowGroup, this.capGroup, this.sensorGroup);

    this.buildGizmo();
    this.applyOpacity();

    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerleave', this.onPointerLeave);
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('contextmenu', this.onContextMenu);

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    this.updateHelpers();
    this.fitToModel(false);
    this.loop();
  }

  // ───────────────────────────── API pública ─────────────────────────────

  setBodies(bodies: ConcreteBody[]): void {
    for (const c of [...this.concreteGroup.children]) {
      this.concreteGroup.remove(c);
      c.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
    }
    this.bodyGeos = [];
    this.bodyRecs = [];
    const bb = new THREE.Box3();
    for (const b of bodies) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
      g.setIndex(new THREE.BufferAttribute(b.indices, 1));
      const edges = new THREE.EdgesGeometry(g, 25);
      const flat = g.toNonIndexed(); // sombreado plano por cara
      flat.computeVertexNormals();
      flat.setAttribute('color', new THREE.BufferAttribute(new Float32Array(flat.attributes.position.count * 3).fill(1), 3));
      this.bodyGeos.push({ geo: flat, selected: b.selected });
      g.dispose();
      const mesh = new THREE.Mesh(flat, b.selected ? this.matSel : this.matUnsel);
      mesh.renderOrder = 1;
      const lines = new THREE.LineSegments(edges, b.selected ? this.edgeSel : this.edgeUnsel);
      lines.renderOrder = 1;
      this.concreteGroup.add(mesh, lines);
      this.bodyRecs.push({ id: b.id, selected: b.selected, geo: flat, edgesGeo: edges, mesh, lines, bbox: b.bbox, positions: b.positions, indices: b.indices });
      bb.expandByPoint(new THREE.Vector3(...b.bbox.min));
      bb.expandByPoint(new THREE.Vector3(...b.bbox.max));
    }
    const had = this.hasBodies;
    this.hasBodies = bodies.length > 0;
    if (this.hasBodies) {
      this.bbox = { min: bb.min.toArray() as Vec3, max: bb.max.toArray() as Vec3 };
    } else {
      this.bbox = { min: [0, 0, 0], max: [1, 1, 1] };
    }
    this.updateHelpers();
    this.rebuildArrows();
    this.updateSections();
    this.rebuildPipes();
    this.recolorBodies();
    this.rebuildSensors();
    this.rebuildHighlight();
    this.rebuildStages();
    this.fitToModel(had);
    this.markDirty();
  }

  /** Condiciones de las 6 caras (para colorear el concreto por condición). */
  setFaceConditions(faces: FaceBC[]): void {
    this.faceBCs = faces;
    this.recolorBodies();
    this.markDirty();
  }

  /** Tiñe los triángulos del concreto según la condición de su orientación dominante. */
  setColorByCondition(on: boolean): void {
    this.colorByCondition = on;
    this.recolorBodies();
    this.markDirty();
  }

  /**
   * Etapas de vaciado (null = vaciado único). Con más de una etapa, el concreto se dibuja por etapa:
   * capas = cuerpo recortado con dos planos de clipping por capa (+ tapas); elementos = cuerpo completo según su etapa.
   */
  setStages(cfg: ViewerStages | null): void {
    this.stageCfg = cfg;
    this.rebuildStages();
  }

  /** Instante del snapshot (h): las etapas aún no colocadas solo muestran su contorno tenue. null = todo visible. */
  setStageTime(timeH: number | null): void {
    this.stageTime = timeH;
    // Solo se recalcula si cambia el conjunto de etapas colocadas (la animación llama a esto en cada cuadro).
    const cfg = this.stageCfg;
    const sig = cfg ? cfg.stages.map((s) => (timeH === null || s.placementTimeH <= timeH + 1e-9 ? '1' : '0')).join('') : '';
    if (sig === this.placedSig) return;
    this.placedSig = sig;
    this.updateStageVisibility();
  }

  /** Colorea el concreto por etapa (prioridad sobre el color por condición). */
  setColorByStage(on: boolean): void {
    this.colorByStage = on;
    this.recolorBodies();
    this.markDirty();
  }

  /** Resalta una cara del bbox (p.ej. mientras el menú contextual está abierto). */
  setHighlightFace(f: FaceId | null): void {
    this.highlightFace = f;
    this.rebuildHighlight();
    this.markDirty();
  }

  /** Callback del clic derecho sobre el concreto (cara bajo el cursor y posición en pantalla). */
  onFaceContext(cb: FaceContextCb | null): void {
    this.faceContextCb = cb;
  }

  /** Esferas + etiquetas de las termocuplas. */
  setSensors(sensors: Sensor[]): void {
    this.sensorList = sensors;
    this.rebuildSensors();
    this.markDirty();
  }

  setShowSensors(on: boolean): void {
    this.showSensors = on;
    this.sensorGroup.visible = on;
    if (!on) this.emitSensorHover(null);
    this.markDirty();
  }

  onSensorHover(cb: SensorHoverCb | null): void {
    this.sensorHoverCb = cb;
  }

  private recolorBodies() {
    const on = this.colorByCondition && !!this.faceBCs && !this.colorByStage;
    this.matSel.color.set(on ? 0xffffff : 0xd2d4d8);
    this.matSel.emissive.set(on ? 0x505050 : 0x000000); // aclara las caras en sombra para distinguir los colores
    const tmp = new THREE.Color();
    const white = new THREE.Color(1, 1, 1);
    for (const { geo, selected } of this.bodyGeos) {
      const col = geo.attributes.color as THREE.BufferAttribute;
      const nor = geo.attributes.normal as THREE.BufferAttribute;
      const nTri = col.count / 3;
      for (let t = 0; t < nTri; t++) {
        let c = white;
        if (on && selected) {
          const f = dominantFace(nor.getX(3 * t), nor.getY(3 * t), nor.getZ(3 * t));
          const bc = this.faceBCs!.find((x) => x.face === f);
          if (bc) c = tmp.set(conditionColor(bc));
        }
        for (let k = 0; k < 3; k++) col.setXYZ(3 * t + k, c.r, c.g, c.b);
      }
      col.needsUpdate = true;
    }
    this.matSel.needsUpdate = true;
    this.styleStageMats();
  }

  // ───────────────────────────── Etapas de vaciado ─────────────────────────────

  private clearStageObjs() {
    for (const r of this.stageRecs) {
      for (const o of r.owned) o.geometry.dispose();
      r.mat.dispose();
      r.capMat.dispose();
    }
    this.stageGroup.clear();
    this.stageRecs = [];
  }

  private rebuildStages() {
    this.placedSig = '\0';
    this.clearStageObjs();
    const cfg = this.stageCfg;
    const staged = !!cfg && cfg.stages.length > 1 && this.bodyRecs.some((b) => b.selected);
    for (const b of this.bodyRecs) {
      if (!b.selected) continue;
      b.mesh.visible = !staged;
      b.lines.visible = !staged;
    }
    if (staged && cfg) {
      const bz0 = this.bbox.min[2];
      const bz1 = this.bbox.max[2];
      cfg.stages.forEach((st, si) => {
        const mat = this.matSel.clone();
        const capMat = this.matSel.clone();
        mat.side = THREE.DoubleSide;
        capMat.side = THREE.DoubleSide;
        const rec: StageRec = { stage: si, meshes: [], outlines: [], caps: [], mat, capMat, planes: [], owned: [] };
        if (cfg.mode === 'capas') {
          const lo = (st.zMin ?? bz0 - 1) <= bz0 + 1e-6 ? bz0 - 1 : (st.zMin as number);
          const hi = (st.zMax ?? bz1 + 1) >= bz1 - 1e-6 ? bz1 + 1 : (st.zMax as number);
          rec.planes = [new THREE.Plane(new THREE.Vector3(0, 0, 1), -lo), new THREE.Plane(new THREE.Vector3(0, 0, -1), hi)];
          const nbrOf = (side: 'bottom' | 'top'): number =>
            cfg.stages.findIndex((o, k) => k !== si && (side === 'top' ? Math.abs((o.zMin ?? NaN) - (st.zMax ?? NaN)) < 1e-6 : Math.abs((o.zMax ?? NaN) - (st.zMin ?? NaN)) < 1e-6));
          for (const b of this.bodyRecs) {
            if (!b.selected) continue;
            const zl = Math.max(st.zMin ?? -Infinity, b.bbox.min[2]);
            const zh = Math.min(st.zMax ?? Infinity, b.bbox.max[2]);
            if (zh - zl < 1e-6) continue;
            const m = new THREE.Mesh(b.geo, mat);
            m.renderOrder = 1;
            rec.meshes.push(m);
            // contorno: caja del cuerpo recortada a la capa
            const sz = [b.bbox.max[0] - b.bbox.min[0], b.bbox.max[1] - b.bbox.min[1], zh - zl];
            const box = new THREE.EdgesGeometry(new THREE.BoxGeometry(sz[0], sz[1], sz[2]));
            const ln = new THREE.LineSegments(box, this.edgeSel);
            ln.position.set((b.bbox.min[0] + b.bbox.max[0]) / 2, (b.bbox.min[1] + b.bbox.max[1]) / 2, (zl + zh) / 2);
            ln.renderOrder = 1;
            rec.outlines.push(ln);
            rec.owned.push(ln);
            // tapas en los planos interiores de la capa
            for (const [side, c, interior] of [
              ['bottom', zl, zl > b.bbox.min[2] + 1e-6],
              ['top', zh, zh < b.bbox.max[2] - 1e-6],
            ] as const) {
              if (!interior) continue;
              const tri = triangulateLoops(sliceLoops(b.positions, b.indices, c), c);
              if (!tri.indices.length) continue;
              const g = new THREE.BufferGeometry();
              g.setAttribute('position', new THREE.BufferAttribute(tri.positions, 3));
              const nrm = new Float32Array(tri.positions.length);
              const col = new Float32Array(tri.positions.length).fill(1);
              for (let i = 2; i < nrm.length; i += 3) nrm[i] = 1;
              g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
              g.setAttribute('color', new THREE.BufferAttribute(col, 3));
              g.setIndex(tri.indices);
              const cm = new THREE.Mesh(g, capMat);
              cm.renderOrder = 1;
              rec.caps.push({ mesh: cm, nbr: nbrOf(side) });
              rec.owned.push(cm);
            }
          }
        } else {
          const implicitIdx = cfg.stages.findIndex((x) => x.implicit);
          for (const b of this.bodyRecs) {
            if (!b.selected) continue;
            const listed = cfg.stages.findIndex((x) => x.bodyIds?.includes(b.id));
            const mine = listed >= 0 ? listed : implicitIdx >= 0 ? implicitIdx : 0;
            if (mine !== si) continue;
            const m = new THREE.Mesh(b.geo, mat);
            m.renderOrder = 1;
            rec.meshes.push(m);
            const ln = new THREE.LineSegments(b.edgesGeo, this.edgeSel);
            ln.renderOrder = 1;
            rec.outlines.push(ln);
          }
        }
        this.stageGroup.add(...rec.meshes, ...rec.outlines, ...rec.caps.map((c) => c.mesh));
        this.stageRecs.push(rec);
      });
    }
    this.applyOpacity();
    this.styleStageMats();
    this.applyStageClips();
    this.updateStageVisibility();
    this.markDirty();
  }

  /** Color de las etapas: por etapa (prioridad), por condición (vértices) o gris concreto. */
  private styleStageMats() {
    const cfg = this.stageCfg;
    const condOn = this.colorByCondition && !!this.faceBCs && !this.colorByStage;
    for (const r of this.stageRecs) {
      const sc = this.colorByStage && cfg ? new THREE.Color(cfg.stages[r.stage].color) : null;
      for (const m of [r.mat, r.capMat]) {
        m.color.set(sc ?? (condOn ? 0xffffff : 0xd2d4d8));
        m.emissive.set(sc ? 0x303030 : condOn ? 0x505050 : 0x000000);
        m.needsUpdate = true;
      }
    }
  }

  /** Visibilidad por tiempo: colocada = malla + contorno sólido; no colocada = solo contorno tenue (ARQUITECTURA §4.2). */
  private updateStageVisibility() {
    const cfg = this.stageCfg;
    const t = this.stageTime;
    this.placed = cfg ? cfg.stages.map((s) => t === null || s.placementTimeH <= t + 1e-9) : [];
    for (const r of this.stageRecs) {
      const pl = this.placed[r.stage];
      for (const l of r.outlines) l.material = pl ? this.edgeSel : this.edgeGhost;
    }
    this.rebuildShell(); // la corteza depende de las etapas colocadas
    this.syncConcreteVisibility();
    // Tuberías de etapas aún no colocadas: ocultas
    for (const p of this.pipes) {
      const stage = this.circuits[(p.mesh.userData as { circuitIndex: number }).circuitIndex]?.stage;
      p.mesh.visible = stage === undefined || this.placed.length === 0 || this.placed[stage] !== false;
    }
    this.updateSensorStageVisibility();
    for (const a of AXES) this.capDirty[a] = true;
    this.markDirty();
  }

  /** Termocuplas de etapas aún no colocadas en el instante del snapshot: ocultas (esfera, aro y etiqueta). */
  private updateSensorStageVisibility() {
    for (const { obj, stage } of this.sensorObjs) {
      const placed = stage === undefined || this.placed.length === 0 || this.placed[stage] !== false;
      // Termocuplas y etiquetas del lado recortado por un corte de sección: ocultas
      obj.visible = placed && !this.clippedPoint(obj.position);
    }
  }

  /** ¿El punto (m, modelo) queda en el lado recortado de algún corte de sección activo? */
  private clippedPoint(p: THREE.Vector3): boolean {
    return this.activeSection.some((pl) => pl.distanceToPoint(p) < 0);
  }

  /** Aplica los planos de corte a tuberías y flechas (mallas) y oculta etiquetas/termocuplas del lado recortado. */
  private applyAuxClips() {
    for (const g of [this.pipeGroup, this.arrowGroup]) {
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if ((o as THREE.Sprite).isSprite) {
          o.visible = !this.clippedPoint(o.position);
          return;
        }
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        for (const mat of mats) this.setClip(mat, this.activeSection);
      });
    }
    this.updateSensorStageVisibility();
  }

  private setClip(m: THREE.Material, planes: THREE.Plane[]) {
    const prev = m.clippingPlanes?.length ?? 0;
    m.clippingPlanes = planes.length ? planes : null;
    if (prev !== planes.length) m.needsUpdate = true;
  }

  private applyStageClips() {
    for (const r of this.stageRecs) {
      this.setClip(r.mat, [...r.planes, ...this.activeSection]);
      this.setClip(r.capMat, this.activeSection);
    }
    this.setClip(this.edgeGhost, this.activeSection);
  }

  private rebuildHighlight() {
    if (this.highlightMesh) {
      this.scene.remove(this.highlightMesh);
      this.highlightMesh.geometry.dispose();
      (this.highlightMesh.material as THREE.Material).dispose();
      this.highlightMesh = null;
    }
    if (this.highlightFace && this.hasBodies) {
      this.highlightMesh = this.buildFacePlane(this.highlightFace, 0x2f80ed, 0.45);
      this.scene.add(this.highlightMesh);
    }
  }

  private rebuildSensors() {
    for (const c of [...this.sensorGroup.children]) {
      this.sensorGroup.remove(c);
      c.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as (THREE.Material & { map?: THREE.Texture }) | undefined;
        mat?.map?.dispose();
        mat?.dispose();
      });
    }
    this.sensorMeshes = [];
    this.sensorObjs = [];
    const diag = this.modelExtent().diag;
    const r = Math.max(0.07, 0.0125 * diag);
    const lh = Math.max(0.2, 0.028 * diag);
    // Dos pasadas por termocupla: (a) con prueba de profundidad, opacidad 1 (si está oculta por el concreto no se ve);
    // (b) sin prueba de profundidad, opacidad 0.35 (atraviesa el concreto), para distinguir las que están dentro.
    for (const s of this.sensorList) {
      const color = ROLE_COLORS[s.role];
      const lp = new THREE.Vector3(s.position[0], s.position[1], s.position[2] + r * 1.6 + lh / 2);
      for (const front of [false, true]) {
        const op = front ? 1 : 0.35;
        const mesh = new THREE.Mesh(
          new THREE.SphereGeometry(r, 18, 12),
          new THREE.MeshBasicMaterial({ color, depthTest: front, depthWrite: front, transparent: !front, opacity: op }),
        );
        mesh.position.set(...s.position);
        mesh.renderOrder = front ? 12 : 11;
        mesh.userData.sensorId = s.id;
        const ring = new THREE.Mesh(
          new THREE.SphereGeometry(r * 1.28, 18, 12),
          new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: front, depthWrite: false, transparent: true, opacity: front ? 0.9 : 0.3, side: THREE.BackSide }),
        );
        ring.renderOrder = front ? 11.5 : 10;
        mesh.add(ring);
        this.sensorGroup.add(mesh);
        this.sensorObjs.push({ obj: mesh, stage: s.stage });
        if (front) this.sensorMeshes.push(mesh);
        const label = makeLabel(s.label, '#14202c', 'rgba(255,255,255,0.9)', 40, front, front ? 1 : 0.4);
        label.renderOrder = front ? 14 : 13;
        const aspect = (label.userData as { aspect: number }).aspect;
        label.scale.set(lh * aspect, lh, 1);
        label.position.copy(lp);
        this.sensorGroup.add(label);
        this.sensorObjs.push({ obj: label, stage: s.stage });
      }
    }
    this.sensorGroup.visible = this.showSensors;
    this.updateSensorStageVisibility();
  }

  /** Alambre: muestra la malla triangulada del concreto. */
  setWireframe(on: boolean): void {
    this.matSel.wireframe = on;
    this.matUnsel.wireframe = on;
    for (const r of this.stageRecs) r.mat.wireframe = on;
    this.markDirty();
  }

  setConcreteOpacity(opacity: number): void {
    this.opacity = Math.min(1, Math.max(0.05, opacity));
    this.applyOpacity();
    this.markDirty();
  }

  setCircuits(circuits: PipeCircuit[], outerDiameter: number): void {
    this.circuits = circuits;
    this.pipeOuterDiameter = outerDiameter;
    this.rebuildPipes();
    if (this.inletOutlet) this.rebuildArrows();
    this.markDirty();
  }
  private pipeOuterDiameter = 0.025;

  setWaterTemperatures(temps: Float32Array[] | null, range: [number, number]): void {
    this.waterTemps = temps;
    this.waterRange = range;
    this.recolorPipes();
    this.markDirty();
  }

  /** Muestra/oculta TODOS los tubos (visibilidad del grupo contenedor; se conserva al reconstruir). */
  setPipesVisible(visible: boolean): void {
    this.pipeGroup.visible = visible;
    this.markDirty();
  }

  /** Muestra/oculta las flechas y etiquetas ENTRADA/SALIDA (visibilidad del grupo contenedor; se conserva al reconstruir). */
  setInletOutletVisible(visible: boolean): void {
    this.arrowGroup.visible = visible;
    this.markDirty();
  }

  /** «Ver malla de elementos»: vista por elementos (revisión técnica) en lugar del campo nodal continuo. */
  setElementMesh(on: boolean): void {
    if (this.elementMesh === on) return;
    this.elementMesh = on;
    this.applyOpacity();
    this.syncConcreteVisibility();
    this.setAnimPosition(this.animPos);
  }

  setInletOutlet(inlet: FaceId, outlet: FaceId, bbox: BBox): void {
    this.inletOutlet = { inlet, outlet, bbox };
    this.rebuildArrows();
    this.markDirty();
  }

  /** Oculta las flechas de entrada/salida. */
  clearInletOutlet(): void {
    this.inletOutlet = null;
    this.rebuildArrows();
    this.markDirty();
  }

  setTemperatureField(grid: VoxelGrid | null, temperature: Float32Array | null, range: [number, number]): void {
    const gridChanged = this.grid !== grid;
    this.grid = grid;
    this.field = grid && temperature && temperature.length === grid.nx * grid.ny * grid.nz ? temperature : null;
    this.range = range;
    if (gridChanged) this.rebuildShell();
    this.refreshSurface();
    for (const a of AXES) this.capDirty[a] = true;
    this.markDirty();
  }

  /**
   * Campos mecánicos de la malla de elementos (ARQUITECTURA §4.3). Se muestrean por vecino más cercano (sin interpolar,
   * para distinguir cada elemento); NaN = transparente.
   */
  setStressField(data: StressFieldData | null): void {
    this.stressData = data;
    this.faceElem = null;
    this.refreshSurface();
    for (const a of AXES) this.capDirty[a] = true;
    this.rebuildRisk();
    this.markDirty();
  }

  /** Campo mostrado en las tapas de sección. */
  setCapField(kind: CapField): void {
    this.capField = kind;
    this.nodal = null; // el campo nodal se recalcula en setAnimPosition
    this.emitProbe(null); // la sonda mostraba el campo anterior
    this.applyOpacity();
    this.refreshSurface();
    this.updateCrackMeshes();
    for (const a of AXES) this.capDirty[a] = true;
    this.markDirty();
  }

  /** Cubos rojos semitransparentes en los elementos con mín I_cr < threshold. */
  setRiskZones(on: boolean, threshold: number): void {
    this.riskOn = on;
    this.riskThreshold = threshold;
    this.rebuildRisk();
    this.markDirty();
  }

  private rebuildRisk() {
    if (this.riskMesh) {
      this.scene.remove(this.riskMesh);
      this.riskMesh.geometry.dispose();
      (this.riskMesh.material as THREE.Material).dispose();
      this.riskMesh.dispose();
      this.riskMesh = null;
    }
    const d = this.stressData;
    if (!this.riskOn || !d || !d.minCrackIndex) return;
    const { origin, size, nx, ny, nz } = d.elementGrid;
    const idxs: number[] = [];
    for (let e = 0; e < d.minCrackIndex.length; e++) {
      const v = d.minCrackIndex[e];
      if (Number.isFinite(v) && v < this.riskThreshold) idxs.push(e);
    }
    if (!idxs.length) return;
    const mat = new THREE.MeshBasicMaterial({ color: 0xd62828, transparent: true, opacity: 0.38, depthWrite: false });
    this.setClip(mat, this.activeSection);
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(size * 0.98, size * 0.98, size * 0.98), mat, idxs.length);
    const m4 = new THREE.Matrix4();
    idxs.forEach((e, n) => {
      const i = e % nx;
      const j = Math.floor(e / nx) % ny;
      const k = Math.floor(e / (nx * ny));
      if (k >= nz) return;
      m4.makeTranslation(origin[0] + (i + 0.5) * size, origin[1] + (j + 0.5) * size, origin[2] + (k + 0.5) * size);
      mesh.setMatrixAt(n, m4);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.renderOrder = 5;
    mesh.userData.riskCount = idxs.length;
    this.riskMesh = mesh;
    this.scene.add(mesh);
  }

  /** Número de elementos en riesgo dibujados (0 si la casilla está desactivada). */
  riskCount(): number {
    return (this.riskMesh?.userData.riskCount as number | undefined) ?? 0;
  }

  setSection(axis: Axis, enabled: boolean, position01: number, flip: boolean): void {
    this.sections[axis] = { enabled, pos: Math.min(1, Math.max(0, position01)), flip };
    this.updateSections();
    this.markDirty();
  }

  setPickMode(mode: 'none' | 'inlet' | 'outlet', onPick: (face: FaceId) => void): void {
    this.pickMode = mode;
    this.onPick = onPick;
    this.renderer.domElement.style.cursor = mode === 'none' ? '' : 'crosshair';
    if (mode === 'none') this.setHoverFace(null);
    this.markDirty();
  }

  onProbe(cb: ProbeCb): void {
    this.probeCb = cb;
  }

  setView(preset: 'iso' | 'top' | 'front' | 'side'): void {
    const dirs: Record<string, [number, number, number]> = {
      iso: [1, -1.3, 0.9],
      top: [0, -0.0005, 1],
      front: [0, -1, 0.0],
      side: [1, 0, 0.0],
    };
    this.flyTo(new THREE.Vector3(...dirs[preset]).normalize(), true);
  }

  fitToModel(animate = true): void {
    const d = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    if (d.lengthSq() < 1e-12) d.set(1, -1.3, 0.9);
    this.flyTo(d.normalize(), animate);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointermove', this.onPointerMove);
    el.removeEventListener('pointerleave', this.onPointerLeave);
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('contextmenu', this.onContextMenu);
    this.controls.removeEventListener('change', this.markDirty);
    this.controls.removeEventListener('start', this.cancelAnim);
    this.controls.dispose();
    const disposeTree = (root: THREE.Object3D) =>
      root.traverse((o) => {
        const m = o as THREE.Mesh & { material?: THREE.Material | THREE.Material[] };
        m.geometry?.dispose();
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        for (const mat of mats) {
          (mat as THREE.MeshBasicMaterial).map?.dispose();
          mat.dispose();
        }
      });
    disposeTree(this.scene);
    disposeTree(this.gizmoScene);
    for (const a of AXES) this.caps[a]?.tex?.dispose();
    this.clearStageObjs();
    this.frameCb = null;
    this.animData = null;
    this.shellMat.dispose();
    this.crackMatRed.dispose();
    this.crackMatOrange.dispose();
    this.riskOn = false;
    this.rebuildRisk();
    this.edgeGhost.dispose();
    this.matSel.dispose();
    this.matUnsel.dispose();
    this.highlightMesh = null;
    this.edgeSel.dispose();
    this.edgeUnsel.dispose();
    this.renderer.dispose();
    el.remove();
  }

  // ───────────────────────────── Bucle y tamaño ─────────────────────────────

  private markDirty = () => {
    this.dirty = true;
  };
  private cancelAnim = () => {
    this.anim = null;
  };

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.markDirty();
  }

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    if (this.anim) this.stepAnim();
    const changed = this.controls.update();
    // Regenerar tapas pendientes (una vez por cuadro = throttle por rAF)
    for (const a of AXES) {
      if (this.capDirty[a] && this.sections[a].enabled) {
        this.capDirty[a] = false;
        this.buildCap(a);
        this.dirty = true;
      }
    }
    if (changed || this.dirty) {
      this.dirty = false;
      this.render();
    }
  };

  private render() {
    const r = this.renderer;
    r.setViewport(0, 0, this.width, this.height);
    r.setScissorTest(false);
    r.clear();
    r.render(this.scene, this.camera);
    // Gizmo de ejes en la esquina inferior izquierda
    const s = 96;
    const m = 10;
    this.gizmoCam.position
      .copy(this.camera.position)
      .sub(this.controls.target)
      .normalize()
      .multiplyScalar(5);
    this.gizmoCam.up.set(0, 0, 1);
    this.gizmoCam.lookAt(0, 0, 0);
    r.setScissorTest(true);
    r.setViewport(m, m, s, s);
    r.setScissor(m, m, s, s);
    r.clearDepth();
    r.render(this.gizmoScene, this.gizmoCam);
    r.setScissorTest(false);
  }

  // ───────────────────────────── Escena auxiliar ─────────────────────────────

  private buildGizmo() {
    const ax = new THREE.AxesHelper(1);
    (ax.material as THREE.LineBasicMaterial).linewidth = 2;
    this.gizmoScene.add(ax);
    const mk = (txt: string, color: string, p: Vec3) => {
      const sp = makeLabel(txt, color, 'transparent', 64);
      sp.position.set(...p);
      sp.scale.set(0.5 * (sp.userData.aspect as number), 0.5, 1);
      this.gizmoScene.add(sp);
    };
    mk('X', '#d32f2f', [1.25, 0, 0]);
    mk('Y', '#2e9e44', [0, 1.25, 0]);
    mk('Z', '#1f5fd0', [0, 0, 1.25]);
  }

  private modelExtent(): { c: THREE.Vector3; size: THREE.Vector3; diag: number } {
    const mn = new THREE.Vector3(...this.bbox.min);
    const mx = new THREE.Vector3(...this.bbox.max);
    const size = mx.clone().sub(mn);
    return { c: mn.clone().add(mx).multiplyScalar(0.5), size, diag: Math.max(size.length(), 0.5) };
  }

  private updateHelpers() {
    const { c, size, diag } = this.modelExtent();
    this.camera.near = Math.max(diag * 0.005, 0.01);
    this.camera.far = diag * 60;
    this.camera.updateProjectionMatrix();
    this.controls.maxDistance = diag * 20;
    if (this.gridHelper) {
      this.scene.remove(this.gridHelper);
      this.gridHelper.geometry.dispose();
      (this.gridHelper.material as THREE.Material).dispose();
    }
    const span = Math.max(size.x, size.y) * 1.8;
    const rough = span / 12;
    const pow = Math.pow(10, Math.floor(Math.log10(rough)));
    const step = [1, 2, 5, 10].map((k) => k * pow).find((s) => s >= rough) ?? pow * 10;
    const divs = Math.max(2, Math.ceil(span / step));
    const g = new THREE.GridHelper(divs * step, divs, 0x8a96a6, 0xaab4c2);
    g.rotation.x = Math.PI / 2; // plano XY
    const gm = g.material as THREE.LineBasicMaterial;
    gm.transparent = true;
    gm.opacity = 0.55;
    // Rejilla centrada en el modelo, bajo el modelo (y bajo el suelo si hay malla)
    let zBase = this.bbox.min[2];
    if (this.grid) zBase = Math.min(zBase, this.grid.origin[2]);
    g.position.set(Math.round(c.x / step) * step, Math.round(c.y / step) * step, zBase - 0.002 * diag);
    g.renderOrder = 0;
    this.gridHelper = g;
    this.scene.add(g);
  }

  private flyTo(dirUnit: THREE.Vector3, animate: boolean) {
    const { c, diag } = this.modelExtent();
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const aspect = Math.max(this.camera.aspect, 0.3);
    const fovEff = aspect < 1 ? 2 * Math.atan(Math.tan(fov / 2) * aspect) : fov;
    const dist = (diag / 2 / Math.sin(fovEff / 2)) * 1.5; // margen para flechas y etiquetas de entrada/salida
    const toOff = dirUnit.clone().multiplyScalar(dist);
    const fromOff = this.camera.position.clone().sub(this.controls.target);
    if (!animate) {
      this.controls.target.copy(c);
      this.camera.position.copy(c).add(toOff);
      this.camera.lookAt(c);
      this.controls.update();
      this.anim = null;
      this.markDirty();
      return;
    }
    this.anim = {
      t0: performance.now(),
      dur: 400,
      fromOff,
      toOff,
      fromT: this.controls.target.clone(),
      toT: c.clone(),
    };
  }

  private stepAnim() {
    const a = this.anim!;
    const k = Math.min(1, (performance.now() - a.t0) / a.dur);
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    const t = a.fromT.clone().lerp(a.toT, e);
    // Interpola dirección y distancia por separado (evita atravesar el objetivo)
    const l0 = a.fromOff.length() || 1;
    const l1 = a.toOff.length();
    const d0 = a.fromOff.clone().divideScalar(l0);
    const d1 = a.toOff.clone().divideScalar(l1);
    const d = d0.lerp(d1, e);
    if (d.lengthSq() < 1e-8) d.copy(d1);
    d.normalize().multiplyScalar(l0 + (l1 - l0) * e);
    this.controls.target.copy(t);
    this.camera.position.copy(t).add(d);
    this.camera.lookAt(t);
    if (k >= 1) this.anim = null;
    this.markDirty();
  }

  // ───────────────────────────── Concreto ─────────────────────────────

  /** Campos mecánicos (σ₁, I_cr, Fisuración): el concreto se muestra opaco, ignorando el deslizador de transparencia. */
  private mechField(): boolean {
    return this.capField === 'sigma1' || this.capField === 'crackIndex' || this.capField === 'cracking';
  }
  private effOpacity(): number {
    return this.mechField() ? 1 : this.opacity;
  }

  private applyOpacity() {
    const o = this.effOpacity();
    const transparent = o < 1;
    for (const [m, f] of [
      [this.matSel, 1],
      [this.matUnsel, 0.35],
    ] as const) {
      m.opacity = o * f;
      m.transparent = transparent || f < 1;
      m.depthWrite = !m.transparent;
      m.needsUpdate = true;
    }
    this.applyShellStyle();
    this.edgeSel.opacity = Math.max(0.35, o);
    this.edgeUnsel.opacity = Math.max(0.2, o * 0.5);
    for (const r of this.stageRecs) {
      for (const m of [r.mat, r.capMat]) {
        m.opacity = o;
        m.transparent = transparent;
        m.depthWrite = !transparent;
        m.wireframe = this.matSel.wireframe;
        m.needsUpdate = true;
      }
    }
  }

  // ───────────────────────────── Tuberías ─────────────────────────────

  private rebuildPipes() {
    for (const p of this.pipes) {
      this.pipeGroup.remove(p.mesh);
      p.mesh.geometry.dispose();
      (p.mesh.material as THREE.Material).dispose();
    }
    this.pipes = [];
    const radius = Math.max(this.pipeOuterDiameter / 2, 0.03, 0.005 * this.modelExtent().diag); // mínimo visual: 3 cm o 0.5 % de la diagonal
    const radial = 10;
    for (const c of this.circuits) {
      const pts: THREE.Vector3[] = [];
      for (const p of c.points) {
        const v = new THREE.Vector3(...p);
        if (!pts.length || v.distanceToSquared(pts[pts.length - 1]) > 1e-12) pts.push(v);
      }
      if (pts.length < 2) continue;
      const path = new THREE.CurvePath<THREE.Vector3>();
      const cum = [0];
      for (let i = 1; i < pts.length; i++) {
        path.add(new THREE.LineCurve3(pts[i - 1], pts[i]));
        cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
      }
      const total = cum[cum.length - 1];
      const N = Math.min(6000, Math.max(pts.length * 4, Math.ceil(total / (radius * 1.2))));
      const geo = new THREE.TubeGeometry(path, N, radius, radial, false);
      const cols = new Float32Array(geo.attributes.position.count * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.45,
        metalness: 0.05,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 2;
      this.pipeGroup.add(mesh);
      this.pipes.push({ mesh, cum, total, rings: N + 1, ringVerts: radial + 1 });
      (mesh.userData as { circuitIndex: number }).circuitIndex = this.circuits.indexOf(c);
    }
    this.recolorPipes();
    this.updateStageVisibility();
    this.applyAuxClips();
  }

  private recolorPipes() {
    for (const p of this.pipes) {
      const ci = (p.mesh.userData as { circuitIndex: number }).circuitIndex;
      const circ = this.circuits[ci];
      const temps = this.waterTemps?.[ci];
      const col = p.mesh.geometry.attributes.color as THREE.BufferAttribute;
      // Los índices de temp corresponden a los vértices ORIGINALES; reconstruye acumulados originales
      let useTemps = !!temps && !!circ && temps.length === circ.points.length;
      let cumOrig: number[] = [];
      if (useTemps) {
        cumOrig = [0];
        for (let i = 1; i < circ.points.length; i++) {
          const a = circ.points[i - 1];
          const b = circ.points[i];
          cumOrig.push(cumOrig[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
        }
        if (cumOrig[cumOrig.length - 1] < 1e-9) useTemps = false;
      }
      const tot = useTemps ? cumOrig[cumOrig.length - 1] : 1;
      let seg = 0;
      for (let i = 0; i < p.rings; i++) {
        let r = PIPE_BLUE.r;
        let g = PIPE_BLUE.g;
        let b = PIPE_BLUE.b;
        if (useTemps && temps) {
          const s = (i / (p.rings - 1)) * tot;
          while (seg < cumOrig.length - 2 && cumOrig[seg + 1] < s) seg++;
          const l = cumOrig[seg + 1] - cumOrig[seg];
          const f = l > 1e-12 ? Math.min(1, Math.max(0, (s - cumOrig[seg]) / l)) : 0;
          const T = temps[seg] + (temps[seg + 1] - temps[seg]) * f;
          [r, g, b] = temperatureColor(T, this.waterRange[0], this.waterRange[1]);
        }
        for (let j = 0; j < p.ringVerts; j++) col.setXYZ(i * p.ringVerts + j, r, g, b);
      }
      col.needsUpdate = true;
    }
  }

  // ───────────────────────────── Entrada / salida ─────────────────────────────

  private rebuildArrows() {
    for (const c of [...this.arrowGroup.children]) {
      this.arrowGroup.remove(c);
      c.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as (THREE.Material & { map?: THREE.Texture }) | undefined;
        mat?.map?.dispose();
        mat?.dispose();
      });
    }
    if (!this.inletOutlet) return;
    const { inlet, outlet, bbox } = this.inletOutlet;
    const size = new THREE.Vector3(...bbox.max).sub(new THREE.Vector3(...bbox.min));
    const L = Math.max(0.8, Math.max(size.x, size.y, size.z) * 0.22);
    if (this.circuits.some((c) => c.points.length >= 2)) {
      this.buildCircuitArrows(inlet, outlet, bbox, size, L);
      this.applyAuxClips();
      return;
    }
    const mk = (face: FaceId, isInlet: boolean) => {
      const n = faceNormal(face);
      const center = faceCenter(face, bbox);
      const color = isInlet ? 0x1565d8 : 0xd62828;
      const dir = isInlet ? n.clone().negate() : n.clone(); // entrada apunta hacia adentro
      const origin = isInlet ? center.clone().addScaledVector(n, L) : center.clone();
      this.arrowGroup.add(buildArrow(origin, dir, L, color));
      const label = makeLabel(isInlet ? 'ENTRADA' : 'SALIDA', isInlet ? '#ffffff' : '#ffffff', isInlet ? '#1565d8' : '#d62828', 48);
      const aspect = (label.userData as { aspect: number }).aspect;
      const h = L * 0.38;
      label.scale.set(h * aspect, h, 1);
      label.position.copy(center).addScaledVector(n, isInlet ? L * 1.25 : L * 1.25);
      label.position.z += h * 0.9;
      this.arrowGroup.add(label);
    };
    mk(inlet, true);
    mk(outlet, false);
    this.applyAuxClips();
  }


  /**
   * Flechas de ENTRADA (azul, hacia el concreto) y SALIDA (roja, hacia afuera) en el stub real de cada circuito, con el id corto
   * del circuito (C1.2), y una etiqueta grande por cara (ENTRADA / SALIDA). Con alternancia, una misma cara puede tener ambas.
   */
  private buildCircuitArrows(inlet: FaceId, outlet: FaceId, bbox: BBox, size: THREE.Vector3, L: number): void {
    const many = this.circuits.length > 6;
    const La = Math.max(0.3, Math.min(1.0, size.length() * 0.05));
    const faces = new Map<string, { face: FaceId; isIn: boolean }>();
    for (const c of this.circuits) {
      const n = c.points.length;
      if (n < 2) continue;
      const mkEnd = (tip: Vec3, inner: Vec3, isIn: boolean) => {
        const T = new THREE.Vector3(...tip), I = new THREE.Vector3(...inner);
        const stub = T.distanceTo(I);
        if (stub < 1e-9) return;
        const dir = I.clone().sub(T).normalize(); // del extremo exterior hacia el concreto
        const len = Math.min(La, Math.max(0.15, stub * 0.9));
        const color = isIn ? 0x1565d8 : 0xd62828;
        // Entrada: la flecha termina en el extremo del tubo y apunta hacia adentro. Salida: nace en el extremo y apunta hacia afuera.
        const origin = isIn ? T.clone().addScaledVector(dir, -len) : T.clone();
        const arrowDir = isIn ? dir : dir.clone().negate();
        this.arrowGroup.add(buildArrow(origin, arrowDir, len, color));
        const label = makeLabel(c.id.replace(/^E\d+-/, ''), '#ffffff', isIn ? '#1565d8' : '#d62828', 40, false);
        const aspect = (label.userData as { aspect: number }).aspect;
        const h = many ? len * 0.45 : len * 0.6;
        label.scale.set(h * aspect, h, 1);
        const away = isIn ? dir.clone().negate() : arrowDir; // hacia afuera del concreto
        label.position.copy(isIn ? origin : T.clone().addScaledVector(away, len)).addScaledVector(away, h * 0.6);
        label.position.z += h * 0.9;
        this.arrowGroup.add(label);
      };
      const fi = c.inletFace ?? inlet, fo = c.outletFace ?? outlet;
      faces.set(`${fi}:i`, { face: fi, isIn: true });
      faces.set(`${fo}:o`, { face: fo, isIn: false });
      mkEnd(c.points[0], c.points[1], true);
      mkEnd(c.points[n - 1], c.points[n - 2], false);
    }
    // Una sola etiqueta grande por cara y tipo.
    for (const { face, isIn } of faces.values()) {
      const both = faces.has(`${face}:i`) && faces.has(`${face}:o`);
      const nrm = faceNormal(face);
      const label = makeLabel(isIn ? 'ENTRADA' : 'SALIDA', '#ffffff', isIn ? '#1565d8' : '#d62828', 48);
      const aspect = (label.userData as { aspect: number }).aspect;
      const h = L * 0.38;
      label.scale.set(h * aspect, h, 1);
      label.position.copy(faceCenter(face, bbox)).addScaledVector(nrm, L * 1.25);
      if (both) {
        // Entrada y salida en la misma cara: se separan en el plano de la cara (visible también en planta).
        const t = Math.abs(nrm.x) > 0.5 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
        label.position.addScaledVector(t, (isIn ? 1 : -1) * h * 0.65);
      } else label.position.z += h * 0.9;
      this.arrowGroup.add(label);
    }
  }

  // ───────────────────────────── Animación de campos (§4.4) ─────────────────────────────

  /** Resultado a animar (null = sin animación). Prepara buffers reutilizables, la corteza exterior y la escala fija. */
  setAnimationData(data: AnimData | null): void {
    this.animData = data;
    this.cumMin = null;
    this.bufT = this.bufS = this.bufI = this.bufC = this.crackArr = null;
    this.nodal = this.nodalCum = null;
    this.faceElem = null;
    this.lastInfo = null;
    if (!data || !data.result.snapshots.length) {
      this.animData = null;
      this.animTimes = [];
      this.grid = null;
      this.field = null;
      this.stressData = null;
      this.rebuildShell();
      this.updateCrackMeshes();
      this.syncConcreteVisibility();
      for (const a of AXES) this.capDirty[a] = true;
      this.rebuildRisk();
      this.markDirty();
      return;
    }
    const r = data.result;
    this.animTimes = r.snapshots.map((s) => s.timeH);
    this.crackCrit = data.crackCrit;
    const gridChanged = this.grid !== r.grid;
    this.grid = r.grid;
    this.range = data.tRange;
    const st = r.stress;
    this.totalElems = st ? activeElementCount(st.minCrackIndexField) : 0;
    if (st && st.snapshots.length) this.cumMin = new CumulativeMin(st);
    if (gridChanged || !this.shell) this.rebuildShell();
    this.setAnimPosition(this.animPos);
  }

  /** Opciones de la animación (campo, escala, acumulado, interpolación, superficie). */
  setAnimOptions(o: Partial<AnimOptions>): void {
    const prevField = this.animOpts.field;
    this.animOpts = { ...this.animOpts, ...o };
    if (o.field !== undefined && o.field !== prevField) this.setCapFieldInternal(this.animOpts.field);
    this.applyShellStyle();
    this.syncConcreteVisibility();
    this.setAnimPosition(this.animPos);
  }

  /** Reproduciendo (reduce la resolución de las tapas y desactiva la interpolación a 4×). */
  setAnimPlaying(playing: boolean, speed = 1): void {
    const was = this.animPlaying;
    this.animPlaying = playing;
    this.animSpeed = speed;
    if (was && !playing) for (const a of AXES) this.capDirty[a] = true; // vuelve a resolución completa
    this.markDirty();
  }

  /** Callback con la información de cada cuadro (leyenda, volumen fisurado). Se invoca como máximo cada ~150 ms al reproducir. */
  onAnimFrame(cb: ((info: AnimFrameInfo) => void) | null): void {
    this.frameCb = cb;
  }

  /** Última información de cuadro calculada. */
  frameInfo(): AnimFrameInfo | null {
    return this.lastInfo;
  }

  private setCapFieldInternal(f: AnimField) {
    // Los cuatro campos animados se corresponden con los de las tapas.
    this.setCapField(f);
  }

  /** Posición fraccionaria (índice de snapshot): interpola T, σ₁ e I_cr en los buffers y recolorea corteza, tapas y volúmenes. */
  setAnimPosition(pos: number): void {
    const d = this.animData;
    this.animPos = pos;
    if (!d) return;
    const snaps = d.result.snapshots;
    const n = snaps.length;
    const p = shouldInterpolate(this.animOpts.smooth, this.animPlaying, this.animSpeed) ? pos : Math.round(pos);
    const { i, j, a } = framePos(p, n);
    const timeH = timeAtPos(this.animTimes, p);
    this.setStageTime(timeH); // etapas colocadas (reconstruye la corteza solo si cambia el conjunto)

    // Temperatura (por celda)
    const Ti = snaps[i].temperature;
    if (!this.bufT || this.bufT.length !== Ti.length) this.bufT = new Float32Array(Ti.length);
    lerpField(Ti, snaps[j].temperature, a, this.bufT);
    this.field = this.bufT;

    // Esfuerzos (por elemento)
    const st = d.result.stress;
    let sMax = d.sigmaMax;
    let sLo = NaN;
    let sHi = NaN;
    let iLo = NaN;
    let iHi = NaN;
    let volume: CrackVolume | null = null;
    if (st && st.snapshots.length) {
      const m = st.snapshots.length;
      const si = Math.min(i, m - 1);
      const sj = Math.min(j, m - 1);
      const S0 = st.snapshots[si];
      const S1 = st.snapshots[sj];
      if (!this.bufS || this.bufS.length !== S0.sigma1.length) {
        this.bufS = new Float32Array(S0.sigma1.length);
        this.bufI = new Float32Array(S0.crackIndex.length);
        this.bufC = new Float32Array(S0.crackIndex.length);
      }
      lerpField(S0.sigma1, S1.sigma1, a, this.bufS);
      lerpField(S0.crackIndex, S1.crackIndex, a, this.bufI!, ICR_CAP);
      this.crackArr = this.animOpts.accumulate && this.cumMin ? this.cumMin.atPos(p, this.bufI!, this.bufC!) : this.bufI;
      [sLo, sHi] = arrayRange(this.bufS);
      [iLo, iHi] = arrayRange(this.crackArr!);
      if (this.animOpts.scale === 'instant') sMax = instantSigmaScale(sLo, sHi);
      if (!this.stressData || this.stressData.sigma1 !== this.bufS) {
        this.stressData = { elementGrid: st.elementGrid, sigma1: this.bufS, crackIndex: this.bufI, minCrackIndex: st.minCrackIndexField, sigmaMax: sMax };
        this.faceElem = null;
      }
      this.stressData.sigmaMax = sMax;
      volume = crackedVolume(this.crackArr!, st.elementGrid.size, this.totalElems, this.crackCrit);
    } else {
      this.stressData = null;
      this.crackArr = null;
    }

    this.updateNodal(p);

    // Temperatura: rango fijo o del instante (solo concreto colocado)
    let tr = d.tRange;
    let tLo = NaN;
    let tHi = NaN;
    const needStats = this.animOpts.scale === 'instant' || this.animOpts.field === 'temperature';
    if (needStats) {
      [tLo, tHi] = this.concreteRange(this.bufT);
      if (this.animOpts.scale === 'instant') tr = instantTemperatureRange(tLo, tHi);
    }
    this.range = tr;

    if (this.shell && this.shell.mesh.visible !== this.shellOn()) this.syncConcreteVisibility();
    this.refreshSurface();
    this.updateCrackMeshes();
    for (const ax of AXES) this.capDirty[ax] = true;
    this.markDirty();

    const f = this.animOpts.field;
    const info: AnimFrameInfo = {
      pos,
      timeH,
      field: f,
      scale: this.animOpts.scale,
      tRange: tr,
      sigmaMax: sMax,
      instMin: f === 'temperature' ? tLo : f === 'sigma1' ? sLo : iLo,
      instMax: f === 'temperature' ? tHi : f === 'sigma1' ? sHi : iHi,
      volume,
      crackCrit: this.crackCrit,
    };
    this.lastInfo = info;
    const now = performance.now();
    if (this.frameCb && (!this.animPlaying || now - this.lastInfoMs > 150)) {
      this.lastInfoMs = now;
      this.frameCb(info);
    }
  }

  /** ¿Se pinta el campo mecánico con el campo nodal continuo (no con la malla de elementos)? */
  private smoothMech(): boolean {
    return this.mechField() && !this.elementMesh;
  }

  /**
   * Campo nodal del campo activo (σ₁, I_cr o I_cr instantáneo/acumulado de Fisuración) a partir de los buffers de elemento ya
   * interpolados en el tiempo: nodal = M·elem con M (CSR elemento→nodo) calculado una sola vez por malla. Sin asignaciones por cuadro.
   */
  private updateNodal(p: number) {
    const st = this.animData?.result.stress;
    const f = this.capField;
    if (!this.smoothMech() || !st || !st.snapshots.length || !this.bufS || !this.bufI) {
      this.nodal = null;
      return;
    }
    const eg = st.elementGrid;
    if (!this.nodeMap || this.nodeMapGrid !== eg) {
      this.nodeMap = buildNodeMap(eg);
      this.nodeMapGrid = eg;
      this.bufNS = this.bufNI = this.bufNC = null;
      this.nodalCum = null;
    }
    const map = this.nodeMap;
    const N = map.nNodes;
    if (f === 'sigma1') {
      if (!this.bufNS) this.bufNS = new Float32Array(N);
      this.nodal = elemToNodes(map, this.bufS, this.bufNS);
      return;
    }
    if (!this.bufNI) this.bufNI = new Float32Array(N);
    elemToNodesIcr(map, this.bufI, this.bufNI);
    if (f === 'cracking' && this.animOpts.accumulate) {
      if (!this.nodalCum) this.nodalCum = new NodalCumulativeMin(st.snapshots.length, N, (k, out) => elemToNodesIcr(map, st.snapshots[k].crackIndex, out));
      if (!this.bufNC) this.bufNC = new Float32Array(N);
      this.nodal = this.nodalCum.atPos(framePos(p, st.snapshots.length).i, this.bufNI, this.bufNC);
    } else this.nodal = this.bufNI;
  }

  /** Color continuo del campo mecánico activo para un valor nodal (σ₁ en MPa o I_cr). Escribe en `out[o..o+2]`; NaN → gris. */
  private smoothRgbInto(v: number, out: Float32Array, o: number) {
    if (v !== v) {
      out[o] = GRAY_RGB[0];
      out[o + 1] = GRAY_RGB[1];
      out[o + 2] = GRAY_RGB[2];
    } else if (this.capField === 'sigma1') sigmaRgbInto(v, this.stressData?.sigmaMax ?? 1, out, o);
    else if (this.capField === 'cracking') crackingRgbInto(v, this.crackCrit, out, o);
    else icrSmoothRgbInto(v, out, o);
  }

  /** Pinta la corteza con el campo nodal: color por vértice (Gouraud) muestreando trilinealmente los nodos en cada vértice. */
  private paintSmooth(sh: NonNullable<ThermalViewer['shell']>, out: Float32Array) {
    const eg = this.animData?.result.stress?.elementGrid;
    if (!eg || !this.nodal) return;
    if (!this.surfSampler || this.surfSampler.shell !== sh.data || this.surfSampler.eg !== eg) {
      this.surfSampler = { s: buildSurfaceSampler(sh.data.positions, eg), shell: sh.data, eg };
      this.surfVals = new Float32Array(sh.data.nVerts);
    }
    const vals = sampleSurface(this.nodal, this.surfSampler.s, this.surfVals!);
    for (let v = 0; v < vals.length; v++) this.smoothRgbInto(vals[v], out, 3 * v);
  }

  /** Mín/máx de la temperatura en celdas de concreto colocado (°C). */
  private concreteRange(T: Float32Array): [number, number] {
    const g = this.grid;
    if (!g) return arrayRange(T);
    const useStages = !!g.stageOf && this.placed.length > 1;
    let lo = Infinity;
    let hi = -Infinity;
    for (let c = 0; c < T.length; c++) {
      if (g.mask[c] !== CELL_CONCRETE) continue;
      if (useStages) {
        const st = g.stageOf![c];
        if (st !== NO_STAGE && st < this.placed.length && !this.placed[st]) continue;
      }
      const v = T[c];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return Number.isFinite(lo) ? [lo, hi] : [NaN, NaN];
  }

  /** (Re)construye la corteza exterior (caras expuestas de las celdas de concreto colocado). No se llama por cuadro. */
  private rebuildShell() {
    const g = this.grid;
    const sig = g ? `${g.nx}x${g.ny}x${g.nz}|${this.placed.map((x) => (x ? 1 : 0)).join('')}|${this.shellGridId(g)}` : '';
    if (this.shell && this.shell.sig === sig && g) return;
    if (this.shell) {
      this.scene.remove(this.shell.mesh);
      this.shell.geo.dispose();
      this.shell = null;
    }
    this.faceElem = null;
    if (!g) return;
    const data = buildShell(g, this.placed.length > 1 ? this.placed : null);
    if (!data.nFaces) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    const col = new THREE.BufferAttribute(new Float32Array(data.nVerts * 3).fill(0.7), 3);
    col.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('color', col);
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.shellMat);
    mesh.renderOrder = 1;
    mesh.userData.isShell = true;
    this.scene.add(mesh);
    this.shell = { data, geo, mesh, sig, grayed: false };
    this.applyShellStyle();
    this.refreshSurface();
    this.syncConcreteVisibility();
    this.markDirty();
  }

  private gridIds = new WeakMap<VoxelGrid, number>();
  private gridSeq = 0;
  private shellGridId(g: VoxelGrid): number {
    let id = this.gridIds.get(g);
    if (id === undefined) this.gridIds.set(g, (id = ++this.gridSeq));
    return id;
  }

  private shellOn(): boolean {
    return this.animOpts.surface && !!this.shell && !!this.field;
  }

  /** Visibilidad del concreto: con la corteza activa se ocultan las mallas de los cuerpos y de las capas (quedan aristas y contornos). */
  private syncConcreteVisibility() {
    const on = this.shellOn();
    const staged = this.stageRecs.length > 0;
    for (const b of this.bodyRecs) {
      if (!b.selected) continue;
      b.mesh.visible = !staged && !on;
      b.lines.visible = !staged;
    }
    for (const r of this.stageRecs) {
      const pl = this.placed[r.stage];
      for (const m of r.meshes) m.visible = pl && !on;
      // La tapa de una capa solo se ve si la capa vecina (al otro lado del plano) aún no está colocada
      for (const c of r.caps) c.mesh.visible = pl && c.nbr >= 0 && !this.placed[c.nbr] && !on;
    }
    if (this.shell) this.shell.mesh.visible = on;
    this.markDirty();
  }

  /** Opacidad de la corteza: la del concreto; en modo Fisuración, translúcida para ver los volúmenes fisurados. */
  private applyShellStyle() {
    const m = this.shellMat;
    if (!m) return;
    const o = this.capField === 'cracking' && this.elementMesh ? Math.min(this.opacity, 0.18) : this.effOpacity();
    const transparent = o < 1;
    if (m.transparent !== transparent) m.needsUpdate = true;
    m.opacity = o;
    m.transparent = transparent;
    m.depthWrite = !transparent;
    if (this.shell) this.shell.grayed = false;
  }

  /** Recolorea la corteza con el campo actual (solo el atributo de color; sin recrear geometría). */
  private refreshSurface() {
    const sh = this.shell;
    if (!sh || !this.shellOn()) return;
    const col = sh.geo.getAttribute('color') as THREE.BufferAttribute;
    const out = col.array as Float32Array;
    const D = sh.data;
    const field = this.capField;
    if (this.smoothMech()) {
      if (!this.nodal) return; // el campo nodal se calcula en setAnimPosition
      sh.grayed = false;
      this.paintSmooth(sh, out);
      col.needsUpdate = true;
      return;
    }
    if (field === 'cracking') {
      if (!sh.grayed) {
        out.fill(CRACK_GRAY);
        sh.grayed = true;
        col.needsUpdate = true;
      }
      return;
    }
    sh.grayed = false;
    const mech = field !== 'temperature' && !!this.stressData ? this.mechArray() : null;
    if (mech) {
      if (!this.faceElem && this.stressData) this.faceElem = shellFaceElements(D, this.stressData.elementGrid);
      const fe = this.faceElem!;
      const sMax = this.stressData?.sigmaMax ?? 1;
      for (let f = 0; f < D.nFaces; f++) {
        const e = fe[f];
        const v = e >= 0 ? mech[e] : NaN;
        const o = 12 * f;
        if (v === v) {
          if (field === 'sigma1') sigmaRgbInto(v, sMax, out, o);
          else crackIndexRgbInto(v, out, o);
        } else {
          out[o] = GRAY_RGB[0];
          out[o + 1] = GRAY_RGB[1];
          out[o + 2] = GRAY_RGB[2];
        }
        for (let q = 1; q < 4; q++) {
          out[o + 3 * q] = out[o];
          out[o + 3 * q + 1] = out[o + 1];
          out[o + 3 * q + 2] = out[o + 2];
        }
      }
    } else {
      const T = this.field;
      const L = lut();
      const lo = this.range[0];
      const inv = this.range[1] > lo ? 1 / (this.range[1] - lo) : 0;
      const put = (o: number, v: number) => {
        if (v !== v) {
          out[o] = GRAY_RGB[0];
          out[o + 1] = GRAY_RGB[1];
          out[o + 2] = GRAY_RGB[2];
          return;
        }
        const t = (v - lo) * inv;
        const k = 3 * (t <= 0 ? 0 : t >= 1 ? 255 : Math.round(t * 255));
        out[o] = L[k];
        out[o + 1] = L[k + 1];
        out[o + 2] = L[k + 2];
      };
      if (!T) out.fill(0.7);
      else if (D.vertCells) {
        const vc = D.vertCells;
        for (let v = 0; v < D.nVerts; v++) {
          let sum = 0;
          let cnt = 0;
          for (let m = 0; m < 8; m++) {
            const c = vc[8 * v + m];
            if (c < 0) continue;
            const x = T[c];
            if (x === x) {
              sum += x;
              cnt++;
            }
          }
          put(3 * v, cnt ? sum / cnt : NaN);
        }
      } else {
        for (let f = 0; f < D.nFaces; f++) {
          put(12 * f, T[D.faceCell[f]]);
          for (let q = 1; q < 4; q++) {
            out[12 * f + 3 * q] = out[12 * f];
            out[12 * f + 3 * q + 1] = out[12 * f + 1];
            out[12 * f + 3 * q + 2] = out[12 * f + 2];
          }
        }
      }
    }
    col.needsUpdate = true;
  }

  /** Volúmenes fisurados (modo Fisuración): caras exteriores de los elementos con I_cr < 1.0 (rojo) y 1.0 ≤ I_cr < criterio (naranja). */
  private updateCrackMeshes() {
    const on = this.capField === 'cracking' && this.elementMesh && !!this.stressData && !!this.crackArr;
    const mk = (mat: THREE.Material, order: number) => {
      const geo = new THREE.BufferGeometry();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = order;
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.scene.add(mesh);
      return { mesh, buf: newRegionBuf() };
    };
    if (!this.crackRed) this.crackRed = mk(this.crackMatRed, 4);
    if (!this.crackOrange) this.crackOrange = mk(this.crackMatOrange, 5);
    const upd = (rec: { mesh: THREE.Mesh; buf: RegionBuf }) => {
      const geo = rec.mesh.geometry;
      const b = rec.buf;
      let pa = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (!pa || pa.array !== b.positions) {
        pa = new THREE.BufferAttribute(b.positions, 3);
        pa.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('position', pa);
        const na = new THREE.BufferAttribute(b.normals, 3);
        na.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('normal', na);
      }
      pa.needsUpdate = true;
      (geo.getAttribute('normal') as THREE.BufferAttribute).needsUpdate = true;
      geo.setDrawRange(0, b.count * 6);
      rec.mesh.visible = b.count > 0;
    };
    if (!on) {
      this.crackRed.mesh.visible = false;
      this.crackOrange.mesh.visible = false;
      return;
    }
    const arr = this.crackArr!;
    const eg = this.stressData!.elementGrid;
    const crit = this.crackCrit;
    regionBoundary((e) => arr[e] < ICR_CRACKED, eg, this.crackRed.buf);
    regionBoundary((e) => arr[e] >= ICR_CRACKED && arr[e] < crit, eg, this.crackOrange.buf);
    upd(this.crackRed);
    upd(this.crackOrange);
  }

  /** Canvas de WebGL (preserveDrawingBuffer) para componer el video. */
  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** Genera las tapas pendientes y dibuja un cuadro de inmediato (grabación de video, capturas). */
  renderNow(): HTMLCanvasElement {
    for (const a of AXES) {
      if (this.capDirty[a] && this.sections[a].enabled) {
        this.capDirty[a] = false;
        this.buildCap(a);
      }
    }
    this.controls.update();
    this.dirty = false;
    this.render();
    return this.renderer.domElement;
  }

  // ───────────────────────────── Secciones ─────────────────────────────

  private updateSections() {
    const active: THREE.Plane[] = [];
    const byAxis: Partial<Record<Axis, THREE.Plane>> = {};
    for (const a of AXES) {
      const s = this.sections[a];
      const i = AX_IDX[a];
      const p = this.bbox.min[i] + s.pos * (this.bbox.max[i] - this.bbox.min[i]);
      const pl = this.planes[a];
      const sign = s.flip ? -1 : 1;
      pl.normal.set(0, 0, 0);
      pl.normal.setComponent(i, sign);
      pl.constant = -sign * p;
      if (s.enabled) {
        active.push(pl);
        byAxis[a] = pl;
      }
    }
    const setClip = (m: THREE.Material, planes: THREE.Plane[]) => this.setClip(m, planes);
    this.activeSection = active;
    if (this.riskMesh) this.setClip(this.riskMesh.material as THREE.Material, active);
    for (const m of [this.shellMat, this.crackMatRed, this.crackMatOrange]) this.setClip(m, active);
    for (const m of [this.matSel, this.matUnsel, this.edgeSel, this.edgeUnsel]) setClip(m, active);
    this.applyStageClips();
    this.applyAuxClips();
    for (const a of AXES) {
      const s = this.sections[a];
      const cap = this.caps[a];
      if (!s.enabled) {
        if (cap) cap.mesh.visible = false;
        continue;
      }
      this.capDirty[a] = true; // posición/orientación/forma cambian → regenerar
      if (cap) {
        cap.mesh.visible = true;
        setClip(cap.mesh.material as THREE.Material, active.filter((p) => p !== byAxis[a]));
      }
    }
  }

  /** Rectángulo (en los dos ejes del plano) cubierto por la tapa: unión de bbox y malla. */
  private capRect(a: Axis): { u: number; v: number; umin: number; umax: number; vmin: number; vmax: number } {
    const [u, v] = AXES.filter((x) => x !== a).map((x) => AX_IDX[x]);
    let umin = this.bbox.min[u];
    let umax = this.bbox.max[u];
    let vmin = this.bbox.min[v];
    let vmax = this.bbox.max[v];
    const g = this.grid;
    if (g) {
      const n = [g.nx, g.ny, g.nz];
      umin = Math.min(umin, g.origin[u]);
      umax = Math.max(umax, g.origin[u] + n[u] * g.dx);
      vmin = Math.min(vmin, g.origin[v]);
      vmax = Math.max(vmax, g.origin[v] + n[v] * g.dx);
    }
    return { u, v, umin, umax, vmin, vmax };
  }

  private buildCap(a: Axis) {
    const s = this.sections[a];
    const ai = AX_IDX[a];
    const pos = this.bbox.min[ai] + s.pos * (this.bbox.max[ai] - this.bbox.min[ai]);
    const r = this.capRect(a);
    const du = r.umax - r.umin;
    const dv = r.vmax - r.vmin;
    // Campo nodal: ≈ 4 px por elemento (mín. la resolución base), filtro lineal → sin pixelado por elemento
    const smoothCap = this.smoothMech() && !!this.nodal && !!this.stressData;
    let res = this.animPlaying ? CAP_RES_PLAY : CAP_RES;
    if (smoothCap) res = Math.min(Math.max(res, (4 * Math.max(du, dv)) / this.stressData!.elementGrid.size), this.animPlaying ? 256 : 640);
    const k = res / Math.max(du, dv, 1e-9);
    const W = Math.max(2, Math.round(du * k));
    const H = Math.max(2, Math.round(dv * k));

    let cap = this.caps[a];
    if (!cap) {
      const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
      mesh.renderOrder = 3;
      mesh.userData.capAxis = a;
      this.capGroup.add(mesh);
      cap = { mesh, tex: null, rect: [] };
      this.caps[a] = cap;
    }
    // Geometría del rectángulo en coordenadas del modelo
    const corner = (uu: number, vv: number): Vec3 => {
      const p: Vec3 = [0, 0, 0];
      p[ai] = pos;
      p[r.u] = uu;
      p[r.v] = vv;
      return p;
    };
    const P = [corner(r.umin, r.vmin), corner(r.umax, r.vmin), corner(r.umax, r.vmax), corner(r.umin, r.vmax)];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P.flat(), 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    cap.mesh.geometry.dispose();
    cap.mesh.geometry = geo;
    cap.rect = [r.umin, r.umax, r.vmin, r.vmax, r.u, r.v];

    // Textura
    const data = new Uint8Array(W * H * 4);
    const pt: Vec3 = [0, 0, 0];
    pt[ai] = pos;
    const hasField = !!(this.grid && this.field);
    const mech = this.capField !== 'temperature' && !!this.stressData && !!this.mechArray();
    for (let j = 0; j < H; j++) {
      pt[r.v] = r.vmin + ((j + 0.5) / H) * dv;
      for (let i = 0; i < W; i++) {
        pt[r.u] = r.umin + ((i + 0.5) / W) * du;
        const o = (j * W + i) * 4;
        let R = 128;
        let G = 128;
        let B = 128;
        let A = 0;
        if (!this.grid) {
          // Sin malla: gris sólido en todo el rectángulo
          R = G = B = 150;
          A = 255;
        } else {
          const sm = this.sample(pt[0], pt[1], pt[2], !mech);
          if (mech && sm.kind !== 0) {
            // Campo mecánico: vecino más cercano de la malla de elementos; NaN (elemento inactivo / sin dato) → transparente
            const v = this.elementValue(pt[0], pt[1], pt[2]);
            if (Number.isFinite(v)) {
              let c: [number, number, number];
              if (smoothCap) {
                this.smoothRgbInto(v, this.rgbTmp, 0);
                c = [this.rgbTmp[0], this.rgbTmp[1], this.rgbTmp[2]];
              } else c = this.mechColor(v);
              if (sm.kind === 2) {
                [R, G, B] = [c[0] * 255 * 0.65 + 120 * 0.35, c[1] * 255 * 0.65 + 85 * 0.35, c[2] * 255 * 0.65 + 55 * 0.35];
                A = 190;
              } else {
                [R, G, B] = [c[0] * 255, c[1] * 255, c[2] * 255];
                A = 255;
              }
            }
          } else if (sm.kind === 1) {
            if (hasField && Number.isFinite(sm.t)) {
              const c = temperatureColor(sm.t, this.range[0], this.range[1]);
              [R, G, B] = [c[0] * 255, c[1] * 255, c[2] * 255];
            } else R = G = B = 150;
            A = 255;
          } else if (sm.kind === 2) {
            if (hasField && Number.isFinite(sm.t)) {
              const c = temperatureColor(sm.t, this.range[0], this.range[1]);
              // mezcla con marrón para distinguir el suelo
              R = c[0] * 255 * 0.65 + 120 * 0.35;
              G = c[1] * 255 * 0.65 + 85 * 0.35;
              B = c[2] * 255 * 0.65 + 55 * 0.35;
            } else [R, G, B] = [140, 104, 70];
            A = 170;
          }
        }
        data[o] = R;
        data[o + 1] = G;
        data[o + 2] = B;
        data[o + 3] = A;
      }
    }
    let tex = cap.tex;
    if (!tex || tex.image.width !== W || tex.image.height !== H) {
      tex?.dispose();
      tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      cap.tex = tex;
      const m = cap.mesh.material as THREE.MeshBasicMaterial;
      m.map = tex;
      m.needsUpdate = true;
    } else {
      (tex.image.data as Uint8Array).set(data);
    }
    tex.needsUpdate = true;
    cap.mesh.visible = true;
    // Recorte por los OTROS planos activos
    const others = AXES.filter((x) => x !== a && this.sections[x].enabled).map((x) => this.planes[x]);
    const mat = cap.mesh.material as THREE.Material;
    const prev = mat.clippingPlanes?.length ?? 0;
    mat.clippingPlanes = others.length ? others : null;
    if (prev !== others.length) mat.needsUpdate = true;
  }

  /** Muestreo trilineal del campo sobre celdas no-aire (coordenadas del modelo, m). */
  private sample(x: number, y: number, z: number, needT = true): Sample {
    const g = this.grid;
    if (!g) return { kind: 0, t: NaN };
    const { nx, ny, nz, dx, origin, mask } = g;
    const fx = (x - origin[0]) / dx;
    const fy = (y - origin[1]) / dx;
    const fz = (z - origin[2]) / dx;
    const ci = Math.floor(fx);
    const cj = Math.floor(fy);
    const ck = Math.floor(fz);
    if (ci < 0 || cj < 0 || ck < 0 || ci >= nx || cj >= ny || ck >= nz) return { kind: 0, t: NaN };
    const idx0 = ci + nx * (cj + ny * ck);
    const m0 = mask[idx0];
    if (m0 === CELL_AIR) return { kind: 0, t: NaN };
    const kind = m0 === CELL_SOIL ? 2 : 1;
    // Celdas de etapas aún no colocadas en el instante del snapshot: no son concreto
    if (kind === 1 && g.stageOf && this.placed.length > 1) {
      const st = g.stageOf[idx0];
      if (st !== NO_STAGE && st < this.placed.length && !this.placed[st]) return { kind: 0, t: NaN };
    }
    const T = this.field;
    if (!T || !needT) return { kind, t: NaN };
    const gx = fx - 0.5;
    const gy = fy - 0.5;
    const gz = fz - 0.5;
    const i0 = Math.floor(gx);
    const j0 = Math.floor(gy);
    const k0 = Math.floor(gz);
    const tx = gx - i0;
    const ty = gy - j0;
    const tz = gz - k0;
    let sw = 0;
    let st = 0;
    for (let dk = 0; dk < 2; dk++) {
      const k = k0 + dk;
      if (k < 0 || k >= nz) continue;
      const wz = dk ? tz : 1 - tz;
      for (let dj = 0; dj < 2; dj++) {
        const j = j0 + dj;
        if (j < 0 || j >= ny) continue;
        const wy = dj ? ty : 1 - ty;
        for (let di = 0; di < 2; di++) {
          const i = i0 + di;
          if (i < 0 || i >= nx) continue;
          const idx = i + nx * (j + ny * k);
          if (mask[idx] === CELL_AIR) continue;
          const v = T[idx];
          if (!Number.isFinite(v)) continue;
          const w = (di ? tx : 1 - tx) * wy * wz;
          sw += w;
          st += w * v;
        }
      }
    }
    if (sw > 1e-9) return { kind, t: st / sw };
    const v = T[idx0];
    return { kind, t: Number.isFinite(v) ? v : NaN };
  }

  /** Arreglo del campo mecánico activo (null si el campo es la temperatura o no hay dato). */
  private mechArray(): Float32Array | null {
    const d = this.stressData;
    if (!d) return null;
    if (this.capField === 'sigma1') return d.sigma1;
    if (this.capField === 'crackIndex') return d.crackIndex;
    if (this.capField === 'riskIndex') return d.minCrackIndex;
    if (this.capField === 'cracking') return this.crackArr;
    return null;
  }

  /** Valor del campo mecánico activo en el elemento que contiene el punto (vecino más cercano; NaN fuera de la malla). */
  private elementValue(x: number, y: number, z: number): number {
    const d = this.stressData;
    if (d && this.nodal && this.smoothMech()) return sampleNodal(this.nodal, d.elementGrid, x, y, z); // trilineal sobre el campo nodal
    const arr = this.mechArray();
    if (!d || !arr) return NaN;
    const { origin, size, nx, ny, nz } = d.elementGrid;
    const i = Math.floor((x - origin[0]) / size);
    const j = Math.floor((y - origin[1]) / size);
    const k = Math.floor((z - origin[2]) / size);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return NaN;
    const v = arr[i + nx * (j + ny * k)];
    return v === undefined ? NaN : v;
  }

  private rgbTmp = new Float32Array(3);

  private mechColor(v: number): [number, number, number] {
    if (this.capField === 'cracking') return v < ICR_CRACKED ? [0.84, 0.16, 0.16] : v < this.crackCrit ? [0.94, 0.54, 0.11] : [0.86, 0.87, 0.9];
    return this.capField === 'sigma1' ? sigmaColor(v, this.stressData?.sigmaMax ?? 1) : crackIndexColor(v);
  }

  // ───────────────────────────── Interacción ─────────────────────────────

  private ndc(e: PointerEvent): THREE.Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  }

  private onPointerMove = (e: PointerEvent) => {
    if (e.buttons) {
      this.emitProbe(null);
      return;
    }
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    if (this.pickMode !== 'none') {
      this.setHoverFace(this.faceUnderRay());
      return;
    }
    // Termocuplas: tooltip
    if (this.showSensors && this.sensorMeshes.length && this.sensorHoverCb) {
      const sh = this.raycaster.intersectObjects(this.sensorMeshes.filter((m) => m.visible), false);
      if (sh.length) {
        this.emitSensorHover({ id: sh[0].object.userData.sensorId as string, clientX: e.clientX, clientY: e.clientY });
        this.emitProbe(null);
        return;
      }
    }
    this.emitSensorHover(null);
    // Sonda
    const meshes = AXES.map((a) => this.caps[a]).filter((c) => c && c.mesh.visible).map((c) => c!.mesh);
    if (!this.probeCb || !meshes.length) {
      this.emitProbe(null);
      return;
    }
    const hits = this.raycaster.intersectObjects(meshes, false);
    for (const h of hits) {
      const a = h.object.userData.capAxis as Axis;
      // descarta puntos recortados por los otros planos activos
      let clipped = false;
      for (const o of AXES) {
        if (o !== a && this.sections[o].enabled && this.planes[o].distanceToPoint(h.point) < 0) clipped = true;
      }
      if (clipped) continue;
      const sm = this.sample(h.point.x, h.point.y, h.point.z);
      if (this.grid && sm.kind === 0) continue;
      const temperature = Number.isFinite(sm.t) ? sm.t : null;
      let value: number | null = temperature;
      if (this.capField !== 'temperature') {
        const v = this.elementValue(h.point.x, h.point.y, h.point.z);
        value = Number.isFinite(v) ? v : null;
      }
      this.emitProbe({ point: [h.point.x, h.point.y, h.point.z], temperature, field: this.capField === 'cracking' ? 'crackIndex' : this.capField, value });
      return;
    }
    this.emitProbe(null);
  };

  private emitSensorHover(h: { id: string; clientX: number; clientY: number } | null) {
    const id = h?.id ?? null;
    if (id === null && this.lastSensorHover === null) return;
    this.lastSensorHover = id;
    this.sensorHoverCb?.(h);
  }

  /** Clic derecho: cara del concreto bajo el cursor (por la normal del triángulo, eje dominante). */
  private onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    if (this.pickMode !== 'none' || !this.faceContextCb || !this.hasBodies) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const meshes: THREE.Mesh[] = [];
    this.concreteGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.material === this.matSel && m.visible) meshes.push(m);
    });
    for (const r of this.stageRecs) for (const m of r.meshes) if (m.visible) meshes.push(m);
    if (this.shell?.mesh.visible) meshes.push(this.shell.mesh); // corteza coloreada con el campo (reemplaza al cuerpo)
    // El raycast de three.js ignora los planos de recorte: se descartan los impactos en partes recortadas
    // (cortes de sección y planos de capa), de modo que solo cuenta lo que se ve.
    const hit = this.raycaster.intersectObjects(meshes, false).find((h) => {
      const planes = (h.object as THREE.Mesh).material as THREE.Material;
      return !(planes.clippingPlanes ?? []).some((pl) => pl.distanceToPoint(h.point) < -1e-9);
    });
    if (!hit || !hit.face) return;
    const n = hit.face.normal.clone();
    if (n.dot(this.raycaster.ray.direction) > 0) n.negate(); // normal hacia el lado del observador
    this.faceContextCb(dominantFace(n.x, n.y, n.z), e.clientX, e.clientY);
  };

  private emitProbe(p: ProbeInfo | null) {
    if (p === null && this.lastProbeNull) return;
    this.lastProbeNull = p === null;
    this.probeCb?.(p);
  }

  private onPointerLeave = () => {
    this.emitProbe(null);
    this.emitSensorHover(null);
    this.setHoverFace(null);
  };

  private onPointerDown = (e: PointerEvent) => {
    this.downXY = [e.clientX, e.clientY];
  };

  private onPointerUp = (e: PointerEvent) => {
    const d = this.downXY;
    this.downXY = null;
    if (this.pickMode === 'none' || !d || e.button !== 0) return;
    if (Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 4) return;
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const f = this.faceUnderRay();
    if (f) this.onPick?.(f);
  };

  private faceUnderRay(): FaceId | null {
    if (!this.hasBodies) return null;
    const box = new THREE.Box3(new THREE.Vector3(...this.bbox.min), new THREE.Vector3(...this.bbox.max));
    const p = this.raycaster.ray.intersectBox(box, new THREE.Vector3());
    if (!p) return null;
    let best: FaceId | null = null;
    let bd = Infinity;
    for (const a of AXES) {
      const i = AX_IDX[a];
      const dmin = Math.abs(p.getComponent(i) - this.bbox.min[i]);
      const dmax = Math.abs(p.getComponent(i) - this.bbox.max[i]);
      if (dmin < bd) {
        bd = dmin;
        best = `-${a}` as FaceId;
      }
      if (dmax < bd) {
        bd = dmax;
        best = `+${a}` as FaceId;
      }
    }
    return best;
  }

  /** Plano translúcido sobre una cara del bbox del concreto. */
  private buildFacePlane(f: FaceId, color: number, opacity: number): THREE.Mesh {
    const i = AX_IDX[f[1] as Axis];
    const size = new THREE.Vector3(...this.bbox.max).sub(new THREE.Vector3(...this.bbox.min));
    const c = faceCenter(f, this.bbox);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthTest: false, depthWrite: false }),
    );
    let geo: THREE.PlaneGeometry;
    if (i === 2) geo = new THREE.PlaneGeometry(size.x, size.y);
    else if (i === 0) {
      geo = new THREE.PlaneGeometry(size.z, size.y);
      mesh.rotation.y = Math.PI / 2;
    } else {
      geo = new THREE.PlaneGeometry(size.x, size.z);
      mesh.rotation.x = Math.PI / 2;
    }
    mesh.geometry.dispose();
    mesh.geometry = geo;
    mesh.position.copy(c);
    mesh.renderOrder = 9;
    return mesh;
  }

  private setHoverFace(f: FaceId | null) {
    if (f === this.hoverFace) return;
    this.hoverFace = f;
    if (this.hoverMesh) {
      this.scene.remove(this.hoverMesh);
      this.hoverMesh.geometry.dispose();
      (this.hoverMesh.material as THREE.Material).dispose();
      this.hoverMesh = null;
    }
    if (f) {
      this.hoverMesh = this.buildFacePlane(f, 0xffd400, 0.4);
      this.scene.add(this.hoverMesh);
    }
    this.markDirty();
  }
}

// ───────────────────────────── Utilidades ─────────────────────────────

/** FaceId según el eje dominante de una normal. */
function dominantFace(x: number, y: number, z: number): FaceId {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (az >= ax && az >= ay) return z >= 0 ? '+z' : '-z';
  if (ax >= ay) return x >= 0 ? '+x' : '-x';
  return y >= 0 ? '+y' : '-y';
}

function faceNormal(f: FaceId): THREE.Vector3 {
  const v = new THREE.Vector3();
  v.setComponent(AX_IDX[f[1] as Axis], f[0] === '+' ? 1 : -1);
  return v;
}

function faceCenter(f: FaceId, bb: BBox): THREE.Vector3 {
  const c = new THREE.Vector3(
    (bb.min[0] + bb.max[0]) / 2,
    (bb.min[1] + bb.max[1]) / 2,
    (bb.min[2] + bb.max[2]) / 2,
  );
  const i = AX_IDX[f[1] as Axis];
  c.setComponent(i, f[0] === '+' ? bb.max[i] : bb.min[i]);
  return c;
}

/** Flecha gruesa (cilindro + cono) desde `origin` hacia `dir`, longitud L, punta en origin + dir·L. */
function buildArrow(origin: THREE.Vector3, dir: THREE.Vector3, L: number, color: number): THREE.Group {
  const grp = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5 });
  const headL = L * 0.4;
  const shaftL = L - headL;
  const shaftR = L * 0.07;
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(shaftR, shaftR, shaftL, 16), mat);
  shaft.position.y = shaftL / 2;
  const head = new THREE.Mesh(new THREE.ConeGeometry(shaftR * 2.6, headL, 24), mat);
  head.position.y = shaftL + headL / 2;
  grp.add(shaft, head);
  grp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  grp.position.copy(origin);
  grp.renderOrder = 4;
  return grp;
}

/** Sprite de texto con canvas. `userData.aspect` = ancho/alto. */
function makeLabel(text: string, fg: string, bg: string, px: number, depthTest = false, opacity = 1): THREE.Sprite {
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d')!;
  const font = `bold ${px}px system-ui, Arial, sans-serif`;
  ctx.font = font;
  const pad = bg === 'transparent' ? 8 : px * 0.4;
  const w = Math.ceil(ctx.measureText(text).width + pad * 2);
  const h = Math.ceil(px * 1.5);
  cv.width = w;
  cv.height = h;
  ctx.font = font;
  if (bg !== 'transparent') {
    ctx.fillStyle = bg;
    const r = h * 0.3;
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.arcTo(w, 0, w, h, r);
    ctx.arcTo(w, h, 0, h, r);
    ctx.arcTo(0, h, 0, 0, r);
    ctx.arcTo(0, 0, w, 0, r);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + px * 0.05);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest, transparent: true, opacity }));
  sp.renderOrder = 10;
  sp.userData.aspect = w / h;
  return sp;
}
