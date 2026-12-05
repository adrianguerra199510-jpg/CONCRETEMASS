import type { ConcreteBody, MakeBoxFn, Vec3 } from '../shared/types';

let boxCounter = 0;

/**
 * Prisma rectangular triangulado cerrado (12 triángulos, normales hacia afuera, regla de la mano derecha).
 * size en m; origin = esquina mínima (m), Z arriba.
 */
export const makeBox: MakeBoxFn = (name: string, size: Vec3, origin: Vec3 = [0, 0, 0]): ConcreteBody => {
  const [sx, sy, sz] = size;
  const [ox, oy, oz] = origin;
  // Vértices: índice = bx + 2*by + 4*bz
  const positions = new Float32Array(24);
  for (let v = 0; v < 8; v++) {
    positions[3 * v] = ox + (v & 1 ? sx : 0);
    positions[3 * v + 1] = oy + (v & 2 ? sy : 0);
    positions[3 * v + 2] = oz + (v & 4 ? sz : 0);
  }
  // Caras con orientación antihoraria vista desde afuera.
  const indices = new Uint32Array([
    // -z (normal -z)
    0, 2, 3, 0, 3, 1,
    // +z
    4, 5, 7, 4, 7, 6,
    // -y
    0, 1, 5, 0, 5, 4,
    // +y
    2, 6, 7, 2, 7, 3,
    // -x
    0, 4, 6, 0, 6, 2,
    // +x
    1, 3, 7, 1, 7, 5,
  ]);
  boxCounter += 1;
  return {
    id: `box-${boxCounter}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    source: 'box',
    positions,
    indices,
    bbox: { min: [ox, oy, oz], max: [ox + sx, oy + sy, oz + sz] },
    selected: true,
  };
};
