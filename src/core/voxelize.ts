import {
  CELL_CONCRETE,
  CELL_SOIL,
  NO_BODY,
  type BBox,
  type ConcreteBody,
  type SoilProps,
  type Vec3,
  type VoxelGrid,
  type VoxelizeFn,
} from '../shared/types';

/** Índice lineal de celda: i + nx*(j + ny*k). */
export function cellIndex(grid: VoxelGrid, i: number, j: number, k: number): number {
  return i + grid.nx * (j + grid.ny * k);
}

/** Centro de la celda (i,j,k) en coordenadas del modelo, m. */
export function cellCenter(grid: VoxelGrid, i: number, j: number, k: number): Vec3 {
  const d = grid.dx;
  return [grid.origin[0] + (i + 0.5) * d, grid.origin[1] + (j + 0.5) * d, grid.origin[2] + (k + 0.5) * d];
}

/** BBox (caras de celdas) de las celdas de concreto, coordenadas del modelo, m. */
export function concreteBBox(grid: VoxelGrid): BBox {
  const { nx, ny, nz, mask, dx, origin } = grid;
  let i0 = nx, j0 = ny, k0 = nz, i1 = -1, j1 = -1, k1 = -1;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      const row = nx * (j + ny * k);
      for (let i = 0; i < nx; i++) {
        if (mask[row + i] !== CELL_CONCRETE) continue;
        if (i < i0) i0 = i;
        if (i > i1) i1 = i;
        if (j < j0) j0 = j;
        if (j > j1) j1 = j;
        if (k < k0) k0 = k;
        if (k > k1) k1 = k;
      }
    }
  if (i1 < 0) return { min: [...origin] as Vec3, max: [...origin] as Vec3 };
  return {
    min: [origin[0] + i0 * dx, origin[1] + j0 * dx, origin[2] + k0 * dx],
    max: [origin[0] + (i1 + 1) * dx, origin[1] + (j1 + 1) * dx, origin[2] + (k1 + 1) * dx],
  };
}

// Perturbación irracional del rayo para evitar aristas/vértices exactos (m).
const EPS_X = Math.SQRT2 * 1e-7;
const EPS_Y = Math.PI * 1e-7;

/**
 * Voxeliza los cuerpos seleccionados. Celda de concreto: su centro está dentro de algún cuerpo
 * (paridad de intersecciones de un rayo +z por columna). Margen de 1 celda de aire en todos los lados.
 * Llena grid.bodyOf (índice del cuerpo seleccionado; NO_BODY fuera del concreto).
 * Suelo: ceil(depth/dx) capas bajo el concreto; en planta, bbox del concreto + max(1 m, depth) por lado.
 */
export const voxelize: VoxelizeFn = (bodies: ConcreteBody[], dx: number, soil: SoilProps): VoxelGrid => {
  const sel = bodies.filter((b) => b.selected);
  if (sel.length === 0 || !(dx > 0)) {
    return { origin: [0, 0, 0], dx, nx: 0, ny: 0, nz: 0, mask: new Uint8Array(0), soilLayers: 0 };
  }
  const bmin: Vec3 = [Infinity, Infinity, Infinity];
  const bmax: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of sel) {
    for (let a = 0; a < 3; a++) {
      bmin[a] = Math.min(bmin[a], b.bbox.min[a]);
      bmax[a] = Math.max(bmax[a], b.bbox.max[a]);
    }
  }
  const tol = 1e-9;
  const nc = [0, 1, 2].map((a) => Math.max(1, Math.ceil((bmax[a] - bmin[a]) / dx - tol)));
  const soilOn = soil.enabled && soil.depth > 0;
  const soilLayers = soilOn ? Math.ceil(soil.depth / dx - tol) : 0;
  const soilPlan = soilOn ? Math.ceil(Math.max(1, soil.depth) / dx - tol) : 0;
  const offXY = 1 + soilPlan; // celdas antes del concreto en x,y
  const offZ = 1 + soilLayers;
  const nx = nc[0] + 2 * offXY;
  const ny = nc[1] + 2 * offXY;
  const nz = nc[2] + offZ + 1;
  const origin: Vec3 = [bmin[0] - offXY * dx, bmin[1] - offXY * dx, bmin[2] - offZ * dx];
  const mask = new Uint8Array(nx * ny * nz);
  const bodyOf = new Uint16Array(nx * ny * nz).fill(NO_BODY);
  const grid: VoxelGrid = { origin, dx, nx, ny, nz, mask, soilLayers, bodyOf };

  // Concreto: paridad por columna, por cuerpo (la unión de cuerpos solapados es válida).
  const i0 = offXY, j0 = offXY, k0 = offZ;
  for (let bi = 0; bi < sel.length; bi++) {
    const body = sel[bi];
    const P = body.positions, T = body.indices;
    const hits: (number[] | undefined)[] = new Array(nc[0] * nc[1]);
    for (let t = 0; t < T.length; t += 3) {
      const a = 3 * T[t], b = 3 * T[t + 1], c = 3 * T[t + 2];
      const ax = P[a], ay = P[a + 1], az = P[a + 2];
      const bx = P[b], by = P[b + 1], bz = P[b + 2];
      const cx = P[c], cy = P[c + 1], cz = P[c + 2];
      const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); // 2·área en planta
      if (Math.abs(det) < 1e-18) continue; // triángulo vertical: no corta rayos +z
      const xmin = Math.min(ax, bx, cx), xmax = Math.max(ax, bx, cx);
      const ymin = Math.min(ay, by, cy), ymax = Math.max(ay, by, cy);
      const ci0 = Math.max(0, Math.floor((xmin - bmin[0]) / dx - 0.5) - 1);
      const ci1 = Math.min(nc[0] - 1, Math.ceil((xmax - bmin[0]) / dx - 0.5) + 1);
      const cj0 = Math.max(0, Math.floor((ymin - bmin[1]) / dx - 0.5) - 1);
      const cj1 = Math.min(nc[1] - 1, Math.ceil((ymax - bmin[1]) / dx - 0.5) + 1);
      for (let j = cj0; j <= cj1; j++) {
        const py = bmin[1] + (j + 0.5) * dx + EPS_Y;
        for (let i = ci0; i <= ci1; i++) {
          const px = bmin[0] + (i + 0.5) * dx + EPS_X;
          // Coordenadas baricéntricas en planta
          const l1 = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) / det;
          const l2 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / det;
          const l0 = 1 - l1 - l2;
          if (l0 <= 0 || l1 <= 0 || l2 <= 0) continue;
          const z = l0 * az + l1 * bz + l2 * cz;
          const key = i + nc[0] * j;
          (hits[key] ??= []).push(z);
        }
      }
    }
    for (let j = 0; j < nc[1]; j++)
      for (let i = 0; i < nc[0]; i++) {
        const zs = hits[i + nc[0] * j];
        if (!zs || zs.length < 2) continue;
        zs.sort((p, q) => p - q);
        for (let m = 0; m + 1 < zs.length; m += 2) {
          // centros zc = bmin_z + (k+0.5)dx dentro de [zs[m], zs[m+1])
          const kA = Math.max(0, Math.ceil((zs[m] - bmin[2]) / dx - 0.5));
          const kB = Math.min(nc[2] - 1, Math.ceil((zs[m + 1] - bmin[2]) / dx - 0.5) - 1);
          for (let k = kA; k <= kB; k++) {
            const idx = cellIndex(grid, i0 + i, j0 + j, k0 + k);
            mask[idx] = CELL_CONCRETE;
            // bodyOf: índice (en los cuerpos seleccionados) del primer cuerpo que contiene la celda (ARQUITECTURA 3.9).
            if (bodyOf[idx] === NO_BODY) bodyOf[idx] = bi;
          }
        }
      }
  }

  // Suelo: capas k in [1, k0), en planta i,j in [1, n-1) (deja 1 celda de aire en el borde y arriba/abajo).
  if (soilOn) {
    for (let k = 1; k < k0; k++)
      for (let j = 1; j < ny - 1; j++)
        for (let i = 1; i < nx - 1; i++) {
          const idx = cellIndex(grid, i, j, k);
          if (mask[idx] === 0) mask[idx] = CELL_SOIL;
        }
  }
  return grid;
};
