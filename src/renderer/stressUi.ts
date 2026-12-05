/**
 * Utilidades de interfaz del análisis de esfuerzos (docs/ARQUITECTURA.md §3.11, §4.3). Sin dependencias de DOM.
 * Escalas de color, niveles JCI de I_cr y estimación del tiempo de cálculo.
 */
import type { ProjectInput, StressResult } from '../shared/types';
import { estimateCells } from './validation';
import { AUTO_MAX_ELEMENTS } from '../core/mechanical';

/** Niveles de I_cr (JCI 2016, Guidelines for Control of Cracking of Mass Concrete): ≥ 1.85 (P ≈ 5 %) prevenir fisuras, ≥ 1.45 (P ≈ 13 %), ≥ 1.0 (P ≈ 50 %) limitar el ancho. */
export const JCI_LEVELS = [
  { value: 1.85, label: 'Prevención de fisuras (P ≈ 5 %)', short: '≥ 1.85', color: '#2e9e44' },
  { value: 1.45, label: 'Riesgo moderado (P ≈ 13 %)', short: '≥ 1.45', color: '#e6c619' },
  { value: 1.0, label: 'Limitar el ancho de fisura (P ≈ 50 %)', short: '≥ 1.0', color: '#f08a1c' },
] as const;

/** Rojo: I_cr < 1.0 (probabilidad de fisuración alta). */
export const JCI_BELOW_COLOR = '#d62828';

/** Campo mostrado en las tapas de sección del visor. */
export type FieldKind = 'temperature' | 'sigma1' | 'crackIndex' | 'riskIndex';

export const FIELD_LABELS: Record<FieldKind, string> = {
  temperature: 'Temperatura',
  sigma1: 'Esfuerzo σ₁ (MPa)',
  crackIndex: 'Índice de fisuración I_cr',
  riskIndex: 'Riesgo (mín I_cr)',
};

/** Color [r,g,b] 0–1 de un I_cr con la escala discreta divergente (rojo < 1.0, naranja 1.0–1.45, amarillo 1.45–1.85, verde ≥ 1.85). */
export function crackIndexColor(icr: number): [number, number, number] {
  const hex = icr < 1.0 ? JCI_BELOW_COLOR : icr < 1.45 ? JCI_LEVELS[2].color : icr < 1.85 ? JCI_LEVELS[1].color : JCI_LEVELS[0].color;
  return [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];
}

/** Escala centrada de σ₁ (MPa): compresión (< 0) azul, 0 blanco, tracción (> 0) roja; sigmaMax (MPa) satura. */
export function sigmaColor(sigma: number, sigmaMax: number): [number, number, number] {
  const s = sigmaMax > 1e-12 ? Math.max(-1, Math.min(1, sigma / sigmaMax)) : 0;
  // azul (0.17,0.37,0.80) – blanco – rojo (0.84,0.16,0.16)
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  if (s >= 0) return [lerp(1, 0.84, s), lerp(1, 0.16, s), lerp(1, 0.16, s)];
  const t = -s;
  return [lerp(1, 0.17, t), lerp(1, 0.37, t), lerp(1, 0.8, t)];
}

/** Gradiente CSS vertical (mínimo abajo) de la escala centrada de σ₁. */
export function sigmaCssGradient(): string {
  const stops: string[] = [];
  const n = 10;
  for (let i = 0; i <= n; i++) {
    const [r, g, b] = sigmaColor((2 * i) / n - 1, 1);
    stops.push(`rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)}) ${((i / n) * 100).toFixed(0)}%`);
  }
  return `linear-gradient(to top, ${stops.join(', ')})`;
}

/** Máximo |σ₁| (MPa) sobre todos los snapshots, redondeado hacia arriba a 0.1 MPa (rango simétrico de la escala). */
export function sigmaRange(stress: StressResult | undefined): number {
  if (!stress) return 1;
  let m = 0;
  for (const s of stress.snapshots)
    for (let i = 0; i < s.sigma1.length; i++) {
      const v = Math.abs(s.sigma1[i]);
      if (v > m) m = v;
    }
  return m > 0 ? Math.max(0.1, Math.ceil(m * 10) / 10) : 1;
}

/** Nivel JCI alcanzado por un I_cr mínimo: el mayor nivel cumplido, o null si I_cr < 1.0. */
export function jciLevelReached(icr: number): (typeof JCI_LEVELS)[number] | null {
  return JCI_LEVELS.find((l) => icr >= l.value) ?? null;
}

/** Texto de conclusión del nivel JCI alcanzado. */
export function jciLevelText(icr: number): string {
  const l = jciLevelReached(icr);
  return l ? `I_cr mín. = ${icr.toFixed(2)} ${l.short}: ${l.label.toLowerCase()}` : `I_cr mín. = ${icr.toFixed(2)} < 1.0: no alcanza ningún nivel JCI`;
}

/** Elementos mecánicos estimados: celdas de la malla agrupadas por el menor factor k con ≤ AUTO_MAX_ELEMENTS elementos (60 000) (coarsen 0 = automático). */
export function estimateElements(p: ProjectInput): number {
  const cells = estimateCells(p);
  const st = p.stress;
  if (!st || cells === 0) return 0;
  let k = st.coarsen === 0 ? 1 : st.coarsen;
  if (st.coarsen === 0) while (cells / (k * k * k) > AUTO_MAX_ELEMENTS && k < 8) k++;
  return Math.ceil(cells / (k * k * k));
}

/** Segundos por (elemento · paso mecánico) usados en la estimación (calibrado con el proyecto por defecto, §3.11). */
export const STRESS_S_PER_ELEMENT_STEP = 1.2e-4;

/** Tiempo estimado (s) del análisis de esfuerzos para `scenarios` escenarios: pasos × elementos × coeficiente. */
export function estimateStressSeconds(p: ProjectInput, scenarios = 2): number {
  const st = p.stress;
  if (!st || !st.enabled || !(st.everyH > 0)) return 0;
  const steps = Math.ceil(p.settings.durationH / st.everyH);
  return steps * estimateElements(p) * STRESS_S_PER_ELEMENT_STEP * scenarios;
}

// ───────────────────────────── Colores sin asignaciones (animación del visor, §4.4) ─────────────────────────────

const hexRgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];
const RGB_BELOW = hexRgb(JCI_BELOW_COLOR);
const RGB_L1 = hexRgb(JCI_LEVELS[2].color);
const RGB_L2 = hexRgb(JCI_LEVELS[1].color);
const RGB_L3 = hexRgb(JCI_LEVELS[0].color);

/** Igual que `crackIndexColor` pero escribe r,g,b (0–1) en `out[o..o+2]` sin crear arreglos (se llama por cara y por cuadro). */
export function crackIndexRgbInto(icr: number, out: Float32Array, o: number): void {
  const c = icr < 1.0 ? RGB_BELOW : icr < 1.45 ? RGB_L1 : icr < 1.85 ? RGB_L2 : RGB_L3;
  out[o] = c[0];
  out[o + 1] = c[1];
  out[o + 2] = c[2];
}

/** Igual que `sigmaColor` escribiendo en `out[o..o+2]` sin asignaciones. */
export function sigmaRgbInto(sigma: number, sigmaMax: number, out: Float32Array, o: number): void {
  const s = sigmaMax > 1e-12 ? Math.max(-1, Math.min(1, sigma / sigmaMax)) : 0;
  if (s >= 0) {
    out[o] = 1 - (1 - 0.84) * s;
    out[o + 1] = 1 - (1 - 0.16) * s;
    out[o + 2] = 1 - (1 - 0.16) * s;
  } else {
    const t = -s;
    out[o] = 1 - (1 - 0.17) * t;
    out[o + 1] = 1 - (1 - 0.37) * t;
    out[o + 2] = 1 - (1 - 0.8) * t;
  }
}
