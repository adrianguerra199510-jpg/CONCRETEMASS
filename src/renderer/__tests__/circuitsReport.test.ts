import { describe, expect, it } from 'vitest';
import type { PipeCircuit } from '../../shared/types';
import { circuitsHtml } from '../report/report';
import { buildPipePlanSvg } from '../report/plans';
import { syntheticProject } from './fixtures';

const circuits: PipeCircuit[] = [
  { id: 'C1.1', layer: 0, band: 0, inletFace: '-x', outletFace: '+x', points: [[-0.5, 1, 1], [0.5, 1, 1], [7.5, 1, 1], [8.5, 1, 1]] },
  { id: 'C1.2', layer: 0, band: 1, inletFace: '+x', outletFace: '-x', points: [[8.5, 4, 1], [7.5, 4, 1], [0.5, 4, 1], [-0.5, 4, 1]] },
];
const box = { min: [0, 0, 0] as [number, number, number], max: [8, 6, 2.5] as [number, number, number] };

describe('reporte: circuitos y planos de tuberías', () => {
  it('plano de planta: una flecha de entrada (azul) y una de salida (roja) por circuito, con su id', () => {
    const svg = buildPipePlanSvg(circuits, box, 'plan', 0);
    expect((svg.match(/stroke="#1565d8" stroke-width="2.4" marker-end/g) ?? []).length).toBe(3); // 2 circuitos + 1 de la leyenda
    expect((svg.match(/stroke="#d62828" stroke-width="2.4" marker-end/g) ?? []).length).toBe(3); // 2 circuitos + 1 de la leyenda
    expect(svg).toContain('>C1.1<');
    expect(svg).toContain('>C1.2<');
  });
  it('tabla: id, capa, franja, entrada → salida, longitud y caudal; caudal total n × q', () => {
    const p = syntheticProject();
    p.cooling.layout = { ...p.cooling.layout, circuitsPerLayer: 2, alternateFlow: 'circuits' };
    const html = circuitsHtml(p, circuits, box);
    expect(html).toContain('<td>C1.2</td><td>1</td><td>2</td><td>+X → −X</td>');
    expect(html).toContain('2 × 20 = <b>40 L/min</b>');
    expect(html).toContain('contraflujo');
    expect(circuitsHtml(p, [], box)).toBe('');
  });
});
