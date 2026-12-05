/**
 * Lógica pura de la animación del visor 3D (docs/ARQUITECTURA.md §4.4). Sin dependencias de DOM ni de three.js,
 * salvo `AnimationController` que usa requestAnimationFrame inyectable.
 *
 * Unidades: tiempo en h, temperatura en °C, esfuerzos en MPa, longitudes en m, volúmenes en m³.
 * Los campos se interpolan linealmente en el tiempo entre snapshots consecutivos (celda a celda / elemento a elemento).
 */
import type { ScenarioResult, StressResult } from '../../shared/types';
import { sigmaRange } from '../stressUi';

/** Campo animado seleccionable en la barra del visor. */
export type AnimField = 'temperature' | 'sigma1' | 'crackIndex' | 'cracking';

export const ANIM_FIELDS: AnimField[] = ['temperature', 'sigma1', 'crackIndex', 'cracking'];
export const ANIM_FIELD_LABELS: Record<AnimField, string> = {
  temperature: 'Temperatura (°C)',
  sigma1: 'Esfuerzo σ₁ (MPa)',
  crackIndex: 'Índice de fisuración I_cr',
  cracking: 'Fisuración',
};
/** Nombre corto para el archivo de video. */
export const ANIM_FIELD_SLUG: Record<AnimField, string> = {
  temperature: 'temperatura',
  sigma1: 'sigma1',
  crackIndex: 'icr',
  cracking: 'fisuracion',
};

/** Velocidades de reproducción disponibles (× de la velocidad base). */
export const ANIM_SPEEDS = [0.5, 1, 2, 4] as const;
/** Velocidad base (1×): un snapshot cada 250 ms. */
export const BASE_MS_PER_SNAPSHOT = 250;
/** Tope de I_cr para interpolar y mostrar (el solver usa 99 si σ₁ ≤ 0; las gráficas usan máx. 6). */
export const ICR_CAP = 6;
/** I_cr por debajo del cual la fisuración es probable (P ≥ 50 %, JCI 2016). */
export const ICR_CRACKED = 1.0;

// ───────────────────────────── Posición en la línea de tiempo ─────────────────────────────

/** Posición fraccionaria `pos` (en unidades de índice de snapshot) → snapshots vecinos i, j y peso a ∈ [0,1] de j. */
export function framePos(pos: number, n: number): { i: number; j: number; a: number } {
  if (n <= 1) return { i: 0, j: 0, a: 0 };
  const p = Math.min(Math.max(Number.isFinite(pos) ? pos : 0, 0), n - 1);
  const i = Math.min(Math.floor(p), n - 2);
  return { i, j: i + 1, a: p - i };
}

/** Tiempo (h) en la posición fraccionaria `pos` (interpolación lineal entre los tiempos de snapshot). */
export function timeAtPos(times: ArrayLike<number>, pos: number): number {
  const n = times.length;
  if (n === 0) return 0;
  const f = framePos(pos, n);
  return times[f.i] + (times[f.j] - times[f.i]) * f.a;
}

/** Posición fraccionaria correspondiente al tiempo `t` (h); inversa de `timeAtPos`, saturada a [0, n−1]. */
export function posAtTime(times: ArrayLike<number>, t: number): number {
  const n = times.length;
  if (n <= 1) return 0;
  if (t <= times[0]) return 0;
  if (t >= times[n - 1]) return n - 1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (times[m] <= t) lo = m;
    else hi = m;
  }
  const dt = times[hi] - times[lo];
  return lo + (dt > 0 ? (t - times[lo]) / dt : 0);
}

/** Etiqueta de tiempo "36.0 h (1 d 12 h)". Bajo 24 h no repite la equivalencia: "12.0 h". */
export function formatTimeLabel(h: number): string {
  const t = Math.max(0, h);
  const base = `${t.toFixed(1)} h`;
  const totalH = Math.round(t);
  if (totalH < 24) return base;
  const d = Math.floor(totalH / 24);
  const hh = totalH - d * 24;
  return `${base} (${d} d${hh > 0 ? ` ${hh} h` : ''})`;
}

// ───────────────────────────── Interpolación de campos ─────────────────────────────

/**
 * Interpola linealmente `out = a + (b − a)·alpha` por posición. Si solo uno de los dos valores es finito (celda o elemento que
 * nace entre los dos snapshots) se toma ese; si ninguno, NaN. `cap` (opcional) satura los valores antes de interpolar (I_cr).
 * `out` puede ser el mismo arreglo que `a` o `b`. Devuelve `out`.
 */
export function lerpField(a: ArrayLike<number>, b: ArrayLike<number>, alpha: number, out: Float32Array, cap = Infinity): Float32Array {
  const n = out.length;
  if (alpha <= 0) {
    for (let k = 0; k < n; k++) {
      const v = a[k];
      out[k] = v > cap ? cap : v;
    }
    return out;
  }
  for (let k = 0; k < n; k++) {
    let x = a[k];
    let y = b[k];
    if (x > cap) x = cap;
    if (y > cap) y = cap;
    const fx = x === x && x - x === 0; // finito
    const fy = y === y && y - y === 0;
    out[k] = fx && fy ? x + (y - x) * alpha : fx ? x : fy ? y : NaN;
  }
  return out;
}

/** Mínimo y máximo de un arreglo ignorando NaN/∞. [NaN, NaN] si no hay valores finitos. */
export function arrayRange(arr: ArrayLike<number>): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v < lo) lo = v; // NaN no cumple la comparación
    if (v > hi) hi = v;
  }
  return Number.isFinite(lo) && Number.isFinite(hi) ? [lo, hi] : [NaN, NaN];
}

// ───────────────────────────── Rangos globales (escala fija) ─────────────────────────────

/** Rango fijo de colores de temperatura (°C): mín/máx sobre todos los snapshots, redondeado a enteros (mín. 1 °C de ancho). */
export function temperatureRange(result: ScenarioResult | null): [number, number] {
  if (!result) return [20, 60];
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of result.snapshots) {
    const [a, b] = arrayRange(s.temperature);
    if (a < lo) lo = a;
    if (b > hi) hi = b;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [20, 60];
  lo = Math.floor(lo);
  hi = Math.ceil(hi);
  if (hi <= lo) hi = lo + 1;
  return [lo, hi];
}

/** Extremos reales de σ₁ (MPa) en todos los snapshots. [0, 0] sin esfuerzos. */
export function sigmaExtent(stress: StressResult | undefined): [number, number] {
  if (!stress) return [0, 0];
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of stress.snapshots) {
    const [a, b] = arrayRange(s.sigma1);
    if (a < lo) lo = a;
    if (b > hi) hi = b;
  }
  return Number.isFinite(lo) && Number.isFinite(hi) ? [lo, hi] : [0, 0];
}

/** Escala fija de σ₁: simétrica ±sigmaMax (MPa), redondeada hacia arriba a 0.1 MPa (stressUi.sigmaRange). */
export const sigmaScale = (stress: StressResult | undefined): number => sigmaRange(stress);

/** Rango de la escala por instante de la temperatura: enteros que cubren [lo, hi] (mín. 1 °C). */
export function instantTemperatureRange(lo: number, hi: number): [number, number] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [20, 60];
  const a = Math.floor(lo);
  let b = Math.ceil(hi);
  if (b <= a) b = a + 1;
  return [a, b];
}

/** Escala por instante de σ₁: máx |σ₁| redondeado hacia arriba a 0.1 MPa (mín. 0.1). */
export function instantSigmaScale(lo: number, hi: number): number {
  const m = Math.max(Math.abs(Number.isFinite(lo) ? lo : 0), Math.abs(Number.isFinite(hi) ? hi : 0));
  return m > 0 ? Math.max(0.1, Math.ceil(m * 10) / 10) : 0.1;
}

// ───────────────────────────── Volumen fisurado ─────────────────────────────

export interface CrackVolume {
  /** Volumen de elementos con I_cr < 1.0 (fisuración probable), m³. */
  crackedM3: number;
  /** Volumen de elementos con 1.0 ≤ I_cr < criterio (riesgo), m³. */
  riskM3: number;
  /** Volumen total de concreto (elementos activos en algún instante), m³. */
  totalM3: number;
  crackedPct: number;
  riskPct: number;
  crackedCount: number;
  riskCount: number;
}

/** Número de elementos que alguna vez estuvieron activos (mín I_cr finito): base del % de volumen. */
export function activeElementCount(minCrackIndexField: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < minCrackIndexField.length; i++) if (Number.isFinite(minCrackIndexField[i])) n++;
  return n;
}

/**
 * Volumen fisurado en un instante: Σ (elementos con I_cr < 1.0)·h³ y Σ (1.0 ≤ I_cr < crit)·h³, con h = lado del elemento (m).
 * `totalCount` = elementos de concreto totales (activeElementCount). Aproximación: los elementos de borde cuentan como h³ completos.
 * Referencia: JCI 2016 (I_cr < 1.0 ⇒ P ≥ 50 %; I_cr < 1.45 ⇒ riesgo).
 */
export function crackedVolume(icr: ArrayLike<number>, elementSize: number, totalCount: number, crit: number): CrackVolume {
  const v1 = elementSize * elementSize * elementSize;
  let c = 0;
  let r = 0;
  for (let i = 0; i < icr.length; i++) {
    const v = icr[i];
    if (v < ICR_CRACKED) c++;
    else if (v < crit) r++;
  }
  const total = totalCount * v1;
  return {
    crackedM3: c * v1,
    riskM3: r * v1,
    totalM3: total,
    crackedPct: totalCount > 0 ? (100 * c) / totalCount : 0,
    riskPct: totalCount > 0 ? (100 * r) / totalCount : 0,
    crackedCount: c,
    riskCount: r,
  };
}

/**
 * Mínimo acumulado de I_cr hasta la posición `pos` (la fisura no se cierra): min(snap₀…snapᵢ, interpolado en pos).
 * Mantiene una caché de mínimos acumulados por índice entero (se recalcula si cambia el resultado).
 */
export class CumulativeMin {
  private cum: Float32Array[] = [];
  constructor(private stress: StressResult) {}

  /** Mínimo acumulado exacto hasta el snapshot entero `i` (arreglo de la caché; no modificar). */
  at(i: number): Float32Array {
    const snaps = this.stress.snapshots;
    const last = Math.min(Math.max(i, 0), snaps.length - 1);
    for (let k = this.cum.length; k <= last; k++) {
      const cur = snaps[k].crackIndex;
      const m = new Float32Array(cur.length);
      if (k === 0) lerpField(cur, cur, 0, m, ICR_CAP);
      else {
        const prev = this.cum[k - 1];
        for (let e = 0; e < m.length; e++) {
          const a = prev[e];
          const b = Math.min(cur[e], ICR_CAP);
          m[e] = a === a && b === b ? Math.min(a, b) : a === a ? a : b;
        }
      }
      this.cum.push(m);
    }
    return this.cum[last];
  }

  /** Mínimo acumulado hasta la posición fraccionaria `pos`, escrito en `out`. `instant` es el I_cr ya interpolado en `pos`. */
  atPos(pos: number, instant: ArrayLike<number>, out: Float32Array): Float32Array {
    const { i } = framePos(pos, this.stress.snapshots.length);
    const base = this.at(i);
    for (let e = 0; e < out.length; e++) {
      const a = base[e];
      const b = instant[e];
      out[e] = a === a && b === b ? Math.min(a, b) : a === a ? a : b;
    }
    return out;
  }
}

// ───────────────────────────── Marcas de la línea de tiempo ─────────────────────────────

export type MarkKind = 'peakT' | 'maxSigma' | 'minIcr' | 'stage';
export interface TimelineMark {
  kind: MarkKind;
  timeH: number;
  /** Posición fraccionaria de snapshot (para ubicar la marca en el deslizador). */
  pos: number;
  label: string;
}

/**
 * Marcas del deslizador: pico de temperatura, máx σ₁, mín I_cr (FEM) y nacimiento de etapas (placementTimeH > 0).
 * Las marcas del mismo tipo con tiempo repetido se descartan; se ordenan por tiempo.
 */
export function timelineMarks(result: ScenarioResult | null, stages: { name: string; placementTimeH: number }[] = []): TimelineMark[] {
  if (!result || !result.snapshots.length) return [];
  const times = result.snapshots.map((s) => s.timeH);
  const marks: TimelineMark[] = [];
  const add = (kind: MarkKind, timeH: number, label: string) => {
    if (!Number.isFinite(timeH)) return;
    marks.push({ kind, timeH, pos: posAtTime(times, timeH), label });
  };
  add('peakT', result.peak.timeH, `Pico de T: ${result.peak.temperature.toFixed(1)} °C a las ${result.peak.timeH.toFixed(1)} h`);
  const s = result.stress?.series;
  if (s && s.timeH.length) {
    let kMax = 0;
    let kMin = 0;
    for (let k = 1; k < s.timeH.length; k++) {
      if (s.maxSigma1[k] > s.maxSigma1[kMax]) kMax = k;
      if (s.minCrackIndex[k] < s.minCrackIndex[kMin]) kMin = k;
    }
    add('maxSigma', s.timeH[kMax], `Máx. σ₁: ${s.maxSigma1[kMax].toFixed(2)} MPa a las ${s.timeH[kMax].toFixed(1)} h`);
    add('minIcr', s.timeH[kMin], `Mín. I_cr: ${s.minCrackIndex[kMin].toFixed(2)} a las ${s.timeH[kMin].toFixed(1)} h`);
  }
  for (const st of stages) if (st.placementTimeH > 1e-9) add('stage', st.placementTimeH, `${st.name} colocada a las ${st.placementTimeH.toFixed(1)} h`);
  return marks.sort((x, y) => x.timeH - y.timeH);
}

// ───────────────────────────── Controlador de reproducción ─────────────────────────────

export interface AnimationControllerOptions {
  /** Inyectables para pruebas. */
  raf?: (cb: (t: number) => void) => number;
  caf?: (id: number) => void;
}

/**
 * Reloj de la animación: posición fraccionaria `pos` (índice de snapshot), velocidad y bucle. Avanza con requestAnimationFrame
 * solo mientras reproduce (sin timers ocultos); `dispose()` cancela el cuadro pendiente. Velocidad base: 1 snapshot / 250 ms.
 */
export class AnimationController {
  pos = 0;
  n = 0;
  speed = 1;
  loop = true;
  playing = false;
  private raf: (cb: (t: number) => void) => number;
  private caf: (id: number) => void;
  private id = 0;
  private last = 0;
  private disposed = false;
  private posListeners = new Set<(pos: number) => void>();
  private endListeners = new Set<() => void>();

  constructor(opts: AnimationControllerOptions = {}) {
    this.raf = opts.raf ?? ((cb) => requestAnimationFrame(cb));
    this.caf = opts.caf ?? ((id) => cancelAnimationFrame(id));
  }

  /** Suscripción a los cambios de posición (cada cuadro al reproducir y en cada salto). Devuelve la función de baja. */
  onPos(cb: (pos: number) => void): () => void {
    this.posListeners.add(cb);
    return () => this.posListeners.delete(cb);
  }
  /** Suscripción al fin de la reproducción sin bucle. */
  onEnd(cb: () => void): () => void {
    this.endListeners.add(cb);
    return () => this.endListeners.delete(cb);
  }

  /** Nuevo resultado: n snapshots, posición inicial y reproducción detenida (cancela el cuadro pendiente). */
  configure(n: number, pos = 0): void {
    this.stopLoop();
    this.playing = false;
    this.n = Math.max(0, n);
    this.pos = this.clamp(pos);
    this.emit();
  }

  private clamp(p: number): number {
    return Math.min(Math.max(Number.isFinite(p) ? p : 0, 0), Math.max(0, this.n - 1));
  }

  private emit() {
    for (const cb of [...this.posListeners]) cb(this.pos);
  }

  seek(pos: number): void {
    this.pos = this.clamp(pos);
    this.emit();
  }

  /** Salta ±k snapshots enteros (cuantiza al índice entero más cercano antes de sumar). */
  step(k: number): void {
    this.seek(Math.round(this.pos) + k);
  }

  setSpeed(s: number): void {
    this.speed = s > 0 ? s : 1;
  }
  setLoop(on: boolean): void {
    this.loop = on;
  }

  play(): void {
    if (this.disposed || this.n < 2 || this.playing) return;
    if (!this.loop && this.pos >= this.n - 1 - 1e-9) this.pos = 0;
    this.playing = true;
    this.last = NaN;
    this.id = this.raf(this.frame);
  }

  pause(): void {
    this.playing = false;
    this.stopLoop();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  /**
   * Avanza `dtMs` ms (sin tocar rAF; núcleo testeable). Devuelve true si llegó al final sin bucle (detiene la reproducción).
   * Con bucle, al pasar del último snapshot vuelve al primero conservando el sobrante.
   */
  advance(dtMs: number): boolean {
    if (this.n < 2) return false;
    this.pos += (dtMs / BASE_MS_PER_SNAPSHOT) * this.speed;
    const end = this.n - 1;
    if (this.pos >= end) {
      if (this.loop) this.pos = this.pos - end;
      else {
        this.pos = end;
        this.playing = false;
        this.emit();
        return true;
      }
    }
    this.emit();
    return false;
  }

  private frame = (t: number) => {
    if (!this.playing || this.disposed) return;
    const dt = Number.isFinite(this.last) ? Math.min(t - this.last, 100) : 0; // tope 100 ms: sin saltos tras una pausa del hilo
    this.last = t;
    const ended = this.advance(dt);
    if (ended) {
      this.id = 0;
      for (const cb of [...this.endListeners]) cb();
      return;
    }
    this.id = this.raf(this.frame);
  };

  private stopLoop() {
    if (this.id) this.caf(this.id);
    this.id = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.playing = false;
    this.stopLoop();
    this.posListeners.clear();
    this.endListeners.clear();
  }
}

/** ¿Interpolar entre snapshots? Se desactiva a 4× en reproducción (< 2 cuadros por snapshot a 30 fps). */
export function shouldInterpolate(smooth: boolean, playing: boolean, speed: number): boolean {
  return smooth && !(playing && speed >= 4);
}

// ───────────────────────────── Señal de posición (fuera del store de React) ─────────────────────────────

/**
 * Posición de reproducción publicada por el visor para que el reproductor del panel derecho se mueva en vivo sin despachar al
 * store en cada cuadro (cada despacho re-renderiza toda la aplicación y bajaba los fps a la mitad). El store solo recibe el
 * índice al pausar o al saltar.
 */
export const playbackSignal = {
  pos: 0,
  times: [] as number[],
  version: 0,
  listeners: new Set<() => void>(),
  publish(pos: number, times?: number[]): void {
    this.pos = pos;
    if (times) this.times = times;
    this.version++;
    for (const cb of [...this.listeners]) cb();
  },
  subscribe: (cb: () => void): (() => void) => {
    playbackSignal.listeners.add(cb);
    return () => {
      playbackSignal.listeners.delete(cb);
    };
  },
  getVersion: (): number => playbackSignal.version,
};
