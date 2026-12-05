/**
 * Utilidades del optimizador para la UI y el reporte (docs/ARQUITECTURA.md §3.10, §4.2). Sin dependencias de DOM.
 * `applyCandidateToProject` replica la regla "Aplicar un candidato" de §3.10 sobre el proyecto de la UI.
 */
import { circuitVariants } from '../core/circuitVariants';
import type { OptimizerCandidate, OptimizerSettings, ProjectInput } from '../shared/types';

/** Número de candidatos = producto de las longitudes de las listas (§3.10). */
export function countCandidates(o: OptimizerSettings): number {
  return (
    o.spacings.length *
    o.flows.length *
    o.inletTemperatures.length *
    o.circuitModes.length *
    circuitVariants(o).length *
    o.insulationOptions.length *
    o.placementTemperatures.length
  );
}

/** Workers del pool: clamp(hardwareConcurrency − 1, 1, 6) (§3.10). */
export function poolWorkers(hardwareConcurrency?: number): number {
  const hc = hardwareConcurrency ?? (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 2) ?? 2;
  return Math.min(6, Math.max(1, Math.floor(hc) - 1));
}

/** Tiempo estimado (s) ≈ corridas × 1.5 s / workers (estimación de §4.2). */
export function estimateSeconds(runs: number, workers: number): number {
  return (runs * 1.5) / Math.max(1, workers);
}

export function fmtDuration(s: number): string {
  if (!Number.isFinite(s)) return '—';
  if (s < 90) return `${Math.max(1, Math.round(s))} s`;
  const m = s / 60;
  return m < 90 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`;
}

/**
 * Aplica un candidato al proyecto (§3.10): spacing/layerSpacing/flow/inlet/circuitMode en cooling, cooling.enabled = true,
 * insulationR sumado a las caras 'encofrado'/'expuesta' (insulationRemovalH = Infinity si R > 0) y la T de colocación al proyecto
 * y a las etapas con el mismo desplazamiento respecto a la T base.
 */
export function applyCandidateToProject(p: ProjectInput, c: OptimizerCandidate): ProjectInput {
  const dT = c.placementTemperature - p.placementTemperature; // °C
  return {
    ...p,
    placementTemperature: c.placementTemperature,
    cooling: {
      ...p.cooling,
      enabled: true,
      flowLpm: c.flowLpm,
      inletTemperature: c.inletTemperature,
      layout: { ...p.cooling.layout, spacing: c.spacing, layerSpacing: c.spacing, circuitMode: c.circuitMode, circuitsPerLayer: c.circuitsPerLayer ?? 1, alternateFlow: c.alternateFlow ?? 'none' },
    },
    faces: p.faces.map((f) =>
      c.insulationR > 0 && (f.kind === 'encofrado' || f.kind === 'expuesta')
        ? { ...f, insulationR: f.insulationR + c.insulationR, insulationRemovalH: Infinity }
        : f,
    ),
    stages: {
      ...p.stages,
      stages: p.stages.stages.map((s) => ({ ...s, placementTemperature: s.placementTemperature + dT })),
    },
  };
}

export type SortKey =
  | 'pass' | 'spacing' | 'flowLpm' | 'inletTemperature' | 'circuitMode' | 'insulationR' | 'placementTemperature'
  | 'pipeLength' | 'Tmax' | 'dTmax' | 'IcrMin' | 'cost' | 'governing';

/** Orden de la tabla: por la columna indicada (los booleanos: cumple primero en ascendente). */
export function sortCandidates(list: OptimizerCandidate[], key: SortKey, asc: boolean): OptimizerCandidate[] {
  const val = (c: OptimizerCandidate): number | string => (key === 'pass' ? (c.pass ? 0 : 1) : (c[key] as number | string));
  const out = [...list].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    const r = typeof x === 'string' ? x.localeCompare(y as string) : (x as number) - (y as number);
    return r !== 0 ? r : a.cost - b.cost;
  });
  return asc ? out : out.reverse();
}

export const GOVERNING_LABELS: Record<OptimizerCandidate['governing'], string> = {
  maxTemperature: 'T máx.',
  maxDifferential: 'ΔT',
  crackIndex: 'I_cr',
};
export const MODE_LABELS: Record<OptimizerCandidate['circuitMode'], string> = { perLayer: 'Por capa', series: 'Serie' };

/** Descripción corta de un candidato. */
export function describeCandidate(c: OptimizerCandidate): string {
  return `s = ${c.spacing} m · Q = ${c.flowLpm} L/min · T_ent = ${c.inletTemperature} °C · ${MODE_LABELS[c.circuitMode]}${c.circuitsPerLayer && c.circuitsPerLayer > 1 ? ` ×${c.circuitsPerLayer}${c.alternateFlow === 'circuits' ? ' (contraflujo)' : ''}` : ''} · R_aisl = ${c.insulationR} · T_col = ${c.placementTemperature} °C`;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Dispersión (SVG) longitud de tubería vs T máx: verde = cumple, rojo = no cumple, estrella = mejor diseño,
 * línea punteada = límite de T máx.
 */
export function buildScatterSvg(
  candidates: OptimizerCandidate[],
  best: OptimizerCandidate | null,
  limitT: number,
  width = 420,
  height = 250,
): string {
  const ML = 50, MR = 12, MT = 26, MB = 40;
  const pw = width - ML - MR;
  const ph = height - MT - MB;
  const xs = candidates.map((c) => c.pipeLength);
  const ys = candidates.map((c) => c.Tmax);
  if (!xs.length) return '';
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys, limitT), y1 = Math.max(...ys, limitT);
  if (x1 - x0 < 1e-9) { x0 -= 1; x1 += 1; }
  if (y1 - y0 < 1e-9) { y0 -= 1; y1 += 1; }
  const px = (x1 - x0) * 0.05, py = (y1 - y0) * 0.08;
  x0 -= px; x1 += px; y0 -= py; y1 += py;
  const X = (v: number) => ML + ((v - x0) / (x1 - x0)) * pw;
  const Y = (v: number) => MT + ph - ((v - y0) / (y1 - y0)) * ph;
  const star = (cx: number, cy: number, r: number) =>
    Array.from({ length: 10 }, (_, i) => {
      const rr = i % 2 === 0 ? r : r * 0.45;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      return `${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`;
    }).join(' ');
  const ticks = (lo: number, hi: number, n: number) => {
    const raw = (hi - lo) / n;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / mag;
    const step = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag;
    const out: number[] = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(Number(v.toPrecision(6)));
    return out;
  };
  const o: string[] = [];
  o.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Dispersión longitud de tubería vs T máx" font-family="Segoe UI, Arial, sans-serif">`);
  o.push(`<rect width="${width}" height="${height}" fill="#fff" stroke="#c3ccd5"/>`);
  o.push(`<text x="${ML}" y="16" font-size="12" font-weight="700" fill="#1f3a5f">Tubería vs T máx.</text>`);
  for (const t of ticks(y0, y1, 5)) o.push(`<line x1="${ML}" x2="${ML + pw}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}" stroke="#e1e6eb"/><text x="${ML - 5}" y="${(Y(t) + 3.5).toFixed(1)}" font-size="10" text-anchor="end" fill="#333">${t}</text>`);
  for (const t of ticks(x0, x1, 6)) o.push(`<line y1="${MT}" y2="${MT + ph}" x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" stroke="#e1e6eb"/><text x="${X(t).toFixed(1)}" y="${MT + ph + 14}" font-size="10" text-anchor="middle" fill="#333">${t}</text>`);
  o.push(`<rect x="${ML}" y="${MT}" width="${pw}" height="${ph}" fill="none" stroke="#333"/>`);
  o.push(`<line x1="${ML}" x2="${ML + pw}" y1="${Y(limitT).toFixed(1)}" y2="${Y(limitT).toFixed(1)}" stroke="#888" stroke-dasharray="6 4"/><text x="${ML + pw - 3}" y="${(Y(limitT) - 3).toFixed(1)}" font-size="9.5" text-anchor="end" fill="#666">límite ${limitT} °C</text>`);
  for (const c of candidates) {
    const col = c.pass ? '#1a7f37' : '#b42318';
    o.push(`<circle cx="${X(c.pipeLength).toFixed(1)}" cy="${Y(c.Tmax).toFixed(1)}" r="${c.verified ? 4.2 : 3}" fill="${col}" fill-opacity="${c.verified ? 0.95 : 0.55}" stroke="#fff" stroke-width="0.6"><title>${esc(describeCandidate(c))} — L = ${c.pipeLength.toFixed(0)} m, T máx = ${c.Tmax.toFixed(1)} °C, costo ${c.cost.toFixed(0)}</title></circle>`);
  }
  const starAt: [number, number] | null = best ? [X(best.pipeLength), Y(best.Tmax)] : null;
  if (starAt) o.push(`<polygon points="${star(starAt[0], starAt[1], 9)}" fill="#f2b705" stroke="#6b4e00" stroke-width="1.2"/>`);
  o.push(`<text x="${ML + pw / 2}" y="${height - 6}" font-size="11" text-anchor="middle" fill="#1b2733">Longitud total de tubería (m)</text>`);
  o.push(`<text transform="translate(12 ${MT + ph / 2}) rotate(-90)" font-size="11" text-anchor="middle" fill="#1b2733">T máx. (°C)</text>`);
  // Leyenda
  o.push(`<g font-size="10" fill="#333"><circle cx="${ML + pw - 185}" cy="${MT - 8}" r="4" fill="#1a7f37"/><text x="${ML + pw - 178}" y="${MT - 4.5}">cumple</text><circle cx="${ML + pw - 128}" cy="${MT - 8}" r="4" fill="#b42318"/><text x="${ML + pw - 121}" y="${MT - 4.5}">no cumple</text><polygon points="${star(ML + pw - 56, MT - 8, 6)}" fill="#f2b705" stroke="#6b4e00"/><text x="${ML + pw - 47}" y="${MT - 4.5}">elegido</text></g>`);
  o.push('</svg>');
  return o.join('');
}
