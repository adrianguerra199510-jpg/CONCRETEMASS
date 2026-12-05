import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

/** Registro de gráficas vivas, para exportarlas como PNG al reporte. */
const registry = new Map<string, uPlot>();

/** PNG (dataURL) con fondo blanco de cada gráfica visible. */
export function exportChartImages(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, u] of registry) {
    const src = u.ctx.canvas;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const g = c.getContext('2d')!;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0);
    out[id] = c.toDataURL('image/png');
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
    registry.set(id, u);
    const ro = new ResizeObserver(() => u.setSize({ width: Math.max(240, el.clientWidth), height }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (registry.get(id) === u) registry.delete(id);
      u.destroy();
    };
  }, [id, title, xLabel, yLabel, y2Label, series, data, yRange, height]);
  return <div ref={host} className="chart" />;
}
