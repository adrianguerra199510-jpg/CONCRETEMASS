/**
 * Hidratación del concreto: Schindler & Folliard (2005), edad equivalente de Freiesleben Hansen–Pedersen,
 * αu de Mills (1966), calor total según ACI 207.2R / Schindler & Folliard.
 * Unidades SI: J, kg, m³, s; tiempos de hidratación en horas.
 */
import type { MixDesign } from '../shared/types';

/** Constante universal de los gases, J/(mol·K). */
export const R_GAS = 8.314;
/** Temperatura de referencia de la edad equivalente, K (23 °C). Schindler & Folliard (2005). */
export const T_REF_K = 296.15;

/** C_c = cement + slag + flyAsh, kg/m³ (material cementante total). */
export function Cc(mix: MixDesign): number {
  return mix.cement + mix.slag + mix.flyAsh;
}

/** Fracciones másicas del cementante y relación agua/cementante. */
export function mixFractions(mix: MixDesign): { wcm: number; pCem: number; pSlag: number; pFA: number } {
  const c = Cc(mix);
  if (c <= 0) return { wcm: 0, pCem: 0, pSlag: 0, pFA: 0 };
  return { wcm: mix.water / c, pCem: mix.cement / c, pSlag: mix.slag / c, pFA: mix.flyAsh / c };
}

/** αu de Mills (adimensional): 1.031·(w/cm)/(0.194+w/cm) + 0.50·p_FA + 0.30·p_SLAG, máx 1.0. Schindler & Folliard (2005). */
export function alphaU(mix: MixDesign): number {
  const { wcm, pFA, pSlag } = mixFractions(mix);
  if (Cc(mix) <= 0) return 0;
  const a = (1.031 * wcm) / (0.194 + wcm) + 0.5 * pFA + 0.3 * pSlag;
  return Math.min(1.0, a);
}

/** αu efectivo: Mills si autoAlphaU, si no el valor del usuario. */
export function effectiveAlphaU(mix: MixDesign): number {
  return mix.autoAlphaU ? alphaU(mix) : mix.alphaU;
}

/** H_u (J/kg de cementante) = H_cem·p_cem + 461000·p_SLAG + 1.8e6·p_FA,CaO·p_FA. Schindler & Folliard (2005). */
export function Hu(mix: MixDesign): number {
  const { pCem, pSlag, pFA } = mixFractions(mix);
  return mix.Hcem * pCem + 461000 * pSlag + 1.8e6 * mix.flyAshCaO * pFA;
}

/**
 * Incremento de edad equivalente, h:
 * Δt_e = exp[(Ea/R)(1/T_r − 1/T)]·Δt, T_r = 296.15 K, T en K (T = Tc + 273.15).
 * Freiesleben Hansen & Pedersen (1977); Schindler & Folliard (2005).
 */
export function equivalentAgeIncrement(tempC: number, dtH: number, Ea: number): number {
  return Math.exp((Ea / R_GAS) * (1 / T_REF_K - 1 / (tempC + 273.15))) * dtH;
}

/** Factor de Arrhenius af = Δt_e/Δt (adimensional). */
export function arrheniusFactor(tempC: number, Ea: number): number {
  return equivalentAgeIncrement(tempC, 1, Ea);
}

/** α(t_e) = αu·exp[−(τ/t_e)^β], t_e y τ en h. Schindler & Folliard (2005). */
export function degreeOfHydration(te: number, tau: number, beta: number, au: number): number {
  if (te <= 0) return 0;
  return au * Math.exp(-Math.pow(tau / te, beta));
}

/** ΔT_ad = H_u·C_c·α_u/(ρ·c), K. ACI 207.1R / Schindler & Folliard (2005). */
export function adiabaticRise(mix: MixDesign): number {
  return (Hu(mix) * Cc(mix) * effectiveAlphaU(mix)) / (mix.density * mix.specificHeat);
}
