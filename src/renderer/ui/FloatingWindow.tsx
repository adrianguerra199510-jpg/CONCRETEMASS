import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { clampRect, initialWindowRect, moveRect, resizeRect, type Rect, type ResizeHandle } from './layoutMath';

/** z-index global de ventanas flotantes y registro de las abiertas (id -> z) para Esc y "traer al frente". */
let zCounter = 1000;
let idCounter = 0;
const open = new Map<number, number>();

/** Número de ventanas flotantes abiertas (otros manejadores de Esc lo consultan). */
export function openFloatingCount(): number {
  return open.size;
}

const HANDLES: ResizeHandle[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

interface Props {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** Fracción inicial del viewport (por defecto 0.7). */
  initialFraction?: number;
  className?: string;
  /** Muestra el botón maximizar (doble clic en la barra también). */
  maximizable?: boolean;
  /** Controles extra en la barra de título (a la izquierda de maximizar/cerrar). */
  actions?: ReactNode;
}

/** Ventana flotante genérica (portal sobre document.body): arrastrable, redimensionable, al frente con clic, cierra con × o Esc. */
export function FloatingWindow({ title, onClose, children, initialFraction = 0.7, className, maximizable, actions }: Props) {
  const idRef = useRef(0);
  if (idRef.current === 0) idRef.current = ++idCounter;
  const id = idRef.current;
  const [rect, setRect] = useState<Rect>(() => initialWindowRect(window.innerWidth, window.innerHeight, initialFraction, open.size));
  const [maxed, setMaxed] = useState(false);
  const [z, setZ] = useState(() => ++zCounter);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const front = useCallback(() => {
    const nz = ++zCounter;
    open.set(id, nz);
    setZ(nz);
  }, [id]);

  useEffect(() => {
    open.set(id, z);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      let top = -1;
      let topZ = -Infinity;
      for (const [k, v] of open) if (v > topZ) { topZ = v; top = k; }
      if (top !== id) return;
      // Solo cierra la ventana superior: se detiene el evento para que ni otras ventanas (cuyo estado podría ya haberse
      // actualizado por microtareas entre manejadores) ni otros manejadores de Esc lo procesen.
      e.preventDefault();
      e.stopImmediatePropagation();
      onCloseRef.current();
    };
    const onResize = () => setRect((r) => clampRect(r, window.innerWidth, window.innerHeight));
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      open.delete(id);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const gesture = (e: RPointerEvent, compute: (start: Rect, dx: number, dy: number) => Rect) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const start = rect;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const move = (ev: PointerEvent) => setRect(compute(start, ev.clientX - x0, ev.clientY - y0));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  return createPortal(
    <div
      className={`fw${className ? ` ${className}` : ''}`}
      role="dialog"
      style={maxed ? { left: 0, top: 0, width: '100vw', height: '100vh', zIndex: z, borderRadius: 0 } : { left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: z }}
      onPointerDownCapture={front}
      data-testid="floating-window"
    >
      <div
        className="fw-title"
        onDoubleClick={maximizable ? () => setMaxed((m) => !m) : undefined}
        onPointerDown={(e) => {
          if (maxed || (e.target as HTMLElement).closest('button, input, select')) return;
          gesture(e, (s, dx, dy) => moveRect(s, dx, dy, window.innerWidth, window.innerHeight));
        }}
      >
        <span className="fw-title-text">{title}</span>
        <span className="fw-btns">
        {actions}
        {maximizable && (
          <button className="fw-close" onClick={() => setMaxed((m) => !m)} title={maxed ? 'Restaurar tamaño' : 'Maximizar'} aria-label="Maximizar" data-testid="fw-maximize">
            {maxed ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        )}
        <button className="fw-close" onClick={onClose} title="Cerrar (Esc)" aria-label="Cerrar">
          <X size={16} />
        </button>
        </span>
      </div>
      <div className="fw-body">{children}</div>
      {!maxed && HANDLES.map((h) => (
        <div
          key={h}
          className={`fw-h fw-h-${h}`}
          onPointerDown={(e) => gesture(e, (s, dx, dy) => resizeRect(s, h, dx, dy, window.innerWidth, window.innerHeight))}
        />
      ))}
    </div>,
    document.body,
  );
}
