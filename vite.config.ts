/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    // three.js (~600 kB) y web-ifc (3.6 MB, WASM embebido en el JS del API; carga diferida solo al importar un IFC) no son divisibles;
    // el resto de chunks queda bajo 500 kB. Se sube el límite del aviso solo por esos dos.
    chunkSizeWarningLimit: 3700,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/three/')) return 'three';
          if (id.includes('/katex/')) return 'katex';
          if (id.includes('/uplot/')) return 'uplot';
          if (id.includes('/web-ifc/')) return 'web-ifc';
          if (id.includes('/lucide-react/')) return 'lucide';
          return undefined;
        },
      },
    },
  },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['web-ifc'] },
  test: { css: { include: [/katex.*\.css/] }, environment: 'node', include: ['src/**/*.test.ts'], testTimeout: 120_000 },
});
