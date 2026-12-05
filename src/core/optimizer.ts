/**
 * Optimizador del sistema de enfriamiento (docs/ARQUITECTURA.md §3.10).
 * Módulo puro (sin DOM): lo usan el worker `optimizer.worker.ts`, el cliente (que solo despacha) y las pruebas.
 * Unidades SI internas: m, s, kg, W, °C; caudal en L/min (entrada), tiempos en h.
 */
import {
  CELL_AIR,
  CELL_CONCRETE,
  type CandidateSpec,
  type Criteria,
  type FaceId,
  type OptimizerCandidate,
  type OptimizerResult,
  type PipeCircuit,
  type ProjectInput,
  type VoxelGrid,
} from '../shared/types';
import { circuitVariants } from './circuitVariants';
import { defaultStressSettings } from './mechanical';
import { runScenario } from './analysis';
import { generatePipeLayoutDetailed } from './pipeLayout';
import { assignStages } from './stages';
import { voxelize } from './voxelize';

// Propiedades del agua (ARQUITECTURA §3.4): ρ_w = 998 kg/m³, c_w = 4186 J/(kg·K).
export const WATER_RHO = 998;
export const WATER_CP = 4186;
/** Mínimo de candidatos a verificar cuando ninguno cumple (§3.10 "Verificación"). */
export const VERIFY_FALLBACK = 3;

export type Governing = OptimizerCandidate['governing'];
export type Mode = 'screen' | 'verify';

// ───────────────────────────── Mensajes worker ↔ cliente ─────────────────────────────

export type OptimizerRequest =
  | { type: 'eval'; id: number; input: ProjectInput; spec: CandidateSpec; mode: Mode }
  | { type: 'baseline'; id: number; input: ProjectInput };

export type OptimizerResponse =
  | { type: 'done'; id: number; candidate: OptimizerCandidate }
  | { type: 'baseline'; id: number; baseline: OptimizerResult['baseline'] }
  | { type: 'error'; id: number; message: string };

// ───────────────────────────── Enumeración ─────────────────────────────

/** Producto cartesiano spacings × flows × inletTemperatures × circuitModes × variantes (k, sentido) × insulationOptions × placementTemperatures. */
export function enumerateCandidates(s: ProjectInput['optimizer']): CandidateSpec[] {
  const out: CandidateSpec[] = [];
  for (const spacing of s.spacings)
    for (const flowLpm of s.flows)
      for (const inletTemperature of s.inletTemperatures)
        for (const circuitMode of s.circuitModes)
          for (const v of circuitVariants(s))
            for (const insulationR of s.insulationOptions)
              for (const placementTemperature of s.placementTemperatures)
                out.push({ spacing, flowLpm, inletTemperature, circuitMode, insulationR, placementTemperature, ...(v.circuitsPerLayer > 1 ? { circuitsPerLayer: v.circuitsPerLayer, alternateFlow: v.alternateFlow } : {}) });
  return out;
}

export function candidateId(s: CandidateSpec): string {
  const k = s.circuitsPerLayer && s.circuitsPerLayer > 1 ? `_k${s.circuitsPerLayer}${s.alternateFlow && s.alternateFlow !== 'none' ? 'A' : ''}` : '';
  return `S${s.spacing}_Q${s.flowLpm}_Tw${s.inletTemperature}_${s.circuitMode}${k}_R${s.insulationR}_T0${s.placementTemperature}`;
}

// ───────────────────────────── Aplicar candidato ─────────────────────────────

/**
 * Copia el input con los campos del candidato y cooling.enabled = true (§3.10 "Aplicar un candidato").
 * No muta `input`. Las mallas de los cuerpos (typed arrays, solo lectura) se comparten por referencia.
 */
export function applyCandidate(input: ProjectInput, spec: CandidateSpec): ProjectInput {
  const dT0 = spec.placementTemperature - input.placementTemperature; // °C, desplazamiento respecto a la T base
  return {
    ...input,
    bodies: input.bodies.map((b) => ({ ...b })),
    mix: { ...input.mix },
    soil: { ...input.soil },
    climate: { ...input.climate },
    placementTemperature: spec.placementTemperature,
    faces: input.faces.map((f) => {
      if (f.kind !== 'encofrado' && f.kind !== 'expuesta') return { ...f };
      const insulationR = f.insulationR + spec.insulationR; // m²K/W
      return { ...f, insulationR, insulationRemovalH: spec.insulationR > 0 ? Infinity : f.insulationRemovalH };
    }),
    cooling: {
      ...input.cooling,
      enabled: true,
      flowLpm: spec.flowLpm,
      inletTemperature: spec.inletTemperature,
      pipe: { ...input.cooling.pipe },
      layout: { ...input.cooling.layout, spacing: spec.spacing, layerSpacing: spec.spacing, circuitMode: spec.circuitMode, circuitsPerLayer: spec.circuitsPerLayer ?? 1, alternateFlow: spec.alternateFlow ?? 'none' },
    },
    settings: { ...input.settings },
    criteria: { ...input.criteria },
    sensors: input.sensors.map((s) => ({ ...s })),
    sensorSettings: { ...input.sensorSettings },
    stages: {
      ...input.stages,
      stages: input.stages.stages.map((st) => ({
        ...st,
        placementTemperature: st.placementTemperature + dT0,
        bodyIds: st.bodyIds ? [...st.bodyIds] : undefined,
      })),
    },
    optimizer: {
      ...input.optimizer,
      spacings: [...input.optimizer.spacings],
      flows: [...input.optimizer.flows],
      inletTemperatures: [...input.optimizer.inletTemperatures],
      circuitModes: [...input.optimizer.circuitModes],
      circuitsPerLayerOptions: input.optimizer.circuitsPerLayerOptions ? [...input.optimizer.circuitsPerLayerOptions] : undefined,
      alternateFlowOptions: input.optimizer.alternateFlowOptions ? [...input.optimizer.alternateFlowOptions] : undefined,
      insulationOptions: [...input.optimizer.insulationOptions],
      placementTemperatures: [...input.optimizer.placementTemperatures],
      costs: { ...input.optimizer.costs },
    },
  };
}

// ───────────────────────────── Geometría, costo y violación ─────────────────────────────

export interface CandidateGeometry {
  pipeLength: number; // m
  nCircuits: number;
  /** Área de caras de concreto encofrado/expuesta, m². */
  insulationArea: number;
  /** Volumen de concreto, m³. */
  volume: number;
}

export function pipeLengthOf(circuits: PipeCircuit[]): number {
  let L = 0;
  for (const c of circuits)
    for (let i = 1; i < c.points.length; i++) {
      const a = c.points[i - 1], b = c.points[i];
      L += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
  return L;
}

const DIRS: { f: FaceId; d: [number, number, number] }[] = [
  { f: '-x', d: [-1, 0, 0] }, { f: '+x', d: [1, 0, 0] },
  { f: '-y', d: [0, -1, 0] }, { f: '+y', d: [0, 1, 0] },
  { f: '-z', d: [0, 0, -1] }, { f: '+z', d: [0, 0, 1] },
];

/** Área (m²) de caras de celdas de concreto que tocan aire/borde con FaceBC encofrado o expuesta, y volumen (m³). */
export function surfaceAndVolume(grid: VoxelGrid, faces: ProjectInput['faces']): { insulationArea: number; volume: number } {
  const { nx, ny, nz, mask, dx } = grid;
  const kind = new Map<FaceId, string>(faces.map((f) => [f.face, f.kind]));
  let nFaces = 0;
  let nCells = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (mask[i + nx * (j + ny * k)] !== CELL_CONCRETE) continue;
        nCells++;
        for (const { f, d } of DIRS) {
          const kk = kind.get(f);
          if (kk !== 'encofrado' && kk !== 'expuesta') continue;
          const ii = i + d[0], jj = j + d[1], kz = k + d[2];
          const outside = ii < 0 || ii >= nx || jj < 0 || jj >= ny || kz < 0 || kz >= nz;
          if (outside || mask[ii + nx * (jj + ny * kz)] === CELL_AIR) nFaces++;
        }
      }
  return { insulationArea: nFaces * dx * dx, volume: nCells * dx * dx * dx };
}

/**
 * Costo del candidato (§3.10), $:
 *  - Tubería: pipePerM·L
 *  - Aislamiento: insulationPerM2·A_aisl si R > 0
 *  - Enfriamiento: chillingPerKWh·Σ_circuitos ṁ·c_w·max(0, T_amb,medio − T_in)·Δt_h·3600/3.6e6
 *      con ṁ = ρ_w·Q (kg/s), Q = flowLpm/60000 m³/s; ṁ·c_w·ΔT en W; W·h/1000 = kWh térmicos.
 *      Δt_h = max(0, min(endH, durationH) − startH) (se acota a la duración analizada).
 *  - Pre-enfriamiento: precoolingPerDegM3·max(0, T_base − T_colocación)·Volumen
 *  - Circuitos: perCircuit·n_circuitos (manifold, válvula, uniones y mano de obra por circuito; 0 si no se define).
 */
export function candidateCost(input: ProjectInput, spec: CandidateSpec, geo: CandidateGeometry): { cost: number; breakdown: OptimizerCandidate['costBreakdown'] } {
  const c = input.optimizer.costs;
  const pipe = c.pipePerM * geo.pipeLength;
  const insulation = spec.insulationR > 0 ? c.insulationPerM2 * geo.insulationArea : 0;
  const mdot = (WATER_RHO * spec.flowLpm) / 60000; // kg/s
  const dTw = Math.max(0, input.climate.ambientMean - spec.inletTemperature); // K
  const hours = Math.max(0, Math.min(input.cooling.endH, input.settings.durationH) - input.cooling.startH); // h
  const kWh = (geo.nCircuits * mdot * WATER_CP * dTw * hours * 3600) / 3.6e6;
  const chilling = c.chillingPerKWh * kWh;
  const precooling = c.precoolingPerDegM3 * Math.max(0, input.placementTemperature - spec.placementTemperature) * geo.volume;
  const circuits = (c.perCircuit ?? 0) * geo.nCircuits;
  return { cost: pipe + insulation + chilling + precooling + circuits, breakdown: { pipe, insulation, chilling, precooling, ...(circuits > 0 ? { circuits } : {}) } };
}

/**
 * Violación relativa (§3.10): (T − lím)/lím para T máx y ΔT; (lím − I_cr)/lím para I_cr.
 * violation = máximo de las tres; governing = criterio que lo da. Cumple si violation ≤ 0.
 */
export function violationOf(v: { Tmax: number; dTmax: number; IcrMin: number }, crit: Criteria): { violation: number; governing: Governing } {
  const rel = (num: number, lim: number) => num / (Math.abs(lim) > 1e-12 ? Math.abs(lim) : 1e-12);
  const list: [Governing, number][] = [
    ['maxTemperature', rel(v.Tmax - crit.maxTemperature, crit.maxTemperature)],
    ['maxDifferential', rel(v.dTmax - crit.maxDifferential, crit.maxDifferential)],
    ['crackIndex', rel(crit.minCrackIndex - v.IcrMin, crit.minCrackIndex)],
  ];
  let best = list[0];
  for (const e of list) if (e[1] > best[1]) best = e;
  return { violation: best[1], governing: best[0] };
}

// ───────────────────────────── Evaluación ─────────────────────────────

function selectedBodies(input: ProjectInput) {
  const bodies = input.bodies.filter((b) => b.selected);
  if (bodies.length === 0) throw new Error('No hay elementos de concreto seleccionados.');
  return bodies;
}

function valuesOf(r: ReturnType<typeof runScenario>): { Tmax: number; dTmax: number; IcrMin: number } {
  const icr = r.checks.find((c) => c.id === 'crackIndex')?.value ?? 99;
  return { Tmax: r.peak.temperature, dTmax: r.maxDifferential.value, IcrMin: icr };
}

/** Evalúa un candidato. 'screen': malla gruesa, un solo snapshot. 'verify': dx y dt del análisis. Sin termocuplas. */
export function evaluateCandidate(input: ProjectInput, spec: CandidateSpec, mode: Mode): OptimizerCandidate {
  const run = applyCandidate(input, spec);
  run.sensors = [];
  // El cribado y la verificación del optimizador no usan el análisis de esfuerzos FEM (ARQUITECTURA 3.11).
  run.stress = { ...(input.stress ?? defaultStressSettings()), enabled: false };
  const o = input.optimizer;
  if (mode === 'screen') {
    run.settings.dx = Math.min(o.screeningDx, spec.spacing / 2); // m
    run.settings.dtH = o.screeningDtH;
  }
  run.settings.snapshotEveryH = run.settings.durationH;
  const bodies = selectedBodies(run);
  const grid = voxelize(bodies, run.settings.dx, run.soil);
  assignStages(grid, bodies, run);
  const circuits = generatePipeLayoutDetailed(grid, run.cooling.layout, { outerDiameter: run.cooling.pipe.outerDiameter }).circuits;
  const res = runScenario(run, grid, circuits, 'conEnfriamiento');
  const vals = valuesOf(res);
  const { insulationArea, volume } = surfaceAndVolume(grid, run.faces);
  const geo: CandidateGeometry = { pipeLength: pipeLengthOf(circuits), nCircuits: circuits.length, insulationArea, volume };
  const { cost, breakdown } = candidateCost(input, spec, geo);
  const { violation, governing } = violationOf(vals, input.criteria);
  return {
    ...spec,
    id: candidateId(spec),
    pipeLength: geo.pipeLength,
    nCircuits: geo.nCircuits,
    ...vals,
    pass: violation <= 0,
    governing,
    violation,
    cost,
    costBreakdown: breakdown,
    verified: mode === 'verify',
  };
}

/** Escenario `sinEnfriamiento` con la malla del análisis. */
export function evaluateBaseline(input: ProjectInput): OptimizerResult['baseline'] {
  const run: ProjectInput = { ...input, settings: { ...input.settings }, sensors: [], cooling: { ...input.cooling, enabled: false } };
  run.stress = { ...(input.stress ?? defaultStressSettings()), enabled: false };
  run.settings.snapshotEveryH = run.settings.durationH;
  const bodies = selectedBodies(run);
  const grid = voxelize(bodies, run.settings.dx, run.soil);
  assignStages(grid, bodies, run);
  return valuesOf(runScenario(run, grid, [], 'sinEnfriamiento'));
}

// ───────────────────────────── Ranking y fases ─────────────────────────────

/** Primero los que cumplen por costo ascendente; después los que no, por violación ascendente. No muta. */
export function rankCandidates(cands: OptimizerCandidate[]): OptimizerCandidate[] {
  return cands.slice().sort((a, b) => {
    if (a.pass !== b.pass) return a.pass ? -1 : 1;
    const d = a.pass ? a.cost - b.cost : a.violation - b.violation;
    return d !== 0 ? d : a.cost - b.cost || (a.id < b.id ? -1 : 1);
  });
}

/** Máximo de verificaciones totales = VERIFY_MAX_FACTOR · verifyTop. */
export const VERIFY_MAX_FACTOR = 3;

/**
 * Siguiente lote de candidatos a verificar (malla fina).
 *  - Primer lote (`verified` vacío): los verifyTop primeros que cumplen el cribado o, si ninguno cumple, los 3 de menor violación.
 *  - Lotes siguientes: si ningún verificado cumple y aún hay candidatos que pasaron el cribado sin verificar, los siguientes
 *    verifyTop (por costo ascendente), hasta que alguno verificado cumpla, se agoten los que pasaron el cribado o se llegue
 *    al límite total de VERIFY_MAX_FACTOR·verifyTop verificaciones. Devuelve [] cuando no hay nada más que verificar.
 */
export function selectForVerification(screened: OptimizerCandidate[], verifyTop: number, verified: OptimizerCandidate[] = []): CandidateSpec[] {
  const batch = Math.max(1, verifyTop);
  const maxTotal = VERIFY_MAX_FACTOR * batch;
  if (verified.some((c) => c.pass)) return [];
  const done = new Set(verified.map((c) => c.id));
  const ranked = rankCandidates(screened);
  const passing = ranked.filter((c) => c.pass && !done.has(c.id));
  const room = maxTotal - verified.length;
  if (room <= 0) return [];
  if (passing.length > 0) return passing.slice(0, Math.min(batch, room)).map(specOf);
  // Ninguno pasó el cribado: solo se verifican los 3 de menor violación, una única vez.
  if (verified.length === 0 && !ranked.some((c) => c.pass)) return ranked.slice(0, VERIFY_FALLBACK).map(specOf);
  return [];
}

export function specOf(c: CandidateSpec): CandidateSpec {
  return {
    spacing: c.spacing, flowLpm: c.flowLpm, inletTemperature: c.inletTemperature,
    circuitMode: c.circuitMode, insulationR: c.insulationR, placementTemperature: c.placementTemperature,
    ...(c.circuitsPerLayer && c.circuitsPerLayer > 1 ? { circuitsPerLayer: c.circuitsPerLayer, alternateFlow: c.alternateFlow ?? 'none' } : {}),
  };
}

/** Ensambla el resultado: los verificados reemplazan a sus versiones de cribado; best/closest/recomendaciones. */
export function assembleResult(
  input: ProjectInput,
  screened: OptimizerCandidate[],
  verified: OptimizerCandidate[],
  baseline: OptimizerResult['baseline'],
  evaluations: number,
  elapsedS: number,
): OptimizerResult {
  const vById = new Map(verified.map((c) => [c.id, c]));
  const candidates = rankCandidates(screened.map((c) => vById.get(c.id) ?? c));
  const verifiedRanked = rankCandidates(verified);
  const best = verifiedRanked.find((c) => c.pass) ?? null;
  const pool = verifiedRanked.length > 0 ? verifiedRanked : candidates;
  const closest = best ? null : pool.slice().sort((a, b) => a.violation - b.violation)[0] ?? null;
  const result: OptimizerResult = { candidates, best, closest, baseline, evaluations, elapsedS, recommendations: [] };
  result.recommendations = buildRecommendations(input, result);
  return result;
}

// ───────────────────────────── Recomendaciones ─────────────────────────────

const f1 = (x: number) => x.toFixed(1);
const crit = (g: Governing) => (g === 'maxTemperature' ? 'temperatura máxima' : g === 'maxDifferential' ? 'diferencial núcleo–superficie' : 'índice de fisuración');

export function buildRecommendations(input: ProjectInput, r: Pick<OptimizerResult, 'candidates' | 'best' | 'closest' | 'baseline'>): string[] {
  const out: string[] = [];
  const ref = r.best ?? r.closest;
  const cr = input.criteria;
  if (!ref) {
    out.push('No se evaluó ningún candidato: revise las listas de parámetros del optimizador.');
    return out;
  }
  if (r.best) {
    out.push(
      `Mejor diseño: espaciamiento ${ref.spacing} m, ${ref.flowLpm} L/min, agua a ${ref.inletTemperature} °C, ${ref.circuitMode === 'perLayer' ? 'un circuito por capa' : 'circuito en serie'}, ` +
        `aislamiento adicional R = ${ref.insulationR} m²K/W, T de colocación ${ref.placementTemperature} °C; costo ${ref.cost.toFixed(0)}. ` +
        `Criterio más cercano al límite: ${crit(ref.governing)} (margen ${(-ref.violation * 100).toFixed(1)} %).`,
    );
    if (r.baseline.Tmax <= cr.maxTemperature && r.baseline.dTmax <= cr.maxDifferential && r.baseline.IcrMin >= cr.minCrackIndex)
      out.push('El escenario sin enfriamiento ya cumple los criterios: el sistema de tuberías podría no ser necesario.');
    return out;
  }
  out.push(
    `Ningún candidato cumple los criterios. El más cercano (espaciamiento ${ref.spacing} m, ${ref.flowLpm} L/min, agua a ${ref.inletTemperature} °C, ` +
      `aislamiento R = ${ref.insulationR}, T colocación ${ref.placementTemperature} °C) incumple ${crit(ref.governing)} por ${f1(ref.violation * 100)} % ` +
      `(T máx ${f1(ref.Tmax)} °C, ΔT ${f1(ref.dTmax)} °C, I_cr ${ref.IcrMin.toFixed(2)}).`,
  );
  if (ref.governing === 'maxDifferential')
    out.push('Gobierna el diferencial: aumente el aislamiento de la superficie o retrase el retiro del encofrado. El enfriamiento interno reduce el núcleo, pero el diferencial depende de la superficie.');
  else if (ref.governing === 'maxTemperature')
    out.push('Gobierna la temperatura máxima: reduzca la temperatura de colocación, el contenido de cemento o use adiciones (ceniza, escoria); pruebe menor espaciamiento o agua más fría.');
  else out.push('Gobierna el índice de fisuración: mejore el aislamiento y controle el diferencial núcleo–superficie.');
  return out;
}

// ───────────────────────────── Ejecución en serie ─────────────────────────────

export type ProgressFn = (done: number, total: number, last?: OptimizerCandidate) => void;

/** Todo el flujo en serie (pruebas y fallback sin workers): cribado → ranking → verificación → baseline → resultado. */
export function runOptimizerSync(input: ProjectInput, onProgress?: ProgressFn): OptimizerResult {
  const t0 = Date.now();
  const specs = enumerateCandidates(input.optimizer);
  let total = specs.length;
  let done = 0;
  const screened: OptimizerCandidate[] = [];
  for (const s of specs) {
    const c = evaluateCandidate(input, s, 'screen');
    screened.push(c);
    onProgress?.(++done, total, c);
  }
  const verified: OptimizerCandidate[] = [];
  total += 1; // baseline
  for (let batch = selectForVerification(screened, input.optimizer.verifyTop, verified); batch.length > 0; batch = selectForVerification(screened, input.optimizer.verifyTop, verified)) {
    total += batch.length;
    for (const s of batch) {
      const c = evaluateCandidate(input, s, 'verify');
      verified.push(c);
      onProgress?.(++done, total, c);
    }
  }
  const baseline = evaluateBaseline(input);
  onProgress?.(++done, total);
  return assembleResult(input, screened, verified, baseline, done, (Date.now() - t0) / 1000);
}
