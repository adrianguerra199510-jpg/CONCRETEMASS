/** Utilidades de UI para etapas de vaciado (docs/ARQUITECTURA.md §3.9, §4.2). Sin dependencias de DOM. */
import type { PourStage, StageMode } from '../shared/types';

/** Paleta cualitativa para colorear por etapa (hex CSS). */
export const STAGE_COLORS = ['#e4572e', '#2e86ab', '#76b041', '#f2a541', '#8e5ea2', '#17bebb', '#c44569', '#6c7a89'];
export const stageColor = (i: number): string => STAGE_COLORS[((i % STAGE_COLORS.length) + STAGE_COLORS.length) % STAGE_COLORS.length];

export const STAGE_MODE_LABELS: Record<StageMode, string> = {
  unico: 'Vaciado único',
  capas: 'Por capas (cotas)',
  elementos: 'Por elementos',
};

const fmtH = (h: number) => (Math.abs(h - Math.round(h)) < 0.05 ? String(Math.round(h)) : h.toFixed(1));

/** Marcas de colocación para las gráficas (líneas verticales punteadas): una por etapa con t > 0, si hay más de una etapa. */
export function stageMarks(stages: PourStage[]): { t: number; label: string }[] {
  if (stages.length < 2) return [];
  return stages.filter((s) => s.placementTimeH > 0).map((s) => ({ t: s.placementTimeH, label: s.name }));
}

/** true si la etapa ya está colocada en el instante t (h): placementTimeH ≤ t (ARQUITECTURA §3.9). */
export const isPlaced = (s: PourStage, timeH: number): boolean => s.placementTimeH <= timeH + 1e-9;

/** Texto del deslizador: "Capa 2 colocada a las 48 h" para las etapas colocadas en (tPrev, t]. '' si ninguna. */
export function placementNote(stages: PourStage[], tPrev: number | null, t: number): string {
  if (stages.length < 2) return '';
  const hit = stages.filter((s) => s.placementTimeH <= t + 1e-9 && (tPrev === null ? s.placementTimeH > 0 : s.placementTimeH > tPrev + 1e-9));
  if (hit.length === 0) return '';
  return hit.map((s) => `${s.name} colocada a las ${fmtH(s.placementTimeH)} h`).join(' · ');
}

/** Número de etapas ya colocadas en t. */
export const placedCount = (stages: PourStage[], t: number): number => stages.filter((s) => isPlaced(s, t)).length;

/** Aviso si la duración no cubre la última colocación + 120 h (ARQUITECTURA §3.9). null si está bien. */
export function durationWarning(stages: PourStage[], durationH: number): string | null {
  if (stages.length < 2) return null;
  const last = Math.max(...stages.map((s) => s.placementTimeH));
  if (durationH >= last + 120) return null;
  return `La duración (${fmtH(durationH)} h) es menor que la última colocación + 120 h (${fmtH(last + 120)} h): la última etapa no se analizará completa.`;
}

/**
 * Etapas efectivas sin malla (espejo de `assignStages`, ARQUITECTURA §3.9) para el reporte: 'unico' o sin etapas → una etapa a t = 0;
 * 'capas' → ordenadas por hora; 'elementos' → ordenadas por hora, más la etapa implícita 'Resto del vaciado' (t = 0, primero
 * en empates) si algún cuerpo seleccionado no está listado.
 */
export function effectiveStages(input: {
  placementTemperature: number;
  stages: { mode: StageMode; stages: PourStage[] };
  bodies: { id: string; selected: boolean }[];
}): PourStage[] {
  const cfg = input.stages;
  if (!cfg || cfg.mode === 'unico' || cfg.stages.length === 0) {
    return [{ id: 'etapa-1', name: 'Vaciado único', placementTimeH: 0, placementTemperature: input.placementTemperature }];
  }
  const all = cfg.stages.slice();
  if (cfg.mode === 'elementos') {
    const listed = new Set(cfg.stages.flatMap((s) => s.bodyIds ?? []));
    if (input.bodies.some((b) => b.selected && !listed.has(b.id)))
      all.push({ id: 'etapa-resto', name: 'Resto del vaciado', placementTimeH: 0, placementTemperature: input.placementTemperature, bodyIds: [] });
  }
  const implicit = all.findIndex((s) => s.id === 'etapa-resto' && cfg.mode === 'elementos');
  return all
    .map((s, i) => i)
    .sort((a, b) => all[a].placementTimeH - all[b].placementTimeH || (a === implicit ? -1 : b === implicit ? 1 : a - b))
    .map((i) => all[i]);
}
