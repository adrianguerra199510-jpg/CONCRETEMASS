import { describe, expect, it } from 'vitest';
import { createDefaultProject, MIX_PRESETS } from '../defaults';
import { deserializeProject, serializeProject } from '../projectIO';
import { validateProject } from '../validation';

describe('proyecto por defecto', () => {
  it('cumple §5 y es serializable', () => {
    const p = createDefaultProject();
    expect(p.faces).toHaveLength(6);
    expect(p.faces.find((f) => f.face === '-z')!.type).toBe('adiabatic');
    expect(p.bodies[0].bbox.max[2] - p.bodies[0].bbox.min[2]).toBeCloseTo(2.5);
    expect(validateProject(p)).toEqual([]);
    expect(deserializeProject(serializeProject(p)).faces).toEqual(p.faces);
    expect(MIX_PRESETS.map((m) => m.name)).toContain('Tipo I + 50% escoria');
  });
});
