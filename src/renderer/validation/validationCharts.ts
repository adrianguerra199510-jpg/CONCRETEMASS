/** Gráficas teórico (línea) vs medido (puntos) por termocupla. Requiere DOM (canvas) solo en `drawValidationChart`. */
import type { FieldValidationSettings, ProjectInput, ScenarioResult } from '../../shared/types';
import { drawLineChart, type ChartLine } from '../report/chartCanvas';
import { sensorColor } from '../sensorUi';
import type { SensorValidation } from './fieldValidation';

const SCENARIO_NAMES = { sinEnfriamiento: 'sin enfriamiento', conEnfriamiento: 'con enfriamiento' } as const;

/** Series de una termocupla: teórico (línea), banda ± tolerancia (punteada) y medido (puntos). */
export function buildValidationSeries(project: ProjectInput, result: ScenarioResult, sv: SensorValidation, fv: FieldValidationSettings): { x: number[]; series: ChartLine[] } | null {
  const ss = result.sensorSeries.find((s) => s.sensorId === sv.sensor.id);
  if (!ss) return null;
  const x = Array.from(result.series.timeH);
  const th = ss.temperature.map((v) => (Number.isFinite(v) ? v : null));
  const color = sensorColor(Math.max(0, project.sensors.findIndex((s) => s.id === sv.sensor.id)));
  const meas = sv.rows.filter((r) => Number.isFinite(r.measured));
  const series: ChartLine[] = [
    { label: `${sv.sensor.label} teórico`, color, y: th },
    { label: `+${fv.toleranceC} °C`, color: '#9aa5b1', dash: [6, 4], y: th.map((v) => (v === null ? null : v + fv.toleranceC)) },
    { label: `−${fv.toleranceC} °C`, color: '#9aa5b1', dash: [2, 4], y: th.map((v) => (v === null ? null : v - fv.toleranceC)) },
  ];
  if (meas.length) series.push({ label: `${sv.sensor.label} medido`, color: '#111111', points: true, x: meas.map((r) => r.timeH), y: meas.map((r) => r.measured) });
  return { x, series };
}

export function drawValidationChart(project: ProjectInput, result: ScenarioResult, sv: SensorValidation, fv: FieldValidationSettings, width = 760, height = 320): HTMLCanvasElement | null {
  const b = buildValidationSeries(project, result, sv, fv);
  if (!b) return null;
  return drawLineChart({
    title: `${sv.sensor.label}: teórico vs medido (${SCENARIO_NAMES[fv.scenario]})`,
    xLabel: 'Tiempo (h)', yLabel: 'Temperatura (°C)', x: b.x, series: b.series, width, height,
  });
}

/** Imágenes PNG por termocupla con lecturas: claves `validacion-<sensorId>`. */
export function buildValidationImages(project: ProjectInput, result: ScenarioResult | undefined, svs: SensorValidation[], fv: FieldValidationSettings): Record<string, string> {
  const out: Record<string, string> = {};
  if (!result) return out;
  for (const sv of svs) {
    if (sv.stats.n === 0 && !sv.rows.some((r) => Number.isFinite(r.measured))) continue;
    const cv = drawValidationChart(project, result, sv, fv, 760, 320);
    if (cv) out[`validacion-${sv.sensor.id}`] = cv.toDataURL('image/png');
  }
  return out;
}
