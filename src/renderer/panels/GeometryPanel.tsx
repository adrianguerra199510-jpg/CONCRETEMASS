import { useState } from 'react';
import type { ConcreteBody } from '../../shared/types';
import { importIfc } from '../../ifc/importIfc';
import { makeBox } from '../../core/box';
import zapataUrl from '../../../samples/zapata.ifc?url';
import { useProjectActions, useStore } from '../store';
import { NumField, Section } from './fields';

// URL absoluta resuelta contra la página: válida en http(s) (vite dev/build) y bajo file:// (Electron).
const wasmPath = () => new URL('./wasm/', document.baseURI).href;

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
  const [L, setL] = useState(8);
  const [B, setB] = useState(6);
  const [H, setH] = useState(2.5);

  const load = async (getData: () => Promise<Uint8Array>) => {
    setBusy(true);
    setMsg(null);
    try {
      const list = await importIfc(await getData(), wasmPath());
      if (list.length === 0) setMsg('El archivo no contiene elementos de concreto reconocibles.');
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
              {b.source === 'ifc' ? (b.ifcType ?? 'IFC') : 'Bloque'} · {dims(b)}
            </span>
          </li>
        ))}
        {bodies.length === 0 && <li className="hint">Sin elementos.</li>}
      </ul>
      <h4>Crear bloque paramétrico</h4>
      <NumField label="Largo L (x)" unit="m" value={L} onChange={setL} minExclusive />
      <NumField label="Ancho B (y)" unit="m" value={B} onChange={setB} minExclusive />
      <NumField label="Alto H (z)" unit="m" value={H} onChange={setH} minExclusive />
      <button
        className="btn"
        disabled={!(L > 0 && B > 0 && H > 0)}
        onClick={() => act.patch({ bodies: [makeBox('Bloque', [L, B, H])] })}
      >
        Crear bloque
      </button>
    </Section>
  );
}
