import { SectionIcon } from '../icons/SectionIcon';
import { useMemo, useState, useSyncExternalStore } from 'react';
import type { CriteriaCheck, ScenarioId, ScenarioResult } from '../../shared/types';
import { ResultCharts } from '../charts/ResultCharts';
import { exportChartImages } from '../charts/UPlotChart';
import { drawLineChart } from '../report/chartCanvas';
import { SCENARIO_LABEL, buildTcSeries } from '../report/tcSeries';
import { buildMinIcrSeries, buildStrainSeries, buildSensorIcrSeries, buildSigmaFtSeries, maxSigma } from '../report/stressSeries';
import { placementNote, stageColor, stageMarks } from '../stageUi';
import { useStore } from '../store';
import { usePanelLayout } from '../ui/PanelLayout';
import { Eye, ExternalLink, Maximize2, Minimize2, PanelRightOpen } from 'lucide-react';
import { formatTimeLabel, playbackSignal, timeAtPos } from '../viewer/animation';
import { ReportPreview } from './ReportPreview';
import { OptimizerResults } from './OptimizerResults';
import { RepresentativityNotice } from './RepresentativityNotice';
import { FieldValidationResults } from './FieldValidationResults';
import { buildValidationImages } from '../validation/validationCharts';
import { computeValidation } from '../validation/fieldValidation';

const NAMES: Record<ScenarioId, string> = {
  sinEnfriamiento: 'Sin enfriamiento',
  conEnfriamiento: 'Con enfriamiento',
};

const chk = (r: ScenarioResult, id: CriteriaCheck['id']) => r.checks.find((c) => c.id === id);
const mark = (c?: CriteriaCheck) => (c ? (c.pass ? '✔' : '✘') : '');
const cls = (c?: CriteriaCheck) => (c ? (c.pass ? 'ok' : 'bad') : '');

/** Tarjetas de esfuerzos FEM (solo si el resultado trae `stress`). */
/** Ancho de fisura estimado (CIRIA C660): w_k máx vs w_lim, A_s,min vs A_s,prov y tabla por zona. */
function CrackWidthCard({ r, minIcr }: { r: ScenarioResult; minIcr: number }) {
  const cw = r.stress?.crackWidth;
  if (!cw) return null;
  const ws = cw.zones.map((z) => z.wk);
  const nan = ws.some((w) => Number.isNaN(w));
  const wmax = nan ? NaN : Math.max(0, ...ws);
  const lim = cw.zones[0]?.wLimit ?? NaN;
  const okW = cw.zones.every((z) => z.pass);
  const a = cw.asMin;
  return (
    <div data-testid={`cw-card-${r.scenario}`}>
      <div className={`kv ${okW ? 'ok' : 'bad'}`}>
        <span title="Ancho de fisura característico (CIRIA C660 / EN 1992-1-1 §7.3)">w_k máx.</span>
        <b>
          {nan ? 'sin armadura' : `${wmax.toFixed(2)} mm`} {okW ? '✔' : '✘'}
        </b>
        <small>límite {lim} mm</small>
      </div>
      <div className={`kv ${a.pass ? 'ok' : 'bad'}`}>
        <span title="Armadura mínima de control de fisuras por cara (EN 1992-1-1 §7.3.2)">A_s,min</span>
        <b>
          {a.AsMin.toFixed(0)} vs {a.AsProvided.toFixed(0)} mm²/m {a.pass ? '✔' : '✘'}
        </b>
        <small>requerida vs provista por cara</small>
      </div>
      <table className="cw-table" data-testid={`cw-table-${r.scenario}`}>
        <thead>
          <tr>
            <th>Zona</th>
            <th title="Índice de fisuración mínimo">I_cr</th>
            <th title="Ancho de fisura (mm)">w_k</th>
            <th title="Ancho de fisura frente al límite">w_k ≤ lím.</th>
          </tr>
        </thead>
        <tbody>
          {cw.zones.map((z) => (
            <tr key={z.zone} className={z.pass ? 'ok' : 'bad'}>
              <td>{z.label}</td>
              <td className={z.minCrackIndex < minIcr ? 'bad-cell' : ''}>{z.minCrackIndex >= 99 ? '>10' : z.minCrackIndex.toFixed(2)}</td>
              <td>{Number.isNaN(z.wk) ? '—' : z.wk.toFixed(2)}</td>
              <td>{z.pass ? '✔' : '✘'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {cw.notes.map((n) => (
        <small key={n} className="hint">{n}</small>
      ))}
    </div>
  );
}

function StressCard({ r, minIcr }: { r: ScenarioResult; minIcr: number }) {
  const st = r.stress;
  if (!st) return null;
  const f = chk(r, 'crackIndexFEM');
  const ms = maxSigma(r);
  const c = st.critical;
  return (
    <div data-testid={`stress-card-${r.scenario}`}>
      <div className="kv">
        <span>σ₁ máx.</span>
        <b>{ms ? `${ms.value.toFixed(2)} MPa` : '—'}</b>
        <small>{ms ? `a las ${ms.timeH.toFixed(1)} h (tracción +)` : ''}</small>
      </div>
      {st.shrinkageSummary && (
        <div className="kv">
          <span title="Retracción autógena final promedio y de secado máxima en superficie">Retracción</span>
          <b>
            aut. {st.shrinkageSummary.autogenousFinal.toFixed(0)} µm/m
          </b>
          <small>secado máx. en superficie {st.shrinkageSummary.dryingSurfaceMax.toFixed(0)} µm/m</small>
        </div>
      )}
      <CrackWidthCard r={r} minIcr={minIcr} />
      <div className={`kv ${cls(f)}`}>
        <span>I_cr FEM</span>
        <b>
          {f ? f.value.toFixed(2) : c.crackIndex.toFixed(2)} {mark(f)}
        </b>
        <small>{f ? `mín. a las ${f.atTimeH.toFixed(1)} h (límite ${f.limit})` : ''}</small>
      </div>
      <div className="kv">
        <span title="Probabilidad de fisuración (JCI 2016)">P fisur.</span>
        <b>{(c.probability * 100).toFixed(1)} %</b>
        <small>JCI 2016; volumen en riesgo {(st.riskVolumeFraction * 100).toFixed(1)} %</small>
      </div>
      <div className="kv">
        <span>Zona crít.</span>
        <b>{c.zone === 'superficie' ? 'Superficie' : 'Interior'}</b>
        <small>
          a las {c.timeH.toFixed(1)} h en ({c.position.map((v) => v.toFixed(2)).join(', ')}) m; σ₁ = {c.sigma1.toFixed(2)} MPa, f_t = {c.ft.toFixed(2)} MPa
        </small>
      </div>
    </div>
  );
}

function Card({ r, minIcr }: { r: ScenarioResult; minIcr: number }) {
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
        <span>{r.stress ? 'I_cr simpl.' : 'I_cr mín.'}</span>
        <b>
          {c ? c.value.toFixed(2) : '—'} {mark(c)}
        </b>
        <small>{c ? `a las ${c.atTimeH.toFixed(1)} h (mín. ${c.limit})` : ''}</small>
      </div>
      <StressCard r={r} minIcr={minIcr} />
    </div>
  );
}

/** Tabla de picos por etapa (solo si hay más de una etapa). */
function StagePeaks({ sin, con }: { sin?: ScenarioResult; con?: ScenarioResult }) {
  const ref = sin ?? con;
  if (!ref || !ref.stagePeaks || ref.stagePeaks.length < 2) return null;
  return (
    <>
      <h3>Picos por etapa de vaciado</h3>
      <table className="stage-peaks" data-testid="stage-peaks">
        <thead>
          <tr>
            <th>Etapa</th>
            {sin && <th>Sin (°C · h)</th>}
            {con && <th>Con (°C · h)</th>}
          </tr>
        </thead>
        <tbody>
          {ref.stagePeaks.map((sp, i) => {
            const a = sin?.stagePeaks?.find((x) => x.stage === sp.stage);
            const b = con?.stagePeaks?.find((x) => x.stage === sp.stage);
            const cell = (x?: { temperature: number; timeH: number }) => (x ? `${x.temperature.toFixed(1)} · ${x.timeH.toFixed(0)}` : '—');
            return (
              <tr key={sp.stage}>
                <td>
                  <span className="stage-dot" style={{ background: stageColor(i) }} />
                  {sp.name}
                </td>
                {sin && <td>{cell(a)}</td>}
                {con && <td>{cell(b)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

/**
 * Reproductor del panel: mismo estado que la barra del visor (store: playing, snapshotIndex). Al reproducir sigue la posición en vivo
 * por `playbackSignal` (el store solo recibe el índice al pausar; ver viewer/animation.ts).
 */
function PlayerRow({ nSnap, times }: { nSnap: number; times: number[] }) {
  const { state, dispatch } = useStore();
  useSyncExternalStore(playbackSignal.subscribe, playbackSignal.getVersion);
  const { playing, snapshotIndex } = state;
  const live = playing && playbackSignal.times.length === nSnap;
  const pos = live ? playbackSignal.pos : Math.min(snapshotIndex, nSnap - 1);
  return (
    <div className="slider-row">
      <button className="btn" data-testid="panel-play" onClick={() => dispatch({ type: 'anim/play', playing: !playing })}>
        {playing ? '❚❚ Pausa' : '▶ Reproducir'}
      </button>
      <input
        type="range"
        data-testid="panel-slider"
        min={0}
        max={nSnap - 1}
        step={live ? 'any' : 1}
        value={pos}
        onChange={(e) => {
          dispatch({ type: 'anim/play', playing: false });
          dispatch({ type: 'view/snapshot', index: Number(e.target.value) });
        }}
      />
      <span data-testid="panel-time">t = {live ? formatTimeLabel(timeAtPos(times, pos)) : `${times[Math.min(snapshotIndex, nSnap - 1)].toFixed(1)} h`}</span>
    </div>
  );
}

/** Cabecera «Resultados» con botones para maximizar el panel y desacoplarlo en una ventana flotante. */
function ResultsHeader() {
  const { maximized, detached, toggleMaximize, toggleDetach } = usePanelLayout();
  return (
    <div className="results-head">
      <h2>Resultados</h2>
      <span className="results-head-actions">
        {!detached && (
          <button className="icon-btn" onClick={toggleMaximize} title={maximized ? 'Restaurar el panel (Esc)' : 'Maximizar el panel (cubre el visor)'} data-testid="panel-maximize">
            {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            {maximized ? 'Restaurar' : 'Maximizar'}
          </button>
        )}
        {!maximized && (
          <button className="icon-btn" onClick={toggleDetach} title={detached ? 'Acoplar de nuevo al borde derecho' : 'Abrir el panel en una ventana flotante y liberar el área del visor'} data-testid="panel-detach">
            {detached ? <PanelRightOpen size={15} /> : <ExternalLink size={15} />}
            {detached ? 'Acoplar' : 'Desacoplar'}
          </button>
        )}
      </span>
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
  const [busy, setBusy] = useState(false);
  const [reportMsg, setReportMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [fullTemplate, setFullTemplate] = useState(false);
  const [preview, setPreview] = useState(false);
  const stages = state.previewStages;
  const marks = useMemo(() => stageMarks(stages), [stages]);

  // La reproducción la gobierna el reloj del visor 3D (ViewerPanel + AnimationController, §4.4): aquí solo se conmuta el estado compartido.
  if (!sin && !con) {
    const fr = Object.values(state.progress);
    const pct = fr.length ? Math.round((100 * fr.reduce((a, b) => a + (b ?? 0), 0)) / fr.length) : 0;
    const cancelled = !state.running && !state.error && fr.some((v) => (v ?? 0) < 1);
    return (
      <div>
        <OptimizerResults />
        <ResultsHeader />
        <p className="hint" data-testid="results-empty">
          {state.running ? `Calculando… ${pct} %` : cancelled ? 'Análisis cancelado.' : 'Ejecute un análisis para ver resultados.'}
        </p>
      </div>
    );
  }

  const rows: { label: string; f: (r: ScenarioResult) => number; unit: string; digits: number }[] = [
    { label: 'T máx. del concreto', f: (r) => r.peak.temperature, unit: '°C', digits: 1 },
    { label: 'ΔT núcleo–superficie máx.', f: (r) => r.maxDifferential.value, unit: '°C', digits: 1 },
    { label: 'I_cr mínimo (simplificado)', f: (r) => chk(r, 'crackIndex')?.value ?? NaN, unit: '', digits: 2 },
    ...(sin?.stress && con?.stress
      ? [{ label: 'I_cr mín. FEM', f: (r: ScenarioResult) => chk(r, 'crackIndexFEM')?.value ?? r.stress?.critical.crackIndex ?? NaN, unit: '', digits: 2 }]
      : []),
  ];

  /** HTML completo del reporte (gráficas actuales + memoria); carga diferida del generador (KaTeX). */
  const makeHtml = async (): Promise<string> => {
      const images = exportChartImages();
      // Termocuplas: una gráfica por escenario disponible, dibujada directamente en canvas 2D (no depende de la visible).
      delete images.termocuplas;
      for (const sc of ['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]) {
        const b = buildTcSeries(project, results[sc]);
        if (!b) continue;
        images[`termocuplas-${sc}`] = drawLineChart({
          title: `Temperatura predicha en termocuplas (${SCENARIO_LABEL[sc]})`,
          xLabel: 'Tiempo (h)', yLabel: 'Temperatura (°C)', x: b.x, series: b.series, width: 1000, height: 430, marks,
        }).toDataURL('image/png');
      }
      // Esfuerzos FEM: gráficas propias por escenario (no dependen del escenario visible).
      for (const k of Object.keys(images)) if (k.startsWith('esfuerzo-') || k.startsWith('icr-') || k.startsWith('deformacion')) delete images[k];
      for (const sc of ['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]) {
        const sf = buildSigmaFtSeries(results[sc]);
        if (sf)
          images[`esfuerzo-ft-${sc}`] = drawLineChart({
            title: `σ₁ y f_t en el punto crítico (${SCENARIO_LABEL[sc]})`, xLabel: 'Tiempo (h)', yLabel: 'Esfuerzo (MPa)', x: sf.x, series: sf.series, width: 1000, height: 400,
          }).toDataURL('image/png');
        const sn = buildStrainSeries(results[sc]);
        if (sn)
          images[`deformacion-${sc}`] = drawLineChart({
            title: `Deformación libre en el punto crítico (${SCENARIO_LABEL[sc]})`, xLabel: 'Tiempo (h)', yLabel: 'Deformación (µm/m)', x: sn.x, series: sn.series, width: 1000, height: 400,
          }).toDataURL('image/png');
        const ti = buildSensorIcrSeries(project, results[sc]);
        if (ti)
          images[`icr-termocuplas-${sc}`] = drawLineChart({
            title: `I_cr (FEM) en las termocuplas (${SCENARIO_LABEL[sc]})`, xLabel: 'Tiempo (h)', yLabel: 'I_cr (máx. 6)', x: ti.x, series: ti.series, width: 1000, height: 400,
          }).toDataURL('image/png');
      }
      const mi = buildMinIcrSeries(results);
      if (mi) images['icr-fem'] = drawLineChart({ title: 'Mín I_cr (FEM) frente a los niveles JCI', xLabel: 'Tiempo (h)', yLabel: 'I_cr (máx. 6)', x: mi.x, series: mi.series, width: 1000, height: 420 }).toDataURL('image/png');
      if (project.fieldValidation?.readings.length) {
        const fv = project.fieldValidation;
        Object.assign(images, buildValidationImages(project, results[fv.scenario], computeValidation(project, results[fv.scenario], fv).sensors, fv));
      }
      const { buildReportHtml } = await import('../report/report'); // carga diferida (KaTeX + generador)
      const isElectron = !!window.concretemass?.exportPdf;
      return buildReportHtml(project, results, images, state.opt.result, { fullFieldTemplate: fullTemplate, pageFooter: !isElectron });
  };

  const report = async () => {
    setBusy(true);
    setReportMsg(null);
    try {
      const html = await makeHtml();
      const { exportReportPdf } = await import('../report/report');
      const saved = await exportReportPdf(html, project.name);
      if (saved) setReportMsg({ kind: 'ok', text: `Guardado en ${saved}` });
    } catch (err) {
      setReportMsg({ kind: 'error', text: `No se pudo generar el reporte: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={state.stale ? 'results-root stale' : 'results-root'}>
      <OptimizerResults />
      <ResultsHeader />
      {state.stale && <p className="msg-warn stale-banner">Los datos de entrada cambiaron: los resultados están desactualizados.</p>}
      <RepresentativityNotice />
      {sin && <Card r={sin} minIcr={project.criteria.minCrackIndex} />}
      {con && <Card r={con} minIcr={project.criteria.minCrackIndex} />}
      {sin && con && (
        <>
          <h3>Comparación</h3>
          <table className="cmp">
            <thead>
              <tr>
                <th />
                <th>Sin</th>
                <th>Con</th>
                <th>Cambio</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const a = r.f(sin);
                const b = r.f(con);
                const isCr = r.label.startsWith('I_cr');
                const dec = (v: number) => (Number.isFinite(v) ? v.toFixed(r.digits) : '—');
                return (
                  <tr key={r.label}>
                    <td>{r.label}</td>
                    <td>{dec(a)}</td>
                    <td>{dec(b)}</td>
                    <td>{isCr ? `${(b - a >= 0 ? '+' : '')}${(b - a).toFixed(2)}` : `${(b - a >= 0 ? '+' : '')}${(b - a).toFixed(1)} °C`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
      <StagePeaks sin={sin} con={con} />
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
        {vis && nSnap > 0 && <PlayerRow nSnap={nSnap} times={vis.snapshots.map((x) => x.timeH)} />}
        {vis && nSnap > 0 && (() => {
          const i = Math.min(snapshotIndex, nSnap - 1);
          const note = placementNote(stages, i > 0 ? vis.snapshots[i - 1].timeH : null, vis.snapshots[i].timeH);
          return note ? <div className="place-note" data-testid="place-note">{note}</div> : null;
        })()}
      </div>
      <h3>Gráficas</h3>
      <ResultCharts project={project} results={results} visibleScenario={visibleScenario} marks={marks} />
      <FieldValidationResults />
      <label className="hint" style={{ display: 'block' }}>
        <input type="checkbox" checked={fullTemplate} onChange={(e) => setFullTemplate(e.target.checked)} /> Incluir plantilla de campo completa en el reporte
      </label>
      <div className="row" style={{ alignItems: 'stretch' }}>
        <button
          className="btn big primary"
          style={{ flex: 1, margin: '6px 0' }}
          disabled={busy || state.stale}
          title={state.stale ? 'Reejecute el análisis' : undefined}
          onClick={() => void report()}
        >
          <SectionIcon name="reporte" />
          {busy ? 'Generando…' : 'Generar reporte PDF'}
        </button>
        <button
          className="btn big"
          style={{ flex: 'none', width: 'auto', margin: '6px 0', padding: '10px 14px' }}
          disabled={busy || state.stale}
          title={state.stale ? 'Reejecute el análisis para ver la vista previa' : 'Ver el reporte en una ventana grande antes de exportarlo'}
          onClick={() => setPreview(true)}
          data-testid="report-preview-btn"
        >
          <Eye size={16} style={{ marginRight: 6, verticalAlign: -3 }} />
          Vista previa
        </button>
      </div>
      {preview && (
        <ReportPreview
          makeHtml={makeHtml}
          sourceKey={results}
          onClose={() => setPreview(false)}
          exportPdf={async (html) => {
            const { exportReportPdf } = await import('../report/report');
            const saved = await exportReportPdf(html, project.name);
            if (saved) setReportMsg({ kind: 'ok', text: `Guardado en ${saved}` });
          }}
        />
      )}
      {reportMsg && (
        <p className={reportMsg.kind === 'error' ? 'msg-error' : 'hint'} role={reportMsg.kind === 'error' ? 'alert' : 'status'} data-testid="report-msg">
          {reportMsg.text}
        </p>
      )}
    </div>
  );
}
