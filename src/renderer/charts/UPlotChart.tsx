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
}

export function UPlotChart({ id, title, xLabel = 'Tiempo (h)', yLabel, y2Label, series, data, yRange, height = 200 }: Props) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const width = Math.max(240, el.clientWidth);
    const opts: uPlot.Options = {
      width,
      height,
      title,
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
        {},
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
  }, [id, title, xLabel, yLabel, y2Label, series, data, yRange, height]);
  return <div ref={host} className="chart" />;
}
