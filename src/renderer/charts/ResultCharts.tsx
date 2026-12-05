import { useMemo } from 'react';
import type { ProjectInput, ScenarioId, ScenarioResult } from '../../shared/types';
import { ROLE_LABELS, isWaterRole, sensorColor } from '../sensorUi';
import { UPlotChart } from './UPlotChart';
import type { ChartSeries } from './UPlotChart';

type Results = Partial<Record<ScenarioId, ScenarioResult>>;
type Col = (number | null)[];

const SIN = '#1f77b4';
const CON = '#d62728';
const clean = (a: number[]): Col => a.map((v) => (Number.isFinite(v) ? v : null));
const limit = (n: number, v: number): Col => new Array(n).fill(v);

const SCENARIO_LABEL: Record<ScenarioId, string> = { sinEnfriamiento: 'sin enfriamiento', conEnfriamiento: 'con enfriamiento' };

export function ResultCharts({ project, results, visibleScenario }: { project: ProjectInput; results: Results; visibleScenario?: ScenarioId }) {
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
    if (!tcResult || !tcResult.sensorSeries?.length) return null;
    const n = tcResult.series.timeH.length;
    const withWater = tcResult.scenario === 'conEnfriamiento' && project.cooling.enabled;
    const s: ChartSeries[] = [];
    const d: Col[] = [];
    project.sensors.forEach((sn, i) => {
      if (!withWater && isWaterRole(sn.role)) return;
      const ss = tcResult.sensorSeries.find((x) => x.sensorId === sn.id);
      if (!ss) return;
      const col = clean(ss.temperature);
      while (col.length < n) col.push(null);
      s.push({ label: `${sn.label} ${ROLE_LABELS[sn.role]}`, color: sensorColor(i), dash: sn.role === 'ambiente' ? [2, 3] : undefined });
      d.push(col.slice(0, n));
    });
    return s.length ? { s, d, t: Array.from(tcResult.series.timeH) } : null;
  }, [tcResult, project.sensors, project.cooling.enabled]);

  if (!built) return null;
  const { t, temps, diff, ci, water } = built;
  return (
    <div className="charts">
      <UPlotChart id="temperaturas" title="Temperaturas" yLabel="°C" series={temps.s} data={[t, ...temps.d]} />
      <UPlotChart id="diferencial" title="Diferencial núcleo–superficie" yLabel="°C" series={diff.s} data={[t, ...diff.d]} />
      <UPlotChart id="fisuracion" title="Índice de fisuración (máx. mostrado 6)" yLabel="I_cr" series={ci.s} data={[t, ...ci.d]} />
      {tc && tcResult && (
        <UPlotChart
          id="termocuplas"
          title={`Temperatura predicha en termocuplas (${SCENARIO_LABEL[tcResult.scenario]})`}
          yLabel="°C"
          series={tc.s}
          data={[tc.t, ...tc.d]}
          height={260}
        />
      )}
      {water && <UPlotChart id="agua" title="Agua de enfriamiento" yLabel="°C" y2Label="kW" series={water.s} data={[t, ...water.d]} />}
    </div>
  );
}
