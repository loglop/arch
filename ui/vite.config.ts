import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

function excludeStandaloneRuntimePlugin(): Plugin {
  const virtualId = '\0arch-local-runtime-stub';
  const localRuntimePath = path.resolve(__dirname, 'src/lib/localRuntime.ts');
  return {
    name: 'arch-exclude-standalone-runtime',
    enforce: 'pre',
    resolveId(source, importer) {
      if (process.env.VITE_ARCH_MODE === 'standalone') return null;
      if (source === './localRuntime' && importer?.endsWith(`${path.sep}api.ts`)) {
        return virtualId;
      }
      if (path.resolve(path.dirname(importer ?? ''), source) === localRuntimePath) {
        return virtualId;
      }
      return null;
    },
    load(id) {
      if (id === virtualId) {
        return 'export const standaloneApi = {}; export function getStandaloneSourceInfo() { return null; } export function resolveStandaloneAssetUrl() { return null; } export function subscribeLocalWorkspaceEvents() { return () => {}; }';
      }
      return null;
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [excludeStandaloneRuntimePlugin(), react(), tailwindcss()],
  build: {
    outDir: path.resolve(__dirname, '../dist/web'),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
    proxy: {
      '/api': 'http://127.0.0.1:4180',
    },
  },
});
