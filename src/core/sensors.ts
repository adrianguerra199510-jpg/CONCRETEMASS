/**
 * Ubicación automática de termocuplas (ARQUITECTURA.md 3.8).
 * Base: ACI 207.1R y especificaciones de concreto masivo de DOT (FDOT, TxDOT): se instrumentan el punto más caliente
 * (núcleo) y las superficies más frías cercanas, con redundancia. Unidades SI (m).
 */
import {
  CELL_AIR,
  CELL_CONCRETE,
  CELL_SOIL,
  CONTACT_LENGTH_CONCRETE,
  CONTACT_LENGTH_SOIL,
  type BBox,
  type FaceBC,
  type FaceId,
  type PipeCircuit,
  type PlaceSensorsFn,
  type Sensor,
  type SensorDimensionsFn,
  type SensorRole,
  type SensorSettings,
  type Vec3,
  type VoxelGrid,
} from '../shared/types';
import { presentStages, stageBBox } from './stages';
import { concreteBBox } from './voxelize';

/** BBox (caras de celda) del concreto de la malla. */
export const concreteBoxFromGrid = concreteBBox;

const INF = 1e20;
const EPS = 1e-9;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** Transformada de distancia euclidiana al cuadrado 1D (Felzenszwalb & Huttenlocher 2012), in situ sobre `f`. */
function edt1d(f: Float64Array, n: number, v: Int32Array, z: Float64Array, out: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const d = q - v[k];
    out[q] = d * d + f[v[k]];
  }
}

/** EDT 3D exacta separable (cuadrado de la distancia en unidades de red) sobre un arreglo nx·ny·nz con fuentes = 0. */
export function edt3d(src: Uint8Array, nx: number, ny: number, nz: number): Float64Array {
  const N = nx * ny * nz;
  const d = new Float64Array(N);
  for (let i = 0; i < N; i++) d[i] = src[i] ? 0 : INF;
  const m = Math.max(nx, ny, nz);
  const f = new Float64Array(m);
  const out = new Float64Array(m);
  const v = new Int32Array(m);
  const z = new Float64Array(m + 1);
  const pass = (n: number, stride: number, starts: number[]) => {
    for (const s0 of starts) {
      let any = false;
      for (let q = 0; q < n; q++) {
        f[q] = d[s0 + q * stride];
        if (f[q] < INF) any = true;
      }
      if (!any) continue;
      edt1d(f, n, v, z, out);
      for (let q = 0; q < n; q++) d[s0 + q * stride] = out[q];
    }
  };
  const sx: number[] = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) sx.push(nx * (j + ny * k));
  pass(nx, 1, sx);
  const sy: number[] = [];
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) sy.push(i + nx * ny * k);
  pass(ny, nx, sy);
  const sz: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) sz.push(i + nx * j);
  pass(nz, nx * ny, sz);
  return d;
}

const DIRS: { f: FaceId; d: Vec3 }[] = [
  { f: '-x', d: [-1, 0, 0] },
  { f: '+x', d: [1, 0, 0] },
  { f: '-y', d: [0, -1, 0] },
  { f: '+y', d: [0, 1, 0] },
  { f: '-z', d: [0, 0, -1] },
  { f: '+z', d: [0, 0, 1] },
];

/**
 * Distancia (m) de cada celda de concreto a la cara de pérdida más cercana (NaN fuera del concreto; INF si no hay).
 * Caras de pérdida: cara libre (aire/borde) con kind ≠ 'adiabatica'. Cara contra celda de suelo modelada: pérdida
 * reducida, distancia ×2 (ARQUITECTURA 3.8 punto 1). La distancia es a los centros de cara (red doble de paso dx/2).
 * Con enfriamiento, las celdas de concreto atravesadas por tramos de tubería (muestreo cada dx/4, peso 1.0) también son
 * fuentes de pérdida (ARQUITECTURA 3.8 punto 1b), de modo que el núcleo queda entre tuberías y lejos de superficies.
 */
function lossDistance(grid: VoxelGrid, faces: FaceBC[], circuits: PipeCircuit[] = [], stage?: number): Float64Array {
  const { nx, ny, nz, dx, mask } = grid;
  // Con `stage` (ARQUITECTURA 3.9): solo cuentan las celdas de esa etapa; la interfaz con concreto de otra etapa es una
  // fuente de pérdida con peso 1.
  const stageOf = stage === undefined ? undefined : grid.stageOf;
  const inStage = (c: number) => !stageOf || stageOf[c] === stage;
  const Lx = 2 * nx + 1;
  const Ly = 2 * ny + 1;
  const Lz = 2 * nz + 1;
  const air = new Uint8Array(Lx * Ly * Lz);
  const soil = new Uint8Array(Lx * Ly * Lz);
  let anyAir = false;
  let anySoil = false;
  const kindOf = (f: FaceId) => faces.find((b) => b.face === f)?.kind;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        if (mask[i + nx * (j + ny * k)] !== CELL_CONCRETE || !inStage(i + nx * (j + ny * k))) continue;
        for (const { f, d } of DIRS) {
          const ni = i + d[0], nj = j + d[1], nk = k + d[2];
          const inside = ni >= 0 && ni < nx && nj >= 0 && nj < ny && nk >= 0 && nk < nz;
          const nm = inside ? mask[ni + nx * (nj + ny * nk)] : CELL_AIR;
          const sameStage = nm === CELL_CONCRETE && inStage(ni + nx * (nj + ny * nk));
          if (sameStage) continue;
          // centro de la cara en la red doble: 2·(i,j,k)+1 + d
          const li = 2 * i + 1 + d[0], lj = 2 * j + 1 + d[1], lk = 2 * k + 1 + d[2];
          const idx = li + Lx * (lj + Ly * lk);
          if (nm === CELL_CONCRETE) {
            air[idx] = 1; // interfaz con otra etapa
            anyAir = true;
          } else if (nm === CELL_SOIL) {
            soil[idx] = 1;
            anySoil = true;
          } else {
            const kd = kindOf(f);
            if (kd && kd !== 'adiabatica') {
              air[idx] = 1;
              anyAir = true;
            }
          }
        }
      }
  // Tuberías internas: fuente en el centro de cada celda de concreto atravesada (muestreo cada dx/4 sobre cada tramo).
  for (const c of circuits) {
    for (let q = 1; q < c.points.length; q++) {
      const a = c.points[q - 1];
      const b = c.points[q];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const n = Math.max(1, Math.ceil(len / (dx / 4)));
      for (let m = 0; m <= n; m++) {
        const t = m / n;
        const i = Math.floor((a[0] + (b[0] - a[0]) * t - grid.origin[0]) / dx);
        const j = Math.floor((a[1] + (b[1] - a[1]) * t - grid.origin[1]) / dx);
        const k = Math.floor((a[2] + (b[2] - a[2]) * t - grid.origin[2]) / dx);
        if (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nz) continue;
        if (mask[i + nx * (j + ny * k)] !== CELL_CONCRETE || !inStage(i + nx * (j + ny * k))) continue;
        air[2 * i + 1 + Lx * (2 * j + 1 + Ly * (2 * k + 1))] = 1;
        anyAir = true;
      }
    }
  }
  const dA = anyAir ? edt3d(air, Lx, Ly, Lz) : null;
  const dS = anySoil ? edt3d(soil, Lx, Ly, Lz) : null;
  const half = dx / 2;
  const res = new Float64Array(nx * ny * nz).fill(NaN);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const c = i + nx * (j + ny * k);
        if (mask[c] !== CELL_CONCRETE || !inStage(c)) continue;
        const li = 2 * i + 1 + Lx * (2 * j + 1 + Ly * (2 * k + 1));
        let best = INF;
        if (dA && dA[li] < INF) best = Math.sqrt(dA[li]) * half;
        if (dS && dS[li] < INF) best = Math.min(best, 2 * Math.sqrt(dS[li]) * half);
        res[c] = best;
      }
  return res;
}

/** Resistencia a t = 0 usada para elegir la esquina más expuesta, m²K/W (Infinity = adiabática). Contactos: L/k_ref (k_ref = 2.0 W/mK). */
function faceR0(bc: FaceBC | undefined): number {
  if (!bc) return Infinity;
  switch (bc.kind) {
    case 'encofrado':
      return (0 < bc.formworkRemovalH ? bc.formworkR : 0) + (0 < bc.insulationRemovalH ? bc.insulationR : 0);
    case 'expuesta':
      return 0 < bc.insulationRemovalH ? bc.insulationR : 0;
    case 'concretoExistente':
      return CONTACT_LENGTH_CONCRETE / 2.0;
    case 'suelo':
      return CONTACT_LENGTH_SOIL / 2.0;
    default:
      return Infinity;
  }
}

/**
 * Deriva los sensores de un set a partir de la posición del núcleo (m): núcleo, superficie superior, lateral y fondo
 * (ARQUITECTURA 3.8 punto 3). Devuelve sensores con id/label provisionales (los reasigna quien los use).
 */
export function deriveSetSensors(grid: VoxelGrid, faces: FaceBC[], core: Vec3, set: number, settings: SensorSettings, stage?: number): Sensor[] {
  const { nx, ny, nz, dx, mask: gmask, origin } = grid;
  // Con `stage` (ARQUITECTURA 3.9) solo se consideran las celdas de concreto de esa etapa.
  const mask = stage !== undefined && grid.stageOf ? gmask.map((m, c) => (m === CELL_CONCRETE && grid.stageOf![c] !== stage ? 3 : m)) : gmask;
  const depth = settings.surfaceDepth;
  const red = Math.max(1, settings.redundancy);
  const faceOf = (f: FaceId) => faces.find((b) => b.face === f);
  const out: Sensor[] = [];
  const push = (role: SensorRole, position: Vec3, description: string) => {
    out.push({
      id: `tc-set${set}-${role}`, label: '', role,
      position: [round3(position[0]), round3(position[1]), round3(position[2])],
      redundancy: red, auto: true, description, set, ...(stage !== undefined ? { stage } : {}),
    });
  };
  const cellAt = (p: Vec3): [number, number, number] | null => {
    const i = Math.floor((p[0] - origin[0]) / dx + 1e-9);
    const j = Math.floor((p[1] - origin[1]) / dx + 1e-9);
    const k = Math.floor((p[2] - origin[2]) / dx + 1e-9);
    if (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nz) return null;
    return mask[i + nx * (j + ny * k)] === CELL_CONCRETE ? [i, j, k] : null;
  };
  let cell = cellAt(core);
  if (!cell) {
    // El punto cae fuera del concreto: se usa la celda de concreto más cercana.
    let bd = Infinity;
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          if (mask[i + nx * (j + ny * k)] !== CELL_CONCRETE) continue;
          const dd = Math.hypot(origin[0] + (i + 0.5) * dx - core[0], origin[1] + (j + 0.5) * dx - core[1], origin[2] + (k + 0.5) * dx - core[2]);
          if (dd < bd - EPS) { bd = dd; cell = [i, j, k]; }
        }
  }
  if (!cell) return out;
  const [ci, cj, ck] = cell;
  const [x, y, z] = [round3(core[0]), round3(core[1]), round3(core[2])];
  let top = NaN;
  for (let k = nz - 1; k >= 0; k--) if (mask[ci + nx * (cj + ny * k)] === CELL_CONCRETE) { top = origin[2] + (k + 1) * dx; break; }
  let bottom = NaN;
  for (let k = 0; k < nz; k++) if (mask[ci + nx * (cj + ny * k)] === CELL_CONCRETE) { bottom = origin[2] + k * dx; break; }
  push('nucleo', [x, y, z], 'Núcleo — punto más alejado de superficies con pérdida y de tuberías');
  push('superficieSuperior', [x, y, top - depth], `Superficie superior — ${depth * 1000} mm bajo la cara superior, misma (x, y) del núcleo`);
  // Lateral: cara vertical de pérdida más cercana a la cota del núcleo.
  let bestD = Infinity;
  let bestPos: Vec3 | null = null;
  for (const { f, d } of DIRS.slice(0, 4)) {
    let i = ci, j = cj;
    for (;;) {
      const ni = i + d[0], nj = j + d[1];
      if (ni < 0 || ni >= nx || nj < 0 || nj >= ny || mask[ni + nx * (nj + ny * ck)] !== CELL_CONCRETE) break;
      i = ni; j = nj;
    }
    const ni = i + d[0], nj = j + d[1];
    const free = ni < 0 || ni >= nx || nj < 0 || nj >= ny || mask[ni + nx * (nj + ny * ck)] === CELL_AIR;
    const kd = faceOf(f)?.kind;
    if (!free || !kd || kd === 'adiabatica') continue;
    const coord = d[0] !== 0 ? origin[0] + (d[0] < 0 ? i : i + 1) * dx : origin[1] + (d[1] < 0 ? j : j + 1) * dx;
    const cur = d[0] !== 0 ? x : y;
    const dd = Math.abs(coord - cur);
    if (dd < bestD - EPS) {
      bestD = dd;
      bestPos = d[0] !== 0 ? [coord - d[0] * depth, y, z] : [x, coord - d[1] * depth, z];
    }
  }
  if (bestPos) push('superficieLateral', bestPos, `Superficie lateral — ${depth * 1000} mm hacia adentro de la cara vertical más cercana, a la cota del núcleo`);
  if (settings.includeBottom) push('fondo', [x, y, bottom + depth], `Fondo — ${depth * 1000} mm sobre la cara inferior, misma (x, y) del núcleo`);
  return out;
}

export const placeSensors: PlaceSensorsFn = (grid: VoxelGrid, faces: FaceBC[], circuits: PipeCircuit[], settings: SensorSettings): Sensor[] => {
  const { nx, ny, nz, dx, mask, origin } = grid;
  const bb = concreteBBox(grid);
  const sensors: Sensor[] = [];
  let hasConcrete = false;
  for (let c = 0; c < mask.length; c++) if (mask[c] === CELL_CONCRETE) { hasConcrete = true; break; }
  if (!hasConcrete) return sensors;
  const depth = settings.surfaceDepth;
  const red = Math.max(1, settings.redundancy);
  const faceOf = (f: FaceId) => faces.find((b) => b.face === f);

  // Por etapa (ARQUITECTURA 3.9) si hay más de una etapa con concreto; si no, un solo bloque (comportamiento 3.8).
  const present = presentStages(grid);
  const staged = present.length > 1;
  const blocks: (number | undefined)[] = staged ? present : [undefined];
  const tagOf = (st: number | undefined): number => (st !== undefined ? st : present.length === 1 ? present[0] : 0);
  const stageOf = grid.stageOf;

  const push = (role: SensorRole, position: Vec3, description: string, set: number, redundancy: number, stage: number, circuitId?: string) => {
    const n = sensors.length + 1;
    const label = `TC-${String(n).padStart(2, '0')}`;
    const s: Sensor = {
      id: `tc-${n}`, label, role,
      position: [round3(position[0]), round3(position[1]), round3(position[2])],
      redundancy, auto: true, description, set, stage,
    };
    if (circuitId !== undefined) s.circuitId = circuitId;
    sensors.push(s);
  };

  let setCounter = 0;
  for (const st of blocks) {
    const sbb = st === undefined ? bb : stageBBox(grid, st);
    if (!sbb) continue;
    const inStage = (c: number) => st === undefined || !stageOf || stageOf[c] === st;
    const tag = tagOf(st);
    const stageNote = staged ? ` (etapa ${tag + 1})` : '';
    // Con circuitos (enfriamiento activo) las tuberías internas actúan como fuentes de pérdida en la EDT.
    const circs = st === undefined ? circuits : circuits.filter((c) => (c.stage ?? 0) === st);
    const dist = lossDistance(grid, faces, circs, st);

    // Set de núcleo: franjas a lo largo del eje horizontal mayor.
    const Lx = sbb.max[0] - sbb.min[0];
    const Ly = sbb.max[1] - sbb.min[1];
    const axis = Lx >= Ly ? 0 : 1;
    const L = axis === 0 ? Lx : Ly;
    const nSets = Math.max(1, Math.ceil(L / settings.maxCoreSpacing - 1e-9));
    const stripLen = L / nSets;
    const cen: Vec3 = [(sbb.min[0] + sbb.max[0]) / 2, (sbb.min[1] + sbb.max[1]) / 2, (sbb.min[2] + sbb.max[2]) / 2];
    const tol = 1e-6 * dx;

    const cores: Vec3[] = [];
    for (let s = 0; s < nSets; s++) {
      const lo = sbb.min[axis] + s * stripLen;
      const hi = lo + stripLen;
      const sc: Vec3 = [cen[0], cen[1], cen[2]];
      sc[axis] = (lo + hi) / 2;
      // Celdas de la franja y distancia máxima.
      const strip: number[] = [];
      let bd = -1;
      for (let k = 0; k < nz; k++)
        for (let j = 0; j < ny; j++)
          for (let i = 0; i < nx; i++) {
            const c = i + nx * (j + ny * k);
            if (mask[c] !== CELL_CONCRETE || !inStage(c)) continue;
            const a = origin[axis] + ((axis === 0 ? i : j) + 0.5) * dx;
            // franja [lo, hi); la última incluye su extremo
            if (a < lo - EPS || (a >= hi - EPS && s < nSets - 1) || a > hi + EPS) continue;
            strip.push(c);
            if (dist[c] > bd) bd = dist[c];
          }
      if (!strip.length) continue;
      const center = (c: number): Vec3 => {
        const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
        return [origin[0] + (i + 0.5) * dx, origin[1] + (j + 0.5) * dx, origin[2] + (k + 0.5) * dx];
      };
      // Empate (tolerancia 1e-6·dx): ganadora = la más cercana al centroide de la franja; núcleo = centroide de la
      // componente conexa (6 vecinos) de celdas empatadas que contiene a la ganadora (ARQUITECTURA 3.8 punto 2).
      const tied = new Set<number>();
      for (const c of strip) if (dist[c] >= bd - tol) tied.add(c);
      let win = -1;
      let bdc = Infinity;
      for (const c of tied) {
        const p = center(c);
        const dc = Math.hypot(p[0] - sc[0], p[1] - sc[1], p[2] - sc[2]);
        if (dc < bdc - EPS || (Math.abs(dc - bdc) <= EPS && c < win)) { bdc = dc; win = c; }
      }
      const comp = new Set<number>([win]);
      const queue = [win];
      while (queue.length) {
        const c = queue.pop()!;
        const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
        for (const { d } of DIRS) {
          const ni = i + d[0], nj = j + d[1], nk = k + d[2];
          if (ni < 0 || ni >= nx || nj < 0 || nj >= ny || nk < 0 || nk >= nz) continue;
          const nc = ni + nx * (nj + ny * nk);
          if (tied.has(nc) && !comp.has(nc)) { comp.add(nc); queue.push(nc); }
        }
      }
      const acc: Vec3 = [0, 0, 0];
      for (const c of comp) {
        const p = center(c);
        acc[0] += p[0]; acc[1] += p[1]; acc[2] += p[2];
      }
      cores.push([round3(acc[0] / comp.size), round3(acc[1] / comp.size), round3(acc[2] / comp.size)]);
    }

    cores.forEach((core) => {
      setCounter++;
      for (const d of deriveSetSensors(grid, faces, core, setCounter, settings, staged ? st : undefined)) {
        push(d.role, d.position, d.description + stageNote, d.set, d.redundancy, tag);
      }
    });

    // Esquina más expuesta: arista vertical superior con menor suma de R de las dos caras laterales (t = 0).
    if (settings.includeCorner) {
      const cands: { sx: -1 | 1; sy: -1 | 1 }[] = [
        { sx: -1, sy: -1 }, { sx: 1, sy: -1 }, { sx: -1, sy: 1 }, { sx: 1, sy: 1 },
      ];
      let bestC = cands[0];
      let bestR = Infinity;
      for (const c of cands) {
        const r = faceR0(faceOf(c.sx < 0 ? '-x' : '+x')) + faceR0(faceOf(c.sy < 0 ? '-y' : '+y'));
        if (r < bestR - EPS) { bestR = r; bestC = c; }
      }
      let p: Vec3 = [
        bestC.sx < 0 ? sbb.min[0] + depth : sbb.max[0] - depth,
        bestC.sy < 0 ? sbb.min[1] + depth : sbb.max[1] - depth,
        sbb.max[2] - depth,
      ];
      const ci = Math.floor((p[0] - origin[0]) / dx), cj = Math.floor((p[1] - origin[1]) / dx), ck = Math.floor((p[2] - origin[2]) / dx);
      const ok = ci >= 0 && ci < nx && cj >= 0 && cj < ny && ck >= 0 && ck < nz
        && mask[ci + nx * (cj + ny * ck)] === CELL_CONCRETE && inStage(ci + nx * (cj + ny * ck));
      if (!ok) {
        let bd = Infinity;
        for (let k = 0; k < nz; k++)
          for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++) {
              if (mask[i + nx * (j + ny * k)] !== CELL_CONCRETE || !inStage(i + nx * (j + ny * k))) continue;
              const q: Vec3 = [origin[0] + (i + 0.5) * dx, origin[1] + (j + 0.5) * dx, origin[2] + (k + 0.5) * dx];
              const dd = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
              if (dd < bd - EPS) { bd = dd; p = q; }
            }
      }
      push('esquina', p, `Esquina más expuesta${stageNote} — arista vertical superior (${bestC.sx < 0 ? '−x' : '+x'}, ${bestC.sy < 0 ? '−y' : '+y'}), ${depth * 1000} mm de cada cara`, 0, red, tag);
    }
  }

  // Ambiente: 1.0 m fuera del centro de la cara −y, a la cota superior del concreto.
  push('ambiente', [(bb.min[0] + bb.max[0]) / 2, bb.min[1] - 1.0, bb.max[2]], 'Ambiente — 1.0 m fuera de la cara −y, a la cota superior', 0, 1, 0);

  // Agua: entrada y salida de cada circuito.
  if (settings.includeWater) {
    for (const c of circuits) {
      if (c.points.length < 2) continue;
      const cs = c.stage ?? 0;
      push('aguaEntrada', c.points[0], `Agua — entrada del circuito ${c.id}`, 0, 1, cs, c.id);
      push('aguaSalida', c.points[c.points.length - 1], `Agua — salida del circuito ${c.id}`, 0, 1, cs, c.id);
    }
  }
  return sensors;
};

/** Medidas de ubicación respecto al bbox del concreto (m), redondeadas a mm. */
export const sensorDimensions: SensorDimensionsFn = (position: Vec3, box: BBox) => ({
  fromMinX: round3(position[0] - box.min[0]),
  fromMinY: round3(position[1] - box.min[1]),
  fromBottom: round3(position[2] - box.min[2]),
  depthFromTop: round3(box.max[2] - position[2]),
});
