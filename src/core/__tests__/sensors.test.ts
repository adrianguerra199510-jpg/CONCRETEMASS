import { describe, expect, it } from 'vitest';
import { CELL_CONCRETE, type FaceBC, type PipeCircuit, type Sensor } from '../../shared/types';
import { makeBox } from '../box';
import { voxelize } from '../voxelize';
import { concreteBoxFromGrid, deriveSetSensors, placeSensors, sensorDimensions } from '../sensors';
import { runScenario } from '../analysis';
import { makeFaces, makeInput, makeMix, makeSensorSettings } from './helpers';

const NOSOIL = { enabled: false, depth: 0, density: 1800, specificHeat: 900, conductivity: 1.5, deepTemperature: 15 };
const exposedNoBottom = (): FaceBC[] => makeFaces({ '-x': 'expuesta', '+x': 'expuesta', '-y': 'expuesta', '+y': 'expuesta', '+z': 'expuesta', '-z': 'adiabatica' });
const by = (s: Sensor[], role: Sensor['role']) => s.filter((x) => x.role === role);

describe('termocuplas: ubicación automática', () => {
  const grid = voxelize([makeBox('c', [8, 6, 2.5])], 0.25, NOSOIL);
  const bb = concreteBoxFromGrid(grid);
  const sensors = placeSensors(grid, exposedNoBottom(), [], makeSensorSettings());

  it('caja 8×6×2.5 con −z adiabática', () => {
    const rel = (p: number[]) => [p[0] - bb.min[0], p[1] - bb.min[1], p[2] - bb.min[2]];
    const core = by(sensors, 'nucleo');
    expect(core.length).toBe(1);
    const [cx, cy, cz] = rel(core[0].position);
    expect(Math.abs(cx - 4)).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(Math.abs(cy - 3)).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(cz).toBeCloseTo(0.125, 6); // cerca del fondo (−z adiabática)
    const top = rel(by(sensors, 'superficieSuperior')[0].position);
    expect(top[0]).toBeCloseTo(cx, 6);
    expect(top[1]).toBeCloseTo(cy, 6);
    expect(top[2]).toBeCloseTo(2.5 - 0.05, 6);
    const lat = rel(by(sensors, 'superficieLateral')[0].position);
    expect(lat[2]).toBeCloseTo(cz, 6);
    expect(lat[0]).toBeCloseTo(cx, 6);
    expect(Math.min(lat[1], 6 - lat[1])).toBeCloseTo(0.05, 6); // cara −y o +y (3 m, la más cercana)
    const bot = rel(by(sensors, 'fondo')[0].position);
    expect(bot[2]).toBeCloseTo(0.05, 6);
    const corner = rel(by(sensors, 'esquina')[0].position);
    expect(corner).toEqual([0.05, 0.05, 2.45]); // empate -> (−x,−y)
    const amb = rel(by(sensors, 'ambiente')[0].position);
    expect(amb).toEqual([4, -1, 2.5]);
  });

  it('etiquetas consecutivas, redundancia y redondeo a mm', () => {
    sensors.forEach((s, i) => {
      expect(s.label).toBe(`TC-${String(i + 1).padStart(2, '0')}`);
      expect(s.auto).toBe(true);
      for (const v of s.position) expect(Math.abs(v * 1000 - Math.round(v * 1000))).toBeLessThan(1e-6);
    });
    expect(sensors.map((s) => s.role)).toEqual(['nucleo', 'superficieSuperior', 'superficieLateral', 'fondo', 'esquina', 'ambiente']);
    expect(by(sensors, 'nucleo')[0].redundancy).toBe(2);
    expect(by(sensors, 'ambiente')[0].redundancy).toBe(1);
  });

  it('todas las caras expuestas: núcleo en el centro geométrico ±dx', () => {
    const f = makeFaces({ '-x': 'expuesta', '+x': 'expuesta', '-y': 'expuesta', '+y': 'expuesta', '+z': 'expuesta', '-z': 'expuesta' });
    const s = placeSensors(grid, f, [], makeSensorSettings());
    const c = by(s, 'nucleo')[0].position;
    expect(Math.abs(c[0] - (bb.min[0] + 4))).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(Math.abs(c[1] - (bb.min[1] + 3))).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(Math.abs(c[2] - (bb.min[2] + 1.25))).toBeLessThanOrEqual(0.25 + 1e-9);
  });

  it('caja 25×6×2: 3 sets de núcleo con maxCoreSpacing 10', () => {
    const g = voxelize([makeBox('c', [25, 6, 2])], 0.25, NOSOIL);
    const b = concreteBoxFromGrid(g);
    const f = makeFaces({ '-x': 'expuesta', '+x': 'expuesta', '-y': 'expuesta', '+y': 'expuesta', '+z': 'expuesta', '-z': 'expuesta' });
    const s = placeSensors(g, f, [], makeSensorSettings());
    const core = by(s, 'nucleo');
    expect(core.length).toBe(3);
    expect(core.map((x) => x.set)).toEqual([1, 2, 3]);
    const L = 25 / 3;
    core.forEach((c, i) => expect(Math.abs(c.position[0] - b.min[0] - (i + 0.5) * L)).toBeLessThanOrEqual(0.5 + 1e-9));
    expect(by(s, 'superficieSuperior').map((x) => x.set)).toEqual([1, 2, 3]);
  });

  it('esquina en la arista con menor R', () => {
    const f = makeFaces({
      '-x': { kind: 'encofrado', formworkR: 0.14 }, '+x': { kind: 'encofrado', formworkR: 0.14 },
      '-y': { kind: 'encofrado', formworkR: 0.14 }, '+y': 'expuesta', '+z': 'expuesta', '-z': 'adiabatica',
    });
    const s = placeSensors(grid, f, [], makeSensorSettings());
    const p = by(s, 'esquina')[0].position;
    // (±x, +y): R = 0.14 + 0 ; (±x, −y): 0.28 -> gana +y, y entre x iguales la primera (−x)
    expect(p[0]).toBeCloseTo(bb.min[0] + 0.05, 6);
    expect(p[1]).toBeCloseTo(bb.max[1] - 0.05, 6);
    expect(p[2]).toBeCloseTo(bb.max[2] - 0.05, 6);
  });

  it('agua, banderas e inclusión opcional', () => {
    const circuits: PipeCircuit[] = [
      { id: 'a', points: [[0.5, 0.5, 1], [7.5, 0.5, 1]] },
      { id: 'b', points: [[0.5, 1.5, 2], [7.5, 1.5, 2]] },
    ];
    const s = placeSensors(grid, exposedNoBottom(), circuits, makeSensorSettings());
    expect(s.filter((x) => x.role === 'aguaEntrada').map((x) => x.circuitId)).toEqual(['a', 'b']);
    expect(s.filter((x) => x.role === 'aguaSalida').map((x) => x.position)).toEqual([[7.5, 0.5, 1], [7.5, 1.5, 2]]);
    const none = placeSensors(grid, exposedNoBottom(), circuits, makeSensorSettings({ includeWater: false, includeCorner: false, includeBottom: false }));
    expect(none.map((x) => x.role)).toEqual(['nucleo', 'superficieSuperior', 'superficieLateral', 'ambiente']);
  });

  it('sensorDimensions', () => {
    const box = { min: [1, 2, 3] as [number, number, number], max: [9, 8, 5.5] as [number, number, number] };
    expect(sensorDimensions([5, 3, 5.45], box)).toEqual({ fromMinX: 4, fromMinY: 1, fromBottom: 2.45, depthFromTop: 0.05 });
  });
});

describe('termocuplas: serie en el análisis', () => {
  it('longitud = timeH; núcleo dentro de 2 °C del pico; ambiente; agua NaN sin enfriamiento', () => {
    const dx = 0.5;
    const grid = voxelize([makeBox('c', [8, 6, 2.5])], dx, NOSOIL);
    const faces = exposedNoBottom();
    const circuits: PipeCircuit[] = [{ id: 'c1', points: [[0.75, 0.75, 1.75], [7.25, 0.75, 1.75]].map((p) => [p[0] + dx, p[1] + dx, p[2] + dx] as [number, number, number]) }];
    const sensors = placeSensors(grid, faces, circuits, makeSensorSettings());
    const input = makeInput({
      mix: makeMix(), faces, sensors, placementTemperature: 25,
      climate: { ambientMean: 22, ambientAmplitude: 6, wind: 2, solarPeak: 800, solarAbsorptivity: 0.65, placementHour: 8 },
      settings: { durationH: 96, dtH: 1, dx, snapshotEveryH: 12 },
    });
    input.cooling.enabled = true;
    const sin = runScenario(input, grid, circuits, 'sinEnfriamiento');
    expect(sin.sensorSeries.length).toBe(sensors.length);
    for (const ss of sin.sensorSeries) expect(ss.temperature.length).toBe(sin.series.timeH.length);
    const idOf = (r: Sensor['role']) => sensors.find((s) => s.role === r)!.id;
    const get = (res: typeof sin, id: string) => res.sensorSeries.find((x) => x.sensorId === id)!.temperature;
    const core = get(sin, idOf('nucleo'));
    expect(Math.abs(Math.max(...core) - sin.peak.temperature)).toBeLessThanOrEqual(2);
    expect(core[0]).toBeCloseTo(25, 6);
    expect(get(sin, idOf('ambiente'))).toEqual(sin.series.ambient);
    expect(get(sin, idOf('aguaEntrada')).every((x) => Number.isNaN(x))).toBe(true);
    // superficie superior más fría que el núcleo en el pico
    const ip = sin.series.timeH.indexOf(sin.peak.timeH);
    expect(get(sin, idOf('superficieSuperior'))[ip]).toBeLessThan(core[ip]);
    const tc = sin.calcLog.filter((e) => e.section === 'Termocuplas' && e.pass !== undefined); // verificación de representatividad
    expect(tc.length).toBe(1);
    expect(tc[0].pass).toBe(true);

    const con = runScenario(input, grid, circuits, 'conEnfriamiento');
    const win = get(con, idOf('aguaEntrada'));
    const wout = get(con, idOf('aguaSalida'));
    expect(Number.isNaN(win[0])).toBe(true);
    expect(win[5]).toBeCloseTo(input.cooling.inletTemperature, 6);
    expect(wout[5]).toBeGreaterThan(input.cooling.inletTemperature);
    expect(Number.isNaN(win[win.length - 1])).toBe(false); // endH = 1e9 en helpers: siempre activo
  });

  it('zapata por defecto (referencia de posiciones)', () => {
    const soil = { enabled: true, depth: 1.5, density: 1800, specificHeat: 900, conductivity: 1.5, deepTemperature: 15 };
    const grid = voxelize([makeBox('z', [8, 6, 2.5])], 0.25, soil);
    const bb = concreteBoxFromGrid(grid);
    const faces = makeFaces({
      '-x': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 72 }, '+x': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 72 },
      '-y': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 72 }, '+y': { kind: 'encofrado', formworkR: 0.14, formworkRemovalH: 72 },
      '+z': { kind: 'expuesta', insulationR: 0.1, insulationRemovalH: 168 }, '-z': 'suelo',
    });
    const s = placeSensors(grid, faces, [], makeSensorSettings());
    const rows = s.map((x) => `${x.label} ${x.role} set${x.set} ${JSON.stringify(x.position.map((v) => +(v - (x.role === 'ambiente' ? 0 : 0)).toFixed(3)))} dims=${JSON.stringify(sensorDimensions(x.position, bb))}`);
    console.log('bbox', JSON.stringify(bb), '\n' + rows.join('\n'));
    expect(s.length).toBeGreaterThan(4);
    // Empates: centroide de la componente conexa de celdas empatadas -> centro geométrico en planta.
    const core = by(s, 'nucleo')[0].position;
    expect(core[0] - bb.min[0]).toBeCloseTo(4.0, 6);
    expect(core[1] - bb.min[1]).toBeCloseTo(3.0, 6);
    for (const x of s.filter((q) => q.role !== 'ambiente')) {
      const i = Math.floor((x.position[0] - grid.origin[0]) / grid.dx);
      const j = Math.floor((x.position[1] - grid.origin[1]) / grid.dx);
      const k = Math.floor((x.position[2] - grid.origin[2]) / grid.dx);
      expect(grid.mask[i + grid.nx * (j + grid.ny * k)]).toBe(CELL_CONCRETE);
    }
  });
});

describe('termocuplas: núcleo con enfriamiento y deriveSetSensors', () => {
  const grid = voxelize([makeBox('c', [8, 6, 2.5])], 0.25, NOSOIL);
  const bb = concreteBoxFromGrid(grid);
  const faces = makeFaces({ '-x': 'expuesta', '+x': 'expuesta', '-y': 'expuesta', '+y': 'expuesta', '+z': 'expuesta', '-z': 'expuesta' });

  it('tubería recta por el centro: el núcleo se aleja de la tubería (>= espaciamiento/3)', () => {
    const cz = bb.min[2] + 1.25, cy = bb.min[1] + 3;
    const circuits: PipeCircuit[] = [{ id: 'p', points: [[bb.min[0] + 0.1, cy, cz], [bb.max[0] - 0.1, cy, cz]] }];
    const sin = by(placeSensors(grid, faces, [], makeSensorSettings()), 'nucleo')[0].position;
    const con = by(placeSensors(grid, faces, circuits, makeSensorSettings()), 'nucleo')[0].position;
    const dPipe = (p: number[]) => Math.hypot(p[1] - cy, p[2] - cz);
    expect(dPipe(sin)).toBeLessThan(0.3); // sin tubería: núcleo sobre el centro
    const spacing = 1.0;
    expect(dPipe(con)).toBeGreaterThanOrEqual(spacing / 3);
  });

  it('deriveSetSensors: superior, lateral y fondo desde una posición de núcleo dada', () => {
    const core: [number, number, number] = [bb.min[0] + 2.125, bb.min[1] + 1.125, bb.min[2] + 0.875];
    const d = deriveSetSensors(grid, faces, core, 2, makeSensorSettings());
    expect(d.map((x) => x.role)).toEqual(['nucleo', 'superficieSuperior', 'superficieLateral', 'fondo']);
    expect(d.every((x) => x.set === 2 && x.auto)).toBe(true);
    expect(d[0].position).toEqual(core.map((v) => Math.round(v * 1000) / 1000));
    expect(d[1].position[0]).toBeCloseTo(core[0], 6);
    expect(d[1].position[1]).toBeCloseTo(core[1], 6);
    expect(d[1].position[2]).toBeCloseTo(bb.max[2] - 0.05, 6);
    expect(d[2].position[2]).toBeCloseTo(core[2], 6);
    expect(d[2].position[1]).toBeCloseTo(bb.min[1] + 0.05, 6); // cara −y a 1.125 m, la más cercana
    expect(d[3].position[2]).toBeCloseTo(bb.min[2] + 0.05, 6);
  });
});
