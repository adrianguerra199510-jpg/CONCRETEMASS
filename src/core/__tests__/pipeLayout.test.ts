/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importIfc } from '../../ifc/importIfc';
import { CELL_CONCRETE, type ConcreteBody, type PipeCircuit, type PipeLayoutParams, type SoilProps, type Vec3, type VoxelGrid } from '../../shared/types';
import { makeBox } from '../box';
import { concreteDistance, generatePipeLayout, generatePipeLayoutDetailed, validatePipeLayout } from '../pipeLayout';
import { placeSensors } from '../sensors';
import { makeHollowBox, makePrism, makeTruncatedPyramid, meshVolume } from '../shapes';
import { assignStages, makeLiftStages } from '../stages';
import { voxelize } from '../voxelize';
import { makeFaces, makeInput, makeSensorSettings, makeStageSettings } from './helpers';

const noSoil: SoilProps = { enabled: false, depth: 0, density: 1800, specificHeat: 900, conductivity: 1.5, deepTemperature: 15 };
const dx = 0.25;
const params: PipeLayoutParams = {
  spacing: 1.0, layerSpacing: 1.0, cover: 0.5, runAxis: 'x', inletFace: '-x', outletFace: '+x', circuitMode: 'perLayer', stubLength: 0.5,
};

const length = (cs: PipeCircuit[]) => cs.reduce((s, c) => s + c.points.slice(1).reduce((t, p, i) => t + Math.hypot(p[0] - c.points[i][0], p[1] - c.points[i][1], p[2] - c.points[i][2]), 0), 0);
/** Todos los segmentos son ortogonales a los ejes y sin puntos repetidos. */
const orthogonal = (c: PipeCircuit) => c.points.slice(1).every((p, i) => {
  const q = c.points[i];
  return [0, 1, 2].filter((a) => Math.abs(p[a] - q[a]) > 1e-9).length === 1;
});
/** Longitud (m) de la tubería fuera del concreto (muestreo dx/8). */
function outsideLength(g: VoxelGrid, c: PipeCircuit): number {
  let out = 0;
  for (let q = 1; q < c.points.length; q++) {
    const a = c.points[q - 1], b = c.points[q];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const n = Math.max(1, Math.ceil(L / (g.dx / 8)));
    for (let m = 0; m < n; m++) {
      const t = (m + 0.5) / n;
      if (cellAt(g, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]) !== CELL_CONCRETE) out += L / n;
    }
  }
  return out;
}
function expectValid(grid: VoxelGrid, cs: PipeCircuit[], p: PipeLayoutParams = params) {
  expect(cs.length).toBeGreaterThan(0);
  for (const c of cs) expect(outsideLength(grid, c)).toBeLessThanOrEqual(2 * p.stubLength + 1e-6);
  const v = validatePipeLayout(grid, cs, p);
  expect(v.violations.slice(0, 3)).toEqual([]);
  expect(v.ok).toBe(true);
  for (const c of cs) expect(orthogonal(c)).toBe(true);
}
const grid = (bodies: ConcreteBody[], d = dx) => voxelize(bodies, d, noSoil);
const cellAt = (g: VoxelGrid, p: Vec3) => {
  const i = Math.floor((p[0] - g.origin[0]) / g.dx), j = Math.floor((p[1] - g.origin[1]) / g.dx), k = Math.floor((p[2] - g.origin[2]) / g.dx);
  if (i < 0 || j < 0 || k < 0 || i >= g.nx || j >= g.ny || k >= g.nz) return 0;
  return g.mask[i + g.nx * (j + g.ny * k)];
};

describe('shapes', () => {
  const vol = (b: ConcreteBody, d = 0.1) => grid([b], d).mask.reduce((s, m) => s + (m === CELL_CONCRETE ? 1 : 0), 0) * d ** 3;
  it('tronco de pirámide: volumen analítico', () => {
    const b = makeTruncatedPyramid('P', 10, 8, 4, 3, 4);
    // V = H/3 (A1 + A2 + sqrt(A1 A2))
    const V = (4 / 3) * (80 + 12 + Math.sqrt(80 * 12));
    expect(Math.abs(meshVolume(b) - V) / V).toBeLessThan(0.002); // caras laterales alabeadas (10/8 ≠ 4/3) triangulado
    expect(Math.abs(vol(b) - V) / V).toBeLessThan(0.03);
    expect(b.bbox).toEqual({ min: [0, 0, 0], max: [10, 8, 4] });
  });
  it('prisma triangular y en L (CW y CCW)', () => {
    const tri = makePrism('T', [[0, 0], [6, 0], [0, 4]], 3);
    expect(meshVolume(tri)).toBeCloseTo(36, 5);
    expect(Math.abs(vol(tri) - 36) / 36).toBeLessThan(0.03);
    const L: [number, number][] = [[0, 0], [8, 0], [8, 3], [3, 3], [3, 8], [0, 8]];
    const l1 = makePrism('L', L, 2), l2 = makePrism('L', L.slice().reverse(), 2);
    expect(meshVolume(l1)).toBeCloseTo(2 * (64 - 25), 5);
    expect(meshVolume(l2)).toBeCloseTo(2 * 39, 5);
    expect(Math.abs(vol(l1) - 78) / 78).toBeLessThan(0.03);
  });
  it('bloque con vacío: volumen = exterior − hueco y hueco vacío', () => {
    const b = makeHollowBox('H', 8, 8, 4, 3, 3, 2);
    expect(meshVolume(b)).toBeCloseTo(256 - 18, 5);
    const g = grid([b], 0.1);
    expect(Math.abs(vol(b) - 238) / 238).toBeLessThan(0.03);
    expect(cellAt(g, [4, 4, 2])).not.toBe(CELL_CONCRETE);
    expect(cellAt(g, [1, 1, 2])).toBe(CELL_CONCRETE);
  });
});

describe('generatePipeLayout sobre la máscara', () => {
  it('bloque 8×6×2.5: válido, 2 capas, espaciamiento y stubs', () => {
    const g = grid([makeBox('Z', [8, 6, 2.5])]);
    const t0 = performance.now();
    const cs = generatePipeLayout(g, params);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(300);
    expectValid(g, cs);
    expect(cs.map((c) => c.id)).toEqual(['C1.1', 'C2.1']);
    for (const c of cs) {
      const pts = c.points;
      expect(pts[0][0]).toBeCloseTo(-0.5, 9); // 0.5 m fuera de la cara real −x
      expect(pts[pts.length - 1][0]).toBeCloseTo(8.5, 9);
      const inner = pts.filter((p) => cellAt(g, p) === CELL_CONCRETE); // el rodeo de salida (par 2 ptos) queda fuera
      // entrada -x / salida +x (caras opuestas): nº impar de líneas, espaciamiento reducido 5/6 para terminar del lado de la salida
      const ys = [...new Set(inner.map((p) => +p[1].toFixed(6)))].sort((p, q) => p - q);
      expect(ys.length).toBe(7);
      for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeCloseTo(5 / 6, 5);
      for (const p of inner) { expect(p[0]).toBeGreaterThanOrEqual(0.5 - 1e-9); expect(p[0]).toBeLessThanOrEqual(7.5 + 1e-9); }
    }
    expect(cs[1].points[1][2] - cs[0].points[1][2]).toBeCloseTo(1.0, 9);
  });

  it('losa 8×6×0.6: con cover 0.5 no hay región factible (0 circuitos); con cover 0.2 una capa al centro', () => {
    const g = grid([makeBox('L', [8, 6, 0.6])]);
    expect(generatePipeLayout(g, params)).toEqual([]);
    const p2 = { ...params, cover: 0.2, spacing: 0.75 };
    const cs = generatePipeLayout(g, p2);
    expectValid(g, cs, p2);
    expect(cs.length).toBe(1);
    expect(cs[0].points[1][2]).toBeGreaterThan(0.2 - 1e-9);
    expect(cs[0].points[1][2]).toBeLessThan(0.4 + 1e-9);
  });

  it('modo capas 2×1.25 m: circuitos por etapa dentro de su capa', () => {
    const g = grid([makeBox('Z', [8, 6, 2.5])]);
    assignStages(g, [], makeInput({ stages: makeStageSettings({ mode: 'capas', stages: makeLiftStages(0, 2.5, 1.25, 72, 25) }) }));
    const cs = generatePipeLayout(g, { ...params, cover: 0.3, layerSpacing: 0.5 });
    expectValid(g, cs, { ...params, cover: 0.3 });
    expect(cs.every((c) => /^E[12]-C\d+\.\d+$/.test(c.id))).toBe(true);
    for (const c of cs) for (const p of c.points.slice(1, -1)) {
      const z0 = c.stage === 0 ? 0 : 1.25;
      expect(p[2]).toBeGreaterThanOrEqual(z0 + 0.3 - 1e-9);
      expect(p[2]).toBeLessThanOrEqual(z0 + 1.25 - 0.3 + 1e-9);
    }
    expect(new Set(cs.map((c) => c.stage))).toEqual(new Set([0, 1]));
  });

  it('IFC zapata + pedestal: nada fuera del concreto', async () => {
    const data = new Uint8Array(readFileSync(resolve(process.cwd(), 'samples/zapata.ifc')));
    const bodies = await importIfc(data, resolve(process.cwd(), 'node_modules/web-ifc') + '/');
    const g = grid(bodies);
    for (const mode of ['perLayer', 'series'] as const) {
      const p = { ...params, circuitMode: mode, layerSpacing: 0.75, spacing: 0.75, cover: 0.3 };
      const cs = generatePipeLayout(g, p);
      expectValid(g, cs, p);
      // sobre la cota 2.5 (pedestal 1.2×1.2) solo puede haber tubería dentro del pedestal (se excluyen los stubs)
      for (const c of cs) for (const q of c.points.slice(2, -2).filter((q) => q[2] > 2.5 + 1e-6)) {
        expect(q[0]).toBeGreaterThanOrEqual(3.4); expect(q[0]).toBeLessThanOrEqual(4.6);
        expect(q[1]).toBeGreaterThanOrEqual(2.4); expect(q[1]).toBeLessThanOrEqual(3.6);
      }
    }
  });

  it('tronco de pirámide 10×8 → 4×3, H 4: cada capa se adapta a su sección', () => {
    const g = grid([makeTruncatedPyramid('P', 10, 8, 4, 3, 4)]);
    const p = { ...params, cover: 0.4, spacing: 0.8, layerSpacing: 0.8 };
    const cs = generatePipeLayout(g, p);
    expectValid(g, cs, p);
    const ext = (z: number) => { // semiancho x de la sección a cota z
      const f = z / 4; return (10 + (4 - 10) * f) / 2;
    };
    for (const c of cs) for (const q of c.points.slice(1, -1)) expect(Math.abs(q[0] - 5)).toBeLessThanOrEqual(ext(q[2]) - 0.4 / Math.SQRT2 + 1e-9);
    const zs = new Set(cs.flatMap((c) => c.points.slice(1, -1).map((q) => +q[2].toFixed(4))));
    expect(zs.size).toBeGreaterThan(2);
    const series = generatePipeLayout(g, { ...p, circuitMode: 'series' });
    expectValid(g, series, p);
  });

  it('prismas triangular y en L', () => {
    const p = { ...params, cover: 0.4, spacing: 0.8, layerSpacing: 0.8 };
    for (const poly of [[[0, 0], [12, 0], [0, 9]], [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]]] as [number, number][][]) {
      const g = grid([makePrism('P', poly, 3)]);
      for (const mode of ['perLayer', 'series'] as const)
        for (const runAxis of ['x', 'y'] as const) {
          const q = { ...p, circuitMode: mode, runAxis, inletFace: runAxis === 'x' ? '-x' as const : '-y' as const, outletFace: runAxis === 'x' ? '+x' as const : '+y' as const };
          expectValid(g, generatePipeLayout(g, q), q);
        }
    }
  });

  it('bloque 8×8×4 con vacío 3×3×2: ningún punto en el hueco ni a menos de cover de él', () => {
    const g = grid([makeHollowBox('H', 8, 8, 4, 3, 3, 2)]);
    const p = { ...params, cover: 0.5, spacing: 0.75, layerSpacing: 0.75 };
    for (const mode of ['perLayer', 'series'] as const) {
      const q = { ...p, circuitMode: mode };
      const cs = generatePipeLayout(g, q);
      expectValid(g, cs, q);
      for (const c of cs) for (let i = 1; i < c.points.length - 2; i++) {
        const a = c.points[i], b = c.points[i + 1];
        const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 0.05);
        for (let m = 0; m <= n; m++) {
          const pt = [0, 1, 2].map((ax) => a[ax] + ((b[ax] - a[ax]) * m) / n);
          // distancia (caja) al hueco [2.5,5.5]×[2.5,5.5]×[1,3]
          const dd = Math.hypot(...[[2.5, 5.5], [2.5, 5.5], [1, 3]].map(([lo, hi], ax) => Math.max(lo - pt[ax], 0, pt[ax] - hi)));
          expect(dd).toBeGreaterThanOrEqual(0.5 - dx / 2 - 1e-9);
        }
      }
    }
  });

  it('stubs: primer/último punto a stubLength de la superficie real; segmentos de stub rectos', () => {
    const g = grid([makeTruncatedPyramid('P', 10, 8, 4, 3, 4)]);
    const p = { ...params, cover: 0.4, spacing: 0.8, layerSpacing: 0.8 };
    const cs = generatePipeLayout(g, p);
    for (const c of cs) {
      const s0 = c.points[0], e0 = c.points[1];
      expect(cellAt(g, s0)).not.toBe(CELL_CONCRETE);
      expect(s0[1]).toBeCloseTo(e0[1], 9);
      expect(s0[2]).toBeCloseTo(e0[2], 9);
      // retrocediendo desde s0 hacia +x se entra a concreto a 0.5 m (superficie vertical o inclinada: a ≥ 0.5)
      let d = 0;
      while (cellAt(g, [s0[0] + d, s0[1], s0[2]]) !== CELL_CONCRETE && d < 20) d += 0.01;
      expect(d).toBeGreaterThanOrEqual(p.stubLength - 0.03);
      expect(d).toBeLessThan(p.stubLength + 0.03 + dx); // inclinada: la superficie voxelizada es escalonada
    }
  });

  it('series: un circuito por componente conexa; inlet +z y runAxis y', () => {
    const g = grid([makeBox('Z', [8, 6, 2.5])]);
    const s = generatePipeLayout(g, { ...params, circuitMode: 'series' });
    expectValid(g, s);
    expect(s.length).toBe(1);
    expect(new Set(s[0].points.slice(1, -1).map((p) => +p[2].toFixed(6))).size).toBe(2);
    const z = generatePipeLayout(g, { ...params, inletFace: '+z' });
    expectValid(g, z);
    const top = z[z.length - 1]; // las capas inferiores no pueden subir sin cruzar: salen por otra cara
    expect(top.points[0][2]).toBeCloseTo(3.0, 9);
    expect(top.points[0][0]).toBeCloseTo(top.points[1][0], 9);
    expect(top.points[0][1]).toBeCloseTo(top.points[1][1], 9);
    const y = generatePipeLayout(g, { ...params, runAxis: 'y', inletFace: '-y', outletFace: '+y' });
    expectValid(g, y);
    expect(y[0].points[0][1]).toBeCloseTo(-0.5, 9);
    expect(y[0].points[y[0].points.length - 1][1]).toBeCloseTo(6.5, 9);
  });

  it('validatePipeLayout detecta una tubería fuera del concreto', () => {
    const g = grid([makeBox('Z', [8, 6, 2.5])]);
    const bad: PipeCircuit = { id: 'X', points: [[-1, 3, 1], [0.1, 3, 1], [0.1, 3, 2], [4, 3, 2], [9, 3, 2], [9.5, 3, 2]] };
    const v = validatePipeLayout(g, [bad], params);
    expect(v.ok).toBe(false);
    expect(v.violations.length).toBeGreaterThan(0);
  });

  it('concreteDistance: distancia al centro del no-concreto', () => {
    const g = grid([makeBox('Z', [2, 2, 2])]);
    const d = concreteDistance(g);
    // celda de esquina del bloque: vecino de aire a 1 celda
    expect(Math.min(...Array.from(d).filter((v) => v > 0))).toBeCloseTo(dx, 9);
    expect(Math.max(...d)).toBeCloseTo(4 * dx, 9);
  });
});

describe('entradas/salidas en distintas caras y ejes (sin cruces, despeje dmin)', () => {
  const g = grid([makeBox('Z', [8, 6, 2.5])]);
  const faces = ['-x', '+x', '-y', '+y'] as const;
  for (const runAxis of ['x', 'y'] as const)
    for (const inletFace of faces)
      for (const outletFace of faces)
        for (const circuitMode of ['perLayer', 'series'] as const)
          it(`runAxis ${runAxis}, ${inletFace} -> ${outletFace}, ${circuitMode}`, () => {
            const q = { ...params, runAxis, inletFace, outletFace, circuitMode };
            const r = generatePipeLayoutDetailed(g, q);
            expectValid(g, r.circuits, q);
            // entrada y salida ambas sobre el eje de apilado: el barrido las deja en lados opuestos (perLayer) o según la paridad del nº de capas (series); si no coinciden, se avisa y se desplaza, nunca se cruza
            const bAxis = runAxis === 'x' ? 'y' : 'x';
            if (inletFace[1] !== bAxis || outletFace[1] !== bAxis || (circuitMode === 'perLayer' && inletFace !== outletFace)) expect(r.warnings).toEqual([]);
          });
});

describe('placeSensors en formas no rectangulares', () => {
  const faces = makeFaces({ '-x': 'expuesta', '+x': 'expuesta', '-y': 'expuesta', '+y': 'expuesta', '+z': 'expuesta', '-z': 'expuesta' });
  const ss = makeSensorSettings({ surfaceDepth: 0.05 });
  const check = (g: VoxelGrid, cs: PipeCircuit[]) => {
    const sensors = placeSensors(g, faces, cs, ss);
    for (const s of sensors) if (s.role !== 'ambiente' && s.role !== 'aguaEntrada' && s.role !== 'aguaSalida') expect(cellAt(g, s.position)).toBe(CELL_CONCRETE);
    return sensors;
  };
  it('pirámide truncada', () => {
    const g = grid([makeTruncatedPyramid('P', 10, 8, 4, 3, 4)]);
    const cs = generatePipeLayout(g, { ...params, cover: 0.4, spacing: 0.8, layerSpacing: 0.8 });
    const sensors = check(g, cs);
    const core = sensors.find((s) => s.role === 'nucleo')!;
    const top = sensors.find((s) => s.role === 'superficieSuperior')!;
    expect(top.position[0]).toBeCloseTo(core.position[0], 6);
    // bajo la cara real: la columna (x,y) del núcleo termina en su cota superior de celdas
    let zTop = NaN;
    for (let k = g.nz - 1; k >= 0; k--) { const i = Math.floor((top.position[0] - g.origin[0]) / dx), j = Math.floor((top.position[1] - g.origin[1]) / dx); if (g.mask[i + g.nx * (j + g.ny * k)] === CELL_CONCRETE) { zTop = g.origin[2] + (k + 1) * dx; break; } }
    expect(top.position[2]).toBeCloseTo(zTop - 0.05, 6);
  });
  it('bloque hueco: núcleo lejos del hueco', () => {
    const g = grid([makeHollowBox('H', 8, 8, 4, 3, 3, 2)]);
    const hole = (pos: Vec3) => Math.hypot(...[[2.5, 5.5], [2.5, 5.5], [1, 3]].map(([lo, hi], ax) => Math.max(lo - pos[ax], 0, pos[ax] - hi)));
    // sin tuberías: el núcleo es el punto más alejado de todas las superficies, incluida la del hueco
    const core0 = check(g, []).find((s) => s.role === 'nucleo')!;
    expect(hole(core0.position)).toBeGreaterThan(1.0);
    // con tuberías (fuentes de pérdida) sigue dentro del concreto y fuera del hueco
    const cs = generatePipeLayout(g, { ...params, spacing: 0.75, layerSpacing: 0.75 });
    const core = check(g, cs).find((s) => s.role === 'nucleo')!;
    expect(hole(core.position)).toBeGreaterThan(0.25);
  });
});

// Forma sintética equivalente a un cabezal de pilotes: losa 24×19×3.5 m + tronco de pirámide encima (base 19×16 m, tope 13.5×13 m,
// 2.5 m). Reproduce dos defectos: (1) un circuito que no podía ubicar su salida perdía TODOS sus segmentos en silencio, porque el
// segmento retirado seguía como obstáculo adyacente; (2) escalones de 0.125 m del BFS al empalmar con el tramo violaban el despeje.
describe('cabezal sintético (losa + tronco de pirámide)', () => {
  const g = voxelize([makeBox('Losa', [24, 19, 3.5]), makeTruncatedPyramid('Dado', 19, 16, 13.5, 13, 2.5, [2.5, 1.5, 3.5])], 0.25, noSoil);
  const base: PipeLayoutParams = { spacing: 0.75, layerSpacing: 0.75, cover: 0.3, runAxis: 'x', inletFace: '-x', outletFace: '+x', circuitMode: 'series', stubLength: 1 };
  const zLevels = (cs: PipeCircuit[]) => new Set(cs.flatMap((c) => c.points.map((p) => p[2].toFixed(2))));

  it('series -x→+x: ninguna capa se pierde (longitud ≥ 90 % del modo perLayer) y valida', () => {
    const series = generatePipeLayoutDetailed(g, base);
    const per = generatePipeLayoutDetailed(g, { ...base, circuitMode: 'perLayer' });
    expect(length(series.circuits)).toBeGreaterThan(0.9 * length(per.circuits));
    expect(zLevels(series.circuits).size).toBeGreaterThanOrEqual(7);
    expect(validatePipeLayout(g, series.circuits, base).ok).toBe(true);
    // el recorte de circuitos queda informado
    expect(series.warnings.some((w) => /recortó|desplazó/.test(w))).toBe(true);
  });

  it('series con entrada +z y salida -x: sin violaciones de despeje (escalones del BFS)', () => {
    const p = { ...base, inletFace: '+z', outletFace: '-x' } as PipeLayoutParams;
    const r = generatePipeLayoutDetailed(g, p);
    expect(validatePipeLayout(g, r.circuits, p).violations).toEqual([]);
    expect(length(r.circuits)).toBeGreaterThan(0.9 * length(generatePipeLayout(g, { ...p, circuitMode: 'perLayer' })));
  });

  it('matriz de ejes, caras y recubrimientos: todo válido y sin circuitos minúsculos', () => {
    for (const runAxis of ['x', 'y'] as const)
      for (const circuitMode of ['perLayer', 'series'] as const)
        for (const [inletFace, outletFace] of [['-x', '+x'], ['-x', '-y'], ['-x', '-x']] as const)
          for (const cover of [0.3, 0.5]) {
            const p = { ...base, runAxis, circuitMode, inletFace, outletFace, cover } as PipeLayoutParams;
            const cs = generatePipeLayout(g, p);
            expect(cs.length).toBeGreaterThan(0);
            expect(validatePipeLayout(g, cs, p).ok).toBe(true);
            for (const c of cs) expect(length([c])).toBeGreaterThan(20);
          }
  });
});
