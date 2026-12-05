import { useCallback, useEffect, useState, type PointerEvent as RPointerEvent } from 'react';
import { clampPanelWidth } from './layoutMath';

/** Número persistido en localStorage (ancho de panel). */
export function usePersistedNumber(key: string, def: number): [number, (v: number) => void, () => void] {
  const [v, setV] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(key));
      return Number.isFinite(n) && n > 0 ? n : def;
    } catch {
      return def;
    }
  });
  const set = useCallback((n: number) => {
    setV(n);
    try { localStorage.setItem(key, String(n)); } catch { /* sin almacenamiento */ }
  }, [key]);
  const reset = useCallback(() => {
    setV(def);
    try { localStorage.removeItem(key); } catch { /* sin almacenamiento */ }
  }, [key, def]);
  return [v, set, reset];
}

export function useViewportWidth(): number {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const f = () => setW(window.innerWidth);
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  return w;
}

interface Props {
  /** Lado del panel que controla: 'left' crece al arrastrar a la derecha; 'right' al arrastrar a la izquierda. */
  side: 'left' | 'right';
  width: number;
  /** Ancho del panel opuesto (para reservar espacio al visor). */
  otherWidth: number;
  onChange: (w: number) => void;
  onReset: () => void;
}

/** Divisor arrastrable (también con flechas del teclado); doble clic = restablecer. */
export function Splitter({ side, width, otherWidth, onChange, onReset }: Props) {
  const sign = side === 'left' ? 1 : -1;
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const w0 = width;
    document.body.classList.add('resizing');
    const move = (ev: PointerEvent) => onChange(clampPanelWidth(w0 + sign * (ev.clientX - x0), window.innerWidth, otherWidth));
    const up = () => {
      document.body.classList.remove('resizing');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  return (
    <div
      className={`splitter splitter-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={width}
      tabIndex={0}
      title="Arrastre para cambiar el ancho; doble clic para restablecer"
      data-testid={`splitter-${side}`}
      onPointerDown={down}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const d = e.key === 'ArrowLeft' ? -20 : e.key === 'ArrowRight' ? 20 : 0;
        if (d) onChange(clampPanelWidth(width + sign * d, window.innerWidth, otherWidth));
      }}
    />
  );
}
