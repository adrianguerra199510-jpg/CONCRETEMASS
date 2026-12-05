import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { composeChartImage } from '../report/chartCanvas';

/** Registro de gráficas vivas, para exportarlas como PNG al reporte. */
interface Entry { u: uPlot; title: string; xLabel: string; yLabel: string; y2Label?: string; series: ChartSeries[]; cssWidth: () => number }
const registry = new Map<string, Entry>();

/**
 * PNG (dataURL) con fondo blanco de cada gráfica visible. El canvas de uPlot no incluye título ni leyenda (son DOM):
 * se compone una imagen nueva con título arriba y leyenda (color + nombre de cada serie visible) y rótulos de ejes debajo.
 */
export function exportChartImages(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, e] of registry) {
    const items = e.series.filter((_, i) => e.u.series[i + 1]?.show !== false).map((x) => ({ label: x.label, color: x.color, dash: x.dash }));
    const axes = e.y2Label ? `${e.yLabel} / ${e.y2Label}` : e.yLabel;
    out[id] = composeChartImage(e.u.ctx.canvas, e.cssWidth(), e.title, e.xLabel, axes, items).toDataURL('image/png');
  }
  return out;
}

export interface ChartSeries {
  label: string;
  color: string;
  dash?: number[];
  scale?: string;
}

/** Línea vertical punteada de colocación de una etapa (t en h). */
export interface TimeMark {
  t: number;
  label: string;
}

/** Plugin uPlot (hook draw): líneas verticales punteadas con la hora de colocación de cada etapa. */
export function stageMarksPlugin(marks: TimeMark[]): uPlot.Plugin {
  return {
    hooks: {
      draw: (u: uPlot) => {
        const ctx = u.ctx;
        const { left, top, width, height } = u.bbox;
        const k = window.devicePixelRatio || 1;
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, width, height);
        ctx.clip();
        ctx.strokeStyle = '#8a4b00';
        ctx.fillStyle = '#8a4b00';
        ctx.lineWidth = Math.max(1, k);
        ctx.setLineDash([4 * k, 4 * k]);
        ctx.font = `${10 * k}px system-ui, Arial, sans-serif`;
        ctx.textBaseline = 'top';
        for (const m of marks) {
          const x = u.valToPos(m.t, 'x', true);
          if (!(x >= left && x <= left + width)) continue;
          ctx.beginPath();
          ctx.moveTo(x, top);
          ctx.lineTo(x, top + height);
          ctx.stroke();
          ctx.fillText(`${m.label} · ${Math.round(m.t * 10) / 10} h`, x + 3 * k, top + 3 * k);
        }
        ctx.restore();
      },
    },
  };
}

interface Props {
  id: string;
  title: string;
  xLabel?: string;
  yLabel: string;
  y2Label?: string;
  series: ChartSeries[];
  /** data[0] = tiempo (h); data[i] = serie i-1 (null = hueco). */
  data: (number | null)[][];
  yRange?: [number, number];
  height?: number;
  /** Colocación de etapas (líneas verticales punteadas). */
  marks?: TimeMark[];
}

export function UPlotChart({ id, title, xLabel = 'Tiempo (h)', yLabel, y2Label, series, data, yRange, height = 200, marks }: Props) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const width = Math.max(240, el.clientWidth);
    const opts: uPlot.Options = {
      width,
      height,
      title,
      plugins: marks && marks.length ? [stageMarksPlugin(marks)] : [],
      legend: { show: true },
      cursor: { drag: { x: false, y: false } },
      scales: {
        x: { time: false },
        y: yRange ? { range: () => yRange } : {},
      },
      axes: [
        { label: xLabel, stroke: '#333' },
        { label: yLabel, scale: 'y', stroke: '#333', size: 55 },
        ...(y2Label ? [{ label: y2Label, scale: 'y2', side: 1, stroke: '#333', grid: { show: false } } as uPlot.Axis] : []),
      ],
      series: [
        { label: 't (h)' },
        ...series.map((s) => ({
          label: s.label,
          stroke: s.color,
          width: 2,
          dash: s.dash,
          scale: s.scale ?? 'y',
          spanGaps: false,
        })),
      ],
    };
    if (y2Label) (opts.scales as Record<string, uPlot.Scale>).y2 = {};
    const u = new uPlot(opts, data as uPlot.AlignedData, el);
    registry.set(id, { u, title, xLabel, yLabel, y2Label, series, cssWidth: () => u.width });
    const ro = new ResizeObserver(() => u.setSize({ width: Math.max(240, el.clientWidth), height }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (registry.get(id)?.u === u) registry.delete(id);
      u.destroy();
    };
  }, [id, title, xLabel, yLabel, y2Label, series, data, yRange, height, marks]);
  return <div ref={host} className="chart" />;
}
