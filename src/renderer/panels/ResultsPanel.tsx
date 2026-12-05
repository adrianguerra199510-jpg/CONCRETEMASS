import { useEffect, useState } from 'react';
import type { CriteriaCheck, ScenarioId, ScenarioResult } from '../../shared/types';
import { ResultCharts } from '../charts/ResultCharts';
import { exportChartImages } from '../charts/UPlotChart';
import { drawLineChart } from '../report/chartCanvas';
import { SCENARIO_LABEL, buildTcSeries } from '../report/tcSeries';
import { buildReportHtml, exportReportPdf } from '../report/report';
import { useStore } from '../store';
import { RepresentativityNotice } from './RepresentativityNotice';

const NAMES: Record<ScenarioId, string> = {
  sinEnfriamiento: 'Sin enfriamiento',
  conEnfriamiento: 'Con enfriamiento',
};

const chk = (r: ScenarioResult, id: CriteriaCheck['id']) => r.checks.find((c) => c.id === id);
const mark = (c?: CriteriaCheck) => (c ? (c.pass ? '✔' : '✘') : '');
const cls = (c?: CriteriaCheck) => (c ? (c.pass ? 'ok' : 'bad') : '');

function Card({ r }: { r: ScenarioResult }) {
  const t = chk(r, 'maxTemperature');
  const d = chk(r, 'maxDifferential');
  const c = chk(r, 'crackIndex');
  return (
    <div className="card">
      <h3>{NAMES[r.scenario]}</h3>
      <div className={`kv ${cls(t)}`}>
        <span>T máx.</span>
        <b>
          {r.peak.temperature.toFixed(1)} °C {mark(t)}
        </b>
        <small>a las {r.peak.timeH.toFixed(1)} h (límite {t?.limit} °C)</small>
      </div>
      <div className={`kv ${cls(d)}`}>
        <span>ΔT máx.</span>
        <b>
          {r.maxDifferential.value.toFixed(1)} °C {mark(d)}
        </b>
        <small>a las {r.maxDifferential.timeH.toFixed(1)} h (límite {d?.limit} °C)</small>
      </div>
      <div className={`kv ${cls(c)}`}>
        <span>I_cr mín.</span>
        <b>
          {c ? c.value.toFixed(2) : '—'} {mark(c)}
        </b>
        <small>{c ? `a las ${c.atTimeH.toFixed(1)} h (mín. ${c.limit})` : ''}</small>
      </div>
    </div>
  );
}

export function ResultsPanel() {
  const { state, dispatch } = useStore();
  const { results, project, visibleScenario, snapshotIndex } = state;
  const sin = results.sinEnfriamiento;
  const con = results.conEnfriamiento;
  const vis = results[visibleScenario] ?? null;
  const nSnap = vis?.snapshots.length ?? 0;
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!playing || nSnap === 0) return;
    const id = window.setInterval(() => {
      dispatch({ type: 'view/snapshot', index: (snapshotIndex + 1) % nSnap });
    }, 250);
    return () => window.clearInterval(id);
  }, [playing, nSnap, snapshotIndex, dispatch]);

  if (!sin && !con) {
    return (
      <div>
        <h2>Resultados</h2>
        <p className="hint">Ejecute un análisis para ver resultados.</p>
      </div>
    );
  }

  const rows: { label: string; f: (r: ScenarioResult) => number; unit: string; digits: number }[] = [
    { label: 'T máx. del concreto', f: (r) => r.peak.temperature, unit: '°C', digits: 1 },
    { label: 'ΔT núcleo–superficie máx.', f: (r) => r.maxDifferential.value, unit: '°C', digits: 1 },
    { label: 'I_cr mínimo', f: (r) => chk(r, 'crackIndex')?.value ?? NaN, unit: '', digits: 2 },
  ];

  const report = async () => {
    setBusy(true);
    try {
      const images = exportChartImages();
      // Termocuplas: una gráfica por escenario disponible, dibujada directamente en canvas 2D (no depende de la visible).
      delete images.termocuplas;
      for (const sc of ['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]) {
        const b = buildTcSeries(project, results[sc]);
        if (!b) continue;
        images[`termocuplas-${sc}`] = drawLineChart({
          title: `Temperatura predicha en termocuplas (${SCENARIO_LABEL[sc]})`,
          xLabel: 'Tiempo (h)', yLabel: 'Temperatura (°C)', x: b.x, series: b.series, width: 1000, height: 430,
        }).toDataURL('image/png');
      }
      await exportReportPdf(buildReportHtml(project, results, images), project.name);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h2>Resultados</h2>
      {state.stale && <p className="msg-warn">Los datos de entrada cambiaron: los resultados están desactualizados.</p>}
      <RepresentativityNotice />
      {sin && <Card r={sin} />}
      {con && <Card r={con} />}
      {sin && con && (
        <>
          <h3>Comparación</h3>
          <table className="cmp">
            <thead>
              <tr>
                <th />
                <th>Sin</th>
                <th>Con</th>
                <th>Reducción</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const a = r.f(sin);
                const b = r.f(con);
                const isCr = r.label.startsWith('I_cr');
                return (
                  <tr key={r.label}>
                    <td>{r.label}</td>
                    <td>{a.toFixed(r.digits)}</td>
                    <td>{b.toFixed(r.digits)}</td>
                    <td>{isCr ? `${(b - a >= 0 ? '+' : '')}${(b - a).toFixed(2)}` : `${(a - b).toFixed(1)} °C`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
      <h3>Visor 3D</h3>
      <div className="viewer-controls">
        <label>
          Escenario mostrado{' '}
          <select value={visibleScenario} onChange={(e) => dispatch({ type: 'view/scenario', scenario: e.target.value as ScenarioId })}>
            {(['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]).filter((s) => results[s]).map((s) => (
              <option key={s} value={s}>
                {NAMES[s]}
              </option>
            ))}
          </select>
        </label>
        {vis && nSnap > 0 && (
          <div className="slider-row">
            <button className="btn" onClick={() => setPlaying((p) => !p)}>
              {playing ? '❚❚ Pausa' : '▶ Reproducir'}
            </button>
            <input
              type="range"
              min={0}
              max={nSnap - 1}
              value={Math.min(snapshotIndex, nSnap - 1)}
              onChange={(e) => {
                setPlaying(false);
                dispatch({ type: 'view/snapshot', index: Number(e.target.value) });
              }}
            />
            <span>t = {vis.snapshots[Math.min(snapshotIndex, nSnap - 1)].timeH.toFixed(1)} h</span>
          </div>
        )}
      </div>
      <h3>Gráficas</h3>
      <ResultCharts project={project} results={results} visibleScenario={visibleScenario} />
      <button className="btn big primary" disabled={busy} onClick={() => void report()}>
        {busy ? 'Generando…' : 'Generar reporte PDF'}
      </button>
    </div>
  );
}
