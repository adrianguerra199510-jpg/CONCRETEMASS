import type { ProjectInput } from '../shared/types';

/** Errores que impiden ejecutar el análisis (español). */
export function validateProject(p: ProjectInput): string[] {
  const e: string[] = [];
  if (!p.bodies.some((b) => b.selected)) e.push('Seleccione al menos un elemento de concreto.');
  const s = p.settings;
  if (!(s.dx > 0)) e.push('El tamaño de celda dx debe ser > 0.');
  if (!(s.dtH > 0)) e.push('El paso de tiempo debe ser > 0.');
  if (!(s.durationH > s.dtH)) e.push('La duración debe ser mayor que el paso de tiempo.');
  if (!(s.snapshotEveryH > 0)) e.push('El intervalo de snapshots debe ser > 0.');
  const m = p.mix;
  if (!(m.cement + m.slag + m.flyAsh > 0)) e.push('El contenido de cementante debe ser > 0.');
  if (!(m.water > 0)) e.push('El agua debe ser > 0.');
  if (!(m.tau > 0) || !(m.beta > 0)) e.push('τ y β deben ser > 0.');
  const c = p.cooling;
  if (c.enabled) {
    if (!(c.pipe.outerDiameter > c.pipe.innerDiameter)) e.push('Tubería: D_o debe ser mayor que D_i.');
    if (!(c.pipe.innerDiameter > 0)) e.push('Tubería: D_i debe ser > 0.');
    if (!(c.flowLpm > 0)) e.push('El caudal debe ser > 0.');
    if (!(c.endH > c.startH)) e.push('Enfriamiento: la hora de fin debe ser mayor que la de inicio.');
    if (!(c.layout.spacing > 0) || !(c.layout.layerSpacing > 0)) e.push('Trazado: los espaciamientos deben ser > 0.');
    if (c.layout.inletFace === c.layout.outletFace) e.push('Las caras de entrada y salida deben ser distintas.');
  }
  const st = p.stress;
  if (st?.enabled) {
    if (!(st.everyH > 0)) e.push('Esfuerzos: el intervalo mecánico debe ser > 0.');
    if (st.psiT2 < st.psiT1) e.push('Esfuerzos: T₂ de fluencia debe ser ≥ T₁.');
  }
  return e;
}

/** Número de celdas estimado de la malla (concreto + suelo + margen). */
export function estimateCells(p: ProjectInput): number {
  const sel = p.bodies.filter((b) => b.selected);
  if (sel.length === 0 || !(p.settings.dx > 0)) return 0;
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (const b of sel)
    for (let i = 0; i < 3; i++) {
      mn[i] = Math.min(mn[i], b.bbox.min[i]);
      mx[i] = Math.max(mx[i], b.bbox.max[i]);
    }
  const dx = p.settings.dx;
  const soil = p.soil.enabled ? p.soil.depth : 0;
  const nx = Math.ceil((mx[0] - mn[0]) / dx) + 2;
  const ny = Math.ceil((mx[1] - mn[1]) / dx) + 2;
  const nz = Math.ceil((mx[2] - mn[2] + soil) / dx) + 2;
  return nx * ny * nz;
}
