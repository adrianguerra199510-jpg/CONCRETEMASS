import { defaultStressSettings } from '../mechanical';
import type { StressSettings } from '../../shared/types';
import { CELL_CONCRETE, type FaceBC, type FaceId, type FaceKind, type MixDesign, type OptimizerSettings, type ProjectInput, type StageSettings, type SensorSettings, type VoxelGrid } from '../../shared/types';

export function makeMix(over: Partial<MixDesign> = {}): MixDesign {
  return {
    name: 'test', cement: 300, slag: 0, flyAsh: 100, flyAshCaO: 0.1, water: 160, Hcem: 4.6e5,
    tau: 15, beta: 0.85, alphaU: 0.8, autoAlphaU: false, Ea: 40000, density: 2400, specificHeat: 950,
    conductivity: 2.0, alphaThermal: 10e-6, fc28: 35, ...over,
  };
}

export type FaceSpec = FaceKind | Partial<FaceBC>;

/** Seis FaceBC; por defecto 'adiabatica'. Cada cara admite un FaceKind o un FaceBC parcial. */
export function makeFaces(spec: Partial<Record<FaceId, FaceSpec>>): FaceBC[] {
  return (['-x', '+x', '-y', '+y', '-z', '+z'] as FaceId[]).map((f) => {
    const sp = spec[f];
    const over: Partial<FaceBC> = typeof sp === 'string' ? { kind: sp } : sp ?? {};
    return {
      face: f, kind: 'adiabatica' as FaceKind, formworkMaterial: 'triplay18' as const, formworkR: 0, formworkRemovalH: Infinity,
      insulationR: 0, insulationRemovalH: Infinity, contactTemperature: 20, ...over,
    };
  });
}

export function makeSensorSettings(over: Partial<SensorSettings> = {}): SensorSettings {
  return { autoPlace: true, surfaceDepth: 0.05, redundancy: 2, maxCoreSpacing: 10, includeCorner: true, includeBottom: true, includeWater: true, ...over };
}

export function makeStageSettings(over: Partial<StageSettings> = {}): StageSettings {
  return { mode: 'unico', stages: [], liftHeight: 1.25, liftIntervalH: 72, ...over };
}

/** Valores del proyecto por defecto (ARQUITECTURA §5). */
export function makeOptimizerSettings(over: Partial<OptimizerSettings> = {}): OptimizerSettings {
  return {
    spacings: [0.75, 1.0, 1.25], flows: [15, 25, 40], inletTemperatures: [12, 18, 24], circuitModes: ['perLayer'],
    insulationOptions: [0, 0.5], placementTemperatures: [25, 20],
    costs: { pipePerM: 4, insulationPerM2: 6, chillingPerKWh: 0.05, precoolingPerDegM3: 1.5 },
    screeningDx: 0.375, screeningDtH: 1.0, verifyTop: 3, ...over,
  };
}

export function makeInput(over: Partial<ProjectInput> = {}): ProjectInput {
  return {
    name: 't', bodies: [], mix: makeMix(), placementTemperature: 25,
    soil: { enabled: false, depth: 0, density: 1800, specificHeat: 900, conductivity: 1.5, deepTemperature: 15 },
    climate: { ambientMean: 20, ambientAmplitude: 0, wind: 2, solarPeak: 0, solarAbsorptivity: 0.65, placementHour: 8 },
    faces: makeFaces({}),
    cooling: {
      enabled: false, pipe: { innerDiameter: 0.025, outerDiameter: 0.03, pipeConductivity: 0.4 }, flowLpm: 20,
      inletTemperature: 10, startH: 0, endH: 1e9, reverseEveryH: 0,
      layout: { spacing: 1, layerSpacing: 1, cover: 0.3, runAxis: 'x', inletFace: '-x', outletFace: '+x', circuitMode: 'series', stubLength: 1 },
    },
    settings: { durationH: 72, dtH: 0.5, dx: 0.25, snapshotEveryH: 6 },
    criteria: { maxTemperature: 70, maxDifferential: 19, minCrackIndex: 1.45 },
    sensors: [],
    sensorSettings: makeSensorSettings(),
    stages: makeStageSettings(),
    optimizer: makeOptimizerSettings(),
    ...over,
  };
}

/** Malla totalmente de concreto, sin margen de aire. */
export function makeGrid(nx: number, ny: number, nz: number, dx: number): VoxelGrid {
  return { origin: [0, 0, 0], dx, nx, ny, nz, mask: new Uint8Array(nx * ny * nz).fill(CELL_CONCRETE), soilLayers: 0 };
}

/** StressSettings para pruebas: valores por defecto con sobreescrituras (retracción desactivada por defecto). */
export function makeStress(over: Partial<StressSettings> = {}): StressSettings {
  return { ...defaultStressSettings(), coarsen: 1, includeAutogenous: false, includeDrying: false, ...over };
}
