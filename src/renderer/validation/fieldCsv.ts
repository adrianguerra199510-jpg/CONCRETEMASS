/**
 * CSV de validación en campo: plantilla (teórico lleno, medido vacío) e importación de mediciones.
 * Formatos de importación: plantilla llena, largo (sensor;hora;temperatura) y ancho (hora;TC-01;TC-02…).
 * Detecta separador (; , tab) y decimal (, .). Sin DOM.
 */
import type { FieldReading, FieldValidationSettings, ProjectInput, ScenarioResult } from '../../shared/types';
import { computeValidation, formatDateTime, parseLocalDateTime } from './fieldValidation';

export interface CsvOptions {
  /** Separador de campos; por defecto ';'. */
  delimiter: ';' | ',' | '\t';
  /** Separador decimal; por defecto ','. Si coincide con el delimitador se usa '.'. */
  decimal: ',' | '.';
}

export const DEFAULT_CSV_OPTIONS: CsvOptions = { delimiter: ';', decimal: ',' };
const BOM = '﻿';

const fmtNum = (v: number, decimals: number, dec: string) => (Number.isFinite(v) ? v.toFixed(decimals).replace('.', dec) : '');
const fmtHour = (h: number, dec: string) => String(Number(h.toFixed(4))).replace('.', dec);

/** Decimal efectivo: con delimitador ',' el decimal es '.'. */
export function effectiveDecimal(o: CsvOptions): ',' | '.' {
  return o.delimiter === ',' ? '.' : o.decimal;
}

function quote(s: string, delimiter: string): string {
  return s.includes(delimiter) || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Plantilla CSV (UTF-8 con BOM) con las columnas teórico llenas y medido vacías, una fila por instante del intervalo. */
export function buildTemplateCsv(project: ProjectInput, result: ScenarioResult | undefined, fv: FieldValidationSettings, opts: CsvOptions = DEFAULT_CSV_OPTIONS): string {
  const dec = effectiveDecimal(opts);
  const d = opts.delimiter;
  const val = computeValidation(project, result, { ...fv, readings: [] });
  const head = ['Fecha/hora', 'Hora (h)'];
  for (const s of val.sensors) head.push(`${s.sensor.label} teórico (°C)`, `${s.sensor.label} medido (°C)`);
  const lines = [head.map((h) => quote(h, d)).join(d)];
  val.times.forEach((t, k) => {
    const cells = [formatDateTime(fv.startDateTime, t), fmtHour(t, dec)];
    for (const s of val.sensors) cells.push(fmtNum(s.rows[k].theoretical, 2, dec), '');
    lines.push(cells.map((c) => quote(c, d)).join(d));
  });
  return BOM + lines.join('\r\n') + '\r\n';
}

/** Divide el texto en filas/celdas respetando comillas dobles. */
export function splitCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === delimiter) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

/** Separador con más apariciones en la primera línea no vacía (prefiere ';' y tab sobre ','). */
export function detectDelimiter(text: string): ';' | ',' | '\t' {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  const count = (ch: string) => first.split(ch).length - 1;
  const semi = count(';'), tab = count('\t'), comma = count(',');
  if (semi > 0 && semi >= tab) return ';';
  if (tab > 0) return '\t';
  return comma > 0 ? ',' : ';';
}

/** Decimal: ',' si predominan números "12,5"; si no '.'. Con delimitador ',' siempre '.'. */
export function detectDecimal(rows: string[][], delimiter: string): ',' | '.' {
  if (delimiter === ',') return '.';
  let comma = 0, dot = 0;
  for (const r of rows.slice(1)) for (const c of r) {
    const t = c.trim();
    if (/^-?\d+,\d+$/.test(t)) comma++;
    else if (/^-?\d+\.\d+$/.test(t)) dot++;
  }
  return comma > dot ? ',' : '.';
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^﻿/, '').trim().toLowerCase();
const key = (s: string) => norm(s).replace(/[\s_]+/g, '');

export interface ImportResult {
  readings: FieldReading[];
  format: 'plantilla' | 'largo' | 'ancho' | 'desconocido';
  delimiter: string;
  decimal: string;
  /** Filas de datos leídas. */
  rows: number;
  warnings: string[];
}

/** Interpreta un CSV de mediciones. `sensors`: termocuplas del proyecto (se reconocen por etiqueta 'TC-01' o id). */
export function parseMeasurementsCsv(text: string, sensors: { id: string; label: string }[], fv: Pick<FieldValidationSettings, 'startDateTime'>): ImportResult {
  const body = text.replace(/^﻿/, '');
  const delimiter = detectDelimiter(body);
  const rows = splitCsv(body, delimiter);
  const warnings: string[] = [];
  const fail = (msg: string): ImportResult => ({ readings: [], format: 'desconocido', delimiter, decimal: ',', rows: 0, warnings: [msg, ...warnings] });
  if (rows.length < 2) return fail('El archivo no tiene filas de datos.');
  const decimal = detectDecimal(rows, delimiter);
  const toNum = (s: string): number => {
    const t = s.trim().replace(/\s/g, '');
    if (t === '') return NaN;
    return Number(decimal === ',' ? t.replace(',', '.') : t);
  };
  const header = rows[0].map((h) => h.trim());
  const nh = header.map(norm);
  const byLabel = new Map<string, string>();
  for (const s of sensors) { byLabel.set(key(s.label), s.id); byLabel.set(key(s.id), s.id); }
  const timeCol = nh.findIndex((h) => /^(hora|tiempo|time|hour|t)\s*(\(h\)|\(horas\))?$/.test(h) || /^hora\s*\(h\)/.test(h));
  const dateCol = nh.findIndex((h) => /^fecha/.test(h));
  const start = parseLocalDateTime(fv.startDateTime);
  const unknown = new Set<string>();
  const readings: FieldReading[] = [];
  let bad = 0;
  let noTime = 0;

  const timeOf = (r: string[]): number => {
    if (timeCol >= 0) {
      const v = toNum(r[timeCol] ?? '');
      if (Number.isFinite(v)) return v;
    }
    if (dateCol >= 0 && Number.isFinite(start)) {
      const raw = (r[dateCol] ?? '').trim();
      let ms = parseLocalDateTime(raw);
      if (!Number.isFinite(ms)) {
        const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{1,2}):(\d{2})/.exec(raw);
        if (m) ms = Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]);
      }
      if (Number.isFinite(ms)) return (ms - start) / 3600000;
    }
    return NaN;
  };
  const push = (sensorId: string, t: number, cell: string) => {
    if (cell.trim() === '') return;
    const v = toNum(cell);
    if (!Number.isFinite(v)) { bad++; return; }
    readings.push({ sensorId, timeH: Math.round(t * 1e4) / 1e4, temperature: v });
  };

  const measCols: { col: number; id: string }[] = [];
  nh.forEach((h, col) => {
    const m = /^(.+?)\s+medid[oa]\b/.exec(h);
    if (!m) return;
    const id = byLabel.get(key(m[1]));
    if (id) measCols.push({ col, id });
    else unknown.add(header[col]);
  });
  const sensorCol = nh.findIndex((h) => /^(sensor|termocupla|tc|canal)$/.test(h));
  const tempCol = nh.findIndex((h) => /^(temp|temperatura|t\s*\(\s*°?c\s*\))/.test(h) && !/teorico/.test(h));

  let format: ImportResult['format'] = 'desconocido';
  if (measCols.length > 0) {
    format = 'plantilla';
    for (const r of rows.slice(1)) {
      const t = timeOf(r);
      if (!Number.isFinite(t)) { if (measCols.some((m) => (r[m.col] ?? '').trim() !== '')) noTime++; continue; }
      for (const m of measCols) push(m.id, t, r[m.col] ?? '');
    }
  } else if (sensorCol >= 0 && tempCol >= 0 && (timeCol >= 0 || dateCol >= 0)) {
    format = 'largo';
    for (const r of rows.slice(1)) {
      const lab = (r[sensorCol] ?? '').trim();
      const id = byLabel.get(key(lab));
      if (!id) { if (lab) unknown.add(lab); continue; }
      const t = timeOf(r);
      if (!Number.isFinite(t)) { noTime++; continue; }
      push(id, t, r[tempCol] ?? '');
    }
  } else {
    const cols: { col: number; id: string }[] = [];
    header.forEach((h, col) => {
      if (col === timeCol || col === dateCol) return;
      const id = byLabel.get(key(h));
      if (id) cols.push({ col, id });
      else if (h) unknown.add(h);
    });
    if (cols.length > 0 && (timeCol >= 0 || dateCol >= 0)) {
      format = 'ancho';
      for (const r of rows.slice(1)) {
        const t = timeOf(r);
        if (!Number.isFinite(t)) { if (cols.some((c) => (r[c.col] ?? '').trim() !== '')) noTime++; continue; }
        for (const c of cols) push(c.id, t, r[c.col] ?? '');
      }
    }
  }
  if (format === 'desconocido') warnings.push('No se reconoció el formato: use la plantilla, el formato largo (sensor;hora;temperatura) o el ancho (hora;TC-01;TC-02…).');
  if (unknown.size) warnings.push(`Columnas o sensores no reconocidos (ignorados): ${[...unknown].join(', ')}.`);
  if (bad) warnings.push(`${bad} valor(es) no numérico(s) ignorado(s).`);
  if (noTime) warnings.push(`${noTime} fila(s) sin hora válida ignoradas (use 'Hora (h)' o una fecha con la fecha de inicio definida).`);
  return { readings, format, delimiter, decimal, rows: rows.length - 1, warnings };
}

/** Resumen por sensor de las lecturas importadas: [{ label, n, minT, maxT, t0, t1 }]. */
export function summarizeReadings(readings: FieldReading[], sensors: { id: string; label: string }[]) {
  return sensors
    .map((s) => {
      const r = readings.filter((x) => x.sensorId === s.id);
      if (!r.length) return null;
      const T = r.map((x) => x.temperature);
      const H = r.map((x) => x.timeH);
      return { label: s.label, n: r.length, minT: Math.min(...T), maxT: Math.max(...T), t0: Math.min(...H), t1: Math.max(...H) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}
