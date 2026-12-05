/** Ejecuta un análisis completo pequeño (ambos escenarios) con la misma tubería del worker. Uso en pruebas. */
import type { ProjectInput, ScenarioId, ScenarioResult } from '../../shared/types';
import { makeBox } from '../../core/box';
import { voxelize } from '../../core/voxelize';
import { generatePipeLayout } from '../../core/pipeLayout';
import { runScenario } from '../../core/analysis';
import { placeSensors } from '../../core/sensors';
import { assignStages, makeLiftStages } from '../../core/stages';
import { createDefaultProject } from '../defaults';

/** Caja pequeña con enfriamiento, 2 capas, esfuerzos (coarsen 1, cada 6 h), 72 h. */
export function smallProject(over: Partial<ProjectInput> = {}): ProjectInput {
  const p = createDefaultProject();
  p.bodies = [makeBox('Caja', [4, 3, 2])];
  p.settings = { durationH: 72, dtH: 1, dx: 0.5, snapshotEveryH: 12 };
  p.soil = { ...p.soil, depth: 1 };
  p.cooling = { ...p.cooling, endH: 48, layout: { ...p.cooling.layout, spacing: 1, layerSpacing: 1, cover: 0.5 } };
  p.stages = { mode: 'capas', liftHeight: 1, liftIntervalH: 24, stages: makeLiftStages(0, 2, 1, 24, p.placementTemperature) };
  p.stress = { ...p.stress!, enabled: true, coarsen: 1, everyH: 6 };
  return { ...p, ...over };
}

export function runFull(input: ProjectInput): { input: ProjectInput; results: Record<ScenarioId, ScenarioResult> } {
  const bodies = input.bodies.filter((b) => b.selected);
  const grid = voxelize(bodies, input.settings.dx, input.soil);
  assignStages(grid, bodies, input);
  const circuits = input.cooling.enabled ? generatePipeLayout(grid, input.cooling.layout) : [];
  const sensors = placeSensors(grid, input.faces, circuits, input.sensorSettings);
  const run = { ...input, sensors };
  return {
    input: run,
    results: {
      sinEnfriamiento: runScenario(run, grid, circuits, 'sinEnfriamiento'),
      conEnfriamiento: runScenario(run, grid, circuits, 'conEnfriamiento'),
    },
  };
}
