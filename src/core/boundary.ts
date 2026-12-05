/**
 * Contornos: coeficiente combinado (Jürges), temperatura ambiente senoidal, flujo solar y conductancia de cara.
 * Unidades SI. Referencias: Jürges (1924) según ACI 207.2R / DIN; ARQUITECTURA.md 3.3.
 */
import type { Climate, FaceBC } from '../shared/types';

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

/** R_f (m²K/W): formworkR mientras t < formworkRemovalH, 0 después. */
export function formworkResistance(bc: FaceBC, tH: number): number {
  return tH < bc.formworkRemovalH ? bc.formworkR : 0;
}

/** Transmitancia U = 1/(1/h + R_f), W/(m²·K); 0 si la cara es adiabática. */
export function faceU(bc: FaceBC, wind: number, tH: number): number {
  if (bc.type !== 'ambient') return 0;
  return 1 / (1 / hCombined(wind) + formworkResistance(bc, tH));
}

/** G_bc = A/(1/h + R_f), W/K, con A en m². 0 si adiabática. */
export function faceConductance(bc: FaceBC, wind: number, tH: number, area: number): number {
  return area * faceU(bc, wind, tH);
}
