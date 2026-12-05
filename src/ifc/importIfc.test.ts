/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importIfc } from './importIfc';

describe('importIfc', () => {
  it('samples/zapata.ifc: zapata y pedestal con Z arriba', async () => {
    const data = new Uint8Array(readFileSync(resolve(process.cwd(), 'samples/zapata.ifc')));
    const wasm = resolve(process.cwd(), 'node_modules/web-ifc') + '/';
    const bodies = await importIfc(data, wasm);
    expect(bodies.length).toBe(2);
    const z = bodies.find((b) => b.name === 'Zapata Z-1')!;
    const p = bodies.find((b) => b.name === 'Pedestal P-1')!;
    expect(z.ifcType).toBe('IFCFOOTING');
    expect(p.ifcType).toBe('IFCCOLUMN');
    expect(z.selected && p.selected).toBe(true);
    expect(z.source).toBe('ifc');
    const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 4));
    near(z.bbox.min, [0, 0, 0]);
    near(z.bbox.max, [8, 6, 2.5]);
    near(p.bbox.min, [3.4, 2.4, 2.5]);
    near(p.bbox.max, [4.6, 3.6, 4.0]);
    expect(z.indices.length % 3).toBe(0);
  });
});
