import {
  Activity, Box, ClipboardCheck, CloudSun, FilePlus, FileText, FlaskConical, FolderOpen, Layers,
  Maximize, Play, Save, SlidersHorizontal, Square, Thermometer, Waves, Cuboid, ArrowDownToLine,
  ArrowRightToLine, Grid3x3,
  type LucideIcon,
} from 'lucide-react';

/** Nombres de icono de la interfaz -> icono lucide. */
const ICONS = {
  geometria: Box,
  mezcla: FlaskConical,
  ambiente: CloudSun,
  enfriamiento: Waves,
  analisis: Play,
  termocuplas: Thermometer,
  etapas: Layers,
  optimizador: SlidersHorizontal,
  esfuerzos: Activity,
  validacion: ClipboardCheck,
  reporte: FileText,
  nuevo: FilePlus,
  abrir: FolderOpen,
  guardar: Save,
  'vista-iso': Cuboid,
  'vista-planta': Square,
  'vista-frontal': ArrowDownToLine,
  'vista-lateral': ArrowRightToLine,
  ajustar: Maximize,
  alambre: Grid3x3,
} satisfies Record<string, LucideIcon>;

export type SectionIconName = keyof typeof ICONS;

/** Icono de 16 px que hereda el color del texto y se alinea con la línea base. */
export function SectionIcon({ name, size = 16 }: { name: SectionIconName; size?: number }) {
  const Icon = ICONS[name];
  return (
    <Icon
      size={size}
      strokeWidth={2}
      aria-hidden="true"
      style={{ verticalAlign: '-3px', marginRight: 6, flex: 'none' }}
    />
  );
}

/** Icono de sección según el número del título ("4. Enfriamiento..." -> enfriamiento). */
const BY_NUMBER: Record<string, SectionIconName> = {
  '1': 'geometria', '2': 'mezcla', '3': 'ambiente', '4': 'enfriamiento', '5': 'analisis',
  '6': 'termocuplas', '7': 'etapas', '8': 'optimizador', '9': 'esfuerzos', '10': 'validacion',
};
export function iconForTitle(title: string): SectionIconName | null {
  const m = /^(\d+)\./.exec(title);
  return (m && BY_NUMBER[m[1]]) || null;
}
