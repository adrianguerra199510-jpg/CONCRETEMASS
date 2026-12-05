/**
 * Solver térmico 3D: volúmenes finitos en malla regular, Euler implícito (θ=1),
 * PCG con precondicionador Jacobi sin matriz (stencil de 7 puntos). ARQUITECTURA.md 3.1–3.4.
 * Ecuación: ρc ∂T/∂t = ∇·(k∇T) + q̇ ; unidades SI (m, s, W, J, °C).
 * Referencias: ACI 207.2R (modelo térmico), Schindler & Folliard (2005) (hidratación), Peaceman (1978) (tubería).
 */
import { CELL_AIR, CELL_CONCRETE, CELL_SOIL, type FaceId, type PourStage, type ProjectInput, type VoxelGrid } from '../shared/types';
import { faceExternalTemperature, faceSolar, faceU, isAirFace } from './boundary';
import { arrheniusFactor, Cc, degreeOfHydration, effectiveAlphaU, Hu } from './hydration';
import type { PipeNetwork } from './pipes';

/** Orden de bits de cara: 0:-x 1:+x 2:-y 3:+y 4:-z 5:+z. */
export const FACE_ORDER: FaceId[] = ['-x', '+x', '-y', '+y', '-z', '+z'];

export interface StepStats {
  /** Energía de hidratación generada en el paso, J. */
  generatedJ: number;
  /** Variación de energía almacenada Σ ρcV (T − T_old), J. */
  storedJ: number;
  /** Pérdida neta por contornos (convección/radiación − sol), J (positiva = sale). */
  boundaryJ: number;
  /** Pérdida por el fondo del suelo (T fija profunda), J. */
  deepJ: number;
  /** Calor transferido al agua según el acoplamiento implícito Σ G(T − T_w,in), J. */
  pipeJ: number;
  /** Energía inicial aportada en el paso por celdas recién colocadas, Σ ρcV·T_colocación, J (0 sin etapas). ARQUITECTURA 3.9. */
  activatedJ: number;
  iterations: number;
  converged: boolean;
}

export class ThermalSolver {
  readonly grid: VoxelGrid;
  readonly n: number;
  /** Temperatura por celda activa, °C (0 en celdas de aire). */
  readonly T: Float64Array;
  /** Edad equivalente, h (solo concreto). */
  readonly te: Float64Array;
  /** Grado de hidratación (solo concreto). */
  readonly alpha: Float64Array;
  /** Capacidad ρcV por celda, J/K. */
  readonly cap: Float64Array;
  /** Celdas activas (suelo + concreto ya colocado). Se reconstruye en cada colocación de etapa. */
  act!: Int32Array;
  /** Celdas de concreto ya colocadas. */
  conc!: Int32Array;
  /** Celdas de concreto con al menos una cara libre en BC 'encofrado' o 'expuesta' (en contacto con el aire). */
  surface!: Int32Array;
  /**
   * Máscara efectiva: como grid.mask pero con las celdas de concreto aún no colocadas como CELL_AIR
   * (element birth, ARQUITECTURA 3.9). Sin etapas coincide con grid.mask.
   */
  readonly emask: Uint8Array;

  private readonly input: ProjectInput;
  private readonly mask: Uint8Array;
  private readonly kcell: Float64Array;
  private readonly gxp: Float64Array;
  private readonly gxm: Float64Array;
  private readonly gyp: Float64Array;
  private readonly gym: Float64Array;
  private readonly gzp: Float64Array;
  private readonly gzm: Float64Array;
  private readonly deepG: Float64Array;
  private deepList!: Int32Array;
  private bcCell!: Int32Array;
  private bcBits!: Uint8Array;
  private gB!: Float64Array;
  /** Σ (G·T_ext + q_sol·A) por celda de contorno, W. */
  private qB!: Float64Array;
  private readonly stageTime: number[];
  private readonly stageCells: Int32Array[];
  private readonly stageDone: Uint8Array;
  private readonly stagePlaceT: number[];
  private readonly diagBase: Float64Array;
  private readonly dg: Float64Array;
  private readonly rhs: Float64Array;
  private readonly rhsBase: Float64Array;
  private readonly gen: Float64Array;
  private readonly Told: Float64Array;
  private readonly teTmp: Float64Array;
  private readonly alphaTmp: Float64Array;
  private readonly r: Float64Array;
  private readonly z: Float64Array;
  private readonly q: Float64Array;
  private readonly pp: Float64Array;
  private readonly off: number;
  private dtCached = -1;
  private dirty = false;
  private readonly HuCc: number;
  private readonly au: number;
  maxIter = 1000;
  tol = 1e-8;
  /** Máx. iteraciones usadas en el último paso (diagnóstico). */
  lastIterations = 0;
  nonConverged = 0;
  /** Energía inicial Σ ρcV·T_colocación de las etapas activadas en t = 0 (constructor), J. */
  initialActivatedJ = 0;

  /** Sin `stages` (o sin grid.stageOf) todo el concreto se coloca en t = 0 a input.placementTemperature. */
  constructor(input: ProjectInput, grid: VoxelGrid, stages?: PourStage[]) {
    this.input = input;
    this.mask = grid.mask;
    this.grid = grid;
    const { nx, ny, nz, dx, mask } = grid;
    const n = nx * ny * nz;
    this.n = n;
    const nxy = nx * ny;
    this.off = nxy;
    const mk = () => new Float64Array(n);
    this.T = mk(); this.te = mk(); this.alpha = mk(); this.cap = mk(); this.kcell = mk();
    this.gxp = mk(); this.gxm = mk(); this.gyp = mk(); this.gym = mk(); this.gzp = mk(); this.gzm = mk();
    this.deepG = mk(); this.diagBase = mk(); this.dg = mk(); this.rhs = mk(); this.rhsBase = mk(); this.gen = mk();
    this.Told = mk(); this.teTmp = mk(); this.alphaTmp = mk(); this.r = mk(); this.z = mk(); this.q = mk();
    this.pp = new Float64Array(n + 2 * nxy);
    const mix = input.mix;
    const soil = input.soil;
    const V = dx * dx * dx;
    this.emask = new Uint8Array(n);
    const stageLists: number[][] = [];
    const useStages = !!stages && stages.length > 0 && !!grid.stageOf;
    if (useStages) {
      this.stageTime = stages!.map((s) => s.placementTimeH);
      this.stagePlaceT = stages!.map((s) => s.placementTemperature);
      for (let s = 0; s < stages!.length; s++) stageLists.push([]);
    } else {
      // Sin etapas: todo el concreto se coloca en t = 0 a input.placementTemperature (comportamiento anterior).
      this.stageTime = [0];
      this.stagePlaceT = [input.placementTemperature];
      stageLists.push([]);
    }
    for (let c = 0; c < n; c++) {
      const m = mask[c];
      if (m === CELL_AIR) continue;
      if (m === CELL_CONCRETE) {
        this.kcell[c] = mix.conductivity;
        this.cap[c] = mix.density * mix.specificHeat * V;
        let s = 0;
        if (useStages) {
          s = grid.stageOf![c];
          if (s >= stageLists.length) s = 0;
        }
        stageLists[s].push(c);
        this.T[c] = this.stagePlaceT[s];
      } else {
        this.emask[c] = CELL_SOIL;
        this.kcell[c] = soil.conductivity;
        this.cap[c] = soil.density * soil.specificHeat * V;
        this.T[c] = soil.deepTemperature;
      }
    }
    this.stageCells = stageLists.map((l) => Int32Array.from(l));
    this.stageDone = new Uint8Array(stageLists.length);
    this.HuCc = Hu(mix) * Cc(mix);
    this.au = effectiveAlphaU(mix);
    this.initialActivatedJ = this.activateDue(0);
    this.rebuild();
  }

  /**
   * Element birth (ARQUITECTURA 3.9): activa las etapas con placementTimeH ≤ tNew. Las celdas pasan a T = T_colocación,
   * t_e = 0, α = 0. Devuelve la energía inicial aportada Σ ρcV·T_colocación, J, y marca `needsRebuild`.
   */
  private activateDue(tNew: number): number {
    let J = 0;
    for (let s = 0; s < this.stageCells.length; s++) {
      if (this.stageDone[s] || this.stageTime[s] > tNew + 1e-9) continue;
      this.stageDone[s] = 1;
      this.dirty = true;
      const cells = this.stageCells[s];
      for (let a = 0; a < cells.length; a++) {
        const c = cells[a];
        this.emask[c] = CELL_CONCRETE;
        this.T[c] = this.stagePlaceT[s];
        this.te[c] = 0;
        this.alpha[c] = 0;
        J += this.cap[c] * this.stagePlaceT[s];
      }
    }
    return J;
  }

  /** true si la etapa s ya fue colocada. */
  isStageActive(s: number): boolean {
    return !!this.stageDone[s];
  }

  /** Reconstruye conductancias entre celdas activas, contornos dinámicos y listas de celdas (usa emask). */
  private rebuild(): void {
    const { nx, ny, nz, dx } = this.grid;
    const mask = this.emask;
    const n = this.n;
    const nxy = nx * ny;
    for (const g of [this.gxp, this.gxm, this.gyp, this.gym, this.gzp, this.gzm, this.deepG]) g.fill(0);
    const act: number[] = [];
    const conc: number[] = [];
    for (let c = 0; c < n; c++) {
      const m = mask[c];
      if (m === CELL_AIR) continue;
      act.push(c);
      if (m === CELL_CONCRETE) conc.push(c);
    }
    this.act = Int32Array.from(act);
    this.conc = Int32Array.from(conc);

    // Conductancias entre celdas activas: G = A·k_h/dx = dx·k_h, k_h = 2k1k2/(k1+k2).
    const link = (a: number, b: number, gp: Float64Array, gm: Float64Array) => {
      if (mask[b] === CELL_AIR) return;
      const k1 = this.kcell[a];
      const k2 = this.kcell[b];
      const G = dx * ((2 * k1 * k2) / (k1 + k2));
      gp[a] = G;
      gm[b] = G;
    };
    const bcCell: number[] = [];
    const bcBits: number[] = [];
    const deep: number[] = [];
    const surf: number[] = [];
    const faceAmbient = FACE_ORDER.map((f) => {
      const b = this.input.faces.find((x) => x.face === f);
      return !!b && isAirFace(b);
    });
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const c = i + nx * (j + ny * k);
          if (mask[c] === CELL_AIR) continue;
          if (i + 1 < nx) link(c, c + 1, this.gxp, this.gxm);
          if (j + 1 < ny) link(c, c + nx, this.gyp, this.gym);
          if (k + 1 < nz) link(c, c + nxy, this.gzp, this.gzm);
          const isSoil = mask[c] === CELL_SOIL;
          let bits = 0;
          // Caras que tocan aire, el borde de la malla o concreto aún no colocado (contorno dinámico).
          const free = [
            i === 0 || mask[c - 1] === CELL_AIR,
            i === nx - 1 || mask[c + 1] === CELL_AIR,
            j === 0 || mask[c - nx] === CELL_AIR,
            j === ny - 1 || mask[c + nx] === CELL_AIR,
            k === 0 || mask[c - nxy] === CELL_AIR,
            k === nz - 1 || mask[c + nxy] === CELL_AIR,
          ];
          for (let d = 0; d < 6; d++) {
            if (!free[d]) continue;
            if (!isSoil) bits |= 1 << d;
            else if (d === 5) bits |= 1 << d; // tapa del suelo usa BC '+z'
            else if (d === 4) {
              // Fondo del dominio de suelo: T fija profunda, G = A·k/(dx/2) = 2·dx·k.
              this.deepG[c] = 2 * dx * this.kcell[c];
            }
            // laterales del suelo: adiabáticas
          }
          if (this.deepG[c] > 0) deep.push(c);
          if (bits) {
            bcCell.push(c);
            bcBits.push(bits);
            if (!isSoil) {
              for (let d = 0; d < 6; d++) if (bits & (1 << d) && faceAmbient[d]) { surf.push(c); break; }
            }
          }
        }
      }
    }
    this.bcCell = Int32Array.from(bcCell);
    this.bcBits = Uint8Array.from(bcBits);
    this.deepList = Int32Array.from(deep);
    this.surface = Int32Array.from(surf);
    this.gB = new Float64Array(bcCell.length);
    this.qB = new Float64Array(bcCell.length);
    this.dtCached = -1;
    this.dirty = false;
  }

  private prepare(dt: number): void {
    for (let a = 0; a < this.act.length; a++) {
      const c = this.act[a];
      this.diagBase[c] = this.cap[c] / dt + this.gxp[c] + this.gxm[c] + this.gyp[c] + this.gym[c] + this.gzp[c] + this.gzm[c] + this.deepG[c];
    }
    this.dtCached = dt;
  }

  /** Avanza un paso implícito [tH0, tH0+dtH]. net = red de tuberías activa (o null/undefined). */
  step(tH0: number, dtH: number, netIn?: PipeNetwork | PipeNetwork[] | null): StepStats {
    const dt = dtH * 3600;
    const tNew = tH0 + dtH;
    const nets: PipeNetwork[] = !netIn ? [] : Array.isArray(netIn) ? netIn : [netIn];
    // Element birth: las etapas con placementTimeH ≤ t_new se activan al inicio del paso (ARQUITECTURA 3.9).
    const activatedJ = this.activateDue(tNew);
    if (this.dirty) this.rebuild();
    const { climate, faces, soil } = this.input;
    const A = this.grid.dx * this.grid.dx;
    const V = A * this.grid.dx;
    if (dt !== this.dtCached) this.prepare(dt);
    const act = this.act;
    const T = this.T;

    // Contornos en t_new (Euler implícito). ARQUITECTURA 3.3b.
    const dxc = this.grid.dx;
    const U = [0, 0, 0, 0, 0, 0]; // concreto, W/(m²K)
    const Us = [0, 0, 0, 0, 0, 0]; // suelo (solo la cara +z se usa)
    const Te = [0, 0, 0, 0, 0, 0]; // T externa por cara, °C
    const qs = [0, 0, 0, 0, 0, 0]; // sol, W/m²
    const kC = this.input.mix.conductivity;
    for (let d = 0; d < 6; d++) {
      const bc = faces.find((b) => b.face === FACE_ORDER[d]);
      if (!bc) continue;
      // G_bc = A·U, U = 1/(dx/(2k) + R + 1/h) o con contacto L/k; k de la celda (concreto o suelo).
      U[d] = faceU(bc, climate.wind, tNew, kC, dxc, kC, soil.conductivity);
      Us[d] = faceU(bc, climate.wind, tNew, soil.conductivity, dxc, kC, soil.conductivity);
      Te[d] = U[d] > 0 || Us[d] > 0 ? faceExternalTemperature(bc, tNew, climate) : 0;
      qs[d] = faceSolar(bc, tNew, climate);
    }

    for (let a = 0; a < act.length; a++) {
      const c = act[a];
      this.dg[c] = this.diagBase[c];
      this.rhsBase[c] = (this.cap[c] / dt) * T[c];
      this.Told[c] = T[c];
    }
    for (let b = 0; b < this.bcCell.length; b++) {
      const c = this.bcCell[b];
      const bits = this.bcBits[b];
      let g = 0;
      let qa = 0;
      const Uc = this.mask[c] === CELL_SOIL ? Us : U;
      for (let d = 0; d < 6; d++) {
        if (bits & (1 << d)) {
          g += A * Uc[d];
          qa += A * Uc[d] * Te[d] + A * qs[d];
        }
      }
      this.gB[b] = g;
      this.qB[b] = qa;
      this.dg[c] += g;
      this.rhsBase[c] += qa;
    }
    for (let b = 0; b < this.deepList.length; b++) {
      const c = this.deepList[b];
      this.rhsBase[c] += this.deepG[c] * soil.deepTemperature;
    }
    for (const net of nets) {
      for (let s = 0; s < net.nSeg; s++) {
        const c = net.cell[s];
        if (c < 0 || net.G[s] === 0 || this.emask[c] === CELL_AIR) continue;
        this.dg[c] += net.G[s];
        this.rhsBase[c] += net.G[s] * net.Tin[s];
      }
    }

    // Dos resoluciones: Picard (fuente evaluada con T_old y luego con (T_old+T_new)/2).
    const hasHyd = this.HuCc > 0 && this.conc.length > 0;
    let iters = 0;
    let conv = true;
    for (let pass = 0; pass < (hasHyd ? 2 : 1); pass++) {
      if (hasHyd) this.computeGeneration(dtH, dt);
      for (let a = 0; a < act.length; a++) {
        const c = act[a];
        this.rhs[c] = this.rhsBase[c];
      }
      if (hasHyd) {
        for (let a = 0; a < this.conc.length; a++) {
          const c = this.conc[a];
          this.rhs[c] += this.gen[c] * V;
        }
      }
      const it = this.pcg();
      iters += Math.abs(it);
      if (it < 0) conv = false;
    }
    this.lastIterations = iters;
    if (!conv) this.nonConverged++;

    // Confirmar hidratación del paso (consistente con la última fuente).
    let generatedJ = 0;
    if (hasHyd) {
      for (let a = 0; a < this.conc.length; a++) {
        const c = this.conc[a];
        generatedJ += this.HuCc * (this.alphaTmp[c] - this.alpha[c]) * V;
        this.te[c] = this.teTmp[c];
        this.alpha[c] = this.alphaTmp[c];
      }
    }

    let storedJ = 0;
    for (let a = 0; a < act.length; a++) {
      const c = act[a];
      storedJ += this.cap[c] * (T[c] - this.Told[c]);
    }
    let boundaryJ = 0;
    for (let b = 0; b < this.bcCell.length; b++) {
      boundaryJ += (this.gB[b] * T[this.bcCell[b]] - this.qB[b]) * dt;
    }
    let deepJ = 0;
    for (let b = 0; b < this.deepList.length; b++) {
      const c = this.deepList[b];
      deepJ += this.deepG[c] * (T[c] - soil.deepTemperature) * dt;
    }
    let pipeJ = 0;
    for (const net of nets) {
      for (let s = 0; s < net.nSeg; s++) {
        const c = net.cell[s];
        if (c >= 0 && this.emask[c] !== CELL_AIR) pipeJ += net.G[s] * (T[c] - net.Tin[s]) * dt;
      }
    }
    return { generatedJ, storedJ, boundaryJ, deepJ, pipeJ, activatedJ, iterations: iters, converged: conv };
  }

  /** q̇ = H_u·C_c·[α(t_e,new) − α(t_e,old)]/Δt (W/m³), con T_avg = (T_old+T_new)/2 y Arrhenius. */
  private computeGeneration(dtH: number, dt: number): void {
    const mix = this.input.mix;
    for (let a = 0; a < this.conc.length; a++) {
      const c = this.conc[a];
      const Tavg = 0.5 * (this.Told[c] + this.T[c]);
      const teN = this.te[c] + arrheniusFactor(Tavg, mix.Ea) * dtH;
      const aN = degreeOfHydration(teN, mix.tau, mix.beta, this.au);
      this.teTmp[c] = teN;
      this.alphaTmp[c] = aN;
      this.gen[c] = (this.HuCc * (aN - this.alpha[c])) / dt;
    }
  }

  private matvec(src: Float64Array, dst: Float64Array): void {
    const { act, dg, gxp, gxm, gyp, gym, gzp, gzm, off } = this;
    const nx = this.grid.nx;
    const nxy = off;
    for (let a = 0; a < act.length; a++) {
      const c = act[a];
      const o = off + c;
      dst[c] =
        dg[c] * src[o] - gxp[c] * src[o + 1] - gxm[c] * src[o - 1] - gyp[c] * src[o + nx] - gym[c] * src[o - nx] - gzp[c] * src[o + nxy] - gzm[c] * src[o - nxy];
    }
  }

  /** PCG-Jacobi sin asignaciones. Devuelve nº de iteraciones (negativo si no convergió). */
  private pcg(): number {
    const { act, dg, rhs, T, r, z, q, pp, off } = this;
    let bn = 0;
    for (let a = 0; a < act.length; a++) {
      const c = act[a];
      pp[off + c] = T[c];
      bn += rhs[c] * rhs[c];
    }
    bn = Math.sqrt(bn);
    this.matvec(pp, q);
    let rz = 0;
    let rn = 0;
    for (let a = 0; a < act.length; a++) {
      const c = act[a];
      const res = rhs[c] - q[c];
      r[c] = res;
      rn += res * res;
      z[c] = res / dg[c];
      rz += res * z[c];
      pp[off + c] = z[c];
    }
    const target = this.tol * bn;
    if (Math.sqrt(rn) <= target) return 0;
    for (let it = 1; it <= this.maxIter; it++) {
      this.matvec(pp, q);
      let pq = 0;
      for (let a = 0; a < act.length; a++) {
        const c = act[a];
        pq += pp[off + c] * q[c];
      }
      const al = rz / pq;
      rn = 0;
      let rzN = 0;
      for (let a = 0; a < act.length; a++) {
        const c = act[a];
        T[c] += al * pp[off + c];
        const res = r[c] - al * q[c];
        r[c] = res;
        rn += res * res;
        z[c] = res / dg[c];
        rzN += res * z[c];
      }
      if (Math.sqrt(rn) <= target) return it;
      const be = rzN / rz;
      rz = rzN;
      for (let a = 0; a < act.length; a++) {
        const c = act[a];
        pp[off + c] = z[c] + be * pp[off + c];
      }
    }
    return -this.maxIter;
  }
}
