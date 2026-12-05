import { useEffect, useRef, useState } from 'react';
import type { FaceBC, FaceKind, FormworkMaterial } from '../../shared/types';
import { FACE_LABELS } from '../defaults';
import { FACE_KIND_LABELS, FACE_KIND_ORDER, FORMWORK_LABELS, FORMWORK_ORDER, withKind, withMaterial } from '../faceUi';

interface Props {
  bc: FaceBC;
  /** Posición del cursor relativa al contenedor del visor, px. */
  x: number;
  y: number;
  /** Tamaño del contenedor, para mantener el menú dentro. */
  bounds: { w: number; h: number };
  onApply: (bc: FaceBC) => void;
  onCancel: () => void;
}

/** Campo numérico compacto con texto libre; admite "∞" cuando allowInf. Informa null si es inválido. */
function Num({
  label,
  value,
  allowInf,
  min = 0,
  onChange,
}: {
  label: string;
  value: number;
  allowInf?: boolean;
  min?: number;
  onChange: (v: number | null) => void;
}) {
  const [text, setText] = useState(value === Infinity ? '∞' : String(Number(value.toPrecision(8))));
  const parse = (t: string): number | null => {
    const s = t.trim().replace(',', '.');
    if (allowInf && (s === '∞' || s.toLowerCase() === 'inf' || s === '')) return Infinity;
    const n = Number(s);
    return s !== '' && Number.isFinite(n) && n >= min ? n : null;
  };
  const bad = parse(text) === null;
  return (
    <label className="fcm-row">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        className={bad ? 'invalid' : ''}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parse(e.target.value));
        }}
      />
    </label>
  );
}

/** Menú contextual flotante de condición de cara (docs/ARQUITECTURA.md §4.1). */
export function FaceContextMenu({ bc, x, y, bounds, onApply, onCancel }: Props) {
  const [draft, setDraft] = useState<FaceBC>(bc);
  const [valid, setValid] = useState({ fr: true, fh: true, ir: true, ih: true, ct: true });
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onCancel();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown, true);
    };
  }, [onCancel]);

  // Mantener el menú dentro del visor
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    setPos({
      left: Math.max(4, Math.min(x, bounds.w - w - 4)),
      top: Math.max(4, Math.min(y, bounds.h - h - 4)),
    });
  }, [x, y, bounds.w, bounds.h, draft.kind, draft.formworkMaterial]);

  const enc = draft.kind === 'encofrado';
  const contact = draft.kind === 'concretoExistente' || draft.kind === 'suelo';
  const set = (p: Partial<FaceBC>, key: keyof typeof valid, v: number | null) => {
    setValid((s) => ({ ...s, [key]: v !== null }));
    if (v !== null) setDraft((d) => ({ ...d, ...p }));
  };
  const okAll = (enc ? valid.fr && valid.fh : true) && (enc || draft.kind === 'expuesta' ? valid.ir && valid.ih : true) && (contact ? valid.ct : true);

  return (
    <div
      ref={ref}
      className="fcm"
      style={{ left: pos.left, top: pos.top }}
      role="dialog"
      aria-label="Condición de cara"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="fcm-title">{FACE_LABELS[bc.face]}</div>
      <div className="fcm-kinds" role="radiogroup">
        {FACE_KIND_ORDER.map((k: FaceKind) => (
          <label key={k} className={`fcm-kind ${draft.kind === k ? 'on' : ''}`}>
            <input type="radio" name="fcm-kind" checked={draft.kind === k} onChange={() => setDraft((d) => withKind(d, k))} />
            {FACE_KIND_LABELS[k]}
          </label>
        ))}
      </div>

      {enc && (
        <>
          <label className="fcm-row">
            <span>Material</span>
            <select value={draft.formworkMaterial} onChange={(e) => setDraft((d) => withMaterial(d, e.target.value as FormworkMaterial))}>
              {FORMWORK_ORDER.map((m) => (
                <option key={m} value={m}>
                  {FORMWORK_LABELS[m]}
                </option>
              ))}
            </select>
          </label>
          {draft.formworkMaterial === 'personalizado' ? (
            <Num label="R encofrado (m²K/W)" value={draft.formworkR} onChange={(v) => set({ formworkR: v ?? 0 }, 'fr', v)} />
          ) : (
            <div className="fcm-note">R = {draft.formworkR} m²K/W</div>
          )}
          <Num label="Retiro del encofrado (h)" value={draft.formworkRemovalH} allowInf onChange={(v) => set({ formworkRemovalH: v ?? 0 }, 'fh', v)} />
        </>
      )}
      {(enc || draft.kind === 'expuesta') && (
        <>
          <Num label={enc ? 'Aislamiento R (m²K/W)' : 'Manta de curado R (m²K/W)'} value={draft.insulationR} onChange={(v) => set({ insulationR: v ?? 0 }, 'ir', v)} />
          <Num label="Retiro del aislamiento (h)" value={draft.insulationRemovalH} allowInf onChange={(v) => set({ insulationRemovalH: v ?? 0 }, 'ih', v)} />
        </>
      )}
      {contact && (
        <Num
          label={draft.kind === 'suelo' ? 'T del suelo (°C)' : 'T del concreto existente (°C)'}
          value={draft.contactTemperature}
          min={-50}
          onChange={(v) => set({ contactTemperature: v ?? 0 }, 'ct', v)}
        />
      )}
      {draft.kind === 'adiabatica' && <div className="fcm-note">Sin flujo de calor (plano de simetría).</div>}

      <div className="fcm-note fcm-warn">Aplica a todas las caras con esta orientación</div>
      <div className="fcm-actions">
        <button type="button" onClick={onCancel}>
          Cancelar
        </button>
        <button type="button" className="primary" disabled={!okAll} onClick={() => onApply(draft)}>
          Aplicar
        </button>
      </div>
    </div>
  );
}
