import type { BBox, ConcreteBody, ImportIfcFn } from '../shared/types';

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
export const importIfc: ImportIfcFn = async (data: Uint8Array, wasmPath: string): Promise<ConcreteBody[]> => {
  const WebIFC = await import('web-ifc'); // carga diferida: solo al importar un IFC
  const api = new WebIFC.IfcAPI();
  api.SetWasmPath(wasmPath, true);
  await api.Init();
  const modelID = api.OpenModel(data);
  const bodies: ConcreteBody[] = [];
  try {
    const parts = new Map<number, { pos: number[]; idx: number[] }>();
    api.StreamAllMeshes(modelID, (mesh) => {
      const expressID = mesh.expressID;
      const entry = parts.get(expressID) ?? { pos: [], idx: [] };
      parts.set(expressID, entry);
      const n = mesh.geometries.size();
      for (let g = 0; g < n; g++) {
        const pg = mesh.geometries.get(g);
        if (pg.geomType !== 0) continue; // solo triángulos
        const geo = api.GetGeometry(modelID, pg.geometryExpressID);
        const verts = api.GetVertexArray(geo.GetVertexData(), geo.GetVertexDataSize()); // x,y,z,nx,ny,nz
        const idx = api.GetIndexArray(geo.GetIndexData(), geo.GetIndexDataSize());
        const m = pg.flatTransformation; // columna-mayor 4x4
        const base = entry.pos.length / 3;
        for (let i = 0; i + 5 < verts.length; i += 6) {
          const x = verts[i], y = verts[i + 1], z = verts[i + 2];
          const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
          const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
          const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
          entry.pos.push(wx, -wz, wy); // Y-up (web-ifc) -> Z-up (modelo)
        }
        for (let i = 0; i < idx.length; i++) entry.idx.push(base + idx[i]);
        geo.delete();
      }
    });

    for (const [expressID, { pos, idx }] of parts) {
      if (idx.length === 0) continue;
      const typeName = api.GetNameFromTypeCode(api.GetLineType(modelID, expressID)).toUpperCase();
      let name = '';
      try {
        const line = api.GetLine(modelID, expressID);
        name = line?.Name?.value ?? '';
      } catch {
        name = '';
      }
      if (!name) name = `${typeName} #${expressID}`;
      const positions = new Float32Array(pos);
      const min: [number, number, number] = [Infinity, Infinity, Infinity];
      const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < positions.length; i += 3)
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a], positions[i + a]);
          max[a] = Math.max(max[a], positions[i + a]);
        }
      const bbox: BBox = { min, max };
      bodies.push({
        id: `ifc-${expressID}`,
        name,
        source: 'ifc',
        ifcType: typeName,
        positions,
        indices: new Uint32Array(idx),
        bbox,
        selected: DEFAULT_SELECTED.has(typeName),
      });
    }
  } finally {
    api.CloseModel(modelID);
  }
  return bodies;
};
