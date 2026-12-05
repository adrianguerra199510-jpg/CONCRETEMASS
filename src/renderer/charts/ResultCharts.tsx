import { useMemo } from 'react';
import type { ProjectInput, ScenarioId, ScenarioResult } from '../../shared/types';
import { SCENARIO_LABEL, buildTcSeries } from '../report/tcSeries';
import { buildMinIcrSeries, buildStrainSeries, buildSensorIcrSeries, buildSigmaFtSeries } from '../report/stressSeries';
import { UPlotChart } from './UPlotChart';
import type { ChartSeries, TimeMark } from './UPlotChart';

type Results = Partial<Record<ScenarioId, ScenarioResult>>;
type Col = (number | null)[];

const SIN = '#1f77b4';
const CON = '#d62728';
const clean = (a: number[]): Col => a.map((v) => (Number.isFinite(v) ? v : null));
const limit = (n: number, v: number): Col => new Array(n).fill(v);

export function ResultCharts({ project, results, visibleScenario, marks }: { project: ProjectInput; results: Results; visibleScenario?: ScenarioId; marks?: TimeMark[] }) {
  const sin = results.sinEnfriamiento;
  const con = results.conEnfriamiento;
  const ref = sin ?? con;
  const built = useMemo(() => {
    if (!ref) return null;
    const t = ref.series.timeH;
    const n = t.length;
    const pad = (a: number[] | undefined): Col => {
      const c = a ? clean(a) : [];
      while (c.length < n) c.push(null);
      return c.slice(0, n);
    };
    const crack = (a: number[] | undefined): Col => pad(a).map((v) => (v === null ? null : Math.min(v, 6)));
    const cr = project.criteria;

    const temps: { s: ChartSeries[]; d: Col[] } = { s: [], d: [] };
    if (sin) {
      temps.s.push({ label: 'T máx. concreto (sin)', color: SIN }, { label: 'T superficie (sin)', color: SIN, dash: [6, 4] });
      temps.d.push(pad(sin.series.maxConcrete), pad(sin.series.surfaceMean));
    }
    if (con) {
      temps.s.push({ label: 'T máx. concreto (con)', color: CON }, { label: 'T superficie (con)', color: CON, dash: [6, 4] });
      temps.d.push(pad(con.series.maxConcrete), pad(con.series.surfaceMean));
    }
    temps.s.push({ label: 'Ambiente', color: '#2ca02c', dash: [2, 3] }, { label: 'Límite T máx.', color: '#888', dash: [10, 4] });
    temps.d.push(pad(ref.series.ambient), limit(n, cr.maxTemperature));

    const diff = { s: [] as ChartSeries[], d: [] as Col[] };
    const ci = { s: [] as ChartSeries[], d: [] as Col[] };
    for (const [r, name, color] of [[sin, 'sin', SIN], [con, 'con', CON]] as const) {
      if (!r) continue;
      diff.s.push({ label: `Diferencial (${name})`, color });
      diff.d.push(pad(r.series.differential));
      ci.s.push({ label: `I_cr (${name})`, color });
      ci.d.push(crack(r.series.crackIndex));
    }
    diff.s.push({ label: 'Límite', color: '#888', dash: [10, 4] });
    diff.d.push(limit(n, cr.maxDifferential));
    ci.s.push({ label: 'Mínimo', color: '#888', dash: [10, 4] });
    ci.d.push(limit(n, cr.minCrackIndex));

    const water = con
      ? {
          s: [
            { label: 'T salida del agua (°C)', color: CON },
            { label: 'Calor removido (kW)', color: '#9467bd', scale: 'y2' },
          ] as ChartSeries[],
          d: [pad(con.series.waterOutlet), pad(con.series.pipeHeatRemoval.map((w) => w / 1000))],
        }
      : null;
    return { t: Array.from(t), temps, diff, ci, water };
  }, [ref, sin, con, project.criteria]);

  // Temperatura predicha en termocuplas: escenario visible, una serie por sensor (sin agua si no hay enfriamiento).
  const tcResult = (visibleScenario && results[visibleScenario]) || ref;
  const tc = useMemo(() => {
    const b = buildTcSeries(project, tcResult);
    return b ? { s: b.series.map(({ label, color, dash }): ChartSeries => ({ label, color, dash })), d: b.series.map((x) => x.y), t: b.x } : null;
  }, [tcResult, project]);

  // Esfuerzos FEM (solo si el resultado trae `stress`)
  const toChart = (b: { x: number[]; series: { label: string; color: string; dash?: number[]; y: (number | null)[] }[] } | null) =>
    b ? { s: b.series.map(({ label, color, dash }): ChartSeries => ({ label, color, dash })), d: b.series.map((x) => x.y), t: b.x } : null;
  const sigFt = useMemo(() => toChart(buildSigmaFtSeries(tcResult)), [tcResult]);
  const strain = useMemo(() => toChart(buildStrainSeries(tcResult)), [tcResult]);
  const minIcr = useMemo(() => toChart(buildMinIcrSeries(results)), [results]);
  const tcIcr = useMemo(() => toChart(buildSensorIcrSeries(project, tcResult)), [tcResult, project]);

  if (!built) return null;
  const { t, temps, diff, ci, water } = built;
  return (
    <div className="charts">
      <UPlotChart id="temperaturas" title="Temperaturas" yLabel="°C" series={temps.s} data={[t, ...temps.d]} marks={marks} />
      <UPlotChart id="diferencial" title="Diferencial núcleo–superficie" yLabel="°C" series={diff.s} data={[t, ...diff.d]} marks={marks} />
      <UPlotChart id="fisuracion" title="Índice de fisuración (máx. mostrado 6)" yLabel="I_cr" series={ci.s} data={[t, ...ci.d]} marks={marks} />
      {tc && tcResult && (
        <UPlotChart
          id="termocuplas"
          title={`Temperatura predicha en termocuplas (${SCENARIO_LABEL[tcResult.scenario]})`}
          yLabel="°C"
          series={tc.s}
          data={[tc.t, ...tc.d]}
          aspect={1.35}
          marks={marks}
        />
      )}
      {sigFt && tcResult && (
        <UPlotChart id="esfuerzo-ft" title={`σ₁ vs f_t en el punto crítico (${SCENARIO_LABEL[tcResult.scenario]})`} yLabel="MPa" series={sigFt.s} data={[sigFt.t, ...sigFt.d]} />
      )}
      {strain && tcResult && (
        <UPlotChart id="deformacion-libre" title={`Deformación libre en el punto crítico (${SCENARIO_LABEL[tcResult.scenario]})`} yLabel="µm/m" series={strain.s} data={[strain.t, ...strain.d]} />
      )}
      {minIcr && <UPlotChart id="icr-fem" title="Mín I_cr (FEM) y niveles JCI (máx. mostrado 6)" yLabel="I_cr" series={minIcr.s} data={[minIcr.t, ...minIcr.d]} />}
      {tcIcr && tcResult && (
        <UPlotChart id="icr-termocuplas" title={`I_cr FEM en termocuplas (${SCENARIO_LABEL[tcResult.scenario]})`} yLabel="I_cr" series={tcIcr.s} data={[tcIcr.t, ...tcIcr.d]} aspect={1.45} />
      )}
      {water && <UPlotChart id="agua" title="Agua de enfriamiento" yLabel="°C" y2Label="kW" series={water.s} data={[t, ...water.d]} marks={marks} />}
    </div>
  );
}
