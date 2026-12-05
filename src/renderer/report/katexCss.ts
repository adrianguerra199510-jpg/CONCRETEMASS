import katexCssRaw from 'katex/dist/katex.min.css?inline';

// Fuentes woff2 de KaTeX como data: URI (vite las inlinea con ?inline), para que el reporte sea autónomo
// (ventana nueva, file:// de Electron y PDF). Se omiten Caligraphic, Fraktur y Script (no usadas por las fórmulas del reporte).
const fonts = import.meta.glob('/node_modules/katex/dist/fonts/KaTeX_*.woff2', { query: '?inline', import: 'default', eager: true }) as Record<string, string>;
const byName = new Map(Object.entries(fonts).map(([p, v]) => [p.slice(p.lastIndexOf('/') + 1), v]));
const SKIP = /KaTeX_(Caligraphic|Fraktur|Script)/;

/** CSS de KaTeX con las url() de fuentes reemplazadas por data: URI woff2. */
export const katexCss: string = katexCssRaw.replace(/@font-face\{[^}]*\}/g, (face) => {
  const m = /url\(fonts\/([^)]+\.woff2)\)/.exec(face);
  const data = m ? byName.get(m[1]) : undefined;
  if (!m || !data || SKIP.test(m[1]) || !data.startsWith('data:')) return SKIP.test(face) ? '' : face;
  return face.replace(/src:[^}]*/, `src:url(${data}) format("woff2")`);
});
