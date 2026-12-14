import type {
  CommentEntry,
  CommentTarget,
  DecisionValue,
  DiscoveredWorkspace,
  FsListResponse,
  IssueEntry,
  RecentWorkspace,
  RefTarget,
  ServerCapabilities,
  WorkspaceBundle,
  WorkspaceState,
} from '../types/arch';
import type { DataTransferOpenResult, StandaloneSourceInfo } from './localRuntime';
import type { McpHostCapabilities, McpLaunchPayload } from './mcpRuntime';
import {
  ensureMcpConnected,
  getMcpHostCapabilities,
  getMcpStudioUrl,
  mcpDispatch,
  mcpLoadAssetDataUrl,
  mcpOpenExternalUrl,
  mcpOpenLocalFileInAuxPane,
  mcpSendMessage,
  setMcpActiveWorkspace,
  subscribeMcpCapabilities,
  subscribeMcpLaunch,
} from './mcpRuntime';

interface AppBridge {
  invoke: (action: string, payload?: unknown) => Promise<{ status: number; data: unknown }>;
  on: (event: string, fn: (payload: unknown) => void) => () => void;
}

declare global {
  interface Window {
    __APP_BRIDGE__?: AppBridge;
  }
}

export function isDesktopMode(): boolean {
  return Boolean(window.__APP_BRIDGE__);
}

export function isStandaloneMode(): boolean {
  return import.meta.env.VITE_ARCH_MODE === 'standalone';
}

export function isMcpMode(): boolean {
  return import.meta.env.VITE_ARCH_MODE === 'mcp';
}

export function isMcpInlineMode(): boolean {
  return import.meta.env.VITE_ARCH_MODE === 'mcp-inline';
}

function hasMcpHost(): boolean {
  return import.meta.env.VITE_ARCH_MODE === 'mcp' || import.meta.env.VITE_ARCH_MODE === 'mcp-inline';
}

export type { McpHostCapabilities, McpLaunchPayload, StandaloneSourceInfo };

let localRuntimePromise: Promise<typeof import('./localRuntime')> | null = null;
let loadedLocalRuntime: typeof import('./localRuntime') | null = null;
function loadLocalRuntime(): Promise<typeof import('./localRuntime')> {
  if (!localRuntimePromise) {
    localRuntimePromise = import('./localRuntime').then((mod) => {
      loadedLocalRuntime = mod;
      return mod;
    });
  }
  return localRuntimePromise;
}

/** 解析工作区受控媒体资产 URL：独立浏览器 WASM 模式走内存/Blob 映射，MCP 模式走异步 data URI，其余模式走相对 API 路径 */
export function resolveWorkspaceAssetUrl(mount: string, relPath: string): string {
  if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
    return loadedLocalRuntime?.resolveStandaloneAssetUrl(mount, relPath) ?? '';
  }
  if (hasMcpHost()) {
    return '';
  }
  const params = new URLSearchParams({ mount, path: relPath });
  return `./api/workspace/asset?${params.toString()}`;
}

/** 异步解析工作区受控媒体资产 URL（MCP App 沙盒通过 app-only 工具加载内联 data URI）。 */
export async function resolveWorkspaceAssetUrlAsync(mount: string, relPath: string): Promise<string> {
  if (hasMcpHost()) {
    return mcpLoadAssetDataUrl(mount, relPath);
  }
  return resolveWorkspaceAssetUrl(mount, relPath);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (import.meta.env.VITE_ARCH_MODE === 'mcp') {
    return mcpDispatch<T>(method, path, body);
  }
  if (window.__APP_BRIDGE__) {
    const normPath = path.startsWith('./') ? path.slice(1) : path;
    const res = await window.__APP_BRIDGE__.invoke('request', { method, path: normPath, body });
    if (res.status >= 400) {
      const errMsg = (res.data as { error?: string })?.error || `IPC error ${res.status}`;
      throw new Error(errMsg);
    }
    return res.data as T;
  }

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

export const archApi = {
  listWorkspaces: async () => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.listWorkspaces();
    }
    return request<{
      active: string | null;
      recent: RecentWorkspace[];
      capabilities?: ServerCapabilities;
    }>('GET', '/api/workspaces');
  },
  discoverWorkspaces: async () => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.discoverWorkspaces();
    }
    return request<{ workspaces: DiscoveredWorkspace[] }>('GET', '/api/workspaces/discover');
  },
  listDirectory: async (path?: string) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.listDirectory(path);
    }
    return request<FsListResponse>(
      'GET',
      path && path.trim().length > 0
        ? `/api/fs/list?path=${encodeURIComponent(path.trim())}`
        : '/api/fs/list'
    );
  },
  openWorkspace: async (path: string) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.openWorkspace(path);
    }
    return request<WorkspaceBundle>('POST', '/api/workspaces/open', { path });
  },
  removeRecentWorkspace: async (path: string) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.removeRecentWorkspace(path);
    }
    return request<{ ok: boolean; recent: RecentWorkspace[] }>(
      'DELETE',
      `/api/workspaces?path=${encodeURIComponent(path)}`
    );
  },
  pickWorkspace: async () => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.pickWorkspace();
    }
    return request<WorkspaceBundle & { cancelled?: boolean; unsupported?: boolean; reason?: string }>(
      'POST',
      '/api/workspaces/pick',
      {}
    );
  },
  initWorkspace: async (path: string, title: string) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.initWorkspace(path, title);
    }
    return request<WorkspaceBundle>('POST', '/api/workspaces/init', { path, title });
  },
  getCurrent: async () => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.getCurrent();
    }
    return request<WorkspaceBundle>('GET', '/api/workspace/current');
  },
  saveState: async (state: WorkspaceState) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.saveState(state);
    }
    return request<WorkspaceBundle>('PUT', '/api/workspace/state', state);
  },
  addComment: async (
    target: CommentTarget,
    body: string,
    activeDecisions: Record<string, DecisionValue>
  ) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.addComment(target, body, activeDecisions);
    }
    return request<CommentEntry>('POST', '/api/workspace/comments', { target, body, activeDecisions });
  },
  updateComment: async (
    id: string,
    patch: { status?: string; body?: string; resolutionNote?: string }
  ) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.updateComment(id, patch);
    }
    return request<CommentEntry>('PATCH', `/api/workspace/comments/${encodeURIComponent(id)}`, patch);
  },
  deleteComment: async (id: string) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.deleteComment(id);
    }
    return request<{ deleted: boolean }>('DELETE', `/api/workspace/comments/${encodeURIComponent(id)}`);
  },
  addIssue: async (payload: {
    boardId: string;
    title: string;
    column?: string;
    priority?: string;
    tags?: string[];
    description?: string;
    reproSteps?: string | null;
    target?: RefTarget | null;
  }) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.addIssue(payload);
    }
    return request<IssueEntry>('POST', '/api/workspace/issues', payload);
  },
  updateIssue: async (
    id: string,
    patch: {
      title?: string;
      column?: string;
      priority?: string;
      tags?: string[];
      description?: string;
      reproSteps?: string | null;
      target?: RefTarget | null;
      resolution?: string | null;
    }
  ) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.updateIssue(id, patch);
    }
    return request<IssueEntry>('PATCH', `/api/workspace/issues/${encodeURIComponent(id)}`, patch);
  },
  deleteIssue: async (id: string) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.deleteIssue(id);
    }
    return request<{ deleted: boolean }>('DELETE', `/api/workspace/issues/${encodeURIComponent(id)}`);
  },
  readSourceFile: async (path: string) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.readSourceFile(path);
    }
    return request<{ path: string; content: string }>(
      'GET',
      `/api/workspace/file?path=${encodeURIComponent(path)}`
    );
  },
  exportMarkdown: async () => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.exportMarkdown();
    }
    return request<{ filename: string; markdown: string }>('POST', '/api/workspace/export/markdown', {});
  },
  exportProjectZip: async (opts?: { includeSvg?: boolean; preset?: string | null }) => {
    if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
      const rt = await loadLocalRuntime();
      return rt.standaloneApi.exportProjectZip(opts);
    }
    return request<{
      filename: string;
      base64: string;
      docCount: number;
      svgCount: number;
      totalFiles: number;
      fallbackDiagrams: string[];
    }>('POST', '/api/workspace/export/zip', {
      includeSvg: opts?.includeSvg ?? true,
      ...(opts?.preset ? { preset: opts.preset } : {}),
    });
  },
};

export const standaloneHelpers = {
  hasFileSystemAccess: (): boolean =>
    typeof window !== 'undefined' && 'showDirectoryPicker' in window,
  getSourceInfo: async (): Promise<StandaloneSourceInfo | null> => {
    if (import.meta.env.VITE_ARCH_MODE !== 'standalone') return null;
    const rt = await loadLocalRuntime();
    return rt.getStandaloneSourceInfo();
  },
  openFileList: async (files: FileList | File[], folderName?: string): Promise<WorkspaceBundle> => {
    if (import.meta.env.VITE_ARCH_MODE !== 'standalone') {
      throw new Error('Standalone mode only');
    }
    const rt = await loadLocalRuntime();
    return rt.openLocalFileList(files, folderName);
  },
  openDataTransfer: async (dt: DataTransfer): Promise<DataTransferOpenResult> => {
    if (import.meta.env.VITE_ARCH_MODE !== 'standalone') {
      throw new Error('Standalone mode only');
    }
    // 在任何 await（含动态加载 localRuntime）之前同步捕获拖放句柄与条目，避免 drop 同步帧结束后被浏览器清空
    const items = Array.from(dt.items ?? []);
    const handlePromises = items
      .map((item) => {
        const fn = (item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<unknown> })
          .getAsFileSystemHandle;
        return typeof fn === 'function' ? fn.call(item).catch(() => null) : null;
      })
      .filter((p): p is Promise<unknown> => p !== null);
    const entries = items
      .map((item) => {
        const fn = (item as DataTransferItem & { webkitGetAsEntry?: () => unknown })
          .webkitGetAsEntry;
        return typeof fn === 'function' ? fn.call(item) : null;
      })
      .filter((e): e is unknown => e !== null);
    const fallbackFiles = Array.from(dt.files ?? []);
    const rt = await loadLocalRuntime();
    return rt.openCapturedDataTransfer({ handlePromises, entries, fallbackFiles });
  },
  importCommentsJson: async (rawText: string): Promise<WorkspaceBundle> => {
    if (import.meta.env.VITE_ARCH_MODE !== 'standalone') {
      throw new Error('Standalone mode only');
    }
    const rt = await loadLocalRuntime();
    return rt.importCommentsJson(rawText);
  },
  initLocalFolder: async (
    title: string
  ): Promise<WorkspaceBundle & { cancelled?: boolean }> => {
    if (import.meta.env.VITE_ARCH_MODE !== 'standalone') {
      throw new Error('Standalone mode only');
    }
    const rt = await loadLocalRuntime();
    return rt.initLocalFolder(title);
  },
  refreshLocalWorkspace: async (): Promise<boolean> => {
    if (import.meta.env.VITE_ARCH_MODE !== 'standalone') return false;
    const rt = await loadLocalRuntime();
    return rt.refreshLocalWorkspace();
  },
  showcasePath: 'builtin://order-platform-showcase',
};

export const mcpHelpers = {
  ensureConnected: (): Promise<void> => {
    if (import.meta.env.VITE_ARCH_MODE !== 'mcp') return Promise.resolve();
    return ensureMcpConnected();
  },
  getCapabilities: (): McpHostCapabilities => {
    if (import.meta.env.VITE_ARCH_MODE !== 'mcp') {
      return { message: false, openLinks: false, serverTools: false };
    }
    return getMcpHostCapabilities();
  },
  subscribeCapabilities: (fn: (caps: McpHostCapabilities) => void): (() => void) => {
    if (import.meta.env.VITE_ARCH_MODE !== 'mcp') return () => {};
    return subscribeMcpCapabilities(fn);
  },
  subscribeLaunch: (fn: (payload: McpLaunchPayload) => void): (() => void) => {
    if (import.meta.env.VITE_ARCH_MODE !== 'mcp') return () => {};
    return subscribeMcpLaunch(fn);
  },
  setActiveWorkspace: (path: string | null): void => {
    if (import.meta.env.VITE_ARCH_MODE !== 'mcp') return;
    setMcpActiveWorkspace(path);
  },
  getStudioUrl: (): string | null => {
    if (import.meta.env.VITE_ARCH_MODE !== 'mcp') return null;
    return getMcpStudioUrl();
  },
  sendMessage: async (text: string): Promise<void> => {
    if (import.meta.env.VITE_ARCH_MODE !== 'mcp') {
      throw new Error('MCP mode only');
    }
    await mcpSendMessage(text);
  },
  openLocalFile: async (absFilePath: string): Promise<boolean> => {
    if (import.meta.env.VITE_ARCH_MODE !== 'mcp') return false;
    return mcpOpenLocalFileInAuxPane(absFilePath);
  },
};

export async function copyText(text: string): Promise<void> {
  if (window.__APP_BRIDGE__) {
    await window.__APP_BRIDGE__.invoke('clipboard_write', { text });
    return;
  }
  await navigator.clipboard.writeText(text);
}

/** 统一打开外部 http(s) 链接：MCP App 走宿主 `openLink`，桌面端经受控 IPC，Web/WASM 在新标签打开。 */
export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  if (hasMcpHost()) {
    const handled = await mcpOpenExternalUrl(trimmed);
    if (handled) return;
  }
  if (window.__APP_BRIDGE__) {
    await window.__APP_BRIDGE__.invoke('open_external', { url: trimmed });
    return;
  }
  window.open(trimmed, '_blank', 'noopener,noreferrer');
}

export async function downloadText(
  filename: string,
  text: string,
  mime = 'text/markdown;charset=utf-8'
): Promise<void> {
  if (window.__APP_BRIDGE__) {
    await window.__APP_BRIDGE__.invoke('save_text', { filename, text });
    return;
  }
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function downloadBase64File(
  filename: string,
  base64: string,
  mime = 'application/zip'
): Promise<boolean> {
  if (window.__APP_BRIDGE__) {
    const res = await window.__APP_BRIDGE__.invoke('save_bytes', { filename, base64 });
    if (res.status >= 400) {
      const errMsg = (res.data as { error?: string })?.error || `IPC error ${res.status}`;
      throw new Error(errMsg);
    }
    return Boolean((res.data as { saved?: boolean })?.saved);
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}

export function subscribeWorkspaceEvents(onUpdate: () => void): () => void {
  if (import.meta.env.VITE_ARCH_MODE === 'mcp') {
    // MCP App 沙盒默认 CSP 禁用 EventSource：在面板重新获得焦点/可见时做节流刷新
    let lastTrigger = 0;
    const trigger = () => {
      const now = Date.now();
      if (now - lastTrigger < 1500) return;
      lastTrigger = now;
      onUpdate();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') trigger();
    };
    window.addEventListener('focus', trigger);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', trigger);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }
  if (import.meta.env.VITE_ARCH_MODE === 'standalone') {
    let active = true;
    let unsub: (() => void) | null = null;
    void loadLocalRuntime().then((rt) => {
      if (!active) return;
      unsub = rt.subscribeLocalWorkspaceEvents(onUpdate);
    });
    return () => {
      active = false;
      unsub?.();
    };
  }
  if (window.__APP_BRIDGE__) {
    return window.__APP_BRIDGE__.on('workspace_updated', onUpdate);
  }
  const es = new EventSource('./api/events');
  es.addEventListener('workspace_updated', onUpdate);
  return () => es.close();
}
