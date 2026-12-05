import { describe, expect, it } from 'vitest';
import { CELL_AIR, CELL_CONCRETE, CELL_SOIL, type PipeLayoutParams, type SoilProps } from '../../shared/types';
import { makeBox } from '../box';
import { generatePipeLayout } from '../pipeLayout';
import { cellIndex, concreteBBox, voxelize } from '../voxelize';

const noSoil: SoilProps = { enabled: false, depth: 0, density: 1800, specificHeat: 900, conductivity: 1.5, deepTemperature: 15 };
const soil15: SoilProps = { ...noSoil, enabled: true, depth: 1.5 };
const count = (m: Uint8Array, v: number) => m.reduce((s, x) => s + (x === v ? 1 : 0), 0);

describe('makeBox', () => {
  it('prisma cerrado con 12 triángulos y normales hacia afuera', () => {
    const b = makeBox('B', [2, 3, 4], [1, 1, 1]);
    expect(b.indices.length / 3).toBe(12);
    expect(b.bbox).toEqual({ min: [1, 1, 1], max: [3, 4, 5] });
    expect(b.selected).toBe(true);
    expect(b.source).toBe('box');
    const c = [2, 2.5, 3];
    const P = b.positions;
    let vol = 0;
    for (let t = 0; t < b.indices.length; t += 3) {
      const v = [0, 1, 2].map((q) => [0, 1, 2].map((a) => P[3 * b.indices[t + q] + a]));
      const u = [0, 1, 2].map((a) => v[1][a] - v[0][a]);
      const w = [0, 1, 2].map((a) => v[2][a] - v[0][a]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const d = [0, 1, 2].map((a) => v[0][a] - c[a]);
      expect(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]).toBeGreaterThan(0);
      vol += (v[0][0] * n[0] + v[0][1] * n[1] + v[0][2] * n[2]) / 6;
    }
    expect(vol).toBeCloseTo(24, 6);
    expect(makeBox('x', [1, 1, 1]).id).not.toBe(makeBox('x', [1, 1, 1]).id);
  });
});

describe('voxelize', () => {
  it('caja 2x3x4: volumen 24 m3 +-2 %, bbox y margen de aire', () => {
    const dx = 0.1;
    const g = voxelize([makeBox('B', [2, 3, 4])], dx, noSoil);
    const n = count(g.mask, CELL_CONCRETE);
    expect(Math.abs(n * dx ** 3 - 24) / 24).toBeLessThan(0.02);
    const bb = concreteBBox(g);
    for (let a = 0; a < 3; a++) {
      expect(bb.min[a]).toBeCloseTo(0, 9);
      expect(bb.max[a]).toBeCloseTo([2, 3, 4][a], 9);
    }
    expect(g.soilLayers).toBe(0);
    expect(g.nx).toBe(22);
    // margen de aire
    for (let j = 0; j < g.ny; j++)
      for (let k = 0; k < g.nz; k++) {
        expect(g.mask[cellIndex(g, 0, j, k)]).toBe(CELL_AIR);
        expect(g.mask[cellIndex(g, g.nx - 1, j, k)]).toBe(CELL_AIR);
      }
    for (let i = 0; i < g.nx; i++) for (let j = 0; j < g.ny; j++) expect(g.mask[cellIndex(g, i, j, 0)]).toBe(CELL_AIR);
  });

  it('ignora cuerpos no seleccionados', () => {
    const b = makeBox('B', [1, 1, 1]);
    b.selected = false;
    const c = makeBox('C', [1, 1, 1], [5, 0, 0]);
    const g = voxelize([b, c], 0.25, noSoil);
    expect(count(g.mask, CELL_CONCRETE)).toBe(64);
    expect(concreteBBox(g).min[0]).toBeCloseTo(5, 9);
  });

  it('dos cajas que se tocan', () => {
    const g = voxelize([makeBox('A', [2, 2, 2]), makeBox('B', [2, 2, 2], [2, 0, 0])], 0.25, noSoil);
    expect(count(g.mask, CELL_CONCRETE)).toBe(16 * 8 * 8);
    expect(concreteBBox(g).max[0]).toBeCloseTo(4, 9);
  });

  it('con suelo: capas, extension en planta y sin pisar concreto', () => {
    const dx = 0.25;
    const g = voxelize([makeBox('B', [8, 6, 2.5])], dx, soil15);
    expect(g.soilLayers).toBe(6);
    const bb = concreteBBox(g);
    expect(bb.min[2]).toBeCloseTo(0, 9);
    expect(bb.max[2]).toBeCloseTo(2.5, 9);
    expect(count(g.mask, CELL_CONCRETE)).toBe(32 * 24 * 10);
    // concreto: 8x6 +- 1.5 m => 20 x 18 m... en celdas (8+3)/0.25=44 x (6+3)/0.25=36 por 6 capas
    expect(count(g.mask, CELL_SOIL)).toBe(44 * 36 * 6);
    expect(g.nx).toBe(44 + 2);
    expect(g.nz).toBe(1 + 6 + 10 + 1);
    // la capa de suelo mas alta esta justo bajo el concreto; debajo hay 1 capa de aire
    const kTop = 6;
    expect(g.mask[cellIndex(g, 1 + 6 + 1, 1 + 6 + 1, kTop)]).toBe(CELL_SOIL);
    expect(g.mask[cellIndex(g, 1 + 6 + 1, 1 + 6 + 1, kTop + 1)]).toBe(CELL_CONCRETE);
    expect(g.mask[cellIndex(g, 5, 5, 0)]).toBe(CELL_AIR);
    expect(g.mask[cellIndex(g, 0, 5, 3)]).toBe(CELL_AIR);
    expect(g.origin[2]).toBeCloseTo(-7 * dx, 9);
  });
});

describe('generatePipeLayout', () => {
  const dx = 0.25;
  const grid = voxelize([makeBox('Z', [8, 6, 2.5])], dx, noSoil);
  const bb = concreteBBox(grid);
  const params: PipeLayoutParams = {
    spacing: 1.0, layerSpacing: 1.0, cover: 0.5, runAxis: 'x', inletFace: '-x', outletFace: '+x',
    circuitMode: 'perLayer', stubLength: 0.5,
  };

  it('perLayer: capas, espaciamiento, dominio y stubs', () => {
    const cs = generatePipeLayout(grid, params);
    expect(cs.length).toBe(2); // altura util 1.5 -> floor(1.5)+1 = 2
    expect(cs.map((c) => c.id)).toEqual(['C1.1', 'C2.1']);
    for (const c of cs) {
      const pts = c.points;
      expect(pts[0][0]).toBeCloseTo(bb.min[0] - 0.5, 9);
      expect(pts[pts.length - 1][0]).toBeCloseTo(bb.max[0] + 0.5, 9);
      const inner = pts.filter((p) => p[0] >= bb.min[0] && p[0] <= bb.max[0] && p[1] >= bb.min[1] && p[1] <= bb.max[1]);
      for (const p of inner) {
        for (let a = 0; a < 3; a++) {
          expect(p[a]).toBeGreaterThanOrEqual(bb.min[a] + 0.5 - 1e-9);
          expect(p[a]).toBeLessThanOrEqual(bb.max[a] - 0.5 + 1e-9);
        }
      }
      // sin duplicados consecutivos y segmentos ortogonales a los ejes
      for (let i = 1; i < pts.length; i++) {
        const d = [0, 1, 2].map((a) => Math.abs(pts[i][a] - pts[i - 1][a]) > 1e-9);
        expect(d.filter(Boolean).length).toBe(1);
      }
      // espaciamiento entre tramos (y distintos de los internos)
      // paridad: entrada -x y salida +x en caras opuestas => nº impar de líneas (7), espaciamiento reducido 5/6 (ARQUITECTURA 3.1b)
      const ys = [...new Set(inner.map((p) => +p[1].toFixed(6)))].sort((p, q) => p - q);
      expect(ys.length).toBe(7);
      for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeCloseTo(5 / 6, 5);
      expect((ys[0] - 0.5 + (bb.max[1] - 0.5 - ys[6]))).toBeCloseTo(0, 9); // centrado
    }
    const zs = cs.map((c) => c.points[1][2]);
    expect(zs[1] - zs[0]).toBeCloseTo(1.0, 9);
    expect((zs[0] - 0.5 - bb.min[2]) - (bb.max[2] - 0.5 - zs[1])).toBeCloseTo(0, 9);
  });

  it('series: un circuito que recorre las capas', () => {
    const cs = generatePipeLayout(grid, { ...params, circuitMode: 'series' });
    expect(cs.length).toBe(1);
    const pts = cs[0].points;
    const zset = new Set(pts.map((p) => +p[2].toFixed(6)));
    expect(zset.size).toBe(2);
    expect(pts[0][2]).toBeLessThan(pts[pts.length - 1][2]);
    expect(pts[0][0]).toBeCloseTo(bb.min[0] - 0.5, 9);
    expect(pts[pts.length - 1][0]).toBeCloseTo(bb.max[0] + 0.5, 9);
    for (let i = 1; i < pts.length; i++) {
      const d = [0, 1, 2].map((a) => Math.abs(pts[i][a] - pts[i - 1][a]) > 1e-9);
      expect(d.filter(Boolean).length).toBe(1);
    }
  });

  it('inlet +z produce stub vertical', () => {
    const cs = generatePipeLayout(grid, { ...params, inletFace: '+z' });
    // la capa superior sale por la cara +z; las inferiores no pueden subir sin cruzar la capa de arriba y salen por otra cara
    const top = cs[cs.length - 1];
    const [s, p] = top.points;
    expect(s[0]).toBeCloseTo(p[0], 9);
    expect(s[1]).toBeCloseTo(p[1], 9);
    expect(s[2]).toBeCloseTo(bb.max[2] + 0.5, 9);
  });

  it('runAxis y con inlet -y', () => {
    const cs = generatePipeLayout(grid, { ...params, runAxis: 'y', inletFace: '-y', outletFace: '+y' });
    const pts = cs[0].points;
    expect(pts[0][1]).toBeCloseTo(bb.min[1] - 0.5, 9);
    expect(pts[pts.length - 1][1]).toBeCloseTo(bb.max[1] + 0.5, 9);
  });
});
