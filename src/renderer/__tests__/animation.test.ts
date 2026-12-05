import { describe, expect, it } from 'vitest';
import type { ScenarioResult, StressResult, VoxelGrid } from '../../shared/types';
import { CELL_AIR, CELL_CONCRETE, CELL_SOIL, NO_STAGE } from '../../shared/types';
import {
  AnimationController,
  BASE_MS_PER_SNAPSHOT,
  CumulativeMin,
  activeElementCount,
  arrayRange,
  crackedVolume,
  formatTimeLabel,
  framePos,
  instantSigmaScale,
  instantTemperatureRange,
  lerpField,
  posAtTime,
  shouldInterpolate,
  sigmaExtent,
  temperatureRange,
  timeAtPos,
  timelineMarks,
} from '../viewer/animation';
import { buildShell, newRegionBuf, regionBoundary, shellFaceElements } from '../viewer/animationGeometry';
import { crackIndexColor, crackIndexRgbInto, sigmaColor, sigmaRgbInto } from '../stressUi';

const f32 = (...v: number[]) => new Float32Array(v);

function grid(nx: number, ny: number, nz: number, fill = CELL_CONCRETE): VoxelGrid {
  return { origin: [0, 0, 0], dx: 0.5, nx, ny, nz, mask: new Uint8Array(nx * ny * nz).fill(fill), soilLayers: 0 };
}

/** Resultado sintético: 3 snapshots (0, 6, 12 h), 2 celdas, 2 elementos. */
function result(): ScenarioResult {
  const g = grid(2, 1, 1);
  const stress: StressResult = {
    elementGrid: { origin: [0, 0, 0], size: 0.5, nx: 2, ny: 1, nz: 1, coarsen: 1 },
    snapshots: [
      { timeH: 0, sigma1: f32(0, 0), crackIndex: f32(99, 99) },
      { timeH: 6, sigma1: f32(1, -2), crackIndex: f32(1.2, 3) },
      { timeH: 12, sigma1: f32(3, 0.5), crackIndex: f32(0.8, 99) },
    ],
    series: {
      timeH: [0, 6, 12], maxSigma1: [0, 1, 3], minCrackIndex: [99, 1.2, 0.8],
      sigmaCritical: [], ftCritical: [], thermalStrainCritical: [], autogenousStrainCritical: [], dryingStrainCritical: [],
    },
    critical: { timeH: 12, position: [0, 0, 0], sigma1: 3, ft: 2.4, crackIndex: 0.8, probability: 0.6, zone: 'superficie' },
    minCrackIndexField: f32(0.8, 3),
    shrinkageSummary: { autogenousFinal: 0, dryingSurfaceMax: 0 },
    riskVolumeFraction: 0.5,
    sensorSeries: [],
    solverStats: { steps: 1, avgIterations: 1, elements: 2, elapsedS: 0 },
  };
  return {
    scenario: 'sinEnfriamiento', grid: g, circuits: [],
    series: { timeH: [0, 6, 12], maxConcrete: [], surfaceMean: [], differential: [], ambient: [], pipeHeatRemoval: [], waterOutlet: [], crackIndex: [] },
    snapshots: [
      { timeH: 0, temperature: f32(20, 22), waterTemperature: [] },
      { timeH: 6, temperature: f32(40.2, NaN), waterTemperature: [] },
      { timeH: 12, temperature: f32(30, 31), waterTemperature: [] },
    ],
    peak: { temperature: 40.2, timeH: 6, cell: [0, 0, 0] },
    maxDifferential: { value: 5, timeH: 6 }, checks: [], stress, stagePeaks: [], sensorSeries: [], calcLog: [],
  };
}

describe('posición y tiempo', () => {
  it('framePos interpola entre snapshots vecinos y satura', () => {
    expect(framePos(0, 5)).toEqual({ i: 0, j: 1, a: 0 });
    const f = framePos(2.25, 5);
    expect(f.i).toBe(2);
    expect(f.j).toBe(3);
    expect(f.a).toBeCloseTo(0.25, 12);
    expect(framePos(4, 5)).toEqual({ i: 3, j: 4, a: 1 });
    expect(framePos(99, 5)).toEqual({ i: 3, j: 4, a: 1 });
    expect(framePos(-3, 5)).toEqual({ i: 0, j: 1, a: 0 });
    expect(framePos(0.5, 1)).toEqual({ i: 0, j: 0, a: 0 });
  });
  it('timeAtPos y posAtTime son inversas (malla de tiempos no uniforme)', () => {
    const t = [0, 6, 12, 36];
    expect(timeAtPos(t, 1.5)).toBeCloseTo(9, 12);
    expect(timeAtPos(t, 2.5)).toBeCloseTo(24, 12);
    expect(posAtTime(t, 24)).toBeCloseTo(2.5, 12);
    for (const p of [0, 0.3, 1, 2.7, 3]) expect(posAtTime(t, timeAtPos(t, p))).toBeCloseTo(p, 9);
    expect(posAtTime(t, -5)).toBe(0);
    expect(posAtTime(t, 99)).toBe(3);
  });
  it('etiqueta de tiempo: 36.0 h (1 d 12 h)', () => {
    expect(formatTimeLabel(36)).toBe('36.0 h (1 d 12 h)');
    expect(formatTimeLabel(48)).toBe('48.0 h (2 d)');
    expect(formatTimeLabel(12)).toBe('12.0 h');
    expect(formatTimeLabel(168)).toBe('168.0 h (7 d)');
  });
});

describe('interpolación de campos', () => {
  it('lineal en el tiempo: a + (b − a)·α', () => {
    const out = new Float32Array(2);
    lerpField(f32(20, 40), f32(30, 0), 0.25, out);
    expect(out[0]).toBeCloseTo(22.5, 5);
    expect(out[1]).toBeCloseTo(30, 5);
    lerpField(f32(20, 40), f32(30, 0), 0, out);
    expect([out[0], out[1]]).toEqual([20, 40]);
    lerpField(f32(20, 40), f32(30, 0), 1, out);
    expect([out[0], out[1]]).toEqual([30, 0]);
  });
  it('NaN: toma el valor finito (elemento que nace) o NaN si ninguno', () => {
    const out = new Float32Array(3);
    lerpField(f32(NaN, 5, NaN), f32(7, NaN, NaN), 0.5, out);
    expect(out[0]).toBe(7);
    expect(out[1]).toBe(5);
    expect(Number.isNaN(out[2])).toBe(true);
  });
  it('tope de I_cr: 99 se satura a 6 antes de interpolar', () => {
    const out = new Float32Array(1);
    lerpField(f32(99), f32(1), 0.5, out, 6);
    expect(out[0]).toBeCloseTo(3.5, 5);
  });
  it('arrayRange ignora NaN', () => {
    expect(arrayRange(f32(3, NaN, -1, 8))).toEqual([-1, 8]);
    expect(arrayRange(f32(NaN, NaN)).every(Number.isNaN)).toBe(true);
  });
});

describe('rangos globales (escala fija)', () => {
  it('temperatura: mín/máx de todos los snapshots redondeado a enteros', () => {
    expect(temperatureRange(result())).toEqual([20, 41]);
    expect(temperatureRange(null)).toEqual([20, 60]);
  });
  it('σ₁: extremos reales y escala simétrica', () => {
    expect(sigmaExtent(result().stress)).toEqual([-2, 3]);
    expect(instantSigmaScale(-2, 3)).toBe(3);
    expect(instantSigmaScale(-0.04, 0.02)).toBe(0.1);
    expect(instantSigmaScale(NaN, NaN)).toBe(0.1);
    expect(instantTemperatureRange(20.3, 38.1)).toEqual([20, 39]);
    expect(instantTemperatureRange(30, 30)).toEqual([30, 31]);
  });
});

describe('volumen fisurado por instante', () => {
  it('Σ elementos × h³ y % del total (h = 0.5 m → 0.125 m³ por elemento)', () => {
    const icr = f32(0.5, 0.99, 1.0, 1.3, 1.45, 2, 99, NaN);
    const v = crackedVolume(icr, 0.5, 7, 1.45);
    expect(v.crackedCount).toBe(2); // 0.5 y 0.99
    expect(v.riskCount).toBe(2); // 1.0 y 1.3 (1.45 no es < 1.45)
    expect(v.crackedM3).toBeCloseTo(2 * 0.125, 12);
    expect(v.riskM3).toBeCloseTo(2 * 0.125, 12);
    expect(v.totalM3).toBeCloseTo(7 * 0.125, 12);
    expect(v.crackedPct).toBeCloseTo((100 * 2) / 7, 10);
    expect(v.riskPct).toBeCloseTo((100 * 2) / 7, 10);
  });
  it('total = elementos activos en algún instante; sin total no hay división por cero', () => {
    expect(activeElementCount(f32(0.8, NaN, 3))).toBe(2);
    expect(crackedVolume(f32(0.5), 1, 0, 1.45).crackedPct).toBe(0);
  });
  it('sobre el resultado sintético: instante 12 h y acumulado', () => {
    const r = result();
    const total = activeElementCount(r.stress!.minCrackIndexField);
    expect(total).toBe(2);
    const last = r.stress!.snapshots[2].crackIndex;
    expect(crackedVolume(last, 0.5, total, 1.45).crackedCount).toBe(1); // 0.8
    // mínimo acumulado hasta 6 h: [1.2, 3] → ninguno fisurado, uno en riesgo
    const c = new CumulativeMin(r.stress!);
    const at1 = c.at(1);
    expect([at1[0], at1[1]]).toEqual([Math.fround(1.2), 3]);
    expect(crackedVolume(at1, 0.5, total, 1.45).riskCount).toBe(1);
  });
});

describe('fisuración acumulada (mínimo de I_cr hasta t)', () => {
  it('no se cierra: el acumulado es monótono no creciente', () => {
    const st = result().stress!;
    // reabrimos el elemento 0: I_cr sube de 0.8 a 5 en el último snapshot
    st.snapshots[2].crackIndex = f32(5, 99);
    const c = new CumulativeMin(st);
    const out = new Float32Array(2);
    const inst = new Float32Array(2);
    lerpField(st.snapshots[1].crackIndex, st.snapshots[2].crackIndex, 1, inst, 6);
    c.atPos(2, inst, out);
    expect(out[0]).toBeCloseTo(1.2, 5); // instantáneo 5, pero el acumulado conserva el mínimo 1.2
    expect(out[1]).toBeCloseTo(3, 5);
    // a mitad del intervalo el interpolado (3.1) no reemplaza al mínimo previo
    lerpField(st.snapshots[1].crackIndex, st.snapshots[2].crackIndex, 0.5, inst, 6);
    c.atPos(1.5, inst, out);
    expect(out[0]).toBeCloseTo(1.2, 5);
  });
});

describe('marcas de la línea de tiempo', () => {
  it('pico de T, máx σ₁, mín I_cr y nacimiento de etapas, ordenadas por tiempo', () => {
    const r = result();
    const m = timelineMarks(r, [
      { name: 'Capa 1', placementTimeH: 0 },
      { name: 'Capa 2', placementTimeH: 9 },
    ]);
    expect(m.map((x) => x.kind)).toEqual(['peakT', 'stage', 'maxSigma', 'minIcr']);
    expect(m.map((x) => x.timeH)).toEqual([6, 9, 12, 12]);
    expect(m[0].pos).toBeCloseTo(1, 12);
    expect(m[1].pos).toBeCloseTo(1.5, 12); // 9 h entre los snapshots 6 h y 12 h
    expect(m[2].pos).toBeCloseTo(2, 12);
    expect(m[1].label).toContain('Capa 2');
  });
  it('sin esfuerzos solo hay pico de T; sin resultado, ninguna', () => {
    const r = { ...result(), stress: undefined };
    expect(timelineMarks(r).map((x) => x.kind)).toEqual(['peakT']);
    expect(timelineMarks(null)).toEqual([]);
  });
});

describe('controlador de reproducción', () => {
  const mk = (n: number) => {
    const c = new AnimationController({ raf: () => 1, caf: () => undefined });
    c.configure(n, 0);
    return c;
  };
  it('1× = 1 snapshot cada 250 ms; 2× el doble; 0.5× la mitad', () => {
    const c = mk(10);
    c.advance(BASE_MS_PER_SNAPSHOT);
    expect(c.pos).toBeCloseTo(1, 12);
    c.setSpeed(2);
    c.advance(BASE_MS_PER_SNAPSHOT);
    expect(c.pos).toBeCloseTo(3, 12);
    c.setSpeed(0.5);
    c.advance(BASE_MS_PER_SNAPSHOT);
    expect(c.pos).toBeCloseTo(3.5, 12);
  });
  it('bucle: vuelve al inicio conservando el sobrante; sin bucle: se detiene al final y avisa', () => {
    const c = mk(5); // posiciones 0..4
    c.pos = 3.9;
    c.setLoop(true);
    c.playing = true;
    expect(c.advance(250)).toBe(false);
    expect(c.pos).toBeCloseTo(0.9, 9);
    c.setLoop(false);
    c.pos = 3.9;
    expect(c.advance(250)).toBe(true);
    expect(c.pos).toBe(4);
    expect(c.playing).toBe(false);
  });
  it('step, seek saturado y notificación a los oyentes', () => {
    const c = mk(5);
    const seen: number[] = [];
    c.onPos((p) => seen.push(p));
    c.step(1);
    c.step(1);
    c.step(-5);
    c.seek(99);
    expect(seen).toEqual([1, 2, 0, 4]);
  });
  it('cancela el cuadro pendiente al pausar, reconfigurar y liberar (sin fugas de rAF)', () => {
    let nextId = 0;
    const live = new Set<number>();
    const c = new AnimationController({
      raf: () => {
        live.add(++nextId);
        return nextId;
      },
      caf: (id) => live.delete(id),
    });
    c.configure(10, 0);
    c.play();
    expect(live.size).toBe(1);
    c.pause();
    expect(live.size).toBe(0);
    c.play();
    c.configure(3, 0); // nuevo resultado
    expect(live.size).toBe(0);
    expect(c.playing).toBe(false);
    c.play();
    c.dispose();
    expect(live.size).toBe(0);
    c.play(); // tras dispose no arranca
    expect(live.size).toBe(0);
  });
  it('play sin bucle desde el final reinicia en 0; con 1 snapshot no reproduce', () => {
    const c = mk(4);
    c.setLoop(false);
    c.seek(3);
    c.play();
    expect(c.pos).toBe(0);
    const one = mk(1);
    one.play();
    expect(one.playing).toBe(false);
  });
  it('interpolación: se desactiva a 4× durante la reproducción', () => {
    expect(shouldInterpolate(true, true, 1)).toBe(true);
    expect(shouldInterpolate(true, true, 4)).toBe(false);
    expect(shouldInterpolate(true, false, 4)).toBe(true);
    expect(shouldInterpolate(false, false, 1)).toBe(false);
  });
});

describe('corteza exterior (caras expuestas)', () => {
  it('cubo de 2×2×2 celdas: 24 caras (6 lados × 4) y 8 esquinas únicas por geometría', () => {
    const s = buildShell(grid(2, 2, 2), null);
    expect(s.nFaces).toBe(24);
    expect(s.nVerts).toBe(96);
    expect(s.indices.length).toBe(144);
    // Área total = 6 · (1 m)² con dx = 0.5
    let area = 0;
    for (let f = 0; f < s.nFaces; f++) {
      const p = (q: number, d: number) => s.positions[3 * (4 * f + q) + d];
      const u = [p(1, 0) - p(0, 0), p(1, 1) - p(0, 1), p(1, 2) - p(0, 2)];
      const v = [p(3, 0) - p(0, 0), p(3, 1) - p(0, 1), p(3, 2) - p(0, 2)];
      const c = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      area += Math.hypot(c[0], c[1], c[2]);
      // la normal geométrica coincide con la normal almacenada (hacia fuera)
      const n = [s.normals[12 * f], s.normals[12 * f + 1], s.normals[12 * f + 2]];
      expect(c[0] * n[0] + c[1] * n[1] + c[2] * n[2]).toBeGreaterThan(0);
    }
    expect(area).toBeCloseTo(6, 9);
  });
  it('culling: las caras compartidas entre celdas de concreto no se dibujan; aire y suelo sí exponen', () => {
    expect(buildShell(grid(2, 1, 1), null).nFaces).toBe(10); // 2 celdas: 12 − 2 internas
    const g = grid(2, 1, 1);
    g.mask[1] = CELL_AIR;
    expect(buildShell(g, null).nFaces).toBe(6);
    g.mask[1] = CELL_SOIL; // el suelo no se dibuja: la cara de contacto queda expuesta
    expect(buildShell(g, null).nFaces).toBe(6);
  });
  it('etapas no colocadas no generan caras y exponen las de su vecina', () => {
    const g = grid(1, 1, 2);
    g.stageOf = new Uint8Array([0, 1]);
    expect(buildShell(g, [true, true]).nFaces).toBe(10);
    expect(buildShell(g, [true, false]).nFaces).toBe(6); // solo la celda inferior: sus 6 caras (la superior queda expuesta)
    expect(buildShell(g, [false, false]).nFaces).toBe(0);
    g.stageOf = new Uint8Array([NO_STAGE, NO_STAGE]);
    expect(buildShell(g, [false, false]).nFaces).toBe(10); // NO_STAGE: siempre colocado
  });
  it('vertCells: 8 celdas por esquina, −1 fuera del concreto; sin suavizado si hay demasiadas caras', () => {
    const s = buildShell(grid(2, 2, 2), null);
    expect(s.vertCells).not.toBeNull();
    // esquina exterior de la malla: 1 sola celda de concreto de las 8 adyacentes
    const f0 = Array.from({ length: 8 }, (_, m) => s.vertCells![m]).filter((c) => c >= 0);
    expect(f0.length).toBe(1);
    expect(buildShell(grid(2, 2, 2), null, 10).vertCells).toBeNull();
  });
  it('shellFaceElements: elemento mecánico que contiene el punto de muestreo (0.25·dx hacia dentro)', () => {
    const s = buildShell(grid(2, 1, 1), null);
    const eg = { origin: [0, 0, 0] as [number, number, number], size: 0.5, nx: 2, ny: 1, nz: 1 };
    const fe = shellFaceElements(s, eg);
    for (let f = 0; f < s.nFaces; f++) expect(fe[f]).toBe(s.faceCell[f]);
    // malla de elementos de 1 m (agrupa 2 celdas): todas en el elemento 0
    expect(Array.from(shellFaceElements(s, { ...eg, size: 1, nx: 1 })).every((e) => e === 0)).toBe(true);
  });
});

describe('malla de caras exteriores de una región', () => {
  const eg = { origin: [0, 0, 0] as [number, number, number], size: 2, nx: 4, ny: 3, nz: 2 };
  it('un elemento: 6 caras; dos adyacentes: 10; el vecino ausente expone las caras', () => {
    const one = regionBoundary((e) => e === 0, eg, newRegionBuf());
    expect(one.count).toBe(6);
    expect(regionBoundary((e) => e === 0 || e === 1, eg, newRegionBuf()).count).toBe(10);
  });
  it('bloque sólido a×b×c: 2(ab+bc+ca) caras y área exterior = 2(AB+BC+CA)·h²', () => {
    const inBlock = (e: number) => {
      const i = e % 4;
      const j = Math.floor(e / 4) % 3;
      return i < 3 && j < 2; // 3×2×2 elementos
    };
    const b = regionBoundary(inBlock, eg, newRegionBuf());
    expect(b.count).toBe(2 * (3 * 2 + 2 * 2 + 2 * 3));
    // área: cada cara h² = 4 m²
    let area = 0;
    for (let f = 0; f < b.count; f++) {
      const o = 18 * f;
      const P = (t: number, d: number) => b.positions[o + 3 * t + d];
      const u = [P(1, 0) - P(0, 0), P(1, 1) - P(0, 1), P(1, 2) - P(0, 2)];
      const v = [P(2, 0) - P(0, 0), P(2, 1) - P(0, 1), P(2, 2) - P(0, 2)];
      area += 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) * 2; // 2 triángulos por cara
    }
    expect(area).toBeCloseTo(2 * (6 + 4 + 6) * 4, 6);
  });
  it('región vacía: 0 caras; reutiliza buffers sin reasignar cuando caben', () => {
    const buf = newRegionBuf();
    regionBoundary((e) => e < 3, eg, buf);
    const ref = buf.positions;
    regionBoundary((e) => e === 0, eg, buf);
    expect(buf.positions).toBe(ref);
    expect(regionBoundary(() => false, eg, buf).count).toBe(0);
  });
  it('1000 elementos aislados en una malla grande: culling lineal (6 caras c/u)', () => {
    const big = { origin: [0, 0, 0] as [number, number, number], size: 1, nx: 20, ny: 20, nz: 20 };
    const b = regionBoundary((e) => e % 2 === 0 && Math.floor(e / 20) % 2 === 0 && Math.floor(e / 400) % 2 === 0, big, newRegionBuf());
    expect(b.count).toBe(6 * 1000);
  });
});

describe('colores sin asignaciones coinciden con los de stressUi', () => {
  it('I_cr y σ₁', () => {
    const out = new Float32Array(3);
    for (const v of [0.3, 1.0, 1.2, 1.45, 1.6, 1.85, 4]) {
      crackIndexRgbInto(v, out, 0);
      const c = crackIndexColor(v);
      expect([out[0], out[1], out[2]]).toEqual([Math.fround(c[0]), Math.fround(c[1]), Math.fround(c[2])]);
    }
    for (const v of [-5, -1.2, 0, 0.7, 3]) {
      sigmaRgbInto(v, 3, out, 0);
      const c = sigmaColor(v, 3);
      for (let k = 0; k < 3; k++) expect(out[k]).toBeCloseTo(c[k], 6);
    }
  });
});
