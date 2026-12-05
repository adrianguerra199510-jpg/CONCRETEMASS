import type { CalcEntry, OptimizerCandidate, StressResult, OptimizerResult, ProjectInput, ScenarioResult, Sensor, TimeSeries } from '../../shared/types';
import { defaultFieldValidation, defaultOptimizerSettings, defaultStageSettings, defaultStressSettings, makeFaceBC } from '../defaults';

export function syntheticProject(): ProjectInput {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6]);
  const face = (f: '-x' | '+x' | '-y' | '+y' | '-z' | '+z') =>
    f === '+z'
      ? makeFaceBC(f, { kind: 'expuesta', insulationR: 0.1, insulationRemovalH: Infinity })
      : makeFaceBC(f, { kind: 'encofrado', formworkMaterial: 'triplay18', formworkR: 0.14, formworkRemovalH: 72 });
  return {
    name: 'Proyecto <prueba>',
    bodies: [{ id: 'b1', name: 'Zapata', source: 'box', positions, indices, bbox: { min: [0, 0, 0], max: [1, 1, 1] }, selected: true }],
    mix: {
      name: 'Tipo I', cement: 400, slag: 0, flyAsh: 0, flyAshCaO: 0, water: 180, Hcem: 460000, tau: 13.4, beta: 0.84,
      alphaU: 0.8, autoAlphaU: true, Ea: 41000, density: 2400, specificHeat: 950, conductivity: 2, alphaThermal: 1e-5, fc28: 28,
    },
    placementTemperature: 25,
    soil: { enabled: true, depth: 1.5, density: 1800, specificHeat: 1000, conductivity: 1.5, deepTemperature: 22 },
    climate: { ambientMean: 22, ambientAmplitude: 6, wind: 2, solarPeak: 800, solarAbsorptivity: 0.65, placementHour: 8 },
    faces: [face('-x'), face('+x'), face('-y'), face('+y'), face('-z'), face('+z')],
    cooling: {
      enabled: true,
      pipe: { innerDiameter: 0.0266, outerDiameter: 0.0334, pipeConductivity: 0.4 },
      flowLpm: 20, inletTemperature: 18, startH: 0, endH: 120, reverseEveryH: 0,
      layout: { spacing: 1, layerSpacing: 1, cover: 0.5, runAxis: 'x', inletFace: '-x', outletFace: '+x', circuitMode: 'perLayer', stubLength: 0.5, circuitsPerLayer: 1, alternateFlow: 'none' },
    },
    settings: { durationH: 168, dtH: 0.5, dx: 0.25, snapshotEveryH: 6 },
    criteria: { maxTemperature: 70, maxDifferential: 19, minCrackIndex: 1.45 },
    sensors: [],
    sensorSettings: { autoPlace: true, surfaceDepth: 0.05, redundancy: 2, maxCoreSpacing: 10, includeCorner: true, includeBottom: true, includeWater: true },
    stages: defaultStageSettings(),
    optimizer: defaultOptimizerSettings(),
    stress: defaultStressSettings(),
    fieldValidation: defaultFieldValidation(true),
  };
}

/** Termocuplas de prueba dentro del bbox 1×1×1 de syntheticProject. */
export function syntheticSensors(): Sensor[] {
  const mk = (n: number, role: Sensor['role'], position: [number, number, number], set = 1): Sensor => ({
    id: `s${n}`, label: `TC-0${n}`, role, position, redundancy: 2, auto: true, description: `Descripción ${role}`, set,
  });
  return [
    mk(1, 'nucleo', [0.5, 0.5, 0.5]),
    mk(2, 'superficieSuperior', [0.5, 0.5, 0.95]),
    mk(3, 'superficieLateral', [0.05, 0.5, 0.5]),
    mk(4, 'fondo', [0.5, 0.5, 0.05]),
    mk(5, 'esquina', [0.05, 0.05, 0.95]),
    mk(6, 'ambiente', [0.5, -1, 1]),
  ];
}

export function withSensors(p: ProjectInput): ProjectInput {
  return { ...p, sensors: syntheticSensors() };
}

export function syntheticResult(scenario: 'sinEnfriamiento' | 'conEnfriamiento'): ScenarioResult {
  const t = [0, 0.5, 1];
  const series: TimeSeries = {
    timeH: t, maxConcrete: [25, 30, 35], surfaceMean: [25, 26, 27], differential: [0, 4, 8],
    ambient: [22, 22, 23], pipeHeatRemoval: [0, 0, 0], waterOutlet: [NaN, NaN, NaN], crackIndex: [99, 2, 1.8],
  };
  const calcLog: CalcEntry[] = [
    { section: 'Hidratación', title: 'Elevación adiabática', formulaTex: '\\Delta T_{ad} = \\frac{H_u C_c \\alpha_u}{\\rho c}',
      substitutionTex: '\\frac{400\\,000 \\cdot 400 \\cdot 0.8}{2400 \\cdot 950}', result: 56.1, unit: '°C', reference: 'ACI 207.2R' },
    { section: 'Criterios', title: 'T máxima', formulaTex: 'T_{max} \\le 70', substitutionTex: '35 \\le 70', result: 35, unit: '°C', reference: 'ACI 301', pass: true },
    { section: 'Termocuplas', title: 'Representatividad del sensor de núcleo', formulaTex: '|T_{max,TC} - T_{max}| \\le 2', substitutionTex: '|33 - 35| \\le 2',
      result: 2, unit: '°C', reference: 'ACI 207.1R', pass: true },
    { section: 'Criterios', title: 'Fórmula inválida', formulaTex: '\\frac{', substitutionTex: 'x', result: 1, unit: '–', reference: 'n/a', pass: false },
  ];
  return {
    scenario,
    grid: { origin: [0, 0, 0], dx: 0.25, nx: 1, ny: 1, nz: 1, mask: new Uint8Array(1), soilLayers: 0 },
    circuits: [], series, snapshots: [], peak: { temperature: 35, timeH: 1, cell: [0, 0, 0] },
    maxDifferential: { value: 8, timeH: 1 },
    checks: [
      { id: 'maxTemperature', label: 'Temperatura máxima', value: 35, limit: 70, pass: true, atTimeH: 1 },
      { id: 'maxDifferential', label: 'Diferencial', value: 8, limit: 19, pass: true, atTimeH: 1 },
      { id: 'crackIndex', label: 'Índice de fisuración', value: 1.8, limit: 1.45, pass: true, atTimeH: 1 },
    ],
    stagePeaks: [{ stage: 0, name: 'Vaciado único', temperature: 35, timeH: 1 }],
    sensorSeries: syntheticSensors().map((sn, i) => ({ sensorId: sn.id, temperature: [25, 30 + i, 28 + i] })),
    calcLog,
  };
}

/** Proyecto sintético con 3 capas de 0.5 m (bbox 1×1×1: [0,0.5), [0.5,1) y una más fina), cada 48 h. */
export function stagedProject(): ProjectInput {
  const p = syntheticProject();
  p.stages = {
    mode: 'capas',
    liftHeight: 0.5,
    liftIntervalH: 48,
    stages: [
      { id: 'capa-1', name: 'Capa 1', placementTimeH: 0, placementTemperature: 25, zMin: 0, zMax: 0.5 },
      { id: 'capa-2', name: 'Capa 2', placementTimeH: 48, placementTemperature: 25, zMin: 0.5, zMax: 1 },
    ],
  };
  return p;
}

export function stagedResult(scenario: 'sinEnfriamiento' | 'conEnfriamiento'): ScenarioResult {
  const r = syntheticResult(scenario);
  r.stagePeaks = [
    { stage: 0, name: 'Capa 1', temperature: 51.2, timeH: 40 },
    { stage: 1, name: 'Capa 2', temperature: 47.8, timeH: 90 },
  ];
  return r;
}


export function syntheticOptimizer(withBest = true): OptimizerResult {
  const mk = (i: number, over: Partial<OptimizerCandidate>): OptimizerCandidate => ({
    id: `c${i}`, spacing: 1, flowLpm: 25, inletTemperature: 18, circuitMode: 'perLayer', insulationR: 0, placementTemperature: 25,
    pipeLength: 100 + 10 * i, nCircuits: 2, Tmax: 66 - i, dTmax: 15, IcrMin: 1.6, pass: true, governing: 'maxTemperature', violation: -0.05,
    cost: 1000 + 100 * i, costBreakdown: { pipe: 400, insulation: 0, chilling: 100, precooling: 0 }, verified: i < 3, ...over,
  });
  const candidates = Array.from({ length: 12 }, (_, i) => mk(i, i >= 8 ? { pass: false, Tmax: 75 - i, violation: 0.07, governing: 'maxDifferential' } : {}));
  return {
    candidates,
    best: withBest ? candidates[0] : null,
    closest: withBest ? null : candidates[8],
    baseline: { Tmax: 72, dTmax: 21, IcrMin: 1.2 },
    evaluations: 15,
    elapsedS: 42,
    recommendations: ['Aumentar el aislamiento de superficie.', 'Reducir la T de colocación.'],
  };
}

/** Resultado de esfuerzos sintético (2×1×1 elementos) para pruebas de UI y reporte. */
export function syntheticStress(minIcr = 1.2): StressResult {
  return {
    elementGrid: { origin: [0, 0, 0], size: 0.5, nx: 2, ny: 1, nz: 1, coarsen: 2 },
    snapshots: [
      { timeH: 0, sigma1: new Float32Array([NaN, NaN]), crackIndex: new Float32Array([NaN, NaN]) },
      { timeH: 6, sigma1: new Float32Array([-1.5, 2.1]), crackIndex: new Float32Array([99, minIcr]) },
    ],
    series: { timeH: [0, 3, 6], maxSigma1: [0, 1.2, 2.1], minCrackIndex: [99, 2.4, minIcr], sigmaCritical: [0, 1.2, 2.1], ftCritical: [0, 1.5, 2.5], thermalStrainCritical: [0, 150, 220], autogenousStrainCritical: [0, -30, -60], dryingStrainCritical: [0, 0, -40] },
    critical: { timeH: 6, position: [0.75, 0.25, 0.5], sigma1: 2.1, ft: 2.5, crackIndex: minIcr, probability: 0.31, zone: 'superficie' },
    minCrackIndexField: new Float32Array([99, minIcr]),
    shrinkageSummary: { autogenousFinal: -85, dryingSurfaceMax: -120 },
    crackWidth: {
      zones: [
        { zone: 'critico', label: 'Punto crítico', minCrackIndex: minIcr, sigma1: 2.1, timeH: 6, position: [0.75, 0.25, 0.5], cracked: minIcr < 1, epsR: 180, epsCtu: 90, epsCr: 135, hcEff: 218, rhoPEff: 0.0046, srMax: 330, wk: 0.045, wLimit: 0.3, pass: true },
        { zone: 'interior', label: 'Interior', minCrackIndex: 3, sigma1: 0.4, timeH: 6, position: [0.25, 0.25, 0.5], cracked: false, epsR: 20, epsCtu: 90, epsCr: 0, hcEff: 218, rhoPEff: 0.0046, srMax: 330, wk: 0, wLimit: 0.3, pass: true },
      ],
      asMin: { AsMin: 560, AsProvided: 1005, hcEff: 218, kc: 1, k: 0.65, fctEff: 2.5, pass: true },
      notes: ['Nota de prueba de ancho de fisura.'],
    },
    riskVolumeFraction: 0.5,
    sensorSeries: syntheticSensors().filter((x) => x.role !== 'ambiente').map((sn) => ({ sensorId: sn.id, sigma1: [0, 1, 2], crackIndex: [99, 2, minIcr] })),
    solverStats: { steps: 3, avgIterations: 41.5, elements: 2, elapsedS: 0.12 },
  };
}

/** `syntheticResult` con esfuerzos FEM y el chequeo 'crackIndexFEM'. */
export function syntheticResultWithStress(scenario: 'sinEnfriamiento' | 'conEnfriamiento', minIcr = 1.2): ScenarioResult {
  const r = syntheticResult(scenario);
  r.stress = syntheticStress(minIcr);
  r.checks.push({ id: 'crackIndexFEM', label: 'Índice de fisuración (FEM)', value: minIcr, limit: 1.45, pass: minIcr >= 1.45, atTimeH: 6 });
  r.calcLog.push({ section: 'Esfuerzos', title: 'Índice de fisuración en el punto crítico', formulaTex: 'I_{cr} = \\frac{f_t}{\\sigma_1}', substitutionTex: '\\frac{2.5}{2.1}', result: minIcr, unit: '–', reference: 'JCI (2016)' });
  return r;
}
