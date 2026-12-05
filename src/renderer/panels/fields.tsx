import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

function fmt(v: number): string {
  if (v === Infinity) return '∞';
  if (!Number.isFinite(v)) return '';
  return String(Number(v.toPrecision(10)));
}

interface NumFieldProps {
  label: string;
  unit?: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  minExclusive?: boolean;
  max?: number;
  allowInfinity?: boolean;
  disabled?: boolean;
  /** Error externo (p.ej. relación entre campos). */
  error?: string | null;
  title?: string;
}

/** Campo numérico con unidad visible y validación (por defecto no negativos). */
export function NumField({
  label,
  unit,
  value,
  onChange,
  min = 0,
  minExclusive,
  max,
  allowInfinity,
  disabled,
  error,
  title,
}: NumFieldProps) {
  const [text, setText] = useState(fmt(value));
  const parse = (t: string): number => {
    const s = t.trim().replace(',', '.');
    if (allowInfinity && (s === '∞' || s.toLowerCase() === 'inf')) return Infinity;
    return s === '' ? NaN : Number(s);
  };
  useEffect(() => {
    if (!Object.is(parse(text), value)) setText(fmt(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const n = parse(text);
  let msg: string | null = null;
  if (Number.isNaN(n)) msg = 'Valor no numérico';
  else if (n < min || (minExclusive && n <= min)) msg = `Debe ser ${minExclusive ? '>' : '≥'} ${min}`;
  else if (max !== undefined && n > max) msg = `Debe ser ≤ ${max}`;
  else if (n === Infinity && !allowInfinity) msg = 'Valor no finito';
  const shown = msg ?? error ?? null;
  return (
    <label className="field" title={title}>
      <span className="field-label">{label}</span>
      <input
        className={shown ? 'invalid' : ''}
        type="text"
        inputMode="decimal"
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          const v = parse(e.target.value);
          const ok =
            !Number.isNaN(v) &&
            v >= min &&
            !(minExclusive && v <= min) &&
            (max === undefined || v <= max) &&
            (v !== Infinity || allowInfinity);
          if (ok) onChange(v);
        }}
        onBlur={() => setText(fmt(value))}
      />
      <span className="field-unit">{unit ?? ''}</span>
      {shown && <span className="field-error">{shown}</span>}
    </label>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <span className="field-unit" />
    </label>
  );
}

export function CheckField({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Section({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="acc" open={open}>
      <summary>{title}</summary>
      <div className="acc-body">{children}</div>
    </details>
  );
}
