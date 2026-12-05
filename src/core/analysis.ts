/**
 * Orquestación del análisis: ensambla solver, tuberías, series, snapshots, criterios y memoria de cálculo.
 * ARQUITECTURA.md 3.1–3.7. Unidades SI internas; tiempos de salida en horas.
 */
import {
  CELL_AIR,
  CELL_CONCRETE,
  CELL_SOIL,
  FORMWORK_PRESETS,
  CONTACT_LENGTH_CONCRETE,
  CONTACT_LENGTH_SOIL,
  type CalcEntry,
  type PourStage,
  type Sensor,
  type PipeCircuit,
  type ProjectInput,
  type RunScenarioFn,
  type ScenarioResult,
  type Snapshot,
  type StressResult,
  type StressSettings,
  type TimeSeries,
  type VoxelGrid,
} from '../shared/types';
import { addedResistance, ambientTemperature, faceU, hCombined, hourOfDay } from './boundary';
import { buildChecks, CRACK_EVAL_FROM_H, crackIndexAt, CREEP_PHI, K_RESTRAINT } from './criteria';
import {
  adiabaticRise,
  arrheniusFactor,
  Cc,
  degreeOfHydration,
  effectiveAlphaU,
  Hu,
  mixFractions,
} from './hydration';
import {
  betaBs, betaDs, betaRH, betaS1, concreteProps, crackProbability, defaultStressSettings, epsCbs0, epsCds0, fcm, JCI_P_A, JCI_P_B, SHRINKAGE_CLASS, StressRun,
  type StressLogInfo,
} from './mechanical';
import { pipeHydraulics, PipeNetwork, waterProps } from './pipes';
import { assignStages, stageBBox, stageVolumes } from './stages';
import { coarsenWarning, sectionOrder } from './calcSections';
import { FACE_ORDER, ThermalSolver } from './thermal';

/** Formatea a 3 cifras significativas en LaTeX (notación científica con \times10^{n} si procede). */
export function tex3(x: number): string {
  if (!Number.isFinite(x)) return '\\text{n/a}';
  if (x === 0) return '0';
  const e = Math.floor(Math.log10(Math.abs(x)));
  if (e < -3 || e >= 6) {
    const [m, ex] = x.toExponential(2).split('e');
    return `${m}\\times10^{${parseInt(ex, 10)}}`;
  }
  return Number(x.toPrecision(3)).toString();
}

/** Precheck adiabático instantáneo para la UI. Tpeak = T_0 + ΔT_ad (°C). */
export function computeAdiabaticEstimate(input: ProjectInput): { Cc: number; alphaU: number; Hu: number; Qinf: number; dTad: number; Tpeak: number } {
  const mix = input.mix;
  const cc = Cc(mix);
  const au = effectiveAlphaU(mix);
  const hu = Hu(mix);
  const Qinf = hu * cc * au;
  const dTad = adiabaticRise(mix);
  return { Cc: cc, alphaU: au, Hu: hu, Qinf, dTad, Tpeak: input.placementTemperature + dTad };
}

/** Pesos de interpolación trilineal sobre celdas activas (ARQUITECTURA 3.8 punto 10). */
function interpolationWeights(grid: VoxelGrid, pos: [number, number, number]): { cells: number[]; w: number[] } {
  const { nx, ny, nz, dx, origin, mask } = grid;
  const u = (pos[0] - origin[0]) / dx - 0.5;
  const v = (pos[1] - origin[1]) / dx - 0.5;
  const w = (pos[2] - origin[2]) / dx - 0.5;
  const i0 = Math.floor(u), j0 = Math.floor(v), k0 = Math.floor(w);
  const fx = u - i0, fy = v - j0, fz = w - k0;
  const cells: number[] = [];
  const ws: number[] = [];
  let sum = 0;
  for (let c = 0; c < 2; c++)
    for (let b = 0; b < 2; b++)
      for (let a = 0; a < 2; a++) {
        const i = i0 + a, j = j0 + b, k = k0 + c;
        if (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nz) continue;
        const idx = i + nx * (j + ny * k);
        if (mask[idx] === CELL_AIR) continue;
        const wt = (a ? fx : 1 - fx) * (b ? fy : 1 - fy) * (c ? fz : 1 - fz);
        if (wt <= 0) continue;
        cells.push(idx);
        ws.push(wt);
        sum += wt;
      }
  if (sum > 1e-12) return { cells, w: ws.map((x) => x / sum) };
  // Fallback: celda activa más cercana.
  let best = -1;
  let bd = Infinity;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const idx = i + nx * (j + ny * k);
        if (mask[idx] === CELL_AIR) continue;
        const d = (origin[0] + (i + 0.5) * dx - pos[0]) ** 2 + (origin[1] + (j + 0.5) * dx - pos[1]) ** 2 + (origin[2] + (k + 0.5) * dx - pos[2]) ** 2;
        if (d < bd) { bd = d; best = idx; }
      }
  return best >= 0 ? { cells: [best], w: [1] } : { cells: [], w: [] };
}

/** Red de tuberías de una etapa (los circuitos de la etapa comparten ventana de enfriamiento relativa a su colocación). */
interface StageNet {
  stage: number;
  net: PipeNetwork;
  /** Estado del último paso resuelto. */
  active: boolean;
  rev: boolean;
  wasActive: boolean;
  lastRev: boolean;
  removedW: number;
  outletMean: number;
}

/**
 * Orquesta el análisis. Las etapas de vaciado (ARQUITECTURA 3.9) se obtienen SIEMPRE llamando a assignStages(grid, input.bodies, input),
 * que reconstruye grid.stageOf (idempotente, O(celdas)); así el resultado es consistente aunque la malla se haya reutilizado
 * con otra configuración de etapas. Modo 'unico' = una etapa a t = 0 (resultados idénticos al comportamiento anterior).
 */
export const runScenario: RunScenarioFn = (input, grid, circuits, scenario, onProgress): ScenarioResult => {
  const { mix, settings, cooling, climate, criteria } = input;
  const stages: PourStage[] = assignStages(grid, input.bodies ?? [], input);
  const nStages = stages.length;
  const useCooling = scenario === 'conEnfriamiento' && cooling.enabled && circuits.length > 0;
  const usedCircuits: PipeCircuit[] = scenario === 'conEnfriamiento' ? circuits : [];
  const solver = new ThermalSolver(input, grid, stages);
  // Esfuerzos FEM (ARQUITECTURA 3.11): un paso mecánico cada everyH, acoplamiento térmico → mecánico en un solo sentido.
  const stressSettings: StressSettings = input.stress ?? { ...defaultStressSettings(), enabled: false };
  const stressRun = stressSettings.enabled && grid.nx > 0 ? new StressRun(input, grid, stressSettings, input.sensors ?? []) : null;
  const mStride = Math.max(1, Math.round(stressSettings.everyH / settings.dtH));
  const hyd = useCooling ? pipeHydraulics(cooling.pipe, cooling.flowLpm, grid.dx, mix.conductivity) : null;
  // Una red por etapa con circuitos; circuito -> (grupo, índice local).
  const groups: StageNet[] = [];
  const circGroup = new Int32Array(circuits.length).fill(-1);
  const circLocal = new Int32Array(circuits.length).fill(-1);
  if (useCooling && hyd) {
    const byStage = new Map<number, number[]>();
    circuits.forEach((c, ci) => {
      const st = Math.min(Math.max(0, c.stage ?? 0), nStages - 1);
      if (!byStage.has(st)) byStage.set(st, []);
      byStage.get(st)!.push(ci);
    });
    for (const st of [...byStage.keys()].sort((x, y) => x - y)) {
      const idxs = byStage.get(st)!;
      const net = new PipeNetwork(idxs.map((ci) => circuits[ci]), grid, hyd);
      idxs.forEach((ci, li) => { circGroup[ci] = groups.length; circLocal[ci] = li; });
      groups.push({ stage: st, net, active: false, rev: false, wasActive: false, lastRev: false, removedW: 0, outletMean: NaN });
    }
  }
  const hasNet = groups.length > 0;
  const netInfo = hasNet ? { totalLength: groups.reduce((a, g) => a + g.net.totalLength, 0), insideLength: groups.reduce((a, g) => a + g.net.insideLength, 0) } : null;
  const dtH = settings.dtH;
  const nSteps = Math.max(1, Math.round(settings.durationH / dtH));
  const snapEvery = Math.max(1, Math.round(settings.snapshotEveryH / dtH));
  const n = grid.nx * grid.ny * grid.nz;
  const { nx, ny } = grid;
  const T = solver.T;
  const emask = solver.emask;
  const stageOf = grid.stageOf!;

  /** Temperatura del agua por circuito (orden de `circuits`); NaN en redes inactivas. */
  const waterField = (): Float32Array[] => {
    const per = groups.map((g) => (g.active ? g.net.vertexTemperatures(g.rev) : g.net.nanTemperatures()));
    return circuits.map((_, ci) => per[circGroup[ci]][circLocal[ci]]);
  };

  // Termocuplas: pesos precalculados una vez.
  const sensors: Sensor[] = input.sensors ?? [];
  const sensorW = sensors.map((sn) => (sn.role === 'ambiente' || sn.role === 'aguaEntrada' || sn.role === 'aguaSalida' ? null : interpolationWeights(grid, sn.position)));
  const sensorCirc = sensors.map((sn) => (sn.circuitId !== undefined ? circuits.findIndex((c) => c.id === sn.circuitId) : -1));
  const sensorSeries: { sensorId: string; temperature: number[] }[] = sensors.map((sn) => ({ sensorId: sn.id, temperature: [] }));

  const series: TimeSeries = { timeH: [], maxConcrete: [], surfaceMean: [], differential: [], ambient: [], pipeHeatRemoval: [], waterOutlet: [], crackIndex: [] };
  const teSurfDays: number[] = [];
  const snapshots: Snapshot[] = [];
  let peakT = -Infinity;
  let peakTime = 0;
  let peakCell = 0;
  let peakField: Float32Array | null = null;
  let peakWater: Float32Array[] = [];
  const stagePk = Array.from({ length: nStages }, (_, k) => ({ temperature: -Infinity, timeH: stages[k].placementTimeH }));
  const stMax = new Float64Array(nStages);
  let maxDiff = -Infinity;
  let maxDiffTime = 0;
  let lastPct = -1;
  const agg = { gen: 0, stored: 0, boundary: 0, deep: 0, pipe: 0, iterSum: 0, steps: 0, nonConv: 0 };

  const toField = (): Float32Array => {
    const f = new Float32Array(n);
    for (let c = 0; c < n; c++) f[c] = emask[c] === CELL_AIR ? NaN : T[c]; // NaN en aire y en concreto aún no colocado
    return f;
  };

  const sample = (tH: number, i: number) => {
    let tmax = -Infinity;
    let cmax = -1;
    for (let a = 0; a < solver.conc.length; a++) {
      const c = solver.conc[a];
      if (T[c] > tmax) {
        tmax = T[c];
        cmax = c;
      }
    }
    if (nStages > 1) {
      stMax.fill(-Infinity);
      for (let a = 0; a < solver.conc.length; a++) {
        const c = solver.conc[a];
        const sg = stageOf[c];
        if (T[c] > stMax[sg]) stMax[sg] = T[c];
      }
      for (let k = 0; k < nStages; k++) {
        if (stMax[k] > stagePk[k].temperature) {
          stagePk[k].temperature = stMax[k];
          stagePk[k].timeH = tH;
        }
      }
    }
    // Tuberías activas en el paso resuelto (por etapa).
    let removedW = 0;
    let outSum = 0;
    let outCnt = 0;
    let nActive = 0;
    let lastOut = NaN;
    for (const g of groups) {
      if (!g.active) continue;
      nActive++;
      removedW += g.removedW;
      lastOut = g.outletMean;
      outSum += g.outletMean * g.net.nCircuits;
      outCnt += g.net.nCircuits;
    }
    const active = nActive > 0;
    const outletMean = nActive === 1 ? lastOut : outCnt > 0 ? outSum / outCnt : NaN;
    let smin = Infinity;
    let smean = 0;
    let cmin = -1;
    for (let a = 0; a < solver.surface.length; a++) {
      const c = solver.surface[a];
      smean += T[c];
      if (T[c] < smin) {
        smin = T[c];
        cmin = c;
      }
    }
    let diff = 0;
    if (solver.surface.length > 0) smean /= solver.surface.length;
    else {
      smean = 0;
      for (let a = 0; a < solver.conc.length; a++) smean += T[solver.conc[a]];
      smean /= Math.max(1, solver.conc.length);
    }
    if (cmin >= 0) diff = tmax - smin;
    const teD = cmin >= 0 ? solver.te[cmin] / 24 : 0;
    const ci = crackIndexAt(teD, mix.fc28, mix.alphaThermal, diff);
    for (let q = 0; q < sensors.length; q++) {
      const sn = sensors[q];
      let val = NaN;
      if (sn.role === 'ambiente') val = ambientTemperature(tH, climate);
      else if (sn.role === 'aguaEntrada' || sn.role === 'aguaSalida') {
        const cg = sensorCirc[q];
        const g = cg >= 0 ? groups[circGroup[cg]] : undefined;
        if (g && g.active) {
          const net = g.net;
          const li = circLocal[cg];
          if (net.circStart[li + 1] > net.circStart[li]) {
            const a0 = net.circStart[li];
            const b0 = net.circStart[li + 1] - 1;
            // Agua en el vértice geométrico: primer vértice (a0) o último (b0); invertido: entra por b0 y sale por a0.
            if (sn.role === 'aguaEntrada') val = g.rev ? net.Tout[a0] : net.Tin[a0];
            else val = g.rev ? net.Tin[b0] : net.Tout[b0];
          }
        }
      } else {
        const iw = sensorW[q];
        if (iw && iw.cells.length > 0) {
          let allLive = true;
          for (let m = 0; m < iw.cells.length; m++) if (emask[iw.cells[m]] === CELL_AIR) { allLive = false; break; }
          val = 0;
          if (allLive) {
            for (let m = 0; m < iw.cells.length; m++) val += iw.w[m] * T[iw.cells[m]];
          } else {
            // Celdas aún no colocadas: se interpola solo con las activas (NaN si ninguna lo está).
            let ws = 0;
            for (let m = 0; m < iw.cells.length; m++) if (emask[iw.cells[m]] !== CELL_AIR) { val += iw.w[m] * T[iw.cells[m]]; ws += iw.w[m]; }
            val = ws > 1e-12 ? val / ws : NaN;
          }
        }
      }
      sensorSeries[q].temperature.push(val);
    }
    series.timeH.push(tH);
    series.maxConcrete.push(solver.conc.length > 0 ? tmax : NaN);
    series.surfaceMean.push(smean);
    series.differential.push(diff);
    series.ambient.push(ambientTemperature(tH, climate));
    series.pipeHeatRemoval.push(active ? removedW : 0);
    series.waterOutlet.push(active ? outletMean : NaN);
    series.crackIndex.push(ci.Icr);
    teSurfDays.push(teD);
    if (diff > maxDiff) {
      maxDiff = diff;
      maxDiffTime = tH;
    }
    if (tmax > peakT) {
      peakT = tmax;
      peakTime = tH;
      peakCell = cmax;
      if (!peakField) peakField = new Float32Array(n);
      for (let c = 0; c < n; c++) peakField[c] = emask[c] === CELL_AIR ? NaN : T[c];
      peakWater = hasNet ? waterField() : [];
    }
    if (i % snapEvery === 0) {
      snapshots.push({ timeH: tH, temperature: toField(), waterTemperature: hasNet ? waterField() : [] });
    }
  };

  sample(0, 0);
  stressRun?.record(0, solver);
  for (let i = 1; i <= nSteps; i++) {
    const t0 = (i - 1) * dtH;
    const t1 = i * dtH;
    const activeNets: PipeNetwork[] = [];
    // Tuberías por etapa: ventana [p_s + startH, p_s + endH) e inversión relativas a la colocación p_s (ARQUITECTURA 3.9).
    for (const g of groups) {
      const p = stages[g.stage].placementTimeH;
      const tStart = p + cooling.startH;
      g.active = t0 >= Math.max(tStart, p) - 1e-9 && t0 < p + cooling.endH - 1e-9;
      g.rev = false;
      if (g.active && cooling.reverseEveryH > 0) g.rev = Math.floor((t0 - tStart) / cooling.reverseEveryH) % 2 === 1;
      if (g.active && (!g.wasActive || g.rev !== g.lastRev)) {
        g.net.initWater(cooling.inletTemperature);
        g.net.march(T, g.rev, cooling.inletTemperature);
      }
      if (g.active) {
        g.net.setInlet(g.rev, cooling.inletTemperature);
        activeNets.push(g.net);
      }
    }
    const stp = solver.step(t0, dtH, activeNets);
    agg.gen += stp.generatedJ; agg.stored += stp.storedJ; agg.boundary += stp.boundaryJ; agg.deep += stp.deepJ; agg.pipe += stp.pipeJ;
    agg.iterSum += stp.iterations; agg.steps++;
    if (!stp.converged) agg.nonConv++;
    for (const g of groups) {
      if (g.active) {
        const m = g.net.march(T, g.rev, cooling.inletTemperature);
        g.removedW = m.removedW;
        g.outletMean = m.outletMean;
      }
      g.wasActive = g.active;
      g.lastRev = g.rev;
    }
    sample(t1, i);
    if (stressRun && (i % mStride === 0 || i === nSteps)) stressRun.record(t1, solver);
    if (onProgress) {
      const pct = Math.floor((i / nSteps) * 100);
      if (pct !== lastPct) {
        lastPct = pct;
        onProgress(i / nSteps, t1);
      }
    }
  }

  // Instante del pico en snapshots (ordenados, sin duplicados).
  if (peakField && !snapshots.some((s) => Math.abs(s.timeH - peakTime) < 1e-9)) {
    snapshots.push({ timeH: peakTime, temperature: peakField, waterTemperature: peakWater });
    snapshots.sort((a, b) => a.timeH - b.timeH);
  }

  const ic = peakCell;
  const peak = { temperature: peakT, timeH: peakTime, cell: [ic % nx, Math.floor(ic / nx) % ny, Math.floor(ic / (nx * ny))] as [number, number, number] };

  // Índice de fisuración mínimo después de 12 h.
  let iMin = -1;
  for (let i = 0; i < series.timeH.length; i++) {
    if (series.timeH[i] >= CRACK_EVAL_FROM_H - 1e-9 && (iMin < 0 || series.crackIndex[i] < series.crackIndex[iMin])) iMin = i;
  }
  const crit = iMin >= 0 ? iMin : series.timeH.length - 1;
  const IcrMin = iMin >= 0 ? series.crackIndex[iMin] : 99;
  const stressOut = stressRun ? stressRun.finalize(snapshots.map((sn) => sn.timeH)) : null;
  const checks = buildChecks(
    criteria,
    {
      Tmax: peakT,
      tTmax: peakTime,
      dTmax: maxDiff,
      tDTmax: maxDiffTime,
      Icr: IcrMin,
      tIcr: series.timeH[crit],
    },
    stressOut ? { Icr: stressOut.result.critical.crackIndex, tIcr: stressOut.result.critical.timeH } : undefined,
  );

  const cwRes = stressOut?.result.crackWidth;
  if (cwRes && cwRes.zones.length > 0) {
    let worst = cwRes.zones[0];
    for (const z of cwRes.zones) if (Number.isNaN(z.wk) || z.wk > (Number.isNaN(worst.wk) ? Infinity : worst.wk)) worst = z;
    const anyNaN = cwRes.zones.some((z) => Number.isNaN(z.wk));
    checks.push({
      id: 'crackWidth', label: 'Ancho de fisura estimado w_k (CIRIA C660 / EN 1992-1-1)', value: anyNaN ? NaN : worst.wk,
      limit: worst.wLimit, pass: cwRes.zones.every((z) => z.pass), atTimeH: worst.timeH,
    });
  }

  // Pico por etapa: con una sola etapa coincide con el pico global.
  if (nStages === 1) {
    stagePk[0].temperature = peakT;
    stagePk[0].timeH = peakTime;
  }
  const stagePeaks = stagePk.map((pk, k) => ({
    stage: k,
    name: stages[k].name,
    temperature: Number.isFinite(pk.temperature) ? pk.temperature : NaN,
    timeH: pk.timeH,
  }));

  const calcLog = buildCalcLog(input, grid, usedCircuits, scenario, hyd, netInfo, {
    stages,
    stagePeaks,
    peak: peakT,
    peakTime,
    maxDiff,
    maxDiffTime,
    crit,
    series,
    teSurfDays,
    checks,
    sensors,
    sensorSeries,
    peakCell: peak.cell,
    tePeakCellH: solver.te[peakCell],
    nConc: solver.conc.length,
    agg,
    stress: stressOut ? { result: stressOut.result, info: stressOut.info, settings: stressSettings } : null,
  });

  return {
    scenario,
    grid,
    circuits: usedCircuits,
    series,
    snapshots,
    peak,
    maxDifferential: { value: maxDiff, timeH: maxDiffTime },
    checks,
    ...(stressOut ? { stress: stressOut.result } : {}),
    stagePeaks,
    sensorSeries,
    calcLog,
  };
};

interface LogCtx {
  stages: PourStage[];
  stagePeaks: ScenarioResult['stagePeaks'];
  peak: number;
  peakTime: number;
  maxDiff: number;
  maxDiffTime: number;
  crit: number;
  series: TimeSeries;
  teSurfDays: number[];
  checks: ScenarioResult['checks'];
  sensors: Sensor[];
  sensorSeries: ScenarioResult['sensorSeries'];
  peakCell: [number, number, number];
  /** Edad equivalente (h) de la celda del pico al final del análisis. */
  tePeakCellH: number;
  nConc: number;
  agg: { gen: number; stored: number; boundary: number; deep: number; pipe: number; iterSum: number; steps: number; nonConv: number };
  stress: { result: StressResult; info: StressLogInfo; settings: StressSettings } | null;
}

function buildCalcLog(
  input: ProjectInput,
  grid: VoxelGrid,
  circuits: PipeCircuit[],
  scenario: string,
  hyd: ReturnType<typeof pipeHydraulics> | null,
  net: { totalLength: number; insideLength: number } | null,
  ctx: LogCtx,
): CalcEntry[] {
  const { mix, climate, faces, cooling, settings } = input;
  const log: CalcEntry[] = [];
  const add = (section: string, title: string, formulaTex: string, substitutionTex: string, result: number, unit: string, reference: string, pass?: boolean) => {
    const e: CalcEntry = { section, title, formulaTex, substitutionTex, result, unit, reference };
    if (pass !== undefined) e.pass = pass;
    log.push(e);
  };
  const SF = 'Schindler & Folliard (2005)';
  const t = tex3;

  // ── Hidratación ──
  const cc = Cc(mix);
  const fr = mixFractions(mix);
  const au = effectiveAlphaU(mix);
  const hu = Hu(mix);
  const rhoc = mix.density * mix.specificHeat;
  const Qinf = hu * cc * au;
  const dTad = adiabaticRise(mix);
  const T0 = input.placementTemperature;
  const dxm = settings.dx;
  const dtH = settings.dtH;
  const DAT = 'Datos y propiedades';

  // ── 1. Datos y propiedades ──
  let nConcCells = 0, nSoilCells = 0;
  for (let c = 0; c < grid.mask.length; c++) { if (grid.mask[c] === CELL_CONCRETE) nConcCells++; else if (grid.mask[c] === CELL_SOIL) nSoilCells++; }
  const Vconc = nConcCells * dxm ** 3;
  add(DAT, 'Volumen de concreto voxelizado', 'V = N_c\\,\\Delta x^{3}', `V = ${t(nConcCells)}\\cdot${t(dxm)}^{3}`, Vconc, 'm³', 'Voxelización; ARQUITECTURA 3.1');
  const selB = (input.bodies ?? []).filter((b) => b.selected);
  if (selB.length) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const b of selB) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], b.bbox.min[a]); mx[a] = Math.max(mx[a], b.bbox.max[a]); }
    const L = [0, 1, 2].map((a) => mx[a] - mn[a]);
    add(DAT, 'Dimensiones del bloque de concreto (bbox) y espesor mínimo', 'h_{min} = \\min(L_x,\\ L_y,\\ L_z)', `h_{min} = \\min(${t(L[0])},\\ ${t(L[1])},\\ ${t(L[2])})`, Math.min(...L), 'm', 'Geometría del proyecto');
  }
  add(DAT, 'Temperatura de colocación del concreto', 'T_0 = T_{col}', `T_0 = ${t(T0)}`, T0, '°C', 'Dato del usuario');
  add(DAT, 'Capacidad calorífica volumétrica del concreto', '\\rho c = \\rho\\,c', `\\rho c = ${t(mix.density)}\\cdot${t(mix.specificHeat)}`, rhoc, 'J/(m³·K)', 'ACI 207.1R');
  add(DAT, 'Difusividad térmica del concreto', 'a = \\dfrac{k}{\\rho c}', `a = \\dfrac{${t(mix.conductivity)}}{${t(rhoc)}}`, mix.conductivity / rhoc, 'm²/s', 'Incropera; ACI 207.1R');
  const E28 = 4700 * Math.sqrt(mix.fc28);
  add(DAT, 'Módulo de elasticidad a 28 d', 'E_{28} = 4700\\sqrt{f_{c28}}', `E_{28} = 4700\\sqrt{${t(mix.fc28)}}`, E28, 'MPa', 'ACI 318');
  add(DAT, 'Coeficiente de dilatación térmica', '\\alpha_T', `\\alpha_T = ${t(mix.alphaThermal)}\\ \\text{K}^{-1}`, mix.alphaThermal, '1/K', 'Dato del usuario; ACI 207.2R');
  const h0 = hourOfDay(0, climate);
  add(DAT, `Temperatura ambiente al inicio (hora del día ${t(h0)} h)`, 'T_{amb}(t) = \\bar T + A\\sin\\!\\left[\\dfrac{2\\pi(h-9)}{24}\\right],\\ h = (h_0 + t)\\bmod 24',
    `T_{amb}(0) = ${t(climate.ambientMean)} + ${t(climate.ambientAmplitude)}\\sin\\!\\left[\\dfrac{2\\pi(${t(h0)}-9)}{24}\\right]`, ambientTemperature(0, climate), '°C', 'ACI 207.2R (senoide diaria, máximo a las 15:00)');
  add(DAT, 'Radiación solar absorbida pico', 'q_{sol,pico} = a\\,G_{pico}', `q_{sol,pico} = ${t(climate.solarAbsorptivity)}\\cdot${t(climate.solarPeak)}`, climate.solarAbsorptivity * climate.solarPeak, 'W/m²', 'ACI 207.2R');
  if (input.soil.enabled && nSoilCells > 0) {
    const sl = input.soil;
    add(DAT, `Suelo modelado (${t(sl.depth)} m, T profunda ${t(sl.deepTemperature)} °C): difusividad térmica`, 'a_s = \\dfrac{k_s}{\\rho_s c_s}', `a_s = \\dfrac{${t(sl.conductivity)}}{${t(sl.density)}\\cdot${t(sl.specificHeat)}}`, sl.conductivity / (sl.density * sl.specificHeat), 'm²/s', 'Incropera');
  }
  add('Hidratación', 'Material cementante total', 'C_c = C_{cem} + C_{esc} + C_{ca}', `C_c = ${t(mix.cement)} + ${t(mix.slag)} + ${t(mix.flyAsh)}`, cc, 'kg/m³', 'Schindler & Folliard (2005)');
  add('Hidratación', 'Relación agua/cementante', '\\mathrm{w/cm} = \\dfrac{w}{C_c}', `\\mathrm{w/cm} = \\dfrac{${t(mix.water)}}{${t(cc)}}`, fr.wcm, '–', SF);
  add('Hidratación', 'Fracción de cemento', 'p_{cem} = \\dfrac{C_{cem}}{C_c}', `p_{cem} = \\dfrac{${t(mix.cement)}}{${t(cc)}}`, fr.pCem, '–', SF);
  add('Hidratación', 'Fracción de escoria', 'p_{SLAG} = \\dfrac{C_{esc}}{C_c}', `p_{SLAG} = \\dfrac{${t(mix.slag)}}{${t(cc)}}`, fr.pSlag, '–', SF);
  add('Hidratación', 'Fracción de ceniza volante', 'p_{FA} = \\dfrac{C_{ca}}{C_c}', `p_{FA} = \\dfrac{${t(mix.flyAsh)}}{${t(cc)}}`, fr.pFA, '–', SF);
  if (mix.autoAlphaU) {
    add('Hidratación', 'Grado de hidratación último (Mills)', '\\alpha_u = \\min\\!\\left(1,\\ \\dfrac{1.031\\,\\mathrm{w/cm}}{0.194+\\mathrm{w/cm}} + 0.50\\,p_{FA} + 0.30\\,p_{SLAG}\\right)',
      `\\alpha_u = \\dfrac{1.031\\cdot${t(fr.wcm)}}{0.194+${t(fr.wcm)}} + 0.50\\cdot${t(fr.pFA)} + 0.30\\cdot${t(fr.pSlag)}`, au, '–', `Mills (1966); ${SF}`);
  } else {
    add('Hidratación', 'Grado de hidratación último (dato del usuario)', '\\alpha_u = \\alpha_{u,\\text{usuario}}', `\\alpha_u = ${t(au)}`, au, '–', SF);
  }
  add('Hidratación', 'Calor total de hidratación', 'H_u = H_{cem}p_{cem} + 461000\\,p_{SLAG} + 1.8\\times10^{6}\\,p_{FA,CaO}\\,p_{FA}',
    `H_u = ${t(mix.Hcem)}\\cdot${t(fr.pCem)} + 461000\\cdot${t(fr.pSlag)} + 1.8\\times10^{6}\\cdot${t(mix.flyAshCaO)}\\cdot${t(fr.pFA)}`, hu, 'J/kg', SF);
  add('Hidratación', 'Calor total liberable por volumen', 'Q_\\infty = H_u\\,C_c\\,\\alpha_u', `Q_\\infty = ${t(hu)}\\cdot${t(cc)}\\cdot${t(au)}`, Qinf, 'J/m³', 'ACI 207.2R; ' + SF);
  add('Hidratación', 'Elevación adiabática de temperatura', '\\Delta T_{ad} = \\dfrac{H_u\\,C_c\\,\\alpha_u}{\\rho\\,c}', `\\Delta T_{ad} = \\dfrac{${t(Qinf)}}{${t(mix.density)}\\cdot${t(mix.specificHeat)}}`, dTad, 'K', 'ACI 207.1R');
  add('Hidratación', 'Temperatura máxima adiabática', 'T_0 + \\Delta T_{ad}', `${t(T0)} + ${t(dTad)}`, T0 + dTad, '°C', 'ACI 207.1R');
  add('Hidratación', 'Edad equivalente (Arrhenius), factor a T de colocación', '\\Delta t_e = \\exp\\!\\left[\\dfrac{E_a}{R}\\left(\\dfrac{1}{T_r}-\\dfrac{1}{T}\\right)\\right]\\Delta t',
    `\\dfrac{\\Delta t_e}{\\Delta t} = \\exp\\!\\left[\\dfrac{${t(mix.Ea)}}{8.314}\\left(\\dfrac{1}{296.15}-\\dfrac{1}{${t(T0 + 273.15)}}\\right)\\right]`, arrheniusFactor(T0, mix.Ea), '–', `Freiesleben Hansen & Pedersen (1977); ${SF}`);
  const teEnd = settings.durationH;
  add('Hidratación', `Grado de hidratación α(t_e = ${t(teEnd)} h)`, '\\alpha(t_e) = \\alpha_u\\exp\\!\\left[-\\left(\\dfrac{\\tau}{t_e}\\right)^{\\beta}\\right]',
    `\\alpha = ${t(au)}\\exp\\!\\left[-\\left(\\dfrac{${t(mix.tau)}}{${t(teEnd)}}\\right)^{${t(mix.beta)}}\\right]`, degreeOfHydration(teEnd, mix.tau, mix.beta, au), '–', SF);
  add('Hidratación', `Factor de edad equivalente a la temperatura máxima (T = ${t(ctx.peak)} °C)`, '\\dfrac{\\Delta t_e}{\\Delta t} = \\exp\\!\\left[\\dfrac{E_a}{R}\\left(\\dfrac{1}{T_r}-\\dfrac{1}{T}\\right)\\right]',
    `\\dfrac{\\Delta t_e}{\\Delta t} = \\exp\\!\\left[\\dfrac{${t(mix.Ea)}}{8.314}\\left(\\dfrac{1}{296.15}-\\dfrac{1}{${t(ctx.peak + 273.15)}}\\right)\\right]`, arrheniusFactor(ctx.peak, mix.Ea), '–', `Freiesleben Hansen & Pedersen (1977); ${SF}`);
  {
    // Tasa de generación de calor isotérmica a T_0: q = H_u·C_c·[α(t_e,i) − α(t_e,i−1)]/Δt, con t_e = a_f·t.
    const af0 = arrheniusFactor(T0, mix.Ea);
    let qMax = 0, tQ = 0;
    const dtS = Math.max(1e-6, dtH * 3600);
    for (let i = 1; i * dtH <= settings.durationH + 1e-9; i++) {
      const q = (hu * cc * (degreeOfHydration(i * dtH * af0, mix.tau, mix.beta, au) - degreeOfHydration((i - 1) * dtH * af0, mix.tau, mix.beta, au))) / dtS;
      if (q > qMax) { qMax = q; tQ = i * dtH; }
    }
    add('Hidratación', `Tasa máxima de generación de calor (isotérmica a T₀, t = ${t(tQ)} h)`, '\\dot q = \\dfrac{H_u\\,C_c\\,\\left[\\alpha(t_{e,i}) - \\alpha(t_{e,i-1})\\right]}{\\Delta t}',
      `\\dot q_{max} = \\dfrac{${t(hu)}\\cdot${t(cc)}\\cdot\\Delta\\alpha}{${t(dtS)}\\ \\text{s}}\\ (a_f = ${t(af0)})`, qMax, 'W/m³', `ARQUITECTURA 3.2; ${SF}`);
  }
  {
    const teC = ctx.tePeakCellH;
    add('Hidratación', `Edad equivalente acumulada de la celda del pico al final del análisis (t = ${t(settings.durationH)} h)`, 't_e = \\sum_i a_{f,i}\\,\\Delta t_i,\\quad a_{f,i} = \\exp\\!\\left[\\dfrac{E_a}{R}\\left(\\dfrac{1}{T_r}-\\dfrac{1}{T_i}\\right)\\right]',
      `t_e = ${t(teC)}\\ \\text{h}\\ \\Rightarrow\\ \\alpha(t_e) = ${t(degreeOfHydration(teC, mix.tau, mix.beta, au))}`, teC, 'h', `Freiesleben Hansen & Pedersen (1977); ${SF}`);
  }

  // ── 3. Propiedades térmicas y método numérico ──
  {
    const MET = 'Propiedades térmicas y método numérico';
    const A0 = dxm * dxm;
    const nAct = nConcCells + nSoilCells;
    add(MET, 'Ecuación de conducción de calor con generación interna', '\\rho c\\,\\dfrac{\\partial T}{\\partial t} = \\nabla\\!\\cdot\\!\\left(k\\,\\nabla T\\right) + \\dot q',
      `\\rho c = ${t(rhoc)}\\ \\text{J/(m}^{3}\\text{K)},\\ k = ${t(mix.conductivity)}\\ \\text{W/(m·K)}`, mix.conductivity, 'W/(m·K)', 'ARQUITECTURA 3.1; Incropera');
    add(MET, `Discretización por volúmenes finitos (malla regular ${grid.nx}×${grid.ny}×${grid.nz}, 1 celda de aire de margen; ${t(nConcCells)} celdas de concreto y ${t(nSoilCells)} de suelo)`,
      '\\left(\\dfrac{\\rho c\\,V}{\\Delta t} + \\sum G_{nb} + \\sum G_{bc} + G_{pipe}\\right)T_P - \\sum G_{nb}T_{nb} = \\dfrac{\\rho c\\,V}{\\Delta t}T_P^{old} + \\dot q V + \\sum G_{bc}T_{ext} + q_{sol}A + G_{pipe}T_{w,in}',
      `V = ${t(dxm)}^{3} = ${t(dxm ** 3)}\\ \\text{m}^{3},\\ N_{activas} = ${t(nAct)}`, nAct, 'celdas', 'ARQUITECTURA 3.1; Patankar (1980)');
    add(MET, 'Tamaño de celda Δx', '\\Delta x', `\\Delta x = ${t(dxm)}\\ \\text{m}`, dxm, 'm', 'Dato del análisis');
    add(MET, 'Conductancia entre celdas vecinas (conducción, media armónica)', 'G = \\dfrac{A\\,k_h}{\\Delta x},\\quad k_h = \\dfrac{2k_1k_2}{k_1+k_2},\\quad A = \\Delta x^{2}',
      `G = \\dfrac{${t(A0)}\\cdot${t(mix.conductivity)}}{${t(dxm)}}`, (A0 * mix.conductivity) / dxm, 'W/K', 'ARQUITECTURA 3.1; Patankar (1980)');
    add(MET, 'Integración temporal: Euler implícito (θ = 1), paso Δt', '\\dfrac{T^{n+1}-T^{n}}{\\Delta t} = f\\!\\left(T^{n+1}\\right)',
      `\\Delta t = ${t(dtH)}\\ \\text{h} = ${t(dtH * 3600)}\\ \\text{s}`, dtH * 3600, 's', 'ARQUITECTURA 3.1');
    const nSteps = Math.max(1, Math.round(settings.durationH / dtH));
    add(MET, 'Número de pasos de tiempo', 'N = \\dfrac{t_{total}}{\\Delta t}', `N = \\dfrac{${t(settings.durationH)}}{${t(dtH)}}`, nSteps, 'pasos', 'ARQUITECTURA 3.1');
    const Fo = ((mix.conductivity / rhoc) * dtH * 3600) / (dxm * dxm);
    add(MET, 'Criterio de estabilidad: número de Fourier de celda (Euler implícito es incondicionalmente estable; Fo orienta la resolución temporal)', '\\mathrm{Fo} = \\dfrac{a\\,\\Delta t}{\\Delta x^{2}}',
      `\\mathrm{Fo} = \\dfrac{${t(mix.conductivity / rhoc)}\\cdot${t(dtH * 3600)}}{${t(dxm)}^{2}}`, Fo, '–', 'Patankar (1980); Incropera');
    add(MET, 'Corrección de Picard por paso: la fuente de hidratación se evalúa con T = (T_old + T_new)/2, se resuelve, se recalcula la fuente y se resuelve de nuevo', 'T^{*} = \\tfrac{1}{2}\\left(T^{n} + T^{n+1}\\right)',
      `\\dot q = \\dfrac{H_u C_c\\,\\Delta\\alpha(T^{*})}{\\Delta t}`, 1, 'iteración', 'ARQUITECTURA 3.2');
    const avgIt = ctx.agg.steps > 0 ? ctx.agg.iterSum / ctx.agg.steps : 0;
    add(MET, `Solución del sistema SPD: gradiente conjugado precondicionado (Jacobi, sin matriz; tol. relativa 10⁻⁸, máx. 1000 iter.): iteraciones promedio por resolución; ${ctx.agg.nonConv} paso(s) sin converger`,
      '\\dfrac{\\lVert b - A x\\rVert}{\\lVert b\\rVert} \\le 10^{-8}', `\\bar n_{it} = \\dfrac{${t(ctx.agg.iterSum)}}{${t(ctx.agg.steps)}}`, avgIt, 'iter', 'ARQUITECTURA 3.1; Saad (2003)', ctx.agg.nonConv === 0);
    const G = ctx.agg;
    const resid = G.gen > 0 ? (G.gen - G.stored - G.boundary - G.deep - G.pipe) / G.gen : 0;
    add(MET, `Balance global de energía: generada ${t(G.gen / 1e9)} GJ = almacenada ${t(G.stored / 1e9)} + contornos ${t(G.boundary / 1e9)} + fondo del suelo ${t(G.deep / 1e9)} + agua ${t(G.pipe / 1e9)} GJ`,
      'E_{gen} = \\Delta E_{alm} + E_{contorno} + E_{suelo} + E_{agua} + \\varepsilon', `\\varepsilon = \\dfrac{E_{gen} - \\Delta E_{alm} - E_{contorno} - E_{suelo} - E_{agua}}{E_{gen}} = ${t(resid * 100)}\\ \\%`, resid * 100, '%', 'ARQUITECTURA 3.1');
  }

  // ── Etapas de vaciado (ARQUITECTURA 3.9) ──
  if (ctx.stages.length > 1 || (input.stages && input.stages.mode !== 'unico')) {
    const vols = stageVolumes(grid, ctx.stages);
    const distinctT = new Set(ctx.stages.map((x) => x.placementTemperature)).size > 1;
    const REF = 'ARQUITECTURA 3.9; ACI 207.1R';
    ctx.stages.forEach((st, k) => {
      const bb = stageBBox(grid, k);
      const cotas = bb ? `${t(bb.min[2])} a ${t(bb.max[2])} m` : 'sin celdas';
      add('Etapas', `Etapa ${k + 1} — ${st.name}: cotas ${cotas}, colocación a t = ${t(st.placementTimeH)} h con T = ${t(st.placementTemperature)} °C`,
        'V_s = N_s\\,\\Delta x^{3}', `V_s = ${t(vols[k] / dxm ** 3)}\\cdot${t(dxm)}^{3}`, vols[k], 'm³', REF);
      add('Etapas', `Etapa ${k + 1} — elevación adiabática de temperatura ΔT_ad`, '\\Delta T_{ad} = \\dfrac{H_u\\,C_c\\,\\alpha_u}{\\rho\\,c}', `\\Delta T_{ad} = ${t(dTad)}`, dTad, 'K', 'ACI 207.1R');
      if (distinctT) add('Etapas', `Etapa ${k + 1} — temperatura máxima adiabática`, 'T_{0,s} + \\Delta T_{ad}', `${t(st.placementTemperature)} + ${t(dTad)}`, st.placementTemperature + dTad, '°C', 'ACI 207.1R');
      const pk = ctx.stagePeaks[k];
      if (pk && Number.isFinite(pk.temperature)) {
        add('Etapas', `Etapa ${k + 1} — temperatura pico simulada (t = ${t(pk.timeH)} h)`, 'T_{pico,s} = \\max_{celdas\\in s,\\,t} T', `T_{pico,${k + 1}} = ${t(pk.temperature)}`, pk.temperature, '°C', REF);
      }
    });
  } else {
    const st0 = ctx.stages[0];
    add('Etapas', `Vaciado único en una etapa: colocación a t = ${t(st0?.placementTimeH ?? 0)} h con T = ${t(st0?.placementTemperature ?? T0)} °C (todo el concreto se activa al inicio)`,
      'V_s = N_c\\,\\Delta x^{3}', `V_s = ${t(nConcCells)}\\cdot${t(dxm)}^{3}`, Vconc, 'm³', 'ARQUITECTURA 3.9; ACI 207.1R');
  }

  // ── Contornos ──
  const hw = hCombined(climate.wind);
  add('Contornos', 'Coeficiente combinado convección+radiación', climate.wind <= 5 ? 'h = 5.6 + 3.9\\,v' : 'h = 7.2\\,v^{0.78}',
    climate.wind <= 5 ? `h = 5.6 + 3.9\\cdot${t(climate.wind)}` : `h = 7.2\\cdot${t(climate.wind)}^{0.78}`, hw, 'W/(m²·K)', 'Jürges (1924); ACI 207.2R');
  const kSoil = input.soil.conductivity;
  for (const d of FACE_ORDER) {
    const bc = faces.find((b) => b.face === d);
    if (!bc) continue;
    const kc = mix.conductivity;
    const half = `\\dfrac{${t(dxm)}}{2\\cdot${t(kc)}}`;
    const U0 = faceU(bc, climate.wind, 0, kc, dxm, kc, kSoil);
    const ref = 'ARQUITECTURA 3.3b; ACI 207.2R';
    switch (bc.kind) {
      case 'encofrado': {
        const mat = bc.formworkMaterial === 'personalizado' ? 'personalizado' : FORMWORK_PRESETS[bc.formworkMaterial]?.label ?? bc.formworkMaterial;
        const R0 = addedResistance(bc, 0);
        add('Contornos', `U efectivo cara ${d} (encofrado ${mat}, R_f = ${t(bc.formworkR)} m²K/W, aislamiento R = ${t(bc.insulationR)} m²K/W; t = 0)`,
          'U = \\dfrac{1}{\\dfrac{\\Delta x}{2k} + R_f + R_{ins} + \\dfrac{1}{h}}',
          `U = \\dfrac{1}{${half} + ${t(bc.formworkR)} + ${t(bc.insulationR)} + \\dfrac{1}{${t(hw)}}}\\ (R(0) = ${t(R0)})`, U0, 'W/(m²·K)', ref);
        if (Number.isFinite(bc.formworkRemovalH) || Number.isFinite(bc.insulationRemovalH)) {
          const Ua = faceU(bc, climate.wind, Infinity, kc, dxm, kc, kSoil);
          add('Contornos', `U efectivo cara ${d} tras retirar encofrado (${t(bc.formworkRemovalH)} h) y aislamiento (${t(bc.insulationRemovalH)} h): se comporta como expuesta`,
            'U = \\dfrac{1}{\\dfrac{\\Delta x}{2k} + \\dfrac{1}{h}}', `U = \\dfrac{1}{${half} + \\dfrac{1}{${t(hw)}}}`, Ua, 'W/(m²·K)', ref);
        }
        break;
      }
      case 'expuesta': {
        add('Contornos', `U efectivo cara ${d} (expuesta${bc.insulationR > 0 ? `, manta R = ${t(bc.insulationR)} m²K/W` : ', sin manta'}; t = 0)`,
          'U = \\dfrac{1}{\\dfrac{\\Delta x}{2k} + R_{ins} + \\dfrac{1}{h}}', `U = \\dfrac{1}{${half} + ${t(addedResistance(bc, 0))} + \\dfrac{1}{${t(hw)}}}`, U0, 'W/(m²·K)', ref);
        if (bc.insulationR > 0 && Number.isFinite(bc.insulationRemovalH)) {
          const Ua = faceU(bc, climate.wind, Infinity, kc, dxm, kc, kSoil);
          add('Contornos', `U efectivo cara ${d} tras retirar la manta (${t(bc.insulationRemovalH)} h)`,
            'U = \\dfrac{1}{\\dfrac{\\Delta x}{2k} + \\dfrac{1}{h}}', `U = \\dfrac{1}{${half} + \\dfrac{1}{${t(hw)}}}`, Ua, 'W/(m²·K)', ref);
        }
        break;
      }
      case 'concretoExistente':
        add('Contornos', `U efectivo cara ${d} (contacto con concreto existente a ${t(bc.contactTemperature)} °C)`,
          'U = \\dfrac{1}{\\dfrac{\\Delta x}{2k} + \\dfrac{L_c}{k_c}}', `U = \\dfrac{1}{${half} + \\dfrac{${t(CONTACT_LENGTH_CONCRETE)}}{${t(kc)}}}`, U0, 'W/(m²·K)', ref);
        break;
      case 'suelo':
        add('Contornos', `U efectivo cara ${d} (contacto con suelo/roca a ${t(bc.contactTemperature)} °C)`,
          'U = \\dfrac{1}{\\dfrac{\\Delta x}{2k} + \\dfrac{L_s}{k_s}}', `U = \\dfrac{1}{${half} + \\dfrac{${t(CONTACT_LENGTH_SOIL)}}{${t(kSoil)}}}`, U0, 'W/(m²·K)', ref);
        break;
      default:
        add('Contornos', `U efectivo cara ${d} (adiabática)`, 'U = 0', 'U = 0\\ (\\text{adiabática})', 0, 'W/(m²·K)', ref);
    }
  }

  {
    const kc = mix.conductivity;
    const bcTop = faces.find((b) => b.face === '+z');
    const Utop = bcTop ? faceU(bcTop, climate.wind, 0, kc, dxm, kc, kSoil) : 0;
    add('Contornos', 'Conductancia de contorno por cara de celda', 'G_{bc} = A\\,U,\\quad A = \\Delta x^{2}', `G_{bc} = ${t(dxm * dxm)}\\cdot${t(Utop)}\\ (\\text{cara }+z,\\ t=0)`, dxm * dxm * Utop, 'W/K', 'ARQUITECTURA 3.3b');
    add('Contornos', 'Flujo solar absorbido (solo cara +z sin encofrado ni manta; máximo al mediodía)', 'q_{sol} = a\\,G_{pico}\\max\\!\\left(0,\\ \\sin\\dfrac{\\pi(h-6)}{12}\\right)',
      `q_{sol,max} = ${t(climate.solarAbsorptivity)}\\cdot${t(climate.solarPeak)}`, climate.solarAbsorptivity * climate.solarPeak, 'W/m²', 'ACI 207.2R; ARQUITECTURA 3.3');
    if (input.soil.enabled && grid.soilLayers > 0) {
      add('Contornos', `Contorno del fondo del dominio de suelo a T fija = ${t(input.soil.deepTemperature)} °C`, 'G = \\dfrac{A\\,k_s}{\\Delta x/2}',
        `G = \\dfrac{${t(dxm * dxm)}\\cdot${t(kSoil)}}{${t(dxm)}/2}`, (dxm * dxm * kSoil) / (dxm / 2), 'W/K', 'ARQUITECTURA 3.3');
    }
    for (const bc of faces) {
      if (bc.kind !== 'encofrado' && !(bc.kind === 'expuesta' && bc.insulationR > 0)) continue;
      if (!Number.isFinite(bc.formworkRemovalH) && !Number.isFinite(bc.insulationRemovalH)) continue;
      const enc = bc.kind === 'encofrado';
      add('Contornos', `Programa de retiros cara ${bc.face}: ${enc ? `encofrado a las ${t(bc.formworkRemovalH)} h; ` : ''}aislamiento/manta a las ${t(bc.insulationRemovalH)} h`,
        enc ? 'R(t) = R_f\\,[t<t_f] + R_{ins}\\,[t<t_{ins}]' : 'R(t) = R_{ins}\\,[t<t_{ins}]',
        `R(0) = ${t(addedResistance(bc, 0))}\\ \\text{m}^{2}\\text{K/W}\\ \\to\\ R(\\infty) = 0`, addedResistance(bc, 0), 'm²·K/W', 'ARQUITECTURA 3.3b');
    }
  }

  // ── 6. Enfriamiento ──
  if (hyd && net) {
    const w = waterProps();
    const Di = cooling.pipe.innerDiameter;
    const Do = cooling.pipe.outerDiameter;
    add('Enfriamiento', 'Gasto másico por circuito', '\\dot m = \\rho_w\\,Q', `\\dot m = ${t(w.rho)}\\cdot\\dfrac{${t(cooling.flowLpm)}}{60000}`, hyd.mdot, 'kg/s', 'ACI 207.4R');
    add('Enfriamiento', 'Número de Reynolds', '\\mathrm{Re} = \\dfrac{4\\dot m}{\\pi D_i \\mu}', `\\mathrm{Re} = \\dfrac{4\\cdot${t(hyd.mdot)}}{\\pi\\cdot${t(Di)}\\cdot${t(w.mu)}}`, hyd.Re, '–', 'Incropera');
    add('Enfriamiento', 'Número de Prandtl', '\\mathrm{Pr} = \\dfrac{c_w\\mu}{k_w}', `\\mathrm{Pr} = \\dfrac{${t(w.cp)}\\cdot${t(w.mu)}}{${t(w.k)}}`, hyd.Pr, '–', 'Incropera');
    if (hyd.correlation === 'laminar') {
      add('Enfriamiento', 'Número de Nusselt (laminar, Re < 2300)', '\\mathrm{Nu} = 3.66', `\\mathrm{Nu} = 3.66`, hyd.Nu, '–', 'Incropera (flujo laminar desarrollado, T_s const.)');
    } else if (hyd.correlation === 'gnielinski') {
      add('Enfriamiento', 'Número de Nusselt (Gnielinski, 2300 ≤ Re < 10 000)', '\\mathrm{Nu} = \\dfrac{(f/8)(\\mathrm{Re}-1000)\\mathrm{Pr}}{1+12.7\\sqrt{f/8}\\,(\\mathrm{Pr}^{2/3}-1)},\\ f=(0.79\\ln\\mathrm{Re}-1.64)^{-2}',
        `f = ${t(hyd.f ?? 0)},\\ \\mathrm{Nu} = \\dfrac{(${t((hyd.f ?? 0) / 8)})(${t(hyd.Re)}-1000)(${t(hyd.Pr)})}{1+12.7\\sqrt{${t((hyd.f ?? 0) / 8)}}\\,(${t(hyd.Pr)}^{2/3}-1)}`, hyd.Nu, '–', 'Gnielinski (1976)');
    } else {
      add('Enfriamiento', 'Número de Nusselt (Dittus-Boelter, Re ≥ 10 000)', '\\mathrm{Nu} = 0.023\\,\\mathrm{Re}^{0.8}\\mathrm{Pr}^{0.4}', `\\mathrm{Nu} = 0.023\\cdot${t(hyd.Re)}^{0.8}\\cdot${t(hyd.Pr)}^{0.4}`, hyd.Nu, '–', 'Dittus & Boelter; Incropera');
    }
    add('Enfriamiento', 'Coeficiente de convección interior', 'h_i = \\dfrac{\\mathrm{Nu}\\,k_w}{D_i}', `h_i = \\dfrac{${t(hyd.Nu)}\\cdot${t(w.k)}}{${t(Di)}}`, hyd.hi, 'W/(m²·K)', 'Incropera');
    add('Enfriamiento', "Resistencia por metro: convección interior", "R'_{conv} = \\dfrac{1}{h_i\\,\\pi D_i}", `R'_{conv} = \\dfrac{1}{${t(hyd.hi)}\\cdot\\pi\\cdot${t(Di)}}`, hyd.Rterms.conv, 'm·K/W', 'ACI 207.4R');
    add('Enfriamiento', "Resistencia por metro: pared del tubo", "R'_{pared} = \\dfrac{\\ln(D_o/D_i)}{2\\pi k_p}", `R'_{pared} = \\dfrac{\\ln(${t(Do)}/${t(Di)})}{2\\pi\\cdot${t(cooling.pipe.pipeConductivity)}}`, hyd.Rterms.wall, 'm·K/W', 'ACI 207.4R');
    add('Enfriamiento', "Resistencia por metro: concreto (radio equivalente de Peaceman)", "R'_{conc} = \\dfrac{\\ln(r_e/r_o)}{2\\pi k_c},\\ r_e = 0.208\\,\\Delta x",
      `R'_{conc} = \\dfrac{\\ln(${t(hyd.rEquiv)}/${t(Do / 2)})}{2\\pi\\cdot${t(mix.conductivity)}}`, hyd.Rterms.ground, 'm·K/W', 'Peaceman (1978)');
    add('Enfriamiento', "Resistencia total por metro", "R' = R'_{conv} + R'_{pared} + R'_{conc}", `R' = ${t(hyd.Rterms.conv)} + ${t(hyd.Rterms.wall)} + ${t(hyd.Rterms.ground)}`, hyd.Rprime, 'm·K/W', 'ACI 207.4R');
    for (const wmsg of hyd.warnings) add('Enfriamiento', `Advertencia: ${wmsg}`, '\\text{—}', '\\text{—}', NaN, '', 'ARQUITECTURA 3.4');
    add('Enfriamiento', 'Longitud total de tubería', 'L = \\sum_{circuitos} L_c', `L = ${t(net.totalLength)}\\ \\text{(${circuits.length} circuito(s); dentro de celdas activas: ${t(net.insideLength)} m)}`, net.totalLength, 'm', 'Trazado generado');
    const EN = 'Enfriamiento';
    const Qv = cooling.flowLpm / 60000;
    add(EN, 'Velocidad media del agua en la tubería', 'v = \\dfrac{Q}{\\pi D_i^{2}/4}', `v = \\dfrac{${t(Qv)}}{\\pi\\cdot${t(Di)}^{2}/4}`, Qv / ((Math.PI * Di * Di) / 4), 'm/s', 'ACI 207.4R');
    const Lseg = dxm / 2;
    const NTU = Lseg / (hyd.mdot * w.cp * hyd.Rprime);
    add(EN, 'Unidades de transferencia NTU de un tramo de longitud Δx/2 (tramos de longitud ≤ Δx/2)', '\\mathrm{NTU} = \\dfrac{L}{\\dot m\\,c_w\\,R\'}', `\\mathrm{NTU} = \\dfrac{${t(Lseg)}}{${t(hyd.mdot)}\\cdot${t(w.cp)}\\cdot${t(hyd.Rprime)}}`, NTU, '–', 'Incropera (método ε-NTU); ARQUITECTURA 3.4');
    const Gp = hyd.mdot * w.cp * (1 - Math.exp(-NTU));
    add(EN, 'Conductancia del tramo al agua (acoplada implícitamente a la diagonal)', 'G_{pipe} = \\dot m\\,c_w\\left(1 - e^{-\\mathrm{NTU}}\\right)', `G_{pipe} = ${t(hyd.mdot)}\\cdot${t(w.cp)}\\cdot\\left(1 - e^{-${t(NTU)}}\\right)`, Gp, 'W/K', 'Incropera (método ε-NTU); ARQUITECTURA 3.4');
    const Tc = ctx.peak;
    const Tout1 = Tc + (cooling.inletTemperature - Tc) * Math.exp(-NTU);
    add(EN, `Balance de agua en un tramo: T de salida (ejemplo con T_c = T máx = ${t(Tc)} °C y T_w,in = ${t(cooling.inletTemperature)} °C)`, 'T_{w,out} = T_c + \\left(T_{w,in} - T_c\\right)e^{-\\mathrm{NTU}}',
      `T_{w,out} = ${t(Tc)} + (${t(cooling.inletTemperature)} - ${t(Tc)})\\,e^{-${t(NTU)}}`, Tout1, '°C', 'Incropera (método ε-NTU); ARQUITECTURA 3.4');
    add(EN, `Operación: de ${t(cooling.startH)} h a ${t(cooling.endH)} h con T de entrada ${t(cooling.inletTemperature)} °C; inversión ${cooling.reverseEveryH > 0 ? `cada ${t(cooling.reverseEveryH)} h` : 'nunca'}; ${t(circuits.length)} circuito(s)`,
      't_{op} = t_{fin} - t_{ini}', `t_{op} = ${t(cooling.endH)} - ${t(cooling.startH)}`, cooling.endH - cooling.startH, 'h', 'ARQUITECTURA 3.4');
    const outs = ctx.series.waterOutlet.filter((x) => Number.isFinite(x));
    if (outs.length) {
      const dTw = Math.max(...outs) - cooling.inletTemperature;
      add(EN, 'Elevación máxima de temperatura del agua (salida − entrada, promedio de circuitos)', '\\Delta T_w = T_{w,out} - T_{w,in}', `\\Delta T_w = ${t(Math.max(...outs))} - ${t(cooling.inletTemperature)}`, dTw, 'K', 'ACI 207.4R');
    }
    const qMaxW = Math.max(0, ...ctx.series.pipeHeatRemoval);
    add(EN, 'Calor removido máximo por las tuberías', '\\dot Q = \\sum_{circuitos}\\dot m\\,c_w\\left(T_{w,out} - T_{w,in}\\right)', `\\dot Q_{max} = ${t(qMaxW)}\\ \\text{W}`, qMaxW, 'W', 'ACI 207.4R');
    let eJ = 0;
    for (let i = 1; i < ctx.series.timeH.length; i++) eJ += ctx.series.pipeHeatRemoval[i] * (ctx.series.timeH[i] - ctx.series.timeH[i - 1]) * 3600;
    add(EN, 'Energía total removida por el agua', 'E = \\sum_i \\dot Q_i\\,\\Delta t_i', `E = ${t(eJ)}\\ \\text{J} = ${t(eJ / 3.6e6)}\\ \\text{kWh}`, eJ / 3.6e6, 'kWh', 'ACI 207.4R');
    const Qtot = hu * cc * au * Vconc;
    add(EN, 'Fracción del calor total de hidratación removida por el agua', '\\eta = \\dfrac{E}{Q_\\infty\\,V}', `\\eta = \\dfrac{${t(eJ)}}{${t(hu * cc * au)}\\cdot${t(Vconc)}}`, Qtot > 0 ? (100 * eJ) / Qtot : 0, '%', 'ARQUITECTURA 3.4');
  }

  // ── 7. Resultados térmicos ──
  const k = ctx.crit;
  const tc = ctx.series.timeH[k];
  const dT = ctx.series.differential[k];
  const teD = ctx.teSurfDays[k];
  const ci = crackIndexAt(teD, mix.fc28, mix.alphaThermal, dT);
  const RT = 'Resultados térmicos';
  const pc = ctx.peakCell;
  const pxyz = [0, 1, 2].map((a) => grid.origin[a] + (pc[a] + 0.5) * dxm);
  add(RT, `Temperatura máxima del concreto (celda del pico en X, Y, Z = ${t(pxyz[0])}, ${t(pxyz[1])}, ${t(pxyz[2])} m)`, 'T_{max} = \\max_{celdas,t} T', `T_{max} = ${t(ctx.peak)}\\ (t = ${t(ctx.peakTime)}\\ \\text{h})`, ctx.peak, '°C', 'ACI 301 / ACI 207.1R');
  add(RT, 'Elevación real de temperatura en el pico', '\\Delta T_{real} = T_{max} - T_0', `\\Delta T_{real} = ${t(ctx.peak)} - ${t(T0)}`, ctx.peak - T0, 'K', 'ACI 207.1R');
  add(RT, 'Fracción de la elevación adiabática alcanzada', '\\dfrac{\\Delta T_{real}}{\\Delta T_{ad}}', `\\dfrac{${t(ctx.peak - T0)}}{${t(dTad)}}`, dTad > 0 ? (ctx.peak - T0) / dTad : 0, '–', 'ACI 207.1R');
  add(RT, 'Diferencial máximo núcleo–superficie', '\\Delta T = T_{max,conc} - T_{min,sup}', `\\Delta T_{max} = ${t(ctx.maxDiff)}\\ (t = ${t(ctx.maxDiffTime)}\\ \\text{h})`, ctx.maxDiff, 'K', 'ACI 301 / ACI 207.1R');
  {
    const mc = ctx.series.maxConcrete, th = ctx.series.timeH;
    const ip = th.findIndex((x) => Math.abs(x - ctx.peakTime) < 1e-9);
    let rate = 0;
    for (let i = Math.max(1, ip + 1); i < th.length; i++) {
      const j = th.findIndex((x) => x >= th[i] - 24 - 1e-9);
      if (j >= 0 && j < i) rate = Math.max(rate, (mc[j] - mc[i]) / ((th[i] - th[j]) / 24));
    }
    add(RT, 'Velocidad máxima de enfriamiento del núcleo después del pico (ventana móvil de 24 h; informativa)', 'v_{enf} = \\max\\dfrac{T(t-24) - T(t)}{1\\ \\text{d}}', `v_{enf} = ${t(rate)}\\ ^{\\circ}\\text{C/d}`, rate, '°C/d', 'ACI 207.1R');
    add(RT, 'Temperatura máxima del concreto al final del análisis', 'T_{max}(t_{final})', `T_{max}(${t(th[th.length - 1])}\\ \\text{h}) = ${t(mc[mc.length - 1])}`, mc[mc.length - 1], '°C', 'Resultado del análisis');
  }

  // ── 9. Esfuerzos — estimación simplificada (ACI 207.2R) ──
  const SIMP = 'Estimación simplificada (ACI 207.2R)';
  add('Esfuerzos', `${SIMP}: resistencia a compresión f_c(t = ${t(teD)} d) en el instante crítico (t = ${t(tc)} h)`, 'f_c = \\dfrac{f_{c28}\\,t}{4+0.85\\,t}', `f_c = \\dfrac{${t(mix.fc28)}\\cdot${t(teD)}}{4+0.85\\cdot${t(teD)}}`, ci.fc, 'MPa', 'ACI 209R');
  add('Esfuerzos', `${SIMP}: resistencia a tracción f_t`, 'f_t = 0.33\\sqrt{f_c}', `f_t = 0.33\\sqrt{${t(ci.fc)}}`, ci.ft, 'MPa', 'ACI 318 / ACI 207.2R (simplificación)');
  add('Esfuerzos', `${SIMP}: módulo efectivo E_eff`, 'E_{eff} = \\dfrac{4700\\sqrt{f_c}}{1+\\varphi}', `E_{eff} = \\dfrac{4700\\sqrt{${t(ci.fc)}}}{1+${t(CREEP_PHI)}}`, ci.Eeff, 'MPa', 'ACI 318; ACI 207.2R (φ = 1.0, simplificación)');
  add('Esfuerzos', `${SIMP}: esfuerzo térmico σ_t`, '\\sigma_t = K_r\\,E_{eff}\\,\\alpha\\,\\Delta T', `\\sigma_t = ${t(K_RESTRAINT)}\\cdot${t(ci.Eeff)}\\cdot${t(mix.alphaThermal)}\\cdot${t(dT)}`, ci.sigma, 'MPa', 'ACI 207.2R (simplificación, K_r = 0.5)');
  add('Esfuerzos', `${SIMP}: índice de fisuración I_cr`, 'I_{cr} = \\dfrac{f_t}{\\sigma_t}', `I_{cr} = \\dfrac{${t(ci.ft)}}{${t(ci.sigma)}}`, ci.Icr, '–', 'JCI (simplificación)');

  // ── 12. Verificación de criterios ──
  for (const c of ctx.checks) {
    const isMin = c.id === 'crackIndex' || c.id === 'crackIndexFEM';
    const isWk = c.id === 'crackWidth';
    add('Verificación de criterios', `${c.label}: ${c.pass ? 'cumple' : 'no cumple'}`, isMin ? 'I_{cr,min} \\ge I_{lim}' : isWk ? 'w_{k} \\le w_{lim}' : c.id === 'maxTemperature' ? 'T_{max} \\le T_{lim}' : '\\Delta T_{max} \\le \\Delta T_{lim}',
      `${t(c.value)} ${isMin ? '\\ge' : '\\le'} ${t(c.limit)}`, c.value, c.id === 'maxTemperature' ? '°C' : c.id === 'maxDifferential' ? 'K' : isWk ? 'mm' : '–', isWk ? 'CIRIA C660 / EN 1992-1-1' : 'ACI 301 / JCI', c.pass);
  }
  // ── Esfuerzos (ARQUITECTURA 3.11) ──
  if (ctx.stress) {
    const { result: sr, info, settings: ss } = ctx.stress;
    const cr = sr.critical;
    const te = info.teDaysCritical;
    const cp = concreteProps(te, mix, ss);
    const JCI = 'JCI (2016), Guidelines for Control of Cracking of Mass Concrete; ARQUITECTURA 3.11';
    const E28 = 4700 * Math.sqrt(mix.fc28);
    add('Esfuerzos', `Resistencia a compresión f_c en el punto crítico (t_e = ${t(te)} d, t = ${t(cr.timeH)} h)`, 'f_c = \\dfrac{f_{c28}\\,t_e}{4+0.85\\,t_e}',
      `f_c = \\dfrac{${t(mix.fc28)}\\cdot${t(te)}}{4+0.85\\cdot${t(te)}}`, cp.fc, 'MPa', 'ACI 209R');
    add('Esfuerzos', 'Módulo de elasticidad E (mínimo 0.01·E_28)', 'E = \\max\\left(4700\\sqrt{f_c},\\ 0.01\\,E_{28}\\right)',
      `E = \\max\\left(4700\\sqrt{${t(cp.fc)}},\\ 0.01\\cdot${t(E28)}\\right)`, cp.E, 'MPa', 'ACI 318; ARQUITECTURA 3.11');
    add('Esfuerzos', 'Resistencia a tracción f_t', 'f_t = 0.33\\sqrt{f_c}', `f_t = 0.33\\sqrt{${t(cp.fc)}}`, cp.ft, 'MPa', 'ACI 318 / ACI 207.2R');
    add('Esfuerzos', `Factor de reducción por fluencia temprana ψ (t_e = ${t(te)} d)`,
      '\\psi = \\begin{cases}\\psi_{e} & t_e \\le t_1\\\\ \\psi_{e} + (\\psi_{l}-\\psi_{e})\\dfrac{t_e-t_1}{t_2-t_1} & t_1 < t_e < t_2\\\\ \\psi_{l} & t_e \\ge t_2\\end{cases}',
      `\\psi_e = ${t(ss.psiEarly)},\\ \\psi_l = ${t(ss.psiLate)},\\ t_1 = ${t(ss.psiT1)}\\ \\text{d},\\ t_2 = ${t(ss.psiT2)}\\ \\text{d}\\ \\Rightarrow\\ \\psi = ${t(cp.psi)}`, cp.psi, '–', JCI);
    add('Esfuerzos', 'Módulo efectivo E_ef = ψ·E', 'E_{ef} = \\psi\\,E', `E_{ef} = ${t(cp.psi)}\\cdot${t(cp.E)}`, cp.Eef, 'MPa', JCI);
    add('Esfuerzos', 'Ecuación de equilibrio incremental por paso mecánico (hexaedros trilineales de 8 nodos)',
      'K(t_i)\\,\\Delta u = \\sum_e \\int_{V_e} B^{T} D_e\\,\\Delta\\varepsilon_{th,e}\\,dV,\\quad \\Delta\\varepsilon_{th,e} = \\alpha\\,\\Delta T_e\\,[1\\ 1\\ 1\\ 0\\ 0\\ 0]^{T}',
      `\\alpha = ${t(mix.alphaThermal)}\\ \\text{K}^{-1},\\ \\nu_c = ${t(ss.poissonConcrete)},\\ E_{suelo} = ${t(ss.soilE)}\\ \\text{MPa},\\ \\nu_s = ${t(ss.soilPoisson)}`,
      sr.solverStats.elements, 'elementos', 'Zienkiewicz & Taylor; ARQUITECTURA 3.11');
    add('Esfuerzos', 'Incremento de esfuerzo en el centro del elemento (acumulado en el tiempo)', '\\Delta\\sigma_e = D_e\\left(\\bar B\\,\\Delta u_e - \\Delta\\varepsilon_{th,e}\\right),\\quad \\sigma_e \\leftarrow \\sigma_e + \\Delta\\sigma_e',
      `\\text{elementos nuevos: }\\sigma_e = 0\\ (\\alpha \\ge ${t(0.05)})`, NaN, '', 'ARQUITECTURA 3.11');
    add('Esfuerzos', `Esfuerzo principal máximo σ₁ en el punto crítico (t = ${t(cr.timeH)} h, zona ${cr.zone})`, '\\sigma_1 = \\lambda_{max}(\\sigma)',
      `\\sigma_1 = ${t(cr.sigma1)}\\ \\text{MPa}`, cr.sigma1, 'MPa', 'ARQUITECTURA 3.11');
    add('Esfuerzos', 'Índice de fisuración FEM en el punto crítico', 'I_{cr} = \\dfrac{f_t}{\\sigma_1}', `I_{cr} = \\dfrac{${t(cr.ft)}}{${t(cr.sigma1)}}`, cr.crackIndex, '–', JCI);
    add('Esfuerzos', 'Probabilidad de fisuración (JCI 2016)', 'P = 1 - \\exp\\left[-\\left(\\dfrac{I_{cr}}{0.92}\\right)^{-4.29}\\right]',
      `P = 1 - \\exp\\left[-\\left(\\dfrac{${t(cr.crackIndex)}}{${t(JCI_P_A)}}\\right)^{-${t(JCI_P_B)}}\\right]`, crackProbability(cr.crackIndex), '–', JCI);
    add('Esfuerzos', 'Fracción de volumen de concreto con mín I_cr < criterio', 'f_{riesgo} = \\dfrac{V(I_{cr,min} < I_{lim})}{V_{concreto}}',
      `f_{riesgo} = ${t(sr.riskVolumeFraction)}\\ (I_{lim} = ${t(input.criteria.minCrackIndex)})`, sr.riskVolumeFraction, '–', 'ARQUITECTURA 3.11');
    const rs = info.restraint;
    add('Esfuerzos', `Restricciones: base del suelo empotrada y laterales deslizantes; ${rs.existingFaces} cara(s) de elemento en concreto existente empotradas; ${rs.springNodes} nodo(s) con resortes de balasto (normal k = k_s·A_trib, tangencial 0.5k)${rs.minimal321 ? '; sin restricciones: apoyos mínimos 3-2-1' : ''}`,
      'k_n = k_s\\,A_{trib},\\quad k_t = 0.5\\,k_n', `k_s = ${t(ss.subgradeModulus)}\\ \\text{MPa/m},\\ A_{trib} = \\dfrac{(${t(info.size)})^{2}}{4}`, rs.fixedDofs, 'gdl fijados', 'ARQUITECTURA 3.11');
    add('Esfuerzos', `Solución: agrupación ${info.coarsen}×${info.coarsen}×${info.coarsen} celdas (elemento de ${t(info.size)} m), ${sr.solverStats.elements} elementos máx., ${sr.solverStats.steps} pasos, PCG con precondicionador multinivel (V-cycle simétrico, Gauss-Seidel por bloques 3×3, Galerkin 2×2×2, Cholesky en la malla gruesa; tol. 1e-6): iteraciones medias`,
      '\\bar n_{it} = \\dfrac{1}{N_{pasos}}\\sum_i n_{it,i}', `\\bar n_{it} = ${t(sr.solverStats.avgIterations)}\\ (${t(sr.solverStats.elapsedS)}\\ \\text{s})`, sr.solverStats.avgIterations, 'iter', 'ARQUITECTURA 3.11');
    for (const w of info.warnings) add('Esfuerzos', `Advertencia: ${w}`, '\\text{—}', '\\text{—}', NaN, '', 'ARQUITECTURA 3.11');
    add('Esfuerzos', 'Hipótesis: no se considera el peso propio; la retracción autógena y por secado se incluye según la configuración (ver Retracción); acoplamiento térmico → mecánico en un solo sentido', '\\text{—}', '\\text{—}', NaN, '', 'ARQUITECTURA 3.11');
    if (info.coarsen === 2) add('Esfuerzos', `Advertencia: ${coarsenWarning(info.size)}`, '\\text{—}', '\\text{—}', NaN, '', 'ARQUITECTURA 3.11');
    add('Esfuerzos', 'Esfuerzo principal máximo σ₁ en todo el dominio y el tiempo', '\\sigma_{1,max} = \\max_{e,t}\\sigma_1', `\\sigma_{1,max} = ${t(Math.max(0, ...sr.series.maxSigma1))}\\ \\text{MPa}`, Math.max(0, ...sr.series.maxSigma1), 'MPa', 'ARQUITECTURA 3.11');
    add('Esfuerzos', `Intervalo de pasos mecánicos ${t(ss.everyH)} h; tiempo mínimo de evaluación ${t(CRACK_EVAL_FROM_H)} h`, 't_{eval} \\ge 12\\ \\text{h}', `\\Delta t_{mec} = ${t(ss.everyH)}\\ \\text{h}`, ss.everyH, 'h', 'ARQUITECTURA 3.11');
    add('Esfuerzos', 'Niveles de I_cr (JCI 2016): ≥ 1.85 (P ≈ 5 %) prevención de fisuras; ≥ 1.45 (P ≈ 13 %); ≥ 1.0 (P ≈ 50 %) limitar el ancho de fisura',
      'I_{cr} \\ge 1.85,\\ 1.45,\\ 1.0', `I_{cr,min} = ${t(cr.crackIndex)}`, cr.crackIndex, '–', JCI,
      cr.crackIndex >= input.criteria.minCrackIndex);
    // Verificación de la curva P(I_cr) contra los niveles de la guía (I_cr = 1.0 ↔ P ≈ 50 %; I_cr ≥ 1.85 ↔ P ≤ 5 %).
    const P10 = crackProbability(1.0), P185 = crackProbability(1.85);
    const Psub = (v: number, P: number) => `P(${t(v)}) = 1 - \\exp\\left[-\\left(\\dfrac{${t(v)}}{${t(JCI_P_A)}}\\right)^{-${t(JCI_P_B)}}\\right] = ${t(100 * P)}\\ \\%`;
    add('Esfuerzos', 'Verificación de la curva de probabilidad con los niveles JCI: P(1.0) ≈ 50 % y P(1.85) ≈ 5 %',
      'P(I_{cr}) = 1 - \\exp\\left[-\\left(\\dfrac{I_{cr}}{0.92}\\right)^{-4.29}\\right]',
      `${Psub(1.0, P10)};\\quad ${Psub(1.85, P185)}`, 100 * P185, '%', JCI);
  }
  // ── Retracción (ARQUITECTURA 3.12) ──
  if (ctx.stress) {
    const { result: sr, info, settings: ss } = ctx.stress;
    const MC = 'fib Model Code 2010, §5.1.9.4.4';
    const kk = sr.series.timeH.findIndex((x) => Math.abs(x - sr.critical.timeH) < 1e-9);
    const last = sr.series.timeH.length - 1;
    const at = (a: number[], i: number) => (i >= 0 && i < a.length ? a[i] : 0);
    const fm = fcm(mix);
    const te = info.teDaysCritical;
    const cls = SHRINKAGE_CLASS[ss.cementClass];
    add('Retracción', `Resistencia media f_cm (clase de cemento ${ss.cementClass}; autógena ${ss.includeAutogenous ? 'incluida' : 'no incluida'}, secado ${ss.includeDrying ? 'incluido' : 'no incluido'})`,
      'f_{cm} = f_{c28} + 8', `f_{cm} = ${t(mix.fc28)} + 8`, fm, 'MPa', MC);
    if (ss.includeAutogenous) {
      const e0 = epsCbs0(mix, ss);
      add('Retracción', 'Retracción autógena básica final ε_cbs0', '\\varepsilon_{cbs0} = -\\alpha_{bs}\\left[\\dfrac{0.1 f_{cm}}{6 + 0.1 f_{cm}}\\right]^{2.5}\\times10^{-6}',
        `\\varepsilon_{cbs0} = -${t(cls.alphaBs)}\\left[\\dfrac{0.1\\cdot${t(fm)}}{6 + 0.1\\cdot${t(fm)}}\\right]^{2.5}\\times10^{-6}`, e0, '–', MC);
      add('Retracción', `Función de desarrollo β_bs en el punto crítico (t_e = ${t(te)} d)`, '\\beta_{bs}(t_e) = 1 - \\exp\\left(-0.2\\sqrt{t_e}\\right)',
        `\\beta_{bs} = 1 - \\exp\\left(-0.2\\sqrt{${t(te)}}\\right)`, betaBs(te), '–', MC);
      add('Retracción', 'Retracción autógena acumulada ε_cbs en el punto crítico', '\\varepsilon_{cbs} = f_{as}\\sum_i \\varepsilon_{cbs0}\\,\\Delta\\beta_{bs,i}',
        `f_{as} = ${t(ss.autogenousFactor)},\\ \\varepsilon_{cbs} = ${t(at(sr.series.autogenousStrainCritical, kk))}\\ \\mu\\varepsilon`, at(sr.series.autogenousStrainCritical, kk), 'µm/m', MC);
      add('Retracción', `Retracción autógena acumulada en el punto crítico a t = ${t(sr.series.timeH[last] ?? 0)} h y promedio final del concreto`, '\\varepsilon_{cbs}(t_{final})',
        `\\varepsilon_{cbs} = ${t(at(sr.series.autogenousStrainCritical, last))}\\ \\mu\\varepsilon;\\ \\bar\\varepsilon_{cbs} = ${t(sr.shrinkageSummary.autogenousFinal)}\\ \\mu\\varepsilon`, sr.shrinkageSummary.autogenousFinal, 'µm/m', MC);
    }
    if (ss.includeDrying) {
      const e0 = epsCds0(mix, ss);
      const hMm = info.crit && info.crit.nDry > 0 ? ((2 * info.size) / info.crit.nDry) * 1000 : 0;
      add('Retracción', 'Retracción por secado básica ε_cds0 (α_ds2 con f_cm en MPa)', '\\varepsilon_{cds0} = (220 + 110\\,\\alpha_{ds1})\\exp(-\\alpha_{ds2} f_{cm})\\times10^{-6}',
        `\\varepsilon_{cds0} = (220 + 110\\cdot${t(cls.alphaDs1)})\\exp(-${t(cls.alphaDs2)}\\cdot${t(fm)})\\times10^{-6}`, e0, '–', MC);
      add('Retracción', 'Coeficiente β_s1', '\\beta_{s1} = \\min\\left[\\left(\\dfrac{35}{f_{cm}}\\right)^{0.1},\\ 1\\right]', `\\beta_{s1} = \\left(\\dfrac{35}{${t(fm)}}\\right)^{0.1}`, betaS1(mix), '–', MC);
      add('Retracción', `Coeficiente de humedad β_RH (HR = ${t(ss.relativeHumidity)} %)`, '\\beta_{RH} = -1.55\\left[1 - \\left(\\dfrac{RH}{100}\\right)^{3}\\right]\\beta_{s1}',
        `\\beta_{RH} = -1.55\\left[1 - \\left(\\dfrac{${t(ss.relativeHumidity)}}{100}\\right)^{3}\\right]\\cdot${t(betaS1(mix))}`, betaRH(mix, ss), '–', MC);
      add('Retracción', 'Espesor ficticio local del elemento crítico (h = 2V/u simplificado: 2·lado/n.º de caras que secan)', 'h = \\dfrac{2\\,\\ell_e}{n_{secas}}',
        `h = \\dfrac{2\\cdot${t(info.size * 1000)}}{${info.crit?.nDry ?? 0}}\\ \\text{mm}`, hMm, 'mm', `${MC}; ARQUITECTURA 3.12`);
      const ts = info.dryStartH;
      const dtd = Number.isFinite(ts) ? Math.max(0, (sr.critical.timeH - ts) / 24) : 0;
      add('Retracción', `Desarrollo del secado β_ds en el punto crítico (t − t_s = ${t(dtd)} d)`, '\\beta_{ds}(t-t_s) = \\sqrt{\\dfrac{t-t_s}{0.035\\,h^{2} + (t-t_s)}}',
        `\\beta_{ds} = \\sqrt{\\dfrac{${t(dtd)}}{0.035\\cdot${t(hMm)}^{2} + ${t(dtd)}}}`, hMm > 0 ? betaDs(dtd, hMm) : 0, '–', MC);
      add('Retracción', 'Retracción por secado acumulada ε_cds en el punto crítico', '\\varepsilon_{cds} = f_{ds}\\sum_i \\varepsilon_{cds0}\\,\\beta_{RH}\\,\\Delta\\beta_{ds,i}',
        `f_{ds} = ${t(ss.dryingFactor)},\\ \\varepsilon_{cds} = ${t(at(sr.series.dryingStrainCritical, kk))}\\ \\mu\\varepsilon;\\ \\min_{elementos} = ${t(sr.shrinkageSummary.dryingSurfaceMax)}\\ \\mu\\varepsilon`, at(sr.series.dryingStrainCritical, kk), 'µm/m', MC);
    }
    const tot = at(sr.series.thermalStrainCritical, kk) + at(sr.series.autogenousStrainCritical, kk) + at(sr.series.dryingStrainCritical, kk);
    add('Retracción', 'Deformación libre total acumulada en el punto crítico', '\\varepsilon_0 = \\alpha\\,\\Delta T + \\varepsilon_{cbs} + \\varepsilon_{cds}',
      `\\varepsilon_0 = ${t(at(sr.series.thermalStrainCritical, kk))} + ${t(at(sr.series.autogenousStrainCritical, kk))} + ${t(at(sr.series.dryingStrainCritical, kk))}`, tot, 'µm/m', `${MC}; ARQUITECTURA 3.12`);
  }
  // ── Ancho de fisura (ARQUITECTURA 3.13) ──
  if (ctx.stress?.result.crackWidth) {
    const { result: sr, settings: ss } = ctx.stress;
    const cw = sr.crackWidth!;
    const cs = ss.crackWidth;
    const REF = 'CIRIA C660 (Bamforth 2007); EN 1992-1-1 §7.3; EN 1992-3';
    const z = cw.zones.find((q) => q.zone === 'critico') ?? cw.zones[0];
    if (z) {
      add('Ancho de fisura', `Deformación restringida ε_r en ${z.label} (t = ${t(z.timeH)} h)`, '\\varepsilon_r = \\dfrac{\\sigma_1}{E_{ef}}',
        `\\varepsilon_r = ${t(z.epsR)}\\ \\mu\\varepsilon\\ (\\sigma_1 = ${t(z.sigma1)}\\ \\text{MPa})`, z.epsR, 'µm/m', `${REF}; JCI (2016)`);
      add('Ancho de fisura', 'Capacidad de deformación a tracción ε_ctu', '\\varepsilon_{ctu} = \\dfrac{f_t}{E}', `\\varepsilon_{ctu} = ${t(z.epsCtu)}\\ \\mu\\varepsilon`, z.epsCtu, 'µm/m', REF);
      add('Ancho de fisura', `Deformación que induce la fisura ε_cr (${z.cracked ? 'fisurado, I_cr < 1.0' : 'no fisurado'})`, '\\varepsilon_{cr} = \\max\\left(0,\\ \\varepsilon_r - 0.5\\,\\varepsilon_{ctu}\\right)',
        `\\varepsilon_{cr} = \\max\\left(0,\\ ${t(z.epsR)} - 0.5\\cdot${t(z.epsCtu)}\\right)`, z.epsCr, 'µm/m', 'CIRIA C660');
      add('Ancho de fisura', 'Altura efectiva de tracción h_c,eff', 'h_{c,eff} = \\min\\left[2.5\\left(c + \\dfrac{\\phi}{2}\\right),\\ \\dfrac{h}{2}\\right]',
        `h_{c,eff} = \\min\\left[2.5\\left(${t(cs.cover)} + \\dfrac{${t(cs.barDiameter)}}{2}\\right),\\ \\dfrac{h}{2}\\right]`, z.hcEff, 'mm', 'EN 1992-1-1 §7.3.2');
      if (cs.reinforced) {
        add('Ancho de fisura', 'Armadura superficial provista por metro y cara', 'A_{s,prov} = \\dfrac{\\pi\\phi^{2}}{4}\\dfrac{1000}{s}',
          `A_{s,prov} = \\dfrac{\\pi\\cdot${t(cs.barDiameter)}^{2}}{4}\\cdot\\dfrac{1000}{${t(cs.barSpacing)}}`, cw.asMin.AsProvided, 'mm²/m', 'EN 1992-1-1 §7.3.2');
        add('Ancho de fisura', 'Cuantía efectiva ρ_p,eff', '\\rho_{p,eff} = \\dfrac{A_{s,prov}}{1000\\,h_{c,eff}},\\quad A_{s,prov} = \\dfrac{\\pi\\phi^{2}}{4}\\dfrac{1000}{s}',
          `\\rho_{p,eff} = \\dfrac{${t(cw.asMin.AsProvided)}}{1000\\cdot${t(z.hcEff)}}`, z.rhoPEff, '–', 'EN 1992-1-1 §7.3.4');
        add('Ancho de fisura', 'Separación máxima de fisuras s_r,max', 's_{r,max} = 3.4\\,c + 0.425\\,k_1\\,\\dfrac{\\phi}{\\rho_{p,eff}}',
          `s_{r,max} = 3.4\\cdot${t(cs.cover)} + 0.425\\cdot${t(cs.k1)}\\cdot\\dfrac{${t(cs.barDiameter)}}{${t(z.rhoPEff)}}`, z.srMax, 'mm', 'EN 1992-1-1 ec. 7.11');
        add('Ancho de fisura', `Ancho de fisura característico w_k: ${z.pass ? 'cumple' : 'no cumple'}`, 'w_k = s_{r,max}\\,\\varepsilon_{cr}\\ \\le\\ w_{lim}',
          `w_k = ${t(z.srMax)}\\cdot${t(z.epsCr)}\\times10^{-6} = ${t(z.wk)}\\ \\text{mm}\\ \\le\\ ${t(z.wLimit)}`, z.wk, 'mm', REF, z.pass);
      }
    }
    for (const q of cw.zones) {
      add('Ancho de fisura', `Zona ${q.label}: I_cr = ${t(q.minCrackIndex)}, ε_r = ${t(q.epsR)} µε, ε_cr = ${t(q.epsCr)} µε, s_r,max = ${t(q.srMax)} mm, w_k = ${t(q.wk)} mm`,
        'w_k = s_{r,max}\\,\\varepsilon_{cr}', `w_k = ${Number.isNaN(q.wk) ? '\\text{n/a}' : t(q.wk)}\\ \\text{mm}`, q.wk, 'mm', REF, q.pass);
    }
    const am = cw.asMin;
    add('Ancho de fisura', `Armadura mínima de control de fisuras por cara (k = ${t(am.k)}, k_c = ${t(am.kc)}, f_ct,eff = ${t(am.fctEff)} MPa): A_s,prov = ${t(am.AsProvided)} mm²/m ${am.pass ? '≥' : '<'} A_s,min`,
      'A_{s,min} = \\dfrac{k_c\\,k\\,f_{ct,eff}\\,A_{ct}}{\\sigma_s},\\ A_{ct} = 1000\\,h_{c,eff}',
      `A_{s,min} = \\dfrac{${t(am.kc)}\\cdot${t(am.k)}\\cdot${t(am.fctEff)}\\cdot${t(1000 * am.hcEff)}}{${t(cs.fyk)}}`, am.AsMin, 'mm²/m', 'EN 1992-1-1 §7.3.2', am.pass);
    add('Ancho de fisura', 'Factor k de efecto de la altura de la sección (1.0 para h ≤ 300 mm; 0.65 para h ≥ 800 mm; interpolación lineal)', 'k = 1 - 0.35\\,\\dfrac{h - 300}{500}\\ \\ (300 \\le h \\le 800)', `k = ${t(am.k)}`, am.k, '–', 'EN 1992-1-1 §7.3.2');
    for (const n of cw.notes) add('Ancho de fisura', `Nota: ${n}`, '\\text{—}', '\\text{—}', NaN, '', REF);
    add('Ancho de fisura', 'Limitación: estimación a partir de un análisis elástico sin fisuración explícita; w_k es un valor característico de diseño, no una predicción exacta', '\\text{—}', '\\text{—}', NaN, '', REF);
  }
  // ── 8. Termocuplas ──
  {
    const nTc = ctx.sensors.reduce((acc, sn) => acc + Math.max(1, sn.redundancy), 0);
    add('Termocuplas', `Instrumentación: ${t(ctx.sensors.length)} puntos de medición, ${t(nTc)} termocuplas con redundancia`, 'N_{TC} = \\sum_i n_{red,i}', `N_{TC} = ${t(nTc)}`, nTc, 'TC', 'ACI 207.1R; ARQUITECTURA 3.8');
    add('Termocuplas', 'Temperatura predicha en cada sensor: interpolación trilineal de las celdas activas vecinas (ambiente: T_amb(t); agua: T de entrada/salida del circuito)', 'T_{TC} = \\sum_{i=1}^{8} w_i\\,T_i,\\quad \\sum w_i = 1',
      `\\text{pesos }w_i\\text{ por celda activa (renormalizados)}`, ctx.sensors.length, 'puntos', 'ARQUITECTURA 3.8');
  }
  const gMax = Math.max(...ctx.series.maxConcrete);
  ctx.sensors.forEach((sn, q) => {
    if (sn.role !== 'nucleo') return;
    const tmax = Math.max(...ctx.sensorSeries[q].temperature.filter((x) => Number.isFinite(x)));
    // Con varias etapas el sensor de núcleo se compara con el pico de su etapa.
    const sp = ctx.stages.length > 1 && sn.stage !== undefined ? ctx.stagePeaks[sn.stage] : undefined;
    const ref = sp && Number.isFinite(sp.temperature) ? sp.temperature : gMax;
    const diff = Math.abs(tmax - ref);
    const ok = diff <= 2;
    const [pi, pj, pk] = ctx.peakCell;
    add('Termocuplas', `${sn.label} (set ${sn.set}): T máx predicha vs T máx global — ${ok ? 'representativa' : `reubicar; celda del pico (${pi}, ${pj}, ${pk})`}`,
      '\\left|T_{max,TC} - T_{max}\\right| \\le 2\\,^{\\circ}\\mathrm{C}', `\\left|${t(tmax)} - ${t(ref)}\\right| = ${diff.toFixed(2)} \\le 2`, tmax, '°C', 'ACI 207.1R; ARQUITECTURA 3.8', ok);
  });
  void scenario;
  // Orden canónico de la memoria (estable dentro de cada sección).
  return log.map((e, i) => ({ e, i })).sort((x, y) => sectionOrder(x.e.section) - sectionOrder(y.e.section) || x.i - y.i).map((x) => x.e);
}
