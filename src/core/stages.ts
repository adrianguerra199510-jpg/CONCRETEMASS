/**
 * Vaciado por capas o etapas (ARQUITECTURA.md 3.9).
 * Genera las capas horizontales (`makeLiftStages`), asigna cada celda de concreto a una etapa (`assignStages`)
 * y calcula volúmenes por etapa. Unidades SI: m, m³, h, °C.
 */
import {
  CELL_CONCRETE,
  NO_BODY,
  NO_STAGE,
  type AssignStagesFn,
  type BBox,
  type MakeLiftStagesFn,
  type PourStage,
  type VoxelGrid,
} from '../shared/types';

/**
 * Divide [zMin, zMax] (m) en capas de liftHeight (m); la última absorbe el resto si es menor que 0.5·liftHeight
 * (si no, el resto forma una capa propia). Capa i colocada a i·liftIntervalH (h) con la misma T de colocación (°C).
 * ACI 207.1R (colocación en capas) / ARQUITECTURA 3.9.
 */
export const makeLiftStages: MakeLiftStagesFn = (zMin, zMax, liftHeight, liftIntervalH, placementTemperature): PourStage[] => {
  const H = zMax - zMin;
  const tol = 1e-9;
  if (!(H > 0) || !(liftHeight > 0)) {
    return [{ id: 'capa-1', name: 'Capa 1', placementTimeH: 0, placementTemperature, zMin, zMax }];
  }
  let n = Math.floor(H / liftHeight + tol);
  const rest = H - n * liftHeight;
  if (n === 0) n = 1; // altura menor que una capa: una sola capa
  else if (rest > tol && rest >= 0.5 * liftHeight - tol) n += 1; // el resto es capa propia
  // si 0 < rest < 0.5·liftHeight, la última capa lo absorbe
  const stages: PourStage[] = [];
  for (let i = 0; i < n; i++) {
    stages.push({
      id: `capa-${i + 1}`,
      name: `Capa ${i + 1}`,
      placementTimeH: i * liftIntervalH,
      placementTemperature,
      zMin: zMin + i * liftHeight,
      zMax: i === n - 1 ? zMax : zMin + (i + 1) * liftHeight,
    });
  }
  return stages;
};

/**
 * Asigna grid.stageOf (se reconstruye en cada llamada: idempotente) y devuelve las etapas efectivas ordenadas por
 * placementTimeH (orden estable). El índice de etapa en stageOf es el índice en el arreglo devuelto.
 *  - 'unico' (o sin etapas definidas): una etapa 'Vaciado único' a t = 0 con input.placementTemperature.
 *  - 'capas': z del centro de la celda en [zMin, zMax); celdas fuera de todo rango van a la capa más cercana.
 *  - 'elementos': por grid.bodyOf y PourStage.bodyIds; cuerpos no listados van a una etapa implícita a t = 0.
 */
export const assignStages: AssignStagesFn = (grid, bodies, input): PourStage[] => {
  const n = grid.nx * grid.ny * grid.nz;
  const stageOf = new Uint8Array(n).fill(NO_STAGE);
  grid.stageOf = stageOf;
  const { mask, nx, ny, dx, origin } = grid;
  const cfg = input.stages;
  const T0 = input.placementTemperature;
  const sorted = (list: PourStage[]) => list.map((s, i) => ({ s, i })).sort((a, b) => a.s.placementTimeH - b.s.placementTimeH || a.i - b.i).map((x) => x.s);

  const single = (): PourStage[] => {
    for (let c = 0; c < n; c++) if (mask[c] === CELL_CONCRETE) stageOf[c] = 0;
    return [{ id: 'etapa-1', name: 'Vaciado único', placementTimeH: 0, placementTemperature: T0 }];
  };
  if (!cfg || cfg.mode === 'unico' || !cfg.stages || cfg.stages.length === 0) return single();
  if (cfg.stages.length > NO_STAGE - 1) throw new Error('Demasiadas etapas de vaciado (máx. 254).');

  if (cfg.mode === 'capas') {
    const stages = sorted(cfg.stages);
    const lo = stages.map((s) => s.zMin ?? -Infinity);
    const hi = stages.map((s) => s.zMax ?? Infinity);
    const nxy = nx * ny;
    for (let c = 0; c < n; c++) {
      if (mask[c] !== CELL_CONCRETE) continue;
      const z = origin[2] + (Math.floor(c / nxy) + 0.5) * dx;
      let best = -1;
      let bd = Infinity;
      for (let s = 0; s < stages.length; s++) {
        if (z >= lo[s] && z < hi[s]) { best = s; break; }
        const d = z < lo[s] ? lo[s] - z : z - hi[s];
        if (d < bd) { bd = d; best = s; }
      }
      stageOf[c] = best;
    }
    return stages;
  }

  // 'elementos'
  const bodyOf = grid.bodyOf;
  if (!bodyOf) throw new Error("assignStages: el modo 'elementos' requiere grid.bodyOf (use voxelize).");
  const sel = bodies.filter((b) => b.selected);
  const idToStage = new Map<string, number>(); // índice en cfg.stages
  cfg.stages.forEach((s, i) => (s.bodyIds ?? []).forEach((id) => { if (!idToStage.has(id)) idToStage.set(id, i); }));
  const bodyStage = sel.map((b) => idToStage.get(b.id) ?? -1);
  let implicit = false;
  for (let c = 0; c < n; c++) {
    if (mask[c] !== CELL_CONCRETE) continue;
    const b = bodyOf[c];
    if (b === NO_BODY || b >= bodyStage.length || bodyStage[b] < 0) implicit = true;
  }
  const all: PourStage[] = cfg.stages.slice();
  const implicitIdx = all.length;
  if (implicit) all.push({ id: 'etapa-resto', name: 'Resto del vaciado', placementTimeH: 0, placementTemperature: T0, bodyIds: [] });
  // Orden estable por hora; la etapa implícita va primero en empates de hora (es la base del vaciado).
  const order = all.map((s, i) => i).sort((a, b) => all[a].placementTimeH - all[b].placementTimeH || (a === implicitIdx ? -1 : b === implicitIdx ? 1 : a - b));
  const rank = new Int32Array(all.length);
  order.forEach((orig, r) => (rank[orig] = r));
  for (let c = 0; c < n; c++) {
    if (mask[c] !== CELL_CONCRETE) continue;
    const b = bodyOf[c];
    const orig = b === NO_BODY || b >= bodyStage.length || bodyStage[b] < 0 ? implicitIdx : bodyStage[b];
    stageOf[c] = rank[orig];
  }
  return order.map((i) => all[i]);
};

/** Volumen de concreto de cada etapa, m³ (celdas con grid.stageOf = s por dx³). */
export function stageVolumes(grid: VoxelGrid, stages: PourStage[]): number[] {
  const vols = new Array<number>(stages.length).fill(0);
  const so = grid.stageOf;
  if (!so) return vols;
  const cnt = new Array<number>(stages.length).fill(0);
  for (let c = 0; c < so.length; c++) {
    if (grid.mask[c] !== CELL_CONCRETE) continue;
    const s = so[c];
    if (s < cnt.length) cnt[s]++;
  }
  const V = grid.dx ** 3;
  return cnt.map((x) => x * V);
}

/** Índices de etapa presentes en celdas de concreto, ascendente. */
export function presentStages(grid: VoxelGrid): number[] {
  const so = grid.stageOf;
  if (!so) return [];
  const seen = new Set<number>();
  for (let c = 0; c < so.length; c++) if (grid.mask[c] === CELL_CONCRETE && so[c] !== NO_STAGE) seen.add(so[c]);
  return [...seen].sort((a, b) => a - b);
}

/** BBox (caras de celda) de las celdas de concreto de la etapa s, m. null si la etapa no tiene celdas. */
export function stageBBox(grid: VoxelGrid, stage: number): BBox | null {
  const { nx, ny, nz, mask, dx, origin, stageOf } = grid;
  if (!stageOf) return null;
  let i0 = nx, j0 = ny, k0 = nz, i1 = -1, j1 = -1, k1 = -1;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      const row = nx * (j + ny * k);
      for (let i = 0; i < nx; i++) {
        if (mask[row + i] !== CELL_CONCRETE || stageOf[row + i] !== stage) continue;
        if (i < i0) i0 = i;
        if (i > i1) i1 = i;
        if (j < j0) j0 = j;
        if (j > j1) j1 = j;
        if (k < k0) k0 = k;
        if (k > k1) k1 = k;
      }
    }
  if (i1 < 0) return null;
  return {
    min: [origin[0] + i0 * dx, origin[1] + j0 * dx, origin[2] + k0 * dx],
    max: [origin[0] + (i1 + 1) * dx, origin[1] + (j1 + 1) * dx, origin[2] + (k1 + 1) * dx],
  };
}
