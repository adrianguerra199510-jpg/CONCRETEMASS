import { useMemo, useState } from 'react';
import { CELL_CONCRETE, CELL_SOIL } from '../../../shared/types';
import type {
  ConcreteBody,
  FaceId,
  PipeCircuit,
  ScenarioResult,
  Snapshot,
  Vec3,
  VoxelGrid,
} from '../../../shared/types';
import { defaultFaces } from '../../defaults';
import { ViewerPanel } from '../ViewerPanel';

/** Caja hecha a mano (8 vértices, 12 triángulos, normales hacia afuera). */
function makeBox(size: Vec3): ConcreteBody {
  const [a, b, c] = size;
  const positions = new Float32Array([0, 0, 0, a, 0, 0, a, b, 0, 0, b, 0, 0, 0, c, a, 0, c, a, b, c, 0, b, c]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // -z
    4, 5, 6, 4, 6, 7, // +z
    0, 1, 5, 0, 5, 4, // -y
    2, 3, 7, 2, 7, 6, // +y
    1, 2, 6, 1, 6, 5, // +x
    3, 0, 4, 3, 4, 7, // -x
  ]);
  return {
    id: 'demo',
    name: 'Zapata demo',
    source: 'box',
    positions,
    indices,
    bbox: { min: [0, 0, 0], max: size },
    selected: true,
  };
}

/** Serpentín con tramos largos en X, entrada por -x y salida por +x. */
function serpentine(id: string, z: number): PipeCircuit {
  const ys = [0.5, 1.75, 3.0, 4.25, 5.5];
  const pts: Vec3[] = [[-1, ys[0], z]];
  ys.forEach((y, i) => {
    const xa = i % 2 === 0 ? 0.4 : 7.6;
    const xb = i % 2 === 0 ? 7.6 : 0.4;
    pts.push([xa, y, z], [xb, y, z]);
  });
  pts.push([9, ys[ys.length - 1], z]);
  return { id, points: pts };
}

function makeResult(): ScenarioResult {
  const dx = 0.25;
  const soilLayers = 2;
  const nx = 32;
  const ny = 24;
  const nz = 10 + soilLayers;
  const grid: VoxelGrid = { origin: [0, 0, -soilLayers * dx], dx, nx, ny, nz, mask: new Uint8Array(nx * ny * nz), soilLayers };
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) grid.mask[i + nx * (j + ny * k)] = k < soilLayers ? CELL_SOIL : CELL_CONCRETE;
  const circuits = [serpentine('c1', 0.8), serpentine('c2', 1.7)];
  const mk = (timeH: number, amp: number): Snapshot => {
    const T = new Float32Array(nx * ny * nz);
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const x = (i + 0.5) * dx;
          const y = (j + 0.5) * dx;
          const z = grid.origin[2] + (k + 0.5) * dx;
          const r2 = ((x - 4) / 4) ** 2 + ((y - 3) / 3) ** 2 + ((z - 1.25) / 1.25) ** 2;
          T[i + nx * (j + ny * k)] = 25 + 40 * amp * Math.exp(-r2);
        }
    const water = circuits.map((c) => {
      const w = new Float32Array(c.points.length);
      for (let p = 0; p < w.length; p++) w[p] = 15 + (25 * amp * p) / (w.length - 1);
      return w;
    });
    return { timeH, temperature: T, waterTemperature: water };
  };
  const snapshots = [mk(12, 0.4), mk(36, 1), mk(72, 0.7)];
  return {
    scenario: 'conEnfriamiento',
    grid,
    circuits,
    snapshots,
    series: { timeH: [], maxConcrete: [], surfaceMean: [], differential: [], ambient: [], pipeHeatRemoval: [], waterOutlet: [], crackIndex: [] },
    peak: { temperature: 65, timeH: 36, cell: [4, 3, 1.25] },
    maxDifferential: { value: 0, timeH: 0 },
    checks: [],
    stagePeaks: [],
    sensorSeries: [],
    calcLog: [],
  };
}

export default function ViewerDemo() {
  const bodies = useMemo(() => [makeBox([8, 6, 2.5])], []);
  const result = useMemo(makeResult, []);
  const [snap, setSnap] = useState(1);
  const [faces, setFaces] = useState(() => defaultFaces());
  const [pick, setPick] = useState<'none' | 'inlet' | 'outlet'>('none');
  const [inlet, setInlet] = useState<FaceId>('-x');
  const [outlet, setOutlet] = useState<FaceId>('+x');
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', fontFamily: 'system-ui' }}>
      <div style={{ padding: 6, display: 'flex', gap: 8, alignItems: 'center', background: '#eee' }}>
        <span>Snapshot</span>
        <input type="range" min={0} max={2} value={snap} onChange={(e) => setSnap(+e.target.value)} />
        <button id="pick-in" onClick={() => setPick('inlet')}>Elegir entrada</button>
        <button id="pick-out" onClick={() => setPick('outlet')}>Elegir salida</button>
        <span>
          entrada {inlet}, salida {outlet}
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ViewerPanel
          bodies={bodies}
          circuits={result.circuits}
          pipeOuterDiameter={0.025}
          inletFace={inlet}
          outletFace={outlet}
          showInletOutlet
          result={result}
          snapshotIndex={snap}
          pickMode={pick}
          onFacePicked={(f, m) => {
            (m === 'inlet' ? setInlet : setOutlet)(f);
            setPick('none');
          }}
          onCancelPick={() => setPick('none')}
          faces={faces}
          onFaceBCChange={(bc) => setFaces((fs) => fs.map((f) => (f.face === bc.face ? bc : f)))}
          sensors={[]}
          concreteBox={{ min: [0, 0, 0], max: [8, 6, 2.5] }}
        />
      </div>
    </div>
  );
}
