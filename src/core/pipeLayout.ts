import type { BBox, FaceId, PipeCircuit, PipeLayoutFn, PipeLayoutParams, Vec3, VoxelGrid } from '../shared/types';
import { presentStages, stageBBox } from './stages';
import { concreteBBox } from './voxelize';

const axisIdx = (f: FaceId): number => (f[1] === 'x' ? 0 : f[1] === 'y' ? 1 : 2);
const faceSign = (f: FaceId): number => (f[0] === '+' ? 1 : -1);

/** n posiciones con paso s centradas en [lo, hi]; si no cabe más de una, una sola al centro. */
function centered(lo: number, hi: number, step: number): number[] {
  const len = hi - lo;
  if (!(len > 0) || !(step > 0)) return [(lo + hi) / 2];
  const n = Math.floor(len / step + 1e-9) + 1;
  const start = lo + (len - (n - 1) * step) / 2;
  return Array.from({ length: n }, (_, i) => start + i * step);
}

function dedupe(pts: Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q[0] - p[0]) < 1e-9 && Math.abs(q[1] - p[1]) < 1e-9 && Math.abs(q[2] - p[2]) < 1e-9) continue;
    out.push(p);
  }
  return out;
}

/**
 * Trazado en serpentín. Tramos largos paralelos a runAxis, espaciados `spacing` (m) y centrados en el ancho útil
 * (bbox del concreto menos `cover`); capas cada `layerSpacing` (m) centradas en la altura útil.
 * Stubs: segmentos ortogonales hasta `stubLength` más allá de las caras de entrada/salida del bbox del concreto.
 */
export const generatePipeLayout: PipeLayoutFn = (grid: VoxelGrid, params: PipeLayoutParams): PipeCircuit[] => {
  // Por etapa (ARQUITECTURA 3.9) cuando grid.stageOf existe y hay más de una etapa con concreto:
  // ids E{s+1}-C{n}, circuit.stage = s, trazado sobre el bbox de las celdas de la etapa.
  const present = presentStages(grid);
  if (present.length > 1) {
    const out: PipeCircuit[] = [];
    for (const s of present) {
      const bbs = stageBBox(grid, s);
      if (!bbs) continue;
      for (const c of layoutInBBox(bbs, params)) out.push({ id: `E${s + 1}-${c.id}`, points: c.points, stage: s });
    }
    return out;
  }
  const stage = present.length === 1 ? present[0] : 0;
  return layoutInBBox(concreteBBox(grid), params).map((c) => ({ ...c, stage }));
};

/** Serpentines de un volumen cuyo bbox es `bb` (recubrimiento respecto a `bb`). Ids C1..Cn. */
function layoutInBBox(bb: BBox, params: PipeLayoutParams): PipeCircuit[] {
  const { spacing, layerSpacing, cover, runAxis, inletFace, outletFace, circuitMode, stubLength } = params;
  const a = runAxis === 'x' ? 0 : 1; // eje de los tramos
  const b = runAxis === 'x' ? 1 : 0; // eje de apilado de tramos (horizontal)
  const lo = bb.min.map((v) => v + cover) as Vec3;
  const hi = bb.max.map((v) => v - cover) as Vec3;

  const aLo = lo[a] <= hi[a] ? lo[a] : (lo[a] + hi[a]) / 2;
  const aHi = lo[a] <= hi[a] ? hi[a] : aLo;
  const rowsB = centered(lo[b], hi[b], spacing); // ascendente
  const zs = centered(lo[2], hi[2], layerSpacing); // ascendente
  const n = rowsB.length;

  // Orden de filas: la primera cerca de inletFace; si no, la última cerca de outletFace.
  const inAx = axisIdx(inletFace), outAx = axisIdx(outletFace);
  let ascending = true;
  if (inAx === b) ascending = faceSign(inletFace) < 0;
  else if (outAx === b) ascending = faceSign(outletFace) > 0;
  const order0 = rowsB.map((_, i) => i);
  if (!ascending) order0.reverse();

  // Lado de inicio en a (false = lo, true = hi).
  let startHi = false;
  if (inAx === a) startHi = faceSign(inletFace) > 0;
  else if (outAx === a) {
    const endHi = faceSign(outletFace) > 0;
    // La fila n-1 termina en el lado "otro" si n es impar, si no en el lado de inicio.
    startHi = n % 2 === 1 ? !endHi : endHi;
  }

  const mk = (av: number, bv: number, z: number): Vec3 => {
    const p: Vec3 = [0, 0, z];
    p[a] = av;
    p[b] = bv;
    return p;
  };

  /** Serpentín de una capa. Devuelve puntos y si termina en el lado hi. */
  const serpentine = (z: number, order: number[], sHi: boolean): { pts: Vec3[]; endHi: boolean } => {
    const pts: Vec3[] = [];
    let atHi = sHi;
    for (const r of order) {
      const from = atHi ? aHi : aLo;
      const to = atHi ? aLo : aHi;
      pts.push(mk(from, rowsB[r], z), mk(to, rowsB[r], z));
      atHi = !atHi;
    }
    return { pts, endHi: atHi };
  };

  /** Agrega los stubs de entrada y de salida a una polilínea interna. */
  const addStubs = (inner: Vec3[]): Vec3[] => {
    const pts = inner.slice();
    const outsideCoord = (f: FaceId): number =>
      faceSign(f) > 0 ? bb.max[axisIdx(f)] + stubLength : bb.min[axisIdx(f)] - stubLength;

    // Entrada: stub recto desde el primer punto, a lo largo del eje de la cara.
    const p0 = pts[0];
    const s0: Vec3 = [...p0] as Vec3;
    s0[inAx] = outsideCoord(inletFace);
    const brk0: Vec3[] = [];
    if (inAx === a && pts.length > 1 && Math.abs(pts[1][a] - p0[a]) > 1e-9) {
      const towardOut = faceSign(inletFace) * (p0[a] - pts[1][a]) > 0;
      if (!towardOut) {
        // El stub se solaparía con el primer tramo: quiebre por el eje b hacia afuera.
        const q: Vec3 = [...p0] as Vec3;
        q[b] = p0[b] <= (bb.min[b] + bb.max[b]) / 2 ? bb.min[b] - stubLength : bb.max[b] + stubLength;
        s0[b] = q[b];
        brk0.push(q);
      }
    }
    // Salida
    const pe = pts[pts.length - 1];
    const se: Vec3 = [...pe] as Vec3;
    se[outAx] = outsideCoord(outletFace);
    const brkE: Vec3[] = [];
    if (outAx === a && pts.length > 1 && Math.abs(pts[pts.length - 2][a] - pe[a]) > 1e-9) {
      const towardOut = faceSign(outletFace) * (pe[a] - pts[pts.length - 2][a]) > 0;
      if (!towardOut) {
        const q: Vec3 = [...pe] as Vec3;
        q[b] = pe[b] <= (bb.min[b] + bb.max[b]) / 2 ? bb.min[b] - stubLength : bb.max[b] + stubLength;
        se[b] = q[b];
        brkE.push(q);
      }
    }
    return dedupe([s0, ...brk0, ...pts, ...brkE, se]);
  };

  const circuits: PipeCircuit[] = [];
  if (circuitMode === 'perLayer') {
    zs.forEach((z, l) => {
      const { pts } = serpentine(z, order0, startHi);
      circuits.push({ id: `C${l + 1}`, points: addStubs(dedupe(pts)) });
    });
  } else {
    const all: Vec3[] = [];
    let order = order0.slice();
    let sHi = startHi;
    zs.forEach((z) => {
      const { pts, endHi } = serpentine(z, order, sHi);
      all.push(...pts);
      order = order.slice().reverse(); // la capa siguiente arranca en la fila donde terminó esta
      sHi = endHi;
    });
    circuits.push({ id: 'C1', points: addStubs(dedupe(all)) });
  }
  return circuits;
}
