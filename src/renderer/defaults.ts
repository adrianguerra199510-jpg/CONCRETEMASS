/** Proyecto por defecto (docs/ARQUITECTURA.md §5) y presets de mezcla. */
import type { FaceBC, FaceId, MixDesign, ProjectInput } from '../shared/types';
import { makeBox } from '../core/box';

export const FACE_IDS: FaceId[] = ['-x', '+x', '-y', '+y', '-z', '+z'];
export const FACE_LABELS: Record<FaceId, string> = {
  '-x': 'Cara −X',
  '+x': 'Cara +X',
  '-y': 'Cara −Y',
  '+y': 'Cara +Y',
  '-z': 'Cara −Z (inferior)',
  '+z': 'Cara +Z (superior)',
};

/**
 * Presets de mezcla. Parámetros de hidratación (τ, β, E_a) aproximados a partir de los rangos
 * reportados por Schindler & Folliard (2005, ACI Materials Journal 102(1)) y de la guía ACI 207.2R;
 * son valores de partida razonables y deben calibrarse con calorimetría semiadiabática de la mezcla real.
 * Hcem = 460 kJ/kg (cemento tipo I, Schindler & Folliard 2005). Ceniza clase F: CaO ≈ 8 %.
 */
const base: MixDesign = {
  name: 'Tipo I (400 kg/m³)',
  cement: 400,
  slag: 0,
  flyAsh: 0,
  flyAshCaO: 0,
  water: 180, // a/c = 0.45
  Hcem: 460_000,
  tau: 13.4,
  beta: 0.84,
  alphaU: 0.8,
  autoAlphaU: true,
  Ea: 41_000,
  density: 2400,
  specificHeat: 950,
  conductivity: 2.0,
  alphaThermal: 10e-6,
  fc28: 28,
};

export const MIX_PRESETS: MixDesign[] = [
  { ...base },
  {
    ...base,
    name: 'Tipo I + 25% ceniza F',
    cement: 300,
    flyAsh: 100,
    flyAshCaO: 0.08,
    tau: 16.5, // la ceniza retrasa la hidratación (Schindler & Folliard 2005, Fig. de τ vs. % FA)
    beta: 0.78,
    Ea: 40_000,
  },
  {
    ...base,
    name: 'Tipo I + 50% escoria',
    cement: 200,
    slag: 200,
    tau: 19.0, // escoria: τ mayor y Ea mayor (Schindler & Folliard 2005)
    beta: 0.72,
    Ea: 44_000,
  },
];

export function defaultFaces(soilEnabled: boolean): FaceBC[] {
  const lateral = (face: FaceId): FaceBC => ({ face, type: 'ambient', formworkR: 0.1, formworkRemovalH: 72 });
  return [
    lateral('-x'),
    lateral('+x'),
    lateral('-y'),
    lateral('+y'),
    { face: '-z', type: soilEnabled ? 'adiabatic' : 'ambient', formworkR: 0, formworkRemovalH: Infinity },
    { face: '+z', type: 'ambient', formworkR: 0.1, formworkRemovalH: Infinity }, // mantas
  ];
}

export function createDefaultProject(): ProjectInput {
  return {
    name: 'Zapata de ejemplo',
    bodies: [makeBox('Zapata', [8, 6, 2.5])],
    mix: { ...MIX_PRESETS[0] },
    placementTemperature: 25,
    soil: {
      enabled: true,
      depth: 1.5,
      density: 1800,
      specificHeat: 1000,
      conductivity: 1.5,
      deepTemperature: 22, // supuesto: ≈ temperatura media ambiente
    },
    climate: {
      ambientMean: 22,
      ambientAmplitude: 6,
      wind: 2,
      solarPeak: 800,
      solarAbsorptivity: 0.65,
      placementHour: 8, // supuesto: vaciado a las 08:00
    },
    faces: defaultFaces(true),
    cooling: {
      enabled: true,
      pipe: { innerDiameter: 0.0266, outerDiameter: 0.0334, pipeConductivity: 0.4 },
      flowLpm: 20,
      inletTemperature: 18,
      startH: 0,
      endH: 120,
      reverseEveryH: 0,
      layout: {
        spacing: 1.0,
        layerSpacing: 1.0,
        cover: 0.5,
        runAxis: 'x',
        inletFace: '-x',
        outletFace: '+x',
        circuitMode: 'perLayer',
        stubLength: 0.5,
      },
    },
    settings: { durationH: 168, dtH: 0.5, dx: 0.25, snapshotEveryH: 6 },
    criteria: { maxTemperature: 70, maxDifferential: 19, minCrackIndex: 1.45 },
  };
}
