/**
 * Validación en campo: compara la temperatura teórica (sensorSeries del escenario elegido, interpolada linealmente en el tiempo)
 * con las lecturas medidas de las termocuplas. Funciones puras, sin DOM. Unidades: h, °C.
 *
 * Definiciones (para cada sensor s e instante t_k = k·Δ, Δ = intervalH):
 *   T_teo(t_k)  = interpolación lineal de la serie predicha (NaN si t_k fuera de rango o sin dato);
 *   T_med(t_k)  = lectura del sensor con |t_lectura − t_k| ≤ Δ/2 más cercana (desempate: la más temprana);
 *   e_k         = T_med − T_teo;  cumple si |e_k| ≤ tolerancia.
 *   error medio = Σe/n;  RMSE = √(Σe²/n);  error máx. abs. = max|e|;  % dentro = 100·#{|e| ≤ tol}/n.
 * Referencia: práctica de verificación de modelos térmicos con registros de obra (ACI 207.1R, instrumentación de concreto masivo).
 */
import type { FieldReading, FieldValidationSettings, ProjectInput, ScenarioResult, Sensor } from '../../shared/types';

export interface ValidationRow {
  k: number;
  timeH: number;
  /** 'YYYY-MM-DD HH:mm' o '' si no hay fecha de inicio. */
  dateTime: string;
  theoretical: number; // NaN si no hay dato
  measured: number; // NaN si no hay lectura
  diff: number; // medido − teórico; NaN si falta alguno
  ok: boolean | null; // null si no hay diferencia
}

export interface ValidationStats {
  /** Pares medido/teórico usados. */
  n: number;
  meanError: number;
  rmse: number;
  maxAbsError: number;
  /** % de pares con |e| ≤ tolerancia. */
  withinTolPct: number;
  /** T máx. de las lecturas (°C) y su hora; NaN si no hay lecturas. */
  measuredPeak: number;
  measuredPeakTimeH: number;
  /** T máx. teórica (de la serie completa predicha) y su hora. */
  theoreticalPeak: number;
  theoreticalPeakTimeH: number;
  /** Desfase del pico (h): hora del pico medido − hora del pico teórico (positivo = el medido llega después). */
  peakLagH: number;
}

export interface SensorValidation {
  sensor: Sensor;
  rows: ValidationRow[];
  stats: ValidationStats;
}

export interface ValidationResult {
  scenario: FieldValidationSettings['scenario'];
  intervalH: number;
  toleranceC: number;
  times: number[];
  sensors: SensorValidation[];
  global: Pick<ValidationStats, 'n' | 'meanError' | 'rmse' | 'maxAbsError' | 'withinTolPct'>;
  hasReadings: boolean;
}

const EPS = 1e-9;

/** Instantes de la tabla: 0, Δ, 2Δ, ... ≤ duración (Δ > 0). */
export function validationTimes(durationH: number, intervalH: number): number[] {
  const dt = intervalH > 0 ? intervalH : 1;
  const n = Math.floor(durationH / dt + 1e-9);
  const out: number[] = [];
  for (let k = 0; k <= n; k++) out.push(Math.round(k * dt * 1e6) / 1e6);
  return out;
}

/** Interpolación lineal de y(x) en `t`. NaN si t está fuera de [x0, xn] o alguno de los dos vecinos no es finito. */
export function interpolate(x: number[], y: number[], t: number): number {
  const n = x.length;
  if (n === 0 || t < x[0] - EPS || t > x[n - 1] + EPS) return NaN;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (x[mid] <= t) lo = mid;
    else hi = mid;
  }
  if (n === 1) return y[0];
  const a = y[lo];
  const b = y[hi];
  if (Math.abs(t - x[lo]) < EPS) return Number.isFinite(a) ? a : NaN;
  if (Math.abs(t - x[hi]) < EPS) return Number.isFinite(b) ? b : NaN;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  return a + ((b - a) * (t - x[lo])) / (x[hi] - x[lo]);
}

/** Sensores incluidos: los de `sensorIds` si hay selección; si no, todos los de concreto y el ambiente (+ agua si includeWater). */
export function selectedSensors(sensors: Sensor[], fv: FieldValidationSettings): Sensor[] {
  const isWater = (s: Sensor) => s.role === 'aguaEntrada' || s.role === 'aguaSalida';
  if (fv.sensorIds.length > 0) return sensors.filter((s) => fv.sensorIds.includes(s.id));
  return sensors.filter((s) => (isWater(s) ? fv.includeWater : true));
}

/** Convierte 'YYYY-MM-DDTHH:mm' (o 'YYYY-MM-DD HH:mm') a milisegundos "locales ingenuos" (UTC sobre los campos). NaN si no es válida. */
export function parseLocalDateTime(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})/.exec(s.trim());
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
}

const p2 = (v: number) => String(v).padStart(2, '0');

/** Fecha/hora real de t = timeH h después de `start` ('YYYY-MM-DDTHH:mm'). '' si `start` está vacío o es inválido. */
export function formatDateTime(start: string, timeH: number, style: 'iso' | 'es' = 'iso'): string {
  const base = parseLocalDateTime(start);
  if (!Number.isFinite(base)) return '';
  const d = new Date(base + Math.round(timeH * 3600) * 1000);
  const hm = `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
  return style === 'iso'
    ? `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${hm}`
    : `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${hm}`;
}

/** Lectura más cercana a `t` dentro de ±Δ/2 (desempate: la más temprana); NaN si no hay. `sorted` ordenadas por tiempo. */
export function nearestReading(sorted: FieldReading[], t: number, intervalH: number): number {
  const half = intervalH / 2 + EPS;
  let best = NaN;
  let bd = Infinity;
  for (const r of sorted) {
    if (r.timeH < t - half) continue;
    if (r.timeH > t + half) break;
    const d = Math.abs(r.timeH - t);
    if (d < bd - EPS) {
      bd = d;
      best = r.temperature;
    }
  }
  return best;
}

const NAN_STATS: ValidationStats = {
  n: 0, meanError: NaN, rmse: NaN, maxAbsError: NaN, withinTolPct: NaN,
  measuredPeak: NaN, measuredPeakTimeH: NaN, theoreticalPeak: NaN, theoreticalPeakTimeH: NaN, peakLagH: NaN,
};

/** Estadísticos de una lista de diferencias (medido − teórico). */
export function errorStats(diffs: number[], tol: number): Pick<ValidationStats, 'n' | 'meanError' | 'rmse' | 'maxAbsError' | 'withinTolPct'> {
  const d = diffs.filter((x) => Number.isFinite(x));
  const n = d.length;
  if (n === 0) return { n: 0, meanError: NaN, rmse: NaN, maxAbsError: NaN, withinTolPct: NaN };
  let s = 0, s2 = 0, mx = 0, within = 0;
  for (const e of d) {
    s += e;
    s2 += e * e;
    mx = Math.max(mx, Math.abs(e));
    if (Math.abs(e) <= tol + EPS) within++;
  }
  return { n, meanError: s / n, rmse: Math.sqrt(s2 / n), maxAbsError: mx, withinTolPct: (100 * within) / n };
}

/** Calcula la tabla y los estadísticos de validación para el escenario elegido. `result` puede faltar (todo NaN). */
export function computeValidation(project: ProjectInput, result: ScenarioResult | undefined, fv: FieldValidationSettings): ValidationResult {
  const interval = fv.intervalH > 0 ? fv.intervalH : 1;
  const duration = result ? (result.series.timeH[result.series.timeH.length - 1] ?? project.settings.durationH) : project.settings.durationH;
  const times = validationTimes(duration, interval);
  const sensors = selectedSensors(project.sensors ?? [], fv);
  const byId = new Map<string, FieldReading[]>();
  for (const r of fv.readings) {
    if (!Number.isFinite(r.timeH) || !Number.isFinite(r.temperature)) continue;
    const a = byId.get(r.sensorId) ?? [];
    a.push(r);
    byId.set(r.sensorId, a);
  }
  for (const a of byId.values()) a.sort((x, y) => x.timeH - y.timeH);
  const allDiffs: number[] = [];
  const out: SensorValidation[] = sensors.map((sensor) => {
    const ts = result?.sensorSeries.find((s) => s.sensorId === sensor.id)?.temperature;
    const tx = result ? result.series.timeH : [];
    const readings = byId.get(sensor.id) ?? [];
    const rows: ValidationRow[] = times.map((timeH, k) => {
      const theoretical = ts ? interpolate(tx, ts, timeH) : NaN;
      const measured = nearestReading(readings, timeH, interval);
      const diff = Number.isFinite(theoretical) && Number.isFinite(measured) ? measured - theoretical : NaN;
      return { k, timeH, dateTime: formatDateTime(fv.startDateTime, timeH), theoretical, measured, diff, ok: Number.isFinite(diff) ? Math.abs(diff) <= fv.toleranceC + EPS : null };
    });
    const diffs = rows.map((r) => r.diff);
    allDiffs.push(...diffs);
    const stats: ValidationStats = { ...NAN_STATS, ...errorStats(diffs, fv.toleranceC) };
    // Picos
    if (ts) {
      let tp = -Infinity, ti = NaN;
      ts.forEach((v, i) => { if (Number.isFinite(v) && v > tp) { tp = v; ti = tx[i]; } });
      if (Number.isFinite(ti)) { stats.theoreticalPeak = tp; stats.theoreticalPeakTimeH = ti; }
    }
    let mp = -Infinity, mi = NaN;
    for (const r of rows) if (Number.isFinite(r.measured) && r.measured > mp) { mp = r.measured; mi = r.timeH; }
    if (Number.isFinite(mi)) { stats.measuredPeak = mp; stats.measuredPeakTimeH = mi; }
    if (Number.isFinite(mi) && Number.isFinite(stats.theoreticalPeakTimeH)) stats.peakLagH = mi - stats.theoreticalPeakTimeH;
    return { sensor, rows, stats };
  });
  return {
    scenario: fv.scenario,
    intervalH: interval,
    toleranceC: fv.toleranceC,
    times,
    sensors: out,
    global: errorStats(allDiffs, fv.toleranceC),
    hasReadings: fv.readings.length > 0,
  };
}

/** Une lecturas nuevas con las existentes: una nueva reemplaza a la existente del mismo sensor y tiempo. */
export function mergeReadings(old: FieldReading[], add: FieldReading[]): FieldReading[] {
  const key = (r: FieldReading) => `${r.sensorId}|${Math.round(r.timeH * 1e4)}`;
  const m = new Map<string, FieldReading>();
  for (const r of old) m.set(key(r), r);
  for (const r of add) m.set(key(r), r);
  return [...m.values()].sort((a, b) => (a.sensorId < b.sensorId ? -1 : a.sensorId > b.sensorId ? 1 : a.timeH - b.timeH));
}
