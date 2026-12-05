/**
 * Contornos: coeficiente combinado (Jürges), temperatura ambiente senoidal, flujo solar y conductancia de cara por FaceKind.
 * Unidades SI. Referencias: Jürges (1924) según ACI 207.2R / DIN; ARQUITECTURA.md 3.3 y 3.3b.
 */
import { CONTACT_LENGTH_CONCRETE, CONTACT_LENGTH_SOIL, type Climate, type FaceBC } from '../shared/types';

/** h combinado convección+radiación, W/(m²·K): 5.6+3.9v (v≤5 m/s); 7.2·v^0.78 (v>5). Jürges. */
export function hCombined(v: number): number {
  return v <= 5 ? 5.6 + 3.9 * v : 7.2 * Math.pow(v, 0.78);
}

/** Hora del día (0–24) para un tiempo de análisis tH (h). */
export function hourOfDay(tH: number, climate: Climate): number {
  return (((climate.placementHour + tH) % 24) + 24) % 24;
}

/** T_amb(t) = mean + amp·sin(2π(hora − 9)/24), °C (máximo a las 15:00). */
export function ambientTemperature(tH: number, climate: Climate): number {
  return climate.ambientMean + climate.ambientAmplitude * Math.sin((2 * Math.PI * (hourOfDay(tH, climate) - 9)) / 24);
}

/** Flujo solar absorbido en cara +z, W/m²: a·G_peak·max(0, sin(π(hora−6)/12)). */
export function solarFlux(tH: number, climate: Climate): number {
  const s = Math.sin((Math.PI * (hourOfDay(tH, climate) - 6)) / 12);
  return climate.solarAbsorptivity * climate.solarPeak * Math.max(0, s);
}

/** R_f (m²K/W) del encofrado: formworkR mientras t < formworkRemovalH, 0 después. */
export function formworkResistance(bc: FaceBC, tH: number): number {
  return tH < bc.formworkRemovalH ? bc.formworkR : 0;
}

/** R_ins (m²K/W) del aislamiento/manta: insulationR mientras t < insulationRemovalH, 0 después. */
export function insulationResistance(bc: FaceBC, tH: number): number {
  return tH < bc.insulationRemovalH ? bc.insulationR : 0;
}

/**
 * Resistencia añadida en serie a la película, m²K/W (ARQUITECTURA 3.3b):
 * 'encofrado': R(t) = formworkR·[t<formworkRemovalH] + insulationR·[t<insulationRemovalH];
 * 'expuesta': R(t) = insulationR·[t<insulationRemovalH]; resto: 0.
 */
export function addedResistance(bc: FaceBC, tH: number): number {
  if (bc.kind === 'encofrado') return formworkResistance(bc, tH) + insulationResistance(bc, tH);
  if (bc.kind === 'expuesta') return insulationResistance(bc, tH);
  return 0;
}

/** true si la cara intercambia con el aire (encofrado | expuesta): entra en el cálculo de superficie y de sol. */
export function isAirFace(bc: FaceBC): boolean {
  return bc.kind === 'encofrado' || bc.kind === 'expuesta';
}

/**
 * Transmitancia efectiva centro de celda -> medio externo, W/(m²·K) (ARQUITECTURA 3.3b):
 *  encofrado/expuesta: U = 1/(dx/(2k) + R(t) + 1/h)
 *  concretoExistente:  U = 1/(dx/(2k) + L_c/k_concreto),  L_c = 0.5 m
 *  suelo:              U = 1/(dx/(2k) + L_s/k_suelo),     L_s = 1.0 m
 *  adiabatica:         U = 0
 * k: conductividad de la celda, W/(m·K); dx: lado de celda, m; kConcrete/kSoil: W/(m·K).
 */
export function faceU(bc: FaceBC, wind: number, tH: number, k: number, dx: number, kConcrete: number = k, kSoil: number = k): number {
  const half = dx / (2 * k); // media celda de conducción, m²K/W
  switch (bc.kind) {
    case 'encofrado':
    case 'expuesta':
      return 1 / (half + addedResistance(bc, tH) + 1 / hCombined(wind));
    case 'concretoExistente':
      return 1 / (half + CONTACT_LENGTH_CONCRETE / kConcrete);
    case 'suelo':
      return 1 / (half + CONTACT_LENGTH_SOIL / kSoil);
    default:
      return 0;
  }
}

/** G_bc = A·U, W/K, con A en m². */
export function faceConductance(bc: FaceBC, wind: number, tH: number, area: number, k: number, dx: number, kConcrete: number = k, kSoil: number = k): number {
  return area * faceU(bc, wind, tH, k, dx, kConcrete, kSoil);
}

/** Temperatura externa de la cara, °C: T_amb(t) (encofrado/expuesta) o contactTemperature (contactos). NaN si adiabática. */
export function faceExternalTemperature(bc: FaceBC, tH: number, climate: Climate): number {
  if (bc.kind === 'encofrado' || bc.kind === 'expuesta') return ambientTemperature(tH, climate);
  if (bc.kind === 'concretoExistente' || bc.kind === 'suelo') return bc.contactTemperature;
  return NaN;
}

/** Flujo solar absorbido por la cara, W/m²: solo +z, kind encofrado/expuesta y R(t) = 0. */
export function faceSolar(bc: FaceBC, tH: number, climate: Climate): number {
  if (bc.face !== '+z' || !isAirFace(bc)) return 0;
  return addedResistance(bc, tH) === 0 ? solarFlux(tH, climate) : 0;
}
