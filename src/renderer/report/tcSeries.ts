/** Series de temperatura predicha en termocuplas de un escenario (para la gráfica en pantalla y la del reporte). */
import type { ProjectInput, ScenarioResult } from '../../shared/types';
import { ROLE_LABELS, isWaterRole, sensorColor } from '../sensorUi';
import type { ChartLine } from './chartCanvas';

export const SCENARIO_LABEL = { sinEnfriamiento: 'sin enfriamiento', conEnfriamiento: 'con enfriamiento' } as const;

/** null si el escenario no tiene series de sensores. Los sensores de agua solo aparecen con enfriamiento. */
export function buildTcSeries(project: ProjectInput, r: ScenarioResult | undefined): { x: number[]; series: ChartLine[] } | null {
  if (!r || !r.sensorSeries?.length) return null;
  const n = r.series.timeH.length;
  const withWater = r.scenario === 'conEnfriamiento' && project.cooling.enabled;
  const series: ChartLine[] = [];
  project.sensors.forEach((sn, i) => {
    if (!withWater && isWaterRole(sn.role)) return;
    const ss = r.sensorSeries.find((x) => x.sensorId === sn.id);
    if (!ss) return;
    const y: (number | null)[] = ss.temperature.map((v) => (Number.isFinite(v) ? v : null));
    while (y.length < n) y.push(null);
    series.push({ label: `${sn.label} ${ROLE_LABELS[sn.role]}`, color: sensorColor(i), dash: sn.role === 'ambiente' ? [2, 3] : undefined, y: y.slice(0, n) });
  });
  return series.length ? { x: Array.from(r.series.timeH), series } : null;
}
