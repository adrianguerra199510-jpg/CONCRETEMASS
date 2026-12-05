/**
 * Ancho de fisura estimado (CIRIA C660, Bamforth 2007 + EN 1992-1-1 §7.3). ARQUITECTURA 3.13.
 * Unidades: esfuerzos y módulos en MPa; deformaciones en µm/m; longitudes de armadura en mm; A_s en mm²/m.
 * Estimación a partir de un análisis elástico sin fisuración explícita: w_k es un valor característico de diseño.
 */
import type { CrackWidthResult, CrackWidthSettings, CrackWidthZone, Vec3 } from '../shared/types';

/** Umbral de I_cr bajo el cual se considera fisurado (JCI: limitar ancho de fisura). */
export const CRACKED_ICR = 1.0;

export const NO_REBAR_NOTE =
  'Concreto sin armadura superficial: el ancho no se puede controlar; se espera una fisura concentrada. Se recomienda armadura de control de fisuras o reducir la restricción.';

/** Candidato de una zona (elemento e instante con mín I_cr de la zona), ya evaluado por el FEM. */
export interface ZoneCandidate {
  zone: CrackWidthZone['zone'];
  label: string;
  minCrackIndex: number;
  /** MPa */
  sigma1: number;
  timeH: number;
  position: Vec3;
  /** MPa: f_t(t_e) */
  ft: number;
  /** MPa: E(t_e) */
  E: number;
  /** MPa: E_ef = ψ·E(t_e) */
  Eef: number;
}

/** A_s,prov = (π·φ²/4)·1000/s, mm²/m (φ, s en mm). */
export function asProvided(cw: CrackWidthSettings): number {
  return ((Math.PI * cw.barDiameter * cw.barDiameter) / 4) * (1000 / cw.barSpacing);
}

/** h_c,eff = min(2.5·(c + φ/2), h/2), mm. EN 1992-1-1 §7.3.2(3). */
export function hcEff(cw: CrackWidthSettings, hMinMm: number): number {
  return Math.min(2.5 * (cw.cover + cw.barDiameter / 2), hMinMm / 2);
}

/** ρ_p,eff = A_s,prov/(1000·h_c,eff), –. */
export function rhoPEff(cw: CrackWidthSettings, hMinMm: number): number {
  return asProvided(cw) / (1000 * hcEff(cw, hMinMm));
}

/** s_r,max = 3.4·c + 0.425·k₁·φ/ρ_p,eff, mm (k₂ = 1.0, tracción pura). EN 1992-1-1 ec. 7.11. */
export function srMax(cw: CrackWidthSettings, hMinMm: number): number {
  return 3.4 * cw.cover + (0.425 * cw.k1 * cw.barDiameter) / rhoPEff(cw, hMinMm);
}

/** w_k = s_r,max·ε_cr, mm (ε_cr en µm/m). CIRIA C660. */
export function crackWidthWk(sr: number, epsCrMicro: number): number {
  return sr * epsCrMicro * 1e-6;
}

/** ε_cr = max(0, ε_r − 0.5·ε_ctu) si fisurado; 0 si no. µm/m. CIRIA C660. */
export function epsCrOf(epsR: number, epsCtu: number, cracked: boolean): number {
  return cracked ? Math.max(0, epsR - 0.5 * epsCtu) : 0;
}

/** k: 1.0 para h ≤ 300 mm, 0.65 para h ≥ 800 mm, lineal entre ambos. EN 1992-1-1 §7.3.2(2). */
export function kSize(hMm: number): number {
  if (hMm <= 300) return 1.0;
  if (hMm >= 800) return 0.65;
  return 1.0 - (0.35 * (hMm - 300)) / 500;
}

/** A_s,min = k_c·k·f_ct,eff·A_ct/σ_s, mm²/m por cara (k_c = 1.0; A_ct = 1000·h_c,eff; σ_s = f_yk). EN 1992-1-1 ec. 7.1. */
export function estimateAsMin(cw: CrackWidthSettings, hMinMm: number, fctEff: number): CrackWidthResult['asMin'] {
  const hc = hcEff(cw, hMinMm);
  const kc = 1.0;
  const k = kSize(hMinMm);
  const Act = 1000 * hc;
  const AsMin = (kc * k * fctEff * Act) / cw.fyk;
  const AsProvided = cw.reinforced ? asProvided(cw) : 0;
  return { AsMin, AsProvided, hcEff: hc, kc, k, fctEff, pass: cw.reinforced && AsProvided >= AsMin };
}

/** Evalúa una zona. */
export function evaluateZone(c: ZoneCandidate, cw: CrackWidthSettings, hMinMm: number): CrackWidthZone {
  const cracked = c.minCrackIndex < CRACKED_ICR;
  const epsR = c.sigma1 > 0 ? (c.sigma1 / c.Eef) * 1e6 : 0;
  const epsCtu = (c.ft / c.E) * 1e6;
  const epsCr = epsCrOf(epsR, epsCtu, cracked);
  const hc = hcEff(cw, hMinMm);
  const rho = cw.reinforced ? rhoPEff(cw, hMinMm) : 0;
  let sr = NaN, wk = 0, pass = true;
  if (cw.reinforced) {
    sr = srMax(cw, hMinMm);
    wk = cracked ? crackWidthWk(sr, epsCr) : 0;
    pass = wk <= cw.wLimit;
  } else if (cracked) {
    wk = NaN;
    pass = false;
  }
  return {
    zone: c.zone, label: c.label, minCrackIndex: c.minCrackIndex, sigma1: c.sigma1, timeH: c.timeH, position: c.position,
    cracked, epsR, epsCtu, epsCr, hcEff: hc, rhoPEff: rho, srMax: sr, wk, wLimit: cw.wLimit, pass,
  };
}

/**
 * Estimación del ancho de fisura por zona y A_s,min. `candidates` en el orden critico, superior, lateral, interior (las que existan);
 * `hMinMm` = dimensión mínima del concreto (bbox), mm; `fctEff` = f_t en el instante crítico (MPa).
 */
export function estimateCrackWidth(candidates: ZoneCandidate[], cw: CrackWidthSettings, hMinMm: number, fctEff: number): CrackWidthResult {
  const zones = candidates.map((c) => evaluateZone(c, cw, hMinMm));
  const asMin = estimateAsMin(cw, hMinMm, fctEff);
  const notes: string[] = [];
  if (!cw.reinforced && zones.some((z) => z.cracked)) notes.push(NO_REBAR_NOTE);
  if (cw.reinforced && !asMin.pass) {
    notes.push(`A_s,prov = ${asMin.AsProvided.toFixed(0)} mm²/m < A_s,min = ${asMin.AsMin.toFixed(0)} mm²/m: armadura de control de fisuras insuficiente.`);
  }
  return { zones, asMin, notes };
}
