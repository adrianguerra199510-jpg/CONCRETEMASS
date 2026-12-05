/**
 * Planos SVG de instrumentación (planta XY y elevación XZ del bbox del concreto), a escala.
 * Muestran el contorno, ejes, cotas generales L/B/H, cada termocupla como punto numerado y las líneas de cota
 * desde las caras −X/−Y (planta) y desde el fondo / cara superior (elevación). Cotas en m con 2 decimales.
 * Sin dependencias de DOM (probable en node).
 */
import type { BBox, PipeCircuit, Sensor, SensorRole } from '../../shared/types';
import { sensorDimensions } from '../../core/sensors';
import { ROLE_COLORS, ROLE_LABELS, ROLE_ORDER } from '../sensorUi';

const W = 720;
const ML = 76;
const MR = 60;
const MT = 72;
const MB = 62;
const PLOT_W = W - ML - MR;
const MAX_PLOT_H = 360;

/** Roles con líneas de cota (núcleo y superficies). */
const DIM_ROLES: SensorRole[] = ['nucleo', 'superficieSuperior', 'superficieLateral', 'fondo', 'esquina'];

const f2 = (v: number) => v.toFixed(2);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const numOf = (label: string) => {
  const n = parseInt(label.replace(/\D/g, ''), 10);
  return Number.isFinite(n) ? String(n) : label;
};

const TXT = 'font-family="Segoe UI, Arial, sans-serif"';
const HALO = 'stroke="#fff" stroke-width="3" paint-order="stroke" stroke-linejoin="round"';

export function buildPlanSvg(sensors: Sensor[], box: BBox): string {
  return buildSvg('plan', sensors, box);
}
export function buildElevationSvg(sensors: Sensor[], box: BBox): string {
  return buildSvg('elev', sensors, box);
}

function buildSvg(kind: 'plan' | 'elev', sensors: Sensor[], box: BBox): string {
  const vi = kind === 'plan' ? 1 : 2; // eje vertical del dibujo (Y en planta, Z en elevación)
  const u0 = box.min[0];
  const u1 = box.max[0];
  const v0 = box.min[vi];
  const v1 = box.max[vi];
  // Ventana: bbox ∪ sensores (el ambiente y los tubos de agua quedan fuera del concreto)
  let wu0 = u0;
  let wu1 = u1;
  let wv0 = v0;
  let wv1 = v1;
  for (const s of sensors) {
    wu0 = Math.min(wu0, s.position[0]);
    wu1 = Math.max(wu1, s.position[0]);
    wv0 = Math.min(wv0, s.position[vi]);
    wv1 = Math.max(wv1, s.position[vi]);
  }
  const spanU = Math.max(wu1 - wu0, 1e-6);
  const spanV = Math.max(wv1 - wv0, 1e-6);
  const sc = Math.min(PLOT_W / spanU, MAX_PLOT_H / spanV);
  const plotH = spanV * sc;
  const X = (u: number) => ML + (u - wu0) * sc;
  const Y = (v: number) => MT + (wv1 - v) * sc;

  const roles = ROLE_ORDER.filter((r) => sensors.some((s) => s.role === r));
  const legendRows = Math.ceil(roles.length / 2);
  const legendTop = MT + plotH + MB;
  const H = Math.round(legendTop + Math.max(legendRows * 20 + 12, 58));
  const mid = `m-${kind}`;
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${kind === 'plan' ? 'Planta de termocuplas' : 'Elevación de termocuplas'}" ${TXT}>`,
    `<defs><marker id="${mid}" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" fill="#0b3d7a"/></marker>` +
      `<marker id="${mid}-g" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" fill="#333"/></marker></defs>`,
    `<rect width="${W}" height="${H}" fill="#fff" stroke="#c3ccd5"/>`,
    `<text x="12" y="22" font-size="14" font-weight="700" fill="#1f3a5f">${kind === 'plan' ? 'Planta (vista XY)' : 'Elevación (vista XZ)'}</text>`,
    `<text x="12" y="38" font-size="10.5" fill="#52606d">Dibujo a escala (misma escala en ambos ejes). Cotas en m; los números corresponden a TC-nn.</text>`,
  );

  // Contorno del concreto
  out.push(
    `<rect x="${X(u0).toFixed(1)}" y="${Y(v1).toFixed(1)}" width="${((u1 - u0) * sc).toFixed(1)}" height="${((v1 - v0) * sc).toFixed(1)}" fill="#e8edf3" stroke="#1f3a5f" stroke-width="2"/>`,
  );

  // Ejes (abajo a la derecha, junto a la leyenda)
  const ax = W - 90;
  const ay = legendTop + 44;
  out.push(
    `<line x1="${ax}" y1="${ay}" x2="${ax + 40}" y2="${ay}" stroke="#333" stroke-width="1.4" marker-end="url(#${mid}-g)"/>`,
    `<line x1="${ax}" y1="${ay}" x2="${ax}" y2="${ay - 30}" stroke="#333" stroke-width="1.4" marker-end="url(#${mid}-g)"/>`,
    `<text x="${ax + 45}" y="${ay + 4}" font-size="12" font-weight="700" fill="#333">X</text>`,
    `<text x="${ax - 4}" y="${ay - 35}" font-size="12" font-weight="700" fill="#333">${kind === 'plan' ? 'Y' : 'Z'}</text>`,
  );

  // Cotas generales
  const base = MT + plotH;
  const yL = base + 30;
  out.push(
    `<line x1="${X(u0).toFixed(1)}" y1="${yL}" x2="${X(u1).toFixed(1)}" y2="${yL}" stroke="#333" stroke-width="1" marker-start="url(#${mid}-g)" marker-end="url(#${mid}-g)"/>`,
    `<line x1="${X(u0).toFixed(1)}" y1="${Y(v0).toFixed(1)}" x2="${X(u0).toFixed(1)}" y2="${yL + 4}" stroke="#999" stroke-width="0.6"/>`,
    `<line x1="${X(u1).toFixed(1)}" y1="${Y(v0).toFixed(1)}" x2="${X(u1).toFixed(1)}" y2="${yL + 4}" stroke="#999" stroke-width="0.6"/>`,
    `<text x="${((X(u0) + X(u1)) / 2).toFixed(1)}" y="${yL + 15}" font-size="11.5" font-weight="700" text-anchor="middle" fill="#222">L = ${f2(u1 - u0)} m</text>`,
  );
  const xB = X(wu0) - 34;
  out.push(
    `<line x1="${xB}" y1="${Y(v1).toFixed(1)}" x2="${xB}" y2="${Y(v0).toFixed(1)}" stroke="#333" stroke-width="1" marker-start="url(#${mid}-g)" marker-end="url(#${mid}-g)"/>`,
    `<line x1="${X(u0).toFixed(1)}" y1="${Y(v1).toFixed(1)}" x2="${xB - 4}" y2="${Y(v1).toFixed(1)}" stroke="#999" stroke-width="0.6"/>`,
    `<line x1="${X(u0).toFixed(1)}" y1="${Y(v0).toFixed(1)}" x2="${xB - 4}" y2="${Y(v0).toFixed(1)}" stroke="#999" stroke-width="0.6"/>`,
    `<text transform="translate(${xB - 5},${((Y(v0) + Y(v1)) / 2).toFixed(1)}) rotate(-90)" font-size="11.5" font-weight="700" text-anchor="middle" fill="#222">${kind === 'plan' ? 'B' : 'H'} = ${f2(v1 - v0)} m</text>`,
  );

  // Cotas de cada sensor de núcleo y superficie (los textos se dibujan al final, sobre los puntos)
  const dimSensors = sensors.filter((s) => DIM_ROLES.includes(s.role));
  const texts: string[] = [];
  const dimText = (x: number, y: number, t: string, o: { rot?: boolean; anchor?: 'start' | 'middle' | 'end'; color?: string } = {}) => {
    const attrs = `font-size="10.5" font-weight="600" text-anchor="${o.anchor ?? 'middle'}" fill="${o.color ?? '#0b3d7a'}" ${HALO}`;
    texts.push(
      o.rot
        ? `<text transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(-90)" ${attrs}>${t}</text>`
        : `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" ${attrs}>${t}</text>`,
    );
  };
  const dline = (x1: number, y1: number, x2: number, y2: number, color = '#0b3d7a') =>
    `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="0.9" marker-start="url(#${mid})" marker-end="url(#${mid})"/>`;
  const SHORT = 30; // px: por debajo, el texto se coloca fuera de la línea
  const seen = new Set<string>();
  if (kind === 'plan') {
    for (const s of dimSensors) {
      const key = `${s.position[0].toFixed(2)}|${s.position[1].toFixed(2)}`;
      if (seen.has(key)) continue; // un solo juego de cotas por posición en planta
      seen.add(key);
      const d = sensorDimensions(s.position, box);
      const px = X(s.position[0]);
      const py = Y(s.position[1]);
      out.push(dline(X(u0), py, px, py), dline(px, Y(v0), px, py));
      if (px - X(u0) >= SHORT) dimText((X(u0) + px) / 2, py - 4, f2(d.fromMinX));
      else dimText(px + 14, py - 13, f2(d.fromMinX), { anchor: 'start' });
      if (Y(v0) - py >= SHORT) dimText(px - 5, (Y(v0) + py) / 2, f2(d.fromMinY), { rot: true });
      else dimText(px + 14, py + 15, f2(d.fromMinY), { anchor: 'start' });
    }
  } else {
    // Elevación: cotas verticales desde el fondo (a la derecha del punto) y desde la cara superior (a la izquierda)
    const byX = new Map<string, Sensor[]>();
    for (const s of dimSensors) {
      const k = s.position[0].toFixed(2);
      byX.set(k, [...(byX.get(k) ?? []), s]);
    }
    for (const list of byX.values()) {
      list.sort((a, b) => a.position[2] - b.position[2]);
      let rBottom = 0;
      let rTop = 0;
      const zs = new Set<string>();
      for (const s of list) {
        const zk = s.position[2].toFixed(2);
        if (zs.has(zk)) continue;
        zs.add(zk);
        const d = sensorDimensions(s.position, box);
        const px = X(s.position[0]);
        const py = Y(s.position[2]);
        const xr = px + 14 + 18 * rBottom++;
        out.push(
          `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${xr.toFixed(1)}" y2="${py.toFixed(1)}" stroke="#0b3d7a" stroke-width="0.5" stroke-dasharray="2 2"/>`,
          dline(xr, Y(v0), xr, py),
        );
        if (Y(v0) - py >= SHORT) dimText(xr + 4, (Y(v0) + py) / 2, f2(d.fromBottom), { rot: true });
        else dimText(xr + 5, py + 4, f2(d.fromBottom), { anchor: 'start' });
        if (s.role === 'superficieSuperior' || s.role === 'esquina') {
          const xl = px - 14 - 18 * rTop++;
          out.push(
            `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${xl.toFixed(1)}" y2="${py.toFixed(1)}" stroke="#7a3d0b" stroke-width="0.5" stroke-dasharray="2 2"/>`,
            dline(xl, Y(v1), xl, py, '#7a3d0b'),
          );
          const label = `p=${f2(d.depthFromTop)}`;
          if (py - Y(v1) >= SHORT) dimText(xl - 4, (Y(v1) + py) / 2, label, { rot: true, color: '#7a3d0b' });
          else dimText(xl - 5, py + 4, label, { anchor: 'end', color: '#7a3d0b' });
        }
      }
    }
  }

  // Sensores: punto verdadero + burbuja numerada (en grupos coincidentes, burbujas en fila con línea guía)
  // Agrupa sensores cuyos puntos quedan a menos de 20 px entre sí
  const groups: Sensor[][] = [];
  for (const s of sensors) {
    const sx = X(s.position[0]);
    const sy = Y(s.position[vi]);
    const g = groups.find((grp) => grp.some((o) => Math.hypot(X(o.position[0]) - sx, Y(o.position[vi]) - sy) < 20));
    if (g) g.push(s);
    else groups.push([s]);
  }
  for (const g of groups) {
    g.forEach((s, i) => {
      const px = X(s.position[0]);
      const py = Y(s.position[vi]);
      const color = ROLE_COLORS[s.role];
      const bubble = (cx: number, cy: number) =>
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="9" fill="${color}" stroke="#fff" stroke-width="1.5"/>` +
        `<text x="${cx.toFixed(1)}" y="${(cy + 3.6).toFixed(1)}" font-size="10" font-weight="700" text-anchor="middle" fill="#fff">${esc(numOf(s.label))}</text>`;
      if (g.length === 1) out.push(bubble(px, py));
      else {
        const bx = px + 16 + i * 20;
        const by = py - 16 - (i % 2) * 6;
        out.push(
          `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="${color}" stroke-width="1"/>`,
          `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="2.6" fill="${color}" stroke="#fff" stroke-width="0.8"/>`,
          bubble(bx, by),
        );
      }
    });
  }

  out.push(...texts);

  // Leyenda de roles
  roles.forEach((r, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = 14 + col * 320;
    const y = legendTop + row * 20 + 10;
    out.push(
      `<circle cx="${x + 8}" cy="${y}" r="7" fill="${ROLE_COLORS[r]}" stroke="#fff"/>`,
      `<text x="${x + 22}" y="${y + 4}" font-size="11" fill="#222">${esc(ROLE_LABELS[r])}</text>`,
    );
  });
  out.push('</svg>');
  return out.join('');
}

// ───────────────────────────── Planos de tuberías (circuitos, sentido del agua) ─────────────────────────────

const BAND_COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#db2777', '#0891b2'];

/**
 * Plano de tuberías: planta XY (`kind = 'plan'`, solo los circuitos de la capa `layer` si se indica) o elevación XZ (todos).
 * Cada circuito se dibuja con el color de su franja, con su id y flechas de sentido del agua: ENTRADA azul (apunta hacia el
 * concreto en el stub de entrada) y SALIDA roja (apunta hacia afuera en el stub de salida). Stubs perpendiculares al plano
 * se marcan con un círculo E / S. A escala; unidades m.
 */
export function buildPipePlanSvg(circuits: PipeCircuit[], box: BBox, kind: 'plan' | 'elev', layer?: number): string {
  const vi = kind === 'plan' ? 1 : 2;
  const list = layer === undefined ? circuits : circuits.filter((c) => (c.layer ?? 0) === layer);
  let wu0 = box.min[0], wu1 = box.max[0], wv0 = box.min[vi], wv1 = box.max[vi];
  for (const c of list) for (const q of c.points) { wu0 = Math.min(wu0, q[0]); wu1 = Math.max(wu1, q[0]); wv0 = Math.min(wv0, q[vi]); wv1 = Math.max(wv1, q[vi]); }
  const spanU = Math.max(wu1 - wu0, 1e-6), spanV = Math.max(wv1 - wv0, 1e-6);
  const sc = Math.min(PLOT_W / spanU, MAX_PLOT_H / spanV);
  const plotH = spanV * sc;
  const X = (u: number) => ML + (u - wu0) * sc;
  const Y = (v: number) => 44 + (wv1 - v) * sc;
  const H = Math.round(44 + plotH + 54);
  const mid = `mp-${kind}${layer ?? 'a'}`;
  const title = kind === 'plan' ? `Planta de tuberías${layer !== undefined ? ` — capa ${layer + 1}` : ''} (vista XY)` : 'Elevación de tuberías (vista XZ)';
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(title)}" ${TXT}>`,
    `<defs><marker id="${mid}-i" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="#1565d8"/></marker>` +
      `<marker id="${mid}-o" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="#d62828"/></marker></defs>`,
    `<rect width="${W}" height="${H}" fill="#fff" stroke="#c3ccd5"/>`,
    `<text x="12" y="22" font-size="14" font-weight="700" fill="#1f3a5f">${esc(title)}</text>`,
    `<text x="12" y="36" font-size="10.5" fill="#52606d">A escala. Flecha azul: entrada del agua; flecha roja: salida. Color de la línea: franja (circuito) dentro de la capa.</text>`,
    `<rect x="${X(box.min[0]).toFixed(1)}" y="${Y(box.max[vi]).toFixed(1)}" width="${((box.max[0] - box.min[0]) * sc).toFixed(1)}" height="${((box.max[vi] - box.min[vi]) * sc).toFixed(1)}" fill="#e8edf3" stroke="#1f3a5f" stroke-width="2"/>`,
  ];
  const labels: string[] = [];
  const ARROW = 28; // px
  for (const c of list) {
    const n = c.points.length;
    if (n < 2) continue;
    const col = BAND_COLORS[(c.band ?? 0) % BAND_COLORS.length];
    out.push(`<polyline points="${c.points.map((q) => `${X(q[0]).toFixed(1)},${Y(q[vi]).toFixed(1)}`).join(' ')}" fill="none" stroke="${col}" stroke-width="1.8" stroke-linejoin="round"/>`);
    const end = (tip: number[], inner: number[], isIn: boolean) => {
      const tx = X(tip[0]), ty = Y(tip[vi]), ix = X(inner[0]), iy = Y(inner[vi]);
      const d = Math.hypot(ix - tx, iy - ty);
      const color = isIn ? '#1565d8' : '#d62828';
      if (d < 2) {
        // stub perpendicular al plano: círculo con E / S
        out.push(`<circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="7" fill="${color}" stroke="#fff" stroke-width="1.2"/>`, `<text x="${tx.toFixed(1)}" y="${(ty + 3.5).toFixed(1)}" font-size="9.5" font-weight="700" text-anchor="middle" fill="#fff">${isIn ? 'E' : 'S'}</text>`);
        labels.push(`<text x="${(tx + 10).toFixed(1)}" y="${(ty - 6).toFixed(1)}" font-size="10" font-weight="700" fill="${color}" ${HALO}>${esc(c.id)}</text>`);
        return;
      }
      const ux = (ix - tx) / d, uy = (iy - ty) / d; // del extremo exterior hacia el concreto
      const L = Math.min(ARROW, d * 0.9 + 8);
      // entrada: termina en el extremo y apunta hacia el concreto; salida: nace en el extremo y apunta hacia afuera
      const [x1, y1, x2, y2] = isIn ? [tx - ux * L, ty - uy * L, tx, ty] : [tx, ty, tx - ux * L, ty - uy * L];
      out.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="2.4" marker-end="url(#${mid}-${isIn ? 'i' : 'o'})"/>`);
      const lx = (isIn ? x1 : x2) - ux * 4, ly = (isIn ? y1 : y2) - uy * 4;
      const anchor = ux > 0.5 ? 'end' : ux < -0.5 ? 'start' : 'middle';
      labels.push(`<text x="${lx.toFixed(1)}" y="${(ly + (Math.abs(uy) > 0.5 ? (uy > 0 ? -4 : 12) : 4)).toFixed(1)}" font-size="10" font-weight="700" text-anchor="${anchor}" fill="${color}" ${HALO}>${esc(c.id)}</text>`);
    };
    end(c.points[0], c.points[1], true);
    end(c.points[n - 1], c.points[n - 2], false);
  }
  out.push(...labels);
  const ay = 44 + plotH + 36;
  out.push(
    `<line x1="14" y1="${ay}" x2="44" y2="${ay}" stroke="#1565d8" stroke-width="2.4" marker-end="url(#${mid}-i)"/><text x="50" y="${ay + 4}" font-size="11" fill="#222">Entrada</text>`,
    `<line x1="120" y1="${ay}" x2="150" y2="${ay}" stroke="#d62828" stroke-width="2.4" marker-end="url(#${mid}-o)"/><text x="156" y="${ay + 4}" font-size="11" fill="#222">Salida</text>`,
    `<text x="${W - 14}" y="${ay + 4}" font-size="11" text-anchor="end" fill="#222">Eje horizontal: X; vertical: ${kind === 'plan' ? 'Y' : 'Z'}</text>`,
    '</svg>',
  );
  return out.join('');
}
