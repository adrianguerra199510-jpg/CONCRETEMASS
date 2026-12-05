import { describe, expect, it } from 'vitest';
import { mapReference } from '../report/references';
import { formatResult } from '../report/report';
import { COMPACT_MAX_ROWS, compactRowIndices } from '../report/fieldAnnex';
import { buildReportHtml } from '../report/report';
import { runFull, smallProject } from './fullAnalysis';

describe('referencias del reporte', () => {
  it('mapea ARQUITECTURA x.y a la norma real y deduplica', () => {
    expect(mapReference('ARQUITECTURA 3.1; Patankar (1980)')).toBe('Incropera & DeWitt; Patankar (1980)');
    expect(mapReference('ARQUITECTURA 3.11')).toContain('Zienkiewicz');
    expect(mapReference('ARQUITECTURA 3.12')).toContain('MC2010'.replace('MC2010', 'Model Code 2010'));
    expect(mapReference('ARQUITECTURA 3.10')).toContain('Método propio');
    expect(mapReference('ACI 207.1R')).toBe('ACI 207.1R');
  });
});

describe('formato único de resultados', () => {
  it('T 1 decimal, I_cr y σ 2 decimales', () => {
    expect(formatResult({ title: 'Temperatura máxima', unit: '°C', result: 74.5678 })).toBe('74.6');
    expect(formatResult({ title: 'Índice de fisuración I_cr', unit: '–', result: 1.4567 })).toBe('1.46');
    expect(formatResult({ title: 'Esfuerzo σ₁', unit: 'MPa', result: 2.345 })).toBe('2.35');
  });
});

describe('plantilla de campo compacta', () => {
  it('máx. 24 filas y hasta 7 días', () => {
    const times = Array.from({ length: 200 }, (_, i) => i * 2);
    const idx = compactRowIndices(times);
    expect(idx.length).toBe(COMPACT_MAX_ROWS);
    expect(compactRowIndices([0, 100, 168, 200])).toEqual([0, 1, 2]);
  });
});

describe('HTML del reporte completo', () => {
  const full = runFull(smallProject());
  const html = buildReportHtml(full.input, full.results, {});
  it('no cita ARQUITECTURA ni usa "inversión cada nunca"', () => {
    expect(html).not.toContain('ARQUITECTURA');
    expect(html).not.toContain('cada nunca');
    expect(html).not.toContain('Reducción</th>');
  });
  it('pie de página CSS solo si se pide', () => {
    expect(html).not.toContain('counter(pages)');
    expect(buildReportHtml(full.input, full.results, {}, null, { pageFooter: true })).toContain('counter(pages)');
  });
});
