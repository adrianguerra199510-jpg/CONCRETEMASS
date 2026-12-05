/** Lógica pura de la vista previa del reporte (índice, zoom, páginas). Sin DOM: probada en vitest. */

export interface TocEntry {
  level: 2 | 3;
  id: string;
  text: string;
}

/** Ancho de una hoja A4 (210 mm) en px CSS a 96 dpi: 210 / 25.4 · 96. */
export const A4_WIDTH_PX = (210 / 25.4) * 96;
/** Alto útil de contenido por hoja A4 (297 mm − 2·18 mm de márgenes del @page de report.ts) en px CSS. */
export const A4_CONTENT_HEIGHT_PX = ((297 - 36) / 25.4) * 96;

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Extrae el índice (h2/h3 con id) del HTML del reporte, en orden de aparición. */
export function extractToc(html: string): TocEntry[] {
  const out: TocEntry[] = [];
  const re = /<h([23])\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const text = decode(m[3].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (text) out.push({ level: m[1] === '2' ? 2 : 3, id: m[2], text });
  }
  return out;
}

export type ZoomMode = 'fit' | 0.75 | 1 | 1.25;
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 2;
/** Tope del zoom de «ajustar al ancho» (evita texto enorme en ventanas anchas). */
export const FIT_MAX = 1.25;

/**
 * Factor de zoom: valor fijo, o «ajustar al ancho» = (ancho disponible − margen) / ancho de la hoja, acotado a [0.25, 1.25].
 * @param available ancho útil del visor (px)
 * @param pageWidth ancho de la hoja (px)
 */
export function zoomFactor(mode: ZoomMode, available: number, pageWidth = A4_WIDTH_PX, margin = 40): number {
  if (mode !== 'fit') return mode;
  if (!(available > 0) || !(pageWidth > 0)) return 1;
  const z = (available - margin) / pageWidth;
  return Math.min(FIT_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100));
}

/** Número aproximado de hojas A4 a partir de la altura del contenido (px CSS, sin zoom). Las rupturas de página forzadas no se simulan. */
export function approxPages(contentHeightPx: number): number {
  if (!(contentHeightPx > 0)) return 1;
  return Math.max(1, Math.ceil(contentHeightPx / A4_CONTENT_HEIGHT_PX));
}

/** Estilo que simula hojas A4 (fondo gris, hoja blanca de 210 mm con sombra y marcas aproximadas de salto de página). */
export const A4_VIEW_CSS = `html{background:#7f8a96}
body{box-sizing:border-box;width:210mm;max-width:none;margin:20px auto;padding:18mm 16mm;background-color:#fff;box-shadow:0 2px 16px rgba(0,0,0,.45);
background-image:repeating-linear-gradient(to bottom,transparent 0,transparent calc(297mm - 2px),#cfd6dd calc(297mm - 2px),#cfd6dd 297mm)}`;

/** Inserta CSS adicional al final del <head> del HTML del reporte. */
export function injectHeadCss(html: string, css: string): string {
  const tag = `<style id="pv-extra">${css}</style>`;
  const i = html.indexOf('</head>');
  return i < 0 ? tag + html : html.slice(0, i) + tag + html.slice(i);
}
