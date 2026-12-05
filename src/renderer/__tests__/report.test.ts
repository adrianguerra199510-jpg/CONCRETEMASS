import { describe, expect, it } from 'vitest';
import katex from 'katex';
import { buildReportHtml } from '../report/report';
import { stagedProject, stagedResult, syntheticOptimizer, syntheticProject, syntheticResult, syntheticResultWithStress, withSensors } from './fixtures';
import { applyCandidate } from '../../core/optimizer';
import { applyCandidateToProject } from '../optimizerUi';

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
  it('el HTML lleva el CSS de KaTeX (oculta .katex-mathml) y fuentes', () => {
    expect(html).toMatch(/\.katex-mathml\{[^}]*clip(-path)?:/);
    expect(html).toContain('@font-face');
    expect(html).not.toMatch(/Resultado: <b>[^<]*–<\/b>/);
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
  it('sin etapas ni optimizador no incluye esas secciones', () => {
    expect(html).not.toContain('Etapas de vaciado');
    expect(html).not.toContain('Optimización del sistema de enfriamiento');
  });
  describe('con etapas de vaciado', () => {
    const h = buildReportHtml(stagedProject(), { sinEnfriamiento: stagedResult('sinEnfriamiento'), conEnfriamiento: stagedResult('conEnfriamiento') });
    it('contiene la sección, la tabla y la elevación SVG con capas acotadas y horas', () => {
      expect(h).toContain('4. Etapas de vaciado');
      expect(h).toContain('5. Hipótesis y limitaciones');
      expect(h).toContain('Tabla de etapas');
      expect(h).toContain('Elevación de etapas de vaciado');
      expect((h.match(/<svg /g) ?? []).length).toBe(1);
      expect(h).toContain('Capa 1 · e = 0.50 m');
      expect(h).toContain('Capa 2 · e = 0.50 m');
      expect(h).toContain('t = 48 h');
      expect(h).toContain('51.2'); // pico de la capa 1
    });
    it('numeración coherente con termocuplas', () => {
      const h2 = buildReportHtml(withSensors(stagedProject()), { sinEnfriamiento: stagedResult('sinEnfriamiento') });
      expect(h2).toContain('4. Etapas de vaciado');
      expect(h2).toContain('5. Plan de instrumentación con termocuplas');
      expect(h2).toContain('5.1 Criterio de ubicación');
      expect(h2).toContain('6. Hipótesis y limitaciones');
    });
  });
  describe('con optimizador', () => {
    const r = syntheticOptimizer();
    const h = buildReportHtml(syntheticProject(), { sinEnfriamiento: syntheticResult('sinEnfriamiento') }, {}, r);
    it('contiene la sección, el rango, las fórmulas de costo y la tabla top 10', () => {
      expect(h).toContain('4. Optimización del sistema de enfriamiento');
      expect(h).toContain('Rango explorado');
      expect(h).toContain('Modelo de costos');
      expect(h).toContain('class="katex');
      expect(h).toContain('annotation encoding="application/x-tex">C_{enf}');
      const t = h.slice(h.indexOf('<table class="grid opt">'), h.indexOf('</table>', h.indexOf('<table class="grid opt">')));
      expect((t.match(/<tr><td>\d+<\/td>/g) ?? []).length).toBe(10);
      expect(t).toContain('CUMPLE');
    });
    it('incluye diseño elegido, justificación, recomendaciones y dispersión', () => {
      expect(h).toContain('Diseño elegido');
      expect(h).toContain('menor costo');
      expect(h).toContain('Aumentar el aislamiento de superficie.');
      expect((h.match(/<svg /g) ?? []).length).toBe(1);
      expect(h).toContain('5. Hipótesis y limitaciones');
    });
    it('sin candidato que cumpla presenta el más cercano', () => {
      const h2 = buildReportHtml(syntheticProject(), {}, {}, syntheticOptimizer(false));
      expect(h2).toContain('Ningún candidato cumple');
    });
  });
  describe('con esfuerzos FEM', () => {
    const imgs = { 'esfuerzo-ft-sinEnfriamiento': 'data:image/png;base64,CCCC', 'icr-fem': 'data:image/png;base64,DDDD' };
    const h = buildReportHtml(syntheticProject(), { sinEnfriamiento: syntheticResultWithStress('sinEnfriamiento', 1.2), conEnfriamiento: syntheticResultWithStress('conEnfriamiento', 1.8) }, imgs);
    it('contiene la sección con método, fórmulas, restricciones, punto crítico, gráficas, conclusión y recomendaciones', () => {
      expect(h).toContain('4. Análisis de esfuerzos y verificación de agrietamiento');
      for (const t of ['4.1 Método e hipótesis', '4.2 Formulación', '4.3 Retracción (fib Model Code 2010)', '4.4 Estimación del ancho de fisura', '4.5 Restricciones y solución numérica', '4.6 Punto crítico por escenario', '4.7 Gráficas', '4.8 Conclusión', '4.9 Recomendaciones'])
        expect(h).toContain(t);
      expect(h).toContain('Índice de fisuración en el punto crítico');
      expect(h).toContain('Nota de prueba de ancho de fisura.');
      expect(h).toContain('s<sub>r,max</sub>');
      expect(h).toContain('data:image/png;base64,CCCC');
      expect(h).toContain('data:image/png;base64,DDDD');
      expect(h).toContain('5. Hipótesis y limitaciones');
      expect(h).toContain('Esfuerzos FEM: acoplamiento');
    });
    it('conclusión con nivel JCI alcanzado y estado por escenario', () => {
      expect(h).toContain('Nivel JCI alcanzado: ≥ 1.45');
      expect(h).not.toContain('No alcanza ningún nivel JCI');
      expect(h).toContain('CUMPLE');
      expect(h).toContain('armadura de control de fisuras');
    });
    it('fórmulas de Esfuerzos solo en la memoria (una por escenario porque difieren) y la sección temática remite a ella', () => {
      expect((h.match(/Índice de fisuración en el punto crítico/g) ?? []).length).toBe(2);
      expect(h).toMatch(/Ver la memoria de cálculo, sección <b>2\.\d+<\/b> \(Esfuerzos\)/);
      expect(h).toContain('mínimo FEM');
    });
    it('sin esfuerzos no hay sección', () => {
      expect(html).not.toContain('Análisis de esfuerzos');
    });
    it('con numeración coherente tras etapas y termocuplas', () => {
      const h2 = buildReportHtml(withSensors(stagedProject()), { sinEnfriamiento: { ...stagedResult('sinEnfriamiento'), stress: syntheticResultWithStress('sinEnfriamiento').stress, checks: syntheticResultWithStress('sinEnfriamiento', 1.0).checks } });
      expect(h2).toContain('4. Etapas de vaciado');
      expect(h2).toContain('5. Análisis de esfuerzos y verificación de agrietamiento');
      expect(h2).toContain('6. Plan de instrumentación con termocuplas');
      expect(h2).toContain('7. Hipótesis y limitaciones');
      expect(h2).toContain('Nivel JCI alcanzado: ≥ 1.0');
    });
  });
  describe('aplicar candidato', () => {
    it('coincide con core/optimizer.applyCandidate (insulación, T colocación y etapas)', () => {
      const p = stagedProject();
      p.cooling.enabled = false;
      const c = { ...syntheticOptimizer().candidates[0], insulationR: 0.5, placementTemperature: 20, spacing: 0.75, flowLpm: 40, inletTemperature: 12, circuitMode: 'series' as const };
      const a = applyCandidateToProject(p, c);
      const b = applyCandidate(p, c);
      expect(a.cooling).toEqual(b.cooling);
      expect(a.faces).toEqual(b.faces);
      expect(a.stages).toEqual(b.stages);
      expect(a.placementTemperature).toBe(20);
      expect(a.stages.stages.map((s) => s.placementTemperature)).toEqual([20, 20]);
      expect(a.cooling.enabled).toBe(true);
      const top = a.faces.find((f) => f.face === '+z')!;
      expect(top).toMatchObject({ insulationR: 0.6, insulationRemovalH: Infinity });
    });
  });
});
