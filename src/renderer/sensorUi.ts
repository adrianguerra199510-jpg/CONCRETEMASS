/** Utilidades de interfaz y reporte para termocuplas (docs/ARQUITECTURA.md §3.8 y §4.1). Sin dependencias de DOM. */
import type { BBox, ConcreteBody, ScenarioResult, Sensor, SensorRole } from '../shared/types';

export const ROLE_LABELS: Record<SensorRole, string> = {
  nucleo: 'Núcleo',
  superficieSuperior: 'Superficie superior',
  superficieLateral: 'Superficie lateral',
  fondo: 'Fondo',
  esquina: 'Esquina',
  ambiente: 'Ambiente',
  aguaEntrada: 'Agua de entrada',
  aguaSalida: 'Agua de salida',
};

export const ROLE_ORDER: SensorRole[] = [
  'nucleo',
  'superficieSuperior',
  'superficieLateral',
  'fondo',
  'esquina',
  'ambiente',
  'aguaEntrada',
  'aguaSalida',
];

export const ROLE_COLORS: Record<SensorRole, string> = {
  nucleo: '#d62828',
  superficieSuperior: '#f77f00',
  superficieLateral: '#d4a017',
  fondo: '#7b3fb0',
  esquina: '#e0338c',
  ambiente: '#2e9e44',
  aguaEntrada: '#1565d8',
  aguaSalida: '#00a3a3',
};

export const isWaterRole = (r: SensorRole): boolean => r === 'aguaEntrada' || r === 'aguaSalida';

/** Paleta categórica para las gráficas (un color por sensor, según su índice en la lista). */
const PALETTE = [
  '#d62728', '#1f77b4', '#2ca02c', '#ff7f0e', '#9467bd', '#8c564b', '#e377c2', '#17becf',
  '#bcbd22', '#393b79', '#843c39', '#637939', '#7b4173', '#3182bd', '#e6550d', '#31a354',
];
export const sensorColor = (index: number): string => PALETTE[index % PALETTE.length];

/** Caja envolvente de los cuerpos de concreto seleccionados (null si no hay). */
export function concreteBBox(bodies: ConcreteBody[]): BBox | null {
  const sel = bodies.filter((b) => b.selected);
  if (!sel.length) return null;
  const mn: [number, number, number] = [Infinity, Infinity, Infinity];
  const mx: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const b of sel)
    for (let i = 0; i < 3; i++) {
      mn[i] = Math.min(mn[i], b.bbox.min[i]);
      mx[i] = Math.max(mx[i], b.bbox.max[i]);
    }
  return { min: mn, max: mx };
}

/** T máxima predicha (°C) y hora (h) de un sensor en un resultado; null si no hay datos finitos. */
export function sensorPeak(r: ScenarioResult | undefined, sensorId: string): { T: number; timeH: number } | null {
  const s = r?.sensorSeries?.find((x) => x.sensorId === sensorId);
  if (!r || !s) return null;
  let best: { T: number; timeH: number } | null = null;
  for (let i = 0; i < s.temperature.length; i++) {
    const v = s.temperature[i];
    if (Number.isFinite(v) && (!best || v > best.T)) best = { T: v, timeH: r.series.timeH[i] ?? NaN };
  }
  return best;
}

/** T predicha de un sensor en el instante (h) más cercano de la serie; null si no hay dato. */
export function sensorTempAt(r: ScenarioResult | null | undefined, sensorId: string, timeH: number): number | null {
  const s = r?.sensorSeries?.find((x) => x.sensorId === sensorId);
  if (!r || !s || !r.series.timeH.length) return null;
  let bi = 0;
  for (let i = 1; i < r.series.timeH.length; i++)
    if (Math.abs(r.series.timeH[i] - timeH) < Math.abs(r.series.timeH[bi] - timeH)) bi = i;
  const v = s.temperature[bi];
  return Number.isFinite(v) ? v : null;
}

export const totalThermocouples = (sensors: Sensor[]): number => sensors.reduce((a, s) => a + s.redundancy, 0);
