/**
 * Mapa de colores "turbo" (Google, aproximación polinómica de Mikhailov, dominio público).
 * Unidades: t01 adimensional en [0,1]; temperaturas en °C.
 */

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Color turbo [r,g,b] con componentes 0–1. */
export function turbo(t01: number): [number, number, number] {
  const t = clamp01(Number.isFinite(t01) ? t01 : 0);
  const r =
    0.13572138 + t * (4.6153926 + t * (-42.66032258 + t * (132.13108234 + t * (-152.94239396 + t * 59.28637943))));
  const g =
    0.09140261 + t * (2.19418839 + t * (4.84296658 + t * (-14.18503333 + t * (4.27729857 + t * 2.82956604))));
  const b =
    0.1066733 + t * (12.64194608 + t * (-60.58204836 + t * (110.36276771 + t * (-89.90310912 + t * 27.34824973))));
  return [clamp01(r), clamp01(g), clamp01(b)];
}

/** Color de una temperatura T (°C) dentro del rango [min, max] (°C). */
export function temperatureColor(T: number, min: number, max: number): [number, number, number] {
  const span = max - min;
  const t = span > 1e-9 ? (T - min) / span : 0.5;
  return turbo(t);
}

/** Gradiente CSS vertical (mínimo abajo, máximo arriba) para la leyenda. */
export function colormapCssGradient(): string {
  const stops: string[] = [];
  const n = 12;
  for (let i = 0; i <= n; i++) {
    const [r, g, b] = turbo(i / n);
    stops.push(`rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)}) ${((i / n) * 100).toFixed(1)}%`);
  }
  return `linear-gradient(to top, ${stops.join(', ')})`;
}
