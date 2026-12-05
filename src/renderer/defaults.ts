/** Proyecto por defecto (docs/ARQUITECTURA.md §5) y presets de mezcla. */
import type { FaceBC, FaceId, FieldValidationSettings, MixDesign, OptimizerSettings, ProjectInput, SensorSettings, StageSettings } from '../shared/types';
import { FORMWORK_PRESETS } from '../shared/types';
import { makeBox } from '../core/box';
import { defaultStressSettings } from '../core/mechanical';

export { defaultStressSettings };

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

export const DEFAULT_SENSOR_SETTINGS: SensorSettings = {
  autoPlace: true,
  surfaceDepth: 0.05,
  redundancy: 2,
  maxCoreSpacing: 10,
  includeCorner: true,
  includeBottom: true,
  includeWater: true,
};

/** Etapas de vaciado por defecto (§5): vaciado único; generador de capas de 1.25 m cada 72 h. */
export function defaultStageSettings(): StageSettings {
  return { mode: 'unico', stages: [], liftHeight: 1.25, liftIntervalH: 72 };
}

/** Validación en campo por defecto: tabla cada hora, escenario según haya enfriamiento, tolerancia 3 °C, sin lecturas. */
export function defaultFieldValidation(coolingEnabled: boolean): FieldValidationSettings {
  return {
    intervalH: 1,
    startDateTime: '',
    scenario: coolingEnabled ? 'conEnfriamiento' : 'sinEnfriamiento',
    sensorIds: [],
    includeWater: false,
    toleranceC: 3,
    readings: [],
  };
}

/** Optimizador por defecto (§5). Costos unitarios en $ (supuestos de partida; ajustar a precios del proyecto). */
export function defaultOptimizerSettings(): OptimizerSettings {
  return {
    spacings: [0.75, 1.0, 1.25],
    flows: [15, 25, 40],
    inletTemperatures: [12, 18, 24],
    circuitModes: ['perLayer'],
    insulationOptions: [0, 0.5],
    placementTemperatures: [25, 20],
    // perCircuit = 50 $/circuito: manifold, válvula, uniones y mano de obra por circuito (≈ 12 m de tubería); supuesto a ajustar.
    costs: { pipePerM: 4, perCircuit: 50, insulationPerM2: 6, chillingPerKWh: 0.05, precoolingPerDegM3: 1.5 },
    circuitsPerLayerOptions: [1],
    alternateFlowOptions: ['none'],
    screeningDx: 0.375,
    screeningDtH: 1.0,
    verifyTop: 3,
  };
}

/** FaceBC completo con valores por defecto (sin aislamiento, sin retiro, T de contacto = 22 °C). */
export function makeFaceBC(face: FaceId, over: Partial<FaceBC> = {}): FaceBC {
  return {
    face,
    kind: 'expuesta',
    formworkMaterial: 'triplay18',
    formworkR: FORMWORK_PRESETS.triplay18.R,
    formworkRemovalH: Infinity,
    insulationR: 0,
    insulationRemovalH: Infinity,
    contactTemperature: 22,
    ...over,
  };
}

/**
 * Caras por defecto (§5): laterales con encofrado de triplay 18 mm retirado a las 72 h;
 * +z expuesta con manta R = 0.1 m²K/W retirada a las 168 h; −z suelo (modelado o contacto).
 */
export function defaultFaces(_soilEnabled = true, deepTemperature = 22): FaceBC[] {
  const lateral = (face: FaceId): FaceBC =>
    makeFaceBC(face, { kind: 'encofrado', formworkMaterial: 'triplay18', formworkR: FORMWORK_PRESETS.triplay18.R, formworkRemovalH: 72 });
  return [
    lateral('-x'),
    lateral('+x'),
    lateral('-y'),
    lateral('+y'),
    makeFaceBC('-z', { kind: 'suelo', contactTemperature: deepTemperature }),
    makeFaceBC('+z', { kind: 'expuesta', insulationR: 0.1, insulationRemovalH: 168 }),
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
        circuitsPerLayer: 1,
        alternateFlow: 'none',
      },
    },
    settings: { durationH: 168, dtH: 0.5, dx: 0.25, snapshotEveryH: 6 },
    criteria: { maxTemperature: 70, maxDifferential: 19, minCrackIndex: 1.45 },
    sensors: [],
    sensorSettings: { ...DEFAULT_SENSOR_SETTINGS },
    stages: defaultStageSettings(),
    optimizer: defaultOptimizerSettings(),
    // Esfuerzos FEM (§5): enabled true, everyH 3, coarsen 0, ν 0.18, suelo 50 MPa / 0.30, balasto 50, ψ 0.42/0.65/3/5.
    stress: defaultStressSettings(),
    fieldValidation: defaultFieldValidation(true),
  };
}
