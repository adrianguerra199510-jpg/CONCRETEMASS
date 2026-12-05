import { describe, expect, it } from 'vitest';
import katex from 'katex';
import { CALC_SECTIONS } from '../../core/calcSections';
import { optimizerCalcLog } from '../../core/optimizerLog';
import { buildReportHtml } from '../report/report';
import { computeValidation } from '../validation/fieldValidation';
import { runFull, smallProject } from './fullAnalysis';
import { syntheticOptimizer } from './fixtures';

/** Caja pequeña con enfriamiento, 2 capas, esfuerzos (coarsen 1, cada 6 h), 72 h. */
const full = runFull(smallProject());
const { sinEnfriamiento: sin, conEnfriamiento: con } = full.results;

describe('memoria de cálculo completa (calcLog)', () => {
  it('contiene todas las secciones requeridas, en el orden canónico', () => {
    const required = CALC_SECTIONS.filter((s) => s !== 'Optimizador'); // el optimizador tiene su propio registro
    for (const r of [sin, con]) {
      const secs = [...new Set(r.calcLog.map((e) => e.section))];
      for (const s of required) {
        if (s === 'Enfriamiento' && r === sin) continue; // sin tuberías en el escenario sin enfriamiento
        expect(secs, `${r.scenario}: falta la sección ${s}`).toContain(s);
      }
      const idx = secs.map((s) => CALC_SECTIONS.indexOf(s as (typeof CALC_SECTIONS)[number]));
      expect(idx.every((v) => v >= 0)).toBe(true);
      expect(idx).toEqual([...idx].sort((a, b) => a - b));
    }
    expect(sin.calcLog.some((e) => e.section === 'Enfriamiento')).toBe(false);
  });

  it('cada entrada tiene fórmula y sustitución y KaTeX las renderiza sin error', () => {
    const opt = optimizerCalcLog(full.input, syntheticOptimizer());
    const all = [...sin.calcLog, ...con.calcLog, ...opt];
    expect(all.length).toBeGreaterThan(150);
    for (const e of all) {
      expect(e.formulaTex.trim().length, e.title).toBeGreaterThan(0);
      expect(e.substitutionTex.trim().length, e.title).toBeGreaterThan(0);
      expect(e.title.trim().length).toBeGreaterThan(0);
      expect(e.reference.trim().length, e.title).toBeGreaterThan(0);
      // Notas, hipótesis y advertencias no tienen valor numérico: result = NaN y unit = ''.
      expect(Number.isFinite(e.result) || (Number.isNaN(e.result) && e.unit === ''), `${e.section}: ${e.title}`).toBe(true);
      if (e.unit === '') expect(Number.isNaN(e.result), `${e.section}: ${e.title}`).toBe(true);
      expect(() => katex.renderToString(e.formulaTex, { displayMode: true, throwOnError: true }), `${e.section}: ${e.title}`).not.toThrow();
      expect(() => katex.renderToString(e.substitutionTex, { displayMode: true, throwOnError: true }), `${e.section}: ${e.title}`).not.toThrow();
    }
  });

  it('el reporte no muestra "Resultado: 0" sin unidad ni bloques de fórmula "—"', () => {
    const h = buildReportHtml(full.input, full.results, {});
    expect(h).not.toMatch(/Resultado: <b>0 <\/b>/);
    expect(h).not.toMatch(/Resultado: <b>— <\/b>/);
    expect(h).toContain('Hipótesis: no se considera el peso propio');
    expect(h).toContain('Verificación de la curva de probabilidad con los niveles JCI');
    const notes = h.slice(h.indexOf('Hipótesis: no se considera el peso propio'));
    const entry = notes.slice(0, notes.indexOf('</div>\n</div>') + 6);
    expect(entry).not.toContain('class="tex"');
    expect(entry).not.toContain('Resultado:');
  });

  it('verificación de la curva JCI: P(1.0) ≈ 50 % y P(1.85) ≈ 5 %', () => {
    const e = con.calcLog.find((x) => x.title.startsWith('Verificación de la curva de probabilidad'))!;
    expect(e.result).toBeGreaterThan(4.5);
    expect(e.result).toBeLessThan(5.0);
    expect(e.unit).toBe('%');
  });

  it('el balance global de energía cierra y el PCG converge', () => {
    for (const r of [sin, con]) {
      const bal = r.calcLog.find((e) => e.title.startsWith('Balance global de energía'))!;
      expect(Math.abs(bal.result)).toBeLessThan(0.01); // %
      expect(r.calcLog.find((e) => e.title.startsWith('Solución del sistema SPD'))!.pass).toBe(true);
    }
  });

  it('enfriamiento: NTU, balance de agua y energía removida', () => {
    const titles = con.calcLog.filter((e) => e.section === 'Enfriamiento').map((e) => e.title);
    for (const k of ['Velocidad media', 'Unidades de transferencia NTU', 'Conductancia del tramo', 'Balance de agua', 'Calor removido máximo', 'Energía total removida', 'Fracción del calor total']) {
      expect(titles.some((t) => t.startsWith(k)), k).toBe(true);
    }
    expect(con.calcLog.find((e) => e.title.startsWith('Energía total removida'))!.result).toBeGreaterThan(0);
  });

  it('la hipótesis de esfuerzos ya no dice que la retracción no se considera', () => {
    const hyp = con.calcLog.find((e) => e.title.startsWith('Hipótesis: no se considera el peso propio'))!;
    expect(hyp.title).toMatch(/retracción autógena y por secado se incluye/);
    expect(con.calcLog.some((e) => /retracción no se consideran/.test(e.title))).toBe(false);
  });

  it('advertencia de agrupación 2×2×2 en Esfuerzos (no aparece con agrupación 1)', () => {
    expect(con.calcLog.some((e) => e.section === 'Esfuerzos' && e.title.includes('puede subestimarse ~15 %'))).toBe(false);
    const p2 = smallProject();
    p2.stages = { ...p2.stages, mode: 'unico', stages: [] };
    p2.settings = { ...p2.settings, durationH: 24 };
    p2.stress = { ...p2.stress!, coarsen: 2 };
    const r2 = runFull(p2).results.sinEnfriamiento;
    const w = r2.calcLog.find((e) => e.section === 'Esfuerzos' && e.title.includes('puede subestimarse ~15 %'))!;
    expect(w.title).toContain('Elementos mecánicos de 1 m');
    expect(w.title).toContain('use agrupación 1');
  });
});

describe('reporte: memoria numerada, índice y tabla resumen', () => {
  const html = buildReportHtml(full.input, full.results, {}, syntheticOptimizer());
  it('presenta todas las secciones numeradas 2.1, 2.2, … en orden', () => {
    const heads = [...html.matchAll(/<h3 id="sec-\d+">(2\.\d+) ([^<]+)<\/h3>/g)].map((m) => [m[1], m[2]]);
    const names = heads.map((h) => h[1]);
    expect(names).toEqual(CALC_SECTIONS.map((s) => s)); // las 13 secciones, incluido el Optimizador
    expect(heads.map((h) => h[0])).toEqual(CALC_SECTIONS.map((_, i) => `2.${i + 1}`));
  });
  it('subsecciones por escenario cuando las entradas difieren y entradas comunes una vez', () => {
    expect(html).toContain('Común a ambos escenarios');
    expect(html).toMatch(/<h4>2\.\d+\.\d+ Sin enfriamiento<\/h4>/);
    expect(html).toMatch(/<h4>2\.\d+\.\d+ Con enfriamiento<\/h4>/);
    // «Volumen de concreto voxelizado» es común: una sola vez
    expect((html.match(/Volumen de concreto voxelizado/g) ?? []).length).toBe(1);
    expect(html).toContain('Aplica solo al escenario «Con enfriamiento»'); // Enfriamiento
  });
  it('índice al inicio con enlaces a las secciones numeradas', () => {
    const iToc = html.indexOf('<section class="toc">');
    expect(iToc).toBeGreaterThan(0);
    expect(iToc).toBeLessThan(html.indexOf('<h2 id="sec-1">'));
    const toc = html.slice(iToc, html.indexOf('</section>', iToc));
    for (const t of ['1. Datos de entrada', '2. Memoria de cálculo', '2.9 Esfuerzos', '2.13 Optimizador', '3. Resultados', 'Anexo A —']) expect(toc).toContain(t);
    expect(toc).toMatch(/<a href="#sec-\d+">2\.1 Datos y propiedades<\/a>/);
  });
  it('las secciones temáticas remiten a la memoria en lugar de duplicar entradas', () => {
    expect(html).toMatch(/Ver la memoria de cálculo, sección <b>2\.9<\/b> \(Esfuerzos\)/);
    expect(html).toMatch(/Ver la memoria de cálculo, sección <b>2\.10<\/b> \(Retracción\)/);
    expect(html).toMatch(/Ver la memoria de cálculo, sección <b>2\.11<\/b> \(Ancho de fisura\)/);
    expect(html).toContain('memoria de cálculo, sección <b>2.13</b> (Optimizador)');
    expect(html).toContain('memoria de cálculo, sección <b>2.8</b> (Termocuplas)');
  });
  it('tabla resumen final de verificación con T máx, ΔT, I_cr simplificado, I_cr FEM, w_k y A_s,min', () => {
    const i = html.indexOf('Tabla resumen de verificación de criterios');
    expect(i).toBeGreaterThan(0);
    const tbl = html.slice(i, html.indexOf('</ul>', i));
    for (const k of ['T<sub>máx</sub>', 'ΔT<sub>máx</sub>', 'estimación simplificada', 'FEM (JCI)', 'w<sub>k</sub> máx.', 'A<sub>s,min</sub>', 'Sin enfriamiento', 'Con enfriamiento']) expect(tbl).toContain(k);
    expect(tbl).toMatch(/CUMPLE|NO CUMPLE/);
    // 6 criterios
    expect((tbl.match(/<tr><td>[^<]*(?:<sub>[^<]*<\/sub>[^<]*)*<\/td><td>(?:°C|–|mm|mm²\/m)<\/td>/g) ?? []).length).toBe(6);
  });
});

describe('Anexo A — validación en campo', () => {
  const nTC = full.input.sensors.filter((s) => s.role !== 'aguaEntrada' && s.role !== 'aguaSalida').length;
  it('sin lecturas: tablas con columnas medido/diferencia en blanco, thead repetible, firma y salto de página', () => {
    const p = { ...full.input, fieldValidation: { ...full.input.fieldValidation!, intervalH: 1, startDateTime: '2026-12-10T08:00' } };
    const h = buildReportHtml(p, full.results);
    expect(h).toMatch(/<h2 id="sec-\d+" class="pagebreak">Anexo A — Tabla de validación en campo \(teórico vs medido\)<\/h2>/);
    const annex = h.slice(h.indexOf('Anexo A — Tabla'));
    expect((annex.match(/<table class="fv blank">/g) ?? []).length).toBe(Math.ceil(nTC / 4));
    expect(annex).toContain('<thead>');
    expect(h).toContain('table.fv thead { display: table-header-group; }');
    expect(annex).toContain('10/12/2026 08:00');
    // Plantilla compacta por defecto: 24 filas por tabla (t = 0…23 h)
    const t1 = annex.slice(annex.indexOf('<tbody>'), annex.indexOf('</tbody>'));
    expect((t1.match(/<tr>/g) ?? []).length).toBe(24);
    // Plantilla completa si el usuario la pide: 73 filas (0…72 h)
    const hFull = buildReportHtml(p, full.results, {}, null, { fullFieldTemplate: true });
    const aFull = hFull.slice(hFull.indexOf('Anexo A — Tabla'));
    expect(aFull).toContain('11/12/2026 08:00'); // t = 24 h
    const tF = aFull.slice(aFull.indexOf('<tbody>'), aFull.indexOf('</tbody>'));
    expect((tF.match(/<tr>/g) ?? []).length).toBe(73);
    expect(annex).toContain('Responsable de la medición');
    expect(annex).not.toContain('Resumen estadístico');
    expect(annex).toContain('Uso en obra');
  });
  it('cada tabla agrupa a lo sumo 4 termocuplas', () => {
    const h = buildReportHtml(full.input, full.results);
    for (const m of h.matchAll(/<tr><th rowspan="2" class="dt">Fecha\/hora<\/th>(.*?)<\/tr>/g)) expect((m[1].match(/colspan="4"/g) ?? []).length).toBeLessThanOrEqual(4);
  });
  it('con lecturas: columnas llenas, ✔/✘, resumen estadístico y gráficas', () => {
    const base = { ...full.input.fieldValidation!, intervalH: 6, startDateTime: '2026-12-10T08:00', toleranceC: 3 };
    const val0 = computeValidation(full.input, full.results.conEnfriamiento, { ...base, readings: [] });
    const readings = val0.sensors.flatMap((s, i) => val0.times.map((t, k) => ({ sensorId: s.sensor.id, timeH: t, temperature: s.rows[k].theoretical + (i === 0 ? 5 : 1) })));
    const fv = { ...base, readings };
    const p = { ...full.input, fieldValidation: fv };
    const id = val0.sensors[0].sensor.id;
    const h = buildReportHtml(p, full.results, { [`validacion-${id}`]: 'data:image/png;base64,ZZZZ' });
    const annex = h.slice(h.indexOf('Anexo A — Tabla'));
    expect(annex).not.toContain('class="fv blank"');
    expect(annex).toContain('Resumen estadístico');
    expect(annex).toContain('RMSE');
    expect(annex).toContain('✔');
    expect(annex).toContain('✘'); // primer sensor con sesgo de 5 °C > tolerancia 3
    expect(annex).toContain('data:image/png;base64,ZZZZ');
    expect(annex).toContain('Gráficas teórico vs medido');
    // la imagen no se duplica en la sección general de gráficas
    expect((h.match(/base64,ZZZZ/g) ?? []).length).toBe(1);
  });
  it('sin resultados no hay anexo', () => {
    expect(buildReportHtml(full.input, {})).not.toContain('Anexo A —');
  });
});
