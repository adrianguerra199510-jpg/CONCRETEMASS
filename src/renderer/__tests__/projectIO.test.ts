import { describe, expect, it } from 'vitest';
import { deserializeProject, serializeProject } from '../projectIO';
import { defaultFieldValidation, defaultStressSettings } from '../defaults';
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
  describe('versión 3 (etapas y optimizador)', () => {
    it('migra v5 sin circuitos por capa / sentido del agua: 1 / none', () => {
      const p = syntheticProject() as unknown as { cooling: { layout: Record<string, unknown> } };
      delete p.cooling.layout.circuitsPerLayer;
      delete p.cooling.layout.alternateFlow;
      const q = deserializeProject(serializeProject(p as never).replace('"version":6', '"version":5'));
      expect(q.cooling.layout.circuitsPerLayer).toBe(1);
      expect(q.cooling.layout.alternateFlow).toBe('none');
    });
    it('conserva circuitos por capa y sentido del agua', () => {
      const p = syntheticProject();
      p.cooling.layout = { ...p.cooling.layout, circuitsPerLayer: 3, alternateFlow: 'both' };
      const q = deserializeProject(serializeProject(p));
      expect([q.cooling.layout.circuitsPerLayer, q.cooling.layout.alternateFlow]).toEqual([3, 'both']);
    });
    it('escribe version 6', () => {
      expect(JSON.parse(serializeProject(syntheticProject())).version).toBe(6);
    });
    it('migra proyectos v2 sin stages/optimizer con los valores por defecto de §5', () => {
      const p = syntheticProject() as unknown as Record<string, unknown>;
      delete p.stages;
      delete p.optimizer;
      const json = serializeProject(p as never).replace('"version":6', '"version":2');
      const q = deserializeProject(json);
      expect(q.stages).toEqual({ mode: 'unico', stages: [], liftHeight: 1.25, liftIntervalH: 72 });
      expect(q.optimizer.spacings).toEqual([0.75, 1, 1.25]);
      expect(q.optimizer.flows).toEqual([15, 25, 40]);
      expect(q.optimizer.inletTemperatures).toEqual([12, 18, 24]);
      expect(q.optimizer.circuitModes).toEqual(['perLayer']);
      expect(q.optimizer.insulationOptions).toEqual([0, 0.5]);
      expect(q.optimizer.placementTemperatures).toEqual([25, 20]);
      expect(q.optimizer.costs).toEqual({ pipePerM: 4, perCircuit: 50, insulationPerM2: 6, chillingPerKWh: 0.05, precoolingPerDegM3: 1.5 });
      expect(q.optimizer).toMatchObject({ screeningDx: 0.375, screeningDtH: 1, verifyTop: 3 });
    });
    it('ida y vuelta conserva etapas y optimizador editados', () => {
      const p = syntheticProject();
      p.stages = {
        mode: 'capas', liftHeight: 0.5, liftIntervalH: 48,
        stages: [
          { id: 's1', name: 'Capa 1', placementTimeH: 0, placementTemperature: 25, zMin: 0, zMax: 0.5 },
          { id: 's2', name: 'Capa 2', placementTimeH: 48, placementTemperature: 22, zMin: 0.5, zMax: 1 },
        ],
      };
      p.optimizer = { ...p.optimizer, spacings: [0.9], flows: [30, 35] };
      const q = deserializeProject(serializeProject(p));
      expect(q.stages).toEqual(p.stages);
      expect(q.optimizer).toEqual(p.optimizer);
    });
    it('completa campos faltantes de un optimizador parcial', () => {
      const p = syntheticProject() as unknown as Record<string, unknown>;
      p.optimizer = { spacings: [1], costs: { pipePerM: 9 } };
      const q = deserializeProject(serializeProject(p as never));
      expect(q.optimizer.spacings).toEqual([1]);
      expect(q.optimizer.costs).toEqual({ pipePerM: 9, perCircuit: 50, insulationPerM2: 6, chillingPerKWh: 0.05, precoolingPerDegM3: 1.5 });
      expect(q.optimizer.flows).toEqual([15, 25, 40]);
    });
  });
  describe('versión 4 (esfuerzos)', () => {
    it('migra proyectos v3 sin stress con los valores por defecto y enabled = true', () => {
      const p = syntheticProject() as unknown as Record<string, unknown>;
      delete p.stress;
      const json = serializeProject(p as never).replace('"version":6', '"version":3');
      const q = deserializeProject(json);
      expect(q.stress).toEqual(defaultStressSettings());
      expect(q.stress).toMatchObject({ enabled: true, everyH: 3, coarsen: 0, poissonConcrete: 0.18, soilE: 50, soilPoisson: 0.3, subgradeModulus: 50, psiEarly: 0.42, psiLate: 0.65, psiT1: 3, psiT2: 5 });
    });
    it('migra stress sin campos de retracción con los valores por defecto (autógena y secado activos, 32.5R_42.5N, HR 60 %, factores 1)', () => {
      const p = syntheticProject() as unknown as Record<string, unknown>;
      p.stress = { enabled: true, everyH: 3 };
      const q = deserializeProject(serializeProject(p as never));
      expect(q.stress).toMatchObject({ includeAutogenous: true, includeDrying: true, cementClass: '32.5R_42.5N', relativeHumidity: 60, autogenousFactor: 1, dryingFactor: 1 });
    });
    it('ida y vuelta conserva esfuerzos editados y completa campos faltantes', () => {
      const p = syntheticProject();
      p.stress = { ...defaultStressSettings(), enabled: false, everyH: 6, coarsen: 2 };
      expect(deserializeProject(serializeProject(p)).stress).toEqual(p.stress);
      const partial = syntheticProject() as unknown as Record<string, unknown>;
      partial.stress = { everyH: 4 };
      const q = deserializeProject(serializeProject(partial as never));
      expect(q.stress).toEqual({ ...defaultStressSettings(), everyH: 4 });
    });
  });
  describe('versión 5 (validación en campo)', () => {
    it('migra proyectos v4 sin fieldValidation con los valores por defecto', () => {
      const p = syntheticProject() as unknown as Record<string, unknown>;
      delete p.fieldValidation;
      const q = deserializeProject(serializeProject(p as never).replace('"version":6', '"version":4'));
      expect(q.fieldValidation).toEqual({ intervalH: 1, startDateTime: '', scenario: 'conEnfriamiento', sensorIds: [], includeWater: false, toleranceC: 3, readings: [] });
    });
    it('el escenario por defecto es sinEnfriamiento si no hay enfriamiento', () => {
      const p = syntheticProject() as unknown as Record<string, unknown>;
      delete p.fieldValidation;
      (p.cooling as { enabled: boolean }).enabled = false;
      expect(deserializeProject(serializeProject(p as never)).fieldValidation!.scenario).toBe('sinEnfriamiento');
      expect(defaultFieldValidation(false).scenario).toBe('sinEnfriamiento');
    });
    it('ida y vuelta conserva lecturas y ajustes; completa campos faltantes', () => {
      const p = syntheticProject();
      p.fieldValidation = { ...defaultFieldValidation(true), intervalH: 2, startDateTime: '2026-12-10T08:00', toleranceC: 4, sensorIds: ['tc-1'], readings: [{ sensorId: 'tc-1', timeH: 2, temperature: 31.5 }] };
      expect(deserializeProject(serializeProject(p)).fieldValidation).toEqual(p.fieldValidation);
      const partial = syntheticProject() as unknown as Record<string, unknown>;
      partial.fieldValidation = { intervalH: 4 };
      expect(deserializeProject(serializeProject(partial as never)).fieldValidation).toEqual({ ...defaultFieldValidation(true), intervalH: 4 });
    });
  });
});

describe('migración v6 de ids de circuito', () => {
  it('C{n} → C{n}.1 y conserva E{k}-', async () => {
    const { migrateProject } = await import('../projectIO');
    const base = withSensors(syntheticProject());
    const s0 = base.sensors[0];
    const p = { ...base, sensors: ['C2', 'E1-C1', 'C1.2'].map((c, i) => ({ ...s0, id: `W${i}`, circuitId: c })) };
    expect(migrateProject(p).sensors.map((s) => s.circuitId)).toEqual(['C2.1', 'E1-C1.1', 'C1.2']);
  });
});
