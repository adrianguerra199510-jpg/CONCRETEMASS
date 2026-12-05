/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist' },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['web-ifc'] },
  test: { environment: 'node', include: ['src/**/*.test.ts'], testTimeout: 120_000 },
});
