import { useState } from 'react';
import type { ConcreteBody } from '../../shared/types';
import { importIfcDetailed } from '../../ifc/importIfc';
import { makeBox } from '../../core/box';
import { makeHollowBox, makePrism, makeTruncatedPyramid } from '../../core/shapes';
import zapataUrl from '../../../samples/zapata.ifc?url';
import { useProjectActions, useStore } from '../store';
import { NumField, SelectField, Section } from './fields';

// URL absoluta resuelta contra la página: válida en http(s) (vite dev/build) y bajo file:// (Electron).
const wasmPath = () => new URL('./wasm/', document.baseURI).href;

const IGNORED_LABEL: Record<string, string> = {
  IFCREINFORCINGBAR: 'barras de refuerzo',
  IFCREINFORCINGMESH: 'mallas de refuerzo',
  IFCTENDON: 'tendones',
  IFCTENDONANCHOR: 'anclajes de tendón',
  IFCDISCRETEACCESSORY: 'accesorios',
  IFCMECHANICALFASTENER: 'sujetadores',
  IFCFASTENER: 'sujetadores',
};

type Shape = 'bloque' | 'piramide' | 'prisma' | 'hueco';

/** "x,y; x,y; …" → vértices; null si hay menos de 3 o alguno no es numérico. */
function parsePolygon(text: string): [number, number][] | null {
  const pts = text.split(';').map((t) => t.trim()).filter(Boolean).map((t) => t.split(/[,\s]+/).map(Number));
  if (pts.length < 3 || pts.some((p) => p.length !== 2 || p.some((v) => !Number.isFinite(v)))) return null;
  return pts as [number, number][];
}

function dims(b: ConcreteBody): string {
  const d = [0, 1, 2].map((i) => (b.bbox.max[i] - b.bbox.min[i]).toFixed(2));
  return `${d[0]} × ${d[1]} × ${d[2]} m`;
}

export function GeometryPanel() {
  const { state } = useStore();
  const act = useProjectActions();
  const bodies = state.project.bodies;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [ifcInfo, setIfcInfo] = useState<string[]>([]);
  const [phases, setPhases] = useState<Record<string, string>>({});
  const [L, setL] = useState(8);
  const [B, setB] = useState(6);
  const [H, setH] = useState(2.5);
  const [shape, setShape] = useState<Shape>('bloque');
  const [topL, setTopL] = useState(4);
  const [topB, setTopB] = useState(3);
  const [vL, setVL] = useState(3);
  const [vB, setVB] = useState(3);
  const [vH, setVH] = useState(1.5);
  const [polyText, setPolyText] = useState('0,0; 8,0; 8,3; 3,3; 3,8; 0,8');
  const poly = parsePolygon(polyText);
  const shapeOk =
    shape === 'prisma' ? poly !== null && H > 0
    : shape === 'piramide' ? L > 0 && B > 0 && H > 0 && topL >= 0 && topB >= 0
    : shape === 'hueco' ? L > 0 && B > 0 && H > 0 && vL > 0 && vB > 0 && vH > 0 && vL < L && vB < B && vH < H
    : L > 0 && B > 0 && H > 0;
  const createShape = () => {
    try {
      const body =
        shape === 'prisma' ? makePrism('Prisma', poly!, H)
        : shape === 'piramide' ? makeTruncatedPyramid('Pirámide truncada', L, B, topL, topB, H)
        : shape === 'hueco' ? makeHollowBox('Bloque con vacío', L, B, H, vL, vB, vH)
        : makeBox('Bloque', [L, B, H]);
      act.patch({ bodies: [body] });
      setIfcInfo([]);
      setMsg(null);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const load = async (getData: () => Promise<Uint8Array>) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await importIfcDetailed(await getData(), wasmPath());
      const list = r.bodies;
      if (list.length === 0) setMsg('El archivo no contiene elementos de concreto reconocibles.');
      const info = Object.entries(r.ignored).map(([t, n]) => `Ignorados (no son concreto): ${n} ${IGNORED_LABEL[t] ?? t}`);
      setIfcInfo([...info, ...r.warnings]);
      setPhases(r.phases);
      act.patch({ bodies: list });
    } catch (e) {
      setMsg(`Error al importar IFC: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string, selected: boolean) =>
    act.update((p) => ({ ...p, bodies: p.bodies.map((b) => (b.id === id ? { ...b, selected } : b)) }));

  return (
    <Section title="1. Geometría" open>
      <div className="row">
        <label className="btn">
          Importar IFC…
          <input
            type="file"
            accept=".ifc"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void load(async () => new Uint8Array(await f.arrayBuffer()));
            }}
          />
        </label>
        <button
          className="btn"
          disabled={busy}
          onClick={() =>
            void load(async () => {
              const r = await fetch(zapataUrl);
              if (!r.ok) throw new Error(`No se pudo cargar el ejemplo (${r.status})`);
              return new Uint8Array(await r.arrayBuffer());
            })
          }
        >
          Cargar ejemplo IFC
        </button>
      </div>
      {busy && <p className="hint">Importando…</p>}
      {msg && <p className="msg-error">{msg}</p>}
      <h4>Elementos (marque los que forman el vaciado)</h4>
      <ul className="bodies">
        {bodies.map((b) => (
          <li key={b.id}>
            <label>
              <input type="checkbox" checked={b.selected} onChange={(e) => toggle(b.id, e.target.checked)} />
              <span className="body-name">{b.name}</span>
            </label>
            <span className="body-meta">
              {b.ifcType ?? (b.source === 'ifc' ? 'IFC' : 'Bloque')} · {dims(b)}
              {phases[b.id] ? ` · fase ${phases[b.id]}` : ''}
            </span>
          </li>
        ))}
        {bodies.length === 0 && <li className="hint">Sin elementos.</li>}
        {ifcInfo.map((t) => (
          <li key={t} className="hint">{t}</li>
        ))}
      </ul>
      <h4>Crear bloque paramétrico</h4>
      <SelectField
        label="Forma"
        value={shape}
        options={[
          { value: 'bloque', label: 'Bloque' },
          { value: 'piramide', label: 'Pirámide truncada' },
          { value: 'prisma', label: 'Prisma (polígono en planta)' },
          { value: 'hueco', label: 'Bloque con vacío interno' },
        ]}
        onChange={setShape}
      />
      {shape === 'prisma' ? (
        <label className="field">
          <span className="field-label">Vértices "x,y; x,y; …" (m)</span>
          <input type="text" value={polyText} onChange={(e) => setPolyText(e.target.value)} />
          {poly === null && <span className="msg-error">Polígono inválido (mín. 3 vértices numéricos).</span>}
        </label>
      ) : (
        <>
          <NumField label="Largo L (x)" unit="m" value={L} onChange={setL} minExclusive />
          <NumField label="Ancho B (y)" unit="m" value={B} onChange={setB} minExclusive />
        </>
      )}
      <NumField label="Alto H (z)" unit="m" value={H} onChange={setH} minExclusive />
      {shape === 'piramide' && (
        <>
          <NumField label="Tope: largo (x)" unit="m" value={topL} onChange={setTopL} />
          <NumField label="Tope: ancho (y)" unit="m" value={topB} onChange={setTopB} />
        </>
      )}
      {shape === 'hueco' && (
        <>
          <NumField label="Vacío: largo (x)" unit="m" value={vL} onChange={setVL} minExclusive />
          <NumField label="Vacío: ancho (y)" unit="m" value={vB} onChange={setVB} minExclusive />
          <NumField label="Vacío: alto (z)" unit="m" value={vH} onChange={setVH} minExclusive />
          <p className="hint">El vacío queda centrado en el bloque.</p>
        </>
      )}
      <button className="btn" disabled={!shapeOk} onClick={createShape}>
        Crear {shape === 'bloque' ? 'bloque' : 'forma'}
      </button>
    </Section>
  );
}
