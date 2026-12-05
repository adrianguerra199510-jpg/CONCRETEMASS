/**
 * Esfuerzo y fisuración simplificados (ACI 207.2R / JCI). Resistencias en MPa, edad en días.
 * Simplificación declarada: K_r = 0.5, φ = 1.0, ΔT = diferencial núcleo–superficie.
 */
import type { CriteriaCheck, Criteria } from '../shared/types';

export const K_RESTRAINT = 0.5;
export const CREEP_PHI = 1.0;
/** Tiempo (h) desde el cual se evalúa el índice de fisuración. */
export const CRACK_EVAL_FROM_H = 12;

/** f_c(t) = fc28·t/(4+0.85t), MPa, t en días. ACI 209R. */
export function fcT(tDays: number, fc28: number): number {
  return tDays <= 0 ? 0 : (fc28 * tDays) / (4 + 0.85 * tDays);
}
/** E = 4700·√f_c, MPa. ACI 318. */
export function elasticModulus(fc: number): number {
  return 4700 * Math.sqrt(Math.max(0, fc));
}
/** E_eff = E/(1+φ), MPa. ACI 207.2R (fluencia a edad temprana). */
export function effectiveModulus(E: number, phi = CREEP_PHI): number {
  return E / (1 + phi);
}
/** f_t = 0.33·√f_c, MPa (tracción directa). ACI 318 / 207.2R. */
export function tensileStrength(fc: number): number {
  return 0.33 * Math.sqrt(Math.max(0, fc));
}
/** σ_t = K_r·E_eff·α·ΔT, MPa (E_eff en MPa, α en 1/K, ΔT en K). ACI 207.2R. */
export function thermalStress(Eeff: number, alphaThermal: number, dT: number, Kr = K_RESTRAINT): number {
  return Kr * Eeff * alphaThermal * dT;
}
/** I_cr = f_t/σ_t; si σ_t ≤ 0 → 99. JCI. */
export function crackIndex(ft: number, sigma: number): number {
  return sigma <= 0 ? 99 : ft / sigma;
}

/** Índice de fisuración completo desde edad (d), fc28, α y ΔT. */
export function crackIndexAt(tDays: number, fc28: number, alphaThermal: number, dT: number) {
  const fc = fcT(tDays, fc28);
  const E = elasticModulus(fc);
  const Eeff = effectiveModulus(E);
  const ft = tensileStrength(fc);
  const sigma = thermalStress(Eeff, alphaThermal, dT);
  return { fc, E, Eeff, ft, sigma, Icr: crackIndex(ft, sigma) };
}

export interface CriteriaSummary {
  Tmax: number;
  tTmax: number;
  dTmax: number;
  tDTmax: number;
  Icr: number;
  tIcr: number;
}

/** Construye los CriteriaCheck[] (ACI 301 / JCI). Con `fem` (análisis de esfuerzos, ARQUITECTURA 3.11) agrega 'crackIndexFEM'
 *  y rotula el chequeo simplificado como estimación (ACI 207.2R). */
export function buildChecks(c: Criteria, s: CriteriaSummary, fem?: { Icr: number; tIcr: number }): CriteriaCheck[] {
  const out: CriteriaCheck[] = [
    { id: 'maxTemperature', label: 'Temperatura máxima del concreto', value: s.Tmax, limit: c.maxTemperature, pass: s.Tmax <= c.maxTemperature, atTimeH: s.tTmax },
    { id: 'maxDifferential', label: 'Diferencial núcleo–superficie', value: s.dTmax, limit: c.maxDifferential, pass: s.dTmax <= c.maxDifferential, atTimeH: s.tDTmax },
    {
      id: 'crackIndex',
      label: fem ? 'Índice de fisuración mínimo — Estimación simplificada (ACI 207.2R)' : 'Índice de fisuración mínimo',
      value: s.Icr, limit: c.minCrackIndex, pass: s.Icr >= c.minCrackIndex, atTimeH: s.tIcr,
    },
  ];
  if (fem) {
    out.push({
      id: 'crackIndexFEM', label: 'Índice de fisuración mínimo (FEM, JCI)', value: fem.Icr, limit: c.minCrackIndex,
      pass: fem.Icr >= c.minCrackIndex, atTimeH: fem.tIcr,
    });
  }
  return out;
}
