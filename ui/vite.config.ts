import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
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

function excludeMcpRuntimePlugin(): Plugin {
  const virtualId = '\0arch-mcp-runtime-stub';
  const mcpRuntimePath = path.resolve(__dirname, 'src/lib/mcpRuntime.ts');
  return {
    name: 'arch-exclude-mcp-runtime',
    enforce: 'pre',
    resolveId(source, importer) {
      if (process.env.VITE_ARCH_MODE === 'mcp' || process.env.VITE_ARCH_MODE === 'mcp-inline') {
        return null;
      }
      if (source === './mcpRuntime' && importer?.includes(`${path.sep}lib${path.sep}`)) {
        return virtualId;
      }
      if (path.resolve(path.dirname(importer ?? ''), source) === mcpRuntimePath) {
        return virtualId;
      }
      return null;
    },
    load(id) {
      if (id === virtualId) {
        return [
          'export async function ensureMcpConnected() {}',
          'export function getMcpActiveWorkspace() { return null; }',
          'export function setMcpActiveWorkspace() {}',
          'export function getMcpStudioUrl() { return null; }',
          'export function getMcpHostCapabilities() { return { message: false, openLinks: false, serverTools: false }; }',
          'export function getMcpHostTheme() { return null; }',
          'export function subscribeMcpHostTheme() { return () => {}; }',
          'export function subscribeMcpCapabilities() { return () => {}; }',
          'export function subscribeMcpLaunch() { return () => {}; }',
          'export function subscribeMcpRawResult() { return () => {}; }',
          'export function subscribeMcpToolLoading() { return () => {}; }',
          'export async function mcpDispatch() { throw new Error("MCP mode only"); }',
          'export async function mcpLoadAssetDataUrl() { return ""; }',
          'export async function mcpOpenExternalUrl() { return false; }',
          'export async function mcpSendMessage() { throw new Error("MCP mode only"); }',
          'export async function mcpOpenLocalFileInAuxPane() { return false; }',
        ].join('\n');
      }
      return null;
    },
  };
}

/** 将单文件 MCP 构建入口重命名为 `preview.html` 以匹配 `arch-assets` 内嵌资源名。 */
function renameMcpEntryPlugin(): Plugin {
  return {
    name: 'arch-rename-mcp-entry',
    enforce: 'post',
    generateBundle(_options, bundle) {
      if (bundle['index.html']) {
        const asset = bundle['index.html'];
        if (asset.type === 'asset' && typeof asset.source === 'string') {
          asset.source = asset.source.replace(/<link[^>]*rel="icon"[^>]*>\s*/i, '');
        }
        asset.fileName = 'preview.html';
        bundle['preview.html'] = asset;
        delete bundle['index.html'];
      }
    },
  };
}

export default defineConfig(() => {
  const mode = process.env.VITE_ARCH_MODE;
  const isMcpPreview = mode === 'mcp';
  const isMcpInline = mode === 'mcp-inline';
  const isSingleFile = isMcpPreview || isMcpInline;

  return {
    base: './',
    ...(isSingleFile ? { publicDir: false as const } : {}),
    plugins: [
      excludeStandaloneRuntimePlugin(),
      excludeMcpRuntimePlugin(),
      react(),
      tailwindcss(),
      ...(isSingleFile ? [viteSingleFile()] : []),
      ...(isMcpPreview ? [renameMcpEntryPlugin()] : []),
    ],
    build: {
      outDir: path.resolve(__dirname, isSingleFile ? '../dist/mcp-ui' : '../dist/web'),
      // `mcp-inline` 输出 inline.html 至 dist/mcp-ui/，保留同目录刚产出的 preview.html
      emptyOutDir: !isMcpInline,
      sourcemap: false,
      ...(isSingleFile
        ? {
            cssCodeSplit: false,
            assetsInlineLimit: 100_000_000,
          }
        : {}),
      ...(isMcpInline
        ? {
            rollupOptions: {
              input: path.resolve(__dirname, 'inline.html'),
            },
          }
        : {}),
    },
    server: {
      fs: {
        allow: [path.resolve(__dirname, '..')],
      },
      proxy: {
        '/api': 'http://127.0.0.1:4180',
      },
    },
  };
});
