/**
 * Trazado de tuberías de enfriamiento sobre la MÁSCARA de concreto (ARQUITECTURA 3.1b), válido para cualquier forma
 * (bloques, troncos de pirámide, prismas, elementos con huecos). Unidades SI (m).
 * Criterio de recubrimiento: ACI 207.1R / 207.4R (tuberías de enfriamiento a distancia mínima de las superficies del concreto).
 *
 * Convención de salida: cada circuito es [S0, E0, ..., E1, S1]; el PRIMER y el ÚLTIMO segmento son los stubs (acometida
 * de entrada/salida, un solo segmento recto que atraviesa el concreto y sale `stubLength` de la superficie real).
 * Todos los demás segmentos están dentro de la región factible (recubrimiento ≥ cover respecto a toda superficie).
 */
import {
  CELL_CONCRETE,
  type FaceId,
  type PipeCircuit,
  type PipeLayoutFn,
  type PipeLayoutParams,
  type Vec3,
  type VoxelGrid,
} from '../shared/types';
import { edt3d } from './sensors';
import { presentStages } from './stages';
import { concreteBBox } from './voxelize';

const EPS = 1e-9;
const axisIdx = (f: FaceId): number => (f[1] === 'x' ? 0 : f[1] === 'y' ? 1 : 2);
const faceSign = (f: FaceId): number => (f[0] === '+' ? 1 : -1);

/** n posiciones con paso s centradas en [lo, hi]; si no cabe más de una, una sola al centro. */
function centered(lo: number, hi: number, step: number): number[] {
  const len = hi - lo;
  if (!(len > EPS) || !(step > 0)) return [(lo + hi) / 2];
  const n = Math.floor(len / step + 1e-9) + 1;
  const start = lo + (len - (n - 1) * step) / 2;
  return Array.from({ length: n }, (_, i) => start + i * step);
}

/**
 * Distancia (m) de cada celda de concreto (de la etapa `stage` si se indica) al CENTRO de la celda no-concreto más cercana
 * (aire, hueco, suelo, borde de la malla y celdas de otras etapas). 0 fuera del concreto. EDT euclidiana exacta
 * (Felzenszwalb & Huttenlocher 2012). La distancia a la superficie es ≈ d − dx/2 (caras alineadas con la malla).
 */
export function concreteDistance(grid: VoxelGrid, stage?: number): Float64Array {
  const { nx, ny, nz, mask, dx, stageOf } = grid;
  const member = (c: number) => mask[c] === CELL_CONCRETE && (stage === undefined || !stageOf || stageOf[c] === stage);
  const Px = nx + 2, Py = ny + 2, Pz = nz + 2;
  const src = new Uint8Array(Px * Py * Pz).fill(1);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) if (member(i + nx * (j + ny * k))) src[i + 1 + Px * (j + 1 + Py * (k + 1))] = 0;
  const d2 = edt3d(src, Px, Py, Pz);
  const out = new Float64Array(nx * ny * nz);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const c = i + nx * (j + ny * k);
        if (member(c)) out[c] = Math.sqrt(d2[i + 1 + Px * (j + 1 + Py * (k + 1))]) * dx;
      }
  return out;
}

/** 1 en las celdas no-concreto conectadas (6 vecinos) con el borde de la malla (exterior real; excluye huecos internos). */
function exteriorMask(grid: VoxelGrid): Uint8Array {
  const { nx, ny, nz, mask } = grid;
  const ext = new Uint8Array(nx * ny * nz);
  const q: number[] = [];
  const push = (i: number, j: number, k: number) => {
    const c = i + nx * (j + ny * k);
    if (mask[c] !== CELL_CONCRETE && !ext[c]) { ext[c] = 1; q.push(c); }
  };
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) push(i, j, k);
  while (q.length) {
    const c = q.pop()!;
    const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
    if (i > 0) push(i - 1, j, k);
    if (i < nx - 1) push(i + 1, j, k);
    if (j > 0) push(i, j - 1, k);
    if (j < ny - 1) push(i, j + 1, k);
    if (k > 0) push(i, j, k - 1);
    if (k < nz - 1) push(i, j, k + 1);
  }
  return ext;
}

// ───────────────────────────── búsqueda de caminos en la rejilla ─────────────────────────────

const MOVES2: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
const MOVES3: [number, number, number][] = [...MOVES2, [0, 0, 1], [0, 0, -1]];

/**
 * BFS (4 o 6 vecinos) sobre celdas (i,j,k); en 2D k queda fijo en el de `start`. Reconstruye prefiriendo seguir recto
 * (pocos quiebres). Devuelve las celdas desde start hasta goal, o null si no hay camino.
 */
function bfsPath(
  nx: number, ny: number, nz: number, allowed: (i: number, j: number, k: number) => boolean,
  start: [number, number, number], goal: [number, number, number], is3d: boolean,
): [number, number, number][] | null {
  const moves = is3d ? MOVES3 : MOVES2;
  const D = is3d ? nz : 1;
  const kOff = is3d ? 0 : start[2];
  const id = (i: number, j: number, k: number) => i + nx * (j + ny * (is3d ? k : 0));
  const dist = new Int32Array(nx * ny * D).fill(-1);
  const s = id(start[0], start[1], start[2]), g = id(goal[0], goal[1], goal[2]);
  dist[s] = 0;
  const queue = new Int32Array(nx * ny * D);
  let qh = 0, qt = 0;
  queue[qt++] = s;
  while (qh < qt && dist[g] < 0) {
    const c = queue[qh++];
    const i = c % nx, j = Math.floor(c / nx) % ny, k = is3d ? Math.floor(c / (nx * ny)) : kOff;
    for (const m of moves) {
      const ni = i + m[0], nj = j + m[1], nk = k + m[2];
      if (ni < 0 || nj < 0 || nk < 0 || ni >= nx || nj >= ny || nk >= nz) continue;
      const nc = id(ni, nj, nk);
      if (dist[nc] >= 0 || !allowed(ni, nj, nk)) continue;
      dist[nc] = dist[c] + 1;
      queue[qt++] = nc;
    }
  }
  if (dist[g] < 0) return null;
  const path: [number, number, number][] = [[goal[0], goal[1], goal[2]]];
  let cur: [number, number, number] = [goal[0], goal[1], goal[2]];
  let last = -1;
  while (dist[id(cur[0], cur[1], cur[2])] > 0) {
    const d = dist[id(cur[0], cur[1], cur[2])];
    let pick = -1;
    for (let mi = 0; mi < moves.length; mi++) {
      const m = moves[mi];
      const ni = cur[0] + m[0], nj = cur[1] + m[1], nk = cur[2] + m[2];
      if (ni < 0 || nj < 0 || nk < 0 || ni >= nx || nj >= ny || nk >= nz) continue;
      if (dist[id(ni, nj, nk)] !== d - 1) continue;
      if (mi === last) { pick = mi; break; }
      if (pick < 0) pick = mi;
    }
    const m = moves[pick];
    cur = [cur[0] + m[0], cur[1] + m[1], cur[2] + m[2]];
    last = pick;
    path.push(cur);
  }
  return path.reverse();
}

/** Elimina duplicados consecutivos y puntos colineales intermedios (misma dirección). */
function simplify(pts: Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q[0] - p[0]) < EPS && Math.abs(q[1] - p[1]) < EPS && Math.abs(q[2] - p[2]) < EPS) continue;
    while (out.length >= 2) {
      const a = out[out.length - 2], b = out[out.length - 1];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [p[0] - b[0], p[1] - b[1], p[2] - b[2]];
      const cx = u[1] * v[2] - u[2] * v[1], cy = u[2] * v[0] - u[0] * v[2], cz = u[0] * v[1] - u[1] * v[0];
      const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
      if (Math.abs(cx) < 1e-12 && Math.abs(cy) < 1e-12 && Math.abs(cz) < 1e-12 && dot > 0) out.pop();
      else break;
    }
    out.push(p);
  }
  return out;
}

/** Puntos de esquina para ir de p a q moviendo un eje por vez (x, y, z), sin incluir p ni q. */
function orthoJoin(p: Vec3, q: Vec3): Vec3[] {
  const out: Vec3[] = [];
  const cur: Vec3 = [p[0], p[1], p[2]];
  for (let a = 0; a < 3; a++) {
    if (Math.abs(cur[a] - q[a]) < EPS) continue;
    cur[a] = q[a];
    out.push([cur[0], cur[1], cur[2]]);
  }
  out.pop(); // el último coincide con q
  return out;
}

// ───────────────────────────── trazado por etapa ─────────────────────────────

interface Tramo { y: number; jb: number; u: number; v: number; ent: number; ext: number; }
interface Layer { z: number; k: number; lines: { y: number; jb: number; tramos: Tramo[] }[]; occ: Map<number, Uint8Array>; }
interface Item { t: Tramo; layer: Layer; enterHi: boolean; }

interface Env {
  grid: VoxelGrid;
  p: PipeLayoutParams;
  a: 0 | 1;
  b: 0 | 1;
  ext: Uint8Array;
}

/** Circuitos (polilíneas internas, sin stubs) de la región factible de una etapa (o de todo el concreto si stage = undefined). */
function layoutRegion(env: Env, stage: number | undefined): Vec3[][] {
  const { grid, p, a, b } = env;
  const { nx, ny, nz, dx, origin: org } = grid;
  const dist = concreteDistance(grid, stage);
  // Región factible: distancia centro-a-centro d a cualquier no-concreto ≥ cover, es decir, distancia a la superficie
  // d − dx/2 ≥ cover − dx/2 (tolerancia de discretización de dx/2). Los extremos de cada rango se refinan por interpolación
  // (ver `ends`), de modo que en caras alineadas con la malla el recubrimiento es exactamente cover. ACI 207.1R.
  const thr = Math.max(p.cover, 0) - EPS;
  const F = new Uint8Array(nx * ny * nz);
  for (let c = 0; c < F.length; c++) if (dist[c] > 0 && dist[c] >= thr) F[c] = 1;
  const nn = [nx, ny, nz];
  const cellOf = (v: number, ax: number) => Math.floor((v - org[ax]) / dx + 1e-9);
  const center = (i: number, ax: number) => org[ax] + (i + 0.5) * dx;
  const na = nn[a], nb = nn[b];
  const cellIdx = (ia: number, ib: number, k: number) => (a === 0 ? ia + nx * (ib + ny * k) : ib + nx * (ia + ny * k));
  const feas = (ia: number, ib: number, k: number) => ia >= 0 && ib >= 0 && k >= 0 && ia < na && ib < nb && k < nz && F[cellIdx(ia, ib, k)] === 1;
  const feasPoint = (pt: Vec3) => feas(cellOf(pt[a], a), cellOf(pt[b], b), cellOf(pt[2], 2));
  const mk = (av: number, bv: number, z: number): Vec3 => { const q: Vec3 = [0, 0, z]; q[a] = av; q[b] = bv; return q; };
  const segFeasible = (p0: Vec3, p1: Vec3): boolean => {
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
    const n = Math.max(1, Math.ceil(len / (dx / 4)));
    for (let m = 0; m <= n; m++) {
      const t = m / n;
      if (!feasPoint([p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, p0[2] + (p1[2] - p0[2]) * t])) return false;
    }
    return true;
  };

  // Extremos de un rango factible a lo largo de `ax`, entre las celdas extremas eLo y eHi (índices reales i,j,k). Se interpola
  // linealmente la distancia d entre la celda infeasible vecina y la extrema hasta d = cover + dx/2 (distancia a la
  // superficie = cover); en caras alineadas con la malla da exactamente cover. El resultado queda dentro de celdas factibles.
  const idxOf = (c: number[]) => c[0] + nx * (c[1] + ny * c[2]);
  const inGrid = (c: number[]) => c[0] >= 0 && c[1] >= 0 && c[2] >= 0 && c[0] < nx && c[1] < ny && c[2] < nz;
  const distAt = (c: number[]) => (inGrid(c) ? dist[idxOf(c)] : 0);
  const feasIdx = (c: number[]) => inGrid(c) && F[idxOf(c)] === 1;
  const strict = Math.max(p.cover, 0) + dx / 2;
  const ends = (eLo: number[], eHi: number[], ax: number): [number, number] => {
    const one = (e: number[], sgn: number): number => {
      const nb2 = e.slice();
      nb2[ax] -= sgn; // vecino hacia afuera del rango
      const De = distAt(e), Dn = distAt(nb2);
      const cE = center(e[ax], ax);
      let x = cE;
      if (De > Dn) {
        const frac = Math.max(0, (strict - Dn) / (De - Dn));
        x = center(nb2[ax], ax) + sgn * dx * frac;
      }
      x = Math.min(cE + dx / 2, Math.max(cE - dx / 2, x));
      const t = e.slice();
      t[ax] = Math.floor((x - org[ax]) / dx + 1e-9);
      return feasIdx(t) ? x : cE;
    };
    const lo = one(eLo, 1), hi = one(eHi, -1);
    return lo <= hi ? [lo, hi] : [(lo + hi) / 2, (lo + hi) / 2];
  };

  // Rango z factible y capas.
  let kmin = nz, kmax = -1;
  let cLo: number[] = [0, 0, 0], cHi: number[] = [0, 0, 0];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        if (F[i + nx * (j + ny * k)]) {
          if (k < kmin) { kmin = k; cLo = [i, j, k]; }
          if (k > kmax) { kmax = k; cHi = [i, j, k]; }
        }
  if (kmax < 0) return [];
  const zs = centered(...ends(cLo, cHi, 2), p.layerSpacing);

  const buildLayer = (z: number): Layer | null => {
    const k = cellOf(z, 2);
    let jlo = nb, jhi = -1;
    let eLo: number[] = [0, 0, k], eHi: number[] = [0, 0, k];
    for (let ib = 0; ib < nb; ib++)
      for (let ia = 0; ia < na; ia++)
        if (feas(ia, ib, k)) {
          if (ib < jlo) { jlo = ib; eLo = a === 0 ? [ia, ib, k] : [ib, ia, k]; }
          if (ib > jhi) { jhi = ib; eHi = a === 0 ? [ia, ib, k] : [ib, ia, k]; }
          break;
        }
    if (jhi < 0) return null;
    const ys = centered(...ends(eLo, eHi, b), p.spacing);
    const lines: Layer['lines'] = [];
    for (const y of ys) {
      const jb = cellOf(y, b);
      const tramos: Tramo[] = [];
      let ia = 0;
      while (ia < na) {
        if (!feas(ia, jb, k)) { ia++; continue; }
        let i1 = ia;
        while (feas(i1 + 1, jb, k)) i1++;
        const u = center(ia, a), v = center(i1, a);
        if (v - u >= 2 * dx - EPS) {
          const [tu, tv] = ends(a === 0 ? [ia, jb, k] : [jb, ia, k], a === 0 ? [i1, jb, k] : [jb, i1, k], a);
          tramos.push({ y, jb, u: tu, v: tv, ent: tu, ext: tv });
        }
        ia = i1 + 1;
      }
      if (tramos.length) lines.push({ y, jb, tramos });
    }
    return lines.length ? { z, k, lines, occ: new Map() } : null;
  };

  /** Celdas ocupadas (por tramos de la capa, con margen de r celdas en el eje de apilado). */
  const occupancy = (layer: Layer, r: number): Uint8Array => {
    let o = layer.occ.get(r);
    if (o) return o;
    o = new Uint8Array(na * nb);
    for (const ln of layer.lines)
      for (const t of ln.tramos)
        for (let ia = cellOf(t.u, a); ia <= cellOf(t.v, a); ia++)
          for (let ib = Math.max(0, ln.jb - r); ib <= Math.min(nb - 1, ln.jb + r); ib++) o[ia + na * ib] = 1;
    layer.occ.set(r, o);
    return o;
  };

  const rTier = Math.max(0, Math.ceil(p.spacing / (2 * dx)) - 1);

  /** Camino 2D en la capa (celdas factibles, evitando tramos con margen); puntos intermedios (sin extremos). */
  const route2d = (layer: Layer, from: Vec3, to: Vec3): Vec3[] | null => {
    const k = layer.k;
    const sa = cellOf(from[a], a), sb = cellOf(from[b], b), ga = cellOf(to[a], a), gb = cellOf(to[b], b);
    for (const r of [rTier, 0, -1]) {
      const occ = r >= 0 ? occupancy(layer, r) : null;
      const free = r + 1;
      const allowed = (i: number, j: number, kk: number) => {
        const ia = a === 0 ? i : j, ib = a === 0 ? j : i;
        if (!feas(ia, ib, kk)) return false;
        if (!occ || !occ[ia + na * ib]) return true;
        return (Math.abs(ia - sa) <= free && Math.abs(ib - sb) <= free) || (Math.abs(ia - ga) <= free && Math.abs(ib - gb) <= free);
      };
      const toIJ = (ia: number, ib: number): [number, number, number] => (a === 0 ? [ia, ib, k] : [ib, ia, k]);
      const path = bfsPath(nx, ny, nz, allowed, toIJ(sa, sb), toIJ(ga, gb), false);
      if (!path) continue;
      const pts: Vec3[] = [from];
      for (const c of path) pts.push([org[0] + (c[0] + 0.5) * dx, org[1] + (c[1] + 0.5) * dx, layer.z]);
      pts.push(to);
      return joinOrtho(pts);
    }
    return null;
  };

  /** Une una lista de puntos con esquinas ortogonales y devuelve solo los intermedios simplificados. */
  const joinOrtho = (pts: Vec3[]): Vec3[] => {
    const all: Vec3[] = [pts[0]];
    for (let i = 1; i < pts.length; i++) { all.push(...orthoJoin(all[all.length - 1], pts[i])); all.push(pts[i]); }
    const s = simplify(all);
    return s.slice(1, s.length - 1);
  };

  /** Subida entre capas: columna recta, columna + camino 2D en la capa destino, o BFS 3D. Puntos intermedios. */
  const route3d = (from: Vec3, to: Vec3, dest: Layer): Vec3[] | null => {
    if (segFeasible(from, [from[0], from[1], to[2]])) {
      const top: Vec3 = [from[0], from[1], to[2]];
      if (Math.abs(top[a] - to[a]) < EPS && Math.abs(top[b] - to[b]) < EPS) return [];
      const r2 = route2d(dest, top, to);
      if (r2) return joinOrtho([from, top, ...r2, to]);
    }
    const toC = (q: Vec3): [number, number, number] => { const c: [number, number, number] = [0, 0, 0]; c[a] = cellOf(q[a], a); c[b] = cellOf(q[b], b); c[2] = cellOf(q[2], 2); return c; };
    const s = toC(from), g = toC(to);
    const path = bfsPath(nx, ny, nz, (i, j, k) => F[i + nx * (j + ny * k)] === 1, [s[0], s[1], s[2]] as [number, number, number], [g[0], g[1], g[2]] as [number, number, number], true);
    if (!path) return null;
    const pts: Vec3[] = [from, ...path.map((c) => [org[0] + (c[0] + 0.5) * dx, org[1] + (c[1] + 0.5) * dx, org[2] + (c[2] + 0.5) * dx] as Vec3), to];
    return joinOrtho(pts);
  };

  // Orden de líneas y lado de inicio de una capa según las caras de entrada/salida.
  const inAx = axisIdx(p.inletFace), outAx = axisIdx(p.outletFace);
  const firstLayerRule = (n: number): { ascending: boolean; startHi: boolean } => {
    let ascending = true;
    if (inAx === b) ascending = faceSign(p.inletFace) < 0;
    else if (outAx === b) ascending = faceSign(p.outletFace) > 0;
    let startHi = false;
    if (inAx === a) startHi = faceSign(p.inletFace) > 0;
    else if (outAx === a) {
      const endHi = faceSign(p.outletFace) > 0;
      startHi = n % 2 === 1 ? !endHi : endHi;
    }
    return { ascending, startHi };
  };

  /** Secuencia ordenada de tramos de una capa (alternando sentido por línea). */
  const sequence = (layer: Layer, ascending: boolean, startHi: boolean): Item[] => {
    const lines = ascending ? layer.lines.slice() : layer.lines.slice().reverse();
    const seq: Item[] = [];
    lines.forEach((ln, idx) => {
      const enterHi = idx % 2 === 0 ? startHi : !startHi;
      const ts = ln.tramos.slice().sort((p0, q0) => (enterHi ? q0.u - p0.u : p0.u - q0.u));
      for (const t of ts) {
        t.ent = enterHi ? t.v : t.u;
        t.ext = enterHi ? t.u : t.v;
        seq.push({ t, layer, enterHi });
      }
    });
    return seq;
  };

  const entryPt = (it: Item): Vec3 => mk(it.t.ent, it.t.y, it.layer.z);
  const exitPt = (it: Item): Vec3 => mk(it.t.ext, it.t.y, it.layer.z);

  /**
   * Conexión del tramo `pr` con el siguiente `it`. Devuelve los puntos intermedios entre exitPt(pr) y entryPt(it), o null
   * si no hay camino factible. Puede recortar pr.ext e it.ent (retorno ortogonal directo).
   */
  const connect = (pr: Item, it: Item): Vec3[] | null => {
    const z = it.layer.z;
    if (pr.layer !== it.layer) return route3d(exitPt(pr), entryPt(it), it.layer);
    if (pr.t.jb !== it.t.jb && pr.enterHi !== it.enterHi) {
      // Retorno ortogonal directo a una coordenada común dentro de ambos intervalos.
      const hi = !pr.enterHi; // lado de salida
      const c = hi ? Math.min(pr.t.ext, it.t.ent) : Math.max(pr.t.ext, it.t.ent);
      const okLen = (hi ? c - pr.t.ent : pr.t.ent - c) >= dx - EPS && (hi ? c - it.t.ext : it.t.ext - c) >= dx - EPS;
      if (okLen && segFeasible(mk(c, pr.t.y, z), mk(c, it.t.y, z))) {
        pr.t.ext = c;
        it.t.ent = c;
        return [];
      }
    }
    return route2d(it.layer, exitPt(pr), entryPt(it));
  };

  /**
   * Cierra un circuito en el tramo `last`: agrega su punto de salida. Si la cara de salida es ±a y el tramo termina en el lado
   * opuesto, se conecta POR DENTRO de la región factible (BFS 2D en la capa, evitando tramos) hasta la celda libre más cercana
   * a la cara de salida; desde ahí sale el stub recto (nunca se rodea por fuera del concreto).
   */
  const finish = (cur: Vec3[], last: Item): void => {
    cur.push(exitPt(last));
    if (outAx !== a) return;
    const sg = faceSign(p.outletFace);
    const exitHi = !last.enterHi;
    if (exitHi === sg > 0) return;
    const layer = last.layer;
    const from = exitPt(last);
    // Dominio de los tramos de la capa: el destino se recorta a él (recubrimiento exacto en caras alineadas con la malla).
    let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
    for (const ln of layer.lines) {
      bMin = Math.min(bMin, ln.y); bMax = Math.max(bMax, ln.y);
      for (const t of ln.tramos) { aMin = Math.min(aMin, t.u); aMax = Math.max(aMax, t.v); }
    }
    for (const r of [rTier, 0]) {
      const occ = occupancy(layer, r);
      let best: [number, number] | null = null;
      for (let ib = 0; ib < nb; ib++)
        for (let ia = 0; ia < na; ia++) {
          if (!feas(ia, ib, layer.k) || occ[ia + na * ib]) continue;
          if (center(ia, a) - dx / 2 > aMax || center(ia, a) + dx / 2 < aMin || center(ib, b) - dx / 2 > bMax || center(ib, b) + dx / 2 < bMin) continue;
          if (!best || sg * (ia - best[0]) > 0 || (ia === best[0] && Math.abs(center(ib, b) - from[b]) < Math.abs(center(best[1], b) - from[b]))) best = [ia, ib];
        }
      if (!best) continue;
      const target = mk(Math.min(aMax, Math.max(aMin, center(best[0], a))), Math.min(bMax, Math.max(bMin, center(best[1], b))), layer.z);
      const mid = route2d(layer, from, target);
      if (mid) {
        // Los centros de celda pueden exceder el dominio refinado: se recortan (el trazado sigue ortogonal y en las mismas celdas).
        const cl = (q: Vec3): Vec3 => { const o: Vec3 = [q[0], q[1], q[2]]; o[a] = Math.min(aMax, Math.max(aMin, q[a])); o[b] = Math.min(bMax, Math.max(bMin, q[b])); return o; };
        cur.push(...mid.map(cl), target);
        return;
      }
    }
  };

  /** Recorre una secuencia generando circuitos (nuevo circuito donde no hay camino). */
  const build = (seq: Item[], cur: Vec3[], out: Vec3[][], extend = true): Vec3[] => {
    let prev: Item | null = null;
    for (const it of seq) {
      if (prev) {
        const mid = connect(prev, it);
        if (mid === null) {
          finish(cur, prev);
          out.push(cur);
          cur = [];
        } else {
          cur.push(exitPt(prev), ...mid);
        }
      }
      cur.push(entryPt(it));
      prev = it;
    }
    if (prev) { if (extend) finish(cur, prev); else cur.push(exitPt(prev)); }
    return cur;
  };

  const layers: Layer[] = [];
  for (const z of zs) {
    const l = buildLayer(z);
    if (l) layers.push(l);
  }
  const result: Vec3[][] = [];
  if (!layers.length) return result;

  if (p.circuitMode === 'perLayer') {
    for (const layer of layers) {
      const { ascending, startHi } = firstLayerRule(layer.lines.length);
      const cur = build(sequence(layer, ascending, startHi), [], result);
      if (cur.length) result.push(cur);
    }
  } else {
    // Orden de capas: arrancar en la capa más cercana a la cara de entrada (o terminar en la de salida) si es ±z.
    let ordered = layers;
    if ((inAx === 2 && faceSign(p.inletFace) > 0) || (inAx !== 2 && outAx === 2 && faceSign(p.outletFace) < 0)) ordered = layers.slice().reverse();
    let cur: Vec3[] = [];
    let prevLast: Item | null = null;
    for (const layer of ordered) {
      let ascending: boolean, startHi: boolean;
      if (!prevLast) ({ ascending, startHi } = firstLayerRule(layer.lines.length));
      else {
        // La nueva capa arranca en el lado y la línea más cercanos al final de la anterior.
        startHi = !prevLast.enterHi;
        const ye = prevLast.t.y;
        ascending = Math.abs(layer.lines[0].y - ye) <= Math.abs(layer.lines[layer.lines.length - 1].y - ye);
      }
      const seq = sequence(layer, ascending, startHi);
      if (prevLast) {
        const mid = connect(prevLast, seq[0]);
        if (mid === null) {
          finish(cur, prevLast);
          result.push(cur);
          cur = [];
        } else cur.push(exitPt(prevLast), ...mid);
      }
      cur = build(seq, cur, result, false);
      // build() ya agregó el punto de salida del último tramo; se retira para que la conexión siguiente lo agregue.
      prevLast = seq[seq.length - 1];
      cur.pop();
    }
    if (prevLast) {
      finish(cur, prevLast);
      result.push(cur);
    }
  }
  return result.map(simplify).filter((c) => c.length >= 2);
}

// ───────────────────────────── stubs ─────────────────────────────

interface Seg { lo: Vec3; hi: Vec3; circuit: number; }

const segBox = (p0: Vec3, p1: Vec3): { lo: Vec3; hi: Vec3 } => ({
  lo: [Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.min(p0[2], p1[2])],
  hi: [Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1]), Math.max(p0[2], p1[2])],
});

/** Distancia mínima entre dos segmentos ortogonales a los ejes (como cajas degeneradas), m. */
function boxGap(a: { lo: Vec3; hi: Vec3 }, b: { lo: Vec3; hi: Vec3 }): number {
  let s = 0;
  for (let i = 0; i < 3; i++) {
    const g = Math.max(a.lo[i], b.lo[i]) - Math.min(a.hi[i], b.hi[i]);
    if (g > 0) s += g * g;
  }
  return Math.sqrt(s);
}

/** Stubs de entrada y salida (un segmento recto cada uno) sobre las polilíneas internas de todos los circuitos. */
function addStubs(env: Env, inner: Vec3[][]): Vec3[][] {
  const { grid, p, ext } = env;
  const { nx, ny, nz, dx, origin: org } = grid;
  const bb = concreteBBox(grid);
  const segs: Seg[] = [];
  inner.forEach((pts, ci) => {
    for (let q = 1; q < pts.length; q++) segs.push({ ...segBox(pts[q - 1], pts[q]), circuit: ci });
  });

  /** Coordenada de la superficie real por donde un rayo desde `from` sale al exterior, y longitud recorrida dentro. */
  const rayExit = (from: Vec3, axis: number, sign: number): number => {
    const dims = [nx, ny, nz];
    const c = [0, 1, 2].map((ax) => Math.min(dims[ax] - 1, Math.max(0, Math.floor((from[ax] - org[ax]) / dx + 1e-9))));
    for (;;) {
      if (ext[c[0] + nx * (c[1] + ny * c[2])]) return org[axis] + (sign > 0 ? c[axis] : c[axis] + 1) * dx;
      c[axis] += sign;
      if (c[axis] < 0) return org[axis];
      if (c[axis] >= dims[axis]) return org[axis] + dims[axis] * dx;
    }
  };
  const clearance = Math.min(p.spacing / 2, 0.5);
  const clear = (a0: Vec3, a1: Vec3, ci: number, ownSeg: [Vec3, Vec3]): boolean => {
    const bx = segBox(a0, a1);
    const own = segBox(ownSeg[0], ownSeg[1]);
    for (const s of segs) {
      if (s.circuit === ci && s.lo.every((v, i) => Math.abs(v - own.lo[i]) < EPS) && s.hi.every((v, i) => Math.abs(v - own.hi[i]) < EPS)) continue;
      if (boxGap(bx, s) < clearance - EPS) return false;
    }
    return true;
  };

  const stubFor = (pts: Vec3[], ci: number, atStart: boolean, face: FaceId): void => {
    const axis = axisIdx(face), sign = faceSign(face);
    const e = atStart ? 0 : pts.length - 1;
    const nb = atStart ? 1 : pts.length - 2;
    const P0 = pts[e], P1 = pts[nb];
    const len = Math.hypot(P1[0] - P0[0], P1[1] - P0[1], P1[2] - P0[2]);
    const dir: Vec3 = [(P1[0] - P0[0]) / len, (P1[1] - P0[1]) / len, (P1[2] - P0[2]) / len]; // desde el extremo hacia dentro
    const dn = dir[axis] * sign; // > 0: el tramo avanza hacia la cara (el stub retrocedería sobre el tramo)
    const stubEnd = (anchor: Vec3, ax: number, sg: number): Vec3 => {
      const q: Vec3 = [anchor[0], anchor[1], anchor[2]];
      q[ax] = rayExit(anchor, ax, sg) + sg * p.stubLength;
      return q;
    };
    let best: { anchor: Vec3; end: Vec3; t: number } | null = null;
    if (dn <= 1e-9) {
      // Desplazamiento lateral del punto de salida a lo largo del último/primer tramo (dentro del tramo).
      for (let t = 0; t < len - EPS && !best; t += dx) {
        const anchor: Vec3 = [P0[0] + dir[0] * t, P0[1] + dir[1] * t, P0[2] + dir[2] * t];
        const end = stubEnd(anchor, axis, sign);
        if (clear(anchor, end, ci, [P0, P1])) best = { anchor, end, t };
      }
      if (!best) best = { anchor: P0, end: stubEnd(P0, axis, sign), t: 0 };
    } else {
      // Último recurso (no hubo conexión interior): acometida recta por el costado, un solo segmento.
      const other = [0, 1].find((ax) => ax !== axis && Math.abs(dir[ax]) < 0.5) ?? (axis === 0 ? 1 : 0);
      const mean = pts.reduce((sum, q) => sum + q[other], 0) / pts.length;
      const sg = P0[other] >= mean ? 1 : -1;
      best = { anchor: P0, end: stubEnd(P0, other, sg), t: 0 };
    }
    const rest = best.t > 0 ? [best.anchor] : [];
    if (atStart) pts.splice(0, 1, best.end, ...(best.t > 0 ? rest : [P0]));
    else pts.splice(pts.length - 1, 1, ...(best.t > 0 ? rest : [P0]), best.end);
  };

  return inner.map((pts, ci) => {
    const c = pts.map((q) => [...q] as Vec3);
    stubFor(c, ci, true, p.inletFace);
    stubFor(c, ci, false, p.outletFace);
    return c;
  });
}

/**
 * Trazado en serpentín sobre la máscara (ver cabecera). Por etapa cuando grid.stageOf tiene más de una etapa con concreto
 * (ids E{s+1}-C{n}, circuit.stage = s); si no, ids C{n} y stage = etapa única (0 por defecto).
 */
export const generatePipeLayout: PipeLayoutFn = (grid: VoxelGrid, params: PipeLayoutParams): PipeCircuit[] => {
  if (!(grid.nx > 0)) return [];
  const present = presentStages(grid);
  const staged = present.length > 1;
  const a: 0 | 1 = params.runAxis === 'x' ? 0 : 1;
  const env: Env = { grid, p: params, a, b: a === 0 ? 1 : 0, ext: exteriorMask(grid) };
  const regions: (number | undefined)[] = staged ? present : [undefined];
  const out: PipeCircuit[] = [];
  for (const s of regions) {
    const stage = s !== undefined ? s : present.length === 1 ? present[0] : 0;
    const inner = layoutRegion(env, s);
    const withStubs = addStubs(env, inner);
    withStubs.forEach((points, n) => out.push({ id: staged ? `E${stage + 1}-C${n + 1}` : `C${n + 1}`, points, stage }));
  }
  return out;
};

export interface PipeViolation { circuitId: string; point: Vec3; distance: number; }

/**
 * Verifica que cada segmento interno (todos salvo el primero y el último = stubs) está dentro del concreto (de la etapa del
 * circuito) con recubrimiento ≥ cover − dx/2 (tolerancia de discretización). Muestrea cada dx/4. `distance` es la distancia
 * estimada a la superficie, m (distancia al centro del no-concreto más cercano − dx/2).
 */
export function validatePipeLayout(
  grid: VoxelGrid, circuits: PipeCircuit[], params: Pick<PipeLayoutParams, 'cover'>,
): { ok: boolean; violations: PipeViolation[] } {
  const { nx, ny, nz, dx, origin: org } = grid;
  const staged = presentStages(grid).length > 1;
  const cache = new Map<number | undefined, Float64Array>();
  const violations: PipeViolation[] = [];
  for (const c of circuits) {
    const key = staged ? c.stage ?? 0 : undefined;
    let dist = cache.get(key);
    if (!dist) { dist = concreteDistance(grid, key); cache.set(key, dist); }
    // Stubs: solo el primer y el último segmento.
    const q0 = 1, q1 = c.points.length - 2;
    for (let q = q0 + 1; q <= q1; q++) {
      const p0 = c.points[q - 1], p1 = c.points[q];
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const n = Math.max(1, Math.ceil(len / (dx / 4)));
      for (let m = 0; m <= n; m++) {
        const t = m / n;
        const pt: Vec3 = [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, p0[2] + (p1[2] - p0[2]) * t];
        const i = Math.floor((pt[0] - org[0]) / dx + 1e-9), j = Math.floor((pt[1] - org[1]) / dx + 1e-9), k = Math.floor((pt[2] - org[2]) / dx + 1e-9);
        const inside = i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz;
        const d = inside ? dist[i + nx * (j + ny * k)] : 0;
        const surf = d > 0 ? d - dx / 2 : -dx / 2;
        // d ≥ cover  ⇔  distancia a la superficie ≥ cover − dx/2
        if (!(d > 0) || d < params.cover - EPS) {
          if (violations.length < 200) violations.push({ circuitId: c.id, point: pt, distance: surf });
        }
      }
    }
  }
  return { ok: violations.length === 0, violations };
}
