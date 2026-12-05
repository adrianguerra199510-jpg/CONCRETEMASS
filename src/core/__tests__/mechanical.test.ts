import { describe, expect, it } from 'vitest';
import {
  betaBs, betaRH, concreteProps, crackProbability, defaultStressSettings, epsCbs0, epsCds0, MechanicalSolver, principalMax, psiJci,
  type ThermalState,
} from '../mechanical';
import {
  asProvided, crackWidthWk, estimateAsMin, estimateCrackWidth, evaluateZone, hcEff, kSize, rhoPEff, srMax, type ZoneCandidate,
} from '../crackWidth';
import { runScenario } from '../analysis';
import { voxelize } from '../voxelize';
import { assignStages } from '../stages';
import { makeBox } from '../box';
import { CELL_CONCRETE, type CrackWidthSettings, type FaceKind } from '../../shared/types';
import { makeFaces, makeGrid, makeInput, makeMix, makeStress } from './helpers';

const TE_28D = 28 * 24; // h

function state(nx: number, ny: number, nz: number, T: (i: number, j: number, k: number) => number, te = TE_28D): ThermalState {
  const n = nx * ny * nz;
  const st: ThermalState = { T: new Float64Array(n), te: new Float64Array(n).fill(te), alpha: new Float64Array(n).fill(0.5), emask: new Uint8Array(n).fill(CELL_CONCRETE) };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) st.T[i + nx * (j + ny * k)] = T(i, j, k);
  return st;
}

function allFaces(kind: FaceKind) {
  return makeFaces({ '-x': kind, '+x': kind, '-y': kind, '+y': kind, '-z': kind, '+z': kind });
}

/** Activa los elementos (paso 0 con T0) y aplica el paso con la nueva T. */
function run2(solver: MechanicalSolver, nx: number, ny: number, nz: number, T0: (i: number, j: number, k: number) => number, T1: (i: number, j: number, k: number) => number, te1 = TE_28D, te0 = TE_28D) {
  solver.step(state(nx, ny, nz, T0, te0), 0);
  return solver.step(state(nx, ny, nz, T1, te1), 3);
}

const mix = makeMix({ fc28: 30, alphaThermal: 10e-6 });

describe('solver mecánico: verificación contra soluciones analíticas', () => {
  const S = makeStress();
  const cp = concreteProps(28, mix, S);
  const Ea = cp.Eef * mix.alphaThermal; // MPa/K
  const dT = 20;

  it('bloque libre con ΔT uniforme: σ ≈ 0', () => {
    const g = makeGrid(4, 4, 4, 0.5);
    const solver = new MechanicalSolver(makeInput({ mix, faces: allFaces('adiabatica') }), g, S);
    run2(solver, 4, 4, 4, () => 20, () => 20 + dT);
    expect(solver.restraint.minimal321).toBe(true);
    let m = 0;
    for (let i = 0; i < solver.sigma.length; i++) m = Math.max(m, Math.abs(solver.sigma[i]));
    expect(m).toBeLessThan(1e-3 * Ea * dT);
  });

  it('bloque empotrado: σ hidrostático = −E·α·ΔT/(1−2ν) ±2 %', () => {
    const g = makeGrid(4, 4, 4, 0.5);
    const solver = new MechanicalSolver(makeInput({ mix, faces: allFaces('concretoExistente') }), g, S);
    run2(solver, 4, 4, 4, () => 20, () => 20 + dT);
    const exp = -(Ea * dT) / (1 - 2 * S.poissonConcrete);
    for (let e = 0; e < solver.neFull; e++) {
      for (let c = 0; c < 3; c++) expect(Math.abs(solver.sigma[6 * e + c] / exp - 1)).toBeLessThan(0.02);
      expect(Math.abs(solver.sigma1[e] / exp - 1)).toBeLessThan(0.02);
    }
  });

  it('barra 1D con extremos empotrados y laterales libres: σ_xx = −E·α·ΔT ±2 %', () => {
    const g = makeGrid(8, 1, 1, 0.5);
    const fixNode = (i: number, j: number, k: number) => (i === 0 || i === 8 ? 1 : 0) | (i === 0 && j === 0 && k === 0 ? 6 : 0) | (i === 0 && j === 1 && k === 0 ? 4 : 0);
    const solver = new MechanicalSolver(makeInput({ mix, faces: allFaces('adiabatica') }), g, S, { fixNode });
    run2(solver, 8, 1, 1, () => 20, () => 20 + dT);
    for (let e = 0; e < solver.neFull; e++) {
      expect(Math.abs(solver.sigma[6 * e] / (-Ea * dT) - 1)).toBeLessThan(0.02);
      expect(Math.abs(solver.sigma[6 * e + 1])).toBeLessThan(0.02 * Ea * dT);
    }
  });

  it('placa libre con gradiente lineal: σ ≈ 0 (±5 % de E·α·ΔT)', () => {
    const nz = 16;
    const g = makeGrid(6, 6, nz, 0.25);
    const solver = new MechanicalSolver(makeInput({ mix, faces: allFaces('adiabatica') }), g, S);
    const grad = (_i: number, _j: number, k: number) => 20 + (dT * (k + 0.5)) / nz;
    run2(solver, 6, 6, nz, () => 20, grad);
    let m = 0;
    for (let i = 0; i < solver.sigma.length; i++) m = Math.max(m, Math.abs(solver.sigma[i]));
    expect(m).toBeLessThan(0.05 * Ea * dT);
  });

  it('simetría del campo en una caja simétrica', () => {
    const n = 6, nz = 4;
    const g = makeGrid(n, n, nz, 0.5);
    const faces = makeFaces({ '-z': 'concretoExistente' });
    const solver = new MechanicalSolver(makeInput({ mix, faces }), g, S);
    const T1 = (i: number, j: number, k: number) => 20 + dT * Math.exp(-(((i + 0.5 - n / 2) ** 2 + (j + 0.5 - n / 2) ** 2) / 4)) * (1 - 0.1 * k);
    run2(solver, n, n, nz, () => 20, T1);
    let mx = 0;
    for (let e = 0; e < solver.neFull; e++) mx = Math.max(mx, Math.abs(solver.sigma1[e]));
    expect(mx).toBeGreaterThan(0.1);
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const a = solver.sigma1[i + n * (j + n * k)];
          expect(Math.abs(a - solver.sigma1[n - 1 - i + n * (j + n * k)])).toBeLessThan(1e-3 * mx);
          expect(Math.abs(a - solver.sigma1[i + n * (n - 1 - j + n * k)])).toBeLessThan(1e-3 * mx);
        }
  });

  it('principalMax: tensor diagonal y con cortante', () => {
    expect(principalMax(3, 1, -2, 0, 0, 0)).toBeCloseTo(3, 12);
    expect(principalMax(0, 0, 0, 0, 0, 2)).toBeCloseTo(2, 12);
    expect(principalMax(-5, -5, -5, 0, 0, 0)).toBeCloseTo(-5, 12);
  });
});

describe('ψ(t) JCI y probabilidad de fisuración', () => {
  const s = defaultStressSettings();
  it('ψ: constante, lineal y constante', () => {
    expect(psiJci(1, s)).toBeCloseTo(0.42, 12);
    expect(psiJci(3, s)).toBeCloseTo(0.42, 12);
    expect(psiJci(4, s)).toBeCloseTo(0.535, 12);
    expect(psiJci(5, s)).toBeCloseTo(0.65, 12);
    expect(psiJci(20, s)).toBeCloseTo(0.65, 12);
  });
  it('P(I_cr) = 1 − exp[−(I_cr/0.92)^(−4.29)]', () => {
    const exp1 = 1 - Math.exp(-Math.pow(1 / 0.92, -4.29));
    expect(crackProbability(1.0)).toBeCloseTo(exp1, 12);
    expect(crackProbability(1.0)).toBeCloseTo(0.503, 2);
    expect(crackProbability(1.45)).toBeCloseTo(0.132, 2);
    expect(crackProbability(99)).toBeLessThan(1e-6);
    expect(crackProbability(0)).toBe(1);
  });
});

describe('retracción (fib MC2010)', () => {
  const s = { ...defaultStressSettings(), cementClass: '32.5R_42.5N' as const };
  const m38 = makeMix({ fc28: 30 }); // f_cm = 38 MPa
  it('ε_cbs0 y ε_cds0 para f_cm = 38 MPa, clase 42.5N, contra el cálculo a mano', () => {
    // ε_cbs0 = −700·(3.8/9.8)^2.5 = −65.54 µε ; ε_cds0 = (220+110·4)·exp(−0.012·38) = 418.4 µε
    expect(epsCbs0(m38, s) * 1e6).toBeCloseTo(-65.54, 1);
    expect(epsCds0(m38, s) * 1e6).toBeCloseTo(418.4, 0);
    expect(betaBs(4)).toBeCloseTo(1 - Math.exp(-0.4), 12);
    expect(betaRH(m38, { ...s, relativeHumidity: 60 })).toBeCloseTo(-1.55 * (1 - 0.216) * Math.pow(35 / 38, 0.1), 10);
    expect(betaRH(m38, { ...s, relativeHumidity: 99.5 })).toBe(0.25);
  });

  const S0 = makeStress();
  const Sa = makeStress({ includeAutogenous: true });
  const te0 = 100, te1 = 200; // h

  it('bloque libre con solo retracción autógena uniforme: σ ≈ 0', () => {
    const g = makeGrid(4, 4, 4, 0.5);
    const solver = new MechanicalSolver(makeInput({ mix: m38, faces: allFaces('adiabatica') }), g, Sa);
    run2(solver, 4, 4, 4, () => 20, () => 20, te1, te0);
    const cp = concreteProps(te1 / 24, m38, Sa);
    let mx = 0;
    for (let i = 0; i < solver.sigma.length; i++) mx = Math.max(mx, Math.abs(solver.sigma[i]));
    expect(mx).toBeLessThan(1e-3 * cp.Eef * Math.abs(epsCbs0(m38, Sa)));
    expect(solver.epsAs[0]).toBeLessThan(0); // acortamiento
  });

  it('barra empotrada con solo retracción autógena: σ_xx = −E_ef·Δε_as (tracción), un paso', () => {
    const g = makeGrid(8, 1, 1, 0.5);
    const fixNode = (i: number, j: number, k: number) => (i === 0 || i === 8 ? 1 : 0) | (i === 0 && j === 0 && k === 0 ? 6 : 0) | (i === 0 && j === 1 && k === 0 ? 4 : 0);
    const solver = new MechanicalSolver(makeInput({ mix: m38, faces: allFaces('adiabatica') }), g, Sa, { fixNode });
    run2(solver, 8, 1, 1, () => 20, () => 20, te1, te0);
    const cp = concreteProps(te1 / 24, m38, Sa);
    const dEps = epsCbs0(m38, Sa) * (betaBs(te1 / 24) - betaBs(te0 / 24));
    const exp = -cp.Eef * dEps;
    expect(exp).toBeGreaterThan(0);
    for (let e = 0; e < solver.neFull; e++) expect(Math.abs(solver.sigma[6 * e] / exp - 1)).toBeLessThan(0.02);
  });

  it('con includeAutogenous e includeDrying en false no hay deformación de retracción', () => {
    const g = makeGrid(4, 4, 4, 0.5);
    const solver = new MechanicalSolver(makeInput({ mix: m38, faces: allFaces('expuesta') }), g, S0);
    run2(solver, 4, 4, 4, () => 20, () => 20, te1, te0);
    for (let e = 0; e < solver.neFull; e++) {
      expect(solver.epsAs[e]).toBe(0);
      expect(solver.epsDs[e]).toBe(0);
    }
  });

  it('secado: solo elementos con cara libre expuesta secan', () => {
    const g = makeGrid(4, 4, 4, 0.5);
    const Sd = makeStress({ includeDrying: true });
    const solver = new MechanicalSolver(makeInput({ mix: m38, faces: makeFaces({ '+z': 'expuesta' }) }), g, Sd);
    solver.step(state(4, 4, 4, () => 20, 200), 100);
    solver.step(state(4, 4, 4, () => 20, 300), 400);
    const top = 1 + 4 * (1 + 4 * 3);
    const mid = 1 + 4 * (1 + 4 * 1);
    expect(solver.epsDs[top]).toBeLessThan(0);
    expect(solver.epsDs[mid]).toBe(0);
  });
});

describe('ancho de fisura (CIRIA C660 + EN 1992-1-1 §7.3)', () => {
  const cw: CrackWidthSettings = { enabled: true, reinforced: true, barDiameter: 16, barSpacing: 150, cover: 50, steelE: 200, fyk: 420, k1: 0.8, wLimit: 0.3 };
  const cand = (icr: number): ZoneCandidate => ({
    zone: 'critico', label: 'Punto crítico', minCrackIndex: icr, sigma1: 1.5, timeH: 48, position: [0, 0, 0], ft: 1.0, E: 1e4, Eef: 1e4,
  });
  it('s_r,max y w_k con φ = 16, s = 150, c = 50, ε_cr = 100 µε (cálculo a mano)', () => {
    const As = (Math.PI * 256 / 4) * (1000 / 150); // 1340.4 mm²/m
    const hc = 2.5 * (50 + 8); // 145 mm
    const rho = As / (1000 * hc);
    const sr = 3.4 * 50 + (0.425 * 0.8 * 16) / rho; // ≈ 758.5 mm
    expect(asProvided(cw)).toBeCloseTo(As, 6);
    expect(hcEff(cw, 2500)).toBeCloseTo(145, 9);
    expect(rhoPEff(cw, 2500)).toBeCloseTo(rho, 12);
    expect(srMax(cw, 2500)).toBeCloseTo(sr, 6);
    expect(sr).toBeCloseTo(758.5, 0);
    expect(crackWidthWk(sr, 100)).toBeCloseTo(0.07585, 4);
    // Zona: ε_ctu = 100 µε, ε_r = 150 µε → ε_cr = 150 − 50 = 100 µε
    const z = evaluateZone(cand(0.667), cw, 2500);
    expect(z.epsR).toBeCloseTo(150, 6);
    expect(z.epsCtu).toBeCloseTo(100, 6);
    expect(z.epsCr).toBeCloseTo(100, 6);
    expect(z.wk).toBeCloseTo(0.07585, 4);
    expect(z.pass).toBe(true);
  });
  it('A_s,min con h = 2500 mm (k = 0.65)', () => {
    expect(kSize(250)).toBe(1);
    expect(kSize(800)).toBe(0.65);
    expect(kSize(550)).toBeCloseTo(0.825, 12);
    const am = estimateAsMin(cw, 2500, 1.7);
    expect(am.hcEff).toBeCloseTo(145, 9);
    expect(am.k).toBe(0.65);
    expect(am.AsMin).toBeCloseTo((0.65 * 1.7 * 1000 * 145) / 420, 6); // 381.5 mm²/m
    expect(am.pass).toBe(true);
    const thin = estimateAsMin({ ...cw, barSpacing: 600 }, 2500, 1.7);
    expect(thin.pass).toBe(false);
  });
  it('zona no fisurada: w_k = 0; sin armadura y fisurado: NaN y no cumple', () => {
    const z0 = evaluateZone(cand(1.2), cw, 2500);
    expect(z0.cracked).toBe(false);
    expect(z0.epsCr).toBe(0);
    expect(z0.wk).toBe(0);
    const un = { ...cw, reinforced: false };
    const z1 = evaluateZone(cand(0.8), un, 2500);
    expect(Number.isNaN(z1.wk)).toBe(true);
    expect(z1.pass).toBe(false);
    const r = estimateCrackWidth([cand(0.8)], un, 2500, 1.7);
    expect(r.asMin.pass).toBe(false);
    expect(r.notes[0]).toMatch(/sin armadura superficial/);
    expect(evaluateZone(cand(1.2), un, 2500).pass).toBe(true);
  });
});

describe('integración: zapata pequeña con hidratación y suelo', () => {
  const mk = (stress: ReturnType<typeof makeStress> | undefined) => {
    const body = makeBox('z', [3, 3, 2]);
    const faces = makeFaces({
      '-x': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 },
      '+x': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 },
      '-y': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 },
      '+y': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 },
      '+z': 'expuesta',
      '-z': 'suelo',
    });
    return makeInput({
      bodies: [body],
      mix: makeMix({ cement: 400, slag: 0, flyAsh: 0, water: 180, autoAlphaU: true, fc28: 28, tau: 13.4, beta: 0.84, Ea: 41000 }),
      soil: { enabled: true, depth: 1, density: 1800, specificHeat: 1000, conductivity: 1.5, deepTemperature: 22 },
      climate: { ambientMean: 22, ambientAmplitude: 0, wind: 2, solarPeak: 0, solarAbsorptivity: 0.65, placementHour: 8 },
      faces,
      settings: { durationH: 144, dtH: 1, dx: 0.5, snapshotEveryH: 6 },
      stress,
    });
  };
  const build = (input: ReturnType<typeof mk>) => {
    const grid = voxelize(input.bodies, input.settings.dx, input.soil);
    assignStages(grid, input.bodies, input);
    return grid;
  };

  const withStress = mk(makeStress({ everyH: 3, includeAutogenous: true, includeDrying: true }));
  const g1 = build(withStress);
  const r1 = runScenario(withStress, g1, [], 'sinEnfriamiento');

  it('tracción en la superficie durante el enfriamiento, compresión en el núcleo, I_cr FEM finito', () => {
    const s = r1.stress!;
    expect(s).toBeDefined();
    const eg = s.elementGrid;
    const idx = (i: number, j: number, k: number) => i + eg.nx * (j + eg.ny * k);
    const elAt = (x: number, y: number, z: number) =>
      idx(Math.floor((x - eg.origin[0]) / eg.size), Math.floor((y - eg.origin[1]) / eg.size), Math.floor((z - eg.origin[2]) / eg.size));
    const core = elAt(1.5, 1.5, 1.0);
    const surf = elAt(0.25, 1.5, 1.0);
    let coreMin = Infinity, surfMax = -Infinity;
    for (const sn of s.snapshots) {
      if (sn.timeH < 6) continue;
      coreMin = Math.min(coreMin, sn.sigma1[core]);
      surfMax = Math.max(surfMax, sn.sigma1[surf]);
    }
    expect(coreMin).toBeLessThan(-0.2); // compresión del núcleo durante el calentamiento
    expect(surfMax).toBeGreaterThan(0.2); // tracción en superficie al enfriarse
    expect(Number.isFinite(s.critical.crackIndex)).toBe(true);
    expect(s.critical.crackIndex).toBeLessThan(99);
    expect(s.critical.timeH).toBeGreaterThan(12);
    expect(s.critical.sigma1).toBeGreaterThan(0);
    expect(s.critical.zone).toBe('superficie');
    expect(s.critical.probability).toBeGreaterThan(0);
    expect(s.snapshots.length).toBe(r1.snapshots.length);
    expect(s.snapshots.every((sn, i) => sn.timeH === r1.snapshots[i].timeH)).toBe(true);
    expect(s.minCrackIndexField.length).toBe(eg.nx * eg.ny * eg.nz);
    expect(s.riskVolumeFraction).toBeGreaterThanOrEqual(0);
    expect(s.shrinkageSummary.autogenousFinal).toBeLessThan(0);
    expect(s.solverStats.avgIterations).toBeGreaterThan(0);
  });

  it('checks, ancho de fisura y calcLog', () => {
    const ids = r1.checks.map((c) => c.id);
    expect(ids).toContain('crackIndexFEM');
    expect(ids).toContain('crackWidth');
    expect(r1.checks.find((c) => c.id === 'crackIndex')!.label).toMatch(/Estimación simplificada \(ACI 207\.2R\)/);
    const secs = new Set(r1.calcLog.map((e) => e.section));
    for (const sec of ['Esfuerzos', 'Retracción', 'Ancho de fisura']) expect(secs.has(sec)).toBe(true);
    expect(r1.stress!.crackWidth!.zones.length).toBeGreaterThan(0);
  });

  it('regresión: el análisis térmico es idéntico con esfuerzos desactivados, activados o sin definir', () => {
    const off = mk(makeStress({ enabled: false }));
    const none = mk(undefined);
    const rOff = runScenario(off, build(off), [], 'sinEnfriamiento');
    const rNone = runScenario(none, build(none), [], 'sinEnfriamiento');
    expect(rOff.stress).toBeUndefined();
    expect(rNone.stress).toBeUndefined();
    expect(rOff.checks.map((c) => c.id)).toEqual(['maxTemperature', 'maxDifferential', 'crackIndex']);
    for (const r of [rOff, rNone]) {
      expect(r.series.maxConcrete.length).toBe(r1.series.maxConcrete.length);
      for (let i = 0; i < r.series.maxConcrete.length; i++) {
        expect(Math.abs(r.series.maxConcrete[i] - r1.series.maxConcrete[i])).toBeLessThan(1e-12);
        expect(Math.abs(r.series.differential[i] - r1.series.differential[i])).toBeLessThan(1e-12);
        expect(Math.abs(r.series.crackIndex[i] - r1.series.crackIndex[i])).toBeLessThan(1e-12);
      }
      const a = r.snapshots[r.snapshots.length - 1].temperature;
      const b = r1.snapshots[r1.snapshots.length - 1].temperature;
      for (let c = 0; c < a.length; c++) if (!Number.isNaN(a[c])) expect(Math.abs(a[c] - b[c])).toBeLessThan(1e-12);
    }
  });
});

describe('precondicionador multinivel (V-cycle simétrico, ARQUITECTURA 3.11)', () => {
  // Caja de concreto 3×2.5×2 m sobre suelo (E = 50 MPa), dx = 0.25 m, coarsen 1, con gradiente térmico no uniforme en dos pasos.
  const S = makeStress({ coarsen: 1 });
  const input = makeInput({
    bodies: [makeBox('c', [3, 2.5, 2])],
    mix: makeMix({ fc28: 30, alphaThermal: 10e-6 }),
    soil: { enabled: true, depth: 1, density: 1800, specificHeat: 1000, conductivity: 1.5, deepTemperature: 22 },
    faces: makeFaces({ '-z': 'suelo', '+z': 'expuesta' }),
  });
  const grid = voxelize(input.bodies, 0.25, input.soil);
  const n = grid.nx * grid.ny * grid.nz;
  const T = (t: number) => {
    const st: ThermalState = { T: new Float64Array(n), te: new Float64Array(n).fill(TE_28D), alpha: new Float64Array(n).fill(0.6), emask: new Uint8Array(n) };
    for (let k = 0; k < grid.nz; k++)
      for (let j = 0; j < grid.ny; j++)
        for (let i = 0; i < grid.nx; i++) {
          const c = i + grid.nx * (j + grid.ny * k);
          st.emask[c] = grid.mask[c] === CELL_CONCRETE ? CELL_CONCRETE : 0;
          st.T[c] = 20 + t * (25 * Math.exp(-(((i - grid.nx / 2 - 3 * t) / 5) ** 2 + ((j - grid.ny / 2) / 5) ** 2 + ((k - grid.nz / 2) / 4) ** 2)) + 0.3 * k);
        }
    return st;
  };
  const run = (precond: 'jacobi' | 'multigrid', tol?: number) => {
    const solver = new MechanicalSolver(input, grid, S, { precond, tol });
    solver.step(T(0), 0);
    const a = solver.step(T(1), 3);
    const b = solver.step(T(1.7), 6);
    return { solver, its: [a.iterations, b.iterations], conv: a.converged && b.converged };
  };

  it('converge al mismo resultado que Jacobi (σ relativo < 1e-5) con muchas menos iteraciones', () => {
    // Con tolerancia ajustada (1e-9) ambos precondicionadores deben dar la misma solución del sistema; las iteraciones se miden con 1e-6.
    const j = run('jacobi', 1e-9);
    const m = run('multigrid', 1e-9);
    const j6 = run('jacobi');
    const m6 = run('multigrid');
    expect(j.conv && m.conv).toBe(true);
    expect(m.solver.coarsen).toBe(1);
    let smax = 0, dmax = 0;
    for (let i = 0; i < j.solver.sigma.length; i++) {
      smax = Math.max(smax, Math.abs(j.solver.sigma[i]));
      dmax = Math.max(dmax, Math.abs(j.solver.sigma[i] - m.solver.sigma[i]));
    }
    expect(smax).toBeGreaterThan(0.1);
    expect(dmax / smax).toBeLessThan(1e-5);
    // eslint-disable-next-line no-console
    console.log(`PCG (tol 1e-6) Jacobi: ${j6.its} iteraciones; multinivel: ${m6.its} iteraciones; Δσ/σmáx (tol 1e-9) = ${(dmax / smax).toExponential(2)}`);
    expect(j6.conv && m6.conv).toBe(true);
    expect(Math.max(...m6.its)).toBeLessThan(Math.min(...j6.its) / 3);
    // Con la tolerancia por defecto la diferencia sigue siendo pequeña (error de truncamiento del PCG).
    let d6 = 0;
    for (let i = 0; i < j6.solver.sigma.length; i++) d6 = Math.max(d6, Math.abs(j6.solver.sigma[i] - m6.solver.sigma[i]));
    expect(d6 / smax).toBeLessThan(1e-4);
  });
});

describe('cobertura temporal del análisis mecánico', () => {
  it('series y snapshots cubren toda la duración (no se truncan a 144 h) y σ₁ máx se busca en toda la serie', () => {
    const input = makeInput({
      bodies: [makeBox('z', [2, 2, 1.5])],
      mix: makeMix({ fc28: 30 }),
      faces: makeFaces({ '-x': 'expuesta', '+x': 'expuesta', '-y': 'expuesta', '+y': 'expuesta', '+z': 'expuesta', '-z': 'concretoExistente' }),
      climate: { ambientMean: 5, ambientAmplitude: 0, wind: 4, solarPeak: 0, solarAbsorptivity: 0.65, placementHour: 8 },
      settings: { durationH: 240, dtH: 1, dx: 0.5, snapshotEveryH: 12 },
      stress: makeStress({ everyH: 6, coarsen: 1 }),
    });
    const grid = voxelize(input.bodies, 0.5, input.soil);
    assignStages(grid, input.bodies, input);
    const r = runScenario(input, grid, [], 'sinEnfriamiento');
    const s = r.stress!;
    expect(s.series.timeH[s.series.timeH.length - 1]).toBe(240);
    expect(s.series.timeH.filter((t) => t > 144).length).toBeGreaterThan(10);
    expect(s.snapshots[s.snapshots.length - 1].timeH).toBe(240);
    const mx = Math.max(...s.series.maxSigma1);
    expect(s.series.maxSigma1.indexOf(mx)).toBeGreaterThanOrEqual(0);
    // El máximo de cualquier snapshot no excede el de la serie.
    for (const sn of s.snapshots) {
      let m = -Infinity;
      for (const v of sn.sigma1) if (v === v && v > m) m = v;
      expect(m).toBeLessThanOrEqual(mx + 1e-5);
    }
  });
});
