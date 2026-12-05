/** Anexo A del reporte: tabla de validación en campo (teórico vs medido), con espacio para llenar a mano si no hay lecturas. */
import type { ProjectInput, ScenarioId, ScenarioResult } from '../../shared/types';
import { defaultFieldValidation } from '../defaults';
import { ROLE_LABELS } from '../sensorUi';
import { computeValidation, formatDateTime, type SensorValidation, type ValidationResult } from '../validation/fieldValidation';

const SCENARIO_NAMES: Record<ScenarioId, string> = { sinEnfriamiento: 'Sin enfriamiento', conEnfriamiento: 'Con enfriamiento' };
const GROUP = 4; // sensores por tabla (cabe en A4 vertical)

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const t1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '');
const sg = (v: number) => {
  if (!Number.isFinite(v)) return '';
  const r = Number(v.toFixed(1));
  return (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r).toFixed(1);
};
const hh = (v: number) => String(Number(v.toFixed(3)));

/** Plantilla compacta: filas hasta 7 días (168 h) y máx. 24 (una página por grupo de termocuplas). */
export const COMPACT_MAX_ROWS = 24;
export const COMPACT_MAX_H = 168;
export function compactRowIndices(times: number[]): number[] {
  const idx: number[] = [];
  for (let k = 0; k < times.length && idx.length < COMPACT_MAX_ROWS; k++) if (times[k] <= COMPACT_MAX_H + 1e-9) idx.push(k);
  return idx;
}

function groupTable(val: ValidationResult, group: SensorValidation[], start: string, blank: boolean, rowIdx?: number[]): string {
  const head1 = group.map((s) => `<th colspan="4" class="tcname">${esc(s.sensor.label)}<small>${esc(ROLE_LABELS[s.sensor.role])}</small></th>`).join('');
  const head2 = group.map(() => '<th>Teór. (°C)</th><th>Med. (°C)</th><th>Dif. (°C)</th><th>✔/✘</th>').join('');
  const rows = val.times
    .map((t, k) => (rowIdx && !rowIdx.includes(k) ? null : [t, k] as const))
    .filter((x): x is readonly [number, number] => x !== null)
    .map(([t, k]) => {
      const cells = group
        .map((s) => {
          const r = s.rows[k];
          const cls = r.ok === null ? '' : r.ok ? 'pass' : 'fail';
          return `<td>${t1(r.theoretical)}</td><td class="w">${t1(r.measured)}</td><td class="w ${cls}">${sg(r.diff)}</td><td class="w ${cls}">${r.ok === null ? '' : r.ok ? '✔' : '✘'}</td>`;
        })
        .join('');
      return `<tr><td class="dt">${esc(formatDateTime(start, t, 'es'))}</td><td class="tt">${hh(t)}</td>${cells}</tr>`;
    })
    .join('');
  return `<table class="fv${blank ? ' blank' : ''}"><thead><tr><th rowspan="2" class="dt">Fecha/hora</th><th rowspan="2" class="tt">t (h)</th>${head1}</tr><tr>${head2}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** '' si no hay resultados con termocuplas. `chartImages` con claves `validacion-<sensorId>` (opcional). */
export function fieldAnnexHtml(input: ProjectInput, results: Partial<Record<ScenarioId, ScenarioResult>>, chartImages: Record<string, string> = {}, fullTemplate = false): string {
  const fv0 = input.fieldValidation ?? defaultFieldValidation(input.cooling.enabled);
  const present = (['sinEnfriamiento', 'conEnfriamiento'] as ScenarioId[]).filter((s) => results[s]);
  if (!present.length || !(input.sensors ?? []).length) return '';
  const scenario = results[fv0.scenario] ? fv0.scenario : present[0];
  const fv = { ...fv0, scenario };
  const result = results[scenario]!;
  const val = computeValidation(input, result, fv);
  if (!val.sensors.length) return '';
  const hasData = val.hasReadings && val.sensors.some((s) => s.stats.n > 0 || s.rows.some((r) => Number.isFinite(r.measured)));
  // Sin lecturas, la plantilla en blanco es compacta salvo que el usuario pida la completa.
  const rowIdx = !hasData && !fullTemplate ? compactRowIndices(val.times) : undefined;
  const groups: SensorValidation[][] = [];
  for (let i = 0; i < val.sensors.length; i += GROUP) groups.push(val.sensors.slice(i, i + GROUP));
  const start = fv.startDateTime;
  const fmtStart = start ? formatDateTime(start, 0, 'es') : 'no indicada (complete la columna Fecha/hora a mano)';
  const intro = `<p>Este anexo compara la temperatura <b>teórica</b> calculada por el modelo (escenario <b>${esc(SCENARIO_NAMES[scenario])}</b>, interpolada linealmente en el tiempo) con la temperatura <b>medida</b> en obra por las termocuplas, cada <b>${hh(val.intervalH)} h</b> a partir del inicio del vaciado (t = 0: ${esc(fmtStart)}).
La diferencia se define como <b>Dif. = medido − teórico</b>; una lectura <b>cumple (✔)</b> si |Dif.| ≤ <b>${hh(fv.toleranceC)} °C</b> (tolerancia de aceptación) y no cumple (✘) si la excede. Cada lectura se asocia al instante de la tabla más cercano dentro de ±${hh(val.intervalH / 2)} h.
${hasData ? 'Las columnas «Med.», «Dif.» y «✔/✘» se llenaron con las mediciones importadas.' : '<b>Uso en obra:</b> anote en cada fila la temperatura medida (columna «Med.»), calcule Dif. = Med. − Teór. y marque ✔ o ✘ según la tolerancia. Las columnas en blanco están previstas para escribir a mano; también puede descargar la plantilla CSV desde el panel «Validación en campo», completar las lecturas e importarlas para regenerar este anexo.'}
Una discrepancia sostenida (mayor que la tolerancia) indica que debe revisarse la calibración del modelo (parámetros de hidratación, condiciones de contorno, temperatura de colocación) o la instalación de las termocuplas.</p>`;
  const tables = groups
    .map((g, i) => `<h4>A.2.${i + 1} Termocuplas ${g.map((s) => esc(s.sensor.label)).join(', ')}</h4>${groupTable(val, g, start, !hasData, rowIdx)}`)
    .join('');
  let stats = '';
  if (hasData) {
    const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
    const rows = val.sensors
      .filter((s) => s.stats.n > 0)
      .map((s) => {
        const st = s.stats;
        return `<tr><td>${esc(s.sensor.label)}</td><td>${esc(ROLE_LABELS[s.sensor.role])}</td><td>${st.n}</td><td>${f(st.meanError)}</td><td>${f(st.rmse)}</td><td>${f(st.maxAbsError)}</td><td class="${st.withinTolPct >= 80 ? 'pass' : 'fail'}">${f(st.withinTolPct, 0)}</td><td>${f(st.measuredPeak, 1)} / ${f(st.theoreticalPeak, 1)}</td><td>${f(st.peakLagH, 1)}</td></tr>`;
      })
      .join('');
    const g = val.global;
    stats = `<h3>A.3 Resumen estadístico</h3>
<p>Estadísticos de e = medido − teórico sobre los pares con lectura: error medio = Σe/n; RMSE = √(Σe²/n); |e| máx.; porcentaje de lecturas dentro de ±${hh(fv.toleranceC)} °C. El desfase del pico es la hora del pico medido menos la hora del pico teórico (positivo = el pico real llega después).</p>
<table class="grid fvs"><tr><th>TC</th><th>Rol</th><th>n</th><th>Error medio (°C)</th><th>RMSE (°C)</th><th>|e| máx. (°C)</th><th>% dentro de tol.</th><th>T máx. med. / teór. (°C)</th><th>Desfase del pico (h)</th></tr>${rows}
<tr><th colspan="2">Global</th><th>${g.n}</th><th>${f(g.meanError)}</th><th>${f(g.rmse)}</th><th>${f(g.maxAbsError)}</th><th class="${g.withinTolPct >= 80 ? 'pass' : 'fail'}">${f(g.withinTolPct, 0)}</th><th colspan="2"></th></tr></table>`;
  }
  const figs = hasData
    ? val.sensors.filter((s) => chartImages[`validacion-${s.sensor.id}`]).map((s) => `<figure class="fvfig"><img src="${esc(chartImages[`validacion-${s.sensor.id}`])}" alt="validación ${esc(s.sensor.label)}" /><figcaption>${esc(s.sensor.label)}: teórico (línea) vs medido (puntos), banda ±${hh(fv.toleranceC)} °C</figcaption></figure>`).join('')
    : '';
  return `
<h2 class="pagebreak">Anexo A — Tabla de validación en campo (teórico vs medido)</h2>
<h3>A.1 Uso y criterio de aceptación</h3>${intro}
<h3>A.2 Tablas por termocupla</h3>${tables}
${stats}
${figs ? `<h3>A.4 Gráficas teórico vs medido</h3><div class="fvfigs">${figs}</div>` : ''}
<div class="avoid-break"><h3>A.${figs ? 5 : hasData ? 4 : 3} Responsable</h3>
<table class="sign"><tr><td>Responsable de la medición:<div class="line"></div></td><td>Cargo / Registro profesional:<div class="line"></div></td></tr>
<tr><td>Firma:<div class="line"></div></td><td>Fecha:<div class="line"></div></td></tr>
<tr><td colspan="2">Observaciones:<div class="line"></div><div class="line"></div><div class="line"></div></td></tr></table></div>`;
}
