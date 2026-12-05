/** Lógica pura de diseño de la interfaz (anchos de panel, altura de gráficas, ventanas flotantes). Sin DOM: probada en vitest. */

export const PANEL_MIN_WIDTH = 320; // px
export const PANEL_MAX_FRACTION = 0.65; // fracción del ancho de la ventana
export const VIEWER_MIN_WIDTH = 320; // px mínimos que se reservan al visor 3D

/**
 * Ancho (px) permitido de un panel lateral: mín. 320 px, máx. 65 % de la ventana, dejando al menos 320 px al visor
 * descontando el otro panel. El mínimo de 320 px tiene prioridad en ventanas muy pequeñas.
 */
export function clampPanelWidth(width: number, viewportWidth: number, otherPanelWidth = 0): number {
  const maxByFraction = viewportWidth * PANEL_MAX_FRACTION;
  const maxByViewer = viewportWidth - otherPanelWidth - VIEWER_MIN_WIDTH;
  const max = Math.max(PANEL_MIN_WIDTH, Math.min(maxByFraction, maxByViewer));
  const w = Number.isFinite(width) ? width : PANEL_MIN_WIDTH;
  return Math.round(Math.min(max, Math.max(PANEL_MIN_WIDTH, w)));
}

/** Altura (px) del área de trazado de una gráfica: ancho/aspecto (≈16:10) acotada a [180, 420] px. */
export function chartHeight(width: number, aspect = 1.6, min = 180, max = 420): number {
  if (!(width > 0) || !(aspect > 0)) return min;
  return Math.round(Math.min(max, Math.max(min, width / aspect)));
}

/** Separación mínima (px) entre ticks del eje: crece cuando el contenedor es angosto para mostrar menos ticks. */
export function axisTickSpace(chartWidth: number, axis: 'x' | 'y'): number {
  if (axis === 'y') return 40;
  if (chartWidth < 420) return 90;
  if (chartWidth < 700) return 70;
  return 60;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const WINDOW_MIN_W = 300;
export const WINDOW_MIN_H = 200;

/** Fuerza el rectángulo a estar dentro del viewport (tamaño mínimo respetado salvo que el viewport sea menor). */
export function clampRect(r: Rect, vw: number, vh: number, minW = WINDOW_MIN_W, minH = WINDOW_MIN_H): Rect {
  const w = Math.min(Math.max(r.w, Math.min(minW, vw)), vw);
  const h = Math.min(Math.max(r.h, Math.min(minH, vh)), vh);
  const x = Math.min(Math.max(r.x, 0), Math.max(0, vw - w));
  const y = Math.min(Math.max(r.y, 0), Math.max(0, vh - h));
  return { x, y, w, h };
}

/** Rectángulo inicial: `fraction` (≈70 %) del viewport, centrado y en cascada (24 px por ventana ya abierta). */
export function initialWindowRect(vw: number, vh: number, fraction = 0.7, openCount = 0): Rect {
  const w = Math.round(vw * fraction);
  const h = Math.round(vh * fraction);
  const off = (openCount % 8) * 24;
  return clampRect({ x: Math.round((vw - w) / 2) + off, y: Math.round((vh - h) / 2) + off, w, h }, vw, vh);
}

export function moveRect(start: Rect, dx: number, dy: number, vw: number, vh: number): Rect {
  return clampRect({ ...start, x: start.x + dx, y: start.y + dy }, vw, vh);
}

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** Redimensiona desde un borde/esquina; los bordes se acotan al viewport y al tamaño mínimo. */
export function resizeRect(start: Rect, handle: ResizeHandle, dx: number, dy: number, vw: number, vh: number, minW = WINDOW_MIN_W, minH = WINDOW_MIN_H): Rect {
  let left = start.x;
  let top = start.y;
  let right = start.x + start.w;
  let bottom = start.y + start.h;
  const mw = Math.min(minW, vw);
  const mh = Math.min(minH, vh);
  if (handle.includes('w')) left = Math.min(Math.max(left + dx, 0), right - mw);
  if (handle.includes('e')) right = Math.max(Math.min(right + dx, vw), left + mw);
  if (handle.includes('n')) top = Math.min(Math.max(top + dy, 0), bottom - mh);
  if (handle.includes('s')) bottom = Math.max(Math.min(bottom + dy, vh), top + mh);
  return { x: left, y: top, w: right - left, h: bottom - top };
}
