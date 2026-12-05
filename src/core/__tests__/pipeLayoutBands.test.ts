import { describe, expect, it } from 'vitest';
import type { ConcreteBody, FaceId, PipeCircuit, PipeLayoutParams, SoilProps, VoxelGrid } from '../../shared/types';
import { makeBox } from '../box';
import { generatePipeLayoutDetailed, validatePipeLayout } from '../pipeLayout';
import { makePrism, makeTruncatedPyramid } from '../shapes';
import { voxelize } from '../voxelize';

// Circuitos por capa y sentido alternado del agua (ARQUITECTURA 3.1b, punto 8). ACI 207.4R: el contraflujo reparte la
// extracción de calor entre ambos lados del elemento.
const noSoil: SoilProps = { enabled: false, depth: 0, density: 1800, specificHeat: 900, conductivity: 1.5, deepTemperature: 15 };
const grid = (bodies: ConcreteBody[], d = 0.25) => voxelize(bodies, d, noSoil);
const base: PipeLayoutParams = { spacing: 1.0, layerSpacing: 1.0, cover: 0.5, runAxis: 'x', inletFace: '-x', outletFace: '+x', circuitMode: 'perLayer', stubLength: 0.5 };
const length = (cs: PipeCircuit[]) => cs.reduce((s, c) => s + c.points.slice(1).reduce((t, p, i) => t + Math.hypot(p[0] - c.points[i][0], p[1] - c.points[i][1], p[2] - c.points[i][2]), 0), 0);
const ax = (f: FaceId) => (f[1] === 'x' ? 0 : f[1] === 'y' ? 1 : 2);
const sg = (f: FaceId) => (f[0] === '+' ? 1 : -1);

/** Caras esperadas de un circuito según la alternancia (franja b, capa l; el circuito alternado intercambia entrada ↔ salida). */
function expectedSwap(alt: string, l: number, b: number, series: boolean): boolean {
  if (series) return (alt === 'circuits' || alt === 'both') && b % 2 === 1;
  return alt === 'circuits' ? b % 2 === 1 : alt === 'layers' ? l % 2 === 1 : alt === 'both' ? (l + b) % 2 === 1 : false;
}

function check(g: VoxelGrid, p: PipeLayoutParams, alt: string, opts: { k: number; minCircuits?: number }) {
  const r = generatePipeLayoutDetailed(g, { ...p, circuitsPerLayer: opts.k, alternateFlow: alt as PipeLayoutParams['alternateFlow'] });
  const series = p.circuitMode === 'series';
  expect(r.circuits.length).toBeGreaterThanOrEqual(opts.minCircuits ?? 1);
  const v = validatePipeLayout(g, r.circuits, p);
  expect(v.violations.slice(0, 3)).toEqual([]);
  const ids = new Set<string>();
  for (const c of r.circuits) {
    expect(ids.has(c.id)).toBe(false);
    ids.add(c.id);
    expect(c.layer).toBeDefined();
    expect(c.band).toBeDefined();
    expect(c.id.startsWith(series ? `S${c.band! + 1}` : `C${c.layer! + 1}.${c.band! + 1}`)).toBe(true);
    // Caras propias; si el stub no se desvió, coinciden con las esperadas.
    const sw = expectedSwap(alt, c.layer!, c.band!, series);
    const exp: [FaceId, FaceId] = sw ? [p.outletFace, p.inletFace] : [p.inletFace, p.outletFace];
    const moved = r.warnings.some((w) => w.includes(`circuito ${c.id} `) && /desplaz/.test(w));
    if (!moved) {
      expect(c.inletFace).toBe(exp[0]);
      expect(c.outletFace).toBe(exp[1]);
      // El primer punto es el extremo exterior del stub de su cara de entrada (el último, el de su salida): el stub sale hacia
      // la normal de la cara (distinto signo que el del tramo interior).
      const P = c.points, n = P.length;
      expect(sg(c.inletFace!) * (P[0][ax(c.inletFace!)] - P[1][ax(c.inletFace!)])).toBeGreaterThan(0);
      expect(sg(c.outletFace!) * (P[n - 1][ax(c.outletFace!)] - P[n - 2][ax(c.outletFace!)])).toBeGreaterThan(0);
    }
  }
  return r;
}

describe('circuitos por capa y sentido alternado (k = 2, 3)', () => {
  const block = grid([makeBox('Z', [8, 12, 2.5])]);
  const pyramid = grid([makeTruncatedPyramid('P', 16, 14, 4, 10, 9)]);
  const L = grid([makePrism('L', [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]], 3)]);
  const head = voxelize([makeBox('Losa', [24, 19, 3.5]), makeTruncatedPyramid('Dado', 19, 16, 13.5, 13, 2.5, [2.5, 1.5, 3.5])], 0.25, noSoil);
  const shapes: [string, VoxelGrid, PipeLayoutParams][] = [
    ['bloque', block, base],
    ['pirámide', pyramid, { ...base, cover: 0.4, spacing: 0.8, layerSpacing: 0.8 }],
    ['prisma en L', L, { ...base, cover: 0.4, spacing: 0.8, layerSpacing: 0.8 }],
    ['cabezal', head, { ...base, cover: 0.3, spacing: 0.75, layerSpacing: 0.75, stubLength: 1 }],
  ];

  for (const [name, g, p0] of shapes)
    for (const mode of ['perLayer', 'series'] as const)
      for (const k of [2, 3])
        for (const alt of ['none', 'circuits', 'layers', 'both'])
          it(`${name} ${mode} k=${k} alternar=${alt}: caras por circuito, válido y longitud ≈ k=1`, () => {
            const p = { ...p0, circuitMode: mode };
            const r = check(g, p, alt, { k });
            const r1 = generatePipeLayoutDetailed(g, p);
            const ratio = length(r.circuits) / length(r1.circuits);
            expect(ratio).toBeGreaterThan(0.85);
            expect(ratio).toBeLessThan(1.15);
            // k circuitos por capa (perLayer) o k circuitos en total (series), salvo reducción avisada
            const bands = new Set(r.circuits.map((c) => c.band));
            if (name === 'bloque') expect(bands.size).toBe(k);
            else expect(bands.size).toBeGreaterThanOrEqual(2);
          });

  it('bloque 8×12×2.5, k=2 perLayer: 2 capas × 2 franjas; 12 líneas se reparten 7 + 5 (impares: caras opuestas) sin cambiar el espaciamiento', () => {
    const r = generatePipeLayoutDetailed(block, { ...base, circuitsPerLayer: 2 });
    expect(r.circuits.map((c) => c.id)).toEqual(['C1.1', 'C1.2', 'C2.1', 'C2.2']);
    const nLines = r.circuits.map((c) => new Set(c.points.slice(1, -1).map((q) => +q[1].toFixed(3))).size);
    expect(nLines).toEqual([7, 5, 7, 5]);
    // espaciamiento uniforme de 1 m entre todas las líneas de la capa (también entre franjas vecinas)
    const ys = [...new Set(r.circuits.slice(0, 2).flatMap((c) => c.points.slice(1, -1).map((q) => +q[1].toFixed(3))))].sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeCloseTo(1, 6);
  });

  it('series k=2: ids S1, S2 y cada circuito recorre todas las capas', () => {
    const r = generatePipeLayoutDetailed(block, { ...base, circuitMode: 'series', circuitsPerLayer: 2 });
    expect(r.circuits.map((c) => c.id)).toEqual(['S1', 'S2']);
    for (const c of r.circuits) expect(new Set(c.points.map((q) => +q[2].toFixed(3))).size).toBeGreaterThanOrEqual(2);
  });

  it('alternar circuitos: franja 2 entra por +x y sale por -x (contraflujo); stubs sin cruces', () => {
    const r = generatePipeLayoutDetailed(block, { ...base, circuitsPerLayer: 2, alternateFlow: 'circuits' });
    const [c1, c2] = r.circuits;
    expect([c1.inletFace, c1.outletFace]).toEqual(['-x', '+x']);
    expect([c2.inletFace, c2.outletFace]).toEqual(['+x', '-x']);
    expect(c2.points[0][0]).toBeGreaterThan(8);
    expect(c2.points[c2.points.length - 1][0]).toBeLessThan(0);
  });

  it('entrada = salida en la misma cara: el alternado usa la cara opuesta con aviso', () => {
    const p = { ...base, inletFace: '-x', outletFace: '-x', circuitsPerLayer: 2, alternateFlow: 'circuits' } as PipeLayoutParams;
    const r = generatePipeLayoutDetailed(block, p);
    const c2 = r.circuits.find((c) => c.band === 1)!;
    expect([c2.inletFace, c2.outletFace]).toEqual(['+x', '+x']);
    expect(r.warnings.some((w) => /misma cara/.test(w))).toBe(true);
    expect(validatePipeLayout(block, r.circuits, p).ok).toBe(true);
  });

  it('franjas con < 2 líneas: k se reduce con aviso', () => {
    const slim = grid([makeBox('S', [8, 3.2, 2.5])]);
    const r = generatePipeLayoutDetailed(slim, { ...base, circuitsPerLayer: 6 });
    expect(r.warnings.some((w) => /se redujeron los circuitos de 6/.test(w))).toBe(true);
    expect(Math.max(...r.circuits.map((c) => c.band!)) + 1).toBeLessThan(6);
    expect(validatePipeLayout(slim, r.circuits, base).ok).toBe(true);
  });

  it('k = 1 y none: ids C{capa}.1 y caras globales (sin cambios de geometría)', () => {
    const r = generatePipeLayoutDetailed(block, base);
    expect(r.circuits.map((c) => [c.id, c.layer, c.band, c.inletFace, c.outletFace])).toEqual([
      ['C1.1', 0, 0, '-x', '+x'], ['C2.1', 1, 0, '-x', '+x'],
    ]);
  });
});
