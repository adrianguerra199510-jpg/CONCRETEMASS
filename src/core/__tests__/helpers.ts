import { CELL_CONCRETE, type FaceBC, type FaceId, type MixDesign, type ProjectInput, type VoxelGrid } from '../../shared/types';

export function makeMix(over: Partial<MixDesign> = {}): MixDesign {
  return {
    name: 'test', cement: 300, slag: 0, flyAsh: 100, flyAshCaO: 0.1, water: 160, Hcem: 4.6e5,
    tau: 15, beta: 0.85, alphaU: 0.8, autoAlphaU: false, Ea: 40000, density: 2400, specificHeat: 950,
    conductivity: 2.0, alphaThermal: 10e-6, fc28: 35, ...over,
  };
}

export function makeFaces(types: Partial<Record<FaceId, 'ambient' | 'adiabatic'>>): FaceBC[] {
  return (['-x', '+x', '-y', '+y', '-z', '+z'] as FaceId[]).map((f) => ({
    face: f, type: types[f] ?? 'adiabatic', formworkR: 0, formworkRemovalH: Infinity,
  }));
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
    ...over,
  };
}

/** Malla totalmente de concreto, sin margen de aire. */
export function makeGrid(nx: number, ny: number, nz: number, dx: number): VoxelGrid {
  return { origin: [0, 0, 0], dx, nx, ny, nz, mask: new Uint8Array(nx * ny * nz).fill(CELL_CONCRETE), soilLayers: 0 };
}
