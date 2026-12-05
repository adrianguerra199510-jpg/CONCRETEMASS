/**
 * Campo nodal continuo para esfuerzos (σ₁), índice de fisuración (I_cr) y fisuración (docs/ARQUITECTURA.md §4.4).
 * Lógica pura (sin DOM ni three.js): promedio de los valores de elemento a nodos, muestreo trilineal del campo nodal
 * (corteza exterior y tapas de corte) y mapas de color continuos. Unidades: σ₁ en MPa, I_cr adimensional, longitudes en m.
 *
 * Método: la malla mecánica son elementos cúbicos de lado h (m) con valores constantes por elemento. Para quitar el
 * aspecto escalonado el valor de cada NODO (esquina de elemento) es el promedio ponderado por volumen de los ≤ 8
 * elementos ACTIVOS (valor finito) que lo comparten; luego el campo se interpola trilinealmente entre nodos (equivale a
 * una interpolación Q1 de elementos finitos). Promedio nodal: Zienkiewicz & Zhu, método de suavizado nodal (SPR simplificado).
 *
 * I_cr = f_t/σ₁ (JCI 2016) diverge cuando σ₁ → 0⁺ y el solver devuelve 99 (tope 6 en el visor) si σ₁ ≤ 0, de modo que
 * promediar I_cr directamente crearía artefactos (un nodo vecino a un elemento sin tracción saldría ≈ 50). Se elige promediar la
 * DEMANDA relativa s = σ₁/f_t = 1/I_cr (acotada: s ≥ 1/ICR_CAP) y volver a invertir: I_cr,nodo = 1/⟨1/I_cr⟩ (media armónica
 * ponderada). Es equivalente a promediar σ₁ con f_t compartido, nunca supera ICR_CAP y es conservadora (pesa más el elemento
 * más solicitado).
 */

/** Tope de I_cr para promediar (el solver usa 99 si σ₁ ≤ 0; el visor satura a 6). */
export const ICR_CAP_NODAL = 6;
/** I_cr mínimo admitido al invertir (evita 1/0 y valores no físicos). */
const ICR_FLOOR = 0.05;

export interface ElemGridSpec {
  origin: readonly [number, number, number];
  /** Lado del elemento h, m. */
  size: number;
  nx: number;
  ny: number;
  nz: number;
}

// ───────────────────────────── Mapa elemento → nodo (CSR) ─────────────────────────────

export interface NodeMap {
  /** Nodos por eje (n+1). */
  nnx: number;
  nny: number;
  nnz: number;
  nNodes: number;
  nElems: number;
  /** CSR: elementos del nodo k = elems[start[k] .. start[k+1]). */
  start: Int32Array;
  elems: Int32Array;
}

/** Índice lineal de nodo (i,j,k) con i∈[0,nx], j∈[0,ny], k∈[0,nz]. */
export const nodeIndex = (nnx: number, nny: number, i: number, j: number, k: number): number => i + nnx * (j + nny * k);

/** Construye el CSR de los elementos que comparten cada nodo (una sola vez por malla). */
export function buildNodeMap(eg: Pick<ElemGridSpec, 'nx' | 'ny' | 'nz'>): NodeMap {
  const { nx, ny, nz } = eg;
  const nnx = nx + 1;
  const nny = ny + 1;
  const nnz = nz + 1;
  const nNodes = nnx * nny * nnz;
  const start = new Int32Array(nNodes + 1);
  // Pasada 1: conteo (nodos esquina de cada elemento)
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        for (let dk = 0; dk < 2; dk++)
          for (let dj = 0; dj < 2; dj++)
            for (let di = 0; di < 2; di++) start[nodeIndex(nnx, nny, i + di, j + dj, k + dk) + 1]++;
  for (let n = 0; n < nNodes; n++) start[n + 1] += start[n];
  const elems = new Int32Array(start[nNodes]);
  const fill = new Int32Array(nNodes);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const e = i + nx * (j + ny * k);
        for (let dk = 0; dk < 2; dk++)
          for (let dj = 0; dj < 2; dj++)
            for (let di = 0; di < 2; di++) {
              const n = nodeIndex(nnx, nny, i + di, j + dj, k + dk);
              elems[start[n] + fill[n]++] = e;
            }
      }
  return { nnx, nny, nnz, nNodes, nElems: nx * ny * nz, start, elems };
}

/**
 * Valores nodales = promedio ponderado por volumen de los elementos activos (finitos) que comparten el nodo:
 * v_n = Σ(V_e·v_e)/ΣV_e. `vol` (m³) opcional; sin él todos los elementos pesan igual (cubos de lado h ⇒ V_e = h³).
 * NaN si el nodo no toca ningún elemento activo. `out` se sobrescribe y se devuelve.
 */
export function elemToNodes(map: NodeMap, elem: ArrayLike<number>, out: Float32Array, vol?: ArrayLike<number>): Float32Array {
  const { start, elems, nNodes } = map;
  for (let n = 0; n < nNodes; n++) {
    let sw = 0;
    let sv = 0;
    for (let p = start[n]; p < start[n + 1]; p++) {
      const e = elems[p];
      const v = elem[e];
      if (v === v && v - v === 0) {
        const w = vol ? vol[e] : 1;
        sw += w;
        sv += w * v;
      }
    }
    out[n] = sw > 0 ? sv / sw : NaN;
  }
  return out;
}

/**
 * I_cr nodal sin artefactos de «sin tracción»: promedia la demanda s = 1/min(I_cr, cap) (= σ₁/f_t, ≥ 1/cap) ponderada por volumen
 * y la invierte: I_cr,nodo = 1/⟨s⟩ ∈ [ICR_FLOOR, cap]. Un elemento con I_cr = 99 cuenta como `cap`, no como 99.
 */
export function elemToNodesIcr(map: NodeMap, icr: ArrayLike<number>, out: Float32Array, vol?: ArrayLike<number>, cap = ICR_CAP_NODAL): Float32Array {
  const { start, elems, nNodes } = map;
  for (let n = 0; n < nNodes; n++) {
    let sw = 0;
    let ss = 0;
    for (let p = start[n]; p < start[n + 1]; p++) {
      const e = elems[p];
      let v = icr[e];
      if (v === v && v - v === 0) {
        if (v > cap) v = cap;
        if (v < ICR_FLOOR) v = ICR_FLOOR;
        const w = vol ? vol[e] : 1;
        sw += w;
        ss += w / v;
      }
    }
    out[n] = sw > 0 ? sw / ss : NaN;
  }
  return out;
}

/**
 * Mínimo acumulado por NODO de I_cr nodal hasta el snapshot i (la fisura no se cierra): min_k≤i I_cr,nodo(k).
 * `fill(k, out)` calcula el I_cr nodal del snapshot entero k (p. ej. con `elemToNodesIcr`). Caché por índice entero.
 */
export class NodalCumulativeMin {
  private cum: Float32Array[] = [];
  private tmp: Float32Array;
  constructor(
    private nSnaps: number,
    private nNodes: number,
    private fill: (k: number, out: Float32Array) => void,
  ) {
    this.tmp = new Float32Array(nNodes);
  }

  /** Mínimo acumulado exacto hasta el snapshot entero i (arreglo de la caché; no modificar). */
  at(i: number): Float32Array {
    const last = Math.min(Math.max(Math.floor(i), 0), this.nSnaps - 1);
    for (let k = this.cum.length; k <= last; k++) {
      const m = new Float32Array(this.nNodes);
      this.fill(k, this.tmp);
      if (k === 0) m.set(this.tmp);
      else {
        const prev = this.cum[k - 1];
        for (let n = 0; n < m.length; n++) {
          const a = prev[n];
          const b = this.tmp[n];
          m[n] = a === a && b === b ? Math.min(a, b) : a === a ? a : b;
        }
      }
      this.cum.push(m);
    }
    return this.cum[last];
  }

  /** Mínimo acumulado hasta el snapshot i (floor) combinado con el I_cr nodal `instant` ya interpolado en la posición actual. */
  atPos(i: number, instant: ArrayLike<number>, out: Float32Array): Float32Array {
    const base = this.at(i);
    for (let n = 0; n < out.length; n++) {
      const a = base[n];
      const b = instant[n];
      out[n] = a === a && b === b ? Math.min(a, b) : a === a ? a : b;
    }
    return out;
  }
}

// ───────────────────────────── Muestreo trilineal del campo nodal ─────────────────────────────

/**
 * Valor del campo nodal en el punto (x,y,z) (m) por interpolación trilineal entre los 8 nodos de la celda que lo contiene.
 * Los nodos sin dato (NaN) se excluyen y se renormalizan los pesos (borde del concreto); NaN si no queda ninguno o si el punto
 * cae fuera de la malla de elementos (tolerancia 1e-6·h).
 */
export function sampleNodal(nodal: ArrayLike<number>, g: ElemGridSpec, x: number, y: number, z: number): number {
  const h = g.size;
  const fx = (x - g.origin[0]) / h;
  const fy = (y - g.origin[1]) / h;
  const fz = (z - g.origin[2]) / h;
  const tol = 1e-6;
  if (fx < -tol || fy < -tol || fz < -tol || fx > g.nx + tol || fy > g.ny + tol || fz > g.nz + tol) return NaN;
  const ci = Math.min(Math.max(Math.floor(fx), 0), g.nx - 1);
  const cj = Math.min(Math.max(Math.floor(fy), 0), g.ny - 1);
  const ck = Math.min(Math.max(Math.floor(fz), 0), g.nz - 1);
  const nnx = g.nx + 1;
  const nny = g.ny + 1;
  return gather(nodal, nnx, nnx * nny, ci + nnx * (cj + nny * ck), clamp01(fx - ci), clamp01(fy - cj), clamp01(fz - ck));
}

const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);

/** Trilineal en la celda cuyo nodo inferior es `b`; sx = nodos en x, sxy = nodos por plano z. Ignora NaN (renormaliza). */
function gather(nodal: ArrayLike<number>, sx: number, sxy: number, b: number, tx: number, ty: number, tz: number): number {
  let sw = 0;
  let sv = 0;
  let nearest = NaN;
  let nearW = -1;
  for (let dk = 0; dk < 2; dk++) {
    const wz = dk ? tz : 1 - tz;
    for (let dj = 0; dj < 2; dj++) {
      const wy = dj ? ty : 1 - ty;
      for (let di = 0; di < 2; di++) {
        const v = nodal[b + di + dj * sx + dk * sxy];
        if (v !== v) continue;
        const w = (di ? tx : 1 - tx) * wy * wz;
        sw += w;
        sv += w * v;
        if (w > nearW) {
          nearW = w;
          nearest = v;
        }
      }
    }
  }
  return sw > 1e-9 ? sv / sw : nearest;
}

/** Celda y coordenadas locales precalculadas de un conjunto de puntos (vértices de la corteza), para muestrear cada cuadro sin recalcular. */
export interface SurfaceSampler {
  n: number;
  /** Índice del nodo inferior de la celda de cada punto (−1 = fuera de la malla). */
  base: Int32Array;
  /** Coordenadas locales (tx,ty,tz) ∈ [0,1], 3 por punto. */
  t: Float32Array;
  sx: number;
  sxy: number;
}

/** Precalcula la celda y las coordenadas locales de `positions` (xyz, m) en la malla de elementos `g`. */
export function buildSurfaceSampler(positions: ArrayLike<number>, g: ElemGridSpec): SurfaceSampler {
  const n = Math.floor(positions.length / 3);
  const base = new Int32Array(n);
  const t = new Float32Array(3 * n);
  const h = g.size;
  const nnx = g.nx + 1;
  const nny = g.ny + 1;
  const tol = 1e-6;
  for (let v = 0; v < n; v++) {
    const fx = (positions[3 * v] - g.origin[0]) / h;
    const fy = (positions[3 * v + 1] - g.origin[1]) / h;
    const fz = (positions[3 * v + 2] - g.origin[2]) / h;
    if (fx < -tol || fy < -tol || fz < -tol || fx > g.nx + tol || fy > g.ny + tol || fz > g.nz + tol) {
      base[v] = -1;
      continue;
    }
    const ci = Math.min(Math.max(Math.floor(fx), 0), g.nx - 1);
    const cj = Math.min(Math.max(Math.floor(fy), 0), g.ny - 1);
    const ck = Math.min(Math.max(Math.floor(fz), 0), g.nz - 1);
    base[v] = ci + nnx * (cj + nny * ck);
    t[3 * v] = clamp01(fx - ci);
    t[3 * v + 1] = clamp01(fy - cj);
    t[3 * v + 2] = clamp01(fz - ck);
  }
  return { n, base, t, sx: nnx, sxy: nnx * nny };
}

/** Muestrea el campo nodal en todos los puntos del sampler: out[v] (NaN fuera de la malla o sin dato). */
export function sampleSurface(nodal: ArrayLike<number>, s: SurfaceSampler, out: Float32Array): Float32Array {
  for (let v = 0; v < s.n; v++) {
    const b = s.base[v];
    out[v] = b < 0 ? NaN : gather(nodal, s.sx, s.sxy, b, s.t[3 * v], s.t[3 * v + 1], s.t[3 * v + 2]);
  }
  return out;
}

// ───────────────────────────── Mapas de color continuos ─────────────────────────────

const hex = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const C_RED = hex('#d62828');
const C_ORANGE = hex('#f08a1c');
const C_YELLOW = hex('#e6c619');
const C_GREEN = hex('#2e9e44');
/** Gris claro neutro del concreto sin riesgo (modo Fisuración). */
export const NEUTRAL_RGB: [number, number, number] = [0.86, 0.87, 0.9];

/** Escalones de la rampa continua de I_cr: centrados en los niveles JCI 1.0 / 1.45 / 1.85 con transición de ±0.1. */
const ICR_STOPS: { v: number; c: [number, number, number] }[] = [
  { v: 0.9, c: C_RED },
  { v: 1.1, c: C_ORANGE },
  { v: 1.35, c: C_ORANGE },
  { v: 1.55, c: C_YELLOW },
  { v: 1.75, c: C_YELLOW },
  { v: 1.95, c: C_GREEN },
];

/** Color continuo de I_cr (rojo < 1.0, naranja 1.0–1.45, amarillo 1.45–1.85, verde ≥ 1.85, con transiciones suaves; JCI 2016). Escribe r,g,b en out[o..o+2]. */
export function icrSmoothRgbInto(icr: number, out: Float32Array, o: number): void {
  const S = ICR_STOPS;
  if (icr <= S[0].v) {
    out[o] = S[0].c[0];
    out[o + 1] = S[0].c[1];
    out[o + 2] = S[0].c[2];
    return;
  }
  for (let i = 1; i < S.length; i++) {
    if (icr <= S[i].v) {
      const f = (icr - S[i - 1].v) / (S[i].v - S[i - 1].v);
      const a = S[i - 1].c;
      const b = S[i].c;
      out[o] = a[0] + (b[0] - a[0]) * f;
      out[o + 1] = a[1] + (b[1] - a[1]) * f;
      out[o + 2] = a[2] + (b[2] - a[2]) * f;
      return;
    }
  }
  const c = S[S.length - 1].c;
  out[o] = c[0];
  out[o + 1] = c[1];
  out[o + 2] = c[2];
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return t * t * (3 - 2 * t);
};
/** Semiancho (en unidades de I_cr) de la transición suave del mapa de 3 colores. */
export const CRACK_EDGE = 0.08;

/**
 * Mapa de 3 colores con borde suave del modo Fisuración: rojo I_cr < 1.0 (fisuración probable, P ≥ 50 %, JCI 2016), naranja
 * I_cr < `crit` (riesgo) y gris claro neutro en el resto. La transición ocupa ±CRACK_EDGE alrededor de cada umbral.
 */
export function crackingRgbInto(icr: number, crit: number, out: Float32Array, o: number): void {
  const wo = 1 - smoothstep(crit - CRACK_EDGE, crit + CRACK_EDGE, icr);
  const wr = 1 - smoothstep(1.0 - CRACK_EDGE, 1.0 + CRACK_EDGE, icr);
  for (let d = 0; d < 3; d++) {
    const base = NEUTRAL_RGB[d] + (C_ORANGE[d] - NEUTRAL_RGB[d]) * wo;
    out[o + d] = base + (C_RED[d] - base) * wr;
  }
}
