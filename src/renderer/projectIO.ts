/**
 * Serialización del proyecto a JSON (Float32Array/Uint32Array ↔ arreglos, Infinity/NaN ↔ marcadores).
 * Sin dependencias de DOM ni de otros módulos de cálculo (probable en vitest/node).
 */
import type { FaceBC, FaceId, FaceKind, FormworkMaterial, ProjectInput } from '../shared/types';
import { FORMWORK_PRESETS } from '../shared/types';
import { DEFAULT_SENSOR_SETTINGS, defaultFieldValidation, defaultOptimizerSettings, defaultStageSettings, defaultStressSettings, makeFaceBC } from './defaults';

const FORMAT = 'concretemass';
const VERSION = 6;

export function serializeProject(project: ProjectInput): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, project }, (_k, v: unknown) => {
    if (v instanceof Float32Array) return { __t: 'f32', data: Array.from(v) };
    if (v instanceof Uint32Array) return { __t: 'u32', data: Array.from(v) };
    if (typeof v === 'number' && !Number.isFinite(v)) return { __t: 'num', v: String(v) };
    return v;
  });
}

export function deserializeProject(json: string): ProjectInput {
  const parsed = JSON.parse(json, (_k, v: unknown) => {
    if (v && typeof v === 'object' && '__t' in v) {
      const o = v as { __t: string; data?: number[]; v?: string };
      if (o.__t === 'f32') return Float32Array.from(o.data ?? []);
      if (o.__t === 'u32') return Uint32Array.from(o.data ?? []);
      if (o.__t === 'num') return Number(o.v);
    }
    return v;
  }) as { format?: string; project?: ProjectInput };
  if (parsed.format !== FORMAT || !parsed.project) throw new Error('El archivo no es un proyecto CONCRETEMASS válido.');
  const p = parsed.project;
  if (!Array.isArray(p.bodies) || !Array.isArray(p.faces) || p.faces.length !== 6 || !p.mix || !p.cooling || !p.settings) {
    throw new Error('El proyecto está incompleto o dañado.');
  }
  return migrateProject(p);
}

const KINDS: FaceKind[] = ['encofrado', 'expuesta', 'concretoExistente', 'suelo', 'adiabatica'];
const MATERIALS: FormworkMaterial[] = ['triplay18', 'madera25', 'metalico', 'personalizado'];

/**
 * Migración de caras antiguas (docs/ARQUITECTURA.md §3.3b): `type: 'adiabatic'` → adiabatica;
 * `type: 'ambient'` con R > 0 → encofrado personalizado; con R = 0 → expuesta. Completa los campos nuevos.
 */
export function migrateFace(raw: Record<string, unknown>, deepTemperature: number): FaceBC {
  const face = raw.face as FaceId;
  const num = (v: unknown, d: number): number => (typeof v === 'number' ? v : d);
  if (typeof raw.kind === 'string' && KINDS.includes(raw.kind as FaceKind)) {
    const material = MATERIALS.includes(raw.formworkMaterial as FormworkMaterial)
      ? (raw.formworkMaterial as FormworkMaterial)
      : 'personalizado';
    return makeFaceBC(face, {
      kind: raw.kind as FaceKind,
      formworkMaterial: material,
      formworkR: num(raw.formworkR, material === 'personalizado' ? 0 : FORMWORK_PRESETS[material].R),
      formworkRemovalH: num(raw.formworkRemovalH, Infinity),
      insulationR: num(raw.insulationR, 0),
      insulationRemovalH: num(raw.insulationRemovalH, Infinity),
      contactTemperature: num(raw.contactTemperature, deepTemperature),
    });
  }
  const R = num(raw.formworkR, 0);
  const removal = num(raw.formworkRemovalH, Infinity);
  if (raw.type === 'adiabatic') return makeFaceBC(face, { kind: 'adiabatica', contactTemperature: deepTemperature });
  if (R > 0)
    return makeFaceBC(face, {
      kind: 'encofrado',
      formworkMaterial: 'personalizado',
      formworkR: R,
      formworkRemovalH: removal,
      contactTemperature: deepTemperature,
    });
  return makeFaceBC(face, { kind: 'expuesta', formworkR: 0, contactTemperature: deepTemperature });
}

/** Migra proyectos antiguos: caras con `type`, proyectos sin `sensors` / `sensorSettings` (v3) sin `stages` / `optimizer` y (v4) sin `stress` y (v5) sin `fieldValidation` y (v6) sin circuitos por capa / sentido del agua (1 / 'none'). */
export function migrateProject(p: ProjectInput): ProjectInput {
  const deep = typeof p.soil?.deepTemperature === 'number' ? p.soil.deepTemperature : 22;
  const faces = (p.faces as unknown as Record<string, unknown>[]).map((f) => migrateFace(f, deep));
  const sensors = Array.isArray(p.sensors) ? p.sensors : [];
  const sensorSettings = { ...DEFAULT_SENSOR_SETTINGS, ...(p.sensorSettings ?? {}) };
  // v3: etapas de vaciado y optimizador; los proyectos anteriores reciben los valores por defecto (§5).
  const defS = defaultStageSettings();
  const stages = { ...defS, ...(p.stages ?? {}), stages: Array.isArray(p.stages?.stages) ? p.stages.stages : defS.stages };
  const defO = defaultOptimizerSettings();
  const optimizer = { ...defO, ...(p.optimizer ?? {}), costs: { ...defO.costs, ...(p.optimizer?.costs ?? {}) } };
  // v4: análisis de esfuerzos; los proyectos anteriores reciben los valores por defecto con enabled = true (§5, §4.3).
  const defSt = defaultStressSettings();
  const stress = { ...defSt, ...(p.stress ?? {}), crackWidth: { ...defSt.crackWidth, ...(p.stress?.crackWidth ?? {}) } };
  // v5: validación en campo (anexo teórico vs medido); los proyectos anteriores reciben los valores por defecto sin lecturas.
  const defF = defaultFieldValidation(!!p.cooling?.enabled);
  const rawF = p.fieldValidation;
  const fieldValidation = {
    ...defF,
    ...(rawF ?? {}),
    sensorIds: Array.isArray(rawF?.sensorIds) ? rawF.sensorIds : defF.sensorIds,
    readings: Array.isArray(rawF?.readings) ? rawF.readings : defF.readings,
  };
  // v6: circuitos por capa y sentido alternado del agua; los proyectos anteriores conservan 1 circuito por capa, mismo sentido.
  const cooling = p.cooling
    ? { ...p.cooling, layout: { ...p.cooling.layout, circuitsPerLayer: p.cooling.layout?.circuitsPerLayer ?? 1, alternateFlow: p.cooling.layout?.alternateFlow ?? ('none' as const) } }
    : p.cooling;
  // v6: ids de circuito 'C{capa}' → 'C{capa}.1' (perLayer) o 'S1' (series); conserva el prefijo de etapa 'E{n}-'.
  const series = p.cooling?.layout?.circuitMode === 'series';
  const sensorsV6 = sensors.map((s) => {
    const m = typeof s.circuitId === 'string' ? /^(E\d+-)?C(\d+)$/.exec(s.circuitId) : null;
    return m ? { ...s, circuitId: series ? `${m[1] ?? ''}S1` : `${m[1] ?? ''}C${m[2]}.1` } : s;
  });
  return { ...p, faces, cooling, sensors: sensorsV6, sensorSettings, stages, optimizer, stress, fieldValidation };
}
