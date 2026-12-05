import type { BBox, ConcreteBody, ImportIfcFn, Vec3 } from '../shared/types';

/** Tipos IFC seleccionados por defecto como parte del vaciado. */
const DEFAULT_SELECTED = new Set([
  'IFCFOOTING',
  'IFCSLAB',
  'IFCWALL',
  'IFCCOLUMN',
  'IFCBEAM',
  'IFCPILE',
  'IFCBUILDINGELEMENTPROXY',
]);

/**
 * Importa un IFC con web-ifc. web-ifc entrega Y arriba (verificado con samples/zapata.ifc):
 *   (x, y, z)_ifc  ->  (x, z, -y)_web-ifc
 * Se convierte a Z arriba (modelo): (x, y, z)_web = (X, Z, -Y)  =>  (X, Y, Z)_modelo = (x, -z, y)_web.
 * Es una rotación propia (det = +1), así que el sentido de los triángulos se conserva.
 * `wasmPath`: carpeta que contiene los .wasm (con '/' final), URL absoluta (p.ej. new URL('./wasm/', document.baseURI).href);
 * se usa SetWasmPath(..., absolute=true) para que web-ifc no anteponga la ruta del script.
 */
export const importIfc: ImportIfcFn = async (data: Uint8Array, wasmPath: string): Promise<ConcreteBody[]> =>
  (await importIfcDetailed(data, wasmPath)).bodies;

/** Tipos IFC que nunca son concreto: se descartan de la lista (se cuentan en `ignored`). */
const IGNORED_TYPES = new Set([
  'IFCREINFORCINGBAR',
  'IFCREINFORCINGMESH',
  'IFCTENDON',
  'IFCTENDONANCHOR',
  'IFCDISCRETEACCESSORY',
  'IFCMECHANICALFASTENER',
  'IFCFASTENER',
]);
/** Material cuyo nombre indica acero (no concreto): el cuerpo queda en la lista pero deseleccionado. */
const STEEL_MATERIAL = /\b(acero|steel|rebar|armadura|A\s?706|A\s?615|A\s?36|grado\s?60)\b|^A\d{3}/i;
/** Distancia (m) del centro del modelo al origen a partir de la cual se traslada al origen (precisión Float32). */
const FAR_ORIGIN = 1000;

export interface IfcImportResult {
  bodies: ConcreteBody[];
  /** Elementos ignorados por tipo IFC (p.ej. { IFCREINFORCINGBAR: 1538 }). */
  ignored: Record<string, number>;
  /** Traslación aplicada (m) para llevar el modelo cerca del origen; sumar al volver a coordenadas IFC. [0,0,0] si no se movió. */
  offset: Vec3;
  /** Fase/etapa de vaciado (Pset 'Phase' u otra propiedad con ese nombre) por id de cuerpo. */
  phases: Record<string, string>;
  /** Nombre de material por id de cuerpo (si el IFC lo declara). */
  materials: Record<string, string>;
  /** Triángulos (xyz×3 por triángulo, ya trasladados al sistema del modelo) de las barras de refuerzo; solo con opts.rebar. */
  rebarTriangles?: Float32Array;
  warnings: string[];
}

export async function importIfcDetailed(
  data: Uint8Array,
  wasmPath: string,
  opts: { rebar?: boolean } = {},
): Promise<IfcImportResult> {
  const WebIFC = await import('web-ifc'); // carga diferida: solo al importar un IFC
  const api = new WebIFC.IfcAPI();
  api.SetWasmPath(wasmPath, true);
  await api.Init();
  const modelID = api.OpenModel(data);
  const bodies: ConcreteBody[] = [];
  const ignored: Record<string, number> = {};
  const phases: Record<string, string> = {};
  const materials: Record<string, string> = {};
  const warnings: string[] = [];
  const rebarPos: number[] = [];
  let offset: Vec3 = [0, 0, 0];
  try {
    const parts = new Map<number, { pos: number[]; idx: number[] }>();
    const rebarIds = new Set<number>();
    const typeOf = (id: number) => api.GetNameFromTypeCode(api.GetLineType(modelID, id)).toUpperCase();
    api.StreamAllMeshes(modelID, (mesh) => {
      const expressID = mesh.expressID;
      const isIgnored = IGNORED_TYPES.has(typeOf(expressID));
      if (isIgnored) {
        const t = typeOf(expressID);
        if (!rebarIds.has(expressID)) {
          rebarIds.add(expressID);
          ignored[t] = (ignored[t] ?? 0) + 1;
        }
        if (!opts.rebar) return; // no se acumula la geometría de las barras
      }
      const entry = isIgnored ? { pos: rebarPos, idx: [] as number[] } : (parts.get(expressID) ?? { pos: [], idx: [] });
      if (!isIgnored) parts.set(expressID, entry);
      const n = mesh.geometries.size();
      for (let g = 0; g < n; g++) {
        const pg = mesh.geometries.get(g);
        if (pg.geomType !== 0) continue; // solo triángulos
        const geo = api.GetGeometry(modelID, pg.geometryExpressID);
        const verts = api.GetVertexArray(geo.GetVertexData(), geo.GetVertexDataSize()); // x,y,z,nx,ny,nz
        const idx = api.GetIndexArray(geo.GetIndexData(), geo.GetIndexDataSize());
        const m = pg.flatTransformation; // columna-mayor 4x4
        const w: number[] = new Array((verts.length / 6) * 3);
        for (let i = 0, o = 0; i + 5 < verts.length; i += 6, o += 3) {
          const x = verts[i], y = verts[i + 1], z = verts[i + 2];
          const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
          const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
          const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
          w[o] = wx; w[o + 1] = -wz; w[o + 2] = wy; // Y-up (web-ifc) -> Z-up (modelo)
        }
        if (isIgnored) {
          for (let i = 0; i < idx.length; i++) rebarPos.push(w[3 * idx[i]], w[3 * idx[i] + 1], w[3 * idx[i] + 2]);
        } else {
          const base = entry.pos.length / 3;
          for (let i = 0; i < w.length; i++) entry.pos.push(w[i]);
          for (let i = 0; i < idx.length; i++) entry.idx.push(base + idx[i]);
        }
        geo.delete();
      }
    });

    // Traslación al origen si el modelo está lejos (georreferencia): Float32 pierde precisión a >1 km.
    {
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (const { pos, idx } of parts.values()) {
        if (idx.length === 0) continue;
        for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) {
          if (pos[i + a] < mn[a]) mn[a] = pos[i + a];
          if (pos[i + a] > mx[a]) mx[a] = pos[i + a];
        }
      }
      if (mn[0] < Infinity && [0, 1, 2].some((a) => Math.max(Math.abs(mn[a]), Math.abs(mx[a])) > FAR_ORIGIN)) {
        offset = [mn[0], mn[1], mn[2]];
        const apply = (pos: number[]) => {
          for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) pos[i + a] -= offset[a];
        };
        for (const { pos } of parts.values()) apply(pos);
        apply(rebarPos);
        warnings.push(`Modelo lejos del origen: se trasladó (${offset.map((v) => v.toFixed(1)).join(', ')}) m al origen.`);
      }
    }

    for (const [expressID, { pos, idx }] of parts) {
      if (idx.length === 0) continue;
      const typeName = typeOf(expressID);
      let name = '';
      try {
        const line = api.GetLine(modelID, expressID);
        name = line?.Name?.value ?? '';
      } catch {
        name = '';
      }
      if (!name) name = `${typeName} #${expressID}`;
      const id = `ifc-${expressID}`;
      const positions = new Float32Array(pos);
      const min: [number, number, number] = [Infinity, Infinity, Infinity];
      const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < positions.length; i += 3)
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a], positions[i + a]);
          max[a] = Math.max(max[a], positions[i + a]);
        }
      const bbox: BBox = { min, max };
      let selected = DEFAULT_SELECTED.has(typeName);
      try {
        const mats = await api.properties.getMaterialsProperties(modelID, expressID, true);
        const mname = (mats as any[])?.map((m) => m?.Name?.value ?? m?.ForLayerSet?.LayerSetName?.value ?? '').find((v) => v);
        if (mname) {
          materials[id] = String(mname);
          if (STEEL_MATERIAL.test(mname)) selected = false; // material de acero: no es concreto
        }
      } catch {
        /* sin material declarado */
      }
      try {
        const psets = await api.properties.getPropertySets(modelID, expressID, true);
        for (const ps of psets as any[])
          for (const pr of ps?.HasProperties ?? [])
            if (/^(phase|fase|etapa|pour)/i.test(pr?.Name?.value ?? '') && pr?.NominalValue?.value !== undefined)
              phases[id] = String(pr.NominalValue.value);
      } catch {
        /* sin psets */
      }
      bodies.push({
        id,
        name,
        source: 'ifc',
        ifcType: typeName,
        positions,
        indices: new Uint32Array(idx),
        bbox,
        selected,
      });
    }
  } finally {
    api.CloseModel(modelID);
  }
  return {
    bodies,
    ignored,
    offset,
    phases,
    materials,
    rebarTriangles: opts.rebar ? new Float32Array(rebarPos) : undefined,
    warnings,
  };
}
