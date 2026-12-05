import { describe, expect, it } from 'vitest';
import { createDefaultProject } from '../defaults';
import { crackIndexColor, estimateElements, estimateStressSeconds, jciLevelReached, jciLevelText, sigmaColor, sigmaRange } from '../stressUi';
import { buildMinIcrSeries, buildSigmaFtSeries, maxSigma } from '../report/stressSeries';
import { syntheticResult, syntheticResultWithStress, syntheticStress } from './fixtures';

const hex = (c: [number, number, number]) => c.map((v) => Math.round(v * 255));

describe('escalas de color de esfuerzos', () => {
  it('I_cr: rojo < 1.0, naranja 1.0–1.45, amarillo 1.45–1.85, verde ≥ 1.85', () => {
    expect(hex(crackIndexColor(0.5))[0]).toBeGreaterThan(200); // rojo
    const o = hex(crackIndexColor(1.2));
    const y = hex(crackIndexColor(1.6));
    const g = hex(crackIndexColor(2.5));
    expect(o).not.toEqual(y);
    expect(y).not.toEqual(g);
    expect(hex(crackIndexColor(99))).toEqual(g);
    expect(hex(crackIndexColor(1.85))).toEqual(g);
    expect(hex(crackIndexColor(1.8))).toEqual(y);
    expect(hex(crackIndexColor(1.45))).toEqual(y);
    expect(hex(crackIndexColor(1.0))).toEqual(o);
  });
  it('σ₁: 0 blanco, compresión azul, tracción roja, simétrica', () => {
    expect(hex(sigmaColor(0, 3))).toEqual([255, 255, 255]);
    const t = hex(sigmaColor(3, 3));
    const c = hex(sigmaColor(-3, 3));
    expect(t[0]).toBeGreaterThan(t[2]);
    expect(c[2]).toBeGreaterThan(c[0]);
    expect(hex(sigmaColor(30, 3))).toEqual(t); // satura
  });
  it('rango de σ₁ y niveles JCI', () => {
    expect(sigmaRange(syntheticStress())).toBeCloseTo(2.1, 5);
    expect(sigmaRange(undefined)).toBe(1);
    expect(jciLevelReached(1.9)?.value).toBe(1.85);
    expect(jciLevelReached(1.8)?.value).toBe(1.45);
    expect(jciLevelReached(1.5)?.value).toBe(1.45);
    expect(jciLevelReached(1.0)?.value).toBe(1.0);
    expect(jciLevelReached(0.9)).toBeNull();
    expect(jciLevelText(0.9)).toContain('no alcanza');
  });
});

describe('estimación de tiempo de esfuerzos', () => {
  it('proyecto por defecto: elementos ≤ 60 000 y tiempo > 0 si está activo; 0 si no', () => {
    const p = createDefaultProject();
    expect(estimateElements(p)).toBeGreaterThan(0);
    expect(estimateElements(p)).toBeLessThanOrEqual(60000);
    expect(estimateStressSeconds(p)).toBeGreaterThan(0);
    expect(estimateStressSeconds({ ...p, stress: { ...p.stress!, enabled: false } })).toBe(0);
  });
});

describe('series de esfuerzos para gráficas', () => {
  const sin = syntheticResultWithStress('sinEnfriamiento', 1.2);
  const con = syntheticResultWithStress('conEnfriamiento', 1.8);
  it('σ₁ vs f_t, mín I_cr con niveles JCI y σ máx', () => {
    const a = buildSigmaFtSeries(sin)!;
    expect(a.series.length).toBe(2);
    expect(a.x).toEqual([0, 3, 6]);
    const b = buildMinIcrSeries({ sinEnfriamiento: sin, conEnfriamiento: con })!;
    expect(b.series.length).toBe(2 + 3);
    expect(b.series[0].y[0]).toBe(6); // 99 → tope 6
    expect(maxSigma(sin)).toEqual({ value: 2.1, timeH: 6 });
  });
  it('sin stress todo se oculta', () => {
    const r = syntheticResult('sinEnfriamiento');
    expect(buildSigmaFtSeries(r)).toBeNull();
    expect(buildMinIcrSeries({ sinEnfriamiento: r })).toBeNull();
    expect(maxSigma(r)).toBeNull();
  });
});
