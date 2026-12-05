/**
 * Gráficas del reporte dibujadas en canvas 2D: título arriba, ejes con rejilla y rótulos, series y leyenda debajo.
 * `drawLineChart` es independiente de uPlot y recibe series; `composeChartImage` completa el PNG de una gráfica uPlot
 * (cuyo título y leyenda son DOM y no salen en el canvas) con título y leyenda dibujados.
 */

export interface ChartLine {
  label: string;
  color: string;
  dash?: number[];
  /** Valores y (null/NaN = hueco), mismo largo que x. */
  y: (number | null)[];
  /** x propio de la serie (si difiere del de la gráfica). */
  x?: number[];
  /** Dibuja círculos en lugar de línea (valores medidos). */
  points?: boolean;
}

export interface LineChartSpec {
  title: string;
  xLabel: string;
  yLabel: string;
  x: number[];
  series: ChartLine[];
  width?: number;
  height?: number;
  /** Líneas verticales punteadas (colocación de etapas), t en unidades de x. */
  marks?: { t: number; label: string }[];
}

/** Marcas "agradables" (paso 1, 2, 5 × 10^n) para el intervalo [lo, hi]. */
export function niceTicks(lo: number, hi: number, target = 6): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step + 0);
  return out;
}

const fmtTick = (v: number) => String(Number(v.toPrecision(6)));

/** Reparte etiquetas en filas de ancho máximo `maxW` (anchos ya medidos); devuelve el índice de fila de cada una. */
export function layoutLegendRows(widths: number[], maxW: number): number[] {
  const rows: number[] = [];
  let row = 0;
  let x = 0;
  for (const w of widths) {
    if (x > 0 && x + w > maxW) { row++; x = 0; }
    rows.push(row);
    x += w;
  }
  return rows;
}

interface LegendItem { label: string; color: string; dash?: number[] }

/** Dibuja la leyenda (cuadro de color + nombre) desde y0; devuelve la altura usada. `measureOnly` no dibuja. */
function drawLegend(g: CanvasRenderingContext2D, items: LegendItem[], x0: number, y0: number, maxW: number, s: number, measureOnly: boolean): number {
  const font = `${12 * s}px system-ui, Arial, sans-serif`;
  g.font = font;
  const box = 12 * s;
  const gap = 16 * s;
  const widths = items.map((it) => box + 6 * s + g.measureText(it.label).width + gap);
  const rows = layoutLegendRows(widths, maxW);
  const lineH = 18 * s;
  if (!measureOnly) {
    const xs: number[] = [];
    let cur = 0, lastRow = 0;
    items.forEach((_, i) => { if (rows[i] !== lastRow) { cur = 0; lastRow = rows[i]; } xs.push(cur); cur += widths[i]; });
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    items.forEach((it, i) => {
      const x = x0 + xs[i];
      const y = y0 + rows[i] * lineH + lineH / 2;
      g.fillStyle = it.color;
      g.fillRect(x, y - box / 2, box, box);
      g.strokeStyle = '#555';
      g.lineWidth = 1;
      g.strokeRect(x, y - box / 2, box, box);
      g.fillStyle = '#1b2733';
      g.font = font;
      g.fillText(it.label, x + box + 6 * s, y);
    });
  }
  return ((rows.length ? rows[rows.length - 1] : -1) + 1) * lineH;
}

/** Gráfica de líneas completa en un canvas nuevo (fondo blanco). */
export function drawLineChart(spec: LineChartSpec): HTMLCanvasElement {
  const W = spec.width ?? 1000;
  const plotH = (spec.height ?? 420) - 0;
  const cv = document.createElement('canvas');
  cv.width = W;
  const probe = cv.getContext('2d')!;
  const legendH = drawLegend(probe, spec.series, 0, 0, W - 40, 1, true) + 14;
  const titleH = 40;
  cv.height = titleH + plotH + legendH;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, cv.width, cv.height);
  g.fillStyle = '#1b2733';
  g.font = 'bold 18px system-ui, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(spec.title, W / 2, titleH / 2 + 2);

  const L = 70, R = 20, T = titleH + 6, B = 52;
  const px = L, py = T, pw = W - L - R, ph = plotH - 6 - B;
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (const v of spec.x) if (Number.isFinite(v)) { xmin = Math.min(xmin, v); xmax = Math.max(xmax, v); }
  for (const s of spec.series) for (const v of s.y) if (v !== null && Number.isFinite(v)) { ymin = Math.min(ymin, v); ymax = Math.max(ymax, v); }
  for (const s of spec.series) if (s.x) for (const v of s.x) if (Number.isFinite(v)) { xmin = Math.min(xmin, v); xmax = Math.max(xmax, v); }
  if (!Number.isFinite(xmin)) { xmin = 0; xmax = 1; }
  if (!Number.isFinite(ymin)) { ymin = 0; ymax = 1; }
  if (ymax === ymin) { ymax += 1; ymin -= 1; }
  const padY = (ymax - ymin) * 0.05;
  ymin -= padY; ymax += padY;
  const sx = (v: number) => px + ((v - xmin) / (xmax - xmin || 1)) * pw;
  const sy = (v: number) => py + ph - ((v - ymin) / (ymax - ymin)) * ph;

  g.font = '12px system-ui, Arial, sans-serif';
  g.lineWidth = 1;
  g.strokeStyle = '#d9dee3';
  g.fillStyle = '#333';
  g.textAlign = 'right';
  g.textBaseline = 'middle';
  for (const v of niceTicks(ymin, ymax)) {
    const y = sy(v);
    g.beginPath(); g.moveTo(px, y); g.lineTo(px + pw, y); g.stroke();
    g.fillText(fmtTick(v), px - 6, y);
  }
  g.textAlign = 'center';
  g.textBaseline = 'top';
  for (const v of niceTicks(xmin, xmax)) {
    const x = sx(v);
    g.beginPath(); g.moveTo(x, py); g.lineTo(x, py + ph); g.stroke();
    g.fillText(fmtTick(v), x, py + ph + 6);
  }
  g.strokeStyle = '#333';
  g.strokeRect(px, py, pw, ph);
  // Rótulos de ejes
  g.fillStyle = '#1b2733';
  g.font = 'bold 13px system-ui, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'bottom';
  g.fillText(spec.xLabel, px + pw / 2, T + plotH - 6 - 2);
  g.save();
  g.translate(16, py + ph / 2);
  g.rotate(-Math.PI / 2);
  g.textBaseline = 'top';
  g.fillText(spec.yLabel, 0, -4);
  g.restore();
  // Series
  g.save();
  g.beginPath(); g.rect(px, py, pw, ph); g.clip();
  g.lineWidth = 2;
  g.lineJoin = 'round';
  for (const s of spec.series) {
    g.strokeStyle = s.color;
    g.setLineDash(s.dash ?? []);
    const xs = s.x ?? spec.x;
    if (s.points) {
      g.setLineDash([]);
      g.fillStyle = s.color;
      g.strokeStyle = '#ffffff';
      g.lineWidth = 1.2;
      for (let i = 0; i < xs.length; i++) {
        const v = s.y[i];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        g.beginPath(); g.arc(sx(xs[i]), sy(v), 4, 0, 2 * Math.PI); g.fill(); g.stroke();
      }
      g.lineWidth = 2;
      continue;
    }
    g.beginPath();
    let pen = false;
    for (let i = 0; i < xs.length; i++) {
      const v = s.y[i];
      if (v === null || v === undefined || !Number.isFinite(v)) { pen = false; continue; }
      if (pen) g.lineTo(sx(xs[i]), sy(v)); else g.moveTo(sx(xs[i]), sy(v));
      pen = true;
    }
    g.stroke();
  }
  // Colocación de etapas: líneas verticales punteadas con rótulo
  if (spec.marks?.length) {
    g.strokeStyle = '#8a4b00';
    g.fillStyle = '#8a4b00';
    g.lineWidth = 1.2;
    g.setLineDash([5, 4]);
    g.font = '11px system-ui, Arial, sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'top';
    for (const m of spec.marks) {
      if (!(m.t >= xmin && m.t <= xmax)) continue;
      const x = sx(m.t);
      g.beginPath(); g.moveTo(x, py); g.lineTo(x, py + ph); g.stroke();
      g.fillText(`${m.label} · ${Math.round(m.t * 10) / 10} h`, x + 3, py + 3);
    }
  }
  g.restore();
  drawLegend(g, spec.series, 20, T + plotH + 4, W - 40, 1, false);
  return cv;
}

/** Completa el canvas de una gráfica uPlot (sin título ni leyenda) con título arriba y leyenda debajo (los rótulos de ejes ya vienen dibujados por uPlot en su canvas). */
export function composeChartImage(src: HTMLCanvasElement, cssWidth: number, title: string, xLabel: string, yLabel: string, items: LegendItem[]): HTMLCanvasElement {
  const s = cssWidth > 0 ? src.width / cssWidth : 1;
  const out = document.createElement('canvas');
  out.width = src.width;
  const g0 = out.getContext('2d')!;
  const titleH = 34 * s;
  const legendH = drawLegend(g0, items, 0, 0, src.width - 20 * s, s, true);
  const axesH = 0; // uPlot ya dibuja los rótulos de ejes dentro del canvas
  out.height = Math.ceil(titleH + src.height + legendH + axesH + 8 * s);
  const g = out.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, out.width, out.height);
  g.fillStyle = '#1b2733';
  g.font = `bold ${16 * s}px system-ui, Arial, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(title, out.width / 2, titleH / 2);
  g.drawImage(src, 0, titleH);
  let y = titleH + src.height + 4 * s;
  y += axesH;
  drawLegend(g, items, 10 * s, y, out.width - 20 * s, s, false);
  return out;
}
