/**
 * Orquestación del análisis: ensambla solver, tuberías, series, snapshots, criterios y memoria de cálculo.
 * ARQUITECTURA.md 3.1–3.7. Unidades SI internas; tiempos de salida en horas.
 */
import {
  CELL_AIR,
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
  type TimeSeries,
  type VoxelGrid,
} from '../shared/types';
import { addedResistance, ambientTemperature, faceU, hCombined } from './boundary';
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
import { pipeHydraulics, PipeNetwork, waterProps } from './pipes';
import { assignStages, stageBBox, stageVolumes } from './stages';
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
    solver.step(t0, dtH, activeNets);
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
  const checks = buildChecks(criteria, {
    Tmax: peakT,
    tTmax: peakTime,
    dTmax: maxDiff,
    tDTmax: maxDiffTime,
    Icr: IcrMin,
    tIcr: series.timeH[crit],
  });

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

  // ── Tuberías ──
  if (hyd && net) {
    const w = waterProps();
    const Di = cooling.pipe.innerDiameter;
    const Do = cooling.pipe.outerDiameter;
    add('Tuberías', 'Gasto másico por circuito', '\\dot m = \\rho_w\\,Q', `\\dot m = ${t(w.rho)}\\cdot\\dfrac{${t(cooling.flowLpm)}}{60000}`, hyd.mdot, 'kg/s', 'ACI 207.4R');
    add('Tuberías', 'Número de Reynolds', '\\mathrm{Re} = \\dfrac{4\\dot m}{\\pi D_i \\mu}', `\\mathrm{Re} = \\dfrac{4\\cdot${t(hyd.mdot)}}{\\pi\\cdot${t(Di)}\\cdot${t(w.mu)}}`, hyd.Re, '–', 'Incropera');
    add('Tuberías', 'Número de Prandtl', '\\mathrm{Pr} = \\dfrac{c_w\\mu}{k_w}', `\\mathrm{Pr} = \\dfrac{${t(w.cp)}\\cdot${t(w.mu)}}{${t(w.k)}}`, hyd.Pr, '–', 'Incropera');
    if (hyd.correlation === 'laminar') {
      add('Tuberías', 'Número de Nusselt (laminar, Re < 2300)', '\\mathrm{Nu} = 3.66', `\\mathrm{Nu} = 3.66`, hyd.Nu, '–', 'Incropera (flujo laminar desarrollado, T_s const.)');
    } else if (hyd.correlation === 'gnielinski') {
      add('Tuberías', 'Número de Nusselt (Gnielinski, 2300 ≤ Re < 10 000)', '\\mathrm{Nu} = \\dfrac{(f/8)(\\mathrm{Re}-1000)\\mathrm{Pr}}{1+12.7\\sqrt{f/8}\\,(\\mathrm{Pr}^{2/3}-1)},\\ f=(0.79\\ln\\mathrm{Re}-1.64)^{-2}',
        `f = ${t(hyd.f ?? 0)},\\ \\mathrm{Nu} = \\dfrac{(${t((hyd.f ?? 0) / 8)})(${t(hyd.Re)}-1000)(${t(hyd.Pr)})}{1+12.7\\sqrt{${t((hyd.f ?? 0) / 8)}}\\,(${t(hyd.Pr)}^{2/3}-1)}`, hyd.Nu, '–', 'Gnielinski (1976)');
    } else {
      add('Tuberías', 'Número de Nusselt (Dittus-Boelter, Re ≥ 10 000)', '\\mathrm{Nu} = 0.023\\,\\mathrm{Re}^{0.8}\\mathrm{Pr}^{0.4}', `\\mathrm{Nu} = 0.023\\cdot${t(hyd.Re)}^{0.8}\\cdot${t(hyd.Pr)}^{0.4}`, hyd.Nu, '–', 'Dittus & Boelter; Incropera');
    }
    add('Tuberías', 'Coeficiente de convección interior', 'h_i = \\dfrac{\\mathrm{Nu}\\,k_w}{D_i}', `h_i = \\dfrac{${t(hyd.Nu)}\\cdot${t(w.k)}}{${t(Di)}}`, hyd.hi, 'W/(m²·K)', 'Incropera');
    add('Tuberías', "Resistencia por metro: convección interior", "R'_{conv} = \\dfrac{1}{h_i\\,\\pi D_i}", `R'_{conv} = \\dfrac{1}{${t(hyd.hi)}\\cdot\\pi\\cdot${t(Di)}}`, hyd.Rterms.conv, 'm·K/W', 'ACI 207.4R');
    add('Tuberías', "Resistencia por metro: pared del tubo", "R'_{pared} = \\dfrac{\\ln(D_o/D_i)}{2\\pi k_p}", `R'_{pared} = \\dfrac{\\ln(${t(Do)}/${t(Di)})}{2\\pi\\cdot${t(cooling.pipe.pipeConductivity)}}`, hyd.Rterms.wall, 'm·K/W', 'ACI 207.4R');
    add('Tuberías', "Resistencia por metro: concreto (radio equivalente de Peaceman)", "R'_{conc} = \\dfrac{\\ln(r_e/r_o)}{2\\pi k_c},\\ r_e = 0.208\\,\\Delta x",
      `R'_{conc} = \\dfrac{\\ln(${t(hyd.rEquiv)}/${t(Do / 2)})}{2\\pi\\cdot${t(mix.conductivity)}}`, hyd.Rterms.ground, 'm·K/W', 'Peaceman (1978)');
    add('Tuberías', "Resistencia total por metro", "R' = R'_{conv} + R'_{pared} + R'_{conc}", `R' = ${t(hyd.Rterms.conv)} + ${t(hyd.Rterms.wall)} + ${t(hyd.Rterms.ground)}`, hyd.Rprime, 'm·K/W', 'ACI 207.4R');
    for (const wmsg of hyd.warnings) add('Tuberías', `Advertencia: ${wmsg}`, '\\text{—}', '\\text{—}', 0, '', 'ARQUITECTURA 3.4');
    add('Tuberías', 'Longitud total de tubería', 'L = \\sum_{circuitos} L_c', `L = ${t(net.totalLength)}\\ \\text{(${circuits.length} circuito(s); dentro de celdas activas: ${t(net.insideLength)} m)}`, net.totalLength, 'm', 'Trazado generado');
  }

  // ── Criterios ──
  const k = ctx.crit;
  const tc = ctx.series.timeH[k];
  const dT = ctx.series.differential[k];
  const teD = ctx.teSurfDays[k];
  const ci = crackIndexAt(teD, mix.fc28, mix.alphaThermal, dT);
  add('Criterios', 'Temperatura máxima del concreto', 'T_{max} = \\max_{celdas,t} T', `T_{max} = ${t(ctx.peak)}\\ (t = ${t(ctx.peakTime)}\\ \\text{h})`, ctx.peak, '°C', 'ACI 301 / ACI 207.1R');
  add('Criterios', 'Diferencial máximo núcleo–superficie', '\\Delta T = T_{max,conc} - T_{min,sup}', `\\Delta T_{max} = ${t(ctx.maxDiff)}\\ (t = ${t(ctx.maxDiffTime)}\\ \\text{h})`, ctx.maxDiff, 'K', 'ACI 301 / ACI 207.1R');
  add('Criterios', `Resistencia a compresión f_c(t = ${t(teD)} d) en el instante crítico (t = ${t(tc)} h)`, 'f_c = \\dfrac{f_{c28}\\,t}{4+0.85\\,t}', `f_c = \\dfrac{${t(mix.fc28)}\\cdot${t(teD)}}{4+0.85\\cdot${t(teD)}}`, ci.fc, 'MPa', 'ACI 209R');
  add('Criterios', 'Resistencia a tracción f_t en el instante crítico', 'f_t = 0.33\\sqrt{f_c}', `f_t = 0.33\\sqrt{${t(ci.fc)}}`, ci.ft, 'MPa', 'ACI 318 / ACI 207.2R (simplificación)');
  add('Criterios', 'Módulo efectivo E_eff en el instante crítico', 'E_{eff} = \\dfrac{4700\\sqrt{f_c}}{1+\\varphi}', `E_{eff} = \\dfrac{4700\\sqrt{${t(ci.fc)}}}{1+${t(CREEP_PHI)}}`, ci.Eeff, 'MPa', 'ACI 318; ACI 207.2R (φ = 1.0, simplificación)');
  add('Criterios', 'Esfuerzo térmico σ_t en el instante crítico', '\\sigma_t = K_r\\,E_{eff}\\,\\alpha\\,\\Delta T', `\\sigma_t = ${t(K_RESTRAINT)}\\cdot${t(ci.Eeff)}\\cdot${t(mix.alphaThermal)}\\cdot${t(dT)}`, ci.sigma, 'MPa', 'ACI 207.2R (simplificación, K_r = 0.5)');
  add('Criterios', 'Índice de fisuración en el instante crítico', 'I_{cr} = \\dfrac{f_t}{\\sigma_t}', `I_{cr} = \\dfrac{${t(ci.ft)}}{${t(ci.sigma)}}`, ci.Icr, '–', 'JCI (simplificación)');
  for (const c of ctx.checks) {
    const isMin = c.id === 'crackIndex';
    add('Criterios', `${c.label}: ${c.pass ? 'cumple' : 'no cumple'}`, isMin ? 'I_{cr,min} \\ge I_{lim}' : c.id === 'maxTemperature' ? 'T_{max} \\le T_{lim}' : '\\Delta T_{max} \\le \\Delta T_{lim}',
      `${t(c.value)} ${isMin ? '\\ge' : '\\le'} ${t(c.limit)}`, c.value, c.id === 'maxTemperature' ? '°C' : c.id === 'maxDifferential' ? 'K' : '–', 'ACI 301 / JCI', c.pass);
  }
  // ── Termocuplas ──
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
      '\\left|T_{max,TC} - T_{max}\\right| \\le 2\\,^{\\circ}\\mathrm{C}', `\\left|${t(tmax)} - ${t(ref)}\\right| = ${t(diff)} \\le 2`, tmax, '°C', 'ACI 207.1R; ARQUITECTURA 3.8', ok);
  });
  void scenario;
  void rhoc;
  return log;
}
