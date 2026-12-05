/**
 * Exportación de la animación a video (canvas.captureStream + MediaRecorder, webm VP9/VP8) y leyenda dibujada sobre el cuadro.
 * Funciona en Chromium/Electron. docs/ARQUITECTURA.md §4.4.
 */
import { ANIM_FIELD_LABELS, ANIM_FIELD_SLUG, formatTimeLabel } from './animation';
import type { AnimField } from './animation';
import type { AnimFrameInfo } from './ThermalViewer';
import { turbo } from './colormap';
import { JCI_BELOW_COLOR, JCI_LEVELS, sigmaColor } from '../stressUi';

/** Mejor tipo MIME webm soportado por MediaRecorder (VP9 → VP8 → genérico) o null. */
export function pickVideoMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const m of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) if (MediaRecorder.isTypeSupported(m)) return m;
  return null;
}

/** Nombre del archivo: concretemass-<campo>-<escenario>.webm */
export function videoFileName(field: AnimField, scenario: string): string {
  return `concretemass-${ANIM_FIELD_SLUG[field]}-${scenario}.webm`;
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const rgb = (c: [number, number, number]) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;

/** Dibuja el tiempo y la leyenda del campo sobre el cuadro (w × h px). */
export function drawOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, info: AnimFrameInfo, scenarioLabel: string): void {
  const u = Math.max(0.8, h / 800); // escala de tipografía
  const pad = 10 * u;
  const font = (px: number, bold = false) => `${bold ? '600 ' : ''}${Math.round(px * u)}px system-ui, "Segoe UI", Arial, sans-serif`;
  const box = (x: number, y: number, bw: number, bh: number) => {
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.strokeStyle = '#c3ccd6';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, bw, bh, 8 * u);
    ctx.fill();
    ctx.stroke();
  };
  ctx.textBaseline = 'top';

  // Tiempo y escenario (abajo a la izquierda)
  const tl = `t = ${formatTimeLabel(info.timeH)}`;
  ctx.font = font(18, true);
  const tw = Math.max(ctx.measureText(tl).width, (ctx.font = font(12), ctx.measureText(scenarioLabel).width)) + 2 * pad;
  const th = 46 * u;
  box(pad, h - th - pad, tw, th);
  ctx.fillStyle = '#1c2530';
  ctx.font = font(18, true);
  ctx.fillText(tl, pad * 2, h - th - pad + 6 * u);
  ctx.font = font(12);
  ctx.fillStyle = '#5a6776';
  ctx.fillText(scenarioLabel, pad * 2, h - th - pad + 28 * u);

  // Leyenda (arriba a la derecha)
  const f = info.field;
  const lines: string[] = [];
  const f1 = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');
  let kind: 'turbo' | 'sigma' | 'levels' | 'crack' = 'turbo';
  if (f === 'temperature') {
    lines.push(`Instante: máx ${f1(info.instMax)} · mín ${f1(info.instMin)} °C`);
  } else if (f === 'sigma1') {
    kind = 'sigma';
    lines.push(`Instante: máx ${f1(info.instMax, 2)} · mín ${f1(info.instMin, 2)} MPa`);
  } else if (f === 'crackIndex') {
    kind = 'levels';
    lines.push(`Instante: mín I_cr ${f1(info.instMin, 2)}`);
  } else {
    kind = 'crack';
    if (info.volume) {
      lines.push(`Fisurado: ${info.volume.crackedM3.toFixed(1)} m³ (${info.volume.crackedPct.toFixed(1)} %)`);
      lines.push(`Riesgo: ${info.volume.riskM3.toFixed(1)} m³ (${info.volume.riskPct.toFixed(1)} %)`);
    }
  }
  const title = ANIM_FIELD_LABELS[f] + (info.scale === 'instant' ? ' · escala por instante' : '');
  const lw = 250 * u;
  const barH = kind === 'turbo' || kind === 'sigma' ? 150 * u : 0;
  const levels: [string, string][] =
    kind === 'levels'
      ? [[JCI_LEVELS[0].color, '≥ 1.85'], [JCI_LEVELS[1].color, '1.45 – 1.85'], [JCI_LEVELS[2].color, '1.0 – 1.45'], [JCI_BELOW_COLOR, '< 1.0']]
      : kind === 'crack'
        ? [[JCI_BELOW_COLOR, 'I_cr < 1.0 · fisuración probable (P ≥ 50 %)'], ['#f08a1c', `I_cr < ${info.crackCrit} · riesgo`]]
        : [];
  const lh = 30 * u + barH + levels.length * 20 * u + lines.length * 18 * u + 12 * u;
  const x0 = w - lw - pad;
  const y0 = pad;
  box(x0, y0, lw, lh);
  ctx.fillStyle = '#1c2530';
  ctx.font = font(13, true);
  ctx.fillText(title, x0 + pad, y0 + 8 * u, lw - 2 * pad);
  let y = y0 + 32 * u;
  if (barH > 0) {
    const bx = x0 + pad;
    const bw = 18 * u;
    for (let i = 0; i < barH; i++) {
      const t = 1 - i / (barH - 1);
      ctx.fillStyle = rgb(kind === 'turbo' ? turbo(t) : sigmaColor(2 * t - 1, 1));
      ctx.fillRect(bx, y + i, bw, 1.5);
    }
    ctx.strokeStyle = '#8a96a6';
    ctx.strokeRect(bx, y, bw, barH);
    ctx.fillStyle = '#1c2530';
    ctx.font = font(12);
    const top = kind === 'turbo' ? `${info.tRange[1]}` : `+${info.sigmaMax.toFixed(1)} tracción`;
    const mid = kind === 'turbo' ? `${Math.round((info.tRange[0] + info.tRange[1]) / 2)}` : '0';
    const bot = kind === 'turbo' ? `${info.tRange[0]}` : `−${info.sigmaMax.toFixed(1)} compresión`;
    ctx.fillText(top, bx + bw + 6 * u, y);
    ctx.fillText(mid, bx + bw + 6 * u, y + barH / 2 - 7 * u);
    ctx.fillText(bot, bx + bw + 6 * u, y + barH - 14 * u);
    y += barH + 6 * u;
  }
  ctx.font = font(12);
  for (const [c, t] of levels) {
    ctx.fillStyle = c;
    ctx.fillRect(x0 + pad, y + 1 * u, 16 * u, 13 * u);
    ctx.strokeStyle = '#5c6773';
    ctx.strokeRect(x0 + pad, y + 1 * u, 16 * u, 13 * u);
    ctx.fillStyle = '#1c2530';
    ctx.fillText(t, x0 + pad + 22 * u, y, lw - 2 * pad - 22 * u);
    y += 20 * u;
  }
  ctx.fillStyle = '#3e4c59';
  for (const l of lines) {
    ctx.fillText(l, x0 + pad, y, lw - 2 * pad);
    y += 18 * u;
  }
}

export interface RecordOptions {
  /** Canvas WebGL del visor (preserveDrawingBuffer). */
  canvas: HTMLCanvasElement;
  nSnapshots: number;
  /** Duración del video, ms (todo el rango una vez). */
  durationMs: number;
  fps?: number;
  scenarioLabel: string;
  /** Mueve el visor a la posición fraccionaria `pos`, dibuja un cuadro de inmediato y devuelve la información del cuadro. */
  renderAt: (pos: number) => AnimFrameInfo | null;
  onProgress?: (fraction: number) => void;
  isCancelled?: () => boolean;
}

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

/** Graba el recorrido completo (una vez) a webm: canvas compuesto (fondo + 3D + leyenda + tiempo) → captureStream(fps) → MediaRecorder. */
export async function recordVideo(o: RecordOptions): Promise<Blob> {
  const mime = pickVideoMime();
  if (!mime || typeof o.canvas.captureStream !== 'function') throw new Error('Este navegador no permite grabar video (MediaRecorder webm).');
  const fps = o.fps ?? 30;
  const comp = document.createElement('canvas');
  comp.width = even(o.canvas.width);
  comp.height = even(o.canvas.height);
  const ctx = comp.getContext('2d')!;
  const stream = comp.captureStream(fps);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const stopped = new Promise<void>((res) => (rec.onstop = () => res()));
  const bg = ctx.createLinearGradient(0, 0, 0, comp.height);
  bg.addColorStop(0, '#f7fafd');
  bg.addColorStop(1, '#d3dde8');
  const draw = (pos: number) => {
    const info = o.renderAt(pos);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, comp.width, comp.height);
    ctx.drawImage(o.canvas, 0, 0, comp.width, comp.height);
    if (info) drawOverlay(ctx, comp.width, comp.height, info, o.scenarioLabel);
  };
  const last = Math.max(0, o.nSnapshots - 1);
  try {
    rec.start(250);
    const t0 = performance.now();
    // La posición sale del reloj de pared (no del número de cuadro): si el render es lento, el video conserva su duración con menos cuadros.
    // Siempre se cede el hilo entre cuadros para que captureStream muestree el canvas.
    for (;;) {
      if (o.isCancelled?.()) break;
      const elapsed = performance.now() - t0;
      if (elapsed >= o.durationMs) break;
      draw((elapsed / o.durationMs) * last);
      o.onProgress?.(Math.min(1, elapsed / o.durationMs));
      await sleep(Math.max(1, 1000 / fps - (performance.now() - t0 - elapsed)));
    }
    if (!o.isCancelled?.()) {
      draw(last); // último cuadro exacto (t final)
      o.onProgress?.(1);
    }
    await sleep(250); // deja pasar el último cuadro al codificador
  } finally {
    if (rec.state !== 'inactive') rec.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
  }
  return new Blob(chunks, { type: 'video/webm' });
}
