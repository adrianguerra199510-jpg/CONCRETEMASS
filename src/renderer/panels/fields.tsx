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

interface ListFieldProps {
  label: string;
  unit?: string;
  values: number[];
  onChange: (v: number[]) => void;
  min?: number;
  minExclusive?: boolean;
  max?: number;
  title?: string;
}

const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/** Parsea "0.75, 1.0, 1.25" (separadores: coma, punto y coma o espacios; el decimal es el punto). */
export function parseNumberList(t: string): number[] {
  return t
    .split(/[,;\s]+/)
    .filter((x) => x !== '')
    .map((x) => Number(x));
}

/** Editor de lista de números separados por comas, con validación (al menos un valor, todos finitos y en rango). */
export function ListField({ label, unit, values, onChange, min = 0, minExclusive, max, title }: ListFieldProps) {
  const [text, setText] = useState(values.join(', '));
  useEffect(() => {
    if (!sameList(parseNumberList(text), values)) setText(values.join(', '));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values]);
  const list = parseNumberList(text);
  let msg: string | null = null;
  if (list.length === 0) msg = 'Ingrese al menos un valor';
  else if (list.some((v) => !Number.isFinite(v))) msg = 'Solo números separados por comas';
  else if (list.some((v) => v < min || (minExclusive && v <= min))) msg = `Cada valor debe ser ${minExclusive ? '>' : '≥'} ${min}`;
  else if (max !== undefined && list.some((v) => v > max)) msg = `Cada valor debe ser ≤ ${max}`;
  else if (new Set(list).size !== list.length) msg = 'Hay valores repetidos';
  return (
    <label className="listfield" title={title}>
      <span className="field-label">
        {label} {unit && <small className="field-unit">({unit})</small>} <small className="field-unit">· {list.filter(Number.isFinite).length} valor(es)</small>
      </span>
      <input
        className={msg ? 'invalid' : ''}
        type="text"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const l = parseNumberList(e.target.value);
          const ok =
            l.length > 0 &&
            l.every((v) => Number.isFinite(v) && v >= min && !(minExclusive && v <= min) && (max === undefined || v <= max)) &&
            new Set(l).size === l.length;
          if (ok) onChange(l);
        }}
        onBlur={() => setText(values.join(', '))}
      />
      {msg && <span className="field-error">{msg}</span>}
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

import { SectionIcon, iconForTitle } from '../icons/SectionIcon';

export function Section({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="acc" open={open}>
      <summary>
        {iconForTitle(title) && <SectionIcon name={iconForTitle(title)!} />}
        {title}
      </summary>
      <div className="acc-body">{children}</div>
    </details>
  );
}
