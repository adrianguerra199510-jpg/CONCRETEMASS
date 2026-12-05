import { describe, expect, it } from 'vitest';
import { makeBox } from '../../core/box';
import { assignStages } from '../../core/stages';
import { voxelize } from '../../core/voxelize';
import { createDefaultProject } from '../defaults';
import { parseNumberList } from '../panels/fields';
import { countCandidates, estimateSeconds, poolWorkers, sortCandidates } from '../optimizerUi';
import { durationWarning, effectiveStages, placementNote, stageMarks } from '../stageUi';
import { syntheticOptimizer } from './fixtures';

const st = (id: string, name: string, t: number, over = {}) => ({ id, name, placementTimeH: t, placementTemperature: 25, ...over });

describe('utilidades de etapas', () => {
  const stages = [st('a', 'Capa 1', 0), st('b', 'Capa 2', 72), st('c', 'Capa 3', 144)];
  it('marcas de colocación solo con más de una etapa y t > 0', () => {
    expect(stageMarks(stages)).toEqual([{ t: 72, label: 'Capa 2' }, { t: 144, label: 'Capa 3' }]);
    expect(stageMarks([stages[0]])).toEqual([]);
  });
  it('texto del deslizador', () => {
    expect(placementNote(stages, 66, 72)).toBe('Capa 2 colocada a las 72 h');
    expect(placementNote(stages, 60, 66)).toBe('');
    expect(placementNote(stages, null, 0)).toBe('');
  });
  it('aviso de duración: última colocación + 120 h', () => {
    expect(durationWarning(stages, 264)).toBeNull();
    expect(durationWarning(stages, 168)).toContain('264');
  });
  it('lista de números separada por comas', () => {
    expect(parseNumberList('0.75, 1.0 ,1.25')).toEqual([0.75, 1, 1.25]);
    expect(parseNumberList('')).toEqual([]);
    expect(parseNumberList('1, x').some(Number.isNaN)).toBe(true);
  });
  it('estimación de corridas y tiempo', () => {
    const p = createDefaultProject();
    expect(countCandidates(p.optimizer)).toBe(3 * 3 * 3 * 1 * 2 * 2);
    expect(estimateSeconds(108, 3)).toBeCloseTo(54);
    expect(poolWorkers(1)).toBe(1);
    expect(poolWorkers(64)).toBe(6);
  });
  it('tabla ordenable', () => {
    const c = syntheticOptimizer().candidates;
    expect(sortCandidates(c, 'cost', false)[0].id).toBe('c11');
    expect(sortCandidates(c, 'pass', true)[0].pass).toBe(true);
  });
});

describe('effectiveStages coincide con assignStages', () => {
  it('elementos con cuerpo implícito', () => {
    const p = createDefaultProject();
    const b1 = makeBox('A', [2, 2, 1]);
    const b2 = makeBox('B', [2, 2, 1], [0, 0, 1]);
    p.bodies = [b1, b2];
    p.stages = { mode: 'elementos', liftHeight: 1, liftIntervalH: 24, stages: [st('s1', 'Etapa 2', 48, { bodyIds: [b2.id] })] };
    const grid = voxelize(p.bodies, 0.5, p.soil);
    const real = assignStages(grid, p.bodies, p);
    const mine = effectiveStages(p);
    expect(mine.map((s) => s.name)).toEqual(real.map((s) => s.name));
    expect(mine.map((s) => s.placementTimeH)).toEqual(real.map((s) => s.placementTimeH));
  });
});
