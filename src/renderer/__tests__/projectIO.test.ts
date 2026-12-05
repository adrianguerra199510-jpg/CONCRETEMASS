import { describe, expect, it } from 'vitest';
import { deserializeProject, serializeProject } from '../projectIO';
import { syntheticProject } from './fixtures';

describe('serialización de proyecto', () => {
  it('ida y vuelta conserva typed arrays e Infinity', () => {
    const p = syntheticProject();
    const q = deserializeProject(serializeProject(p));
    expect(q.bodies[0].positions).toBeInstanceOf(Float32Array);
    expect(q.bodies[0].indices).toBeInstanceOf(Uint32Array);
    expect(Array.from(q.bodies[0].positions)).toEqual(Array.from(p.bodies[0].positions));
    expect(Array.from(q.bodies[0].indices)).toEqual(Array.from(p.bodies[0].indices));
    expect(q.faces[5].formworkRemovalH).toBe(Infinity);
    expect(q).toEqual(p);
  });
  it('rechaza archivos inválidos', () => {
    expect(() => deserializeProject('{"a":1}')).toThrow();
    expect(() => deserializeProject('no json')).toThrow();
  });
});
