/**
 * Serialización del proyecto a JSON (Float32Array/Uint32Array ↔ arreglos, Infinity/NaN ↔ marcadores).
 * Sin dependencias de DOM ni de otros módulos de cálculo (probable en vitest/node).
 */
import type { ProjectInput } from '../shared/types';

const FORMAT = 'concretemass';
const VERSION = 1;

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
  return p;
}
