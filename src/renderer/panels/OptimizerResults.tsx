import { useMemo, useState } from 'react';
import type { OptimizerCandidate } from '../../shared/types';
import { GOVERNING_LABELS, MODE_LABELS, buildScatterSvg, sortCandidates } from '../optimizerUi';
import type { SortKey } from '../optimizerUi';
import { useStore } from '../store';

const fmt$ = (v: number) => v.toLocaleString('es', { maximumFractionDigits: 0 });

/** Columnas compactas: caben en el panel derecho (≈ 390 px) sin desplazamiento horizontal; `w` = ancho en px. */
const COLS: { key: SortKey; label: string; f: (c: OptimizerCandidate) => string; title: string; w: number }[] = [
  { key: 'pass', label: '✓', f: (c) => (c.pass ? '✔' : '✘'), title: 'Cumple / no cumple', w: 16 },
  { key: 'spacing', label: 's (m)', f: (c) => String(c.spacing), title: 'Espaciamiento (m)', w: 26 },
  { key: 'flowLpm', label: 'Q (L/min)', f: (c) => String(c.flowLpm), title: 'Caudal (L/min)', w: 22 },
  { key: 'inletTemperature', label: 'T ent (°C)', f: (c) => String(c.inletTemperature), title: 'T del agua de entrada (°C)', w: 27 },
  { key: 'circuitMode', label: 'Modo', f: (c) => (c.circuitMode === 'perLayer' ? 'capa' : 'serie'), title: 'Modo de circuitos (capa = un circuito por capa)', w: 29 },
  { key: 'insulationR', label: 'R (m²K/W)', f: (c) => String(c.insulationR), title: 'Aislamiento adicional (m²K/W)', w: 24 },
  { key: 'placementTemperature', label: 'T col (°C)', f: (c) => String(c.placementTemperature), title: 'T de colocación (°C)', w: 27 },
  { key: 'pipeLength', label: 'L (m)', f: (c) => c.pipeLength.toFixed(0), title: 'Longitud de tubería (m)', w: 27 },
  { key: 'Tmax', label: 'T máx (°C)', f: (c) => c.Tmax.toFixed(1), title: 'T máxima (°C)', w: 31 },
  { key: 'dTmax', label: 'ΔT (°C)', f: (c) => c.dTmax.toFixed(1), title: 'Diferencial máximo (°C)', w: 26 },
  { key: 'IcrMin', label: 'I_cr', f: (c) => c.IcrMin.toFixed(2), title: 'Índice de fisuración mínimo', w: 29 },
  { key: 'cost', label: 'Costo (USD)', f: (c) => fmt$(c.cost), title: 'Costo total', w: 38 },
  { key: 'governing', label: 'Gobierna', f: (c) => GOVERNING_LABELS[c.governing] + (c.violation > 0 ? ` +${(c.violation * 100).toFixed(0)}%` : ''), title: 'Criterio que gobierna (T máx., ΔT o I_cr) y su violación relativa si no cumple', w: 46 },
];

/** Resultados del optimizador (ARQUITECTURA §4.2): tarjeta del mejor diseño, tabla ordenable, dispersión, aplicar y recomendaciones. */
export function OptimizerResults() {
  const { state, dispatch } = useStore();
  const { opt, project } = state;
  const r = opt.result;
  const [key, setKey] = useState<SortKey>('cost');
  const [asc, setAsc] = useState(true);
  const [sel, setSel] = useState<string | null>(null);
  const rows = useMemo(() => (r ? sortCandidates(r.candidates, key, asc) : []), [r, key, asc]);
  const svg = useMemo(() => (r ? buildScatterSvg(r.candidates, r.best ?? r.closest, project.criteria.maxTemperature) : ''), [r, project.criteria.maxTemperature]);
  if (!r) return null;
  const chosen = r.best ?? r.closest;
  const picked = r.candidates.find((c) => c.id === sel) ?? chosen;
  const nPass = r.candidates.filter((c) => c.pass).length;
  const cr = project.criteria;
  const applied = picked && opt.appliedId === picked.id;
  return (
    <details open className="acc" data-testid="opt-results">
      <summary>Optimizador del enfriamiento</summary>
      <div className="acc-body">
        {opt.stale && !opt.appliedId && <p className="msg-warn">El proyecto cambió después de la optimización: los resultados pueden estar desactualizados.</p>}
        {opt.appliedId && <p className="hint">Diseño aplicado al proyecto. Ejecute de nuevo el análisis (los resultados quedaron desactualizados).</p>}
        {chosen ? (
          <div className={`opt-card ${r.best ? '' : 'bad'}`} data-testid="opt-best">
            <h3>{r.best ? 'Mejor diseño (cumple, menor costo)' : 'Ningún candidato cumple: el más cercano'}</h3>
            <div className="params">
              <span>Espaciamiento: <b>{chosen.spacing} m</b></span>
              <span>Caudal: <b>{chosen.flowLpm} L/min</b></span>
              <span>T agua entrada: <b>{chosen.inletTemperature} °C</b></span>
              <span>Circuitos: <b>{MODE_LABELS[chosen.circuitMode]}</b> ({chosen.nCircuits})</span>
              <span>Aislamiento R: <b>{chosen.insulationR} m²K/W</b></span>
              <span>T colocación: <b>{chosen.placementTemperature} °C</b></span>
              <span>Tubería: <b>{chosen.pipeLength.toFixed(0)} m</b></span>
              <span>Costo: <b>$ {fmt$(chosen.cost)}</b></span>
            </div>
            <div className={`kv ${chosen.Tmax <= cr.maxTemperature ? 'ok' : 'bad'}`}>
              <span>T máx.</span>
              <b>{chosen.Tmax.toFixed(1)} °C {chosen.Tmax <= cr.maxTemperature ? '✔' : '✘'}</b>
              <small>límite {cr.maxTemperature} °C · sin enfriamiento {r.baseline.Tmax.toFixed(1)} °C</small>
            </div>
            <div className={`kv ${chosen.dTmax <= cr.maxDifferential ? 'ok' : 'bad'}`}>
              <span>ΔT máx.</span>
              <b>{chosen.dTmax.toFixed(1)} °C {chosen.dTmax <= cr.maxDifferential ? '✔' : '✘'}</b>
              <small>límite {cr.maxDifferential} °C · sin enfriamiento {r.baseline.dTmax.toFixed(1)} °C</small>
            </div>
            <div className={`kv ${chosen.IcrMin >= cr.minCrackIndex ? 'ok' : 'bad'}`}>
              <span>I_cr mín.</span>
              <b>{chosen.IcrMin.toFixed(2)} {chosen.IcrMin >= cr.minCrackIndex ? '✔' : '✘'}</b>
              <small>mínimo {cr.minCrackIndex} · sin enfriamiento {r.baseline.IcrMin.toFixed(2)}</small>
            </div>
            <small className="hint">
              Costo: tubería {fmt$(chosen.costBreakdown.pipe)}{chosen.costBreakdown.circuits ? ` · circuitos ${fmt$(chosen.costBreakdown.circuits)}` : ''} · aislamiento {fmt$(chosen.costBreakdown.insulation)} · enfriar agua {fmt$(chosen.costBreakdown.chilling)} · pre-enfriamiento {fmt$(chosen.costBreakdown.precooling)}
              {chosen.verified ? ' · verificado con la malla del análisis' : ' · solo cribado (malla gruesa)'}
            </small>
          </div>
        ) : (
          <p className="msg-warn">El optimizador no produjo candidatos.</p>
        )}
        <div className="hint">
          {r.evaluations} evaluaciones en {r.elapsedS.toFixed(0)} s · {nPass} de {r.candidates.length} cumplen. Clic en una fila para seleccionarla.
        </div>
        <button className="btn big primary" disabled={!picked || !!applied} onClick={() => picked && dispatch({ type: 'opt/apply', candidate: picked })}>
          {applied ? 'Diseño aplicado' : picked && picked.id !== chosen?.id ? 'Aplicar el diseño seleccionado' : 'Aplicar este diseño'}
        </button>
        <div dangerouslySetInnerHTML={{ __html: svg }} />
        <div className="opt-table-wrap">
          <table className="opt-table" data-testid="opt-table">
            <colgroup>
              {COLS.map((c) => (
                <col key={c.key} style={{ width: c.w }} />
              ))}
              <col style={{ width: 14 }} />
            </colgroup>
            <thead>
              <tr>
                {COLS.map((c) => (
                  <th
                    key={c.key}
                    title={c.title}
                    onClick={() => {
                      if (c.key === key) setAsc(!asc);
                      else {
                        setKey(c.key);
                        setAsc(true);
                      }
                    }}
                  >
                    {c.label}
                    {c.key === key ? (asc ? ' ▲' : ' ▼') : ''}
                  </th>
                ))}
                <th title="Verificado con la malla del análisis">V</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className={`${c.pass ? 'ok' : 'bad'} ${picked?.id === c.id ? 'sel' : ''}`} onClick={() => setSel(c.id)} style={{ cursor: 'pointer' }}>
                  {COLS.map((col) => (
                    <td key={col.key} title={col.key === 'governing' ? col.title : undefined} className={col.key === 'governing' ? 'gov' : undefined}>
                      {col.f(c)}
                    </td>
                  ))}
                  <td>{c.verified ? '✔' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {r.recommendations.length > 0 && (
          <>
            <h4>Recomendaciones</h4>
            <ul className="opt-reco">
              {r.recommendations.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}
