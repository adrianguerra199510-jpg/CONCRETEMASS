/**
 * Estructura de la memoria de cálculo: secciones canónicas (orden de una memoria de ingeniería).
 * `CalcEntry.section` debe ser uno de estos nombres; el reporte las numera 2.1, 2.2, ... en este orden.
 */
export const CALC_SECTIONS = [
  'Datos y propiedades',
  'Hidratación',
  'Propiedades térmicas y método numérico',
  'Contornos',
  'Etapas',
  'Enfriamiento',
  'Resultados térmicos',
  'Termocuplas',
  'Esfuerzos',
  'Retracción',
  'Ancho de fisura',
  'Verificación de criterios',
  'Optimizador',
] as const;

export type CalcSection = (typeof CALC_SECTIONS)[number];

/** Posición de una sección en el orden canónico (las desconocidas van al final). */
export function sectionOrder(name: string): number {
  const i = (CALC_SECTIONS as readonly string[]).indexOf(name);
  return i < 0 ? CALC_SECTIONS.length : i;
}

/** Advertencia cuando los elementos mecánicos agrupan 2×2×2 celdas. `size` = lado del elemento, m. */
export function coarsenWarning(size: number): string {
  return `Elementos mecánicos de ${Number(size.toPrecision(3))} m: el σ₁ de superficie puede subestimarse ~15 %; para diseño final use agrupación 1.`;
}
