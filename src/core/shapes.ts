/**
 * Formas paramétricas de concreto (mallas triangulares cerradas y orientadas, normales hacia afuera, regla de la mano
 * derecha). Unidades SI (m). Se voxelizan por paridad de intersecciones (voxelize.ts), por eso las superficies interiores
 * (huecos) llevan la normal hacia el hueco (hacia afuera del material).
 */
import type { ConcreteBody, Vec3 } from '../shared/types';

let shapeCounter = 0;

function makeBody(name: string, pos: number[], idx: number[], kind: string): ConcreteBody {
  const positions = new Float32Array(pos);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < positions.length; v += 3)
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], positions[v + a]);
      max[a] = Math.max(max[a], positions[v + a]);
    }
  shapeCounter += 1;
  return {
    id: `shape-${shapeCounter}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    source: 'box',
    ifcType: kind, // etiqueta de tipo mostrada en la UI y el reporte
    positions,
    indices: new Uint32Array(idx),
    bbox: { min, max },
    selected: true,
  };
}

/** Triángulos de un hexaedro de 8 vértices (índice = bx + 2·by + 4·bz), normales hacia afuera si es convexo. */
const HEX_TRIS = [
  0, 2, 3, 0, 3, 1, // -z
  4, 5, 7, 4, 7, 6, // +z
  0, 1, 5, 0, 5, 4, // -y
  2, 6, 7, 2, 7, 3, // +y
  0, 4, 6, 0, 6, 2, // -x
  1, 3, 7, 1, 7, 5, // +x
];

/**
 * Pirámide truncada (tronco rectangular): base baseL×baseB (x,y) en z = origin[2] con esquina mínima en `origin`;
 * cara superior topL×topB centrada sobre la base, a la cota origin[2] + H. m.
 */
export function makeTruncatedPyramid(
  name: string, baseL: number, baseB: number, topL: number, topB: number, H: number, origin: Vec3 = [0, 0, 0],
): ConcreteBody {
  const [ox, oy, oz] = origin;
  const pos: number[] = [];
  for (let v = 0; v < 8; v++) {
    const top = (v & 4) !== 0;
    const L = top ? topL : baseL, B = top ? topB : baseB;
    const x0 = ox + (baseL - L) / 2, y0 = oy + (baseB - B) / 2;
    pos.push(x0 + (v & 1 ? L : 0), y0 + (v & 2 ? B : 0), oz + (top ? H : 0));
  }
  return makeBody(name, pos, HEX_TRIS, 'Pirámide truncada');
}

/** Área con signo (m²) de un polígono plano; > 0 si es antihorario. */
function signedArea(poly: [number, number][]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

/** Triangulación por ear clipping de un polígono simple antihorario; devuelve tríos de índices del polígono. */
function earClip(poly: [number, number][]): number[] {
  const n = poly.length;
  const rem = Array.from({ length: n }, (_, i) => i);
  const cross = (o: number, a: number, b: number) =>
    (poly[a][0] - poly[o][0]) * (poly[b][1] - poly[o][1]) - (poly[a][1] - poly[o][1]) * (poly[b][0] - poly[o][0]);
  const out: number[] = [];
  let guard = 0;
  while (rem.length > 3 && guard++ < 10 * n * n) {
    let clipped = false;
    for (let r = 0; r < rem.length; r++) {
      const ip = rem[(r + rem.length - 1) % rem.length], ic = rem[r], inx = rem[(r + 1) % rem.length];
      if (cross(ip, ic, inx) <= 1e-12) continue; // vértice cóncavo o colineal
      let inside = false;
      for (const q of rem) {
        if (q === ip || q === ic || q === inx) continue;
        if (cross(ip, ic, q) >= -1e-12 && cross(ic, inx, q) >= -1e-12 && cross(inx, ip, q) >= -1e-12) { inside = true; break; }
      }
      if (inside) continue;
      out.push(ip, ic, inx);
      rem.splice(r, 1);
      clipped = true;
      break;
    }
    if (!clipped) throw new Error('makePrism: el polígono no es simple (no se pudo triangular).');
  }
  if (rem.length === 3) out.push(rem[0], rem[1], rem[2]);
  return out;
}

/** Prisma recto: polígono simple en planta (x,y) extruido H en z desde origin[2]; las coordenadas del polígono se desplazan por origin[0..1]. */
export function makePrism(name: string, polygonXY: [number, number][], H: number, origin: Vec3 = [0, 0, 0]): ConcreteBody {
  if (polygonXY.length < 3) throw new Error('makePrism: se requieren al menos 3 vértices.');
  let poly = polygonXY.map(([x, y]) => [x + origin[0], y + origin[1]] as [number, number]);
  if (signedArea(poly) < 0) poly = poly.slice().reverse();
  const n = poly.length;
  const z0 = origin[2], z1 = origin[2] + H;
  const pos: number[] = [];
  for (const [x, y] of poly) pos.push(x, y, z0);
  for (const [x, y] of poly) pos.push(x, y, z1);
  const idx: number[] = [];
  const tris = earClip(poly);
  for (let t = 0; t < tris.length; t += 3) {
    idx.push(tris[t], tris[t + 2], tris[t + 1]); // fondo: normal -z
    idx.push(n + tris[t], n + tris[t + 1], n + tris[t + 2]); // tapa: normal +z
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(i, j, n + j, i, n + j, n + i); // lateral, normal hacia afuera (polígono antihorario)
  }
  return makeBody(name, pos, idx, 'Prisma');
}

/**
 * Bloque L×B×H (esquina mínima en el origen del modelo) con un hueco interno voidL×voidB×voidH centrado en `voidCenter`
 * (por defecto el centro del bloque). La superficie del hueco lleva normales hacia el hueco.
 */
export function makeHollowBox(
  name: string, L: number, B: number, H: number, voidL: number, voidB: number, voidH: number, voidCenter?: Vec3,
): ConcreteBody {
  const c: Vec3 = voidCenter ?? [L / 2, B / 2, H / 2];
  const lo: Vec3 = [c[0] - voidL / 2, c[1] - voidB / 2, c[2] - voidH / 2];
  const hi: Vec3 = [c[0] + voidL / 2, c[1] + voidB / 2, c[2] + voidH / 2];
  if (lo[0] <= 0 || lo[1] <= 0 || lo[2] <= 0 || hi[0] >= L || hi[1] >= B || hi[2] >= H)
    throw new Error('makeHollowBox: el hueco debe quedar estrictamente dentro del bloque.');
  const pos: number[] = [];
  for (let v = 0; v < 8; v++) pos.push(v & 1 ? L : 0, v & 2 ? B : 0, v & 4 ? H : 0);
  for (let v = 0; v < 8; v++) pos.push(v & 1 ? hi[0] : lo[0], v & 2 ? hi[1] : lo[1], v & 4 ? hi[2] : lo[2]);
  const idx = HEX_TRIS.slice();
  for (let t = 0; t < HEX_TRIS.length; t += 3) idx.push(8 + HEX_TRIS[t], 8 + HEX_TRIS[t + 2], 8 + HEX_TRIS[t + 1]);
  return makeBody(name, pos, idx, 'Bloque con vacío');
}

/** Volumen (m³) de una malla cerrada orientada (teorema de la divergencia). */
export function meshVolume(b: ConcreteBody): number {
  const P = b.positions, T = b.indices;
  let vol = 0;
  for (let t = 0; t < T.length; t += 3) {
    const a = 3 * T[t], bb = 3 * T[t + 1], c = 3 * T[t + 2];
    vol += (P[a] * (P[bb + 1] * P[c + 2] - P[bb + 2] * P[c + 1])
      - P[a + 1] * (P[bb] * P[c + 2] - P[bb + 2] * P[c])
      + P[a + 2] * (P[bb] * P[c + 1] - P[bb + 1] * P[c])) / 6;
  }
  return vol;
}
