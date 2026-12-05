import { describe, expect, it } from 'vitest';
import { faceConductance, faceU, hCombined } from '../boundary';
import { adiabaticRise, alphaU, arrheniusFactor, Cc, degreeOfHydration, effectiveAlphaU, Hu } from '../hydration';
import { PipeNetwork, pipeHydraulics } from '../pipes';
import { ThermalSolver } from '../thermal';
import { computeAdiabaticEstimate, runScenario } from '../analysis';
import { CELL_AIR, type PipeCircuit } from '../../shared/types';
import { makeFaces, makeGrid, makeInput, makeMix } from './helpers';

function erf(x: number): number {
  // Abramowitz-Stegun 7.1.26 es poco precisa; usar serie/continuada de alta precisión.
  const s = Math.sign(x);
  x = Math.abs(x);
  if (x < 3) {
    let sum = x, term = x;
    for (let n = 1; n < 100; n++) {
      term *= (-x * x) / n;
      sum += term / (2 * n + 1);
    }
    return (s * 2 * sum) / Math.sqrt(Math.PI);
  }
  return s * (1 - Math.exp(-x * x) / (x * Math.sqrt(Math.PI)));
}

describe('hidratación', () => {
  it('Mills, Hu, ΔTad y estimado adiabático', () => {
    const mix = makeMix({ autoAlphaU: true });
    const wcm = 160 / 400;
    const exp = Math.min(1, (1.031 * wcm) / (0.194 + wcm) + 0.5 * 0.25);
    expect(alphaU(mix)).toBeCloseTo(exp, 10);
    expect(Cc(mix)).toBe(400);
    expect(Hu(mix)).toBeCloseTo(4.6e5 * 0.75 + 1.8e6 * 0.1 * 0.25, 6);
    const est = computeAdiabaticEstimate(makeInput({ mix }));
    expect(est.dTad).toBeCloseTo(adiabaticRise(mix), 10);
    expect(est.Tpeak).toBeCloseTo(25 + est.dTad, 10);
    expect(effectiveAlphaU(makeMix({ alphaU: 0.7 }))).toBe(0.7);
    expect(arrheniusFactor(22.9999, 40000)).toBeCloseTo(1, 3);
  });
});

describe('contornos', () => {
  it('hCombined', () => {
    expect(hCombined(2)).toBeCloseTo(13.4, 10);
    expect(hCombined(6)).toBeCloseTo(7.2 * Math.pow(6, 0.78), 10);
  });
});

describe('1. adiabático', () => {
  it('coincide con la EDO de una celda (<1 % del aumento)', () => {
    const mix = makeMix();
    const input = makeInput({ mix, placementTemperature: 20 });
    const grid = makeGrid(3, 3, 3, 0.5);
    const solver = new ThermalSolver(input, grid);
    const dtH = 0.5;
    // Integración independiente: dte/dt = af(T), T = T0 + ΔTad·α(te)/αu, RK4 con paso 0.01 h.
    const au = effectiveAlphaU(mix);
    const dTad = adiabaticRise(mix);
    const Tof = (te: number) => 20 + (dTad * degreeOfHydration(te, mix.tau, mix.beta, au)) / au;
    let te = 0;
    const h = 0.01;
    const f = (x: number) => arrheniusFactor(Tof(x), mix.Ea);
    let t = 0;
    let maxErr = 0;
    for (let i = 0; i < 144; i++) {
      solver.step(t, dtH);
      for (let m = 0; m < 50; m++) {
        const k1 = f(te), k2 = f(te + 0.5 * h * k1), k3 = f(te + 0.5 * h * k2), k4 = f(te + h * k3);
        te += (h * (k1 + 2 * k2 + 2 * k3 + k4)) / 6;
      }
      t += dtH;
      const Tref = Tof(te);
      for (let c = 0; c < 27; c++) maxErr = Math.max(maxErr, Math.abs(solver.T[c] - Tref));
    }
    expect(dTad).toBeGreaterThan(20);
    expect(maxErr / (Tof(te) - 20)).toBeLessThan(0.01);
  });
});

describe('2. conducción 1D vs erf', () => {
  it('error < 3 % del salto', () => {
    const N = 80, dx = 0.05;
    const mix = makeMix({ Hcem: 0, flyAsh: 0, slag: 0 });
    const input = makeInput({
      mix, placementTemperature: 40,
      climate: { ambientMean: 20, ambientAmplitude: 0, wind: 1000, solarPeak: 0, solarAbsorptivity: 0.65, placementHour: 0 },
      faces: makeFaces({ '+z': 'expuesta' }),
    });
    const grid = makeGrid(1, 1, N, dx);
    const solver = new ThermalSolver(input, grid);
    const a = mix.conductivity / (mix.density * mix.specificHeat);
    const dtH = 0.1;
    const checkAt = [6, 12, 24];
    let t = 0;
    for (const tc of checkAt) {
      while (t < tc - 1e-9) {
        solver.step(t, dtH);
        t += dtH;
      }
      let maxErr = 0;
      // G_bc = A/(dx/(2k) + R_f + 1/h) (spec 3.3) incluye la media celda: con h grande la CARA queda a Ts,
      // y z se mide desde la cara (centro de celda k a (N-1-k+0.5)·dx).
      for (let k = 0; k < N; k++) {
        const z = (N - 1 - k + 0.5) * dx;
        const Tex = 20 + 20 * erf(z / (2 * Math.sqrt(a * tc * 3600)));
        maxErr = Math.max(maxErr, Math.abs(solver.T[k] - Tex));
      }
      expect(maxErr / 20).toBeLessThan(0.03);
    }
  });
});

describe('3. conservación de energía', () => {
  it('generado = Δalmacenado + contornos + tubería (<1 %)', () => {
    const mix = makeMix();
    const nx = 6, ny = 6, nz = 6, dx = 0.5;
    const mask = new Uint8Array(nx * ny * nz).fill(CELL_AIR);
    for (let k = 1; k < 5; k++) for (let j = 1; j < 5; j++) for (let i = 1; i < 5; i++) mask[i + nx * (j + ny * k)] = 1;
    const grid = { origin: [0, 0, 0] as [number, number, number], dx, nx, ny, nz, mask, soilLayers: 0 };
    const input = makeInput({
      mix, placementTemperature: 30,
      climate: { ambientMean: 18, ambientAmplitude: 5, wind: 3, solarPeak: 600, solarAbsorptivity: 0.65, placementHour: 7 },
      faces: makeFaces({ '+x': 'expuesta', '-x': 'expuesta', '+y': 'expuesta', '-y': 'expuesta', '+z': 'expuesta', '-z': 'adiabatica' }),
    });
    const circuit: PipeCircuit = { id: 'c', points: [[0.75, 0.75, 1.75], [2.25, 0.75, 1.75], [2.25, 1.75, 1.75], [0.75, 1.75, 1.75]] };
    const hyd = pipeHydraulics(input.cooling.pipe, 20, dx, mix.conductivity);
    const net = new PipeNetwork([circuit], grid, hyd);
    net.initWater(10);
    const solver = new ThermalSolver(input, grid);
    const T0 = input.placementTemperature;
    let boundary = 0, pipe = 0, gen = 0, t = 0, removedSeries = 0;
    const dtH = 0.5;
    for (let i = 0; i < 240; i++) {
      net.setInlet(false, 10);
      const s = solver.step(t, dtH, net);
      const m = net.march(solver.T, false, 10);
      removedSeries += m.removedW * dtH * 3600;
      boundary += s.boundaryJ + s.deepJ;
      pipe += s.pipeJ;
      gen += s.generatedJ;
      t += dtH;
      expect(s.converged).toBe(true);
    }
    let stored = 0, genIndep = 0;
    const V = dx ** 3;
    for (const c of solver.conc) {
      stored += mix.density * mix.specificHeat * V * (solver.T[c] - T0);
      genIndep += Hu(mix) * Cc(mix) * solver.alpha[c] * V;
    }
    expect(Math.abs(genIndep - gen) / genIndep).toBeLessThan(1e-9);
    expect(pipe).toBeGreaterThan(0.05 * genIndep);
    expect(boundary).toBeGreaterThan(0);
    const resid = Math.abs(genIndep - (stored + boundary + pipe)) / genIndep;
    expect(resid).toBeLessThan(0.01);
    // el calor removido según la marcha del agua concuerda con el acoplamiento implícito
    expect(Math.abs(removedSeries - pipe) / pipe).toBeLessThan(0.05);
  });
});

describe('4. hidráulica', () => {
  const spec = { innerDiameter: 0.025, outerDiameter: 0.03, pipeConductivity: 0.4 };
  it('elige la correlación según Re', () => {
    const lam = pipeHydraulics(spec, 1, 0.25, 2);
    const tra = pipeHydraulics(spec, 6, 0.25, 2);
    const tur = pipeHydraulics(spec, 30, 0.25, 2);
    expect(lam.Re).toBeLessThan(2300);
    expect(lam.correlation).toBe('laminar');
    expect(lam.Nu).toBe(3.66);
    expect(tra.Re).toBeGreaterThan(2300);
    expect(tra.Re).toBeLessThan(10000);
    expect(tra.correlation).toBe('gnielinski');
    expect(tur.Re).toBeGreaterThan(10000);
    expect(tur.correlation).toBe('dittus-boelter');
    expect(tur.Nu).toBeCloseTo(0.023 * Math.pow(tur.Re, 0.8) * Math.pow(tur.Pr, 0.4), 8);
    expect(tra.Nu).toBeGreaterThan(3.66);
  });
  it("R' es la suma de términos", () => {
    const h = pipeHydraulics(spec, 20, 0.25, 2);
    expect(h.Rprime).toBeCloseTo(h.Rterms.conv + h.Rterms.wall + h.Rterms.ground, 12);
    expect(h.Rterms.conv).toBeCloseTo(1 / (h.hi * Math.PI * 0.025), 12);
    expect(h.Rterms.wall).toBeCloseTo(Math.log(0.03 / 0.025) / (2 * Math.PI * 0.4), 12);
    expect(h.Rterms.ground).toBeCloseTo(Math.log((0.208 * 0.25) / 0.015) / (2 * Math.PI * 2), 12);
    expect(h.warnings.length).toBe(0);
    const fine = pipeHydraulics(spec, 20, 0.05, 2);
    expect(fine.Rterms.ground).toBe(0);
    expect(fine.warnings.length).toBe(1);
  });
});

describe('5. enfriamiento reduce el pico', () => {
  it('runScenario con y sin tubería', () => {
    const mix = makeMix();
    const nx = 8, ny = 8, nz = 8, dx = 0.5;
    const grid = makeGrid(nx, ny, nz, dx);
    const input = makeInput({
      mix, faces: makeFaces({ '+z': 'expuesta', '-x': 'expuesta' }),
      settings: { durationH: 96, dtH: 0.5, dx, snapshotEveryH: 12 },
    });
    input.cooling.enabled = true;
    const circuits: PipeCircuit[] = [];
    for (const z of [1.25, 2.75]) {
      for (const y of [0.75, 2.25]) circuits.push({ id: `c${circuits.length}`, points: [[0.25, y, z], [3.75, y, z], [3.75, y + 0.75, z], [0.25, y + 0.75, z]] });
    }
    const sin = runScenario(input, grid, circuits, 'sinEnfriamiento');
    const con = runScenario(input, grid, circuits, 'conEnfriamiento');
    expect(con.peak.temperature).toBeLessThan(sin.peak.temperature - 1);
    expect(sin.series.pipeHeatRemoval.every((x) => x === 0)).toBe(true);
    expect(Math.max(...con.series.pipeHeatRemoval)).toBeGreaterThan(0);
    expect(sin.snapshots[0].waterTemperature.length).toBe(0);
    expect(con.snapshots[0].waterTemperature.length).toBe(circuits.length);
    const times = con.snapshots.map((s) => s.timeH);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(times.length);
    expect(times.some((x) => Math.abs(x - con.peak.timeH) < 1e-9)).toBe(true);
    expect(con.checks.length).toBe(3);
    expect(con.calcLog.some((e) => e.section === 'Enfriamiento')).toBe(true);
    for (const e of con.calcLog) {
      expect(e.formulaTex.length).toBeGreaterThan(0);
      expect(Number.isFinite(e.result) || (Number.isNaN(e.result) && e.unit === '')).toBe(true); // NaN = nota sin valor
    }
  });
});

describe('rendimiento', () => {
  it('168 h, dt 0.5 h, 40×32×20 en < 10 s', () => {
    const grid = makeGrid(40, 32, 20, 0.25);
    const input = makeInput({
      faces: makeFaces({ '+z': 'expuesta', '+x': 'expuesta', '-x': 'expuesta', '+y': 'expuesta', '-y': 'expuesta' }),
      settings: { durationH: 168, dtH: 0.5, dx: 0.25, snapshotEveryH: 6 },
    });
    const t0 = performance.now();
    const res = runScenario(input, grid, [], 'sinEnfriamiento');
    const sec = (performance.now() - t0) / 1000;
    console.log(`rendimiento: ${sec.toFixed(2)} s, pico ${res.peak.temperature.toFixed(1)} °C`);
    // En CI (runners compartidos, más lentos) el umbral es más holgado.
    expect(sec).toBeLessThan(process.env.CI ? 40 : 10);
  });
});

describe('contornos por FaceKind', () => {
  const A = (dx: number) => dx * dx;
  const dry = () => makeMix({ Hcem: 0, flyAsh: 0, slag: 0 });
  const climate = { ambientMean: 20, ambientAmplitude: 0, wind: 2, solarPeak: 0, solarAbsorptivity: 0.65, placementHour: 0 };

  it('concretoExistente a T0 sin hidratación mantiene T constante', () => {
    const faces = makeFaces({ '-x': { kind: 'concretoExistente', contactTemperature: 25 }, '+x': { kind: 'concretoExistente', contactTemperature: 25 },
      '-y': { kind: 'concretoExistente', contactTemperature: 25 }, '+y': { kind: 'concretoExistente', contactTemperature: 25 },
      '-z': { kind: 'suelo', contactTemperature: 25 }, '+z': { kind: 'concretoExistente', contactTemperature: 25 } });
    const solver = new ThermalSolver(makeInput({ mix: dry(), faces, placementTemperature: 25, climate }), makeGrid(3, 3, 3, 0.5));
    for (let i = 0; i < 20; i++) solver.step(i * 0.5, 0.5);
    for (let c = 0; c < 27; c++) expect(solver.T[c]).toBeCloseTo(25, 9);
  });

  it('G de concretoExistente y suelo = A/(dx/(2k) + L/k)', () => {
    const bc = makeFaces({ '+z': { kind: 'concretoExistente' }, '-z': { kind: 'suelo' } });
    expect(faceU(bc[5], 2, 0, 2, 0.25)).toBeCloseTo(1 / (0.25 / 4 + 0.5 / 2), 12);
    expect(faceU(bc[4], 2, 0, 2, 0.25, 2, 1.5)).toBeCloseTo(1 / (0.25 / 4 + 1.0 / 1.5), 12);
    expect(faceConductance(bc[5], 2, 0, A(0.25), 2, 0.25)).toBeCloseTo(A(0.25) / (0.25 / 4 + 0.25), 12);
  });

  it('encofrado: G cambia al retirar el encofrado y el aislamiento (solución analítica de 1 celda)', () => {
    const dx = 0.5, k = 2, h = hCombined(2);
    const bcz = { kind: 'encofrado' as const, formworkR: 0.14, formworkRemovalH: 10, insulationR: 0.1, insulationRemovalH: 20 };
    const oneStep = (t0: number) => {
      const input = makeInput({ mix: dry(), faces: makeFaces({ '+z': bcz }), placementTemperature: 40, climate });
      const s = new ThermalSolver(input, makeGrid(1, 1, 1, dx));
      s.step(t0, 0.5);
      return s.T[0];
    };
    const expected = (R: number) => {
      const G = A(dx) / (dx / (2 * k) + R + 1 / h);
      const C = (2400 * 950 * dx ** 3) / 1800;
      return (C * 40 + G * 20) / (C + G);
    };
    expect(oneStep(0)).toBeCloseTo(expected(0.24), 9); // ambos presentes
    expect(oneStep(10)).toBeCloseTo(expected(0.1), 9); // sin encofrado, con manta
    expect(oneStep(20)).toBeCloseTo(expected(0), 9); // expuesta
    expect(oneStep(0)).toBeGreaterThan(oneStep(10));
    expect(oneStep(10)).toBeGreaterThan(oneStep(20));
  });

  it('adiabatica: flujo nulo (toda la energía generada queda almacenada)', () => {
    const solver = new ThermalSolver(makeInput({ mix: makeMix(), faces: makeFaces({}), placementTemperature: 20, climate }), makeGrid(3, 3, 3, 0.5));
    let gen = 0, stored = 0, bnd = 0;
    for (let i = 0; i < 48; i++) {
      const s = solver.step(i * 0.5, 0.5);
      gen += s.generatedJ; stored += s.storedJ; bnd += s.boundaryJ + s.deepJ;
    }
    expect(gen).toBeGreaterThan(0);
    expect(bnd).toBe(0);
    expect(Math.abs(gen - stored) / gen).toBeLessThan(1e-6); // tolerancia PCG 1e-8
  });

  it('calcLog: una entrada de U por cara con su tipo', () => {
    const faces = makeFaces({ '+z': { kind: 'expuesta', insulationR: 0.1, insulationRemovalH: 100 }, '-x': { kind: 'encofrado', formworkMaterial: 'triplay18', formworkR: 0.14, formworkRemovalH: 72 },
      '-z': { kind: 'suelo', contactTemperature: 15 }, '+x': { kind: 'concretoExistente', contactTemperature: 22 } });
    const input = makeInput({ faces, settings: { durationH: 4, dtH: 1, dx: 0.5, snapshotEveryH: 1 } });
    const log = runScenario(input, makeGrid(2, 2, 2, 0.5), [], 'sinEnfriamiento').calcLog.filter((e) => e.section === 'Contornos' && e.title.startsWith('U efectivo'));
    expect(log.length).toBe(8); // 6 caras + 1 tras retiro (encofrado) + 1 tras retiro (manta)
    expect(log.some((e) => e.title.includes('Triplay 18 mm'))).toBe(true);
    expect(log.some((e) => e.title.includes('adiabática'))).toBe(true);
  });
});
