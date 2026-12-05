/**
 * CONCRETEMASS — Contrato compartido entre módulos.
 * Escrito por el líder. Los módulos deben implementar exactamente estas firmas.
 *
 * Convenciones:
 *  - Unidades SI internas: m, s, kg, J, W, °C (temperaturas en °C; convertir a K solo en Arrhenius).
 *  - En la UI el tiempo se muestra en horas; en el solver el paso se maneja en segundos.
 *  - Sistema de coordenadas del MODELO: Z hacia arriba (como IFC). El visor configura camera.up = (0,0,1).
 */

// ───────────────────────────── Geometría ─────────────────────────────

export type Vec3 = [number, number, number];

export interface BBox {
  min: Vec3;
  max: Vec3;
}

/** Superficie triangulada cerrada de un elemento de concreto, coordenadas del modelo (m, Z arriba). */
export interface ConcreteBody {
  id: string;
  name: string;
  /** Origen: 'ifc' (importado) o 'box' (paramétrico). */
  source: 'ifc' | 'box';
  /** Tipo IFC si aplica, p.ej. 'IFCFOOTING'. */
  ifcType?: string;
  positions: Float32Array; // xyz por vértice
  indices: Uint32Array; // tríos de índices
  bbox: BBox;
  /** Si se incluye en el análisis térmico. */
  selected: boolean;
}

/** Caras del bounding box del volumen analizado. */
export type FaceId = '-x' | '+x' | '-y' | '+y' | '-z' | '+z';

/** Valores del arreglo VoxelGrid.mask */
export const CELL_AIR = 0;
export const CELL_CONCRETE = 1;
export const CELL_SOIL = 2;

/** Malla de volúmenes finitos regular (celdas cúbicas de lado dx). Índice lineal: i + nx*(j + ny*k). */
export interface VoxelGrid {
  origin: Vec3; // esquina mínima de la celda (0,0,0)
  dx: number; // m
  nx: number;
  ny: number;
  nz: number;
  mask: Uint8Array; // CELL_AIR | CELL_CONCRETE | CELL_SOIL
  /** Número de celdas de suelo añadidas debajo del concreto (0 si no hay suelo). */
  soilLayers: number;
  /** Índice del cuerpo seleccionado que contiene cada celda (NO_BODY si no es concreto). */
  bodyOf?: Uint16Array;
  /** Índice de etapa de vaciado de cada celda de concreto (NO_STAGE si no es concreto). */
  stageOf?: Uint8Array;
}

export const NO_BODY = 65535;
export const NO_STAGE = 255;

// ───────────────────────────── Materiales ─────────────────────────────

/** Mezcla de concreto y parámetros de hidratación (Schindler & Folliard 2005). */
export interface MixDesign {
  name: string;
  cement: number; // kg/m³
  slag: number; // kg/m³ escoria
  flyAsh: number; // kg/m³ ceniza volante
  flyAshCaO: number; // fracción 0–1 de CaO en la ceniza
  water: number; // kg/m³
  /** Calor total del cemento Portland, J/kg (≈ 4.6e5 tipo I). */
  Hcem: number;
  /** Parámetros de la curva de hidratación. Si autoAlphaU=true, αu se calcula con Mills. */
  tau: number; // h
  beta: number; // –
  alphaU: number; // –
  autoAlphaU: boolean;
  Ea: number; // J/mol energía de activación
  density: number; // kg/m³ (≈2400)
  specificHeat: number; // J/(kg·K) (≈950)
  conductivity: number; // W/(m·K) (≈2.0)
  /** Coeficiente de dilatación térmica, 1/K (≈10e-6). */
  alphaThermal: number;
  /** Resistencia a compresión a 28 d, MPa (para ft y E en el tiempo). */
  fc28: number;
}

export interface SoilProps {
  enabled: boolean;
  depth: number; // m de suelo modelado bajo el concreto
  density: number;
  specificHeat: number;
  conductivity: number;
  /** Temperatura constante en el fondo del dominio de suelo, °C. */
  deepTemperature: number;
}

// ───────────────────────────── Contornos y clima ─────────────────────────────

export interface Climate {
  /** Temperatura ambiente media diaria, °C. */
  ambientMean: number;
  /** Amplitud de la oscilación diaria (±), °C. Senoidal: máximo a las 15:00, mínimo a las 03:00. */
  ambientAmplitude: number;
  wind: number; // m/s
  /** Irradiancia solar pico al mediodía sobre superficie horizontal, W/m². 0 = sin sol. */
  solarPeak: number;
  /** Absortividad solar de la superficie (≈0.65 concreto). */
  solarAbsorptivity: number;
  /** Hora del día del vaciado (0–24). t=0 del análisis corresponde a esta hora. */
  placementHour: number;
}

/** Tipo de condición de una cara (se asigna con clic derecho en el visor o en el panel). */
export type FaceKind =
  | 'encofrado' // encofrado (+ aislamiento opcional) hasta su retiro; luego queda expuesta
  | 'expuesta' // concreto al aire (con manta de curado opcional)
  | 'concretoExistente' // contacto con concreto ya vaciado a contactTemperature
  | 'suelo' // contacto con suelo/roca no modelado a contactTemperature
  | 'adiabatica'; // sin flujo (simetría)

export type FormworkMaterial = 'triplay18' | 'madera25' | 'metalico' | 'personalizado';

/** Resistencia térmica típica del encofrado, m²K/W (k_madera ≈ 0.13 W/mK; acero ≈ 0). */
export const FORMWORK_PRESETS: Record<Exclude<FormworkMaterial, 'personalizado'>, { label: string; R: number }> = {
  triplay18: { label: 'Triplay 18 mm', R: 0.14 },
  madera25: { label: 'Madera 25 mm', R: 0.19 },
  metalico: { label: 'Metálico', R: 0.0003 },
};

/** Espesores equivalentes para contactos no modelados (ver ARQUITECTURA §3.3). */
export const CONTACT_LENGTH_CONCRETE = 0.5; // m
export const CONTACT_LENGTH_SOIL = 1.0; // m

/** Condición en una cara del volumen (aplica a todas las caras con esa orientación). */
export interface FaceBC {
  face: FaceId;
  kind: FaceKind;
  /** Solo 'encofrado'. */
  formworkMaterial: FormworkMaterial;
  /** R del encofrado, m²K/W (= preset, o valor del usuario si 'personalizado'). */
  formworkR: number;
  /** Hora de retiro del encofrado. Infinity = nunca. */
  formworkRemovalH: number;
  /** R de aislamiento / manta de curado, m²K/W (encofrado o expuesta). 0 = sin aislamiento. */
  insulationR: number;
  /** Hora de retiro del aislamiento. Infinity = nunca. */
  insulationRemovalH: number;
  /** Temperatura del medio en contacto ('concretoExistente' | 'suelo'), °C. */
  contactTemperature: number;
}

// ───────────────────────────── Enfriamiento ─────────────────────────────

export interface PipeSpec {
  innerDiameter: number; // m
  outerDiameter: number; // m
  pipeConductivity: number; // W/(m·K) (HDPE≈0.4, acero≈45)
}

export interface CoolingDesign {
  enabled: boolean;
  pipe: PipeSpec;
  /** Caudal por circuito, L/min. */
  flowLpm: number;
  /** Temperatura de entrada del agua, °C. */
  inletTemperature: number;
  startH: number; // h de inicio del enfriamiento
  endH: number; // h de fin
  /** Invertir sentido del flujo cada N horas (0 = nunca). */
  reverseEveryH: number;
  layout: PipeLayoutParams;
}

/** Parámetros del generador de trazado en serpentín. */
export interface PipeLayoutParams {
  /** Espaciamiento horizontal entre tramos, m. */
  spacing: number;
  /** Espaciamiento vertical entre capas de tuberías, m. */
  layerSpacing: number;
  /** Recubrimiento mínimo a las caras del concreto, m. */
  cover: number;
  /** Dirección de los tramos largos del serpentín. */
  runAxis: 'x' | 'y';
  inletFace: FaceId;
  outletFace: FaceId;
  /** 'perLayer': un circuito por capa (todos con el mismo caudal y T entrada). 'series': un solo circuito que recorre todas las capas. */
  circuitMode: 'perLayer' | 'series';
  /** Longitud de los tramos que salen del concreto hasta el manifold, m. */
  stubLength: number;
  /**
   * Circuitos por capa (≥ 1, por defecto 1). La capa se divide en k franjas contiguas de líneas
   * (perpendicular a runAxis), cada una con su propio serpentín. En 'series', k circuitos que
   * recorren todas las capas (cada uno por su franja).
   */
  circuitsPerLayer?: number;
  /**
   * Sentido del agua (por defecto 'none'): 'circuits' alterna circuitos vecinos de la misma capa,
   * 'layers' alterna capas consecutivas, 'both' en damero. Un circuito alternado intercambia
   * inletFace ↔ outletFace (el agua fría entra por el otro lado; contraflujo).
   */
  alternateFlow?: 'none' | 'circuits' | 'layers' | 'both';
}

/** Un circuito de tubería: polilínea ordenada desde la entrada hasta la salida. */
export interface PipeCircuit {
  id: string;
  points: Vec3[];
  /** Etapa a la que pertenece (0 si vaciado único). startH/endH del enfriamiento son relativos a su colocación. */
  stage?: number;
  /** Índice de capa (0 = la más baja) y de franja dentro de la capa. */
  layer?: number;
  band?: number;
  /** Caras reales de entrada y salida de este circuito (pueden diferir de las globales por alternancia o desvío). */
  inletFace?: FaceId;
  outletFace?: FaceId;
}

// ───────────────────────────── Termocuplas ─────────────────────────────

export type SensorRole =
  | 'nucleo'
  | 'superficieSuperior'
  | 'superficieLateral'
  | 'fondo'
  | 'esquina'
  | 'ambiente'
  | 'aguaEntrada'
  | 'aguaSalida';

export interface Sensor {
  id: string;
  /** Etiqueta de obra: 'TC-01', 'TC-02', ... */
  label: string;
  role: SensorRole;
  /** Coordenadas del modelo, m. */
  position: Vec3;
  /** Número de termocuplas en ese punto (redundancia). */
  redundancy: number;
  /** true = ubicada automáticamente; false = editada por el usuario. */
  auto: boolean;
  /** Descripción para el reporte, p.ej. 'Núcleo — punto más alejado de superficies con pérdida'. */
  description: string;
  /** Grupo (set) al que pertenece: 1, 2, ... (un set por núcleo). */
  set: number;
  /** Para sensores de agua. */
  circuitId?: string;
  /** Etapa de vaciado a la que pertenece (0 si vaciado único). */
  stage?: number;
}

export interface SensorSettings {
  autoPlace: boolean;
  /** Profundidad de los sensores de superficie, m (≈0.05). */
  surfaceDepth: number;
  /** Termocuplas por punto (≈2). */
  redundancy: number;
  /** Separación máxima entre sets de núcleo a lo largo del eje largo, m (≈10). */
  maxCoreSpacing: number;
  includeCorner: boolean;
  includeBottom: boolean;
  includeWater: boolean;
}

/** Medidas de ubicación para el reporte (referidas al bbox del concreto). */
export interface SensorDimensions {
  fromMinX: number; // m desde la cara −X
  fromMinY: number; // m desde la cara −Y
  fromBottom: number; // m sobre el fondo
  depthFromTop: number; // m bajo la cara superior
}

// ───────────────────────────── Etapas de vaciado ─────────────────────────────

/** 'unico': un solo vaciado. 'capas': capas horizontales por cota. 'elementos': por elemento IFC/bloque. */
export type StageMode = 'unico' | 'capas' | 'elementos';

export interface PourStage {
  id: string;
  name: string; // 'Capa 1', 'Etapa 2 — Pedestal', ...
  /** Hora de colocación desde t = 0 del análisis. */
  placementTimeH: number;
  placementTemperature: number; // °C
  /** Solo 'capas': rango de cotas [zMin, zMax) en coordenadas del modelo. */
  zMin?: number;
  zMax?: number;
  /** Solo 'elementos': ids de ConcreteBody de esta etapa. */
  bodyIds?: string[];
}

export interface StageSettings {
  mode: StageMode;
  stages: PourStage[];
  /** Solo 'capas': parámetros del generador de capas (para regenerar en la UI). */
  liftHeight: number; // m
  liftIntervalH: number; // h entre capas
}

// ───────────────────────────── Optimizador de enfriamiento ─────────────────────────────

export interface OptimizerSettings {
  spacings: number[]; // m (layerSpacing = spacing)
  flows: number[]; // L/min por circuito
  inletTemperatures: number[]; // °C
  circuitModes: ('perLayer' | 'series')[];
  /** R adicional de aislamiento en caras encofrado/expuesta, m²K/W (0 = ninguno). */
  insulationOptions: number[];
  /** Temperaturas de colocación a evaluar (pre-enfriamiento), °C. */
  placementTemperatures: number[];
  /** Circuitos por capa a evaluar (opcional; por defecto [1]). Con k = 1 no se combina con el sentido alternado. */
  circuitsPerLayerOptions?: number[];
  /** Sentido del agua a evaluar (opcional; por defecto ['none']). Solo se combina con k ≥ 2. */
  alternateFlowOptions?: ('none' | 'circuits')[];
  costs: {
    pipePerM: number; // $/m de tubería instalada
    /** $/circuito (manifold, válvula, uniones y mano de obra por circuito). Opcional; ausente = 0. */
    perCircuit?: number;
    insulationPerM2: number; // $/m² por aplicación de aislamiento (si R > 0)
    chillingPerKWh: number; // $/kWh térmico de enfriar agua por debajo de la T ambiente media
    precoolingPerDegM3: number; // $/(°C·m³) de reducir la T de colocación
  };
  /** Malla gruesa para el cribado. */
  screeningDx: number;
  screeningDtH: number;
  /** Candidatos que se verifican con la malla del análisis. */
  verifyTop: number;
}

export interface CandidateSpec {
  spacing: number;
  flowLpm: number;
  inletTemperature: number;
  circuitMode: 'perLayer' | 'series';
  insulationR: number;
  placementTemperature: number;
  /** Circuitos por capa y sentido del agua (ausentes = 1 / 'none'). */
  circuitsPerLayer?: number;
  alternateFlow?: 'none' | 'circuits';
}

export interface OptimizerCandidate extends CandidateSpec {
  id: string;
  pipeLength: number; // m
  nCircuits: number;
  Tmax: number;
  dTmax: number;
  IcrMin: number;
  pass: boolean;
  /** Criterio que gobierna (el de mayor violación relativa, o el más cercano al límite si cumple). */
  governing: 'maxTemperature' | 'maxDifferential' | 'crackIndex';
  /** Violación relativa máxima (≤ 0 si cumple). */
  violation: number;
  cost: number;
  costBreakdown: { pipe: number; insulation: number; chilling: number; precooling: number; /** costo por circuito (manifold/accesorios) */ circuits?: number };
  verified: boolean; // evaluado con la malla fina
}

export interface OptimizerResult {
  candidates: OptimizerCandidate[];
  best: OptimizerCandidate | null; // el de menor costo que cumple (verificado)
  closest: OptimizerCandidate | null; // si ninguno cumple: el de menor violación
  baseline: { Tmax: number; dTmax: number; IcrMin: number }; // sin enfriamiento, malla fina
  evaluations: number;
  elapsedS: number;
  recommendations: string[]; // texto en español
}

// ───────────────────────────── Esfuerzos y agrietamiento (FEM) ─────────────────────────────

export interface StressSettings {
  enabled: boolean;
  /** Intervalo entre pasos mecánicos, h (≈3). */
  everyH: number;
  /** Agrupación de celdas por elemento: 1 = celda, 2 = 2×2×2 celdas, 0 = automático (1 si ≤ 60 000 elementos activos, si no 2). */
  coarsen: 0 | 1 | 2;
  poissonConcrete: number; // ≈0.18
  soilE: number; // MPa, suelo modelado (≈50)
  soilPoisson: number; // ≈0.30
  /** Módulo de balasto para caras 'suelo' no modeladas, MPa/m (≈50). Tangencial = 0.5·normal. */
  subgradeModulus: number;
  /** Factor de reducción del módulo por fluencia temprana (JCI 2016): ψ = psiEarly hasta psiT1 días, psiLate desde psiT2, lineal entre ambos. */
  psiEarly: number; // 0.42
  psiLate: number; // 0.65
  psiT1: number; // 3 d
  psiT2: number; // 5 d
  /** Retracción (fib Model Code 2010). */
  includeAutogenous: boolean;
  includeDrying: boolean;
  /** Clase de cemento MC2010: α_bs, α_ds1, α_ds2. */
  cementClass: '32.5N' | '32.5R_42.5N' | '42.5R_52.5';
  /** Humedad relativa ambiente, % (40–99). */
  relativeHumidity: number;
  /** Factores de ajuste del usuario (calibración / adiciones), 1.0 = modelo. */
  autogenousFactor: number;
  dryingFactor: number;
  /** Ancho de fisura (CIRIA C660 / EN 1992-1-1 §7.3): armadura superficial de control de fisuras. */
  crackWidth: CrackWidthSettings;
}

export interface CrackWidthSettings {
  enabled: boolean;
  /** false = concreto sin armadura superficial (no se puede limitar el ancho; se informa). */
  reinforced: boolean;
  barDiameter: number; // mm
  barSpacing: number; // mm (por cara, en cada dirección)
  cover: number; // mm
  steelE: number; // GPa (200)
  fyk: number; // MPa (420–500)
  /** k1 adherencia (0.8 barras corrugadas). */
  k1: number;
  /** Ancho límite, mm (p.ej. 0.3 general, 0.2 agresivo/estanqueidad). */
  wLimit: number;
}

export interface CrackWidthZone {
  zone: 'critico' | 'superior' | 'lateral' | 'interior';
  label: string; // 'Punto crítico', 'Cara superior', 'Caras laterales', 'Interior'
  minCrackIndex: number;
  sigma1: number; // MPa en el instante del mín I_cr de la zona
  timeH: number;
  position: Vec3;
  cracked: boolean; // I_cr < 1.0
  epsR: number; // µm/m deformación restringida = σ1/E_ef
  epsCtu: number; // µm/m capacidad de deformación a tracción = f_t/E
  epsCr: number; // µm/m deformación que induce fisura = max(0, ε_r − 0.5·ε_ctu) si fisurado; 0 si no
  hcEff: number; // mm
  rhoPEff: number; // –
  srMax: number; // mm (NaN si sin armadura)
  wk: number; // mm (0 si no fisurado; NaN si sin armadura y fisurado)
  wLimit: number;
  pass: boolean;
}

export interface CrackWidthResult {
  zones: CrackWidthZone[];
  /** Armadura mínima de control de fisuras por cara (EN 1992-1-1 §7.3.2), por metro. */
  asMin: { AsMin: number; AsProvided: number; hcEff: number; kc: number; k: number; fctEff: number; pass: boolean };
  /** Advertencias (p.ej. sin armadura con fisura esperada). */
  notes: string[];
}

export interface StressSnapshot {
  timeH: number;
  /** Esfuerzo principal máximo (tracción +), MPa, por elemento (NaN inactivo). */
  sigma1: Float32Array;
  /** Índice de fisuración f_t/σ₁ por elemento (99 si σ₁ ≤ 0; NaN inactivo). */
  crackIndex: Float32Array;
}

export interface StressResult {
  /** Malla de elementos mecánicos (celdas agrupadas): origen, tamaño y dimensiones. */
  elementGrid: { origin: Vec3; size: number; nx: number; ny: number; nz: number; coarsen: number };
  snapshots: StressSnapshot[]; // en los mismos tiempos que los snapshots térmicos
  series: {
    timeH: number[];
    maxSigma1: number[]; // MPa
    minCrackIndex: number[];
    /** En el elemento crítico (mín I_cr global): */
    sigmaCritical: number[];
    ftCritical: number[];
    /** Deformaciones libres en el elemento crítico, µm/m (negativo = acortamiento). */
    thermalStrainCritical: number[];
    autogenousStrainCritical: number[];
    dryingStrainCritical: number[];
  };
  critical: {
    timeH: number;
    position: Vec3;
    sigma1: number;
    ft: number;
    crackIndex: number;
    probability: number; // probabilidad de fisuración JCI, 0–1
    zone: 'superficie' | 'interior';
  };
  /** Mínimo I_cr en el tiempo por elemento (mapa de riesgo). */
  minCrackIndexField: Float32Array;
  /** Estimación del ancho de fisura (si stress.crackWidth.enabled). */
  crackWidth?: CrackWidthResult;
  /** Retracción autógena final (en t_final) promedio del concreto y retracción por secado máx. en superficie, µm/m. */
  shrinkageSummary: { autogenousFinal: number; dryingSurfaceMax: number };
  /** Fracción del volumen de concreto con mín I_cr < criterio. */
  riskVolumeFraction: number;
  /** Serie de σ₁ e I_cr en cada termocupla de concreto. */
  sensorSeries: { sensorId: string; sigma1: number[]; crackIndex: number[] }[];
  solverStats: { steps: number; avgIterations: number; elements: number; elapsedS: number };
}

// ───────────────────────────── Validación en campo (anexo) ─────────────────────────────

/** Lectura de campo de una termocupla. */
export interface FieldReading {
  sensorId: string;
  timeH: number; // horas desde t = 0 del análisis
  temperature: number; // °C medida
}

export interface FieldValidationSettings {
  /** Intervalo de la tabla del anexo, h (1 = cada hora). */
  intervalH: number;
  /** Fecha y hora real de t = 0 (inicio del vaciado), ISO local 'YYYY-MM-DDTHH:mm'. Vacío = solo horas. */
  startDateTime: string;
  /** Escenario cuyas predicciones se comparan. */
  scenario: ScenarioId;
  /** Sensores incluidos (vacío = todos los de concreto + ambiente; agua opcional). */
  sensorIds: string[];
  includeWater: boolean;
  /** Tolerancia de aceptación |medido − teórico|, °C (≈ 3–5). */
  toleranceC: number;
  /** Lecturas medidas importadas (CSV) o capturadas. */
  readings: FieldReading[];
}

// ───────────────────────────── Análisis ─────────────────────────────

export interface AnalysisSettings {
  durationH: number; // horas totales (≈ 168–336)
  dtH: number; // paso de tiempo, h (≈0.5)
  dx: number; // tamaño de celda, m (≈0.1–0.25)
  /** Guardar campo completo cada N horas (para visor y slider de tiempo). */
  snapshotEveryH: number;
}

export interface Criteria {
  maxTemperature: number; // °C (ACI 301: 70)
  maxDifferential: number; // °C (ACI 301: 19)
  minCrackIndex: number; // – (JCI: 1.45 prevención)
}

export interface ProjectInput {
  name: string;
  bodies: ConcreteBody[];
  mix: MixDesign;
  placementTemperature: number; // °C
  soil: SoilProps;
  climate: Climate;
  faces: FaceBC[]; // 6 entradas, una por FaceId
  cooling: CoolingDesign;
  settings: AnalysisSettings;
  criteria: Criteria;
  sensors: Sensor[];
  sensorSettings: SensorSettings;
  stages: StageSettings;
  optimizer: OptimizerSettings;
  /** Análisis de esfuerzos FEM. Si falta, se usan los valores por defecto con enabled = false. */
  stress?: StressSettings;
  /** Anexo de validación en campo. */
  fieldValidation?: FieldValidationSettings;
}

export type ScenarioId = 'sinEnfriamiento' | 'conEnfriamiento';

/** Campo de temperaturas de todas las celdas en un instante (°C, NaN en aire). */
export interface Snapshot {
  timeH: number;
  temperature: Float32Array; // longitud nx*ny*nz
  /** Temperatura del agua en cada vértice de cada circuito (vacío si no hay enfriamiento). */
  waterTemperature: Float32Array[];
}

/** Series temporales resumidas (una muestra por paso de tiempo). */
export interface TimeSeries {
  timeH: number[];
  maxConcrete: number[]; // °C máxima en el concreto
  /** Temperatura promedio de las celdas de concreto expuestas a la superficie. */
  surfaceMean: number[];
  /** Diferencial máximo núcleo–superficie: Tmax(concreto) − min(T superficie). */
  differential: number[];
  ambient: number[];
  /** Calor removido por las tuberías, W (0 sin enfriamiento). */
  pipeHeatRemoval: number[];
  /** T de salida del agua promedio de circuitos, °C (NaN sin enfriamiento). */
  waterOutlet: number[];
  /** Índice de fisuración mínimo en el tiempo (ft/σ). */
  crackIndex: number[];
}

export interface CriteriaCheck {
  id: 'maxTemperature' | 'maxDifferential' | 'crackIndex' | 'crackIndexFEM' | 'crackWidth';
  label: string;
  value: number;
  limit: number;
  pass: boolean;
  atTimeH: number;
}

export interface ScenarioResult {
  scenario: ScenarioId;
  grid: VoxelGrid;
  circuits: PipeCircuit[];
  series: TimeSeries;
  snapshots: Snapshot[];
  peak: { temperature: number; timeH: number; cell: Vec3 };
  maxDifferential: { value: number; timeH: number };
  checks: CriteriaCheck[];
  /** Resultado del análisis de esfuerzos FEM (si stress.enabled). */
  stress?: StressResult;
  /** Pico por etapa de vaciado. */
  stagePeaks: { stage: number; name: string; temperature: number; timeH: number }[];
  /** Temperatura predicha en cada termocupla, una muestra por paso (mismo eje que series.timeH). */
  sensorSeries: { sensorId: string; temperature: number[] }[];
  /** Valores intermedios para el reporte (ΔTad, αu, Hu, Re, hi, R', etc.). */
  calcLog: CalcEntry[];
}

/** Una línea de memoria de cálculo: fórmula (LaTeX), sustitución, resultado. */
export interface CalcEntry {
  section: string; // 'Hidratación', 'Contornos', 'Tuberías', 'Criterios', ...
  title: string;
  formulaTex: string;
  substitutionTex: string;
  result: number;
  unit: string;
  reference: string; // p.ej. 'Schindler & Folliard (2005)'
  pass?: boolean;
}

/** Mensajes del worker de análisis → UI. */
export type WorkerMessage =
  | { type: 'progress'; scenario: ScenarioId; fraction: number; timeH: number }
  | { type: 'result'; result: ScenarioResult }
  | { type: 'error'; message: string };

/** Mensajes UI → worker. */
export type WorkerRequest = { type: 'run'; input: ProjectInput; scenarios: ScenarioId[] };

// ───────────────────────────── API de módulos (firmas obligatorias) ─────────────────────────────
// src/core/voxelize.ts
export type VoxelizeFn = (bodies: ConcreteBody[], dx: number, soil: SoilProps) => VoxelGrid;
// src/core/pipeLayout.ts
export type PipeLayoutFn = (grid: VoxelGrid, params: PipeLayoutParams) => PipeCircuit[];
// src/core/analysis.ts
export type RunScenarioFn = (
  input: ProjectInput,
  grid: VoxelGrid,
  circuits: PipeCircuit[],
  scenario: ScenarioId,
  onProgress?: (fraction: number, timeH: number) => void,
) => ScenarioResult;
// src/ifc/importIfc.ts
export type ImportIfcFn = (data: Uint8Array, wasmPath: string) => Promise<ConcreteBody[]>;
// src/core/sensors.ts
export type PlaceSensorsFn = (
  grid: VoxelGrid,
  faces: FaceBC[],
  circuits: PipeCircuit[],
  settings: SensorSettings,
) => Sensor[];
export type SensorDimensionsFn = (position: Vec3, concreteBox: BBox) => SensorDimensions;
// src/core/stages.ts
export type MakeLiftStagesFn = (
  zMin: number,
  zMax: number,
  liftHeight: number,
  liftIntervalH: number,
  placementTemperature: number,
) => PourStage[];
/** Asigna grid.stageOf según input.stages (y grid.bodyOf para 'elementos'). Devuelve los stages efectivos ordenados. */
export type AssignStagesFn = (grid: VoxelGrid, bodies: ConcreteBody[], input: ProjectInput) => PourStage[];
// src/core/box.ts
export type MakeBoxFn = (name: string, size: Vec3, origin?: Vec3) => ConcreteBody;
