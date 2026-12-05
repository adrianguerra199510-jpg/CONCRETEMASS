import { describe, expect, it } from 'vitest';
import type { FieldValidationSettings, ProjectInput, ScenarioResult, Sensor } from '../../shared/types';
import { defaultFieldValidation } from '../defaults';
import { computeValidation, errorStats, formatDateTime, interpolate, mergeReadings, nearestReading, selectedSensors, validationTimes } from '../validation/fieldValidation';
import { buildTemplateCsv, detectDelimiter, parseMeasurementsCsv, summarizeReadings } from '../validation/fieldCsv';
import { syntheticProject, syntheticSensors } from './fixtures';

/** Resultado sintético: T_TC1(t) = 20 + 2t (0..10 h, cada 0.5 h); TC-02 con pico en t = 6 h (parábola). */
function fake(): { project: ProjectInput; result: ScenarioResult } {
  const project = syntheticProject();
  const mk = (n: number, role: Sensor['role']): Sensor => ({ id: `tc-${n}`, label: `TC-0${n}`, role, position: [0.5, 0.5, 0.5], redundancy: 1, auto: true, description: '', set: 1 });
  project.sensors = [mk(1, 'nucleo'), mk(2, 'superficieSuperior'), { ...mk(3, 'aguaEntrada'), circuitId: 'c1' }];
  const timeH = Array.from({ length: 21 }, (_, i) => i * 0.5);
  const result = {
    scenario: 'conEnfriamiento',
    series: { timeH },
    sensorSeries: [
      { sensorId: 'tc-1', temperature: timeH.map((t) => 20 + 2 * t) },
      { sensorId: 'tc-2', temperature: timeH.map((t) => 50 - (t - 6) ** 2) },
      { sensorId: 'tc-3', temperature: timeH.map(() => 18) },
    ],
  } as unknown as ScenarioResult;
  return { project, result };
}
const fvOf = (over: Partial<FieldValidationSettings> = {}): FieldValidationSettings => ({ ...defaultFieldValidation(true), intervalH: 2, startDateTime: '2026-12-10T08:00', ...over });

describe('cálculo de validación', () => {
  it('instantes y fechas reales', () => {
    expect(validationTimes(10, 2)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(validationTimes(168, 1)).toHaveLength(169);
    expect(validationTimes(10, 4)).toEqual([0, 4, 8]);
    expect(formatDateTime('2026-12-10T08:00', 0)).toBe('2026-12-10 08:00');
    expect(formatDateTime('2026-12-10T08:00', 17.5)).toBe('2026-12-11 01:30');
    expect(formatDateTime('2026-12-10T08:00', 17.5, 'es')).toBe('11/12/2026 01:30');
    expect(formatDateTime('', 3)).toBe('');
  });
  it('interpolación lineal y NaN fuera de rango', () => {
    const x = [0, 1, 2], y = [10, 20, NaN];
    expect(interpolate(x, y, 0.25)).toBeCloseTo(12.5, 12);
    expect(interpolate(x, y, 1)).toBe(20);
    expect(interpolate(x, y, 1.5)).toBeNaN();
    expect(interpolate(x, y, 3)).toBeNaN();
  });
  it('lectura más cercana dentro de ±Δ/2', () => {
    const r = [{ sensorId: 'a', timeH: 1.2, temperature: 1 }, { sensorId: 'a', timeH: 2.4, temperature: 2 }, { sensorId: 'a', timeH: 3.1, temperature: 3 }];
    expect(nearestReading(r, 2, 1)).toBe(2); // 2.4 (Δ 0.4) frente a 1.2 (0.8 fuera de ±0.5)
    expect(nearestReading(r, 2, 2)).toBe(2); // dentro de ±1: 1.2 (0.8), 2.4 (0.4), 3.1 (1.1 fuera) → 2.4
    expect(nearestReading(r, 5, 1)).toBeNaN();
    expect(nearestReading([{ sensorId: 'a', timeH: 1, temperature: 7 }, { sensorId: 'a', timeH: 2, temperature: 8 }], 1.5, 1)).toBe(7); // empate: la más temprana
  });
  it('estadísticos con datos conocidos', () => {
    const s = errorStats([1, -1, 3, NaN, -3], 2);
    expect(s.n).toBe(4);
    expect(s.meanError).toBeCloseTo(0, 12);
    expect(s.rmse).toBeCloseTo(Math.sqrt((1 + 1 + 9 + 9) / 4), 12);
    expect(s.maxAbsError).toBe(3);
    expect(s.withinTolPct).toBe(50);
    expect(errorStats([], 3).n).toBe(0);
  });
  it('tabla por sensor: teórico interpolado, medido, diferencia, estadísticos y desfase del pico', () => {
    const { project, result } = fake();
    // TC-01: medido = teórico + 2 en t = 0, 2, 4 y +5 en t = 6; sin lectura en 8 y 10. TC-02: pico medido a las 8 h.
    const readings = [
      ...[0, 2, 4].map((t) => ({ sensorId: 'tc-1', timeH: t, temperature: 20 + 2 * t + 2 })),
      { sensorId: 'tc-1', timeH: 6.2, temperature: 20 + 12 + 5 }, // 6.2 → fila 6 h (|Δt| ≤ 1)
      { sensorId: 'tc-2', timeH: 6, temperature: 47 },
      { sensorId: 'tc-2', timeH: 8, temperature: 49 },
    ];
    const v = computeValidation(project, result, fvOf({ readings, toleranceC: 3 }));
    expect(v.times).toEqual([0, 2, 4, 6, 8, 10]);
    expect(v.sensors.map((s) => s.sensor.id)).toEqual(['tc-1', 'tc-2']); // agua excluida por defecto
    const a = v.sensors[0];
    expect(a.rows[1].theoretical).toBeCloseTo(24, 12);
    expect(a.rows[1].measured).toBeCloseTo(26, 12);
    expect(a.rows[1].diff).toBeCloseTo(2, 12);
    expect(a.rows[1].ok).toBe(true);
    expect(a.rows[3].diff).toBeCloseTo(5, 12);
    expect(a.rows[3].ok).toBe(false);
    expect(a.rows[4].measured).toBeNaN();
    expect(a.rows[4].ok).toBeNull();
    expect(a.stats.n).toBe(4);
    expect(a.stats.meanError).toBeCloseTo((2 + 2 + 2 + 5) / 4, 12);
    expect(a.stats.maxAbsError).toBeCloseTo(5, 12);
    expect(a.stats.withinTolPct).toBe(75);
    const b = v.sensors[1];
    expect(b.stats.theoreticalPeak).toBeCloseTo(50, 12);
    expect(b.stats.theoreticalPeakTimeH).toBe(6);
    expect(b.stats.measuredPeak).toBe(49);
    expect(b.stats.measuredPeakTimeH).toBe(8);
    expect(b.stats.peakLagH).toBe(2);
    expect(b.stats.n).toBe(2);
    expect(v.global.n).toBe(6);
    expect(v.hasReadings).toBe(true);
  });
  it('selección de sensores: explícita, todos, agua opcional', () => {
    const { project } = fake();
    expect(selectedSensors(project.sensors, fvOf()).map((s) => s.id)).toEqual(['tc-1', 'tc-2']);
    expect(selectedSensors(project.sensors, fvOf({ includeWater: true })).map((s) => s.id)).toEqual(['tc-1', 'tc-2', 'tc-3']);
    expect(selectedSensors(project.sensors, fvOf({ sensorIds: ['tc-2'] })).map((s) => s.id)).toEqual(['tc-2']);
  });
  it('sin lecturas: filas con teórico y medido vacío', () => {
    const { project, result } = fake();
    const v = computeValidation(project, result, fvOf());
    expect(v.hasReadings).toBe(false);
    expect(v.sensors[0].rows.every((r) => Number.isNaN(r.measured) && Number.isFinite(r.theoretical))).toBe(true);
    expect(v.global.n).toBe(0);
  });
  it('fusiona lecturas por sensor y tiempo', () => {
    const m = mergeReadings([{ sensorId: 'a', timeH: 1, temperature: 1 }], [{ sensorId: 'a', timeH: 1, temperature: 5 }, { sensorId: 'a', timeH: 2, temperature: 6 }]);
    expect(m).toEqual([{ sensorId: 'a', timeH: 1, temperature: 5 }, { sensorId: 'a', timeH: 2, temperature: 6 }]);
  });
});

describe('CSV de validación', () => {
  it('plantilla: BOM, ; y coma decimal, teórico lleno y medido vacío', () => {
    const { project, result } = fake();
    const csv = buildTemplateCsv(project, result, fvOf());
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines[0]).toBe('Fecha/hora;Hora (h);TC-01 teórico (°C);TC-01 medido (°C);TC-02 teórico (°C);TC-02 medido (°C)');
    expect(lines).toHaveLength(1 + 6);
    expect(lines[2]).toBe('2026-12-10 10:00;2;24,00;;34,00;');
  });
  it('opciones: separador ",", decimal "." y tabulador', () => {
    const { project, result } = fake();
    const c1 = buildTemplateCsv(project, result, fvOf(), { delimiter: ',', decimal: ',' }); // el decimal se fuerza a '.'
    expect(c1.split('\r\n')[2]).toBe('2026-12-10 10:00,2,24.00,,34.00,');
    const c2 = buildTemplateCsv(project, result, fvOf({ startDateTime: '' }), { delimiter: '\t', decimal: '.' });
    expect(c2.split('\r\n')[2]).toBe('\t2\t24.00\t\t34.00\t');
  });
  it('ida y vuelta: plantilla → llenar → importar', () => {
    const { project, result } = fake();
    const fv = fvOf();
    const csv = buildTemplateCsv(project, result, fv);
    // llena las columnas "medido" con teórico + 1,5 (como lo haría el usuario en Excel)
    const lines = csv.slice(1).trim().split('\r\n');
    const filled = [lines[0], ...lines.slice(1).map((l) => {
      const c = l.split(';');
      c[3] = (Number(c[2].replace(',', '.')) + 1.5).toFixed(2).replace('.', ',');
      c[5] = c[1] === '4' ? '' : (Number(c[4].replace(',', '.')) - 0.5).toFixed(2).replace('.', ',');
      return c.join(';');
    })];
    const imp = parseMeasurementsCsv('﻿' + filled.join('\r\n'), project.sensors, fv);
    expect(imp.format).toBe('plantilla');
    expect(imp.delimiter).toBe(';');
    expect(imp.decimal).toBe(',');
    expect(imp.warnings).toEqual([]);
    expect(imp.readings.filter((r) => r.sensorId === 'tc-1')).toHaveLength(6);
    expect(imp.readings.filter((r) => r.sensorId === 'tc-2')).toHaveLength(5); // falta t = 4
    const v = computeValidation(project, result, { ...fv, readings: imp.readings });
    expect(v.sensors[0].stats.meanError).toBeCloseTo(1.5, 9);
    expect(v.sensors[1].stats.meanError).toBeCloseTo(-0.5, 9);
    expect(v.sensors[0].stats.withinTolPct).toBe(100);
    expect(summarizeReadings(imp.readings, project.sensors).map((s) => [s.label, s.n])).toEqual([['TC-01', 6], ['TC-02', 5]]);
  });
  it('formato largo (sensor;hora;temperatura) con decimal coma', () => {
    const { project } = fake();
    const txt = 'sensor;hora;temperatura\nTC-01;0;20,5\nTC-01;2;24,25\nTC-02;2;45,0\nTC-99;2;1,0\nTC-02;4;abc\n';
    const imp = parseMeasurementsCsv(txt, project.sensors, fvOf());
    expect(imp.format).toBe('largo');
    expect(imp.decimal).toBe(',');
    expect(imp.readings).toEqual([
      { sensorId: 'tc-1', timeH: 0, temperature: 20.5 },
      { sensorId: 'tc-1', timeH: 2, temperature: 24.25 },
      { sensorId: 'tc-2', timeH: 2, temperature: 45 },
    ]);
    expect(imp.warnings.join(' ')).toMatch(/TC-99/);
    expect(imp.warnings.join(' ')).toMatch(/no numérico/);
  });
  it('formato ancho (hora;TC-01;TC-02) con separador "," y decimal "."', () => {
    const { project } = fake();
    const imp = parseMeasurementsCsv('hora,TC-01,TC-02\n0,20.5,\n2,24.25,45.5\n', project.sensors, fvOf());
    expect(imp.format).toBe('ancho');
    expect(imp.delimiter).toBe(',');
    expect(imp.decimal).toBe('.');
    expect(imp.readings).toEqual([
      { sensorId: 'tc-1', timeH: 0, temperature: 20.5 },
      { sensorId: 'tc-1', timeH: 2, temperature: 24.25 },
      { sensorId: 'tc-2', timeH: 2, temperature: 45.5 },
    ]);
  });
  it('ancho con tabulador y fecha/hora en lugar de hora (usa la fecha de inicio)', () => {
    const { project } = fake();
    const imp = parseMeasurementsCsv('Fecha/hora\tTC-01\n2026-12-10 10:00\t24.0\n11/12/2026 08:30\t30.5\n', project.sensors, fvOf());
    expect(imp.format).toBe('ancho');
    expect(imp.readings).toEqual([
      { sensorId: 'tc-1', timeH: 2, temperature: 24 },
      { sensorId: 'tc-1', timeH: 24.5, temperature: 30.5 },
    ]);
    expect(detectDelimiter('a\tb\tc')).toBe('\t');
  });
  it('formato desconocido: advertencia y sin lecturas', () => {
    const { project } = fake();
    const imp = parseMeasurementsCsv('x;y\n1;2\n', project.sensors, fvOf());
    expect(imp.format).toBe('desconocido');
    expect(imp.readings).toEqual([]);
    expect(imp.warnings.length).toBeGreaterThan(0);
    expect(syntheticSensors().length).toBeGreaterThan(0);
  });
});
