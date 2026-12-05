/**
 * Elevación SVG (vista XZ) de las etapas de vaciado: capas acotadas con su hora de colocación, o cuerpos coloreados por etapa.
 * Cotas en m. Sin dependencias de DOM (probable en node).
 */
import type { BBox, ConcreteBody, PourStage, StageMode } from '../../shared/types';
import { stageColor } from '../stageUi';

const W = 720;
const ML = 70;
const MR = 250;
const MT = 52;
const MB = 40;
const PLOT_W = W - ML - MR;
const MAX_PLOT_H = 330;
const TXT = 'font-family="Segoe UI, Arial, sans-serif"';
const HALO = 'stroke="#fff" stroke-width="3" paint-order="stroke" stroke-linejoin="round"';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f2 = (v: number) => v.toFixed(2);
const fh = (h: number) => (Math.abs(h - Math.round(h)) < 0.05 ? String(Math.round(h)) : h.toFixed(1));

export function buildStageElevationSvg(mode: StageMode, stages: PourStage[], bodies: ConcreteBody[], box: BBox): string {
  const u0 = box.min[0], u1 = box.max[0], z0 = box.min[2], z1 = box.max[2];
  const spanU = Math.max(u1 - u0, 1e-6);
  const spanZ = Math.max(z1 - z0, 1e-6);
  const sc = Math.min(PLOT_W / spanU, MAX_PLOT_H / spanZ);
  const plotH = spanZ * sc;
  const H = Math.round(MT + plotH + MB);
  const X = (u: number) => ML + (u - u0) * sc;
  const Y = (z: number) => MT + (z1 - z) * sc;
  const o: string[] = [];
  o.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Elevación de etapas de vaciado" ${TXT}>`,
    `<defs><marker id="m-stg" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" fill="#0b3d7a"/></marker></defs>`,
    `<rect width="${W}" height="${H}" fill="#fff" stroke="#c3ccd5"/>`,
    `<text x="12" y="22" font-size="14" font-weight="700" fill="#1f3a5f">Elevación de etapas de vaciado (vista XZ)</text>`,
    `<text x="12" y="38" font-size="10.5" fill="#52606d">Dibujo a escala. Espesores y cotas en m; t = hora de colocación desde el inicio del análisis.</text>`,
  );
  if (mode === 'capas') {
    stages.forEach((s, i) => {
      const a = Math.max(s.zMin ?? z0, z0);
      const b = Math.min(s.zMax ?? z1, z1);
      if (!(b > a)) return;
      const ym = (Y(a) + Y(b)) / 2;
      o.push(
        `<rect x="${X(u0).toFixed(1)}" y="${Y(b).toFixed(1)}" width="${((u1 - u0) * sc).toFixed(1)}" height="${((b - a) * sc).toFixed(1)}" fill="${stageColor(i)}" fill-opacity="0.55" stroke="#1f3a5f" stroke-width="1.5"/>`,
        // cota vertical (espesor) a la derecha del bloque
        `<line x1="${(X(u1) + 14).toFixed(1)}" x2="${(X(u1) + 14).toFixed(1)}" y1="${Y(b).toFixed(1)}" y2="${Y(a).toFixed(1)}" stroke="#0b3d7a" stroke-width="1.2" marker-start="url(#m-stg)" marker-end="url(#m-stg)"/>`,
        `<text x="${(X(u1) + 22).toFixed(1)}" y="${(ym - 4).toFixed(1)}" font-size="10.5" font-weight="700" fill="#0b3d7a" ${HALO}>${esc(s.name)} · e = ${f2(b - a)} m</text>`,
        `<text x="${(X(u1) + 22).toFixed(1)}" y="${(ym + 8).toFixed(1)}" font-size="10" fill="#333" ${HALO}>t = ${fh(s.placementTimeH)} h · T = ${fh(s.placementTemperature)} °C</text>`,
        // cota de elevación a la izquierda (cara superior de la capa)
        `<line x1="${ML - 6}" x2="${ML}" y1="${Y(b).toFixed(1)}" y2="${Y(b).toFixed(1)}" stroke="#333"/><text x="${ML - 9}" y="${(Y(b) + 3.5).toFixed(1)}" font-size="10" text-anchor="end" fill="#333">${f2(b)}</text>`,
      );
    });
    o.push(`<line x1="${ML - 6}" x2="${ML}" y1="${Y(z0).toFixed(1)}" y2="${Y(z0).toFixed(1)}" stroke="#333"/><text x="${ML - 9}" y="${(Y(z0) + 3.5).toFixed(1)}" font-size="10" text-anchor="end" fill="#333">${f2(z0)}</text>`);
  } else {
    const implicit = stages.findIndex((s) => s.id === 'etapa-resto');
    for (const b of bodies.filter((x) => x.selected)) {
      const listed = stages.findIndex((s) => s.bodyIds?.includes(b.id));
      const i = listed >= 0 ? listed : implicit >= 0 ? implicit : 0;
      const s = stages[i];
      const bx0 = X(b.bbox.min[0]), bx1 = X(b.bbox.max[0]), by0 = Y(b.bbox.max[2]), by1 = Y(b.bbox.min[2]);
      o.push(
        `<rect x="${bx0.toFixed(1)}" y="${by0.toFixed(1)}" width="${(bx1 - bx0).toFixed(1)}" height="${(by1 - by0).toFixed(1)}" fill="${stageColor(i)}" fill-opacity="0.55" stroke="#1f3a5f" stroke-width="1.5"/>`,
        `<text x="${((bx0 + bx1) / 2).toFixed(1)}" y="${((by0 + by1) / 2 + 3).toFixed(1)}" font-size="10" text-anchor="middle" fill="#1b2733" ${HALO}>${esc(b.name)}</text>`,
      );
      void s;
    }
    stages.forEach((s, i) => {
      const y = MT + 8 + i * 28;
      o.push(
        `<rect x="${W - MR + 16}" y="${y - 9}" width="12" height="12" fill="${stageColor(i)}" fill-opacity="0.55" stroke="#1f3a5f"/>`,
        `<text x="${W - MR + 34}" y="${y}" font-size="10.5" font-weight="700" fill="#0b3d7a">${esc(s.name)}</text>`,
        `<text x="${W - MR + 34}" y="${y + 11}" font-size="10" fill="#333">t = ${fh(s.placementTimeH)} h · T = ${fh(s.placementTemperature)} °C</text>`,
      );
    });
  }
  // Cotas generales: ancho (L) y altura total (H)
  o.push(
    `<line x1="${X(u0).toFixed(1)}" x2="${X(u1).toFixed(1)}" y1="${(Y(z0) + 16).toFixed(1)}" y2="${(Y(z0) + 16).toFixed(1)}" stroke="#333" marker-start="url(#m-stg)" marker-end="url(#m-stg)"/>`,
    `<text x="${((X(u0) + X(u1)) / 2).toFixed(1)}" y="${(Y(z0) + 30).toFixed(1)}" font-size="10.5" text-anchor="middle" fill="#333">L = ${f2(u1 - u0)} m · H = ${f2(z1 - z0)} m</text>`,
    '</svg>',
  );
  return o.join('');
}
