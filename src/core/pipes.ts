/**
 * Tuberías de enfriamiento: hidráulica (Gnielinski / Dittus-Boelter), resistencia por metro (Peaceman),
 * subdivisión en tramos y marcha del agua. Unidades SI. ACI 207.4R; Incropera (correlaciones);
 * Peaceman (1978) para el radio equivalente. ARQUITECTURA.md 3.4.
 */
import { CELL_AIR, type PipeCircuit, type PipeSpec, type VoxelGrid } from '../shared/types';

/** Propiedades del agua (ARQUITECTURA 3.4). */
export function waterProps() {
  const rho = 998; // kg/m³
  const cp = 4186; // J/(kg·K)
  const mu = 1.0e-3; // Pa·s
  const k = 0.6; // W/(m·K)
  return { rho, cp, mu, k, Pr: (cp * mu) / k };
}

export type Correlation = 'laminar' | 'gnielinski' | 'dittus-boelter';

export interface PipeHydraulics {
  mdot: number; // kg/s
  Re: number;
  Pr: number;
  Nu: number;
  correlation: Correlation;
  /** Factor de fricción de Darcy (solo Gnielinski), si aplica. */
  f?: number;
  hi: number; // W/(m²K)
  /** Términos de R' en m·K/W. */
  Rterms: { conv: number; wall: number; ground: number };
  Rprime: number; // m·K/W
  /** Radio equivalente de Peaceman, m. */
  rEquiv: number;
  warnings: string[];
}

/**
 * ṁ = ρ_w·Q; Re = 4ṁ/(πD_iμ); Nu según régimen; h_i = Nu·k_w/D_i;
 * R' = 1/(h_i π D_i) + ln(D_o/D_i)/(2π k_p) + ln(r_e/r_o)/(2π k_c), r_e = 0.208·dx.
 */
export function pipeHydraulics(spec: PipeSpec, flowLpm: number, dx: number, kc: number): PipeHydraulics {
  const w = waterProps();
  const Di = spec.innerDiameter;
  const Do = spec.outerDiameter;
  const mdot = (w.rho * flowLpm) / 60000; // kg/s (Q en m³/s)
  const Re = (4 * mdot) / (Math.PI * Di * w.mu);
  let Nu: number;
  let correlation: Correlation;
  let f: number | undefined;
  if (Re < 2300) {
    Nu = 3.66;
    correlation = 'laminar';
  } else if (Re < 10000) {
    f = Math.pow(0.79 * Math.log(Re) - 1.64, -2);
    Nu = ((f / 8) * (Re - 1000) * w.Pr) / (1 + 12.7 * Math.sqrt(f / 8) * (Math.pow(w.Pr, 2 / 3) - 1));
    correlation = 'gnielinski';
  } else {
    Nu = 0.023 * Math.pow(Re, 0.8) * Math.pow(w.Pr, 0.4);
    correlation = 'dittus-boelter';
  }
  const hi = (Nu * w.k) / Di;
  const warnings: string[] = [];
  const rEquiv = 0.208 * dx;
  const ro = Do / 2;
  const conv = 1 / (hi * Math.PI * Di);
  const wall = Math.log(Do / Di) / (2 * Math.PI * spec.pipeConductivity);
  let ground = 0;
  if (rEquiv > ro) ground = Math.log(rEquiv / ro) / (2 * Math.PI * kc);
  else warnings.push(`Radio equivalente r_e = ${rEquiv.toPrecision(3)} m ≤ radio exterior r_o = ${ro.toPrecision(3)} m: el término de resistencia del concreto se omite (malla demasiado fina para la tubería).`);
  return { mdot, Re, Pr: w.Pr, Nu, correlation, f, hi, Rterms: { conv, wall, ground }, Rprime: conv + wall + ground, rEquiv, warnings };
}

/**
 * Red de tramos de tubería. Cada arista de cada circuito se subdivide en tramos de longitud ≤ dx/2;
 * cada tramo se asigna a la celda que contiene su punto medio. Tramos en celdas de aire/fuera de malla: G = 0.
 */
export class PipeNetwork {
  readonly nSeg: number;
  readonly cell: Int32Array;
  readonly len: Float64Array;
  /** G_pipe = ṁ c_w (1 − e^−NTU), W/K (0 en celdas inactivas). */
  readonly G: Float64Array;
  /** e^−NTU (1 en celdas inactivas). */
  readonly E: Float64Array;
  /** Temperatura de entrada y salida del agua por tramo en sentido del flujo, °C. */
  readonly Tin: Float64Array;
  readonly Tout: Float64Array;
  /** circStart[c]..circStart[c+1]: tramos del circuito c en orden geométrico (entrada→salida original). */
  readonly circStart: Int32Array;
  /** Por circuito y vértice: índice global del tramo que comienza en ese vértice (último vértice: último tramo). */
  readonly vertexSeg: Int32Array[];
  readonly nCircuits: number;
  readonly mdot: number;
  readonly cw: number;
  /** Longitud total de tubería, m, y la que queda en celdas activas. */
  readonly totalLength: number;
  readonly insideLength: number;

  constructor(circuits: PipeCircuit[], grid: VoxelGrid, hyd: PipeHydraulics) {
    const w = waterProps();
    this.mdot = hyd.mdot;
    this.cw = w.cp;
    const h = grid.dx / 2;
    let count = 0;
    for (const c of circuits) {
      for (let e = 0; e + 1 < c.points.length; e++) count += Math.max(1, Math.ceil(edgeLen(c.points[e], c.points[e + 1]) / h - 1e-9));
    }
    this.nSeg = count;
    this.cell = new Int32Array(count);
    this.len = new Float64Array(count);
    this.G = new Float64Array(count);
    this.E = new Float64Array(count).fill(1);
    this.Tin = new Float64Array(count);
    this.Tout = new Float64Array(count);
    this.circStart = new Int32Array(circuits.length + 1);
    this.vertexSeg = [];
    this.nCircuits = circuits.length;
    let s = 0;
    let total = 0;
    let inside = 0;
    const { nx, ny, nz, origin, dx, mask } = grid;
    for (let ci = 0; ci < circuits.length; ci++) {
      const pts = circuits[ci].points;
      this.circStart[ci] = s;
      const vs = new Int32Array(pts.length);
      for (let e = 0; e + 1 < pts.length; e++) {
        const p = pts[e];
        const q = pts[e + 1];
        const L = edgeLen(p, q);
        const n = Math.max(1, Math.ceil(L / h - 1e-9));
        vs[e] = s;
        for (let m = 0; m < n; m++, s++) {
          const tm = (m + 0.5) / n;
          const i = Math.floor((p[0] + (q[0] - p[0]) * tm - origin[0]) / dx);
          const j = Math.floor((p[1] + (q[1] - p[1]) * tm - origin[1]) / dx);
          const k = Math.floor((p[2] + (q[2] - p[2]) * tm - origin[2]) / dx);
          const Ls = L / n;
          this.len[s] = Ls;
          total += Ls;
          let idx = -1;
          if (i >= 0 && i < nx && j >= 0 && j < ny && k >= 0 && k < nz) {
            const id = i + nx * (j + ny * k);
            if (mask[id] !== CELL_AIR) idx = id;
          }
          this.cell[s] = idx;
          if (idx >= 0 && hyd.mdot > 0) {
            inside += Ls;
            const ntu = Ls / (hyd.mdot * w.cp * hyd.Rprime);
            this.E[s] = Math.exp(-ntu);
            this.G[s] = hyd.mdot * w.cp * -Math.expm1(-ntu);
          } else if (idx >= 0) inside += Ls;
        }
      }
      vs[pts.length - 1] = Math.max(this.circStart[ci], s - 1);
      this.vertexSeg.push(vs);
    }
    this.circStart[circuits.length] = s;
    this.totalLength = total;
    this.insideLength = inside;
  }

  /** Inicializa todas las temperaturas del agua a T_in. */
  initWater(Tinlet: number): void {
    this.Tin.fill(Tinlet);
    this.Tout.fill(Tinlet);
  }

  /** Fija T_in del primer tramo en sentido de flujo de cada circuito (dato exacto). */
  setInlet(reversed: boolean, Tinlet: number): void {
    for (let c = 0; c < this.nCircuits; c++) {
      const a = this.circStart[c];
      const b = this.circStart[c + 1];
      if (b > a) this.Tin[reversed ? b - 1 : a] = Tinlet;
    }
  }

  /**
   * Marcha el agua: T_out = T_c + (T_in − T_c)·e^−NTU. Devuelve calor removido total Σ ṁ c_w (T_out,circ − T_in) (W)
   * y T de salida promedio de circuitos.
   */
  march(T: Float64Array, reversed: boolean, Tinlet: number): { removedW: number; outletMean: number } {
    let removed = 0;
    let outSum = 0;
    let nc = 0;
    for (let c = 0; c < this.nCircuits; c++) {
      const a = this.circStart[c];
      const b = this.circStart[c + 1];
      if (b <= a) continue;
      let tw = Tinlet;
      if (!reversed) {
        for (let s = a; s < b; s++) tw = this.marchSeg(s, tw, T);
      } else {
        for (let s = b - 1; s >= a; s--) tw = this.marchSeg(s, tw, T);
      }
      removed += this.mdot * this.cw * (tw - Tinlet);
      outSum += tw;
      nc++;
    }
    return { removedW: removed, outletMean: nc > 0 ? outSum / nc : NaN };
  }

  private marchSeg(s: number, tw: number, T: Float64Array): number {
    this.Tin[s] = tw;
    const ci = this.cell[s];
    const out = ci >= 0 ? T[ci] + (tw - T[ci]) * this.E[s] : tw;
    this.Tout[s] = out;
    return out;
  }

  /** Temperatura del agua en cada vértice de cada circuito original (°C, Float32). */
  vertexTemperatures(reversed: boolean): Float32Array[] {
    const res: Float32Array[] = [];
    for (let c = 0; c < this.nCircuits; c++) {
      const vs = this.vertexSeg[c];
      const out = new Float32Array(vs.length);
      const a = this.circStart[c];
      const b = this.circStart[c + 1];
      for (let v = 0; v < vs.length; v++) {
        if (b <= a) {
          out[v] = NaN;
          continue;
        }
        const s = vs[v];
        const isEnd = v === vs.length - 1;
        // Extremo geométrico inicial del tramo = entrada (sentido directo) o salida (invertido).
        const atGeomStart = !isEnd;
        const useIn = reversed ? !atGeomStart : atGeomStart;
        out[v] = useIn ? this.Tin[s] : this.Tout[s];
      }
      res.push(out);
    }
    return res;
  }

  /** Vértices con NaN (enfriamiento inactivo). */
  nanTemperatures(): Float32Array[] {
    return this.vertexSeg.map((v) => new Float32Array(v.length).fill(NaN));
  }
}

function edgeLen(p: readonly number[], q: readonly number[]): number {
  return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
}
