// Copia los binarios WASM de web-ifc a public/wasm/ para servirlos en el renderer.
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const src = 'node_modules/web-ifc';
const dst = 'public/wasm';
if (!existsSync(src)) {
  console.log('[copy-wasm] web-ifc no instalado; se omite.');
  process.exit(0);
}
mkdirSync(dst, { recursive: true });
for (const f of readdirSync(src).filter((n) => n.endsWith('.wasm'))) {
  cpSync(join(src, f), join(dst, f));
  console.log(`[copy-wasm] ${f}`);
}
