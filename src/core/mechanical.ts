/**
 * Análisis de esfuerzos y agrietamiento (FEM termo-mecánico, un solo sentido térmico → mecánico).
 * ARQUITECTURA.md 3.11. Unidades SI: m, MPa (E, σ, f_t), MN (fuerzas), °C, 1/K; tiempos de edad en h (t_e) y d.
 *
 * Referencias: ACI 209R (f_c(t)), ACI 318 (E, f_t), ACI 207.2R (restricción), JCI Guidelines for Control of Cracking of
 * Mass Concrete (2016) (factor ψ de fluencia temprana, probabilidad de fisuración), Zienkiewicz (hexaedro trilineal).
 */
import {
  CELL_AIR,
  CELL_CONCRETE,
  CELL_SOIL,
  type FaceId,
  type MixDesign,
  type ProjectInput,
  type Sensor,
  type StressResult,
  type StressSettings,
  type Vec3,
  type VoxelGrid,
} from '../shared/types';
import { CRACK_EVAL_FROM_H, elasticModulus, fcT, tensileStrength } from './criteria';
import { estimateCrackWidth, type ZoneCandidate } from './crackWidth';

/** Valores por defecto (ARQUITECTURA §5). */
export function defaultStressSettings(): StressSettings {
  return {
    enabled: true,
    everyH: 3,
    coarsen: 0,
    poissonConcrete: 0.18,
    soilE: 50,
    soilPoisson: 0.3,
    subgradeModulus: 50,
    psiEarly: 0.42,
    psiLate: 0.65,
    psiT1: 3,
    psiT2: 5,
    includeAutogenous: true,
    includeDrying: true,
    cementClass: '32.5R_42.5N',
    relativeHumidity: 60,
    autogenousFactor: 1,
    dryingFactor: 1,
    crackWidth: {
      enabled: true, reinforced: true, barDiameter: 16, barSpacing: 200, cover: 75, steelE: 200, fyk: 420, k1: 0.8, wLimit: 0.3,
    },
  };
}

// ───────────────────────────── Retracción (fib Model Code 2010, §5.1.9.4.4) ─────────────────────────────

/**
 * Coeficientes MC2010 por clase de cemento: α_bs (autógena), α_ds1 y α_ds2 (secado).
 * Verificación de α_ds2: en MC2010 ε_cds0 = (220 + 110·α_ds1)·exp(−α_ds2·f_cm) con f_cm en MPa y α_ds2 = 0.013 / 0.012 / 0.012
 * (equivale a escribir 0.13/0.12 con f_cm/f_cm0, f_cm0 = 10 MPa). Se usa exp(−α_ds2·f_cm) con f_cm en MPa.
 */
export const SHRINKAGE_CLASS: Record<StressSettings['cementClass'], { alphaBs: number; alphaDs1: number; alphaDs2: number }> = {
  '32.5N': { alphaBs: 800, alphaDs1: 3, alphaDs2: 0.013 },
  '32.5R_42.5N': { alphaBs: 700, alphaDs1: 4, alphaDs2: 0.012 },
  '42.5R_52.5': { alphaBs: 600, alphaDs1: 6, alphaDs2: 0.012 },
};

/** f_cm = f_c28 + 8 MPa (MC2010). */
export function fcm(mix: MixDesign): number {
  return mix.fc28 + 8;
}

/** ε_cbs0 = −α_bs·[0.1·f_cm/(6 + 0.1·f_cm)]^2.5 ·10⁻⁶ (adimensional, negativo). MC2010 Ec. 5.1-75. */
export function epsCbs0(mix: MixDesign, s: StressSettings): number {
  const x = 0.1 * fcm(mix);
  return -SHRINKAGE_CLASS[s.cementClass].alphaBs * Math.pow(x / (6 + x), 2.5) * 1e-6;
}

/** β_bs(t) = 1 − exp(−0.2·√t), t = edad equivalente en días. MC2010 Ec. 5.1-77. */
export function betaBs(tDays: number): number {
  return 1 - Math.exp(-0.2 * Math.sqrt(Math.max(0, tDays)));
}

/** ε_cds0 = (220 + 110·α_ds1)·exp(−α_ds2·f_cm)·10⁻⁶ (positivo), f_cm en MPa. MC2010 Ec. 5.1-80. */
export function epsCds0(mix: MixDesign, s: StressSettings): number {
  const c = SHRINKAGE_CLASS[s.cementClass];
  return (220 + 110 * c.alphaDs1) * Math.exp(-c.alphaDs2 * fcm(mix)) * 1e-6;
}

/** β_s1 = (35/f_cm)^0.1 ≤ 1. MC2010. */
export function betaS1(mix: MixDesign): number {
  return Math.min(1, Math.pow(35 / fcm(mix), 0.1));
}

/** β_RH: −1.55·[1 − (RH/100)³]·β_s1 para 40 ≤ RH < 99·β_s1 (%); 0.25 si RH ≥ 99·β_s1. MC2010 Ec. 5.1-82 (negativo salvo hinchamiento). */
export function betaRH(mix: MixDesign, s: StressSettings): number {
  const b1 = betaS1(mix);
  const RH = Math.max(40, s.relativeHumidity);
  if (RH >= 99 * b1) return 0.25;
  return -1.55 * (1 - Math.pow(RH / 100, 3)) * b1;
}

/** β_ds(t − t_s) = √[(t − t_s)/(0.035·h² + (t − t_s))], t en días, h en mm. MC2010 Ec. 5.1-84. */
export function betaDs(dtDays: number, hMm: number): number {
  if (!(dtDays > 0)) return 0;
  return Math.sqrt(dtDays / (0.035 * hMm * hMm + dtDays));
}

/** Instante (h) desde el cual una cara libre de kind dado empieza a secar (Infinity si nunca). ARQUITECTURA 3.12. */
export function faceDryStartH(bc: { kind: string; insulationR: number; insulationRemovalH: number; formworkRemovalH: number } | undefined): number {
  if (!bc) return Infinity;
  const ins = bc.insulationR > 0 ? bc.insulationRemovalH : 0;
  if (bc.kind === 'expuesta') return ins;
  if (bc.kind === 'encofrado') return Math.max(bc.formworkRemovalH, ins);
  return Infinity;
}

/** Grado de hidratación (promedio del elemento) desde el cual un elemento de concreto toma esfuerzo. */
export const ALPHA_ACTIVE = 0.05;
/** E mínimo = 0.01·E28 (estabilidad numérica del concreto fresco). ARQUITECTURA 3.11. */
export const E_MIN_FRACTION = 0.01;
/** Máximo de elementos activos con coarsen automático (coarsen 1 si los elementos activos ≤ este valor; si no, 2). ARQUITECTURA 3.11. */
export const AUTO_MAX_ELEMENTS = 60000;
export const PCG_TOL = 1e-6;
export const PCG_MAX_ITER = 2000;
/** JCI (2016): P = 1 − exp[−(I_cr/0.92)^(−4.29)]. */
export const JCI_P_A = 0.92;
export const JCI_P_B = 4.29;

/** ψ(t) de JCI (2016): ψ = psiEarly si t ≤ T1; psiLate si t ≥ T2; lineal entre ambos. t = t_e en días. */
export function psiJci(tDays: number, s: StressSettings): number {
  if (tDays <= s.psiT1) return s.psiEarly;
  if (tDays >= s.psiT2 || s.psiT2 <= s.psiT1) return s.psiLate;
  return s.psiEarly + ((s.psiLate - s.psiEarly) * (tDays - s.psiT1)) / (s.psiT2 - s.psiT1);
}

/** Propiedades del concreto a la edad equivalente t_e (días): f_c (ACI 209R), E (ACI 318, mínimo 0.01·E28), E_ef = ψE, f_t (ACI 318). MPa. */
export function concreteProps(teDays: number, mix: MixDesign, s: StressSettings) {
  const fc = fcT(teDays, mix.fc28);
  const E28 = elasticModulus(mix.fc28);
  const E = Math.max(elasticModulus(fc), E_MIN_FRACTION * E28);
  const psi = psiJci(teDays, s);
  return { fc, E, psi, Eef: psi * E, ft: tensileStrength(fc) };
}

/** Probabilidad de fisuración JCI (2016): P = 1 − exp[−(I_cr/0.92)^(−4.29)]. I_cr ≤ 0 → 1. */
export function crackProbability(icr: number): number {
  if (!(icr > 0)) return 1;
  return 1 - Math.exp(-Math.pow(icr / JCI_P_A, -JCI_P_B));
}

/** Autovalor máximo de un tensor simétrico 3×3 (método analítico trigonométrico, Smith 1961). Voigt: xx,yy,zz,yz,xz,xy. */
export function principalMax(sxx: number, syy: number, szz: number, syz: number, sxz: number, sxy: number): number {
  const p1 = sxy * sxy + sxz * sxz + syz * syz;
  const q = (sxx + syy + szz) / 3;
  const a = sxx - q, b = syy - q, c = szz - q;
  const p2 = a * a + b * b + c * c + 2 * p1;
  if (p2 < 1e-30) return q;
  const p = Math.sqrt(p2 / 6);
  const ip = 1 / p;
  const b11 = a * ip, b22 = b * ip, b33 = c * ip, b12 = sxy * ip, b13 = sxz * ip, b23 = syz * ip;
  const det = b11 * (b22 * b33 - b23 * b23) - b12 * (b12 * b33 - b23 * b13) + b13 * (b12 * b23 - b22 * b13);
  const r = Math.max(-1, Math.min(1, det / 2));
  return q + 2 * p * Math.cos(Math.acos(r) / 3);
}

// ───────────────────────────── Elemento hexaédrico ─────────────────────────────

/** Coordenadas locales (±1) del nodo a (bits: x, y, z). */
const XI = [-1, 1, -1, 1, -1, 1, -1, 1];
const ETA = [-1, -1, 1, 1, -1, -1, 1, 1];
const ZETA = [-1, -1, -1, -1, 1, 1, 1, 1];

interface ElementMatrices {
  /** K_e0 (24×24, fila mayor) para E = 1 MPa, cubo de lado h: MN/m por MPa → MPa·m. */
  K: Float64Array;
  /** Bloques 3×3 diagonales de K_e0 por nodo local (8×9). */
  diag: Float64Array;
  /** ∫ Bᵀ D0 m dV (24), para E = 1, α·ΔT = 1: MPa·m². */
  f0: Float64Array;
  /** Coeficientes de D0: d1 = c(1−ν), d2 = cν, d3 = G. */
  d1: number;
  d2: number;
  d3: number;
}

/** K_e0 trilineal 8 nodos, integración 2×2×2, cubo de lado h (m), para E = 1. ν adimensional. Zienkiewicz & Taylor. */
export function elementMatrices(nu: number, h: number): ElementMatrices {
  const c = 1 / ((1 + nu) * (1 - 2 * nu));
  const d1 = c * (1 - nu), d2 = c * nu, d3 = (c * (1 - 2 * nu)) / 2;
  const D = new Float64Array(36);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) D[i * 6 + j] = i === j ? d1 : d2;
  for (let i = 3; i < 6; i++) D[i * 6 + i] = d3;
  const K = new Float64Array(576);
  const f0 = new Float64Array(24);
  const g = 1 / Math.sqrt(3);
  const detJ = Math.pow(h / 2, 3);
  const B = new Float64Array(6 * 24);
  const DB = new Float64Array(6 * 24);
  for (let gz = -1; gz <= 1; gz += 2)
    for (let gy = -1; gy <= 1; gy += 2)
      for (let gx = -1; gx <= 1; gx += 2) {
        const xg = gx * g, yg = gy * g, zg = gz * g;
        B.fill(0);
        for (let a = 0; a < 8; a++) {
          const dnx = (XI[a] * (1 + ETA[a] * yg) * (1 + ZETA[a] * zg)) / 8 * (2 / h);
          const dny = (ETA[a] * (1 + XI[a] * xg) * (1 + ZETA[a] * zg)) / 8 * (2 / h);
          const dnz = (ZETA[a] * (1 + XI[a] * xg) * (1 + ETA[a] * yg)) / 8 * (2 / h);
          const o = 3 * a;
          B[0 * 24 + o] = dnx;
          B[1 * 24 + o + 1] = dny;
          B[2 * 24 + o + 2] = dnz;
          B[3 * 24 + o + 1] = dnz; B[3 * 24 + o + 2] = dny; // γ_yz
          B[4 * 24 + o] = dnz; B[4 * 24 + o + 2] = dnx; // γ_xz
          B[5 * 24 + o] = dny; B[5 * 24 + o + 1] = dnx; // γ_xy
        }
        for (let i = 0; i < 6; i++)
          for (let j = 0; j < 24; j++) {
            let s = 0;
            for (let m = 0; m < 6; m++) s += D[i * 6 + m] * B[m * 24 + j];
            DB[i * 24 + j] = s;
          }
        for (let i = 0; i < 24; i++)
          for (let j = 0; j < 24; j++) {
            let s = 0;
            for (let m = 0; m < 6; m++) s += B[m * 24 + i] * DB[m * 24 + j];
            K[i * 24 + j] += s * detJ;
          }
        // f0 = Bᵀ D m: D m = [d1+2d2, d1+2d2, d1+2d2, 0,0,0]
        const dm = d1 + 2 * d2;
        for (let i = 0; i < 24; i++) f0[i] += (B[i] + B[24 + i] + B[48 + i]) * dm * detJ;
      }
  const diag = new Float64Array(72);
  for (let a = 0; a < 8; a++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) diag[a * 9 + i * 3 + j] = K[(3 * a + i) * 24 + 3 * a + j];
  return { K, diag, f0, d1, d2, d3 };
}

// ───────────────────────────── Solver mecánico ─────────────────────────────

/** Estado térmico leído (lo provee ThermalSolver). */
export interface ThermalState {
  T: Float64Array; // °C
  te: Float64Array; // h
  alpha: Float64Array; // –
  emask: Uint8Array; // CELL_AIR si no colocado
}

export interface MechOptions {
  /** Precondicionador del PCG: 'multigrid' (V-cycle simétrico de varios niveles, por defecto) o 'jacobi' (Jacobi por bloques nodales 3×3). */
  precond?: 'multigrid' | 'jacobi';
  /** Solo pruebas: tolerancia relativa del PCG (por defecto PCG_TOL = 1e-6). */
  tol?: number;
  /** Solo pruebas: máscara de bits (1 = u_x, 2 = u_y, 4 = u_z) de grados fijados en el nodo (i,j,k) de la malla de nodos. */
  fixNode?: (i: number, j: number, k: number) => number;
}

export interface MechStepInfo {
  solved: boolean;
  iterations: number;
  converged: boolean;
}

// ───────────────────────────── Precondicionador multinivel (V-cycle simétrico) ─────────────────────────────

/** Número de ranura (0..26) del bloque (nodo local l, nodo local m) en el stencil de 27 vecinos; 13 = diagonal. */
const SLOT = new Uint8Array(64);
for (let l = 0; l < 8; l++)
  for (let m = 0; m < 8; m++)
    SLOT[8 * l + m] = ((m & 1) - (l & 1) + 1) + 3 * (((m >> 1) & 1) - ((l >> 1) & 1) + 1) + 9 * (((m >> 2) & 1) - ((l >> 2) & 1) + 1);

/** Peso por eje de la interpolación lineal: nodo fino con desfase o ∈ {0,1,2} (en celdas finas) dentro del elemento grueso respecto al nodo grueso b ∈ {0,1}. */
function wAxis(o: number, b: number): number {
  return o === 1 ? 0.5 : (o === 0) === (b === 0) ? 1 : 0;
}

/** W[c][l][b]: peso del nodo grueso b en el nodo fino l del hijo c (agrupación 2×2×2, prolongación trilineal). */
const WCHILD: Float64Array[] = [];
for (let c = 0; c < 8; c++) {
  const W = new Float64Array(64);
  for (let l = 0; l < 8; l++)
    for (let b = 0; b < 8; b++)
      W[8 * l + b] =
        wAxis((c & 1) + (l & 1), b & 1) * wAxis(((c >> 1) & 1) + ((l >> 1) & 1), (b >> 1) & 1) * wAxis(((c >> 2) & 1) + ((l >> 2) & 1), (b >> 2) & 1);
  WCHILD.push(W);
}

const GALERKIN_T = new Float64Array(576);
/**
 * out += s·PᵀKP: operador Galerkin de un elemento hijo (matriz K 24×24, gdl 3l+i) sobre los 8 nodos del elemento grueso padre,
 * con P = W⊗I₃ (interpolación trilineal nodal; Briggs, Henson & McCormick, A Multigrid Tutorial, 2000).
 */
function galerkinAdd(K: Float64Array, ko: number, c: number, s: number, out: Float64Array, oo: number): void {
  const W = WCHILD[c];
  const T = GALERKIN_T;
  // T[r][3b+j] = Σ_l K[r][3l+j]·W[l][b]
  for (let r = 0; r < 24; r++)
    for (let b = 0; b < 8; b++) {
      let t0 = 0, t1 = 0, t2 = 0;
      for (let l = 0; l < 8; l++) {
        const w = W[8 * l + b];
        if (w === 0) continue;
        const k = ko + r * 24 + 3 * l;
        t0 += K[k] * w; t1 += K[k + 1] * w; t2 += K[k + 2] * w;
      }
      T[r * 24 + 3 * b] = t0; T[r * 24 + 3 * b + 1] = t1; T[r * 24 + 3 * b + 2] = t2;
    }
  // out[3b+i][q] += s·Σ_l W[l][b]·T[3l+i][q]
  for (let b = 0; b < 8; b++)
    for (let i = 0; i < 3; i++) {
      const orow = oo + (3 * b + i) * 24;
      for (let l = 0; l < 8; l++) {
        const w = W[8 * l + b] * s;
        if (w === 0) continue;
        const trow = (3 * l + i) * 24;
        for (let q = 0; q < 24; q++) out[orow + q] += w * T[trow + q];
      }
    }
}

/** Invierte bloques 3×3 (inversa por cofactores) in situ; si el bloque es casi singular se usa la inversa de su diagonal. */
function invertBlocks(a: Float64Array, nn: number): void {
  for (let n = 0; n < nn; n++) {
    const b = 9 * n;
    const a00 = a[b], a01 = a[b + 1], a02 = a[b + 2], a10 = a[b + 3], a11 = a[b + 4], a12 = a[b + 5], a20 = a[b + 6], a21 = a[b + 7], a22 = a[b + 8];
    const c00 = a11 * a22 - a12 * a21, c01 = a12 * a20 - a10 * a22, c02 = a10 * a21 - a11 * a20;
    const det = a00 * c00 + a01 * c01 + a02 * c02;
    if (!(det > 1e-12 * a00 * a11 * a22)) {
      a.fill(0, b, b + 9);
      a[b] = a00 > 0 ? 1 / a00 : 0; a[b + 4] = a11 > 0 ? 1 / a11 : 0; a[b + 8] = a22 > 0 ? 1 / a22 : 0;
      continue;
    }
    const id = 1 / det;
    a[b] = c00 * id;
    a[b + 1] = (a02 * a21 - a01 * a22) * id;
    a[b + 2] = (a01 * a12 - a02 * a11) * id;
    a[b + 3] = c01 * id;
    a[b + 4] = (a00 * a22 - a02 * a20) * id;
    a[b + 5] = (a02 * a10 - a00 * a12) * id;
    a[b + 6] = c02 * id;
    a[b + 7] = (a01 * a20 - a00 * a21) * id;
    a[b + 8] = (a00 * a11 - a01 * a10) * id;
  }
}

/** Nivel del multimalla (el nivel 0 es la malla fina; todos llevan el operador como stencil de 27 vecinos × bloque 3×3). */
interface MgLevel {
  nn: number;
  ne: number;
  /** Dimensiones de elementos del nivel. */
  mx: number; my: number; mz: number;
  /** Elemento → índice completo (dims del nivel); nodo → índice completo de nodos. */
  elemFull: Int32Array;
  nodeFull: Int32Array;
  conn: Int32Array;
  fixed: Uint8Array;
  spring: Float64Array;
  /** Prolongación de este nivel al fino (nivel l−1): ids y pesos de hasta 8 nodos de este nivel por nodo del nivel l−1. */
  upIds: Int32Array;
  upW: Float64Array;
  /** Elemento del nivel l−1 → padre (este nivel) y posición de hijo. */
  fineParent: Int32Array;
  fineChild: Uint8Array;
  /** Matrices de elemento 24×24 de este nivel (Galerkin); vacío en el nivel 0 (K = E·K₀ por tipo). */
  Kel: Float64Array;
  /** 1 si el elemento tiene algún gdl local fijado (su contribución a la malla gruesa se calcula con P enmascarada). */
  elemFixed: Uint8Array;
  /** Stencil: A[(27n+s)·9 + 3i + j], tabla de vecinos nbr[27n+s] (−1 = no existe) y bloques diagonales invertidos. */
  A: Float64Array;
  nbr: Int32Array;
  binv: Float64Array;
  r: Float64Array;
  z: Float64Array;
  t: Float64Array;
}

/** Tamaño (gdl) a partir del cual se resuelve directamente (Cholesky denso) en el nivel más grueso. */
const MG_DIRECT_DOFS = 300;
const MG_MAX_LEVELS = 10;

/** Tabla de vecinos (27) de cada nodo compacto en la malla de nodos de dims (dx, dy, dz); nodeId: índice completo → compacto. */
function buildNbr(nodeFull: Int32Array, nodeId: Int32Array, dx: number, dy: number, dz: number): Int32Array {
  const nn = nodeFull.length;
  const nbr = new Int32Array(27 * nn).fill(-1);
  for (let n = 0; n < nn; n++) {
    const nf = nodeFull[n];
    const ni = nf % dx, nj = Math.floor(nf / dx) % dy, nk = Math.floor(nf / (dx * dy));
    for (let s = 0; s < 27; s++) {
      const a = ni + (s % 3) - 1, b = nj + (Math.floor(s / 3) % 3) - 1, c = nk + Math.floor(s / 9) - 1;
      if (a < 0 || b < 0 || c < 0 || a >= dx || b >= dy || c >= dz) continue;
      nbr[27 * n + s] = nodeId[a + dx * (b + dy * c)];
    }
  }
  return nbr;
}

/**
 * Precondicionador multinivel para el PCG elástico sobre malla estructurada de vóxeles (ARQUITECTURA 3.11).
 *  - Suavizador: Gauss-Seidel por bloques nodales 3×3, adelante antes y atrás después de la corrección (par adjunto ⇒ simétrico).
 *  - Malla gruesa: agrupación 2×2×2 de elementos; prolongación trilineal nodal P (filas de gdl fijados anuladas, columnas de nodos
 *    gruesos coincidentes con apoyos fijados anuladas); operador grueso de Galerkin A_c = PᵀAP, ensamblado por elemento (P es local
 *    al elemento grueso). Recursivo hasta ≤ MG_DIRECT_DOFS gdl, donde se resuelve con Cholesky denso.
 *  - V-cycle: z₁ = GS⁺(0, r); z₂ = z₁ + P A_c⁻¹ Pᵀ (r − A z₁); z = GS⁻(z₂, r). Es simétrico y definido positivo ⇒ válido para CG.
 * Referencias: Briggs, Henson & McCormick, A Multigrid Tutorial (SIAM, 2000); Trottenberg, Oosterlee & Schüller, Multigrid (2001).
 */
class MgPrecond {
  levels: MgLevel[] = [];
  private chol = new Float64Array(0);
  private cholN = 0;
  private readonly specialIdx: Int32Array;
  private readonly specialM: Float64Array;

  /** 1 por elemento con algún gdl local fijado. */
  private static flagFixed(conn: Int32Array, ne: number, fixed: Uint8Array): Uint8Array {
    const f = new Uint8Array(ne);
    for (let a = 0; a < ne; a++)
      for (let l = 0; l < 8; l++) {
        const n = 3 * conn[8 * a + l];
        if (fixed[n] || fixed[n + 1] || fixed[n + 2]) { f[a] = 1; break; }
      }
    return f;
  }

  /** Anula filas y columnas de los gdl fijados en K (24×24 en K[ko..]). */
  private static maskElem(K: Float64Array, ko: number, conn: Int32Array, a: number, fixed: Uint8Array): void {
    for (let l = 0; l < 8; l++) {
      const n = 3 * conn[8 * a + l];
      for (let i = 0; i < 3; i++) {
        if (!fixed[n + i]) continue;
        const d = 3 * l + i;
        for (let q = 0; q < 24; q++) { K[ko + d * 24 + q] = 0; K[ko + q * 24 + d] = 0; }
      }
    }
  }

  /** Construye la jerarquía (solo topología) a partir del nivel fino. K0 = [K_e0 concreto, K_e0 suelo] (E = 1). */
  constructor(
    fine: { mx: number; my: number; mz: number; ne: number; elemFull: Int32Array; nn: number; nodeFull: Int32Array; fixed: Uint8Array; spring: Float64Array; conn: Int32Array; etypeC: Uint8Array },
    K0: [Float64Array, Float64Array],
  ) {
    const empty = new Float64Array(0);
    const nodeId0 = new Int32Array((fine.mx + 1) * (fine.my + 1) * (fine.mz + 1)).fill(-1);
    for (let n = 0; n < fine.nn; n++) nodeId0[fine.nodeFull[n]] = n;
    const nfx = MgPrecond.flagFixed(fine.conn, fine.ne, fine.fixed);
    const L0: MgLevel = {
      mx: fine.mx, my: fine.my, mz: fine.mz, ne: fine.ne, elemFull: fine.elemFull, nn: fine.nn, nodeFull: fine.nodeFull, fixed: fine.fixed,
      spring: fine.spring, conn: fine.conn, upIds: new Int32Array(0), upW: empty, fineParent: new Int32Array(0), fineChild: new Uint8Array(0),
      Kel: empty, elemFixed: nfx, A: new Float64Array(243 * fine.nn), nbr: buildNbr(fine.nodeFull, nodeId0, fine.mx + 1, fine.my + 1, fine.mz + 1),
      binv: new Float64Array(9 * fine.nn), r: empty, z: empty, t: new Float64Array(3 * fine.nn),
    };
    this.levels.push(L0);
    while (this.levels.length < MG_MAX_LEVELS) {
      const F = this.levels[this.levels.length - 1];
      if (3 * F.nn <= MG_DIRECT_DOFS) break;
      const C = MgPrecond.coarsen(F);
      if (C.nn >= F.nn * 0.97) break; // sin reducción útil
      this.levels.push(C);
    }
    // Elementos finos con gdl fijados: matriz hijo→padre con P enmascarada, por elemento (E = 1).
    this.specialIdx = new Int32Array(fine.ne).fill(-1);
    let nsp = 0;
    for (let a = 0; a < fine.ne; a++) if (nfx[a]) this.specialIdx[a] = nsp++;
    this.specialM = new Float64Array(576 * nsp);
    if (this.levels.length > 1) {
      const C1 = this.levels[1];
      const Km = new Float64Array(576);
      for (let a = 0; a < fine.ne; a++) {
        if (!nfx[a]) continue;
        Km.set(K0[fine.etypeC[a]]);
        MgPrecond.maskElem(Km, 0, fine.conn, a, fine.fixed);
        galerkinAdd(Km, 0, C1.fineChild[a], 1, this.specialM, 576 * this.specialIdx[a]);
      }
    }
  }

  get usable(): boolean {
    return this.levels.length > 1;
  }

  /** Agrupa 2×2×2 los elementos del nivel F y construye el nivel grueso (topología, prolongación, apoyos, resortes). */
  private static coarsen(F: MgLevel): MgLevel {
    const cmx = (F.mx + 1) >> 1, cmy = (F.my + 1) >> 1, cmz = (F.mz + 1) >> 1;
    const cdx = cmx + 1, cdy = cmy + 1;
    const fdx = F.mx + 1, fdy = F.my + 1;
    const pmap = new Int32Array(cmx * cmy * cmz).fill(-1);
    const elemFull: number[] = [];
    const fineParent = new Int32Array(F.ne);
    const fineChild = new Uint8Array(F.ne);
    for (let a = 0; a < F.ne; a++) {
      const e = F.elemFull[a];
      const i = e % F.mx, j = Math.floor(e / F.mx) % F.my, k = Math.floor(e / (F.mx * F.my));
      const pe = (i >> 1) + cmx * ((j >> 1) + cmy * (k >> 1));
      let id = pmap[pe];
      if (id < 0) { id = elemFull.length; pmap[pe] = id; elemFull.push(pe); }
      fineParent[a] = id;
      fineChild[a] = (i & 1) | ((j & 1) << 1) | ((k & 1) << 2);
    }
    const ne = elemFull.length;
    const nodeId = new Int32Array(cdx * cdy * (cmz + 1)).fill(-1);
    const nodeFull: number[] = [];
    const conn = new Int32Array(8 * ne);
    for (let p = 0; p < ne; p++) {
      const e = elemFull[p];
      const i = e % cmx, j = Math.floor(e / cmx) % cmy, k = Math.floor(e / (cmx * cmy));
      for (let l = 0; l < 8; l++) {
        const nf = i + (l & 1) + cdx * (j + ((l >> 1) & 1) + cdy * (k + ((l >> 2) & 1)));
        let id = nodeId[nf];
        if (id < 0) { id = nodeFull.length; nodeId[nf] = id; nodeFull.push(nf); }
        conn[8 * p + l] = id;
      }
    }
    const nn = nodeFull.length;
    const upIds = new Int32Array(8 * F.nn);
    const upW = new Float64Array(8 * F.nn);
    const fixed = new Uint8Array(3 * nn);
    for (let n = 0; n < F.nn; n++) {
      const nf = F.nodeFull[n];
      const ni = nf % fdx, nj = Math.floor(nf / fdx) % fdy, nk = Math.floor(nf / (fdx * fdy));
      const oi = ni & 1, oj = nj & 1, ok = nk & 1;
      let cnt = 0;
      for (let dz = 0; dz <= ok; dz++)
        for (let dy = 0; dy <= oj; dy++)
          for (let dx = 0; dx <= oi; dx++) {
            const id = nodeId[(ni >> 1) + dx + cdx * ((nj >> 1) + dy + cdy * ((nk >> 1) + dz))];
            upIds[8 * n + cnt] = id < 0 ? 0 : id;
            upW[8 * n + cnt] = id < 0 ? 0 : (oi ? 0.5 : 1) * (oj ? 0.5 : 1) * (ok ? 0.5 : 1);
            cnt++;
          }
      // Nodo grueso coincidente con un nodo fino fijado: hereda la fijación (por componente).
      if (!oi && !oj && !ok) {
        const id = upIds[8 * n];
        for (let c = 0; c < 3; c++) if (F.fixed[3 * n + c]) fixed[3 * id + c] = 1;
      }
    }
    // Resortes: restricción (suma de filas de PᵀSP, conserva la rigidez total del apoyo).
    const spring = new Float64Array(3 * nn);
    for (let n = 0; n < F.nn; n++)
      for (let q = 0; q < 8; q++) {
        const w = upW[8 * n + q];
        if (w === 0) continue;
        const id = upIds[8 * n + q];
        for (let c = 0; c < 3; c++) spring[3 * id + c] += w * F.spring[3 * n + c];
      }
    return {
      nn, ne, mx: cmx, my: cmy, mz: cmz, elemFull: Int32Array.from(elemFull), nodeFull: Int32Array.from(nodeFull), conn, fixed, spring,
      upIds, upW, fineParent, fineChild, Kel: new Float64Array(576 * ne), elemFixed: MgPrecond.flagFixed(conn, ne, fixed),
      A: new Float64Array(243 * nn), nbr: buildNbr(Int32Array.from(nodeFull), nodeId, cdx, cdy, cmz + 1), binv: new Float64Array(9 * nn),
      r: new Float64Array(3 * nn), z: new Float64Array(3 * nn), t: new Float64Array(3 * nn),
    };
  }

  /** q = A_l·p (gdl fijados: salida 0). */
  matvec(l: number, p: Float64Array, q: Float64Array): void {
    const L = this.levels[l];
    const { A, nbr, nn, fixed } = L;
    for (let n = 0; n < nn; n++) {
      let q0 = 0, q1 = 0, q2 = 0;
      const nb = 27 * n;
      for (let s = 0; s < 27; s++) {
        const m = nbr[nb + s];
        if (m < 0) continue;
        const a = 9 * (nb + s), o = 3 * m;
        const p0 = p[o], p1 = p[o + 1], p2 = p[o + 2];
        q0 += A[a] * p0 + A[a + 1] * p1 + A[a + 2] * p2;
        q1 += A[a + 3] * p0 + A[a + 4] * p1 + A[a + 5] * p2;
        q2 += A[a + 6] * p0 + A[a + 7] * p1 + A[a + 8] * p2;
      }
      const o = 3 * n;
      q[o] = fixed[o] ? 0 : q0; q[o + 1] = fixed[o + 1] ? 0 : q1; q[o + 2] = fixed[o + 2] ? 0 : q2;
    }
  }

  /** Barrido de Gauss-Seidel por bloques nodales: z ← z + D⁻¹(r − A z) nodo a nodo, adelante o atrás. */
  private gs(l: number, z: Float64Array, r: Float64Array, forward: boolean): void {
    const { A, nbr, nn, binv } = this.levels[l];
    for (let c = 0; c < nn; c++) {
      const n = forward ? c : nn - 1 - c;
      let a0 = r[3 * n], a1 = r[3 * n + 1], a2 = r[3 * n + 2];
      const nb = 27 * n;
      for (let s = 0; s < 27; s++) {
        if (s === 13) continue;
        const m = nbr[nb + s];
        if (m < 0) continue;
        const a = 9 * (nb + s), o = 3 * m;
        const p0 = z[o], p1 = z[o + 1], p2 = z[o + 2];
        a0 -= A[a] * p0 + A[a + 1] * p1 + A[a + 2] * p2;
        a1 -= A[a + 3] * p0 + A[a + 4] * p1 + A[a + 5] * p2;
        a2 -= A[a + 6] * p0 + A[a + 7] * p1 + A[a + 8] * p2;
      }
      const b = 9 * n, o = 3 * n;
      z[o] = binv[b] * a0 + binv[b + 1] * a1 + binv[b + 2] * a2;
      z[o + 1] = binv[b + 3] * a0 + binv[b + 4] * a1 + binv[b + 5] * a2;
      z[o + 2] = binv[b + 6] * a0 + binv[b + 7] * a1 + binv[b + 8] * a2;
    }
  }

  /** Barrido adelante desde z = 0: (D + L) z = r. Después t = r − A z = −U z. */
  private gsForwardZero(l: number, r: Float64Array, z: Float64Array, t: Float64Array): void {
    const { A, nbr, nn, binv } = this.levels[l];
    for (let n = 0; n < nn; n++) {
      let a0 = r[3 * n], a1 = r[3 * n + 1], a2 = r[3 * n + 2];
      const nb = 27 * n;
      for (let s = 0; s < 27; s++) {
        const m = nbr[nb + s];
        if (m < 0 || m >= n) continue; // z = 0 aún en m > n; m = n es el bloque diagonal
        const a = 9 * (nb + s), o = 3 * m;
        const p0 = z[o], p1 = z[o + 1], p2 = z[o + 2];
        a0 -= A[a] * p0 + A[a + 1] * p1 + A[a + 2] * p2;
        a1 -= A[a + 3] * p0 + A[a + 4] * p1 + A[a + 5] * p2;
        a2 -= A[a + 6] * p0 + A[a + 7] * p1 + A[a + 8] * p2;
      }
      const b = 9 * n, o = 3 * n;
      z[o] = binv[b] * a0 + binv[b + 1] * a1 + binv[b + 2] * a2;
      z[o + 1] = binv[b + 3] * a0 + binv[b + 4] * a1 + binv[b + 5] * a2;
      z[o + 2] = binv[b + 6] * a0 + binv[b + 7] * a1 + binv[b + 8] * a2;
    }
    for (let n = 0; n < nn; n++) {
      let a0 = 0, a1 = 0, a2 = 0;
      const nb = 27 * n;
      for (let s = 0; s < 27; s++) {
        const m = nbr[nb + s];
        if (m <= n) continue; // m < 0 también
        const a = 9 * (nb + s), o = 3 * m;
        const p0 = z[o], p1 = z[o + 1], p2 = z[o + 2];
        a0 -= A[a] * p0 + A[a + 1] * p1 + A[a + 2] * p2;
        a1 -= A[a + 3] * p0 + A[a + 4] * p1 + A[a + 5] * p2;
        a2 -= A[a + 6] * p0 + A[a + 7] * p1 + A[a + 8] * p2;
      }
      t[3 * n] = a0; t[3 * n + 1] = a1; t[3 * n + 2] = a2;
    }
  }

  /**
   * Actualiza los valores numéricos (la topología no cambia): stencil del nivel fino (K = E·K₀ por tipo), matrices de elemento
   * gruesas por Galerkin, stencils, bloques diagonales y factorización del nivel más grueso. Ee = E por elemento fino (MPa).
   */
  update(Ee: Float64Array, etypeC: Uint8Array, K0: [Float64Array, Float64Array], Mc: Float64Array[], Ms: Float64Array[]): void {
    const lv = this.levels;
    {
      // Nivel 0: ensamblaje del stencil con K_e = E·K₀(tipo).
      const L = lv[0];
      const { A, conn } = L;
      A.fill(0);
      for (let a = 0; a < L.ne; a++) {
        const K = K0[etypeC[a]], E = Ee[a];
        for (let la = 0; la < 8; la++) {
          const na = conn[8 * a + la];
          for (let lb = 0; lb < 8; lb++) {
            const dst = 9 * (27 * na + SLOT[8 * la + lb]);
            for (let i = 0; i < 3; i++) {
              const src = (3 * la + i) * 24 + 3 * lb;
              A[dst + 3 * i] += E * K[src]; A[dst + 3 * i + 1] += E * K[src + 1]; A[dst + 3 * i + 2] += E * K[src + 2];
            }
          }
        }
      }
    }
    // Nivel 1: Σ_hijos E·M[tipo][hijo] (M = PᵀK₀P precalculada para E = 1; con gdl fijados, la versión enmascarada).
    {
      const C = lv[1], F = lv[0];
      C.Kel.fill(0);
      const K = C.Kel;
      for (let a = 0; a < F.ne; a++) {
        const sp = this.specialIdx[a];
        const M = sp >= 0 ? this.specialM.subarray(576 * sp, 576 * sp + 576) : (etypeC[a] ? Ms : Mc)[C.fineChild[a]];
        const E = Ee[a], o = 576 * C.fineParent[a];
        for (let t = 0; t < 576; t++) K[o + t] += E * M[t];
      }
    }
    const tmp = new Float64Array(576);
    for (let l = 2; l < lv.length; l++) {
      const C = lv[l], F = lv[l - 1];
      C.Kel.fill(0);
      for (let a = 0; a < F.ne; a++) {
        if (F.elemFixed[a]) {
          tmp.set(F.Kel.subarray(576 * a, 576 * a + 576));
          MgPrecond.maskElem(tmp, 0, F.conn, a, F.fixed);
          galerkinAdd(tmp, 0, C.fineChild[a], 1, C.Kel, 576 * C.fineParent[a]);
        } else galerkinAdd(F.Kel, 576 * a, C.fineChild[a], 1, C.Kel, 576 * C.fineParent[a]);
      }
    }
    for (let l = 0; l < lv.length; l++) {
      const L = lv[l];
      const { A, conn, Kel, nn, nbr, fixed, spring } = L;
      if (l > 0) {
        A.fill(0);
        for (let p = 0; p < L.ne; p++) {
          const ko = 576 * p;
          for (let a = 0; a < 8; a++) {
            const na = conn[8 * p + a];
            for (let b = 0; b < 8; b++) {
              const dst = 9 * (27 * na + SLOT[8 * a + b]);
              for (let i = 0; i < 3; i++) {
                const src = ko + (3 * a + i) * 24 + 3 * b;
                A[dst + 3 * i] += Kel[src]; A[dst + 3 * i + 1] += Kel[src + 1]; A[dst + 3 * i + 2] += Kel[src + 2];
              }
            }
          }
        }
      }
      // Apoyos (filas/columnas de gdl fijados = 0, diagonal 1) y resortes en la diagonal; bloque diagonal invertido.
      for (let n = 0; n < nn; n++) {
        for (let s = 0; s < 27; s++) {
          const m = nbr[27 * n + s];
          if (m < 0) continue;
          const a = 9 * (27 * n + s);
          for (let i = 0; i < 3; i++)
            for (let j = 0; j < 3; j++) if (fixed[3 * n + i] || fixed[3 * m + j]) A[a + 3 * i + j] = 0;
        }
        const d = 9 * (27 * n + 13);
        for (let i = 0; i < 3; i++) A[d + 4 * i] = fixed[3 * n + i] ? 1 : A[d + 4 * i] + spring[3 * n + i];
        for (let m = 0; m < 9; m++) L.binv[9 * n + m] = A[d + m];
      }
      invertBlocks(L.binv, nn);
    }
    this.factorCoarsest();
  }

  /** Cholesky denso del nivel más grueso (pivotes casi nulos —modos rígidos sin apoyo— se anulan). */
  private factorCoarsest(): void {
    const L = this.levels[this.levels.length - 1];
    const n = 3 * L.nn;
    if (this.cholN !== n) { this.chol = new Float64Array(n * n); this.cholN = n; }
    const M = this.chol;
    M.fill(0);
    for (let a = 0; a < L.nn; a++)
      for (let s = 0; s < 27; s++) {
        const b = L.nbr[27 * a + s];
        if (b < 0) continue;
        const o = 9 * (27 * a + s);
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[(3 * a + i) * n + 3 * b + j] = L.A[o + 3 * i + j];
      }
    const dg = new Float64Array(n);
    for (let i = 0; i < n; i++) dg[i] = M[i * n + i];
    for (let j = 0; j < n; j++) {
      let d = M[j * n + j];
      const rj = j * n;
      for (let k = 0; k < j; k++) d -= M[rj + k] * M[rj + k];
      if (!(d > 1e-10 * dg[j])) d = 1e150;
      const ljj = Math.sqrt(d);
      M[rj + j] = ljj;
      for (let i = j + 1; i < n; i++) {
        const ri = i * n;
        let s = M[ri + j];
        for (let k = 0; k < j; k++) s -= M[ri + k] * M[rj + k];
        M[ri + j] = s / ljj;
      }
    }
  }

  private solveCoarsest(r: Float64Array, z: Float64Array): void {
    const n = this.cholN, M = this.chol;
    for (let i = 0; i < n; i++) {
      let s = r[i];
      const ri = i * n;
      for (let k = 0; k < i; k++) s -= M[ri + k] * z[k];
      z[i] = s / M[ri + i];
    }
    for (let i = n - 1; i >= 0; i--) {
      let s = z[i];
      for (let k = i + 1; k < n; k++) s -= M[k * n + i] * z[k];
      z[i] = s / M[i * n + i];
    }
  }

  /** z = M⁻¹ r, un V-cycle simétrico. */
  apply(r: Float64Array, z: Float64Array): void {
    this.vcycle(0, r, z);
  }

  private vcycle(l: number, r: Float64Array, z: Float64Array): void {
    const lv = this.levels;
    if (l === lv.length - 1) {
      this.solveCoarsest(r, z);
      return;
    }
    const L = lv[l], C = lv[l + 1];
    const n3 = 3 * L.nn;
    const t = L.t;
    // Suavizado previo: Gauss-Seidel adelante desde z = 0 (solo vecinos de índice menor) y residuo t = r − A z = −U z
    // (solo vecinos de índice mayor, pues (D + L) z = r), todo en un coste de un producto matriz-vector.
    this.gsForwardZero(l, r, z, t);
    const rc = C.r;
    rc.fill(0);
    for (let n = 0; n < L.nn; n++) {
      const o = 3 * n;
      const t0 = t[o], t1 = t[o + 1], t2 = t[o + 2];
      for (let q = 0; q < 8; q++) {
        const w = C.upW[8 * n + q];
        if (w === 0) continue;
        const c = 3 * C.upIds[8 * n + q];
        rc[c] += w * t0; rc[c + 1] += w * t1; rc[c + 2] += w * t2;
      }
    }
    for (let i = 0; i < rc.length; i++) if (C.fixed[i]) rc[i] = 0; // columnas de P de gdl fijados = 0
    this.vcycle(l + 1, rc, C.z);
    // Prolongación y corrección (filas de P de gdl fijados = 0).
    const zc = C.z;
    for (let n = 0; n < L.nn; n++) {
      const o = 3 * n;
      let a0 = 0, a1 = 0, a2 = 0;
      for (let q = 0; q < 8; q++) {
        const w = C.upW[8 * n + q];
        if (w === 0) continue;
        const c = 3 * C.upIds[8 * n + q];
        a0 += w * zc[c]; a1 += w * zc[c + 1]; a2 += w * zc[c + 2];
      }
      z[o] += L.fixed[o] ? 0 : a0; z[o + 1] += L.fixed[o + 1] ? 0 : a1; z[o + 2] += L.fixed[o + 2] ? 0 : a2;
    }
    // Suavizado posterior (Gauss-Seidel atrás: adjunto del previo).
    this.gs(l, z, r, false);
  }
}

/** M = PᵀK₀P (24×24) por tipo y posición de hijo, para E = 1 (nivel fino → grueso). */
function coarseChildMatrices(K0: Float64Array): Float64Array[] {
  const out: Float64Array[] = [];
  for (let c = 0; c < 8; c++) {
    const M = new Float64Array(576);
    galerkinAdd(K0, 0, c, 1, M, 0);
    out.push(M);
  }
  return out;
}

const FACE_ORDER: FaceId[] = ['-x', '+x', '-y', '+y', '-z', '+z'];
const ETYPE_NONE = 0, ETYPE_CONC = 1, ETYPE_SOIL = 2;

/** Resuelve la mecánica incremental por elementos sobre la malla de vóxeles agrupada. */
export class MechanicalSolver {
  readonly input: ProjectInput;
  readonly grid: VoxelGrid;
  readonly settings: StressSettings;
  readonly coarsen: number;
  /** Lado del elemento, m. */
  readonly size: number;
  readonly origin: Vec3;
  readonly mx: number;
  readonly my: number;
  readonly mz: number;
  readonly neFull: number;
  /** 0 = inactivo (aire), 1 = concreto, 2 = suelo (tipo estático por mayoría de celdas). */
  readonly etype: Uint8Array;
  /** Celdas de concreto por elemento (para volúmenes). */
  readonly nConcCells: Uint8Array;
  /** Tensor de esfuerzo acumulado por elemento (6 por elemento, Voigt xx,yy,zz,yz,xz,xy), MPa. */
  readonly sigma: Float64Array;
  /** Resultados del último paso por elemento (NaN si no es concreto activo). */
  readonly sigma1: Float32Array;
  readonly crackIndex: Float32Array;
  readonly ft: Float32Array;
  /** Elemento mecánicamente activo (suelo siempre; concreto desde α ≥ 0.05). */
  readonly active: Uint8Array;
  /** Edad equivalente media (h) y T media (°C) por elemento en el último paso. */
  readonly teElem: Float64Array;
  readonly Telem: Float64Array;
  /** Información de restricciones de la última reconstrucción. */
  restraint = { fixedDofs: 0, springNodes: 0, minimal321: false, existingFaces: 0 };
  maxActiveElements = 0;
  nonConverged = 0;

  private readonly Tprev: Float64Array;
  /** Deformaciones libres acumuladas por elemento (adimensionales): térmica, autógena, secado. */
  readonly epsTh: Float64Array;
  readonly epsAs: Float64Array;
  readonly epsDs: Float64Array;
  private readonly betaPrev: Float64Array;
  private readonly tPrev: Float64Array;
  private readonly tDry: Float64Array; // instante estático de inicio de secado por elemento (h; Infinity = no seca)
  private readonly freeMask: Uint8Array; // bits de caras libres al aire (estático)
  private readonly faceStart: number[];
  private d0 = new Float64Array(0);
  private readonly dnx: number; // nodos por fila
  private readonly nnFull: number;
  private readonly cellsOf: Int32Array; // 8 celdas por elemento (-1 = fuera/ aire estático) para c ≤ 2
  private readonly opts: MechOptions;
  private readonly cm: ElementMatrices;
  private readonly sm: ElementMatrices;
  private readonly sx: number;
  private readonly sy: number;
  private readonly sz: number;
  private readonly alphaT: number;
  // Reconstruidas al activar elementos:
  private ne = 0;
  private nn = 0;
  private elems = new Int32Array(0); // compact → full
  private conn = new Int32Array(0);
  private etypeC = new Uint8Array(0);
  private Ee = new Float64Array(0);
  private fixedList = new Int32Array(0);
  private spring = new Float64Array(0);
  private nodeFull = new Int32Array(0); // compact → full
  private uFull: Float64Array; // Δu previo, para arranque en caliente
  private x = new Float64Array(0);
  private r = new Float64Array(0);
  private z = new Float64Array(0);
  private p = new Float64Array(0);
  private q = new Float64Array(0);
  private f = new Float64Array(0);
  private binv = new Float64Array(0);
  private ul = new Float64Array(24);
  private yl = new Float64Array(24);
  private needRebuild = true;
  private mg: MgPrecond | null = null;
  private readonly Mc: Float64Array[];
  private readonly Ms: Float64Array[];

  constructor(input: ProjectInput, grid: VoxelGrid, settings: StressSettings, opts: MechOptions = {}) {
    this.input = input;
    this.grid = grid;
    this.settings = settings;
    this.opts = opts;
    this.alphaT = input.mix.alphaThermal;
    const { nx, ny, nz, dx, mask } = grid;
    // Bbox del concreto para alinear la agrupación con sus caras (los grupos arrancan en el mínimo del concreto).
    let i0 = nx, j0 = ny, k0 = nz;
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++)
          if (mask[i + nx * (j + ny * k)] === CELL_CONCRETE) {
            if (i < i0) i0 = i;
            if (j < j0) j0 = j;
            if (k < k0) k0 = k;
          }
    if (i0 === nx) { i0 = 0; j0 = 0; k0 = 0; }
    const layout = (c: number) => {
      const off = (n0: number) => (n0 % c === 0 ? 0 : (n0 % c) - c);
      const sx = off(i0), sy = off(j0), sz = off(k0);
      return { sx, sy, sz, mx: Math.ceil((nx - sx) / c), my: Math.ceil((ny - sy) / c), mz: Math.ceil((nz - sz) / c) };
    };
    const countActive = (c: number): number => {
      const L = layout(c);
      let cnt = 0;
      for (let ek = 0; ek < L.mz; ek++)
        for (let ej = 0; ej < L.my; ej++)
          for (let ei = 0; ei < L.mx; ei++) {
            let non = 0;
            for (let dk = 0; dk < c; dk++)
              for (let dj = 0; dj < c; dj++)
                for (let di = 0; di < c; di++) {
                  const i = L.sx + ei * c + di, j = L.sy + ej * c + dj, k = L.sz + ek * c + dk;
                  if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
                  if (mask[i + nx * (j + ny * k)] !== CELL_AIR) non++;
                }
            if (non * 2 >= c * c * c) cnt++;
          }
      return cnt;
    };
    let c = settings.coarsen;
    if (c !== 1 && c !== 2) c = countActive(1) <= AUTO_MAX_ELEMENTS ? 1 : 2;
    this.coarsen = c;
    const L = layout(c);
    this.sx = L.sx; this.sy = L.sy; this.sz = L.sz;
    this.mx = L.mx; this.my = L.my; this.mz = L.mz;
    this.size = c * dx;
    this.origin = [grid.origin[0] + L.sx * dx, grid.origin[1] + L.sy * dx, grid.origin[2] + L.sz * dx];
    const ne = L.mx * L.my * L.mz;
    this.neFull = ne;
    this.dnx = L.mx + 1;
    this.nnFull = (L.mx + 1) * (L.my + 1) * (L.mz + 1);
    this.etype = new Uint8Array(ne);
    this.nConcCells = new Uint8Array(ne);
    this.cellsOf = new Int32Array(ne * 8).fill(-1);
    const m = c * c * c;
    for (let ek = 0; ek < L.mz; ek++)
      for (let ej = 0; ej < L.my; ej++)
        for (let ei = 0; ei < L.mx; ei++) {
          const e = ei + L.mx * (ej + L.my * ek);
          let nConc = 0, nSoil = 0, cnt = 0;
          for (let dk = 0; dk < c; dk++)
            for (let dj = 0; dj < c; dj++)
              for (let di = 0; di < c; di++) {
                const i = L.sx + ei * c + di, j = L.sy + ej * c + dj, k = L.sz + ek * c + dk;
                if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
                const idx = i + nx * (j + ny * k);
                const mk = mask[idx];
                if (mk === CELL_CONCRETE) nConc++;
                else if (mk === CELL_SOIL) nSoil++;
                if (mk !== CELL_AIR) this.cellsOf[e * 8 + cnt++] = idx;
              }
          if ((nConc + nSoil) * 2 >= m) {
            this.etype[e] = nConc >= nSoil ? ETYPE_CONC : ETYPE_SOIL;
            this.nConcCells[e] = nConc;
          } else this.cellsOf.fill(-1, e * 8, e * 8 + 8);
        }
    this.sigma = new Float64Array(6 * ne);
    this.sigma1 = new Float32Array(ne).fill(NaN);
    this.crackIndex = new Float32Array(ne).fill(NaN);
    this.ft = new Float32Array(ne).fill(NaN);
    this.active = new Uint8Array(ne);
    this.teElem = new Float64Array(ne);
    this.Telem = new Float64Array(ne);
    this.Tprev = new Float64Array(ne);
    this.epsTh = new Float64Array(ne);
    this.epsAs = new Float64Array(ne);
    this.epsDs = new Float64Array(ne);
    this.betaPrev = new Float64Array(ne);
    this.tPrev = new Float64Array(ne);
    this.tDry = new Float64Array(ne).fill(Infinity);
    this.freeMask = new Uint8Array(ne);
    this.faceStart = FACE_ORDER.map((fid) => faceDryStartH(input.faces.find((b) => b.face === fid)));
    for (let e = 0; e < ne; e++) {
      if (this.etype[e] !== ETYPE_CONC) continue;
      const i = e % L.mx, j = Math.floor(e / L.mx) % L.my, k = Math.floor(e / (L.mx * L.my));
      const st = (a: number, b: number, c2: number) => (a < 0 || b < 0 || c2 < 0 || a >= L.mx || b >= L.my || c2 >= L.mz ? ETYPE_NONE : this.etype[a + L.mx * (b + L.my * c2)]);
      const nb = [st(i - 1, j, k), st(i + 1, j, k), st(i, j - 1, k), st(i, j + 1, k), st(i, j, k - 1), st(i, j, k + 1)];
      let t0 = Infinity;
      for (let d = 0; d < 6; d++) {
        if (nb[d] !== ETYPE_NONE) continue;
        this.freeMask[e] |= 1 << d;
        t0 = Math.min(t0, this.faceStart[d]);
      }
      this.tDry[e] = t0;
    }
    this.uFull = new Float64Array(3 * this.nnFull);
    for (let e = 0; e < ne; e++) if (this.etype[e] === ETYPE_SOIL) this.active[e] = 1;
    this.cm = elementMatrices(settings.poissonConcrete, this.size);
    this.sm = elementMatrices(settings.soilPoisson, this.size);
    this.Mc = coarseChildMatrices(this.cm.K);
    this.Ms = coarseChildMatrices(this.sm.K);
  }

  /** Máscara de caras (bits 0:-x 1:+x 2:-y 3:+y 4:-z 5:+z) sin elemento activo vecino (contorno o concreto aún sin endurecer). */
  freeFaces(e: number): number {
    const { mx, my, mz, active } = this;
    const i = e % mx, j = Math.floor(e / mx) % my, k = Math.floor(e / (mx * my));
    let m = 0;
    if (i === 0 || !active[e - 1]) m |= 1;
    if (i === mx - 1 || !active[e + 1]) m |= 2;
    if (j === 0 || !active[e - mx]) m |= 4;
    if (j === my - 1 || !active[e + mx]) m |= 8;
    if (k === 0 || !active[e - mx * my]) m |= 16;
    if (k === mz - 1 || !active[e + mx * my]) m |= 32;
    return m;
  }

  /** Número de caras libres que ya secan en el elemento e a la hora tH. */
  dryFaces(e: number, tH: number): number {
    let n = 0;
    for (let d = 0; d < 6; d++) if ((this.freeMask[e] >> d) & 1 && this.faceStart[d] <= tH + 1e-9) n++;
    return n;
  }

  /** Instante (h) de inicio de secado del elemento (Infinity si no seca). */
  dryStartH(e: number): number {
    return this.tDry[e];
  }

  /** Número de elementos activos en este instante. */
  get activeElements(): number {
    return this.ne;
  }

  /** Índice (completo) del elemento que contiene la posición (m), o −1 si queda fuera. */
  elementAt(pos: Vec3): number {
    const i = Math.floor((pos[0] - this.origin[0]) / this.size);
    const j = Math.floor((pos[1] - this.origin[1]) / this.size);
    const k = Math.floor((pos[2] - this.origin[2]) / this.size);
    if (i < 0 || j < 0 || k < 0 || i >= this.mx || j >= this.my || k >= this.mz) return -1;
    return i + this.mx * (j + this.my * k);
  }

  /** Centro del elemento e (m). */
  elementCenter(e: number): Vec3 {
    const i = e % this.mx;
    const j = Math.floor(e / this.mx) % this.my;
    const k = Math.floor(e / (this.mx * this.my));
    return [this.origin[0] + (i + 0.5) * this.size, this.origin[1] + (j + 0.5) * this.size, this.origin[2] + (k + 0.5) * this.size];
  }

  /** true si el elemento tiene alguna cara sin elemento activo vecino (contorno o concreto aún no endurecido). */
  touchesBoundary(e: number): boolean {
    const mx = this.mx, my = this.my, mz = this.mz;
    const i = e % mx, j = Math.floor(e / mx) % my, k = Math.floor(e / (mx * my));
    const a = this.active;
    return (
      i === 0 || !a[e - 1] || i === mx - 1 || !a[e + 1] ||
      j === 0 || !a[e - mx] || j === my - 1 || !a[e + mx] ||
      k === 0 || !a[e - mx * my] || k === mz - 1 || !a[e + mx * my]
    );
  }

  /** Reconstruye la numeración de nodos (solo elementos activos), conectividad y apoyos. ARQUITECTURA 3.11. */
  private rebuild(): void {
    const { mx, my, mz, etype, active } = this;
    const dnx = this.dnx, dny = my + 1;
    const nnFull = this.nnFull;
    const elems: number[] = [];
    for (let e = 0; e < this.neFull; e++) if (active[e]) elems.push(e);
    const ne = elems.length;
    this.ne = ne;
    this.elems = Int32Array.from(elems);
    const nodeId = new Int32Array(nnFull).fill(-1);
    const nodeFullArr: number[] = [];
    const conn = new Int32Array(8 * ne);
    const etypeC = new Uint8Array(ne);
    for (let a = 0; a < ne; a++) {
      const e = elems[a];
      const i = e % mx, j = Math.floor(e / mx) % my, k = Math.floor(e / (mx * my));
      etypeC[a] = etype[e] === ETYPE_SOIL ? 1 : 0;
      for (let l = 0; l < 8; l++) {
        const nf = i + (l & 1) + dnx * (j + ((l >> 1) & 1) + dny * (k + ((l >> 2) & 1)));
        let id = nodeId[nf];
        if (id < 0) {
          id = nodeFullArr.length;
          nodeId[nf] = id;
          nodeFullArr.push(nf);
        }
        conn[8 * a + l] = id;
      }
    }
    const nn = nodeFullArr.length;
    this.nn = nn;
    this.conn = conn;
    this.etypeC = etypeC;
    this.nodeFull = Int32Array.from(nodeFullArr);
    this.Ee = new Float64Array(ne);
    const fixed = new Uint8Array(3 * nn);
    const spring = new Float64Array(3 * nn);
    let springNodes = 0, existingFaces = 0;
    const faceBc = FACE_ORDER.map((fid) => this.input.faces.find((b) => b.face === fid));
    const h = this.size;
    const kn = this.settings.subgradeModulus * (h * h) / 4; // MN/m por nodo (k_balasto·A_trib)
    const fixFace = (d: number, i: number, j: number, k: number, all: boolean) => {
      // nodos de la cara d del elemento (i,j,k): 4 nodos
      const axis = d >> 1;
      const side = d & 1;
      for (let b = 0; b < 2; b++)
        for (let a2 = 0; a2 < 2; a2++) {
          const o = [0, 0, 0];
          o[axis] = side;
          o[(axis + 1) % 3] = a2;
          o[(axis + 2) % 3] = b;
          const nf = i + o[0] + dnx * (j + o[1] + dny * (k + o[2]));
          const id = nodeId[nf];
          if (all) { fixed[3 * id] = 1; fixed[3 * id + 1] = 1; fixed[3 * id + 2] = 1; }
          else fixed[3 * id + axis] = 1;
        }
    };
    const springFace = (d: number, i: number, j: number, k: number) => {
      const axis = d >> 1;
      const side = d & 1;
      for (let b = 0; b < 2; b++)
        for (let a2 = 0; a2 < 2; a2++) {
          const o = [0, 0, 0];
          o[axis] = side;
          o[(axis + 1) % 3] = a2;
          o[(axis + 2) % 3] = b;
          const id = nodeId[i + o[0] + dnx * (j + o[1] + dny * (k + o[2]))];
          for (let c = 0; c < 3; c++) spring[3 * id + c] += c === axis ? kn : 0.5 * kn;
          springNodes++;
        }
    };
    const stat = (i: number, j: number, k: number): number => (i < 0 || j < 0 || k < 0 || i >= mx || j >= my || k >= mz ? ETYPE_NONE : etype[i + mx * (j + my * k)]);
    for (let a = 0; a < ne; a++) {
      const e = elems[a];
      const i = e % mx, j = Math.floor(e / mx) % my, k = Math.floor(e / (mx * my));
      const nb = [stat(i - 1, j, k), stat(i + 1, j, k), stat(i, j - 1, k), stat(i, j + 1, k), stat(i, j, k - 1), stat(i, j, k + 1)];
      for (let d = 0; d < 6; d++) {
        if (nb[d] !== ETYPE_NONE) continue; // vecino de concreto aún sin endurecer o suelo: no es contorno de apoyo
        if (etype[e] === ETYPE_SOIL) {
          // Suelo: base empotrada; caras laterales con apoyo deslizante (normal fija). ARQUITECTURA 3.11.
          if (d === 4) fixFace(d, i, j, k, true);
          else if (d < 4) fixFace(d, i, j, k, false);
        } else {
          const bc = faceBc[d];
          if (!bc) continue;
          if (bc.kind === 'concretoExistente') { fixFace(d, i, j, k, true); existingFaces++; }
          else if (bc.kind === 'suelo') springFace(d, i, j, k);
        }
      }
    }
    if (this.opts.fixNode) {
      for (let id = 0; id < nn; id++) {
        const nf = nodeFullArr[id];
        const ni = nf % dnx, nj = Math.floor(nf / dnx) % dny, nk = Math.floor(nf / (dnx * dny));
        const bits = this.opts.fixNode(ni, nj, nk);
        if (bits & 1) fixed[3 * id] = 1;
        if (bits & 2) fixed[3 * id + 1] = 1;
        if (bits & 4) fixed[3 * id + 2] = 1;
      }
    }
    let nfix = 0;
    for (let i = 0; i < fixed.length; i++) if (fixed[i]) nfix++;
    let minimal = false;
    if (nfix === 0 && springNodes === 0 && nn > 0) {
      // Apoyos mínimos 3-2-1 en la cara inferior (solo restricción interna). A: 3 gdl; B (mismo y,z, x máx): u_y,u_z; C (mismo x,z, y máx): u_z.
      const coords = (id: number) => {
        const nf = nodeFullArr[id];
        return [nf % dnx, Math.floor(nf / dnx) % dny, Math.floor(nf / (dnx * dny))];
      };
      let A = 0;
      let best = [Infinity, Infinity, Infinity];
      for (let id = 0; id < nn; id++) {
        const [ci, cj, ck] = coords(id);
        if (ck < best[2] || (ck === best[2] && (cj < best[1] || (cj === best[1] && ci < best[0])))) { best = [ci, cj, ck]; A = id; }
      }
      let Bn = -1, Cn = -1, bx = -1, cy = -1;
      for (let id = 0; id < nn; id++) {
        const [ci, cj, ck] = coords(id);
        if (ck === best[2] && cj === best[1] && ci > bx) { bx = ci; Bn = id; }
        if (ck === best[2] && ci === best[0] && cj > cy) { cy = cj; Cn = id; }
      }
      fixed[3 * A] = fixed[3 * A + 1] = fixed[3 * A + 2] = 1;
      if (Bn >= 0 && Bn !== A) { fixed[3 * Bn + 1] = 1; fixed[3 * Bn + 2] = 1; }
      if (Cn >= 0 && Cn !== A) fixed[3 * Cn + 2] = 1;
      minimal = true;
    }
    const fl: number[] = [];
    for (let i = 0; i < fixed.length; i++) if (fixed[i]) fl.push(i);
    this.fixedList = Int32Array.from(fl);
    this.spring = spring;
    this.restraint = { fixedDofs: fl.length, springNodes, minimal321: minimal, existingFaces };
    const n3 = 3 * nn;
    this.x = new Float64Array(n3); this.r = new Float64Array(n3); this.z = new Float64Array(n3);
    this.p = new Float64Array(n3); this.q = new Float64Array(n3); this.f = new Float64Array(n3);
    this.binv = new Float64Array(9 * nn);
    this.mg = null;
    if (this.opts.precond !== 'jacobi') {
      const mg = new MgPrecond(
        { mx, my, mz, ne, elemFull: this.elems, nn, nodeFull: this.nodeFull, fixed: this.fixedMask().slice(), spring: this.spring, conn: this.conn, etypeC: this.etypeC },
        [this.cm.K, this.sm.K],
      );
      if (mg.usable) this.mg = mg;
    }
    if (this.ne > this.maxActiveElements) this.maxActiveElements = this.ne;
    this.needRebuild = false;
  }

  /** q = K p (sin ensamblar). Los gdl fijados quedan en 0. */
  private matvec(p: Float64Array, q: Float64Array): void {
    if (this.mg) { this.mg.matvec(0, p, q); return; }
    const { ne, conn, etypeC, Ee, ul, yl } = this;
    const Kc = this.cm.K, Ks = this.sm.K;
    q.fill(0);
    for (let a = 0; a < ne; a++) {
      const o = 8 * a;
      for (let l = 0; l < 8; l++) {
        const n = 3 * conn[o + l];
        ul[3 * l] = p[n]; ul[3 * l + 1] = p[n + 1]; ul[3 * l + 2] = p[n + 2];
      }
      const K = etypeC[a] ? Ks : Kc;
      const E = Ee[a];
      for (let i = 0; i < 24; i++) {
        const row = i * 24;
        let s = 0;
        for (let j = 0; j < 24; j++) s += K[row + j] * ul[j];
        yl[i] = s * E;
      }
      for (let l = 0; l < 8; l++) {
        const n = 3 * conn[o + l];
        q[n] += yl[3 * l]; q[n + 1] += yl[3 * l + 1]; q[n + 2] += yl[3 * l + 2];
      }
    }
    const sp = this.spring;
    for (let i = 0; i < sp.length; i++) if (sp[i] !== 0) q[i] += sp[i] * p[i];
    const fl = this.fixedList;
    for (let i = 0; i < fl.length; i++) q[fl[i]] = 0;
  }

  /** Bloques nodales 3×3 de K (con resortes y apoyos) invertidos → binv. */
  private buildPreconditioner(): void {
    const { ne, nn, conn, etypeC, Ee, binv, spring } = this;
    if (this.mg) {
      // Multinivel: el nivel 0 (stencil, bloques diagonales) se ensambla dentro de MgPrecond.update.
      this.mg.update(Ee, etypeC, [this.cm.K, this.sm.K], this.Mc, this.Ms);
      return;
    }
    binv.fill(0);
    const dc = this.cm.diag, ds = this.sm.diag;
    for (let a = 0; a < ne; a++) {
      const E = Ee[a];
      const dg = etypeC[a] ? ds : dc;
      for (let l = 0; l < 8; l++) {
        const b = 9 * conn[8 * a + l];
        const o = 9 * l;
        for (let m = 0; m < 9; m++) binv[b + m] += E * dg[o + m];
      }
    }
    const fixedMask = this.fixedMask();
    for (let n = 0; n < nn; n++) {
      const b = 9 * n;
      for (let i = 0; i < 3; i++) binv[b + 4 * i] += spring[3 * n + i];
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++)
          if (fixedMask[3 * n + i] || fixedMask[3 * n + j]) binv[b + 3 * i + j] = i === j ? 1 : 0;
      // inversa 3×3 por cofactores
      const a00 = binv[b], a01 = binv[b + 1], a02 = binv[b + 2], a10 = binv[b + 3], a11 = binv[b + 4], a12 = binv[b + 5], a20 = binv[b + 6], a21 = binv[b + 7], a22 = binv[b + 8];
      const c00 = a11 * a22 - a12 * a21, c01 = a12 * a20 - a10 * a22, c02 = a10 * a21 - a11 * a20;
      const det = a00 * c00 + a01 * c01 + a02 * c02;
      const id = Math.abs(det) > 1e-300 ? 1 / det : 0;
      binv[b] = c00 * id;
      binv[b + 1] = (a02 * a21 - a01 * a22) * id;
      binv[b + 2] = (a01 * a12 - a02 * a11) * id;
      binv[b + 3] = c01 * id;
      binv[b + 4] = (a00 * a22 - a02 * a20) * id;
      binv[b + 5] = (a02 * a10 - a00 * a12) * id;
      binv[b + 6] = c02 * id;
      binv[b + 7] = (a01 * a20 - a00 * a21) * id;
      binv[b + 8] = (a00 * a11 - a01 * a10) * id;
    }
  }

  private fixedMaskArr = new Uint8Array(0);
  private fixedMask(): Uint8Array {
    if (this.fixedMaskArr.length !== 3 * this.nn) this.fixedMaskArr = new Uint8Array(3 * this.nn);
    else this.fixedMaskArr.fill(0);
    for (let i = 0; i < this.fixedList.length; i++) this.fixedMaskArr[this.fixedList[i]] = 1;
    return this.fixedMaskArr;
  }

  private applyPrecond(r: Float64Array, z: Float64Array): number {
    const { nn, binv } = this;
    if (this.mg) {
      this.mg.apply(r, z);
      let s = 0;
      for (let i = 0, n3 = 3 * nn; i < n3; i++) s += r[i] * z[i];
      return s;
    }
    let rz = 0;
    for (let n = 0; n < nn; n++) {
      const b = 9 * n, o = 3 * n;
      const r0 = r[o], r1 = r[o + 1], r2 = r[o + 2];
      const z0 = binv[b] * r0 + binv[b + 1] * r1 + binv[b + 2] * r2;
      const z1 = binv[b + 3] * r0 + binv[b + 4] * r1 + binv[b + 5] * r2;
      const z2 = binv[b + 6] * r0 + binv[b + 7] * r1 + binv[b + 8] * r2;
      z[o] = z0; z[o + 1] = z1; z[o + 2] = z2;
      rz += r0 * z0 + r1 * z1 + r2 * z2;
    }
    return rz;
  }

  /** PCG: K x = f con arranque en caliente (escalado óptimo). Devuelve iteraciones (negativo si no convergió). */
  private pcg(): number {
    const { f, x, r, z, p, q } = this;
    const n3 = 3 * this.nn;
    let fn = 0;
    for (let i = 0; i < n3; i++) fn += f[i] * f[i];
    fn = Math.sqrt(fn);
    if (fn === 0) { x.fill(0); return 0; }
    // Arranque en caliente: x0 = s·Δu_prev con s = (xᵀf)/(xᵀKx).
    for (let n = 0; n < this.nn; n++) {
      const nf = 3 * this.nodeFull[n];
      x[3 * n] = this.uFull[nf]; x[3 * n + 1] = this.uFull[nf + 1]; x[3 * n + 2] = this.uFull[nf + 2];
    }
    const fl = this.fixedList;
    for (let i = 0; i < fl.length; i++) x[fl[i]] = 0;
    this.matvec(x, q);
    let xf = 0, xq = 0;
    for (let i = 0; i < n3; i++) { xf += x[i] * f[i]; xq += x[i] * q[i]; }
    const s = xq > 0 && xf > 0 ? xf / xq : 0;
    let rn = 0;
    for (let i = 0; i < n3; i++) {
      x[i] *= s;
      const res = f[i] - s * q[i];
      r[i] = res;
      rn += res * res;
    }
    for (let i = 0; i < fl.length; i++) r[fl[i]] = 0;
    const target = (this.opts.tol ?? PCG_TOL) * fn;
    if (Math.sqrt(rn) <= target) return 0;
    let rz = this.applyPrecond(r, z);
    for (let i = 0; i < n3; i++) p[i] = z[i];
    for (let it = 1; it <= PCG_MAX_ITER; it++) {
      this.matvec(p, q);
      let pq = 0;
      for (let i = 0; i < n3; i++) pq += p[i] * q[i];
      const al = rz / pq;
      rn = 0;
      for (let i = 0; i < n3; i++) {
        x[i] += al * p[i];
        const res = r[i] - al * q[i];
        r[i] = res;
        rn += res * res;
      }
      if (Math.sqrt(rn) <= target) return it;
      const rzN = this.applyPrecond(r, z);
      const be = rzN / rz;
      rz = rzN;
      for (let i = 0; i < n3; i++) p[i] = z[i] + be * p[i];
    }
    return -PCG_MAX_ITER;
  }

  /**
   * Un paso mecánico con el estado térmico actual. Activa los elementos que alcanzan α ≥ 0.05 (nacen con σ = 0),
   * resuelve K(t)·Δu = f_th y acumula Δσ. Actualiza sigma1, crackIndex y ft por elemento.
   */
  step(st: ThermalState, tH = 0): MechStepInfo {
    const { grid, etype, active, settings, input } = this;
    const mix = input.mix;
    const emask = st.emask;
    let changed = this.needRebuild;
    for (let e = 0; e < this.neFull; e++) {
      const ty = etype[e];
      if (ty !== ETYPE_CONC) continue;
      let nPl = 0, sT = 0, sTe = 0, sA = 0;
      for (let l = 0; l < 8; l++) {
        const c = this.cellsOf[8 * e + l];
        if (c < 0) break;
        if (grid.mask[c] === CELL_CONCRETE && emask[c] === CELL_CONCRETE) {
          nPl++; sT += st.T[c]; sTe += st.te[c]; sA += st.alpha[c];
        }
      }
      if (nPl === 0) continue;
      this.Telem[e] = sT / nPl;
      this.teElem[e] = sTe / nPl;
      if (!active[e] && sA / nPl >= ALPHA_ACTIVE) {
        active[e] = 1;
        this.Tprev[e] = this.Telem[e];
        this.epsTh[e] = 0; this.epsAs[e] = 0; this.epsDs[e] = 0;
        this.betaPrev[e] = betaBs(this.teElem[e] / 24);
        this.tPrev[e] = tH;
        if (this.tDry[e] < tH) this.tDry[e] = tH; // la retracción por secado cuenta desde la activación mecánica
        this.sigma.fill(0, 6 * e, 6 * e + 6);
        changed = true;
      }
    }
    if (changed) this.rebuild();
    this.sigma1.fill(NaN);
    this.crackIndex.fill(NaN);
    this.ft.fill(NaN);
    const ne = this.ne;
    if (ne === 0) return { solved: false, iterations: 0, converged: true };
    const { elems, Ee, f, etypeC } = this;
    const aT = this.alphaT;
    const h = this.size;
    // Módulos y cargas térmicas equivalentes.
    f.fill(0);
    if (this.d0.length !== ne) this.d0 = new Float64Array(ne);
    const d0 = this.d0;
    const incAs = settings.includeAutogenous ? settings.autogenousFactor * epsCbs0(mix, settings) : 0;
    const incDs = settings.includeDrying ? settings.dryingFactor * epsCds0(mix, settings) * betaRH(mix, settings) : 0;
    const cf0 = this.cm.f0;
    for (let a = 0; a < ne; a++) {
      const e = elems[a];
      if (etypeC[a]) { Ee[a] = settings.soilE; continue; }
      const cp = concreteProps(this.teElem[e] / 24, mix, settings);
      Ee[a] = cp.Eef;
      const dTh = aT * (this.Telem[e] - this.Tprev[e]);
      // Deformación libre del paso: α·ΔT + Δε_as + Δε_ds (ARQUITECTURA 3.12).
      let dAs = 0, dDs = 0;
      if (incAs !== 0) {
        const b = betaBs(this.teElem[e] / 24);
        dAs = incAs * (b - this.betaPrev[e]);
        this.betaPrev[e] = b;
      }
      if (incDs !== 0 && tH >= this.tDry[e]) {
        let nDry = 0;
        for (let d = 0; d < 6; d++) if ((this.freeMask[e] >> d) & 1 && this.faceStart[d] <= tH + 1e-9) nDry++;
        if (nDry > 0) {
          const hMm = ((2 * h) / nDry) * 1000; // h local = 2V/u (simplificación, ARQUITECTURA 3.12)
          const ts = this.tDry[e];
          const b1 = betaDs(Math.max(0, tH - ts) / 24, hMm);
          const b0 = betaDs(Math.max(0, this.tPrev[e] - ts) / 24, hMm);
          dDs = incDs * (b1 - b0);
        }
      }
      this.tPrev[e] = tH;
      this.epsTh[e] += dTh; this.epsAs[e] += dAs; this.epsDs[e] += dDs;
      const dFree = dTh + dAs + dDs;
      d0[a] = dFree;
      const k = cp.Eef * dFree;
      if (k !== 0) {
        const o = 8 * a;
        for (let l = 0; l < 8; l++) {
          const n = 3 * this.conn[o + l];
          f[n] += k * cf0[3 * l]; f[n + 1] += k * cf0[3 * l + 1]; f[n + 2] += k * cf0[3 * l + 2];
        }
      }
    }
    for (let i = 0; i < this.fixedList.length; i++) f[this.fixedList[i]] = 0;
    this.buildPreconditioner();
    const it = this.pcg();
    const conv = it >= 0;
    if (!conv) this.nonConverged++;
    // Guardar Δu (arranque en caliente del siguiente paso).
    this.uFull.fill(0);
    const x = this.x;
    for (let n = 0; n < this.nn; n++) {
      const nf = 3 * this.nodeFull[n];
      this.uFull[nf] = x[3 * n]; this.uFull[nf + 1] = x[3 * n + 1]; this.uFull[nf + 2] = x[3 * n + 2];
    }
    // Δσ = D(B̄ Δu − Δε_th) en el centro; B̄ = ±1/(4h) por componente (trilineal en cubo).
    const inv4h = 1 / (4 * h);
    const sg = this.sigma;
    for (let a = 0; a < ne; a++) {
      const e = elems[a];
      const o = 8 * a;
      let exx = 0, eyy = 0, ezz = 0, gyz = 0, gxz = 0, gxy = 0;
      for (let l = 0; l < 8; l++) {
        const n = 3 * this.conn[o + l];
        const ux = x[n], uy = x[n + 1], uz = x[n + 2];
        const sx = XI[l] * inv4h, sy = ETA[l] * inv4h, sz = ZETA[l] * inv4h;
        exx += sx * ux; eyy += sy * uy; ezz += sz * uz;
        gyz += sz * uy + sy * uz; gxz += sz * ux + sx * uz; gxy += sy * ux + sx * uy;
      }
      const soil = etypeC[a] === 1;
      const m = soil ? this.sm : this.cm;
      if (!soil) {
        const eth = d0[a];
        exx -= eth; eyy -= eth; ezz -= eth;
        this.Tprev[e] = this.Telem[e];
      }
      const E = Ee[a];
      const s0 = 6 * e;
      sg[s0] += E * (m.d1 * exx + m.d2 * (eyy + ezz));
      sg[s0 + 1] += E * (m.d1 * eyy + m.d2 * (exx + ezz));
      sg[s0 + 2] += E * (m.d1 * ezz + m.d2 * (exx + eyy));
      sg[s0 + 3] += E * m.d3 * gyz;
      sg[s0 + 4] += E * m.d3 * gxz;
      sg[s0 + 5] += E * m.d3 * gxy;
      if (!soil) {
        const s1 = principalMax(sg[s0], sg[s0 + 1], sg[s0 + 2], sg[s0 + 3], sg[s0 + 4], sg[s0 + 5]);
        const cp = concreteProps(this.teElem[e] / 24, mix, settings);
        this.sigma1[e] = s1;
        this.ft[e] = cp.ft;
        this.crackIndex[e] = s1 <= 0 ? 99 : cp.ft / s1;
      }
    }
    return { solved: true, iterations: Math.abs(it), converged: conv };
  }
}

// ───────────────────────────── Coordinador del análisis ─────────────────────────────

/** Información adicional para la memoria de cálculo. */
export interface StressLogInfo {
  coarsen: number;
  size: number;
  teDaysCritical: number;
  warnings: string[];
  restraint: MechanicalSolver['restraint'];
  nonConverged: number;
  nCells: number;
  /** Elemento crítico (para la sección 'Retracción'). */
  crit: { e: number; step: number; nDry: number } | null;
  /** Inicio de secado del elemento crítico, h. */
  dryStartH: number;
}

/** Acumula resultados de cada paso mecánico y construye el StressResult. */
export class StressRun {
  readonly solver: MechanicalSolver;
  private readonly settings: StressSettings;
  private readonly criteriaMin: number;
  private readonly mix: MixDesign;
  private readonly times: number[] = [];
  private readonly hs1: Float32Array[] = [];
  private readonly hIcr: Float32Array[] = [];
  private readonly hFt: Float32Array[] = [];
  private readonly hTh: Float32Array[] = [];
  private readonly hAs: Float32Array[] = [];
  private readonly hDs: Float32Array[] = [];
  private readonly series = {
    timeH: [] as number[], maxSigma1: [] as number[], minCrackIndex: [] as number[], sigmaCritical: [] as number[], ftCritical: [] as number[],
    thermalStrainCritical: [] as number[], autogenousStrainCritical: [] as number[], dryingStrainCritical: [] as number[],
  };
  private readonly minField: Float32Array;
  private readonly sensorEl: number[];
  private readonly sensorSer: { sensorId: string; sigma1: number[]; crackIndex: number[] }[];
  // Mejor (mín I_cr, t > 12 h) por zona: 0 superior, 1 lateral, 2 interior.
  private readonly zoneBest = [0, 1, 2].map(() => ({ icr: Infinity, e: -1, step: -1, sigma1: 0, ft: 0, te: 0 }));
  private readonly hMinMm: number;
  private readonly cwSettings: StressSettings['crackWidth'];
  private iterSum = 0;
  private solved = 0;
  private t0 = Date.now();
  private elapsed = 0;
  private crit = { e: -1, step: -1, icr: Infinity, sigma1: 0, ft: 0, teDays: 0, zone: 'interior' as 'superficie' | 'interior' };

  constructor(input: ProjectInput, grid: VoxelGrid, settings: StressSettings, sensors: Sensor[]) {
    this.settings = settings;
    this.mix = input.mix;
    this.criteriaMin = input.criteria.minCrackIndex;
    this.solver = new MechanicalSolver(input, grid, settings);
    const s = this.solver;
    this.cwSettings = settings.crackWidth;
    {
      let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < grid.nz; k++)
        for (let j = 0; j < grid.ny; j++)
          for (let i = 0; i < grid.nx; i++)
            if (grid.mask[i + grid.nx * (j + grid.ny * k)] === CELL_CONCRETE) {
              lo = [Math.min(lo[0], i), Math.min(lo[1], j), Math.min(lo[2], k)];
              hi = [Math.max(hi[0], i), Math.max(hi[1], j), Math.max(hi[2], k)];
            }
      const ext = [0, 1, 2].map((a) => (hi[a] >= lo[a] ? (hi[a] - lo[a] + 1) * grid.dx : Infinity));
      this.hMinMm = Math.min(...ext) * 1000; // dimensión mínima del concreto (bbox), mm
    }
    this.minField = new Float32Array(s.neFull).fill(NaN);
    for (let e = 0; e < s.neFull; e++) if (s.etype[e] === ETYPE_CONC) this.minField[e] = 99;
    this.sensorEl = sensors.map((sn) => (sn.role === 'ambiente' || sn.role === 'aguaEntrada' || sn.role === 'aguaSalida' ? -1 : s.elementAt(sn.position)));
    this.sensorSer = sensors.map((sn) => ({ sensorId: sn.id, sigma1: [], crackIndex: [] }));
  }

  /** Ejecuta un paso mecánico en el instante tH con el estado térmico actual y lo registra. */
  record(tH: number, st: ThermalState): void {
    const tStart = Date.now();
    const s = this.solver;
    const info = s.step(st, tH);
    if (info.solved) { this.iterSum += info.iterations; this.solved++; }
    const k = this.times.length;
    this.times.push(tH);
    this.hs1.push(Float32Array.from(s.sigma1));
    this.hIcr.push(Float32Array.from(s.crackIndex));
    this.hFt.push(Float32Array.from(s.ft));
    this.hTh.push(Float32Array.from(s.epsTh));
    this.hAs.push(Float32Array.from(s.epsAs));
    this.hDs.push(Float32Array.from(s.epsDs));
    let maxS = -Infinity, minI = 99, minE = -1;
    for (let e = 0; e < s.neFull; e++) {
      const v = s.sigma1[e];
      if (v !== v) continue; // NaN
      if (v > maxS) maxS = v;
      const ic = s.crackIndex[e];
      if (tH > CRACK_EVAL_FROM_H + 1e-9) {
        if (ic < this.minField[e]) this.minField[e] = ic;
        if (ic < minI) { minI = ic; minE = e; }
        if (this.cwSettings.enabled && v === v) {
          const ff = s.freeFaces(e);
          const zi = ff & 32 ? 0 : ff & 15 ? 1 : 2;
          const zs = [zi];
          if (zi === 0 && ff & 15) zs.push(1); // un elemento de esquina superior pertenece a 'superior' y 'lateral'
          for (const z of zs) {
            const zb = this.zoneBest[z];
            if (ic < zb.icr) { zb.icr = ic; zb.e = e; zb.step = k; zb.sigma1 = v; zb.ft = s.ft[e]; zb.te = s.teElem[e] / 24; }
          }
        }
      }
    }
    this.series.timeH.push(tH);
    this.series.maxSigma1.push(Number.isFinite(maxS) ? maxS : 0);
    this.series.minCrackIndex.push(minI);
    if (minE >= 0 && minI < this.crit.icr) {
      this.crit = {
        e: minE, step: k, icr: minI, sigma1: s.sigma1[minE], ft: s.ft[minE], teDays: s.teElem[minE] / 24,
        zone: s.touchesBoundary(minE) ? 'superficie' : 'interior',
      };
    }
    for (let q = 0; q < this.sensorEl.length; q++) {
      const e = this.sensorEl[q];
      this.sensorSer[q].sigma1.push(e >= 0 ? s.sigma1[e] : NaN);
      this.sensorSer[q].crackIndex.push(e >= 0 ? s.crackIndex[e] : NaN);
    }
    this.elapsed += (Date.now() - tStart) / 1000;
  }

  /** Cierra el análisis: snapshots alineados con los térmicos (paso mecánico más cercano), punto crítico, riesgo. */
  finalize(snapshotTimes: number[]): { result: StressResult; info: StressLogInfo } {
    const s = this.solver;
    const nSteps = this.times.length;
    const snapshots = snapshotTimes.map((tt) => {
      let best = 0;
      for (let k = 1; k < nSteps; k++) if (Math.abs(this.times[k] - tt) < Math.abs(this.times[best] - tt)) best = k;
      return { timeH: tt, sigma1: this.hs1[best].slice(), crackIndex: this.hIcr[best].slice() };
    });
    let critical: StressResult['critical'];
    const c = this.crit;
    if (c.e >= 0) {
      for (let k = 0; k < nSteps; k++) {
        this.series.sigmaCritical.push(this.hs1[k][c.e]);
        this.series.ftCritical.push(this.hFt[k][c.e]);
        // Deformaciones libres acumuladas, µm/m (negativo = acortamiento).
        this.series.thermalStrainCritical.push(this.hTh[k][c.e] * 1e6);
        this.series.autogenousStrainCritical.push(this.hAs[k][c.e] * 1e6);
        this.series.dryingStrainCritical.push(this.hDs[k][c.e] * 1e6);
      }
      critical = {
        timeH: this.times[c.step], position: s.elementCenter(c.e), sigma1: c.sigma1, ft: c.ft, crackIndex: c.icr,
        probability: crackProbability(c.icr), zone: c.zone,
      };
    } else {
      for (let k = 0; k < nSteps; k++) {
        this.series.sigmaCritical.push(0); this.series.ftCritical.push(0);
        this.series.thermalStrainCritical.push(0); this.series.autogenousStrainCritical.push(0); this.series.dryingStrainCritical.push(0);
      }
      let e0 = 0;
      for (let e = 0; e < s.neFull; e++) if (s.etype[e] === ETYPE_CONC) { e0 = e; break; }
      critical = { timeH: nSteps > 0 ? this.times[nSteps - 1] : 0, position: s.elementCenter(e0), sigma1: 0, ft: 0, crackIndex: 99, probability: crackProbability(99), zone: 'interior' };
    }
    let vTot = 0, vRisk = 0, asSum = 0, asW = 0, dsMin = 0;
    for (let e = 0; e < s.neFull; e++) {
      if (s.etype[e] !== ETYPE_CONC) continue;
      if (s.active[e]) {
        asSum += s.epsAs[e] * s.nConcCells[e]; asW += s.nConcCells[e];
        if (s.epsDs[e] < dsMin) dsMin = s.epsDs[e];
      }
      vTot += s.nConcCells[e];
      if (this.minField[e] < this.criteriaMin) vRisk += s.nConcCells[e];
    }
    const result: StressResult = {
      elementGrid: { origin: s.origin, size: s.size, nx: s.mx, ny: s.my, nz: s.mz, coarsen: s.coarsen },
      snapshots,
      series: this.series,
      critical,
      minCrackIndexField: this.minField,
      // µm/m, con signo (negativo = acortamiento): autógena promedio final y secado de mayor magnitud (superficie).
      shrinkageSummary: { autogenousFinal: asW > 0 ? (asSum / asW) * 1e6 : 0, dryingSurfaceMax: dsMin * 1e6 },
      riskVolumeFraction: vTot > 0 ? vRisk / vTot : 0,
      sensorSeries: this.sensorSer,
      solverStats: { steps: this.solved, avgIterations: this.solved > 0 ? this.iterSum / this.solved : 0, elements: s.maxActiveElements, elapsedS: this.elapsed },
    };
    if (this.cwSettings.enabled) {
      const cands: ZoneCandidate[] = [];
      const mk = (zone: ZoneCandidate['zone'], label: string, icr: number, e: number, step: number, sigma1: number, ft: number, te: number) => {
        const cp = concreteProps(te, this.mix, this.settings);
        cands.push({
          zone, label, minCrackIndex: icr, sigma1, timeH: this.times[step], position: s.elementCenter(e), ft, E: cp.E, Eef: cp.Eef,
        });
      };
      if (c.e >= 0) mk('critico', 'Punto crítico', c.icr, c.e, c.step, c.sigma1, c.ft, c.teDays);
      const names: [ZoneCandidate['zone'], string][] = [['superior', 'Cara superior'], ['lateral', 'Caras laterales'], ['interior', 'Interior']];
      this.zoneBest.forEach((zb, i) => { if (zb.e >= 0) mk(names[i][0], names[i][1], zb.icr, zb.e, zb.step, zb.sigma1, zb.ft, zb.te); });
      result.crackWidth = estimateCrackWidth(cands, this.cwSettings, this.hMinMm, c.e >= 0 ? c.ft : 0);
    }
    const warnings: string[] = [];
    if (s.nonConverged > 0) warnings.push(`El PCG no convergió en ${s.nonConverged} paso(s) mecánico(s) (máx. ${PCG_MAX_ITER} iteraciones).`);
    const info: StressLogInfo = {
      coarsen: s.coarsen, size: s.size, teDaysCritical: c.e >= 0 ? c.teDays : 0, warnings, restraint: s.restraint, nonConverged: s.nonConverged,
      nCells: vTot,
      crit: c.e >= 0 ? { e: c.e, step: c.step, nDry: s.dryFaces(c.e, this.times[c.step]) } : null,
      dryStartH: c.e >= 0 ? s.dryStartH(c.e) : Infinity,
    };
    return { result, info };
  }
}
