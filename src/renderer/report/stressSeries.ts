/** Series de esfuerzos para las gráficas en pantalla y del reporte (ARQUITECTURA §4.3). */
import type { ProjectInput, ScenarioId, ScenarioResult } from '../../shared/types';
import { ROLE_LABELS, sensorColor } from '../sensorUi';
import { JCI_LEVELS } from '../stressUi';
import type { ChartLine } from './chartCanvas';
import { SCENARIO_LABEL } from './tcSeries';

type Results = Partial<Record<ScenarioId, ScenarioResult>>;
const SIN = '#1f77b4';
const CON = '#d62728';
/** Valor máximo de I_cr mostrado (99 = sin tracción). */
export const ICR_CAP = 6;

const clean = (a: number[], cap = Infinity): (number | null)[] => a.map((v) => (Number.isFinite(v) ? Math.min(v, cap) : null));
const flat = (n: number, v: number): (number | null)[] => new Array(n).fill(v);

/** σ₁ en el elemento crítico y f_t(t), por escenario (σ₁ continua, f_t punteada). */
export function buildSigmaFtSeries(r: ScenarioResult | undefined): { x: number[]; series: ChartLine[] } | null {
  const st = r?.stress;
  if (!r || !st || !st.series.timeH.length) return null;
  const color = r.scenario === 'sinEnfriamiento' ? SIN : CON;
  return {
    x: Array.from(st.series.timeH),
    series: [
      { label: `σ₁ en el punto crítico (${SCENARIO_LABEL[r.scenario]})`, color, y: clean(st.series.sigmaCritical) },
      { label: 'Resistencia a tracción f_t', color: '#2e9e44', dash: [8, 4], y: clean(st.series.ftCritical) },
    ],
  };
}

/** Deformación libre en el punto crítico (µm/m): térmica, autógena, secado y total (suma). */
export function buildStrainSeries(r: ScenarioResult | undefined): { x: number[]; series: ChartLine[] } | null {
  const st = r?.stress;
  if (!r || !st || !st.series.thermalStrainCritical?.length) return null;
  const th = st.series.thermalStrainCritical;
  const au = st.series.autogenousStrainCritical ?? [];
  const dr = st.series.dryingStrainCritical ?? [];
  const tot = th.map((v, i) => v + (au[i] ?? 0) + (dr[i] ?? 0));
  return {
    x: Array.from(st.series.timeH),
    series: [
      { label: 'Térmica', color: '#d62728', y: clean(th) },
      { label: 'Autógena', color: '#1f77b4', y: clean(au) },
      { label: 'Secado', color: '#8c564b', y: clean(dr) },
      { label: 'Total', color: '#111111', dash: [8, 4], y: clean(tot) },
    ],
  };
}

/** Mín I_cr (FEM) en el tiempo de cada escenario, con líneas de nivel JCI. */
export function buildMinIcrSeries(results: Results): { x: number[]; series: ChartLine[] } | null {
  const ref = results.sinEnfriamiento?.stress ?? results.conEnfriamiento?.stress;
  if (!ref) return null;
  const x = Array.from(ref.series.timeH);
  const series: ChartLine[] = [];
  for (const [id, color] of [['sinEnfriamiento', SIN], ['conEnfriamiento', CON]] as const) {
    const st = results[id]?.stress;
    if (!st) continue;
    const y = clean(st.series.minCrackIndex, ICR_CAP);
    while (y.length < x.length) y.push(null);
    series.push({ label: `Mín I_cr FEM (${SCENARIO_LABEL[id]})`, color, y: y.slice(0, x.length) });
  }
  for (const l of JCI_LEVELS) series.push({ label: `Nivel JCI ${l.value}`, color: l.color, dash: [10, 4], y: flat(x.length, l.value) });
  return { x, series };
}

/** I_cr FEM en cada termocupla de concreto del escenario (null si no hay). */
export function buildSensorIcrSeries(project: ProjectInput, r: ScenarioResult | undefined): { x: number[]; series: ChartLine[] } | null {
  const st = r?.stress;
  if (!r || !st || !st.sensorSeries?.length) return null;
  const n = st.series.timeH.length;
  const series: ChartLine[] = [];
  project.sensors.forEach((sn, i) => {
    const ss = st.sensorSeries.find((x) => x.sensorId === sn.id);
    if (!ss) return;
    const y = clean(ss.crackIndex, ICR_CAP);
    while (y.length < n) y.push(null);
    series.push({ label: `${sn.label} ${ROLE_LABELS[sn.role]}`, color: sensorColor(i), y: y.slice(0, n) });
  });
  if (!series.length) return null;
  series.push({ label: 'Nivel JCI 1.45', color: '#888', dash: [10, 4], y: flat(n, 1.45) });
  return { x: Array.from(st.series.timeH), series };
}

/** Máximo de σ₁ (MPa) y su instante, sobre la serie del escenario. */
export function maxSigma(r: ScenarioResult): { value: number; timeH: number } | null {
  const st = r.stress;
  if (!st || !st.series.maxSigma1.length) return null;
  let bi = -1;
  let bv = -Infinity;
  st.series.maxSigma1.forEach((v, i) => {
    if (Number.isFinite(v) && v > bv) {
      bv = v;
      bi = i;
    }
  });
  return bi < 0 ? null : { value: bv, timeH: st.series.timeH[bi] };
}
