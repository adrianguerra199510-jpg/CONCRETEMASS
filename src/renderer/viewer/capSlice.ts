/**
 * Tapa (cap) de una malla triangulada cerrada cortada por el plano z = c: contornos de la sección y su triangulación.
 * Se usa en el visor para tapar las capas recortadas por planos de clipping (etapas de vaciado por capas).
 * Sin dependencias de DOM. Unidades: m.
 */
import { ShapeUtils, Vector2 } from 'three';

type P2 = [number, number];

const Q = 1e5; // cuantización de claves (0.01 mm)
const key = (x: number, y: number) => `${Math.round(x * Q)},${Math.round(y * Q)}`;

/** Contornos cerrados (lazos) de la intersección de la malla con el plano z = c. Los vértices sobre el plano se desplazan 1e-7 m. */
export function sliceLoops(positions: ArrayLike<number>, indices: ArrayLike<number>, c: number): P2[][] {
  const eps = 1e-7;
  const zOf = (v: number) => {
    const z = positions[3 * v + 2] - c;
    return Math.abs(z) < eps ? eps : z; // evita vértices exactamente sobre el plano
  };
  // Segmentos entre puntos de intersección (clave cuantizada)
  const pts = new Map<string, P2>();
  const adj = new Map<string, string[]>();
  const point = (a: number, b: number): string => {
    // orden canónico de los extremos para que las dos caras vecinas calculen el mismo punto
    const ax = positions[3 * a], ay = positions[3 * a + 1], az = positions[3 * a + 2];
    const bx = positions[3 * b], by = positions[3 * b + 1], bz = positions[3 * b + 2];
    let [x0, y0, z0, x1, y1, z1] = [ax, ay, az, bx, by, bz];
    if (x0 > x1 || (x0 === x1 && (y0 > y1 || (y0 === y1 && z0 > z1)))) [x0, y0, z0, x1, y1, z1] = [x1, y1, z1, x0, y0, z0];
    const t = (c - z0) / (z1 - z0);
    const x = x0 + t * (x1 - x0);
    const y = y0 + t * (y1 - y0);
    const k = key(x, y);
    if (!pts.has(k)) pts.set(k, [x, y]);
    return k;
  };
  const link = (a: string, b: string) => {
    if (a === b) return;
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  };
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const v = [indices[i], indices[i + 1], indices[i + 2]];
    const s = v.map((x) => zOf(x) > 0);
    if (s[0] === s[1] && s[1] === s[2]) continue;
    const cut: string[] = [];
    for (let e = 0; e < 3; e++) {
      const a = v[e];
      const b = v[(e + 1) % 3];
      if (s[e] !== s[(e + 1) % 3]) cut.push(point(a, b));
    }
    if (cut.length === 2) link(cut[0], cut[1]);
  }
  // Ensamblar lazos
  const used = new Set<string>();
  const loops: P2[][] = [];
  for (const start of adj.keys()) {
    if (used.has(start)) continue;
    const loop: P2[] = [];
    let cur = start;
    let prev = '';
    for (let guard = 0; guard < 1e6; guard++) {
      used.add(cur);
      loop.push(pts.get(cur)!);
      const next = (adj.get(cur) ?? []).find((n) => n !== prev && !used.has(n));
      if (!next) break;
      prev = cur;
      cur = next;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

const area = (l: P2[]) => {
  let a = 0;
  for (let i = 0; i < l.length; i++) {
    const p = l[i];
    const q = l[(i + 1) % l.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

const inside = (pt: P2, l: P2[]) => {
  let r = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    const [xi, yi] = l[i];
    const [xj, yj] = l[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) r = !r;
  }
  return r;
};

/** Triangula los lazos (anidamiento par = contorno exterior, impar = hueco). Devuelve posiciones xyz (z = c) e índices. */
export function triangulateLoops(loops: P2[][], c: number): { positions: Float32Array; indices: number[] } {
  const sorted = [...loops].sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  const depth = sorted.map((l, i) => sorted.slice(0, i).filter((o) => inside(l[0], o)).length);
  const positions: number[] = [];
  const indices: number[] = [];
  sorted.forEach((outer, i) => {
    if (depth[i] % 2 !== 0) return;
    const holes = sorted.filter((h, k) => depth[k] === depth[i] + 1 && inside(h[0], outer));
    const v2 = (l: P2[]) => l.map((p) => new Vector2(p[0], p[1]));
    const tris = ShapeUtils.triangulateShape(v2(outer), holes.map(v2));
    const flat = [...outer, ...holes.flat()];
    const base = positions.length / 3;
    for (const p of flat) positions.push(p[0], p[1], c);
    for (const t of tris) indices.push(base + t[0], base + t[1], base + t[2]);
  });
  return { positions: new Float32Array(positions), indices };
}
