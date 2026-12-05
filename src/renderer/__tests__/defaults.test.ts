import { describe, expect, it } from 'vitest';
import { createDefaultProject, MIX_PRESETS } from '../defaults';
import { deserializeProject, serializeProject } from '../projectIO';
import { validateProject } from '../validation';

describe('proyecto por defecto', () => {
  it('cumple §5 y es serializable', () => {
    const p = createDefaultProject();
    expect(p.faces).toHaveLength(6);
    expect(p.faces.find((f) => f.face === '-z')!.kind).toBe('suelo');
    expect(p.faces.find((f) => f.face === '+x')).toMatchObject({ kind: 'encofrado', formworkMaterial: 'triplay18', formworkR: 0.14, formworkRemovalH: 72 });
    expect(p.faces.find((f) => f.face === '+z')).toMatchObject({ kind: 'expuesta', insulationR: 0.1, insulationRemovalH: 168 });
    expect(p.sensors).toEqual([]);
    expect(p.sensorSettings).toEqual({ autoPlace: true, surfaceDepth: 0.05, redundancy: 2, maxCoreSpacing: 10, includeCorner: true, includeBottom: true, includeWater: true });
    expect(p.bodies[0].bbox.max[2] - p.bodies[0].bbox.min[2]).toBeCloseTo(2.5);
    expect(p.stages).toEqual({ mode: 'unico', stages: [], liftHeight: 1.25, liftIntervalH: 72 });
    expect(p.optimizer.verifyTop).toBe(3);
    expect(p.stress).toMatchObject({ enabled: true, everyH: 3, coarsen: 0, poissonConcrete: 0.18, soilE: 50, soilPoisson: 0.3, subgradeModulus: 50, psiEarly: 0.42, psiLate: 0.65, psiT1: 3, psiT2: 5 });
    expect(p.fieldValidation).toEqual({ intervalH: 1, startDateTime: '', scenario: 'conEnfriamiento', sensorIds: [], includeWater: false, toleranceC: 3, readings: [] });
    expect(validateProject(p)).toEqual([]);
    expect(deserializeProject(serializeProject(p)).faces).toEqual(p.faces);
    expect(MIX_PRESETS.map((m) => m.name)).toContain('Tipo I + 50% escoria');
  });
});
