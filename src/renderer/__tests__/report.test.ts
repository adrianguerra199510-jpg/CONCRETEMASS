import { describe, expect, it } from 'vitest';
import katex from 'katex';
import { buildReportHtml } from '../report/report';
import { syntheticProject, syntheticResult, withSensors } from './fixtures';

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
  it('sin termocuplas no incluye la sección de instrumentación', () => {
    expect(html).not.toContain('Plan de instrumentación');
  });
  describe('con termocuplas', () => {
    const h = buildReportHtml(
      withSensors(syntheticProject()),
      { sinEnfriamiento: syntheticResult('sinEnfriamiento'), conEnfriamiento: syntheticResult('conEnfriamiento') },
      { termocuplas: 'data:image/png;base64,BBBB' },
    );
    it('contiene la sección, 2 planos SVG y la representatividad', () => {
      expect(h).toContain('4. Plan de instrumentación con termocuplas');
      expect(h).toContain('5. Hipótesis y limitaciones');
      expect((h.match(/<svg /g) ?? []).length).toBe(2);
      expect(h).toContain('Planta (vista XY)');
      expect(h).toContain('Elevación (vista XZ)');
      expect(h).toContain('Representatividad del sensor de núcleo');
      expect(h).toContain('data:image/png;base64,BBBB');
      expect(h).toContain('Total: <b>12</b>');
    });
    it('una fila por sensor con medidas desde −X, −Y, fondo y profundidad', () => {
      const tcTable = h.slice(h.indexOf('<table class="grid tc">'), h.indexOf('</table>', h.indexOf('<table class="grid tc">')));
      expect((tcTable.match(/<tr><td>/g) ?? []).length).toBe(6);
      // TC-01 núcleo en (0.5, 0.5, 0.5) del bbox 1×1×1: 0.50 desde −X, −Y y fondo; 0.50 bajo la cara superior
      expect(tcTable).toMatch(/TC-01<\/td><td>Núcleo<\/td><td>1<\/td><td>2<\/td><td>0\.50<\/td><td>0\.50<\/td><td>0\.50<\/td><td>0\.50<\/td><td>0\.50<\/td><td>0\.50<\/td><td>0\.50</);
      // TC-02 superficie superior a 0.05 m bajo la cara superior
      expect(tcTable).toMatch(/TC-02<\/td><td>Superficie superior.*?<td>0\.95<\/td><td>0\.05<\/td>/);
    });
    it('incluye T máx por sensor por escenario y cotas generales en los planos', () => {
      expect(h).toContain('T máx (°C)');
      expect(h).toContain('L = 1.00 m');
      expect(h).toContain('B = 1.00 m');
      expect(h).toContain('H = 1.00 m');
    });
  });
});
