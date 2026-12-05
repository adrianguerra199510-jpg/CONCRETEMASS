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

/** Elimina duplicados consecutivos, puntos colineales intermedios y retrocesos sobre la misma recta. */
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
      if (Math.abs(cx) < 1e-12 && Math.abs(cy) < 1e-12 && Math.abs(cz) < 1e-12 && (dot > 0 || dot < 0)) out.pop(); // colineales (también retrocesos): se sustituye por el segmento directo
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
interface Layer {
  z: number; k: number; lines: { y: number; jb: number; tramos: Tramo[] }[]; occ: Map<number, Uint8Array>;
  /** Franjas (de la misma capa) hermanas, incluida esta: sus tramos son obstáculos para el despeje. Se comparte por referencia. */
  sib?: Layer[];
}
/** Circuito interno (sin stubs) con su ubicación y las caras de entrada/salida que debe respetar. */
interface InnerCircuit { pts: Vec3[]; layer: number; band: number; inF: FaceId; outF: FaceId; }
interface Item { t: Tramo; layer: Layer; enterHi: boolean; }

interface Env {
  grid: VoxelGrid;
  p: PipeLayoutParams;
  a: 0 | 1;
  b: 0 | 1;
  ext: Uint8Array;
  /** Despeje mínimo entre ejes de tuberías no adyacentes, m. */
  dmin: number;
  warnings: string[];
}

/** Circuitos (polilíneas internas, sin stubs) de la región factible de una etapa (o de todo el concreto si stage = undefined). */
function layoutRegion(env: Env, stage: number | undefined): InnerCircuit[] {
  const { grid, p, a, b } = env;
  const { nx, ny, nz, dx, origin: org } = grid;
  const dist = concreteDistance(grid, stage);
  void 0;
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

  // Caras de entrada/salida del circuito en construcción (cambian con la alternancia del sentido del agua).
  let inF: FaceId = p.inletFace, outF: FaceId = p.outletFace;
  let inAx = axisIdx(inF), outAx = axisIdx(outF);
  const setFaces = (i: FaceId, o: FaceId) => { inF = i; outF = o; inAx = axisIdx(i); outAx = axisIdx(o); };
  const parityOf = (i: FaceId, o: FaceId): boolean | null => (axisIdx(i) === a && axisIdx(o) === a ? faceSign(i) !== faceSign(o) : null);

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

  /** Líneas con tramos (intervalos factibles contiguos de longitud ≥ 2·dx) de las posiciones `ys` de la capa de celda k. */
  const makeLines = (ys: number[], k: number): Layer['lines'] => {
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
    return lines;
  };

  /** Posiciones de línea de una capa (cota z) y las posiciones con tramos (F), antes de dividir en franjas. */
  interface LayerBase { z: number; k: number; yLo: number; yHi: number; ys0: number[]; F: number[]; }
  const baseOf = (z: number): LayerBase | null => {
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
    const [yLo, yHi] = ends(eLo, eHi, b);
    const ys0 = centered(yLo, yHi, p.spacing);
    const F: number[] = [];
    makeLines(ys0, k).forEach((ln) => F.push(ys0.findIndex((y) => y === ln.y)));
    return F.length ? { z, k, yLo, yHi, ys0, F } : null;
  };
  /** Nº de franjas efectivo de una capa: cada franja necesita ≥ 2 líneas factibles. */
  const bandsOf = (base: LayerBase, kReq: number): number => Math.max(1, Math.min(kReq, Math.floor(base.F.length / 2)));

  /**
   * Franja `bj` de `kEff` de la capa: las líneas FACTIBLES se reparten en kEff grupos contiguos con nº lo más parejo posible
   * (los primeros reciben una línea más). Las franjas extremas llegan hasta el borde factible de la capa.
   * Planificación de paridad: con entrada y salida sobre el eje de los tramos, el serpentín debe terminar del lado de la salida:
   * nº de líneas impar si están en caras opuestas, par si es la misma. Se ajusta el nº de líneas de la franja modificando el
   * espaciamiento (preferentemente reduciéndolo; nunca aumentándolo más de 10 %).
   */
  const buildBand = (base: LayerBase, kEff: number, bj: number, wantOdd: boolean | null): Layer | null => {
    const { k, ys0, F } = base;
    const n0 = ys0.length;
    const per = Math.floor(F.length / kEff), extra = F.length % kEff;
    const g0 = bj * per + Math.min(bj, extra);
    const g1 = g0 + per + (bj < extra ? 1 : 0) - 1;
    const i0 = bj === 0 ? 0 : F[g0], i1 = bj === kEff - 1 ? n0 - 1 : F[g1];
    let ys = ys0.slice(i0, i1 + 1);
    const lo = bj === 0 ? base.yLo : ys0[i0], hi = bj === kEff - 1 ? base.yHi : ys0[i1];
    if (wantOdd !== null && hi - lo > EPS) {
      const n = ys.length;
      if ((n % 2 === 1) !== wantOdd) {
        const R = hi - lo;
        const cands: number[] = [];
        if (R / n >= dmin - EPS) cands.push(n + 1); // espaciamiento R/n < actual
        if (n >= 3 && R / (n - 2) <= 1.1 * p.spacing + EPS) cands.push(n - 1);
        if (n === 2 && wantOdd && kEff === 1) cands.push(1);
        cands.sort((x, y) => Math.abs(R / (x - 1 || 1) - p.spacing) - Math.abs(R / (y - 1 || 1) - p.spacing));
        if (cands.length) {
          const m = cands[0];
          ys = m === 1 ? [(lo + hi) / 2] : Array.from({ length: m }, (_, i) => lo + (i * R) / (m - 1));
        }
      }
    }
    const lines = makeLines(ys, k);
    return lines.length ? { z: base.z, k, lines, occ: new Map() } : null;
  };

  /**
   * Todas las franjas de una capa a la vez (perLayer). Si todas las posiciones de línea tienen tramos, se planifica el nº TOTAL
   * de líneas N ∈ {n, n±1, n±2} y el reparto en franjas casi parejas con la paridad que exige el sentido de cada circuito
   * (`reqs[j]`: true = impar, false = par, null = libre): se prefiere el N cuyo espaciamiento R/(N−1) más se acerca al pedido
   * (≥ dmin; nunca > 110 % del pedido) y el reparto que menos se aparta del parejo (±1 línea por franja). Con k = 1 reproduce
   * exactamente la planificación de paridad de una sola serpentina. En formas irregulares (líneas sin tramos) se ajusta cada
   * franja por separado (buildBand).
   */
  const buildBands = (base: LayerBase, kEff: number, reqs: (boolean | null)[]): (Layer | null)[] => {
    const n = base.ys0.length;
    const local = () => reqs.map((r, bj) => buildBand(base, kEff, bj, r));
    if (base.F.length !== n) return local();
    const R = base.yHi - base.yLo;
    const minS = kEff === 1 ? 1 : 2;
    const sizesFor = (N: number): number[] | null => {
      const per = Math.floor(N / kEff), ex = N % kEff;
      const s0 = Array.from({ length: kEff }, (_, j) => per + (j < ex ? 1 : 0));
      let best: number[] | null = null, bestCost = Infinity;
      const total = 3 ** kEff;
      for (let code = 0; code < total; code++) {
        let c = code, sum = 0, cost = 0, ok = true;
        const sz: number[] = [];
        for (let j = 0; j < kEff; j++) {
          const d = (c % 3) - 1; c = Math.floor(c / 3);
          const v = s0[j] + d;
          if (v < minS || (reqs[j] !== null && (v % 2 === 1) !== reqs[j])) { ok = false; break; }
          sz.push(v); sum += d; cost += Math.abs(d) * 1000 + (v - N / kEff) ** 2;
        }
        if (ok && sum === 0 && cost < bestCost) { best = sz; bestCost = cost; }
      }
      return best;
    };
    const spOf = (N: number) => (N === n ? p.spacing : N === 1 ? R : R / (N - 1));
    const cands = [n, n + 1, n - 1, n + 2, n - 2].filter((N) => {
      if (N === n) return true;
      if (R <= EPS || N < minS * kEff) return false;
      if (N === 1) return n === 2;
      return N > n ? spOf(N) >= dmin - EPS : spOf(N) <= 1.1 * p.spacing + EPS;
    }).sort((x, y) => Math.abs(spOf(x) - p.spacing) - Math.abs(spOf(y) - p.spacing));
    for (const N of cands) {
      const sz = sizesFor(N);
      if (!sz) continue;
      const ys = N === n ? base.ys0 : N === 1 ? [(base.yLo + base.yHi) / 2] : Array.from({ length: N }, (_, i) => base.yLo + (i * R) / (N - 1));
      let at = 0;
      return sz.map((m) => {
        const lines = makeLines(ys.slice(at, at + m), base.k);
        at += m;
        return lines.length ? { z: base.z, k: base.k, lines, occ: new Map() } : null;
      });
    }
    return local();
  };

  const dmin = env.dmin;
  /** Distancia (m) entre el punto (ca, cb) de la capa y el tramo (intervalo [lo,hi] en a, línea y). */
  const distTo = (ca: number, cb: number, lo: number, hi: number, y: number) => Math.hypot(Math.max(0, lo - ca, ca - hi), cb - y);
  /** Cajas (a0,a1,y) de todos los tramos de la capa con sus extremos actuales. */
  const tramoBoxes = (layer: Layer, skip: Tramo[] = []) => {
    const out: { lo: number; hi: number; y: number }[] = [];
    for (const l of layer.sib ?? [layer])
      for (const ln of l.lines) for (const t of ln.tramos) if (!skip.includes(t)) out.push({ lo: Math.min(t.ent, t.ext), hi: Math.max(t.ent, t.ext), y: t.y });
    return out;
  };

  /**
   * Camino 2D en la capa por celdas factibles con despeje DURO dmin respecto a todos los tramos de la capa (se exceptúan las
   * celdas de partida y llegada y, de los tramos propio y de destino, solo el tramo a menos de dmin+dx del extremo).
   * Devuelve los puntos intermedios (sin extremos) o null.
   */
  const route2d = (layer: Layer, from: Vec3, to: Vec3, own?: Tramo, goal?: Tramo): Vec3[] | null => {
    const k = layer.k;
    const sa = cellOf(from[a], a), sb = cellOf(from[b], b), ga = cellOf(to[a], a), gb = cellOf(to[b], b);
    const boxes = tramoBoxes(layer, [own, goal].filter((t): t is Tramo => !!t));
    const trimmed = (t: Tramo | undefined, pt: Vec3) => {
      if (!t) return;
      let lo = Math.min(t.ent, t.ext), hi = Math.max(t.ent, t.ext);
      const m = dmin + dx;
      if (pt[a] >= (lo + hi) / 2) hi = Math.min(hi, pt[a] - m); else lo = Math.max(lo, pt[a] + m);
      if (lo <= hi) boxes.push({ lo, hi, y: t.y });
    };
    trimmed(own, from);
    trimmed(goal, to);
    const memo = new Map<number, boolean>();
    const allowed = (i: number, j: number, kk: number) => {
      const ia = a === 0 ? i : j, ib = a === 0 ? j : i;
      if (!feas(ia, ib, kk)) return false;
      if ((ia === sa && ib === sb) || (ia === ga && ib === gb)) return true;
      const key = ia + na * ib;
      let ok = memo.get(key);
      if (ok === undefined) {
        const ca = center(ia, a), cb = center(ib, b);
        ok = boxes.every((bx) => distTo(ca, cb, bx.lo, bx.hi, bx.y) >= dmin - EPS);
        memo.set(key, ok);
      }
      return ok;
    };
    const toIJ = (ia: number, ib: number): [number, number, number] => (a === 0 ? [ia, ib, k] : [ib, ia, k]);
    const path = bfsPath(nx, ny, nz, allowed, toIJ(sa, sb), toIJ(ga, gb), false);
    if (!path) return null;
    // Se parte de los puntos reales (no de los centros de las celdas de partida y llegada) para evitar zigzags dentro de la celda.
    const pts: Vec3[] = [from];
    for (const c of path.slice(1, -1)) pts.push([org[0] + (c[0] + 0.5) * dx, org[1] + (c[1] + 0.5) * dx, layer.z]);
    pts.push(to);
    // Enderezado: el BFS por centros de celda deja escalones de ≤ dx/2 (p.ej. 0.125 m con dx = 0.25) al empalmar con los extremos
    // reales (from/to); dos codos tan cercanos violan el despeje entre ejes no adyacentes. Se sustituyen tramos escalonados por
    // conexiones rectas o en L siempre que cada punto muestreado (cada dx/4) esté en celda factible y a ≥ dmin de los tramos.
    const okSeg = (p0: Vec3, p1: Vec3): boolean => {
      const len = Math.abs(p1[a] - p0[a]) + Math.abs(p1[b] - p0[b]);
      const n = Math.max(1, Math.ceil(len / (dx / 4)));
      for (let m = 0; m <= n; m++) {
        const t = m / n;
        const ca = p0[a] + (p1[a] - p0[a]) * t, cb = p0[b] + (p1[b] - p0[b]) * t;
        const ia = cellOf(ca, a), ib = cellOf(cb, b);
        if (!feas(ia, ib, k)) return false;
        if ((ia === sa && ib === sb) || (ia === ga && ib === gb)) continue;
        if (!boxes.every((bx) => distTo(ca, cb, bx.lo, bx.hi, bx.y) >= dmin - EPS)) return false;
      }
      return true;
    };
    const mkAB = (pa: number, pb: number): Vec3 => { const o: Vec3 = [0, 0, layer.z]; o[a] = pa; o[b] = pb; return o; };
    const straight: Vec3[] = [pts[0]];
    for (let i = 0; i < pts.length - 1; ) {
      let moved = false;
      for (let j = pts.length - 1; j > i + 1 && !moved; j--) {
        const P = pts[i], Q = pts[j];
        const aligned = Math.abs(P[a] - Q[a]) < EPS || Math.abs(P[b] - Q[b]) < EPS;
        const opts: Vec3[][] = aligned ? [[]] : [[mkAB(Q[a], P[b])], [mkAB(P[a], Q[b])]];
        for (const mid of opts) {
          const chain = [P, ...mid, Q];
          if (chain.every((c, q) => q === 0 || okSeg(chain[q - 1], c))) { straight.push(...mid, Q); i = j; moved = true; break; }
        }
      }
      if (!moved) { straight.push(pts[i + 1]); i++; }
    }
    return joinOrtho(straight);
  };

  /** Une una lista de puntos con esquinas ortogonales y devuelve solo los intermedios simplificados. */
  const joinOrtho = (pts: Vec3[]): Vec3[] => {
    const all: Vec3[] = [pts[0]];
    for (let i = 1; i < pts.length; i++) { all.push(...orthoJoin(all[all.length - 1], pts[i])); all.push(pts[i]); }
    const s = simplify(all);
    return s.slice(1, s.length - 1);
  };

  /**
   * Subida entre capas: columna recta en (a, y) del extremo de salida hasta la cota de la capa destino y, si hace falta, camino 2D
   * en esa capa (despeje duro). Sin camino libre de cruces devuelve null (circuito nuevo). Puntos intermedios.
   */
  const route3d = (from: Vec3, to: Vec3, dest: Layer, goal: Tramo): Vec3[] | null => {
    const top: Vec3 = [from[0], from[1], to[2]];
    if (!segFeasible(from, top)) return null;
    if (Math.abs(top[a] - to[a]) < EPS && Math.abs(top[b] - to[b]) < EPS) return [];
    const boxes = tramoBoxes(dest, [goal]);
    if (!boxes.every((bx) => distTo(top[a], top[b], bx.lo, bx.hi, bx.y) >= dmin - EPS)) return null;
    const r2 = route2d(dest, top, to, undefined, goal);
    return r2 ? joinOrtho([from, top, ...r2, to]) : null;
  };

  // Orden de líneas y lado de inicio de una capa según las caras de entrada/salida.
  const firstLayerRule = (n: number): { ascending: boolean; startHi: boolean } => {
    let ascending = true;
    if (inAx === b) ascending = faceSign(inF) < 0;
    else if (outAx === b) ascending = faceSign(outF) > 0;
    let startHi = false;
    if (inAx === a) startHi = faceSign(inF) > 0;
    else if (outAx === a) {
      const endHi = faceSign(outF) > 0;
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
    if (pr.layer !== it.layer) return route3d(exitPt(pr), entryPt(it), it.layer, it.t);
    if (pr.t.jb !== it.t.jb && pr.enterHi !== it.enterHi) {
      // Retorno ortogonal directo a una coordenada común dentro de ambos intervalos.
      const hi = !pr.enterHi; // lado de salida
      const c = hi ? Math.min(pr.t.ext, it.t.ent) : Math.max(pr.t.ext, it.t.ent);
      const okLen = (hi ? c - pr.t.ent : pr.t.ent - c) >= dx - EPS && (hi ? c - it.t.ext : it.t.ext - c) >= dx - EPS;
      const retA = mk(c, pr.t.y, z), retB = mk(c, it.t.y, z);
      const retClear = tramoBoxes(it.layer, [pr.t, it.t]).every((bx) => {
        const ya = Math.min(pr.t.y, it.t.y), yb = Math.max(pr.t.y, it.t.y);
        return Math.hypot(Math.max(0, bx.lo - c, c - bx.hi), Math.max(0, ya - bx.y, bx.y - yb)) >= dmin - EPS;
      });
      if (okLen && retClear && segFeasible(retA, retB)) {
        pr.t.ext = c;
        it.t.ent = c;
        return [];
      }
    }
    return route2d(it.layer, exitPt(pr), entryPt(it), pr.t, it.t);
  };

  /**
   * Cierra un circuito en el tramo `last`: agrega su punto de salida. Si la cara de salida es ±a y el tramo termina en el lado
   * opuesto, se conecta POR DENTRO de la región factible (BFS 2D en la capa, evitando tramos) hasta la celda libre más cercana
   * a la cara de salida; desde ahí sale el stub recto (nunca se rodea por fuera del concreto).
   */
  const finish = (cur: Vec3[], last: Item): void => {
    cur.push(exitPt(last));
    if (outAx !== a) return;
    const sg = faceSign(outF);
    const exitHi = !last.enterHi;
    if (exitHi === (sg > 0)) return;
    const layer = last.layer;
    const from = exitPt(last);
    // Dominio de los tramos de la capa: el destino se recorta a él (recubrimiento exacto en caras alineadas con la malla).
    let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
    for (const ln of layer.lines) {
      bMin = Math.min(bMin, ln.y); bMax = Math.max(bMax, ln.y);
      for (const t of ln.tramos) { aMin = Math.min(aMin, t.u); aMax = Math.max(aMax, t.v); }
    }
    const boxes = tramoBoxes(layer, [last.t]);
    {
      let lo = Math.min(last.t.ent, last.t.ext), hi = Math.max(last.t.ent, last.t.ext);
      const m = dmin + dx;
      if (from[a] >= (lo + hi) / 2) hi = Math.min(hi, from[a] - m); else lo = Math.max(lo, from[a] + m);
      if (lo <= hi) boxes.push({ lo, hi, y: last.t.y });
    }
    let best: [number, number] | null = null;
    for (let ib = 0; ib < nb; ib++)
      for (let ia = 0; ia < na; ia++) {
        if (!feas(ia, ib, layer.k)) continue;
        if (center(ia, a) - dx / 2 > aMax || center(ia, a) + dx / 2 < aMin || center(ib, b) - dx / 2 > bMax || center(ib, b) + dx / 2 < bMin) continue;
        const ca = center(ia, a), cb = center(ib, b);
        if (!boxes.every((bx) => distTo(ca, cb, bx.lo, bx.hi, bx.y) >= dmin - EPS)) continue;
        if (!best || sg * (ia - best[0]) > 0 || (ia === best[0] && Math.abs(cb - from[b]) < Math.abs(center(best[1], b) - from[b]))) best = [ia, ib];
      }
    if (!best) return;
    const target = mk(Math.min(aMax, Math.max(aMin, center(best[0], a))), Math.min(bMax, Math.max(bMin, center(best[1], b))), layer.z);
    const mid = route2d(layer, from, target, last.t);
    if (mid) {
      // Los centros de celda pueden exceder el dominio refinado: se recortan (el trazado sigue ortogonal y en las mismas celdas).
      const cl = (q: Vec3): Vec3 => { const o: Vec3 = [q[0], q[1], q[2]]; o[a] = Math.min(aMax, Math.max(aMin, q[a])); o[b] = Math.min(bMax, Math.max(bMin, q[b])); return o; };
      cur.push(...mid.map(cl), target);
    }
  };

  /**
   * Recorre una secuencia generando circuitos. Si un tramo no es alcanzable con despeje, se prueba con los siguientes y el
   * tramo saltado queda en `skipped` (se tratará como circuito aparte); si ninguno es alcanzable, circuito nuevo.
   */
  const build = (seq: Item[], cur: Vec3[], out: Vec3[][], extend = true): { cur: Vec3[]; skipped: Item[]; last: Item | null } => {
    const pending = seq.slice();
    const skipped: Item[] = [];
    let prev: Item | null = null;
    while (pending.length) {
      const it = pending.shift()!;
      let use = it;
      if (prev) {
        let mid = connect(prev, it);
        if (mid === null) {
          let found = -1;
          let fm: Vec3[] | null = null;
          for (let q = 0; q < pending.length; q++) {
            fm = connect(prev, pending[q]);
            if (fm) { found = q; break; }
          }
          if (found >= 0) {
            skipped.push(it, ...pending.splice(0, found));
            use = pending.shift()!;
            mid = fm;
          }
        }
        if (mid === null) {
          finish(cur, prev);
          out.push(cur);
          cur = [];
        } else cur.push(exitPt(prev), ...mid);
      }
      cur.push(entryPt(use));
      prev = use;
    }
    if (prev) { if (extend) finish(cur, prev); else cur.push(exitPt(prev)); }
    return { cur, skipped, last: prev };
  };
  /** Procesa tramos saltados como circuitos independientes hasta agotarlos. */
  const drain = (rest: Item[], out: Vec3[][]) => {
    while (rest.length) {
      const r = build(rest, [], out, true);
      if (r.cur.length) out.push(r.cur);
      if (r.skipped.length >= rest.length) break;
      rest = r.skipped;
    }
  };

  // ── Circuitos por capa y sentido del agua ──
  const kReq = Math.max(1, Math.round(p.circuitsPerLayer ?? 1));
  const alt = p.alternateFlow ?? 'none';
  const series = p.circuitMode === 'series';
  const opposite = (f: FaceId): FaceId => ((f[0] === '+' ? '-' : '+') + f[1]) as FaceId;
  let warnedSame = false;
  /** Caras (entrada, salida) del circuito de la capa `li` y la franja `bj`: el alternado intercambia entrada ↔ salida. */
  const facesOf = (li: number, bj: number): [FaceId, FaceId] => {
    const swap = series
      ? (alt === 'circuits' || alt === 'both') && bj % 2 === 1
      : alt === 'circuits' ? bj % 2 === 1 : alt === 'layers' ? li % 2 === 1 : alt === 'both' ? (li + bj) % 2 === 1 : false;
    if (!swap) return [p.inletFace, p.outletFace];
    if (p.inletFace === p.outletFace) {
      if (!warnedSame) { env.warnings.push(`Entrada y salida en la misma cara (${p.inletFace}): los circuitos alternados usan la cara opuesta (${opposite(p.inletFace)}) para ambas`); warnedSame = true; }
      return [opposite(p.inletFace), opposite(p.outletFace)];
    }
    return [p.outletFace, p.inletFace];
  };

  const bases: LayerBase[] = [];
  for (const z of zs) { const bs = baseOf(z); if (bs) bases.push(bs); }
  const result: InnerCircuit[] = [];
  if (!bases.length) return result;
  const tag = (pts: Vec3[][], layer: number, band: number): void => {
    for (const q of pts) result.push({ pts: q, layer, band, inF, outF });
  };
  const effK = bases.map((bs) => bandsOf(bs, kReq));
  const kSeries = Math.min(...effK);
  effK.forEach((ke, li) => {
    if (ke < kReq && !series) env.warnings.push(`Capa ${li + 1}: se redujeron los circuitos de ${kReq} a ${ke} (cada franja necesita al menos 2 líneas)`);
  });
  if (series && kSeries < kReq) env.warnings.push(`En serie se redujeron los circuitos de ${kReq} a ${kSeries} (cada franja necesita al menos 2 líneas en todas las capas)`);
  if (alt === 'layers' && series) env.warnings.push("El sentido alternado por capa no aplica en circuito en serie (cada circuito recorre todas las capas); use 'circuitos'");

  if (!series) {
    bases.forEach((base, li) => {
      const kEff = effK[li];
      const sib: Layer[] = [];
      const reqs = Array.from({ length: kEff }, (_, bj) => parityOf(...facesOf(li, bj)));
      for (const l of buildBands(base, kEff, reqs)) if (l) { l.sib = sib; sib.push(l); }
      sib.forEach((layer, bj) => {
        const [fi, fo] = facesOf(li, bj);
        setFaces(fi, fo);
        const out: Vec3[][] = [];
        const { ascending, startHi } = firstLayerRule(layer.lines.length);
        const r = build(sequence(layer, ascending, startHi), [], out);
        if (r.cur.length) out.push(r.cur);
        if (r.skipped.length) drain(r.skipped, out);
        tag(out, li, bj);
      });
    });
  } else {
    // Franjas de cada capa (sin planificación de paridad; solo la última capa de cada circuito la ajusta).
    const grid2: Layer[][] = bases.map((base) => {
      const sib: Layer[] = [];
      for (let bj = 0; bj < kSeries; bj++) {
        const l = buildBand(base, kSeries, bj, null);
        if (l) { l.sib = sib; sib.push(l); }
      }
      return sib;
    });
    for (let bj = 0; bj < kSeries; bj++) {
      const [fi, fo] = facesOf(0, bj);
      setFaces(fi, fo);
      const out: Vec3[][] = [];
      const leftovers: Item[][] = [];
      const bandLayers = grid2.map((arr) => arr[bj]).filter((l): l is Layer => !!l);
      if (!bandLayers.length) continue;
      // Orden de capas: arrancar en la capa más cercana a la cara de entrada (o terminar en la de salida) si es ±z.
      let ordered = bandLayers;
      if ((inAx === 2 && faceSign(inF) > 0) || (inAx !== 2 && outAx === 2 && faceSign(outF) < 0)) ordered = bandLayers.slice().reverse();
      let cur: Vec3[] = [];
      let prevLast: Item | null = null;
      for (let li = 0; li < ordered.length; li++) {
        let layer = ordered[li];
        if (li === ordered.length - 1 && outAx === a) {
          // Última capa: nº de líneas con la paridad que hace terminar el serpentín del lado de la salida.
          const S = prevLast ? !prevLast.enterHi : inAx === a ? faceSign(inF) > 0 : null;
          if (S !== null) {
            const gi = grid2.findIndex((arr) => arr[bj] === layer);
            const nl = buildBand(bases[gi], kSeries, bj, faceSign(outF) > 0 !== S);
            if (nl) { nl.sib = layer.sib; layer.sib![layer.sib!.indexOf(layer)] = nl; layer = nl; grid2[gi][bj] = nl; }
          }
        }
        let ascending: boolean, startHi: boolean;
        if (!prevLast) {
          ({ ascending, startHi } = firstLayerRule(layer.lines.length));
          // Salida sobre el eje de apilado: cada capa recorre las líneas en sentido contrario a la anterior, así que el sentido de
          // la primera depende de la paridad del número de capas para que la última termine del lado de la salida.
          if (inAx !== b && outAx === b) ascending = faceSign(outF) > 0 === (ordered.length % 2 === 1);
        } else {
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
            out.push(cur);
            cur = [];
          } else cur.push(exitPt(prevLast), ...mid);
        }
        const r = build(seq, cur, out, false);
        cur = r.cur;
        if (r.skipped.length) leftovers.push(r.skipped);
        // build() ya agregó el punto de salida del último tramo; se retira para que la conexión siguiente lo agregue.
        prevLast = r.last;
        cur.pop();
      }
      if (prevLast) {
        finish(cur, prevLast);
        out.push(cur);
      }
      for (const l of leftovers) drain(l, out);
      tag(out, 0, bj);
    }
  }
  return result.map((c) => ({ ...c, pts: simplify(c.pts) })).filter((c) => c.pts.length >= 2);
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
function addStubs(env: Env, inner: InnerCircuit[]): { circuits: Vec3[][]; kept: number[]; faces: { inF: FaceId; outF: FaceId }[]; moved: { ci: number; start: boolean; face: string }[]; trimmed: { ci: number; length: number }[]; dropped: number } {
  const { grid, p, ext, dmin } = env;
  const { nx, ny, nz, dx, origin: org } = grid;
  const segs: Seg[] = [];
  inner.forEach(({ pts }, ci) => {
    for (let q = 1; q < pts.length; q++) segs.push({ ...segBox(pts[q - 1], pts[q]), circuit: ci });
  });

  /** Coordenada de la superficie real por donde un rayo desde `from` sale al exterior. */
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
  /** true si el segmento a0-a1 queda a ≥ dmin de todas las demás tuberías (se omite el segmento propio). */
  const clear = (a0: Vec3, a1: Vec3, ci: number, ownSeg: [Vec3, Vec3]): boolean => {
    const bx = segBox(a0, a1);
    const own = segBox(ownSeg[0], ownSeg[1]);
    for (const s of segs) {
      if (s.circuit === ci && s.lo.every((v, i) => Math.abs(v - own.lo[i]) < EPS) && s.hi.every((v, i) => Math.abs(v - own.hi[i]) < EPS)) continue;
      if (boxGap(bx, s) < dmin - EPS) return false;
    }
    return true;
  };

  const moved: { ci: number; start: boolean; face: string }[] = [];
  const actualFace = new Map<string, FaceId>(); // cara real por extremo ('ci:start' / 'ci:end') cuando difiere de la pedida
  const trimmed = new Map<number, number>(); // longitud (m) recortada por circuito interno
  /**
   * Coloca el stub de un extremo. Si el extremo no tiene salida libre (ni por la cara pedida ni por otra), se recorta la
   * polilínea desde ese extremo hasta el primer vértice con salida libre. false si el circuito queda sin tramos.
   */
  const stubFor = (pts: Vec3[], ci: number, atStart: boolean, face: FaceId): boolean => {
    for (;;) {
      if (pts.length < 2) return false;
      const e = atStart ? 0 : pts.length - 1;
      const nb = atStart ? 1 : pts.length - 2;
      const P0 = pts[e], P1 = pts[nb];
      const len = Math.hypot(P1[0] - P0[0], P1[1] - P0[1], P1[2] - P0[2]);
      const dir: Vec3 = [(P1[0] - P0[0]) / len, (P1[1] - P0[1]) / len, (P1[2] - P0[2]) / len]; // desde el extremo hacia dentro
      const stubEnd = (anchor: Vec3, ax: number, sg: number): Vec3 => {
        const q: Vec3 = [anchor[0], anchor[1], anchor[2]];
        q[ax] = rayExit(anchor, ax, sg) + sg * p.stubLength;
        return q;
      };
      // Intenta la dirección (ax, sg): no puede retroceder sobre el propio tramo ni pasar a < dmin de otras tuberías; con `slide`
      // desplaza el punto de salida a lo largo del tramo extremo.
      const attempt = (ax: number, sg: number, slide: boolean): { anchor: Vec3; end: Vec3; t: number } | null => {
        if (dir[ax] * sg > 1e-9) return null;
        for (let t = 0; t < (slide ? len - EPS : EPS); t += dx) {
          const anchor: Vec3 = [P0[0] + dir[0] * t, P0[1] + dir[1] * t, P0[2] + dir[2] * t];
          const end = stubEnd(anchor, ax, sg);
          if (clear(anchor, end, ci, [P0, P1])) return { anchor, end, t };
        }
        return null;
      };
      const pa = axisIdx(face), ps = faceSign(face);
      let best = attempt(pa, ps, true);
      let movedFace = '';
      let movedId: FaceId | null = null;
      if (!best) {
        // La cara pedida no es accesible sin cruzar otras tuberías: sale por la cara libre más cercana al extremo.
        const alts: { ax: number; sg: number; l: number }[] = [];
        for (let ax = 0; ax < 3; ax++)
          for (const sg of [-1, 1]) if (!(ax === pa && sg === ps)) alts.push({ ax, sg, l: Math.abs(rayExit(P0, ax, sg) - P0[ax]) });
        alts.sort((x, y) => x.l - y.l);
        for (const al of alts) {
          const r = attempt(al.ax, al.sg, false);
          if (r) { best = r; movedFace = (al.sg > 0 ? '+' : '−') + 'xyz'[al.ax]; movedId = ((al.sg > 0 ? '+' : '-') + 'xyz'[al.ax]) as FaceId; break; }
        }
      }
      if (!best) {
        // Se retira el extremo Y su segmento de la lista de obstáculos: si no, el segmento retirado (adyacente, a distancia 0)
        // bloquearía todo stub del nuevo extremo y el circuito completo se perdería en silencio.
        const gone = segBox(P0, P1);
        const si = segs.findIndex((sg) => sg.circuit === ci && sg.lo.every((v, i) => Math.abs(v - gone.lo[i]) < EPS) && sg.hi.every((v, i) => Math.abs(v - gone.hi[i]) < EPS));
        if (si >= 0) segs.splice(si, 1);
        trimmed.set(ci, (trimmed.get(ci) ?? 0) + len);
        if (atStart) pts.shift(); else pts.pop();
        continue;
      }
      if (movedFace) moved.push({ ci, start: atStart, face: movedFace });
      if (movedId) actualFace.set(`${ci}:${atStart ? 'start' : 'end'}`, movedId);
      if (atStart) pts.splice(0, 1, best.end, ...(best.t > 0 ? [best.anchor] : [P0]));
      else pts.splice(pts.length - 1, 1, ...(best.t > 0 ? [best.anchor] : [P0]), best.end);
      segs.push({ ...segBox(best.anchor, best.end), circuit: ci });
      return true;
    }
  };

  const circuits: Vec3[][] = [];
  const kept: number[] = [];
  const faces: { inF: FaceId; outF: FaceId }[] = [];
  const remap = new Map<number, number>();
  inner.forEach((ic, ci) => {
    const c = ic.pts.map((q) => [...q] as Vec3);
    if (stubFor(c, ci, true, ic.inF) && stubFor(c, ci, false, ic.outF) && c.length >= 4) {
      remap.set(ci, circuits.length);
      circuits.push(c);
      kept.push(ci);
      faces.push({ inF: actualFace.get(`${ci}:start`) ?? ic.inF, outF: actualFace.get(`${ci}:end`) ?? ic.outF });
    }
  });
  return {
    circuits,
    kept,
    faces,
    moved: moved.filter((m) => remap.has(m.ci)).map((m) => ({ ...m, ci: remap.get(m.ci)! })),
    trimmed: [...trimmed].filter(([ci, l]) => remap.has(ci) && l > 1e-9).map(([ci, length]) => ({ ci: remap.get(ci)!, length })),
    dropped: inner.length - circuits.length,
  };
}

export interface PipeLayoutResult { circuits: PipeCircuit[]; warnings: string[]; }

/**
 * Igual que generatePipeLayout, pero devuelve también avisos (entradas/salidas desplazadas a otra cara para evitar cruces).
 * `opts.outerDiameter` (m) entra en el despeje mínimo dmin = max(0.5·spacing, 3·D_o, 0.15 m).
 */
export function generatePipeLayoutDetailed(grid: VoxelGrid, params: PipeLayoutParams, opts: { outerDiameter?: number } = {}): PipeLayoutResult {
  if (!(grid.nx > 0)) return { circuits: [], warnings: [] };
  const present = presentStages(grid);
  const staged = present.length > 1;
  const a: 0 | 1 = params.runAxis === 'x' ? 0 : 1;
  const env: Env = { grid, p: params, a, b: a === 0 ? 1 : 0, ext: exteriorMask(grid), dmin: clearanceMin(params, opts.outerDiameter), warnings: [] };
  const regions: (number | undefined)[] = staged ? present : [undefined];
  const out: PipeCircuit[] = [];
  const warnings: string[] = [];
  for (const s of regions) {
    const stage = s !== undefined ? s : present.length === 1 ? present[0] : 0;
    const inner = layoutRegion(env, s);
    const { circuits: withStubs, kept, faces, moved, trimmed, dropped } = addStubs(env, inner);
    // Ids estables: perLayer 'C{capa+1}.{franja+1}', series 'S{franja+1}' (prefijo 'E{etapa+1}-' con varias etapas). Si una franja
    // se parte en varios circuitos (obstáculos), los extra llevan sufijo de letra: C1.1, C1.1b, C1.1c…
    const seen = new Map<string, number>();
    const ids = withStubs.map((_, n) => {
      const ic = inner[kept[n]];
      const base = (params.circuitMode === 'series' ? `S${ic.band + 1}` : `C${ic.layer + 1}.${ic.band + 1}`);
      const m = seen.get(base) ?? 0;
      seen.set(base, m + 1);
      return (staged ? `E${stage + 1}-` : '') + base + (m > 0 ? String.fromCharCode(97 + m) : '');
    });
    withStubs.forEach((points, n) => {
      const ic = inner[kept[n]];
      out.push({ id: ids[n], points, stage, layer: ic.layer, band: ic.band, inletFace: faces[n].inF, outletFace: faces[n].outF });
    });
    warnings.push(...env.warnings.splice(0));
    for (const t of trimmed) warnings.push(`El circuito ${ids[t.ci]} se recortó ${t.length.toFixed(1)} m para poder ubicar su entrada/salida sin cruces`);
    if (dropped > 0) warnings.push(`${dropped} circuito(s)${staged ? ` de la etapa ${stage + 1}` : ''} no pudieron conectarse a la cara sin cruces y se omitieron`);
    for (const m of moved)
      warnings.push(`${m.start ? 'La entrada' : 'La salida'} del circuito ${ids[m.ci]} se desplazó a la cara ${m.face} para evitar cruces`);
  }
  return { circuits: out, warnings };
}

/** Despeje mínimo entre ejes de tuberías no adyacentes, m: max(0.5·spacing, 3·D_o, 0.15). */
export function clearanceMin(params: Pick<PipeLayoutParams, 'spacing'>, outerDiameter = 0): number {
  return Math.max(0.5 * (params.spacing ?? 0), 3 * outerDiameter, 0.15);
}

/**
 * Trazado en serpentín sobre la máscara (ver cabecera). Por etapa cuando grid.stageOf tiene más de una etapa con concreto
 * (ids E{s+1}-C{n}, circuit.stage = s); si no, ids C{n} y stage = etapa única (0 por defecto).
 */
export const generatePipeLayout: PipeLayoutFn = (grid: VoxelGrid, params: PipeLayoutParams): PipeCircuit[] =>
  generatePipeLayoutDetailed(grid, params).circuits;

export interface PipeViolation { circuitId: string; point: Vec3; distance: number; kind?: 'cover' | 'clearance'; }

/**
 * Verifica (1) recubrimiento: cada segmento interno (todos salvo el primero y el último = stubs) está dentro del concreto (de la
 * etapa del circuito) con d ≥ cover (distancia a la superficie ≥ cover − dx/2), muestreando cada dx/4; y (2) despeje: la distancia
 * entre ejes de segmentos no adyacentes, de cualquier circuito y capa, incluidos los stubs, es ≥ dmin = max(0.5·spacing, 3·D_o, 0.15 m),
 * salvo segmentos consecutivos (comparten vértice) o separados por un segmento más corto que dmin (codo). `distance` en m.
 */
export function validatePipeLayout(
  grid: VoxelGrid, circuits: PipeCircuit[], params: Pick<PipeLayoutParams, 'cover'> & { spacing?: number; outerDiameter?: number },
): { ok: boolean; violations: PipeViolation[] } {
  const { nx, ny, nz, dx, origin: org } = grid;
  const staged = presentStages(grid).length > 1;
  const cache = new Map<number | undefined, Float64Array>();
  const violations: PipeViolation[] = [];
  const push = (v: PipeViolation) => { if (violations.length < 200) violations.push(v); };
  for (const c of circuits) {
    const key = staged ? c.stage ?? 0 : undefined;
    let dist = cache.get(key);
    if (!dist) { dist = concreteDistance(grid, key); cache.set(key, dist); }
    for (let q = 2; q < c.points.length - 1; q++) {
      const p0 = c.points[q - 1], p1 = c.points[q];
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const n = Math.max(1, Math.ceil(len / (dx / 4)));
      for (let m = 0; m <= n; m++) {
        const t = m / n;
        const pt: Vec3 = [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, p0[2] + (p1[2] - p0[2]) * t];
        const i = Math.floor((pt[0] - org[0]) / dx + 1e-9), j = Math.floor((pt[1] - org[1]) / dx + 1e-9), k = Math.floor((pt[2] - org[2]) / dx + 1e-9);
        const inside = i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz;
        const d = inside ? dist[i + nx * (j + ny * k)] : 0;
        // d ≥ cover  ⇔  distancia a la superficie ≥ cover − dx/2
        if (!(d > 0) || d < params.cover - EPS) push({ circuitId: c.id, point: pt, distance: d > 0 ? d - dx / 2 : -dx / 2, kind: 'cover' });
      }
    }
  }
  // Despeje entre segmentos.
  const dmin = clearanceMin({ spacing: params.spacing ?? 0 }, params.outerDiameter);
  const all: { ci: number; idx: number; len: number; box: { lo: Vec3; hi: Vec3 } }[] = [];
  circuits.forEach((c, ci) => {
    for (let q = 1; q < c.points.length; q++) {
      const p0 = c.points[q - 1], p1 = c.points[q];
      all.push({ ci, idx: q - 1, len: Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]), box: segBox(p0, p1) });
    }
  });
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++) {
      const A = all[i], B = all[j];
      if (A.ci === B.ci) {
        const gap = B.idx - A.idx;
        if (gap <= 1) continue;
        if (gap === 2 && all[i + 1].len < dmin) continue; // codo corto
      }
      const g = boxGap(A.box, B.box);
      if (g < dmin - 1e-9) push({ circuitId: circuits[A.ci].id, point: A.box.lo, distance: g, kind: 'clearance' });
    }
  return { ok: violations.length === 0, violations };
}
