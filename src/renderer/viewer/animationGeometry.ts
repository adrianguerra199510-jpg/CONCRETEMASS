/**
 * Geometría pura de la animación (sin three.js): corteza exterior de la malla de vóxeles (caras expuestas del concreto) y
 * malla de caras exteriores de una región de elementos (volúmenes fisurados). Unidades: m. docs/ARQUITECTURA.md §4.4.
 */
import type { VoxelGrid, Vec3 } from '../../shared/types';
import { CELL_CONCRETE, NO_STAGE } from '../../shared/types';

/** Con más caras que esto la corteza se colorea por cara (sin suavizado por vértice) para mantener ≥ 30 fps. */
export const SHELL_SMOOTH_MAX_FACES = 60000;

export interface Shell {
  nFaces: number;
  nVerts: number;
  positions: Float32Array; // 3 por vértice (4 vértices por cara, sin compartir: sombreado plano)
  normals: Float32Array;
  indices: Uint32Array; // 6 por cara
  /** Índice lineal de la celda de concreto dueña de cada cara. */
  faceCell: Int32Array;
  /** Punto de muestreo de cada cara (centro desplazado 0.25·dx hacia dentro), xyz, m. */
  facePoint: Float32Array;
  /** 8 celdas de concreto alrededor de cada vértice (−1 = no concreto); null si hay demasiadas caras (color por cara). */
  vertCells: Int32Array | null;
}

/**
 * Caras de celdas de concreto colocado que dan a no-concreto (aire, suelo, borde de malla o etapa aún no colocada).
 * `placed[s]` = etapa s ya colocada (null/undefined = todas).
 */
export function buildShell(grid: VoxelGrid, placed: boolean[] | null, smoothMaxFaces = SHELL_SMOOTH_MAX_FACES): Shell {
  const { nx, ny, nz, dx, origin, mask, stageOf } = grid;
  const useStages = !!stageOf && !!placed && placed.length > 1;
  const active = (i: number, j: number, k: number): boolean => {
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return false;
    const idx = i + nx * (j + ny * k);
    if (mask[idx] !== CELL_CONCRETE) return false;
    if (useStages) {
      const st = stageOf![idx];
      if (st !== NO_STAGE && st < placed!.length && !placed![st]) return false;
    }
    return true;
  };
  const dirs: [number, number][] = [
    [0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1],
  ];
  // Pasada 1: contar
  let nF = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!active(i, j, k)) continue;
        for (const [a, s] of dirs) {
          const ni = i + (a === 0 ? s : 0);
          const nj = j + (a === 1 ? s : 0);
          const nk = k + (a === 2 ? s : 0);
          if (!active(ni, nj, nk)) nF++;
        }
      }
  const smooth = nF <= smoothMaxFaces;
  const positions = new Float32Array(nF * 12);
  const normals = new Float32Array(nF * 12);
  const indices = new Uint32Array(nF * 6);
  const faceCell = new Int32Array(nF);
  const facePoint = new Float32Array(nF * 3);
  const vertCells = smooth ? new Int32Array(nF * 32).fill(-1) : null;
  let f = 0;
  const c = [0, 0, 0];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!active(i, j, k)) continue;
        for (const [a, s] of dirs) {
          const cell = [i, j, k];
          const nb = [i, j, k];
          nb[a] += s;
          if (active(nb[0], nb[1], nb[2])) continue;
          const u = (a + 1) % 3;
          const v = (a + 2) % 3;
          // esquinas (coordenadas enteras de la malla) en orden antihorario visto desde la normal exterior
          const base = cell[a] + (s > 0 ? 1 : 0);
          const quad: number[][] = [];
          const corner = (du: number, dv: number) => {
            const p = [0, 0, 0];
            p[a] = base;
            p[u] = cell[u] + du;
            p[v] = cell[v] + dv;
            return p;
          };
          if (s > 0) quad.push(corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1));
          else quad.push(corner(0, 0), corner(0, 1), corner(1, 1), corner(1, 0));
          faceCell[f] = i + nx * (j + ny * k);
          c[a] = origin[a] + (cell[a] + (s > 0 ? 1 : 0) - s * 0.25) * dx; // plano de la cara − 0.25·dx hacia dentro
          c[u] = origin[u] + (cell[u] + 0.5) * dx;
          c[v] = origin[v] + (cell[v] + 0.5) * dx;
          facePoint[3 * f] = c[0];
          facePoint[3 * f + 1] = c[1];
          facePoint[3 * f + 2] = c[2];
          for (let q = 0; q < 4; q++) {
            const vtx = 4 * f + q;
            for (let d = 0; d < 3; d++) {
              positions[3 * vtx + d] = origin[d] + quad[q][d] * dx;
              normals[3 * vtx + d] = d === a ? s : 0;
            }
            if (vertCells) {
              // 8 celdas que comparten la esquina entera (ci, cj, ck)
              const [ci, cj, ck] = quad[q];
              let m = 0;
              for (let dk = 0; dk < 2; dk++)
                for (let dj = 0; dj < 2; dj++)
                  for (let di = 0; di < 2; di++) {
                    const x = ci - 1 + di;
                    const y = cj - 1 + dj;
                    const z = ck - 1 + dk;
                    vertCells[8 * vtx + m++] = active(x, y, z) ? x + nx * (y + ny * z) : -1;
                  }
            }
          }
          const b = 4 * f;
          indices.set([b, b + 1, b + 2, b, b + 2, b + 3], 6 * f);
          f++;
        }
      }
  return { nFaces: nF, nVerts: nF * 4, positions, normals, indices, faceCell, facePoint, vertCells };
}

/** Elemento mecánico (índice lineal de la malla de elementos) que contiene el punto de muestreo de cada cara; −1 fuera. */
export function shellFaceElements(shell: Shell, eg: { origin: Vec3; size: number; nx: number; ny: number; nz: number }): Int32Array {
  const out = new Int32Array(shell.nFaces);
  for (let f = 0; f < shell.nFaces; f++) {
    const i = Math.floor((shell.facePoint[3 * f] - eg.origin[0]) / eg.size);
    const j = Math.floor((shell.facePoint[3 * f + 1] - eg.origin[1]) / eg.size);
    const k = Math.floor((shell.facePoint[3 * f + 2] - eg.origin[2]) / eg.size);
    out[f] = i < 0 || j < 0 || k < 0 || i >= eg.nx || j >= eg.ny || k >= eg.nz ? -1 : i + eg.nx * (j + eg.ny * k);
  }
  return out;
}

/** Buffers de la malla de región (6 vértices por cara, 3 floats por vértice); `count` = caras escritas. */
export interface RegionBuf {
  positions: Float32Array;
  normals: Float32Array;
  count: number;
}

export const newRegionBuf = (): RegionBuf => ({ positions: new Float32Array(0), normals: new Float32Array(0), count: 0 });

/**
 * Caras exteriores de la región {e : inRegion(e)} de una malla regular (celdas de lado `size`, m): solo las caras cuyo vecino
 * no pertenece a la región (culling de caras internas). Reutiliza `buf` y lo hace crecer solo si hace falta.
 */
export function regionBoundary(
  inRegion: (e: number) => boolean,
  eg: { origin: Vec3; size: number; nx: number; ny: number; nz: number },
  buf: RegionBuf,
): RegionBuf {
  const { nx, ny, nz, size, origin } = eg;
  const inR = (i: number, j: number, k: number) => i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && inRegion(i + nx * (j + ny * k));
  // Pasada 1: contar
  let nF = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!inRegion(i + nx * (j + ny * k))) continue;
        if (!inR(i - 1, j, k)) nF++;
        if (!inR(i + 1, j, k)) nF++;
        if (!inR(i, j - 1, k)) nF++;
        if (!inR(i, j + 1, k)) nF++;
        if (!inR(i, j, k - 1)) nF++;
        if (!inR(i, j, k + 1)) nF++;
      }
  if (buf.positions.length < nF * 18) {
    const cap = Math.max(nF * 18, buf.positions.length * 2);
    buf.positions = new Float32Array(cap);
    buf.normals = new Float32Array(cap);
  }
  let o = 0;
  const pos = buf.positions;
  const nor = buf.normals;
  const push = (p: number[], n: number[]) => {
    pos[o] = origin[0] + p[0] * size;
    pos[o + 1] = origin[1] + p[1] * size;
    pos[o + 2] = origin[2] + p[2] * size;
    nor[o] = n[0];
    nor[o + 1] = n[1];
    nor[o + 2] = n[2];
    o += 3;
  };
  const face = (cell: number[], a: number, s: number) => {
    const u = (a + 1) % 3;
    const v = (a + 2) % 3;
    const base = cell[a] + (s > 0 ? 1 : 0);
    const corner = (du: number, dv: number) => {
      const p = [0, 0, 0];
      p[a] = base;
      p[u] = cell[u] + du;
      p[v] = cell[v] + dv;
      return p;
    };
    const q = s > 0 ? [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)] : [corner(0, 0), corner(0, 1), corner(1, 1), corner(1, 0)];
    const n = [0, 0, 0];
    n[a] = s;
    for (const t of [0, 1, 2, 0, 2, 3]) push(q[t], n);
  };
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (!inRegion(i + nx * (j + ny * k))) continue;
        const cell = [i, j, k];
        if (!inR(i - 1, j, k)) face(cell, 0, -1);
        if (!inR(i + 1, j, k)) face(cell, 0, 1);
        if (!inR(i, j - 1, k)) face(cell, 1, -1);
        if (!inR(i, j + 1, k)) face(cell, 1, 1);
        if (!inR(i, j, k - 1)) face(cell, 2, -1);
        if (!inR(i, j, k + 1)) face(cell, 2, 1);
      }
  buf.count = nF;
  return buf;
}
