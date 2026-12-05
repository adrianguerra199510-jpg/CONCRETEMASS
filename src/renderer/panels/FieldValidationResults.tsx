import { useEffect, useMemo, useState } from 'react';
import { drawValidationChart } from '../validation/validationCharts';
import { useFieldValidation } from '../validation/useFieldValidation';

const f1 = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');

/** Tarjeta de validación (si hay lecturas) con estadísticos por termocupla y gráfica teórico vs medido. */
export function FieldValidationResults() {
  const { project, fv, result, val } = useFieldValidation();
  const withData = useMemo(() => val.sensors.filter((s) => s.rows.some((r) => Number.isFinite(r.measured))), [val]);
  const [sel, setSel] = useState('');
  const cur = withData.find((s) => s.sensor.id === sel) ?? withData[0];
  const [img, setImg] = useState('');
  useEffect(() => {
    if (!cur || !result) { setImg(''); return; }
    setImg(drawValidationChart(project, result, cur, fv, 640, 300)?.toDataURL('image/png') ?? '');
  }, [cur, result, project, fv]);
  if (!fv.readings.length || !result) return null;
  const g = val.global;
  const okAll = g.n > 0 && g.withinTolPct === 100;
  return (
    <div data-testid="fv-card">
      <h3>Validación en campo (teórico vs medido)</h3>
      <div className={`kv ${g.n === 0 ? '' : okAll ? 'ok' : g.withinTolPct >= 80 ? '' : 'bad'}`}>
        <span>Global</span>
        <b>RMSE {f1(g.rmse)} °C · error medio {f1(g.meanError)} °C</b>
        <small>n = {g.n}; |e| máx. {f1(g.maxAbsError)} °C; {f1(g.withinTolPct, 0)} % dentro de ±{fv.toleranceC} °C ({fv.scenario === 'conEnfriamiento' ? 'con' : 'sin'} enfriamiento)</small>
      </div>
      <table className="cmp" data-testid="fv-table">
        <thead>
          <tr><th>TC</th><th>n</th><th>Error medio</th><th>RMSE</th><th>% ≤ tol.</th><th>Pico med./teór.</th><th>Desfase</th></tr>
        </thead>
        <tbody>
          {val.sensors.filter((s) => s.stats.n > 0).map((s) => (
            <tr key={s.sensor.id} className={s.stats.withinTolPct >= 80 ? '' : 'bad'}>
              <td style={{ whiteSpace: 'nowrap' }}>{s.sensor.label}</td>
              <td>{s.stats.n}</td>
              <td>{f1(s.stats.meanError)}</td>
              <td>{f1(s.stats.rmse)}</td>
              <td>{f1(s.stats.withinTolPct, 0)}</td>
              <td>{f1(s.stats.measuredPeak, 1)} / {f1(s.stats.theoreticalPeak, 1)}</td>
              <td>{f1(s.stats.peakLagH, 1)} h</td>
            </tr>
          ))}
        </tbody>
      </table>
      {withData.length > 0 && (
        <>
          <label className="field">
            <span className="field-label">Termocupla graficada</span>
            <select value={cur?.sensor.id ?? ''} onChange={(e) => setSel(e.target.value)} data-testid="fv-chart-select">
              {withData.map((s) => (
                <option key={s.sensor.id} value={s.sensor.id}>{s.sensor.label}</option>
              ))}
            </select>
            <span className="field-unit" />
          </label>
          {img && <img src={img} alt="teórico vs medido" style={{ width: '100%' }} data-testid="fv-chart" />}
        </>
      )}
    </div>
  );
}
