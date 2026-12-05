import { describe, expect, it } from 'vitest';
import {
  ICR_CAP_NODAL,
  NodalCumulativeMin,
  buildNodeMap,
  buildSurfaceSampler,
  crackingRgbInto,
  elemToNodes,
  elemToNodesIcr,
  icrSmoothRgbInto,
  nodeIndex,
  sampleNodal,
  sampleSurface,
} from '../viewer/smoothField';
import type { ElemGridSpec } from '../viewer/smoothField';

const g: ElemGridSpec = { origin: [1, 2, 3], size: 0.5, nx: 4, ny: 3, nz: 5 };
const nElem = g.nx * g.ny * g.nz;
const eIdx = (i: number, j: number, k: number) => i + g.nx * (j + g.ny * k);
const centre = (i: number, j: number, k: number): [number, number, number] => [
  g.origin[0] + (i + 0.5) * g.size,
  g.origin[1] + (j + 0.5) * g.size,
  g.origin[2] + (k + 0.5) * g.size,
];

describe('mapa elemento → nodo (CSR)', () => {
  const map = buildNodeMap(g);
  it('cuenta de nodos y de vecinos: 8 interior, 4 arista, 2 cara... 1 esquina', () => {
    expect(map.nNodes).toBe((g.nx + 1) * (g.ny + 1) * (g.nz + 1));
    const cnt = (i: number, j: number, k: number) => {
      const n = nodeIndex(map.nnx, map.nny, i, j, k);
      return map.start[n + 1] - map.start[n];
    };
    expect(cnt(2, 1, 2)).toBe(8);
    expect(cnt(0, 0, 0)).toBe(1);
    expect(cnt(0, 1, 2)).toBe(4);
    expect(cnt(g.nx, 0, 2)).toBe(2);
    expect(map.elems.length).toBe(8 * nElem);
  });
});

describe('promedio a nodos', () => {
  const map = buildNodeMap(g);
  // Campo lineal f = 3 + 2x − 1.5y + 0.7z evaluado en el centro de cada elemento
  const f = (x: number, y: number, z: number) => 3 + 2 * x - 1.5 * y + 0.7 * z;
  const elem = new Float32Array(nElem);
  for (let k = 0; k < g.nz; k++) for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) elem[eIdx(i, j, k)] = f(...centre(i, j, k));

  it('un campo lineal se reproduce exacto en los nodos interiores', () => {
    const nodal = elemToNodes(map, elem, new Float32Array(map.nNodes));
    for (let k = 1; k < g.nz; k++)
      for (let j = 1; j < g.ny; j++)
        for (let i = 1; i < g.nx; i++) {
          const n = nodeIndex(map.nnx, map.nny, i, j, k);
          const x = g.origin[0] + i * g.size;
          const y = g.origin[1] + j * g.size;
          const z = g.origin[2] + k * g.size;
          expect(nodal[n]).toBeCloseTo(f(x, y, z), 4);
        }
  });

  it('interpolación trilineal: reproduce el campo lineal en cualquier punto de las celdas interiores', () => {
    const nodal = elemToNodes(map, elem, new Float32Array(map.nNodes));
    // dentro de [origin+h, origin+(n−1)h]: todos los nodos de la celda son interiores
    const pts: [number, number, number][] = [
      [1 + 0.5 * 1.23, 2 + 0.5 * 1.61, 3 + 0.5 * 1.9],
      [1 + 0.5 * 2.5, 2 + 0.5 * 1.1, 3 + 0.5 * 3.77],
      [1 + 0.5 * 3.0, 2 + 0.5 * 2.0, 3 + 0.5 * 4.0],
    ];
    for (const p of pts) expect(sampleNodal(nodal, g, p[0], p[1], p[2])).toBeCloseTo(f(...p), 4);
  });

  it('sampleSurface (sampler precalculado) coincide con sampleNodal y fuera de la malla da NaN', () => {
    const nodal = elemToNodes(map, elem, new Float32Array(map.nNodes));
    const P = [1.7, 2.9, 4.1, 2.0, 3.3, 5.2, 1.0, 2.0, 3.0, 99, 0, 0];
    const s = buildSurfaceSampler(P, g);
    const out = sampleSurface(nodal, s, new Float32Array(4));
    for (let v = 0; v < 3; v++) expect(out[v]).toBeCloseTo(sampleNodal(nodal, g, P[3 * v], P[3 * v + 1], P[3 * v + 2]), 5);
    expect(out[3]).toBeNaN();
    expect(sampleNodal(nodal, g, 99, 0, 0)).toBeNaN();
  });

  it('elementos inactivos/NaN se excluyen del promedio y no contaminan', () => {
    const e2 = Float32Array.from(elem);
    e2[eIdx(1, 1, 1)] = NaN;
    const nodal = elemToNodes(map, e2, new Float32Array(map.nNodes));
    // nodo (1,1,1) toca los elementos (0..1,0..1,0..1): 7 válidos
    const n = nodeIndex(map.nnx, map.nny, 1, 1, 1);
    let s = 0;
    for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) if (!(i === 1 && j === 1 && k === 1)) s += elem[eIdx(i, j, k)];
    expect(nodal[n]).toBeCloseTo(s / 7, 4);
    // un nodo cuyos elementos son todos NaN es NaN
    const all = new Float32Array(nElem).fill(NaN);
    all[eIdx(3, 2, 4)] = 5;
    const nn = elemToNodes(map, all, new Float32Array(map.nNodes));
    expect(nn[nodeIndex(map.nnx, map.nny, 0, 0, 0)]).toBeNaN();
    expect(nn[nodeIndex(map.nnx, map.nny, 4, 3, 5)]).toBe(5);
  });

  it('ponderación por volumen', () => {
    const v = new Float32Array(nElem).fill(1);
    const e = new Float32Array(nElem).fill(0);
    e[eIdx(0, 0, 0)] = 10;
    v[eIdx(0, 0, 0)] = 3; // pesa 3 contra 1
    const nodal = elemToNodes(map, e, new Float32Array(map.nNodes), v);
    // nodo (1,1,1): 8 elementos, uno de valor 10 y peso 3, siete de valor 0 y peso 1 → 30/10 = 3
    expect(nodal[nodeIndex(map.nnx, map.nny, 1, 1, 1)]).toBeCloseTo(3, 6);
  });

  it('un valor centrado en un elemento aislado queda entre nodos y celdas vecinas en el muestreo (sin saltos)', () => {
    // El valor en el centro de la celda de un elemento aislado (rodeado de NaN) es el de ese elemento
    const e = new Float32Array(nElem).fill(NaN);
    e[eIdx(1, 1, 1)] = 7;
    const nodal = elemToNodes(map, e, new Float32Array(map.nNodes));
    const c = centre(1, 1, 1);
    expect(sampleNodal(nodal, g, c[0], c[1], c[2])).toBeCloseTo(7, 5);
  });
});

describe('I_cr nodal sin artefactos de 99', () => {
  const map = buildNodeMap({ nx: 2, ny: 1, nz: 1 });
  it('un elemento sin tracción (99) cuenta como el tope, no como 99', () => {
    const icr = Float32Array.from([2, 99]); // dos elementos que comparten 4 nodos
    const out = elemToNodesIcr(map, icr, new Float32Array(map.nNodes));
    const n = nodeIndex(map.nnx, map.nny, 1, 0, 0); // nodo compartido
    // media armónica de 2 y tope 6: 1/((1/2 + 1/6)/2) = 3
    expect(out[n]).toBeCloseTo(3, 5);
    // el promedio aritmético ingenuo habría dado 50.5
    expect(out[n]).toBeLessThan(ICR_CAP_NODAL + 1e-6);
    for (let k = 0; k < out.length; k++) expect(out[k]).toBeLessThanOrEqual(ICR_CAP_NODAL + 1e-6);
  });
  it('todo sin tracción → tope; valores ≤ tope se conservan; NaN excluido', () => {
    const o1 = elemToNodesIcr(map, Float32Array.from([99, 99]), new Float32Array(map.nNodes));
    expect(o1[0]).toBeCloseTo(ICR_CAP_NODAL, 5);
    const o2 = elemToNodesIcr(map, Float32Array.from([1.2, NaN]), new Float32Array(map.nNodes));
    expect(o2[nodeIndex(map.nnx, map.nny, 1, 0, 0)]).toBeCloseTo(1.2, 5);
    expect(o2[nodeIndex(map.nnx, map.nny, 2, 0, 0)]).toBeNaN();
  });
  it('el nodo rojo (I_cr < 1) se conserva junto a un elemento sin tracción: 1/⟨1/I⟩ < 1.0 solo si la demanda lo exige', () => {
    const o = elemToNodesIcr(map, Float32Array.from([0.5, 99]), new Float32Array(map.nNodes));
    // 1/((2 + 1/6)/2) = 0.923
    expect(o[nodeIndex(map.nnx, map.nny, 1, 0, 0)]).toBeCloseTo(1 / ((2 + 1 / 6) / 2), 5);
  });
});

describe('fisuración acumulada por nodo', () => {
  it('mínimo en el tiempo por nodo, monótono no creciente', () => {
    const map = buildNodeMap({ nx: 2, ny: 1, nz: 1 });
    const snaps = [Float32Array.from([3, 3]), Float32Array.from([2, 5]), Float32Array.from([2.5, 1.5]), Float32Array.from([4, 4])];
    const cum = new NodalCumulativeMin(snaps.length, map.nNodes, (k, out) => elemToNodesIcr(map, snaps[k], out));
    const shared = nodeIndex(map.nnx, map.nny, 1, 0, 0);
    const series = snaps.map((_, k) => cum.at(k)[shared]);
    // nodal compartido: k0 → 3; k1 → 2 y 5 → 1/((0.5+0.2)/2)=2.857 → min 2.857; k2 → 1/((0.4+0.667)/2)=1.875; k3 → 4 (no sube)
    expect(series[0]).toBeCloseTo(3, 5);
    expect(series[1]).toBeCloseTo(1 / ((0.5 + 0.2) / 2), 4);
    expect(series[2]).toBeCloseTo(1 / ((1 / 2.5 + 1 / 1.5) / 2), 4);
    expect(series[3]).toBeCloseTo(series[2], 6);
    for (let k = 1; k < series.length; k++) expect(series[k]).toBeLessThanOrEqual(series[k - 1] + 1e-6);
  });
  it('atPos combina el acumulado con el instante interpolado', () => {
    const map = buildNodeMap({ nx: 1, ny: 1, nz: 1 });
    const snaps = [Float32Array.from([3]), Float32Array.from([1.2])];
    const cum = new NodalCumulativeMin(2, map.nNodes, (k, out) => elemToNodesIcr(map, snaps[k], out));
    const inst = new Float32Array(map.nNodes).fill(2); // instante entre snapshots 0 y 1
    const out = cum.atPos(0, inst, new Float32Array(map.nNodes));
    expect(out[0]).toBeCloseTo(2, 6);
    const out2 = cum.atPos(1, new Float32Array(map.nNodes).fill(4), new Float32Array(map.nNodes));
    expect(out2[0]).toBeCloseTo(1.2, 5);
  });
});

describe('mapas de color', () => {
  const c = new Float32Array(3);
  it('I_cr continuo: rojo < 0.9, verde > 1.95, transición continua en 1.0', () => {
    icrSmoothRgbInto(0.5, c, 0);
    expect(c[0]).toBeCloseTo(0.84, 1);
    icrSmoothRgbInto(3, c, 0);
    expect(c[1]).toBeGreaterThan(0.55);
    icrSmoothRgbInto(0.999, c, 0);
    const a = [...c];
    icrSmoothRgbInto(1.001, c, 0);
    expect(Math.abs(a[0] - c[0]) + Math.abs(a[1] - c[1]) + Math.abs(a[2] - c[2])).toBeLessThan(0.02);
  });
  it('Fisuración: rojo < 1, naranja entre 1 y el criterio, neutro por encima; borde suave', () => {
    crackingRgbInto(0.6, 1.45, c, 0);
    expect(c[0]).toBeCloseTo(0.839, 2);
    expect(c[1]).toBeCloseTo(0.157, 2);
    crackingRgbInto(1.25, 1.45, c, 0);
    expect(c[0]).toBeCloseTo(0.941, 2); // naranja f08a1c
    expect(c[1]).toBeCloseTo(0.541, 2);
    crackingRgbInto(2.5, 1.45, c, 0);
    expect(c[0]).toBeCloseTo(0.86, 5);
    crackingRgbInto(1.0, 1.45, c, 0);
    const mid = c[1];
    expect(mid).toBeGreaterThan(0.157);
    expect(mid).toBeLessThan(0.541); // mezcla rojo-naranja en el umbral
  });
});
