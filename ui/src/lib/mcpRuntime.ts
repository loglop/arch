/**
 * MCP App 宿主运行时与传输适配器（仅在 `VITE_ARCH_MODE=mcp` 单文件构建中打包）。
 * 通过 `@modelcontextprotocol/ext-apps` 与宿主完成握手、主题同步、工具结果接收，
 * 并将 `ui/` 的全部 `/api/*` 与媒体请求转发至后端 app-only 工具。
 */
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import type { DecisionValue } from '../types/arch';

export interface McpHostCapabilities {
  message: boolean;
  openLinks: boolean;
  serverTools: boolean;
}

export interface McpLaunchPayload {
  schemaVersion?: number;
  empty?: boolean;
  error?: string | null;
  warning?: string | null;
  workspace?: {
    path: string;
    title: string;
    hash: string;
  } | null;
  initialView?: string | null;
  initialDiagramKind?: string | null;
  initialDiagramId?: string | null;
  initialPreset?: string | null;
  decisionOverrides?: Record<string, DecisionValue>;
  studioUrl?: string | null;
  revision?: string | null;
}

type ThemeListener = (theme: 'light' | 'dark') => void;
type LaunchListener = (payload: McpLaunchPayload) => void;
type CapListener = (caps: McpHostCapabilities) => void;
type RawResultListener = (structured: Record<string, unknown>) => void;
type LoadingListener = (loading: boolean) => void;

const IS_TOP_WINDOW = typeof window !== 'undefined' && window.self === window.top;

let appInstance: McpApp | null = null;
let connectPromise: Promise<void> | null = null;
let activeWorkspacePath: string | null = null;
let latestStudioUrl: string | null = null;
let latestHostTheme: 'light' | 'dark' | null = null;
let latestLaunch: McpLaunchPayload | null = null;
let latestRawResult: Record<string, unknown> | null = null;
let latestCaps: McpHostCapabilities = {
  message: false,
  openLinks: true,
  serverTools: true,
};

const themeListeners = new Set<ThemeListener>();
const launchListeners = new Set<LaunchListener>();
const capListeners = new Set<CapListener>();
const rawResultListeners = new Set<RawResultListener>();
const loadingListeners = new Set<LoadingListener>();
const assetDataUrlCache = new Map<string, Promise<string>>();

function applyHostContext(ctx: McpUiHostContext) {
  if (ctx.theme === 'light' || ctx.theme === 'dark') {
    applyDocumentTheme(ctx.theme);
    latestHostTheme = ctx.theme;
    for (const fn of themeListeners) fn(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.styles?.css?.fonts) {
    applyHostFonts(ctx.styles.css.fonts);
  }
}

function notifyLaunch(payload: McpLaunchPayload) {
  latestLaunch = payload;
  if (payload.workspace?.path) {
    activeWorkspacePath = payload.workspace.path;
  }
  if (payload.studioUrl) {
    latestStudioUrl = payload.studioUrl;
  }
  for (const fn of launchListeners) fn(payload);
}

/** 幂等建立与 MCP App 宿主的 JSON-RPC postMessage 握手。 */
export function ensureMcpConnected(): Promise<void> {
  if (IS_TOP_WINDOW) {
    return Promise.resolve();
  }
  if (connectPromise) return connectPromise;

  const app = new McpApp({ name: 'Arch Studio', version: '0.2.1' }, {});
  appInstance = app;

  app.ontoolinput = () => {
    for (const fn of loadingListeners) fn(true);
  };

  app.ontoolcancelled = () => {
    for (const fn of loadingListeners) fn(false);
  };

  app.ontoolresult = (result) => {
    for (const fn of loadingListeners) fn(false);
    const sc = result.structuredContent as unknown as Record<string, unknown> | undefined;
    if (sc && typeof sc === 'object') {
      latestRawResult = sc;
      for (const fn of rawResultListeners) fn(sc);
      notifyLaunch(sc as unknown as McpLaunchPayload);
    }
  };

  app.onhostcontextchanged = (ctx) => {
    applyHostContext(ctx);
  };

  connectPromise = app
    .connect()
    .then(() => {
      const ctx = app.getHostContext();
      if (ctx) applyHostContext(ctx);
      const caps = app.getHostCapabilities();
      latestCaps = {
        message: Boolean(caps?.message),
        openLinks: Boolean(caps?.openLinks),
        serverTools: Boolean(caps?.serverTools),
      };
      for (const fn of capListeners) fn(latestCaps);
    })
    .catch((err) => {
      connectPromise = null;
      throw err;
    });

  return connectPromise;
}

export function getMcpActiveWorkspace(): string | null {
  return activeWorkspacePath;
}

export function setMcpActiveWorkspace(path: string | null): void {
  activeWorkspacePath = path && path.trim().length > 0 ? path.trim() : null;
}

export function getMcpStudioUrl(): string | null {
  return latestStudioUrl;
}

export function getMcpHostCapabilities(): McpHostCapabilities {
  return latestCaps;
}

export function getMcpHostTheme(): 'light' | 'dark' | null {
  return latestHostTheme;
}

export function subscribeMcpHostTheme(fn: ThemeListener): () => void {
  themeListeners.add(fn);
  if (latestHostTheme) fn(latestHostTheme);
  void ensureMcpConnected().catch(() => {});
  return () => {
    themeListeners.delete(fn);
  };
}

export function subscribeMcpCapabilities(fn: CapListener): () => void {
  capListeners.add(fn);
  fn(latestCaps);
  void ensureMcpConnected().catch(() => {});
  return () => {
    capListeners.delete(fn);
  };
}

export function subscribeMcpLaunch(fn: LaunchListener): () => void {
  launchListeners.add(fn);
  if (latestLaunch) fn(latestLaunch);
  void ensureMcpConnected().catch(() => {});
  return () => {
    launchListeners.delete(fn);
  };
}

export function subscribeMcpRawResult(fn: RawResultListener): () => void {
  rawResultListeners.add(fn);
  if (latestRawResult) fn(latestRawResult);
  void ensureMcpConnected().catch(() => {});
  return () => {
    rawResultListeners.delete(fn);
  };
}

export function subscribeMcpToolLoading(fn: LoadingListener): () => void {
  loadingListeners.add(fn);
  return () => {
    loadingListeners.delete(fn);
  };
}

/** 通过 app-only 工具 `arch_api_dispatch` 透传标准 Studio `/api/*` 请求。 */
export async function mcpDispatch<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (IS_TOP_WINDOW) {
    const url = path.startsWith('/') ? `.${path}` : path;
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error((data as { error?: string })?.error || `HTTP ${res.status}`);
    }
    return data as T;
  }

  await ensureMcpConnected();
  if (!appInstance) {
    throw new Error('MCP host is not connected');
  }

  const normPath = path.startsWith('./') ? path.slice(1) : path;
  const args: Record<string, unknown> = {
    method,
    path: normPath,
    ...(body !== undefined ? { body } : {}),
    ...(activeWorkspacePath ? { workspace: activeWorkspacePath } : {}),
  };

  const result = await appInstance.callServerTool({
    name: 'arch_api_dispatch',
    arguments: args,
  });

  if (result.isError) {
    const text = result.content
      ?.map((c) => (c.type === 'text' ? c.text : ''))
      .filter(Boolean)
      .join('\n');
    throw new Error(text || `MCP dispatch failed: ${method} ${normPath}`);
  }

  const sc = result.structuredContent as unknown as
    | { status?: number; data?: unknown }
    | undefined;
  const status = sc?.status ?? 500;
  const data = sc?.data;
  if (status >= 400) {
    const errMsg =
      (data as { error?: string } | undefined)?.error || `API error ${status} (${method} ${normPath})`;
    throw new Error(errMsg);
  }

  // 在 MCP 隔离会话内切换/新建/选择工作区时，自动绑定返回的规范路径供后续请求复用
  if (
    method === 'POST' &&
    (normPath === '/api/workspaces/open' ||
      normPath === '/api/workspaces/init' ||
      normPath === '/api/workspaces/pick')
  ) {
    const wsDir = (data as { ir?: { workspaceDir?: string } } | undefined)?.ir?.workspaceDir;
    if (typeof wsDir === 'string' && wsDir.trim().length > 0) {
      activeWorkspacePath = wsDir.trim();
      latestStudioUrl = buildStudioUrlFromPath(activeWorkspacePath);
    }
  }

  return data as T;
}

function buildStudioUrlFromPath(wsPath: string): string {
  const base =
    latestStudioUrl && /^https?:\/\/[^/]+/i.test(latestStudioUrl)
      ? latestStudioUrl.match(/^https?:\/\/[^/]+/i)![0]
      : 'https://arch.localhost';
  return `${base}/?workspace=${encodeURIComponent(wsPath)}`;
}

/** 通过 app-only 工具 `arch_workspace_asset` 将受控媒体转为 inline `data:` URI（带会话缓存）。 */
export function mcpLoadAssetDataUrl(mount: string, relPath: string): Promise<string> {
  if (IS_TOP_WINDOW) {
    const params = new URLSearchParams({ mount, path: relPath });
    return Promise.resolve(`./api/workspace/asset?${params.toString()}`);
  }
  const cacheKey = `${activeWorkspacePath ?? ''}::${mount}::${relPath}`;
  const cached = assetDataUrlCache.get(cacheKey);
  if (cached) return cached;

  const task = (async () => {
    await ensureMcpConnected();
    if (!appInstance) throw new Error('MCP host is not connected');
    const result = await appInstance.callServerTool({
      name: 'arch_workspace_asset',
      arguments: {
        mount,
        path: relPath,
        ...(activeWorkspacePath ? { workspace: activeWorkspacePath } : {}),
      },
    });
    const sc = result.structuredContent as unknown as
      | { ok?: boolean; dataUrl?: string; error?: string }
      | undefined;
    if (!sc?.ok || !sc.dataUrl) {
      throw new Error(sc?.error || `Failed to load asset ${mount}:${relPath}`);
    }
    return sc.dataUrl;
  })().catch((err) => {
    assetDataUrlCache.delete(cacheKey);
    throw err;
  });

  assetDataUrlCache.set(cacheKey, task);
  return task;
}

export async function mcpOpenExternalUrl(url: string): Promise<boolean> {
  if (IS_TOP_WINDOW) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }
  await ensureMcpConnected();
  if (!appInstance || !latestCaps.openLinks) return false;
  await appInstance.openLink({ url });
  return true;
}

export async function mcpSendMessage(text: string): Promise<void> {
  await ensureMcpConnected();
  if (!appInstance) throw new Error('MCP host is not connected');
  await appInstance.sendMessage({
    role: 'user',
    content: [{ type: 'text', text }],
  });
}

/** 尝试调用 Antigravity 宿主扩展在 IDE 侧栏直接打开本地源码文件（非 Antigravity 宿主静默降级）。 */
export async function mcpOpenLocalFileInAuxPane(absFilePath: string): Promise<boolean> {
  if (IS_TOP_WINDOW || !absFilePath.trim()) return false;
  try {
    await ensureMcpConnected();
    if (!appInstance) return false;
    const uri = absFilePath.startsWith('file://')
      ? absFilePath
      : `file://${absFilePath.startsWith('/') ? '' : '/'}${absFilePath}`;
    const res = await (
      appInstance as unknown as {
        request: (
          req: { method: string; params?: Record<string, unknown> },
          schema: { parse: (v: unknown) => unknown }
        ) => Promise<{ isError?: boolean }>;
      }
    ).request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri },
      },
      { parse: (v: unknown) => v }
    );
    return !res?.isError;
  } catch {
    return false;
  }
}
