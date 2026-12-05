import { describe, expect, it } from 'vitest';
import katex from 'katex';
import { buildReportHtml } from '../report/report';
import { syntheticProject, syntheticResult } from './fixtures';

describe('buildReportHtml', () => {
  const html = buildReportHtml(
    syntheticProject(),
    { sinEnfriamiento: syntheticResult('sinEnfriamiento'), conEnfriamiento: syntheticResult('conEnfriamiento') },
    { temperaturas: 'data:image/png;base64,AAAA' },
  );
  it('contiene las secciones principales', () => {
    for (const s of ['Memoria de cálculo térmico', '1. Datos de entrada', '2. Memoria de cálculo', '3. Resultados', '4. Hipótesis y limitaciones', 'Comparación sin / con enfriamiento', 'Hidratación', 'Criterios', 'ACI 207.2R', 'CUMPLE', 'NO CUMPLE'])
      expect(html).toContain(s);
  });
  it('renderiza KaTeX, escapa HTML e incrusta imágenes', () => {
    expect(html).toContain('class="katex');
    expect(html).toContain('Proyecto &lt;prueba&gt;');
    expect(html).toContain('data:image/png;base64,AAAA');
  });
  it('KaTeX renderiza sin lanzar', () => {
    expect(() => katex.renderToString('\\frac{a}{b}', { displayMode: true })).not.toThrow();
  });
  it('funciona con un solo escenario y sin gráficas', () => {
    expect(() => buildReportHtml(syntheticProject(), { sinEnfriamiento: syntheticResult('sinEnfriamiento') })).not.toThrow();
  });
});
