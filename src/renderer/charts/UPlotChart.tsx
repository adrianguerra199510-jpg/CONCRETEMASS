import { useEffect, useRef, useState } from 'react';
import { Download, Maximize2 } from 'lucide-react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { composeChartImage } from '../report/chartCanvas';
import { FloatingWindow } from '../ui/FloatingWindow';
import { axisTickSpace, chartHeight } from '../ui/layoutMath';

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
  /** Relación ancho/alto del área de trazado (≈16:10 por defecto); la altura se acota a [180, 420] px. */
  aspect?: number;
  /** Colocación de etapas (líneas verticales punteadas). */
  marks?: TimeMark[];
}

type CoreProps = Props & { mode: 'inline' | 'float' };

/**
 * Ancho de eje Y (px) = marca + holgura + texto más largo + rótulo, para que ni los números ni el rótulo se solapen
 * (patrón de la documentación de uPlot para ejes de tamaño automático).
 */
/** Decimales de la leyenda según la unidad del eje: °C y kW/L/min/h 1, MPa e I_cr 2, µm/m y otros 0 (o 2 si no se reconoce). */
export function legendDecimals(unit: string): number {
  const u = unit.trim();
  if (/°C|kW|L\/min|^h$|\(h\)/.test(u)) return 1;
  if (/MPa|I_cr|mm/.test(u)) return 2;
  if (/µm\/m/.test(u)) return 0;
  return 2;
}
const fmtValue = (d: number) => (_u: uPlot, v: number | null | undefined) => (v == null ? '--' : v.toFixed(d));

function autoAxisSize(self: uPlot, values: string[] | null, axisIdx: number): number {
  const axis = self.axes[axisIdx];
  let s = (axis.ticks?.size ?? 0) + (axis.gap ?? 0);
  const longest = (values ?? []).reduce((a, v) => (v.length > a.length ? v : a), '');
  if (longest) {
    self.ctx.save();
    self.ctx.font = axis.font?.[0] ?? '12px sans-serif';
    s += self.ctx.measureText(longest).width / (window.devicePixelRatio || 1);
    self.ctx.restore();
  }
  return Math.ceil(s + (axis.label ? (axis.labelSize ?? 30) : 0));
}

function PlotCore({ id, title, xLabel = 'Tiempo (h)', yLabel, y2Label, series, data, yRange, aspect = 1.6, marks, mode }: CoreProps) {
  const host = useRef<HTMLDivElement>(null);
  const uRef = useRef<uPlot | null>(null);
  const float = mode === 'float';
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let width = Math.max(160, el.clientWidth);
    const height0 = float ? Math.max(120, el.clientHeight - 60) : chartHeight(width, aspect);
    const opts: uPlot.Options = {
      width,
      height: height0,
      plugins: marks && marks.length ? [stageMarksPlugin(marks)] : [],
      legend: { show: true },
      // Zoom con arrastre horizontal solo en la ventana ampliada; doble clic restablece (comportamiento nativo de uPlot).
      cursor: { drag: { x: float, y: false, setScale: true } },
      scales: {
        x: { time: false },
        y: yRange ? { range: () => yRange } : {},
      },
      axes: [
        { label: xLabel, stroke: '#333', space: () => axisTickSpace(width, 'x') },
        { label: yLabel, scale: 'y', stroke: '#333', size: autoAxisSize, space: () => axisTickSpace(width, 'y') },
        ...(y2Label ? [{ label: y2Label, scale: 'y2', side: 1, stroke: '#333', grid: { show: false }, size: autoAxisSize, space: () => axisTickSpace(width, 'y') } as uPlot.Axis] : []),
      ],
      series: [
        { label: 't (h)', value: fmtValue(1) },
        ...series.map((s) => ({
          label: s.label,
          stroke: s.color,
          width: 2,
          dash: s.dash,
          scale: s.scale ?? 'y',
          spanGaps: false,
          value: fmtValue(legendDecimals(s.scale === 'y2' && y2Label ? y2Label : yLabel)),
        })),
      ],
    };
    if (y2Label) (opts.scales as Record<string, uPlot.Scale>).y2 = {};
    const u = new uPlot(opts, data as uPlot.AlignedData, el);
    uRef.current = u;
    const fit = () => {
      if (el.clientWidth <= 0) return; // contenedor oculto (p. ej. panel desacoplado)
      width = Math.max(160, el.clientWidth);
      let h: number;
      if (float) {
        const legend = u.root.querySelector('.u-legend') as HTMLElement | null;
        h = Math.max(120, el.clientHeight - (legend?.offsetHeight ?? 0) - 8);
      } else h = chartHeight(width, aspect);
      if (u.width !== width || u.height !== h) u.setSize({ width, height: h });
    };
    if (float) fit();
    if (!float) registry.set(id, { u, title, xLabel, yLabel, y2Label, series, cssWidth: () => u.width });
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(fit); // debounce por fotograma
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      if (!float && registry.get(id)?.u === u) registry.delete(id);
      if (uRef.current === u) uRef.current = null;
      u.destroy();
    };
  }, [id, title, xLabel, yLabel, y2Label, series, data, yRange, aspect, marks, float]);

  const exportPng = () => {
    const u = uRef.current;
    if (!u) return;
    const items = series.filter((_, i) => u.series[i + 1]?.show !== false).map((x) => ({ label: x.label, color: x.color, dash: x.dash }));
    const url = composeChartImage(u.ctx.canvas, u.width, title, xLabel, y2Label ? `${yLabel} / ${y2Label}` : yLabel, items).toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `${id}.png`;
    a.click();
  };

  if (!float) return <div ref={host} className="chart" />;
  return (
    <div className="chart-float">
      <div className="chart-toolbar">
        <span className="hint">Arrastre sobre la gráfica para ampliar; doble clic para restablecer; clic en la leyenda para ocultar una serie.</span>
        <button className="btn" onClick={exportPng} data-testid="chart-export-png">
          <Download size={14} style={{ marginRight: 5, verticalAlign: -2 }} />
          Exportar PNG
        </button>
      </div>
      <div ref={host} className="chart chart-float-host" />
    </div>
  );
}

/** Gráfica adaptada al ancho del contenedor, con cabecera (título + «Ampliar») y ventana flotante opcional con la misma gráfica en vivo. */
export function UPlotChart(props: Props) {
  const [big, setBig] = useState(false);
  return (
    <div className="chart-box" data-testid={`chart-${props.id}`}>
      <div className="chart-head">
        <span className="chart-title">{props.title}</span>
        <button className="chart-expand" onClick={() => setBig(true)} title="Ampliar en una ventana flotante" data-testid={`chart-expand-${props.id}`}>
          <Maximize2 size={13} />
          Ampliar
        </button>
      </div>
      <PlotCore {...props} mode="inline" />
      {big && (
        <FloatingWindow title={props.title} onClose={() => setBig(false)}>
          <PlotCore {...props} mode="float" />
        </FloatingWindow>
      )}
    </div>
  );
}
