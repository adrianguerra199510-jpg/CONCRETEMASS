import { describe, expect, it } from 'vitest';
import type { CandidateSpec, OptimizerCandidate, ProjectInput } from '../../shared/types';
import { makeBox } from '../box';
import {
  applyCandidate,
  buildRecommendations,
  candidateCost,
  candidateId,
  enumerateCandidates,
  evaluateCandidate,
  rankCandidates,
  runOptimizerSync,
  selectForVerification,
  violationOf,
} from '../optimizer';
import { makeFaces, makeInput } from './helpers';

/** Caja pequeña 4×3×1.5 m, dx 0.25, 72 h, dt 1 h (rápida). */
function smallInput(over: Partial<ProjectInput> = {}): ProjectInput {
  const base = makeInput({
    bodies: [makeBox('Caja', [4, 3, 1.5])],
    faces: makeFaces({
      '-x': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 },
      '+x': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 },
      '-y': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 },
      '+y': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 48 },
      '-z': 'adiabatica',
      '+z': { kind: 'expuesta', insulationR: 0.1, insulationRemovalH: 72 },
    }),
    settings: { durationH: 72, dtH: 1, dx: 0.25, snapshotEveryH: 72 },
    placementTemperature: 25,
  }) as unknown as ProjectInput;
  const input: ProjectInput = {
    ...base,
    cooling: { ...base.cooling, enabled: false, startH: 0, endH: 48, inletTemperature: 15, flowLpm: 20 },
    stages: { mode: 'unico', stages: [{ id: 's0', name: 'Etapa 1', placementTimeH: 0, placementTemperature: 25 }], liftHeight: 1.25, liftIntervalH: 72 },
    optimizer: {
      spacings: [1.0], flows: [20], inletTemperatures: [15], circuitModes: ['perLayer'], insulationOptions: [0], placementTemperatures: [25],
      costs: { pipePerM: 4, insulationPerM2: 6, chillingPerKWh: 0.05, precoolingPerDegM3: 1.5 },
      screeningDx: 0.25, screeningDtH: 1, verifyTop: 2,
    },
    ...over,
  };
  return input;
}

const spec = (o: Partial<CandidateSpec> = {}): CandidateSpec => ({
  spacing: 1, flowLpm: 20, inletTemperature: 15, circuitMode: 'perLayer', insulationR: 0, placementTemperature: 25, ...o,
});

describe('enumerateCandidates', () => {
  it('cuenta = producto de las listas y orden estable', () => {
    const inp = smallInput();
    inp.optimizer = { ...inp.optimizer, spacings: [0.75, 1, 1.25], flows: [15, 25, 40], inletTemperatures: [12, 18, 24], circuitModes: ['perLayer'], insulationOptions: [0, 0.5], placementTemperatures: [25, 20] };
    const c = enumerateCandidates(inp.optimizer);
    expect(c.length).toBe(3 * 3 * 3 * 1 * 2 * 2);
    expect(new Set(c.map((s) => JSON.stringify(s))).size).toBe(108);
    expect(c[0]).toEqual({ spacing: 0.75, flowLpm: 15, inletTemperature: 12, circuitMode: 'perLayer', insulationR: 0, placementTemperature: 25 });
  });
});

describe('applyCandidate', () => {
  it('no muta el input y aplica aislamiento, T de colocación, caudal y trazado', () => {
    const inp = smallInput();
    inp.stages.stages[0].placementTemperature = 25;
    const snap = JSON.stringify({ ...inp, bodies: undefined }, (_k, v) => (v === Infinity ? 'Inf' : v));
    const out = applyCandidate(inp, spec({ spacing: 0.75, flowLpm: 33, inletTemperature: 9, circuitMode: 'series', insulationR: 0.5, placementTemperature: 20 }));
    expect(JSON.stringify({ ...inp, bodies: undefined }, (_k, v) => (v === Infinity ? 'Inf' : v))).toBe(snap);
    expect(inp.cooling.enabled).toBe(false);
    expect(out.cooling.enabled).toBe(true);
    expect(out.cooling.flowLpm).toBe(33);
    expect(out.cooling.inletTemperature).toBe(9);
    expect(out.cooling.layout.spacing).toBe(0.75);
    expect(out.cooling.layout.layerSpacing).toBe(0.75);
    expect(out.cooling.layout.circuitMode).toBe('series');
    expect(out.placementTemperature).toBe(20);
    expect(out.stages.stages[0].placementTemperature).toBeCloseTo(20, 12); // mismo desplazamiento (−5 °C)
    const top = out.faces.find((f) => f.face === '+z')!;
    expect(top.insulationR).toBeCloseTo(0.6, 12); // 0.1 + 0.5
    expect(top.insulationRemovalH).toBe(Infinity);
    const side = out.faces.find((f) => f.face === '-x')!;
    expect(side.insulationR).toBeCloseTo(0.5, 12);
    expect(side.formworkRemovalH).toBe(48);
    expect(out.faces.find((f) => f.face === '-z')!.insulationR).toBe(0); // adiabática no se toca
    expect(out.faces).not.toBe(inp.faces);
  });
  it('con R = 0 conserva el retiro del aislamiento', () => {
    const out = applyCandidate(smallInput(), spec());
    expect(out.faces.find((f) => f.face === '+z')!.insulationRemovalH).toBe(72);
  });
});

describe('candidateCost (fórmulas §3.10, verificación a mano)', () => {
  it('valores conocidos', () => {
    const inp = smallInput();
    inp.climate.ambientMean = 20;
    inp.placementTemperature = 25;
    inp.cooling.startH = 0;
    inp.cooling.endH = 100;
    inp.settings.durationH = 168;
    const geo = { pipeLength: 100, nCircuits: 2, insulationArea: 10, volume: 20 };
    const { cost, breakdown } = candidateCost(inp, spec({ flowLpm: 30, inletTemperature: 10, insulationR: 0.5, placementTemperature: 20 }), geo);
    // Tubería: 4 $/m · 100 m = 400
    expect(breakdown.pipe).toBeCloseTo(400, 9);
    // Aislamiento: 6 $/m² · 10 m² = 60
    expect(breakdown.insulation).toBeCloseTo(60, 9);
    // ṁ = 998·30/60000 = 0.499 kg/s; ṁ·cw·ΔT = 0.499·4186·10 = 20888.14 W por circuito; ×2 ×100 h = 4177.628 kWh; ×0.05 = 208.8814
    expect(breakdown.chilling).toBeCloseTo(0.05 * 0.499 * 4186 * 10 * 2 * 100 / 1000, 6);
    expect(breakdown.chilling).toBeCloseTo(208.8814, 3);
    // Pre-enfriamiento: 1.5 · (25 − 20) · 20 = 150
    expect(breakdown.precooling).toBeCloseTo(150, 9);
    expect(cost).toBeCloseTo(400 + 60 + 208.8814 + 150, 3);
  });
  it('sin aislamiento, agua más caliente que el ambiente y sin pre-enfriamiento: solo tubería', () => {
    const inp = smallInput();
    const { breakdown } = candidateCost(inp, spec({ inletTemperature: 30, insulationR: 0, placementTemperature: 25 }), { pipeLength: 10, nCircuits: 1, insulationArea: 50, volume: 18 });
    expect(breakdown).toEqual({ pipe: 40, insulation: 0, chilling: 0, precooling: 0 });
  });
});

describe('violationOf', () => {
  const crit = { maxTemperature: 70, maxDifferential: 19, minCrackIndex: 1.45 };
  it('cumple: violación ≤ 0 y governing = el más cercano al límite', () => {
    const v = violationOf({ Tmax: 63, dTmax: 10, IcrMin: 2.9 }, crit);
    // T: (63−70)/70 = −0.1; ΔT: (10−19)/19 = −0.4737; Icr: (1.45−2.9)/1.45 = −1
    expect(v.violation).toBeCloseTo(-0.1, 12);
    expect(v.governing).toBe('maxTemperature');
  });
  it('no cumple: gobierna el de mayor violación relativa', () => {
    const v = violationOf({ Tmax: 73.5, dTmax: 28.5, IcrMin: 1.0 }, crit);
    // T: 0.05; ΔT: 0.5; Icr: (1.45−1)/1.45 = 0.3103
    expect(v.violation).toBeCloseTo(0.5, 12);
    expect(v.governing).toBe('maxDifferential');
    expect(violationOf({ Tmax: 60, dTmax: 10, IcrMin: 0.5 }, crit).governing).toBe('crackIndex');
  });
});

function fake(id: string, pass: boolean, cost: number, violation: number): OptimizerCandidate {
  return { ...spec(), id, pipeLength: 1, nCircuits: 1, Tmax: 0, dTmax: 0, IcrMin: 2, pass, governing: 'maxTemperature', violation, cost, costBreakdown: { pipe: cost, insulation: 0, chilling: 0, precooling: 0 }, verified: false };
}

describe('rankCandidates', () => {
  it('cumplen por costo, luego los que no por violación; no muta', () => {
    const a = [fake('a', false, 1, 0.3), fake('b', true, 50, -0.1), fake('c', false, 99, 0.1), fake('d', true, 20, -0.5)];
    const r = rankCandidates(a);
    expect(r.map((c) => c.id)).toEqual(['d', 'b', 'c', 'a']);
    expect(a.map((c) => c.id)).toEqual(['a', 'b', 'c', 'd']);
  });
  it('selectForVerification: verifyTop que cumplen, o 3 de menor violación', () => {
    const ok = [fake('a', true, 3, -0.1), fake('b', true, 1, -0.1), fake('c', true, 2, -0.1), fake('d', false, 0, 0.1)];
    expect(selectForVerification(ok, 2).length).toBe(2);
    const bad = [fake('a', false, 3, 0.4), fake('b', false, 1, 0.1), fake('c', false, 2, 0.2), fake('d', false, 0, 0.3)];
    expect(selectForVerification(bad, 2).length).toBe(3);
  });
});

describe('selectForVerification: lotes hasta encontrar un verificado que cumpla', () => {
  /** Candidato con id coherente con su spec (el ranking/selección usa el id). */
  const mk = (n: number, pass: boolean, cost: number, verified = false): OptimizerCandidate => {
    const sp = spec({ spacing: 1 + n * 0.01 });
    return { ...fake(candidateId(sp), pass, cost, pass ? -0.1 : 0.2), ...sp, verified };
  };
  const ids = (xs: CandidateSpec[]) => xs.map(candidateId);
  // 10 candidatos que pasan el cribado, costos 1..10
  const screened = Array.from({ length: 10 }, (_, i) => mk(i, true, i + 1));
  const asVerified = (c: OptimizerCandidate, pass: boolean): OptimizerCandidate => ({ ...c, pass, verified: true });

  it('primer lote: los verifyTop más baratos que pasaron el cribado', () => {
    expect(ids(selectForVerification(screened, 3))).toEqual(screened.slice(0, 3).map((c) => c.id));
  });
  it('si los verificados no cumplen, continúa con los siguientes que pasaron el cribado (lotes de verifyTop)', () => {
    const v1 = screened.slice(0, 3).map((c) => asVerified(c, false));
    expect(ids(selectForVerification(screened, 3, v1))).toEqual(screened.slice(3, 6).map((c) => c.id));
    const v2 = [...v1, ...screened.slice(3, 6).map((c) => asVerified(c, false))];
    expect(ids(selectForVerification(screened, 3, v2))).toEqual(screened.slice(6, 9).map((c) => c.id));
  });
  it('se detiene en cuanto un verificado cumple', () => {
    const v = [...screened.slice(0, 3).map((c) => asVerified(c, false)), asVerified(screened[3], true)];
    expect(selectForVerification(screened, 3, v)).toEqual([]);
  });
  it('límite total 3·verifyTop verificaciones', () => {
    const v = screened.slice(0, 9).map((c) => asVerified(c, false));
    expect(selectForVerification(screened, 3, v)).toEqual([]);
    // con verifyTop 4 el último lote se recorta a lo que falta (12 − 8 = 4, hay 2 sin verificar)
    const v8 = screened.slice(0, 8).map((c) => asVerified(c, false));
    expect(ids(selectForVerification(screened, 4, v8))).toEqual(screened.slice(8, 10).map((c) => c.id));
  });
  it('se detiene al agotar los que pasaron el cribado', () => {
    const few = screened.slice(0, 4);
    const v = few.map((c) => asVerified(c, false));
    expect(selectForVerification(few, 3, v)).toEqual([]);
    expect(ids(selectForVerification(few, 3, v.slice(0, 3)))).toEqual([few[3].id]);
  });
  it('si ninguno pasó el cribado: solo los 3 de menor violación, una vez', () => {
    const bad = Array.from({ length: 6 }, (_, i) => mk(i, false, 1));
    const first = selectForVerification(bad, 2);
    expect(first.length).toBe(3);
    const v = first.map((s) => asVerified(bad.find((c) => c.id === candidateId(s))!, false));
    expect(selectForVerification(bad, 2, v)).toEqual([]);
  });
});

describe('evaluateCandidate: monotonía básica', () => {
  const inp = smallInput();
  it('más caudal → T máx menor', () => {
    const lo = evaluateCandidate(inp, spec({ flowLpm: 3 }), 'screen');
    const hi = evaluateCandidate(inp, spec({ flowLpm: 60 }), 'screen');
    expect(hi.Tmax).toBeLessThan(lo.Tmax);
    expect(lo.pipeLength).toBeGreaterThan(0);
    expect(lo.verified).toBe(false);
  });
  it('agua más fría → T máx menor', () => {
    const warm = evaluateCandidate(inp, spec({ inletTemperature: 25 }), 'screen');
    const cold = evaluateCandidate(inp, spec({ inletTemperature: 5 }), 'screen');
    expect(cold.Tmax).toBeLessThan(warm.Tmax);
  });
  it('menor T de colocación → T máx menor y modo verify marca verified', () => {
    const a = evaluateCandidate(inp, spec({ placementTemperature: 25 }), 'verify');
    const b = evaluateCandidate(inp, spec({ placementTemperature: 15 }), 'verify');
    expect(b.Tmax).toBeLessThan(a.Tmax);
    expect(a.verified).toBe(true);
    expect(b.costBreakdown.precooling).toBeGreaterThan(0);
  });
});

describe('runOptimizerSync (2×2×1×1×1×1)', () => {
  const inp = smallInput();
  inp.optimizer = { ...inp.optimizer, spacings: [0.75, 1.25], flows: [5, 40], inletTemperatures: [12], verifyTop: 2 };

  it('best = más barato que cumple (criterios relajados a la mitad del rango de T máx)', () => {
    // Primera pasada con criterios imposibles para conocer T máx y costo de los 4 candidatos.
    const probe = runOptimizerSync({ ...inp, criteria: { maxTemperature: -100, maxDifferential: 1e6, minCrackIndex: -1e6 } });
    expect(probe.candidates.length).toBe(4);
    const tm = probe.candidates.map((c) => c.Tmax);
    const lim = (Math.min(...tm) + Math.max(...tm)) / 2;
    const expected = probe.candidates.filter((c) => c.Tmax <= lim).sort((a, b) => a.cost - b.cost)[0];
    expect(expected).toBeDefined();

    const progress: number[] = [];
    const r = runOptimizerSync({ ...inp, criteria: { maxTemperature: lim, maxDifferential: 1e6, minCrackIndex: -1e6 } }, (d) => progress.push(d));
    expect(r.best).not.toBeNull();
    expect(r.best!.verified).toBe(true);
    expect(r.best!.pass).toBe(true);
    expect(r.best!.id).toBe(expected.id);
    expect(r.closest).toBeNull();
    expect(r.candidates[0].pass).toBe(true);
    expect(r.baseline.Tmax).toBeGreaterThan(Math.max(...tm)); // sin enfriamiento es más caliente
    expect(r.evaluations).toBe(progress.length);
    expect(progress[progress.length - 1]).toBe(r.evaluations);
    expect(r.recommendations.length).toBeGreaterThan(0);
  });

  it('criterios imposibles: best = null, closest ≠ null, recomendaciones no vacías', () => {
    const r = runOptimizerSync({ ...inp, criteria: { maxTemperature: 1, maxDifferential: 19, minCrackIndex: 1.45 } });
    expect(r.best).toBeNull();
    expect(r.closest).not.toBeNull();
    expect(r.closest!.pass).toBe(false);
    expect(r.closest!.verified).toBe(true);
    expect(r.recommendations.length).toBeGreaterThan(0);
    expect(r.recommendations.join(' ')).toMatch(/Ningún candidato cumple/);
    expect(r.candidates.filter((c) => c.verified).length).toBe(3); // fallback: 3 de menor violación
  });
});

describe('buildRecommendations', () => {
  it('texto según criterio gobernante', () => {
    const inp = smallInput();
    const base = { Tmax: 80, dTmax: 30, IcrMin: 0.8 };
    const mk = (g: OptimizerCandidate['governing']) => ({ ...fake('x', false, 1, 0.3), governing: g });
    const r = (g: OptimizerCandidate['governing']) => buildRecommendations(inp, { candidates: [], best: null, closest: mk(g), baseline: base }).join(' ');
    expect(r('maxDifferential')).toMatch(/aislamiento de la superficie/);
    expect(r('maxTemperature')).toMatch(/temperatura de colocación/);
    expect(r('crackIndex')).toMatch(/índice de fisuración/);
  });
});

describe('circuitos por capa y sentido del agua en el optimizador', () => {
  const o = { ...makeInput().optimizer, spacings: [1], flows: [20], inletTemperatures: [15], insulationOptions: [0], placementTemperatures: [25] };
  it('sin las listas opcionales: solo k = 1 (retrocompatible)', () => {
    expect(enumerateCandidates(o)).toHaveLength(1);
    expect(enumerateCandidates(o)[0].circuitsPerLayer).toBeUndefined();
  });
  it('k ∈ {1, 2} × sentido {none, circuits}: 3 variantes (k = 1 no se combina con alternar)', () => {
    const list = enumerateCandidates({ ...o, circuitsPerLayerOptions: [1, 2], alternateFlowOptions: ['none', 'circuits'] });
    expect(list.map((c) => [c.circuitsPerLayer ?? 1, c.alternateFlow ?? 'none'])).toEqual([[1, 'none'], [2, 'none'], [2, 'circuits']]);
    expect(new Set(list.map(candidateId)).size).toBe(3);
  });
  it('applyCandidate fija circuitsPerLayer y alternateFlow del layout', () => {
    const inp = smallInput();
    const q = applyCandidate(inp, { spacing: 1, flowLpm: 20, inletTemperature: 15, circuitMode: 'perLayer', insulationR: 0, placementTemperature: 25, circuitsPerLayer: 2, alternateFlow: 'circuits' });
    expect([q.cooling.layout.circuitsPerLayer, q.cooling.layout.alternateFlow]).toEqual([2, 'circuits']);
  });
  it('costo por circuito: perCircuit·n_circuitos se suma al total', () => {
    const inp = { ...makeInput(), optimizer: { ...makeInput().optimizer, costs: { ...makeInput().optimizer.costs, perCircuit: 50 } } };
    const spec: CandidateSpec = { spacing: 1, flowLpm: 20, inletTemperature: 30, circuitMode: 'perLayer', insulationR: 0, placementTemperature: 25 };
    const a = candidateCost(inp, spec, { pipeLength: 100, nCircuits: 2, insulationArea: 0, volume: 10 });
    const b = candidateCost(inp, spec, { pipeLength: 100, nCircuits: 4, insulationArea: 0, volume: 10 });
    expect(b.cost - a.cost).toBeCloseTo(100, 9); // 2 circuitos más × 50 $
    expect(b.breakdown.circuits).toBeCloseTo(200, 9);
  });
});
