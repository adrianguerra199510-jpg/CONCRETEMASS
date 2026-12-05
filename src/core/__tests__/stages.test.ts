import { describe, expect, it } from 'vitest';
import { CELL_CONCRETE, NO_BODY, NO_STAGE, type PourStage } from '../../shared/types';
import { runScenario } from '../analysis';
import { makeBox } from '../box';
import { Cc, Hu } from '../hydration';
import { generatePipeLayout } from '../pipeLayout';
import { placeSensors } from '../sensors';
import { assignStages, makeLiftStages, stageBBox, stageVolumes } from '../stages';
import { ThermalSolver } from '../thermal';
import { voxelize } from '../voxelize';
import { makeFaces, makeGrid, makeInput, makeMix, makeSensorSettings, makeStageSettings } from './helpers';

const NOSOIL = { enabled: false, depth: 0, density: 1800, specificHeat: 900, conductivity: 1.5, deepTemperature: 15 };
const allExposed = () => makeFaces({ '-x': 'expuesta', '+x': 'expuesta', '-y': 'expuesta', '+y': 'expuesta', '+z': 'expuesta', '-z': { kind: 'suelo', contactTemperature: 20 } });

describe('makeLiftStages', () => {
  it('capas de altura fija, horarios y T de colocación', () => {
    const st = makeLiftStages(0, 2.5, 1.25, 72, 25);
    expect(st.length).toBe(2);
    expect(st.map((s) => [s.zMin, s.zMax])).toEqual([[0, 1.25], [1.25, 2.5]]);
    expect(st.map((s) => s.placementTimeH)).toEqual([0, 72]);
    expect(st.every((s) => s.placementTemperature === 25)).toBe(true);
    expect(st[0].name).toBe('Capa 1');
  });
  it('resto < 0.5·h lo absorbe la última; resto ≥ 0.5·h forma capa propia; H < h = 1 capa', () => {
    const a = makeLiftStages(1, 4, 1.25, 24, 20); // H = 3, resto 0.5 < 0.625
    expect(a.length).toBe(2);
    expect(a[1].zMin).toBeCloseTo(2.25, 12);
    expect(a[1].zMax).toBe(4);
    const b = makeLiftStages(0, 3.2, 1.25, 24, 20); // resto 0.7 ≥ 0.625
    expect(b.length).toBe(3);
    expect(b[2].zMin).toBeCloseTo(2.5, 12);
    expect(b[2].zMax).toBe(3.2);
    expect(b.map((s) => s.placementTimeH)).toEqual([0, 24, 48]);
    expect(makeLiftStages(0, 1, 1.25, 24, 20).length).toBe(1);
  });
});

describe('voxelize.bodyOf y assignStages', () => {
  it('bodyOf registra el índice del cuerpo seleccionado', () => {
    const A = makeBox('A', [2, 2, 1]);
    const B = makeBox('B', [2, 2, 1], [2, 0, 0]);
    const off = { ...makeBox('X', [1, 1, 1], [10, 10, 10]), selected: false };
    const grid = voxelize([off, A, B], 0.5, NOSOIL);
    expect(grid.bodyOf).toBeDefined();
    let nA = 0, nB = 0;
    for (let c = 0; c < grid.mask.length; c++) {
      if (grid.mask[c] === CELL_CONCRETE) {
        if (grid.bodyOf![c] === 0) nA++;
        else if (grid.bodyOf![c] === 1) nB++;
        else throw new Error('índice de cuerpo inesperado');
      } else expect(grid.bodyOf![c]).toBe(NO_BODY);
    }
    expect(nA).toBe(4 * 4 * 2);
    expect(nB).toBe(4 * 4 * 2);
  });

  it("'unico': todas las celdas en la etapa 0 con T de colocación del proyecto", () => {
    const grid = makeGrid(3, 3, 3, 0.5);
    const st = assignStages(grid, [], makeInput({ placementTemperature: 27 }));
    expect(st.length).toBe(1);
    expect(st[0].placementTimeH).toBe(0);
    expect(st[0].placementTemperature).toBe(27);
    expect(Array.from(grid.stageOf!).every((x) => x === 0)).toBe(true);
  });

  it("'capas': por z del centro de la celda, ordenadas por hora (idempotente)", () => {
    const grid = makeGrid(4, 4, 10, 0.25); // z 0..2.5
    const layers: PourStage[] = makeLiftStages(0, 2.5, 1.25, 72, 25).reverse(); // desordenadas a propósito
    const input = makeInput({ stages: makeStageSettings({ mode: 'capas', stages: layers }) });
    const st = assignStages(grid, [], input);
    expect(st.map((s) => s.placementTimeH)).toEqual([0, 72]);
    for (let k = 0; k < 10; k++)
      for (let c = 0; c < 16; c++) expect(grid.stageOf![c + 16 * k]).toBe(k < 5 ? 0 : 1);
    const copy = Uint8Array.from(grid.stageOf!);
    assignStages(grid, [], input);
    expect(Array.from(grid.stageOf!)).toEqual(Array.from(copy));
    const vols = stageVolumes(grid, st);
    expect(vols[0]).toBeCloseTo(4 * 4 * 5 * 0.25 ** 3, 12);
    expect(vols[0] + vols[1]).toBeCloseTo(4 * 4 * 10 * 0.25 ** 3, 12);
    const bb = stageBBox(grid, 1)!;
    expect(bb.min[2]).toBeCloseTo(1.25, 12);
    expect(bb.max[2]).toBeCloseTo(2.5, 12);
  });

  it("'elementos': por cuerpo; los no listados van a una etapa implícita a t = 0", () => {
    const A = makeBox('A', [2, 2, 1]);
    const B = makeBox('B', [2, 2, 1], [2, 0, 0]);
    const C = makeBox('C', [2, 2, 1], [4, 0, 0]);
    const grid = voxelize([A, B, C], 0.5, NOSOIL);
    const input = makeInput({
      bodies: [A, B, C], placementTemperature: 25,
      stages: makeStageSettings({ mode: 'elementos', stages: [
        { id: 's-C', name: 'Etapa 3 — C', placementTimeH: 96, placementTemperature: 18, bodyIds: [C.id] },
        { id: 's-B', name: 'Etapa 2 — B', placementTimeH: 48, placementTemperature: 22, bodyIds: [B.id] },
      ] }),
    });
    const st = assignStages(grid, input.bodies, input);
    expect(st.map((s) => s.placementTimeH)).toEqual([0, 48, 96]);
    expect(st[0].placementTemperature).toBe(25); // implícita (cuerpo A)
    const stageOfBody = (bi: number) => {
      const set = new Set<number>();
      for (let c = 0; c < grid.mask.length; c++) if (grid.bodyOf![c] === bi) set.add(grid.stageOf![c]);
      return [...set];
    };
    expect(stageOfBody(0)).toEqual([0]);
    expect(stageOfBody(1)).toEqual([1]);
    expect(stageOfBody(2)).toEqual([2]);
    for (let c = 0; c < grid.mask.length; c++) if (grid.mask[c] !== CELL_CONCRETE) expect(grid.stageOf![c]).toBe(NO_STAGE);
  });
});

describe('regresión: modo único idéntico al comportamiento anterior', () => {
  it('T máx / diferencial / series con y sin enfriamiento (tol. 1e-9; valores del núcleo previo a las etapas)', () => {
    const input = makeInput({
      bodies: [makeBox('b', [4, 3, 2.5])], mix: makeMix({ flyAsh: 0, cement: 400 }), placementTemperature: 25,
      soil: { enabled: true, depth: 1, density: 1800, specificHeat: 1000, conductivity: 1.5, deepTemperature: 20 },
      climate: { ambientMean: 22, ambientAmplitude: 6, wind: 2, solarPeak: 800, solarAbsorptivity: 0.65, placementHour: 8 },
      faces: makeFaces({ '-x': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 }, '+x': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 }, '-y': 'expuesta', '+y': 'expuesta', '+z': { kind: 'expuesta', insulationR: 0.1, insulationRemovalH: 100 }, '-z': { kind: 'suelo', contactTemperature: 20 } }),
      settings: { durationH: 120, dtH: 0.5, dx: 0.25, snapshotEveryH: 6 },
    });
    input.cooling.enabled = true;
    input.cooling.endH = 80;
    input.cooling.reverseEveryH = 12;
    input.cooling.layout = { spacing: 1, layerSpacing: 1, cover: 0.4, runAxis: 'x', inletFace: '-x', outletFace: '+x', circuitMode: 'perLayer', stubLength: 0.5 };
    const grid = voxelize(input.bodies, 0.25, input.soil);
    const circ = generatePipeLayout(grid, input.cooling.layout);
    input.sensors = placeSensors(grid, input.faces, circ, input.sensorSettings);
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    const sin = runScenario(input, grid, circ, 'sinEnfriamiento');
    const con = runScenario(input, grid, circ, 'conEnfriamiento');
    const tol = 1e-9;
    expect(Math.abs(sin.peak.temperature - 85.29737545018814)).toBeLessThan(tol);
    expect(sin.peak.timeH).toBe(44);
    expect(Math.abs(sin.maxDifferential.value - 57.81252945031253)).toBeLessThan(tol);
    expect(Math.abs(sum(sin.series.maxConcrete) - 18411.564551668518)).toBeLessThan(1e-7);
    expect(Math.abs(sum(sin.series.surfaceMean) - 10633.547895331243)).toBeLessThan(1e-7);
    expect(Math.min(...sin.series.crackIndex)).toBeCloseTo(0.485796187262775, 9);
    expect(Math.abs(con.peak.temperature - 80.19880117617042)).toBeLessThan(tol);
    expect(con.peak.timeH).toBe(29);
    expect(Math.abs(con.maxDifferential.value - 50.78155053306921)).toBeLessThan(tol);
    expect(Math.abs(sum(con.series.maxConcrete) - 15739.687467281123)).toBeLessThan(1e-7);
    expect(Math.abs(sum(con.series.pipeHeatRemoval) - 590416.4611120521)).toBeLessThan(1e-4);
    expect(Math.abs(sum(con.sensorSeries[0].temperature) - 15652.574909701108)).toBeLessThan(1e-7);
    expect(con.stagePeaks.length).toBe(1);
    expect(con.stagePeaks[0].temperature).toBe(con.peak.temperature);
    expect(circ.every((c) => c.stage === 0 && /^C\d+\.\d+$/.test(c.id))).toBe(true);
  });
});

describe('element birth', () => {
  const layers = (T1 = 25, T2 = 25, t2 = 72): PourStage[] => [
    { id: 'a', name: 'Capa 1', placementTimeH: 0, placementTemperature: T1, zMin: 0, zMax: 1.25 },
    { id: 'b', name: 'Capa 2', placementTimeH: t2, placementTemperature: T2, zMin: 1.25, zMax: 2.5 },
  ];
  const mkInput = (stages: PourStage[], over = {}) => makeInput({
    faces: allExposed(), stages: makeStageSettings({ mode: 'capas', stages }),
    settings: { durationH: 200, dtH: 0.5, dx: 0.25, snapshotEveryH: 6 }, ...over,
  });

  it('celdas no colocadas son NaN en los snapshots antes de su hora y se activan a T de colocación', () => {
    const input = mkInput(layers(25, 15));
    const grid = makeGrid(6, 6, 10, 0.25);
    const res = runScenario(input, grid, [], 'sinEnfriamiento');
    const top = 5 + 6 * (3 + 6 * 9); // celda de la capa 2, alejada de la interfaz
    const low = 3 + 6 * (3 + 6 * 0);
    for (const sn of res.snapshots) {
      expect(Number.isFinite(sn.temperature[low])).toBe(true);
      if (sn.timeH < 72 - 1e-9) expect(Number.isNaN(sn.temperature[top])).toBe(true);
      else expect(Number.isFinite(sn.temperature[top])).toBe(true);
    }
    // Solver: antes de activar la capa 2, T = T_colocación en el paso de activación y t_e = 0.
    const solver = new ThermalSolver({ ...input, mix: makeMix({ Hcem: 0, flyAsh: 0 }) }, grid, assignStages(grid, [], input));
    expect(solver.emask[top]).toBe(0);
    for (let i = 0; i < 143; i++) solver.step(i * 0.5, 0.5);
    expect(solver.emask[top]).toBe(0);
    const s = solver.step(71.5, 0.5);
    expect(solver.emask[top]).toBe(CELL_CONCRETE);
    expect(s.activatedJ).toBeCloseTo(2400 * 950 * 0.25 ** 3 * 15 * 6 * 6 * 5, 3);
    expect(solver.T[top]).toBeGreaterThan(14.9);
    expect(solver.T[top]).toBeLessThan(15.6); // casi sin evolución en 0.5 h (cara superior expuesta a 20 °C, interior lejano)
  });

  it('conservación de energía con 2 capas (incluye ρc·V·T_colocación al activar) < 1 %', () => {
    const mix = makeMix();
    const stages = layers(30, 20, 24);
    const input = mkInput(stages, {
      mix, climate: { ambientMean: 18, ambientAmplitude: 5, wind: 3, solarPeak: 600, solarAbsorptivity: 0.65, placementHour: 7 },
    });
    const grid = makeGrid(6, 6, 10, 0.25);
    const st = assignStages(grid, [], input);
    const solver = new ThermalSolver(input, grid, st);
    let boundary = 0, gen = 0, act = solver.initialActivatedJ, stored = 0;
    for (let i = 0; i < 192; i++) {
      const s = solver.step(i * 0.5, 0.5);
      boundary += s.boundaryJ + s.deepJ;
      gen += s.generatedJ;
      act += s.activatedJ;
      stored += s.storedJ;
      expect(s.converged).toBe(true);
    }
    const V = 0.25 ** 3;
    const rc = mix.density * mix.specificHeat * V;
    let efinal = 0, eact = 0, genIndep = 0;
    for (const c of solver.conc) {
      efinal += rc * solver.T[c];
      eact += rc * st[grid.stageOf![c]].placementTemperature;
      genIndep += Hu(mix) * Cc(mix) * solver.alpha[c] * V;
    }
    expect(Math.abs(act - eact) / eact).toBeLessThan(1e-9);
    expect(Math.abs(genIndep - gen) / genIndep).toBeLessThan(1e-9);
    expect(boundary).toBeGreaterThan(0);
    // generado = (E_final − E_inicial_aportada) + pérdidas por contornos
    expect(Math.abs(genIndep - (efinal - eact + boundary)) / genIndep).toBeLessThan(0.01);
    expect(Math.abs(genIndep - (stored + boundary)) / genIndep).toBeLessThan(0.01);
  });

  it('la capa 2 (72 h) sobre la capa 1 tiene pico propio posterior y el pico global baja frente al vaciado único', () => {
    const grid2 = makeGrid(12, 12, 10, 0.25);
    const base = { mix: makeMix(), settings: { durationH: 240, dtH: 0.5, dx: 0.25, snapshotEveryH: 12 } };
    const two = runScenario(mkInput(layers(25, 25, 72), base), grid2, [], 'sinEnfriamiento');
    const one = runScenario(makeInput({ ...base, faces: allExposed() }), makeGrid(12, 12, 10, 0.25), [], 'sinEnfriamiento');
    expect(two.stagePeaks.length).toBe(2);
    expect(two.stagePeaks[0].timeH).toBeLessThan(72);
    expect(two.stagePeaks[1].timeH).toBeGreaterThan(72);
    expect(two.stagePeaks[1].name).toBe('Capa 2');
    expect(two.peak.temperature).toBeLessThan(one.peak.temperature);
    expect(Math.max(...two.stagePeaks.map((p) => p.temperature))).toBeCloseTo(two.peak.temperature, 9);
    expect(two.calcLog.some((e) => e.section === 'Etapas')).toBe(true);
    // Vaciado único: una sola entrada de etapa (la memoria conserva la sección 'Etapas')
    const ones = one.calcLog.filter((e) => e.section === 'Etapas');
    expect(ones).toHaveLength(1);
    expect(ones[0].title).toMatch(/^Vaciado único/);
    console.log(`2 capas: pico ${two.peak.temperature.toFixed(2)} °C vs único ${one.peak.temperature.toFixed(2)} °C`);
  });

  it('tuberías por etapa: ventana relativa a la colocación', () => {
    const input = mkInput(layers(25, 25, 72));
    input.cooling.enabled = true;
    input.cooling.startH = 0;
    input.cooling.endH = 24;
    input.cooling.layout = { spacing: 0.5, layerSpacing: 0.5, cover: 0.2, runAxis: 'x', inletFace: '-x', outletFace: '+x', circuitMode: 'perLayer', stubLength: 0.3 };
    const grid = voxelize([makeBox('b', [3, 3, 2.5])], 0.25, NOSOIL);
    const circ = generatePipeLayout(assignAndGrid(grid, input), input.cooling.layout);
    expect(new Set(circ.map((c) => c.stage))).toEqual(new Set([0, 1]));
    const r = runScenario(input, grid, circ, 'conEnfriamiento');
    const at = (t: number) => r.series.pipeHeatRemoval[r.series.timeH.findIndex((x) => Math.abs(x - t) < 1e-9)];
    expect(at(10)).toBeGreaterThan(0);
    expect(at(40)).toBe(0);
    expect(at(80)).toBeGreaterThan(0);
    expect(at(110)).toBe(0);
    const waterAt = (t: number, ci: number) => r.snapshots.find((s) => Math.abs(s.timeH - t) < 1e-9)!.waterTemperature[ci];
    const c0 = circ.findIndex((c) => c.stage === 0), c1 = circ.findIndex((c) => c.stage === 1);
    expect(r.snapshots[0].waterTemperature.length).toBe(circ.length);
    expect(waterAt(12, c0).every((v) => Number.isFinite(v))).toBe(true);
    expect(waterAt(12, c1).every((v) => Number.isNaN(v))).toBe(true);
    expect(waterAt(84, c1).every((v) => Number.isFinite(v))).toBe(true);
    expect(waterAt(84, c0).every((v) => Number.isNaN(v))).toBe(true);
  });
});

function assignAndGrid(grid: ReturnType<typeof voxelize>, input: ReturnType<typeof makeInput>) {
  assignStages(grid, input.bodies, input);
  return grid;
}

describe('trazado y termocuplas por etapa', () => {
  const stagesCfg = makeStageSettings({ mode: 'capas', stages: makeLiftStages(0, 2.5, 1.25, 72, 25) });
  const input = makeInput({ stages: stagesCfg, faces: allExposed() });
  const grid = voxelize([makeBox('z', [8, 6, 2.5])], 0.25, NOSOIL);
  assignStages(grid, [], input);
  const params = { spacing: 1, layerSpacing: 0.5, cover: 0.3, runAxis: 'x' as const, inletFace: '-x' as const, outletFace: '+x' as const, circuitMode: 'perLayer' as const, stubLength: 0.5 };

  it('circuitos por etapa con id E{s+1}-C{n}, stage correcto y dentro del bbox de su etapa', () => {
    const circ = generatePipeLayout(grid, params);
    expect(circ.length).toBeGreaterThan(2);
    for (const c of circ) {
      expect(c.id).toMatch(/^E[12]-C\d+\.\d+$/);
      expect(c.id.startsWith(`E${c.stage! + 1}-`)).toBe(true);
      const bb = stageBBox(grid, c.stage!)!;
      for (const p of c.points) {
        expect(p[2]).toBeGreaterThanOrEqual(bb.min[2] + params.cover - 1e-9);
        expect(p[2]).toBeLessThanOrEqual(bb.max[2] - params.cover + 1e-9);
        expect(p[1]).toBeGreaterThanOrEqual(bb.min[1] - params.stubLength - 1e-9);
        expect(p[1]).toBeLessThanOrEqual(bb.max[1] + params.stubLength + 1e-9);
        expect(p[0]).toBeGreaterThanOrEqual(bb.min[0] - params.stubLength - 1e-9);
        expect(p[0]).toBeLessThanOrEqual(bb.max[0] + params.stubLength + 1e-9);
      }
    }
    expect(circ.filter((c) => c.stage === 0).length).toBeGreaterThan(0);
    expect(circ.filter((c) => c.stage === 1).length).toBeGreaterThan(0);
  });

  it('una sola etapa conserva ids C{n} y stage 0', () => {
    const g1 = voxelize([makeBox('z', [8, 6, 2.5])], 0.25, NOSOIL);
    assignStages(g1, [], makeInput());
    const circ = generatePipeLayout(g1, params);
    expect(circ.every((c) => /^C\d+\.\d+$/.test(c.id) && c.stage === 0)).toBe(true);
  });

  it('sensores por etapa: núcleo dentro de su capa, stage, etiquetas continuas', () => {
    const circ = generatePipeLayout(grid, params);
    const sensors = placeSensors(grid, input.faces, circ, makeSensorSettings());
    const core = sensors.filter((s) => s.role === 'nucleo');
    expect(core.length).toBe(2);
    expect(core.map((s) => s.stage)).toEqual([0, 1]);
    expect(core[0].position[2]).toBeGreaterThan(0);
    expect(core[0].position[2]).toBeLessThan(1.25);
    expect(core[1].position[2]).toBeGreaterThan(1.25);
    expect(core[1].position[2]).toBeLessThan(2.5);
    for (const s of sensors.filter((x) => ['superficieSuperior', 'superficieLateral', 'fondo'].includes(x.role))) {
      const [lo, hi] = s.stage === 0 ? [0, 1.25] : [1.25, 2.5];
      expect(s.position[2]).toBeGreaterThan(lo);
      expect(s.position[2]).toBeLessThan(hi);
    }
    expect(sensors.filter((s) => s.role === 'esquina').map((s) => s.stage)).toEqual([0, 1]);
    expect(sensors.filter((s) => s.role === 'ambiente').length).toBe(1);
    expect(sensors.filter((s) => s.role === 'aguaEntrada').length).toBe(circ.length);
    expect(new Set(core.map((s) => s.set)).size).toBe(2);
    expect(sensors.map((s) => s.label)).toEqual(sensors.map((_, i) => `TC-${String(i + 1).padStart(2, '0')}`));
    // el sensor de agua hereda la etapa de su circuito
    for (const s of sensors.filter((x) => x.role === 'aguaEntrada')) expect(s.stage).toBe(circ.find((c) => c.id === s.circuitId)!.stage);
  });
});
