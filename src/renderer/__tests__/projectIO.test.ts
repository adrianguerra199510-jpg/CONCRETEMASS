import { describe, expect, it } from 'vitest';
import { deserializeProject, serializeProject } from '../projectIO';
import { syntheticProject, withSensors } from './fixtures';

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
  it('ida y vuelta conserva sensores y ajustes', () => {
    const p = withSensors(syntheticProject());
    const q = deserializeProject(serializeProject(p));
    expect(q.sensors).toEqual(p.sensors);
    expect(q.sensorSettings).toEqual(p.sensorSettings);
    expect(q.faces).toEqual(p.faces);
  });
  it('migra proyectos antiguos (caras con type; sin sensors/sensorSettings)', () => {
    const p = syntheticProject() as unknown as Record<string, unknown>;
    const old = (face: string, type: string, R: number, h: number | null) => ({ face, type, formworkR: R, formworkRemovalH: h === null ? Infinity : h });
    p.faces = [old('-x', 'ambient', 0.1, 72), old('+x', 'ambient', 0, null), old('-y', 'adiabatic', 0, null), old('+y', 'ambient', 0.1, 72), old('-z', 'adiabatic', 0, null), old('+z', 'ambient', 0.1, null)];
    delete p.sensors;
    delete p.sensorSettings;
    const json = serializeProject(p as never);
    const q = deserializeProject(json);
    const f = (id: string) => q.faces.find((x) => x.face === id)!;
    expect(f('-x')).toMatchObject({ kind: 'encofrado', formworkMaterial: 'personalizado', formworkR: 0.1, formworkRemovalH: 72, insulationR: 0 });
    expect(f('+x')).toMatchObject({ kind: 'expuesta', formworkR: 0 });
    expect(f('-y').kind).toBe('adiabatica');
    expect(f('-z').kind).toBe('adiabatica');
    expect(f('+z')).toMatchObject({ kind: 'encofrado', formworkRemovalH: Infinity });
    expect(q.faces.every((x) => !('type' in x))).toBe(true);
    expect(q.sensors).toEqual([]);
    expect(q.sensorSettings).toEqual({ autoPlace: true, surfaceDepth: 0.05, redundancy: 2, maxCoreSpacing: 10, includeCorner: true, includeBottom: true, includeWater: true });
  });
});
