/** Utilidades de interfaz para las condiciones de cara (docs/ARQUITECTURA.md §3.3b y §4.1). */
import type { FaceBC, FaceKind, FormworkMaterial } from '../shared/types';
import { FORMWORK_PRESETS } from '../shared/types';

export const FACE_KIND_ORDER: FaceKind[] = ['encofrado', 'expuesta', 'concretoExistente', 'suelo', 'adiabatica'];

export const FACE_KIND_LABELS: Record<FaceKind, string> = {
  encofrado: 'Encofrado',
  expuesta: 'Expuesta',
  concretoExistente: 'Concreto existente',
  suelo: 'Suelo',
  adiabatica: 'Adiabática',
};

export const FORMWORK_LABELS: Record<FormworkMaterial, string> = {
  triplay18: FORMWORK_PRESETS.triplay18.label,
  madera25: FORMWORK_PRESETS.madera25.label,
  metalico: FORMWORK_PRESETS.metalico.label,
  personalizado: 'Personalizado',
};
export const FORMWORK_ORDER: FormworkMaterial[] = ['triplay18', 'madera25', 'metalico', 'personalizado'];

/** Colores de la vista "Colorear por condición" (CSS hex). El encofrado metálico se distingue del de madera. */
export const CONDITION_COLORS = {
  encofradoMadera: '#e0b46a', // ocre / madera
  encofradoMetalico: '#8d99a6', // gris acero
  expuesta: '#cfd1d3', // gris concreto
  concretoExistente: '#6e7278', // gris oscuro
  suelo: '#8a5a32', // marrón
  adiabatica: '#d6e6fa', // blanco azulado
} as const;

export const CONDITION_LEGEND: { key: keyof typeof CONDITION_COLORS; label: string }[] = [
  { key: 'encofradoMadera', label: 'Encofrado (madera)' },
  { key: 'encofradoMetalico', label: 'Encofrado metálico' },
  { key: 'expuesta', label: 'Expuesta' },
  { key: 'concretoExistente', label: 'Concreto existente' },
  { key: 'suelo', label: 'Suelo' },
  { key: 'adiabatica', label: 'Adiabática' },
];

export function conditionColor(bc: FaceBC): string {
  switch (bc.kind) {
    case 'encofrado':
      return bc.formworkMaterial === 'metalico' ? CONDITION_COLORS.encofradoMetalico : CONDITION_COLORS.encofradoMadera;
    case 'expuesta':
      return CONDITION_COLORS.expuesta;
    case 'concretoExistente':
      return CONDITION_COLORS.concretoExistente;
    case 'suelo':
      return CONDITION_COLORS.suelo;
    case 'adiabatica':
      return CONDITION_COLORS.adiabatica;
  }
}

/** Cambia el tipo de cara garantizando valores coherentes (p.ej. R de encofrado ≠ 0). */
export function withKind(bc: FaceBC, kind: FaceKind): FaceBC {
  const out: FaceBC = { ...bc, kind };
  if (kind === 'encofrado' && out.formworkMaterial !== 'personalizado') {
    out.formworkR = FORMWORK_PRESETS[out.formworkMaterial].R;
  }
  return out;
}

/** Cambia el material de encofrado; si no es personalizado, R toma el valor del preset. */
export function withMaterial(bc: FaceBC, m: FormworkMaterial): FaceBC {
  return { ...bc, formworkMaterial: m, formworkR: m === 'personalizado' ? bc.formworkR : FORMWORK_PRESETS[m].R };
}

export const fmtHours = (h: number): string => (h === Infinity ? 'nunca' : String(Number(h.toPrecision(6))));
