import type {
  CommentEntry,
  CommentTarget,
  CommentsStore,
  DecisionValue,
  DiscoveredWorkspace,
  FsListResponse,
  RecentWorkspace,
  ServerCapabilities,
  WorkspaceBundle,
  WorkspaceIr,
  WorkspaceState,
} from '../types/arch';
import { enforceConfirmedDecisions, evalCondition } from './eval';
import { translate } from './i18n';
import {
  SHOWCASE_FILES,
  SHOWCASE_WORKSPACE_NAME,
  SHOWCASE_WORKSPACE_PATH,
} from './showcaseBundle';

interface ArchWasmModule {
  default: () => Promise<unknown>;
  compile_workspace_json: (workspace_name: string, files_json: string) => string;
  export_markdown_json: (ir_json: string, state_json: string, comments_json: string) => string;
  export_zip_json: (
    ir_json: string,
    state_json: string,
    comments_json: string,
    opts_json: string
  ) => string;
  scaffold_starter_files_json: (title: string) => string;
}

interface FsaWritableFileStream {
  write: (data: string) => Promise<void>;
  close: () => Promise<void>;
}

interface FsaFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<FsaWritableFileStream>;
}

interface FsaDirectoryHandle {
  kind: 'directory';
  name: string;
  entries: () => AsyncIterable<[string, FsaFileHandle | FsaDirectoryHandle]>;
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<FsaDirectoryHandle>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FsaFileHandle>;
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<string>;
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<string>;
}

interface WindowWithFsa extends Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
  }) => Promise<FsaDirectoryHandle>;
}

interface DataTransferItemWithFsaHandle extends DataTransferItem {
  getAsFileSystemHandle?: () => Promise<FsaFileHandle | FsaDirectoryHandle | null>;
}

interface WebkitEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
}

interface WebkitFileEntry extends WebkitEntry {
  isFile: true;
  file: (success: (f: File) => void, error?: (err: unknown) => void) => void;
}

interface WebkitDirectoryReader {
  readEntries: (
    success: (entries: WebkitEntry[]) => void,
    error?: (err: unknown) => void
  ) => void;
}

interface WebkitDirectoryEntry extends WebkitEntry {
  isDirectory: true;
  createReader: () => WebkitDirectoryReader;
}

export type StandaloneSourceMode = 'builtin' | 'fsa-rw' | 'fsa-ro' | 'files-ro';

export interface StandaloneSourceInfo {
  mode: StandaloneSourceMode;
  workspaceKey: string;
  name: string;
  writable: boolean;
}

interface ActiveWorkspaceSession {
  mode: StandaloneSourceMode;
  workspaceKey: string;
  name: string;
  writable: boolean;
  handle: FsaDirectoryHandle | null;
  files: [string, string][];
  mtimes: Map<string, number>;
  sidecarMtimes: { state: number; comments: number };
  bundle: WorkspaceBundle;
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'target',
  '.arch',
  'dist',
  'build',
  '.next',
  '.turbo',
]);
const MAX_SCAN_DEPTH = 3;
const POLL_INTERVAL_MS = 1500;

const LEGACY_IDB_NAME = 'arch-standalone-store';
const LEGACY_LS_PREFIXES = ['arch.standalone.kv.v1:', 'arch.tempLayout.v1:'];

let wasmModulePromise: Promise<ArchWasmModule> | null = null;
let activeSession: ActiveWorkspaceSession | null = null;
let isInternalWrite = false;
let legacyStoragePurged = false;
const listeners = new Set<() => void>();
let pollTimer: number | null = null;
let pollInFlight = false;

/** 静默清除历史版本遗留在浏览器内的工作区 IndexedDB / localStorage 缓存，做到零业务留痕。 */
function purgeLegacyStandaloneStorage(): void {
  if (legacyStoragePurged || typeof window === 'undefined') return;
  legacyStoragePurged = true;
  try {
    if (typeof indexedDB !== 'undefined') {
      indexedDB.deleteDatabase(LEGACY_IDB_NAME);
    }
  } catch {
    // 忽略无痕模式或受限环境异常
  }
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && LEGACY_LS_PREFIXES.some((prefix) => k.startsWith(prefix))) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // 忽略无痕模式或受限环境异常
  }
}

export function hasFileSystemAccess(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as WindowWithFsa).showDirectoryPicker === 'function'
  );
}

export function getStandaloneSourceInfo(): StandaloneSourceInfo | null {
  if (!activeSession) return null;
  return {
    mode: activeSession.mode,
    workspaceKey: activeSession.workspaceKey,
    name: activeSession.name,
    writable: activeSession.writable,
  };
}

async function ensureWasm(): Promise<ArchWasmModule> {
  purgeLegacyStandaloneStorage();
  if (!wasmModulePromise) {
    wasmModulePromise = (async () => {
      const mod = (await import('../wasm-pkg/arch_wasm')) as unknown as ArchWasmModule;
      await mod.default();
      return mod;
    })().catch((err) => {
      wasmModulePromise = null;
      throw err;
    });
  }
  return wasmModulePromise;
}

function defaultStateForIr(ir: WorkspaceIr): WorkspaceState {
  const decisions: Record<string, DecisionValue> = {};
  for (const dec of ir.decisions) {
    if (dec.defaultValue !== undefined && dec.defaultValue !== null) {
      decisions[dec.id] = dec.defaultValue;
    } else if (dec.kind === 'bool') {
      decisions[dec.id] = false;
    } else if (dec.options.length > 0) {
      decisions[dec.id] = dec.options[0].id;
    }
  }
  return {
    schemaVersion: 1,
    decisions,
    activePreset: null,
    renderMode: 'ghost',
    activeView: ir.views[0]?.id ?? null,
    activeLayoutId: null,
    savedLayouts: [],
  };
}

function normalizeStateForIr(ir: WorkspaceIr, raw: Partial<WorkspaceState> | null): WorkspaceState {
  const base = defaultStateForIr(ir);
  const mergedDecisions: Record<string, DecisionValue> = {
    ...base.decisions,
    ...(raw?.decisions ?? {}),
  };

  for (const dec of ir.decisions) {
    const defVal = base.decisions[dec.id];
    if (defVal === undefined) continue;
    const curVal = mergedDecisions[dec.id];
    const isInvalidEnum =
      dec.kind === 'enum' &&
      (typeof curVal !== 'string' || !dec.options.some((o) => o.id === curVal));
    if (dec.status === 'confirmed' || isInvalidEnum || curVal === undefined) {
      mergedDecisions[dec.id] = defVal;
    }
  }

  return {
    schemaVersion: raw?.schemaVersion ?? 1,
    decisions: enforceConfirmedDecisions(ir, mergedDecisions),
    activePreset: raw?.activePreset ?? null,
    renderMode: raw?.renderMode === 'clean' ? 'clean' : 'ghost',
    activeView: raw?.activeView ?? ir.views[0]?.id ?? null,
    activeLayoutId: raw?.activeLayoutId ?? null,
    savedLayouts: Array.isArray(raw?.savedLayouts) ? raw.savedLayouts : [],
  };
}

function normalizeCommentTarget(raw: unknown): CommentTarget {
  const t = (raw ?? {}) as Record<string, unknown>;
  if (t.kind === 'table_row') {
    return {
      kind: 'table_row',
      table: String(t.table ?? ''),
      rowId: String(t.rowId ?? t.row_id ?? ''),
    };
  }
  if (t.kind === 'doc_block') {
    return {
      kind: 'doc_block',
      doc: String(t.doc ?? ''),
      blockId: String(t.blockId ?? t.block_id ?? ''),
    };
  }
  if (t.kind === 'edge') {
    const idx = t.edgeIndex ?? t.edge_index;
    return {
      kind: 'edge',
      diagram: String(t.diagram ?? ''),
      from: String(t.from ?? ''),
      to: String(t.to ?? ''),
      edgeIndex: typeof idx === 'number' ? idx : 0,
    };
  }
  if (t.kind === 'canvas') {
    const nearby = t.nearbyNodes ?? t.nearby_nodes;
    return {
      kind: 'canvas',
      diagram: String(t.diagram ?? ''),
      group: typeof t.group === 'string' ? t.group : null,
      x: typeof t.x === 'number' ? t.x : 0,
      y: typeof t.y === 'number' ? t.y : 0,
      nearbyNodes: Array.isArray(nearby) ? nearby.map(String) : [],
    };
  }
  return raw as CommentTarget;
}

function normalizeComments(raw: Partial<CommentsStore> | null): CommentsStore {
  return {
    schemaVersion: raw?.schemaVersion ?? 1,
    comments: Array.isArray(raw?.comments)
      ? raw.comments.map((c) => ({
          ...c,
          target: normalizeCommentTarget(c.target),
        }))
      : [],
  };
}

function computeAllViewMetrics(
  ir: WorkspaceIr,
  decisions: Record<string, DecisionValue>
): Record<string, { label: string; value: number }[]> {
  const out: Record<string, { label: string; value: number }[]> = {};
  for (const view of ir.views) {
    out[view.id] = view.metrics.map((m) => {
      let value = 0;
      if (m.target === 'decisions') {
        value = ir.decisions.filter((d) => {
          if (m.filterField === 'status' && m.filterValue) {
            return d.status === m.filterValue;
          }
          return true;
        }).length;
      } else if (m.target === 'active_nodes') {
        const g =
          (m.diagramId ? ir.graphs.find((x) => x.id === m.diagramId) : undefined) ?? ir.graphs[0];
        if (g) {
          value = g.nodes
            .filter((n) => evalCondition(n.when, decisions))
            .filter((n) => {
              if (m.filterField === 'badge' && m.filterValue) {
                return n.badges.includes(m.filterValue);
              }
              return true;
            }).length;
        }
      } else if (m.target === 'active_rows') {
        const t =
          (m.diagramId ? ir.tables.find((x) => x.id === m.diagramId) : undefined) ?? ir.tables[0];
        if (t) {
          value = t.rows.filter((r) => evalCondition(r.when, decisions)).length;
        }
      }
      return { label: m.label, value };
    });
  }
  return out;
}

function parseWasmJson<T>(raw: string): T {
  const parsed = JSON.parse(raw) as T & { error?: string };
  if (
    parsed &&
    typeof parsed === 'object' &&
    'error' in parsed &&
    typeof parsed.error === 'string' &&
    Object.keys(parsed).length === 1
  ) {
    throw new Error(parsed.error);
  }
  return parsed;
}

async function compileFiles(workspaceName: string, files: readonly [string, string][]): Promise<WorkspaceIr> {
  const wasm = await ensureWasm();
  const sorted = [...files].sort((a, b) => a[0].localeCompare(b[0]));
  const raw = wasm.compile_workspace_json(workspaceName, JSON.stringify(sorted));
  return parseWasmJson<WorkspaceIr>(raw);
}

async function scanFsaDirectory(
  dirHandle: FsaDirectoryHandle,
  prefix = '',
  depth = 0
): Promise<{ files: [string, string][]; mtimes: Map<string, number> }> {
  const files: [string, string][] = [];
  const mtimes = new Map<string, number>();

  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind === 'directory') {
      if (depth >= MAX_SCAN_DEPTH) continue;
      if (IGNORED_DIRS.has(name) || name.startsWith('.')) continue;
      const subPrefix = prefix ? `${prefix}/${name}` : name;
      const sub = await scanFsaDirectory(handle, subPrefix, depth + 1);
      files.push(...sub.files);
      for (const [k, v] of sub.mtimes) mtimes.set(k, v);
    } else if (handle.kind === 'file' && name.endsWith('.arch')) {
      const relPath = prefix ? `${prefix}/${name}` : name;
      const file = await handle.getFile();
      const text = await file.text();
      files.push([relPath, text]);
      mtimes.set(relPath, file.lastModified);
    }
  }

  files.sort((a, b) => a[0].localeCompare(b[0]));
  return { files, mtimes };
}

async function scanFsaMtimesOnly(
  dirHandle: FsaDirectoryHandle,
  prefix = '',
  depth = 0
): Promise<Map<string, number>> {
  const mtimes = new Map<string, number>();
  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind === 'directory') {
      if (depth >= MAX_SCAN_DEPTH) continue;
      if (IGNORED_DIRS.has(name) || name.startsWith('.')) continue;
      const subPrefix = prefix ? `${prefix}/${name}` : name;
      const sub = await scanFsaMtimesOnly(handle, subPrefix, depth + 1);
      for (const [k, v] of sub) mtimes.set(k, v);
    } else if (handle.kind === 'file' && name.endsWith('.arch')) {
      const relPath = prefix ? `${prefix}/${name}` : name;
      const file = await handle.getFile();
      mtimes.set(relPath, file.lastModified);
    }
  }
  return mtimes;
}

async function readFsaSidecar<T>(
  dirHandle: FsaDirectoryHandle,
  filename: string
): Promise<{ data: T | null; mtime: number }> {
  try {
    const archDir = await dirHandle.getDirectoryHandle('.arch', { create: false });
    const fileHandle = await archDir.getFileHandle(filename, { create: false });
    const file = await fileHandle.getFile();
    const text = await file.text();
    return { data: JSON.parse(text) as T, mtime: file.lastModified };
  } catch {
    return { data: null, mtime: 0 };
  }
}

async function getFsaSidecarMtime(
  dirHandle: FsaDirectoryHandle,
  filename: string
): Promise<number> {
  try {
    const archDir = await dirHandle.getDirectoryHandle('.arch', { create: false });
    const fileHandle = await archDir.getFileHandle(filename, { create: false });
    const file = await fileHandle.getFile();
    return file.lastModified;
  } catch {
    return 0;
  }
}

async function writeFsaSidecar(
  dirHandle: FsaDirectoryHandle,
  filename: string,
  data: unknown
): Promise<{ ok: boolean; mtime: number }> {
  try {
    isInternalWrite = true;
    const archDir = await dirHandle.getDirectoryHandle('.arch', { create: true });
    const fileHandle = await archDir.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(`${JSON.stringify(data, null, 2)}\n`);
    await writable.close();
    const file = await fileHandle.getFile();
    return { ok: true, mtime: file.lastModified };
  } catch {
    return { ok: false, mtime: 0 };
  } finally {
    isInternalWrite = false;
  }
}

async function writeNestedFsaFile(
  rootDir: FsaDirectoryHandle,
  relPath: string,
  content: string
): Promise<void> {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0) return;
  let dir = rootDir;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i], { create: true });
  }
  const fileHandle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

function emitUpdate(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  }
}

function mapsDiffer(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return true;
  for (const [k, v] of a) {
    if (b.get(k) !== v) return true;
  }
  return false;
}

async function checkForFsaChanges(): Promise<boolean> {
  if (
    pollInFlight ||
    isInternalWrite ||
    !activeSession ||
    !activeSession.handle ||
    (typeof document !== 'undefined' && document.visibilityState !== 'visible')
  ) {
    return false;
  }

  pollInFlight = true;
  try {
    const handle = activeSession.handle;
    const latestMtimes = await scanFsaMtimesOnly(handle);
    const stateMtime = await getFsaSidecarMtime(handle, 'state.json');
    const commentsMtime = await getFsaSidecarMtime(handle, 'comments.json');

    const changed =
      mapsDiffer(latestMtimes, activeSession.mtimes) ||
      stateMtime !== activeSession.sidecarMtimes.state ||
      commentsMtime !== activeSession.sidecarMtimes.comments;

    if (!changed) return false;

    const scanned = await scanFsaDirectory(handle);
    if (scanned.files.length === 0) return false;
    const ir = await compileFiles(handle.name, scanned.files);
    const stateRes = await readFsaSidecar<WorkspaceState>(handle, 'state.json');
    const commentsRes = await readFsaSidecar<CommentsStore>(handle, 'comments.json');
    const fallbackState = stateRes.data ?? activeSession.bundle.state;
    const fallbackComments = commentsRes.data ?? activeSession.bundle.comments;

    const state = normalizeStateForIr(ir, fallbackState);
    const comments = normalizeComments(fallbackComments);
    const metrics = computeAllViewMetrics(ir, state.decisions);

    activeSession = {
      ...activeSession,
      files: scanned.files,
      mtimes: scanned.mtimes,
      sidecarMtimes: { state: stateRes.mtime, comments: commentsRes.mtime },
      bundle: { ir, state, comments, metrics },
    };
    emitUpdate();
    return true;
  } catch {
    return false;
  } finally {
    pollInFlight = false;
  }
}

function ensurePolling(): void {
  if (typeof window === 'undefined') return;
  if (pollTimer !== null) return;
  pollTimer = window.setInterval(() => {
    void checkForFsaChanges();
  }, POLL_INTERVAL_MS);
}

function stopPollingIfUnused(): void {
  if (listeners.size === 0 && pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function openBuiltInShowcase(): Promise<WorkspaceBundle> {
  const ir = await compileFiles(SHOWCASE_WORKSPACE_NAME, SHOWCASE_FILES);
  const state = normalizeStateForIr(ir, null);
  const comments = normalizeComments(null);
  const metrics = computeAllViewMetrics(ir, state.decisions);
  const bundle: WorkspaceBundle = { ir, state, comments, metrics };

  activeSession = {
    mode: 'builtin',
    workspaceKey: SHOWCASE_WORKSPACE_PATH,
    name: SHOWCASE_WORKSPACE_NAME,
    writable: false,
    handle: null,
    files: [...SHOWCASE_FILES],
    mtimes: new Map(),
    sidecarMtimes: { state: 0, comments: 0 },
    bundle,
  };
  return bundle;
}

async function openFsaHandle(
  handle: FsaDirectoryHandle,
  writableHint: boolean
): Promise<WorkspaceBundle> {
  const scanned = await scanFsaDirectory(handle);
  if (scanned.files.length === 0) {
    throw new Error(translate('standalone.noArchFilesFound'));
  }
  const ir = await compileFiles(handle.name, scanned.files);
  const workspaceKey = `local://${handle.name}`;
  const stateRes = await readFsaSidecar<WorkspaceState>(handle, 'state.json');
  const commentsRes = await readFsaSidecar<CommentsStore>(handle, 'comments.json');

  const state = normalizeStateForIr(ir, stateRes.data);
  const comments = normalizeComments(commentsRes.data);
  const metrics = computeAllViewMetrics(ir, state.decisions);
  const bundle: WorkspaceBundle = { ir, state, comments, metrics };

  activeSession = {
    mode: writableHint ? 'fsa-rw' : 'fsa-ro',
    workspaceKey,
    name: handle.name,
    writable: writableHint,
    handle,
    files: scanned.files,
    mtimes: scanned.mtimes,
    sidecarMtimes: { state: stateRes.mtime, comments: commentsRes.mtime },
    bundle,
  };
  return bundle;
}

function parseOptionalJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function normalizeRelativeFilePath(rawPath: string): { relPath: string; depth: number; ignored: boolean } {
  const parts = rawPath.replace(/\\/g, '/').split('/').filter(Boolean);
  // Strip top-level folder segment when webkitRelativePath includes folder name
  const inner = parts.length > 1 ? parts.slice(1) : parts;
  const dirParts = inner.slice(0, -1);
  const ignored = dirParts.some((seg) => IGNORED_DIRS.has(seg) || seg.startsWith('.'));
  return {
    relPath: inner.join('/'),
    depth: dirParts.length,
    ignored,
  };
}

export async function openLocalFileList(
  fileList: FileList | File[],
  folderNameHint?: string
): Promise<WorkspaceBundle> {
  const arr = Array.from(fileList);
  let folderName = folderNameHint?.trim() || '';
  const files: [string, string][] = [];
  let diskState: Partial<WorkspaceState> | null = null;
  let diskComments: Partial<CommentsStore> | null = null;

  for (const file of arr) {
    const rawRel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (!folderName && rawRel.includes('/')) {
      folderName = rawRel.split('/')[0] || '';
    }
    const parts = rawRel.replace(/\\/g, '/').split('/').filter(Boolean);
    const inner = parts.length > 1 ? parts.slice(1) : parts;
    // 显式读取工作区根目录下 .arch/ sidecar（comments.json / state.json），不被隐藏目录过滤规则丢弃
    if (inner.length === 2 && inner[0] === '.arch') {
      if (inner[1] === 'comments.json') {
        diskComments = parseOptionalJson<Partial<CommentsStore>>(await file.text());
      } else if (inner[1] === 'state.json') {
        diskState = parseOptionalJson<Partial<WorkspaceState>>(await file.text());
      }
      continue;
    }
    if (!file.name.endsWith('.arch')) continue;
    const { relPath, depth, ignored } = normalizeRelativeFilePath(rawRel);
    if (ignored || depth > MAX_SCAN_DEPTH || !relPath) continue;
    const text = await file.text();
    files.push([relPath, text]);
  }

  if (files.length === 0) {
    throw new Error(translate('standalone.noArchFilesFound'));
  }

  const wsName = folderName || 'local-workspace';
  files.sort((a, b) => a[0].localeCompare(b[0]));
  const ir = await compileFiles(wsName, files);
  const workspaceKey = `local-ro://${wsName}`;
  const state = normalizeStateForIr(ir, diskState);
  const comments = normalizeComments(diskComments);
  const metrics = computeAllViewMetrics(ir, state.decisions);
  const bundle: WorkspaceBundle = { ir, state, comments, metrics };

  activeSession = {
    mode: 'files-ro',
    workspaceKey,
    name: wsName,
    writable: false,
    handle: null,
    files,
    mtimes: new Map(),
    sidecarMtimes: { state: 0, comments: 0 },
    bundle,
  };
  return bundle;
}

async function readAllDirectoryEntries(reader: WebkitDirectoryReader): Promise<WebkitEntry[]> {
  const results: WebkitEntry[] = [];
  while (true) {
    const batch = await new Promise<WebkitEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    results.push(...batch);
  }
  return results;
}

interface CollectedEntryBundle {
  files: [string, string][];
  diskState: Partial<WorkspaceState> | null;
  diskComments: Partial<CommentsStore> | null;
}

async function collectEntryFiles(
  entry: WebkitEntry,
  prefix: string,
  depth: number,
  out: CollectedEntryBundle,
  inSidecarDir = false
): Promise<void> {
  if (entry.isFile) {
    if (inSidecarDir) {
      if (entry.name !== 'comments.json' && entry.name !== 'state.json') return;
      const file = await new Promise<File>((resolve, reject) => {
        (entry as WebkitFileEntry).file(resolve, reject);
      });
      const text = await file.text();
      if (entry.name === 'comments.json') {
        out.diskComments = parseOptionalJson<Partial<CommentsStore>>(text);
      } else {
        out.diskState = parseOptionalJson<Partial<WorkspaceState>>(text);
      }
      return;
    }
    if (!entry.name.endsWith('.arch')) return;
    const file = await new Promise<File>((resolve, reject) => {
      (entry as WebkitFileEntry).file(resolve, reject);
    });
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    out.files.push([relPath, await file.text()]);
    return;
  }
  if (entry.isDirectory) {
    if (inSidecarDir) return;
    // 仅允许进入顶层 .arch 目录读取 comments.json 与 state.json
    if (depth === 1 && entry.name === '.arch') {
      const reader = (entry as WebkitDirectoryEntry).createReader();
      const children = await readAllDirectoryEntries(reader);
      for (const child of children) {
        await collectEntryFiles(child, prefix, depth + 1, out, true);
      }
      return;
    }
    if (depth > MAX_SCAN_DEPTH) return;
    if (depth > 0 && (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.'))) return;
    const reader = (entry as WebkitDirectoryEntry).createReader();
    const children = await readAllDirectoryEntries(reader);
    const nextPrefix = depth === 0 ? '' : prefix ? `${prefix}/${entry.name}` : entry.name;
    for (const child of children) {
      await collectEntryFiles(child, nextPrefix, depth + 1, out, false);
    }
  }
}

export interface CapturedDataTransfer {
  handlePromises: Promise<unknown>[];
  entries: unknown[];
  fallbackFiles: File[];
}

export interface DataTransferOpenResult {
  kind: 'workspace' | 'comments';
  bundle: WorkspaceBundle;
}

export async function openCapturedDataTransfer(
  captured: CapturedDataTransfer
): Promise<DataTransferOpenResult> {
  const { handlePromises, fallbackFiles } = captured;
  const entries = captured.entries as WebkitEntry[];

  // Chromium 拖放目录支持升级为原生 FileSystemDirectoryHandle，实现零弹窗且可实时写回 .arch/
  if (handlePromises.length > 0) {
    const resolved = (await Promise.all(handlePromises)) as (
      | FsaFileHandle
      | FsaDirectoryHandle
      | null
    )[];
    const dirHandle = resolved.find((h): h is FsaDirectoryHandle =>
      Boolean(h && h.kind === 'directory')
    );
    if (dirHandle) {
      let writable = false;
      if (typeof dirHandle.queryPermission === 'function') {
        const current = await dirHandle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
        if (current === 'granted') {
          writable = true;
        } else if (typeof dirHandle.requestPermission === 'function') {
          const granted = await dirHandle
            .requestPermission({ mode: 'readwrite' })
            .catch(() => 'denied');
          writable = granted === 'granted';
        }
      }
      return { kind: 'workspace', bundle: await openFsaHandle(dirHandle, writable) };
    }
    // 允许将单个 comments.json 直接拖入已打开的工作区原地载入评论
    const fileHandles = resolved.filter((h): h is FsaFileHandle => Boolean(h && h.kind === 'file'));
    if (
      activeSession &&
      fileHandles.length === 1 &&
      fileHandles[0].name.toLowerCase().endsWith('.json')
    ) {
      const file = await fileHandles[0].getFile();
      return { kind: 'comments', bundle: await importCommentsJson(await file.text()) };
    }
  }

  if (entries.length > 0) {
    // 非 Chromium 浏览器同样支持拖入单个 comments.json 原地载入评论
    if (
      activeSession &&
      entries.length === 1 &&
      entries[0].isFile &&
      entries[0].name.toLowerCase().endsWith('.json')
    ) {
      const file = await new Promise<File>((resolve, reject) => {
        (entries[0] as WebkitFileEntry).file(resolve, reject);
      });
      return { kind: 'comments', bundle: await importCommentsJson(await file.text()) };
    }
    const collected: CollectedEntryBundle = {
      files: [],
      diskState: null,
      diskComments: null,
    };
    let folderName = '';
    for (const entry of entries) {
      if (entry.isDirectory && !folderName) {
        folderName = entry.name;
      }
      await collectEntryFiles(entry, '', 0, collected);
    }
    if (collected.files.length === 0) {
      throw new Error(translate('standalone.noArchFilesFound'));
    }
    const wsName = folderName || 'dropped-workspace';
    collected.files.sort((a, b) => a[0].localeCompare(b[0]));
    const ir = await compileFiles(wsName, collected.files);
    const workspaceKey = `local-ro://${wsName}`;
    const state = normalizeStateForIr(ir, collected.diskState);
    const comments = normalizeComments(collected.diskComments);
    const metrics = computeAllViewMetrics(ir, state.decisions);
    const bundle: WorkspaceBundle = { ir, state, comments, metrics };

    activeSession = {
      mode: 'files-ro',
      workspaceKey,
      name: wsName,
      writable: false,
      handle: null,
      files: collected.files,
      mtimes: new Map(),
      sidecarMtimes: { state: 0, comments: 0 },
      bundle,
    };
    return { kind: 'workspace', bundle };
  }

  if (
    activeSession &&
    fallbackFiles.length === 1 &&
    fallbackFiles[0].name.toLowerCase().endsWith('.json')
  ) {
    return { kind: 'comments', bundle: await importCommentsJson(await fallbackFiles[0].text()) };
  }

  return { kind: 'workspace', bundle: await openLocalFileList(fallbackFiles) };
}

export async function openLocalDataTransfer(dt: DataTransfer): Promise<DataTransferOpenResult> {
  const items = Array.from(dt.items ?? []);
  const handlePromises = items
    .map((item) => {
      const fn = (item as DataTransferItemWithFsaHandle).getAsFileSystemHandle;
      return typeof fn === 'function' ? fn.call(item).catch(() => null) : null;
    })
    .filter((p): p is Promise<FsaFileHandle | FsaDirectoryHandle | null> => p !== null);
  const entries = items
    .map((item) => {
      const fn = (item as { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry;
      return typeof fn === 'function' ? fn.call(item) : null;
    })
    .filter((e): e is unknown => e !== null);
  const fallbackFiles = Array.from(dt.files ?? []);
  return openCapturedDataTransfer({ handlePromises, entries, fallbackFiles });
}

export async function importCommentsJson(rawText: string): Promise<WorkspaceBundle> {
  const parsed = parseOptionalJson<Partial<CommentsStore>>(rawText);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.comments)) {
    throw new Error(translate('toast.commentsJsonInvalid'));
  }
  const session = await ensureActiveSession();
  const nextComments = normalizeComments(parsed);
  await persistActiveComments(nextComments);
  session.bundle = { ...session.bundle, comments: nextComments };
  emitUpdate();
  return session.bundle;
}

export async function initLocalFolder(
  title: string
): Promise<WorkspaceBundle & { cancelled?: boolean }> {
  const picker = (window as WindowWithFsa).showDirectoryPicker;
  if (typeof picker !== 'function') {
    throw new Error(translate('standalone.fsaUnsupported'));
  }
  let dirHandle: FsaDirectoryHandle;
  try {
    dirHandle = await picker({ id: 'arch-init', mode: 'readwrite' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      const current = activeSession?.bundle ?? (await openBuiltInShowcase());
      return { ...current, cancelled: true };
    }
    throw err;
  }

  const wasm = await ensureWasm();
  const raw = wasm.scaffold_starter_files_json(title.trim() || dirHandle.name || 'New Arch Spec');
  const starterFiles = parseWasmJson<[string, string][]>(raw);

  isInternalWrite = true;
  try {
    for (const [relPath, content] of starterFiles) {
      await writeNestedFsaFile(dirHandle, relPath, content);
    }
  } finally {
    isInternalWrite = false;
  }

  return openFsaHandle(dirHandle, true);
}

export async function refreshLocalWorkspace(): Promise<boolean> {
  if (!activeSession || !activeSession.handle) return false;
  const handle = activeSession.handle;
  const scanned = await scanFsaDirectory(handle);
  if (scanned.files.length === 0) return false;
  const ir = await compileFiles(handle.name, scanned.files);
  const stateRes = await readFsaSidecar<WorkspaceState>(handle, 'state.json');
  const commentsRes = await readFsaSidecar<CommentsStore>(handle, 'comments.json');
  const fallbackState = stateRes.data ?? activeSession.bundle.state;
  const fallbackComments = commentsRes.data ?? activeSession.bundle.comments;
  const state = normalizeStateForIr(ir, fallbackState);
  const comments = normalizeComments(fallbackComments);
  const metrics = computeAllViewMetrics(ir, state.decisions);

  activeSession = {
    ...activeSession,
    files: scanned.files,
    mtimes: scanned.mtimes,
    sidecarMtimes: { state: stateRes.mtime, comments: commentsRes.mtime },
    bundle: { ir, state, comments, metrics },
  };
  emitUpdate();
  return true;
}

export function subscribeLocalWorkspaceEvents(onUpdate: () => void): () => void {
  listeners.add(onUpdate);
  ensurePolling();
  return () => {
    listeners.delete(onUpdate);
    stopPollingIfUnused();
  };
}

async function ensureActiveSession(): Promise<ActiveWorkspaceSession> {
  if (!activeSession) {
    await openBuiltInShowcase();
  }
  return activeSession!;
}

async function persistActiveState(state: WorkspaceState): Promise<void> {
  const session = await ensureActiveSession();
  if (session.handle && session.writable) {
    const res = await writeFsaSidecar(session.handle, 'state.json', state);
    if (res.ok) {
      session.sidecarMtimes.state = res.mtime;
    } else {
      session.writable = false;
      session.mode = 'fsa-ro';
    }
  }
}

async function persistActiveComments(comments: CommentsStore): Promise<void> {
  const session = await ensureActiveSession();
  if (session.handle && session.writable) {
    const res = await writeFsaSidecar(session.handle, 'comments.json', comments);
    if (res.ok) {
      session.sidecarMtimes.comments = res.mtime;
    } else {
      session.writable = false;
      session.mode = 'fsa-ro';
    }
  }
}

function generateCommentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `c_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `c_${Math.random().toString(36).slice(2, 10)}`;
}

export const standaloneApi = {
  async listWorkspaces(): Promise<{
    active: string | null;
    recent: RecentWorkspace[];
    capabilities?: ServerCapabilities;
  }> {
    const session = await ensureActiveSession();
    return {
      active: session.workspaceKey,
      recent: [],
      capabilities: {
        nativePicker: hasFileSystemAccess(),
        platform: 'browser',
        homeDir: null,
        quickRoots: [],
      },
    };
  },

  async discoverWorkspaces(): Promise<{ workspaces: DiscoveredWorkspace[] }> {
    const ir = await compileFiles(SHOWCASE_WORKSPACE_NAME, SHOWCASE_FILES);
    return {
      workspaces: [
        {
          path: SHOWCASE_WORKSPACE_PATH,
          displayPath: SHOWCASE_WORKSPACE_PATH,
          title: ir.meta.title,
          archFileCount: SHOWCASE_FILES.length,
        },
      ],
    };
  },

  async listDirectory(_path?: string): Promise<FsListResponse> {
    return {
      path: '',
      parent: null,
      canGoUp: false,
      hasArch: false,
      archFileCount: 0,
      workspaceTitle: null,
      quickRoots: [],
      entries: [],
    };
  },

  async openWorkspace(path: string): Promise<WorkspaceBundle> {
    if (path === SHOWCASE_WORKSPACE_PATH) {
      return openBuiltInShowcase();
    }
    throw new Error(translate('hub.pathNotFound'));
  },

  async removeRecentWorkspace(_path: string): Promise<{ ok: boolean; recent: RecentWorkspace[] }> {
    return { ok: true, recent: [] };
  },

  async pickWorkspace(): Promise<
    WorkspaceBundle & { cancelled?: boolean; unsupported?: boolean; reason?: string }
  > {
    const picker = (window as WindowWithFsa).showDirectoryPicker;
    if (typeof picker !== 'function') {
      const current = (await ensureActiveSession()).bundle;
      return { ...current, unsupported: true, reason: 'showDirectoryPicker_unavailable' };
    }
    let dirHandle: FsaDirectoryHandle;
    let writable = true;
    try {
      dirHandle = await picker({ id: 'arch-workspace', mode: 'readwrite' });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        const current = (await ensureActiveSession()).bundle;
        return { ...current, cancelled: true };
      }
      // Retry read-only if readwrite permission was declined
      try {
        dirHandle = await picker({ id: 'arch-workspace', mode: 'read' });
        writable = false;
      } catch (err2) {
        if (err2 instanceof DOMException && err2.name === 'AbortError') {
          const current = (await ensureActiveSession()).bundle;
          return { ...current, cancelled: true };
        }
        throw err2;
      }
    }
    return openFsaHandle(dirHandle, writable);
  },

  async initWorkspace(_path: string, title: string): Promise<WorkspaceBundle> {
    return initLocalFolder(title);
  },

  async getCurrent(): Promise<WorkspaceBundle> {
    const session = await ensureActiveSession();
    return session.bundle;
  },

  async saveState(nextState: WorkspaceState): Promise<WorkspaceBundle> {
    const session = await ensureActiveSession();
    const normalized = normalizeStateForIr(session.bundle.ir, nextState);
    const metrics = computeAllViewMetrics(session.bundle.ir, normalized.decisions);
    await persistActiveState(normalized);
    session.bundle = {
      ...session.bundle,
      state: normalized,
      metrics,
    };
    return session.bundle;
  },

  async addComment(
    target: CommentTarget,
    body: string,
    activeDecisions: Record<string, DecisionValue>
  ): Promise<CommentEntry> {
    const session = await ensureActiveSession();
    const entry: CommentEntry = {
      id: generateCommentId(),
      status: 'open',
      createdAt: new Date().toISOString(),
      author: null,
      activeDecisions,
      target,
      body,
      resolution: null,
    };
    const nextStore: CommentsStore = {
      schemaVersion: session.bundle.comments.schemaVersion || 1,
      comments: [...session.bundle.comments.comments, entry],
    };
    await persistActiveComments(nextStore);
    session.bundle = { ...session.bundle, comments: nextStore };
    return entry;
  },

  async updateComment(
    id: string,
    patch: { status?: string; body?: string; resolutionNote?: string }
  ): Promise<CommentEntry> {
    const session = await ensureActiveSession();
    let updated: CommentEntry | null = null;
    const nextComments = session.bundle.comments.comments.map((c) => {
      if (c.id !== id) return c;
      const next: CommentEntry = { ...c };
      if (patch.body !== undefined) {
        next.body = patch.body;
      }
      if (patch.status !== undefined) {
        if (patch.status === 'resolved') {
          next.status = 'resolved';
          next.resolution = {
            resolvedAt: new Date().toISOString(),
            note: patch.resolutionNote ?? null,
          };
        } else {
          next.status = 'open';
          next.resolution = null;
        }
      }
      updated = next;
      return next;
    });
    if (!updated) {
      throw new Error(`Comment not found: ${id}`);
    }
    const nextStore: CommentsStore = {
      schemaVersion: session.bundle.comments.schemaVersion || 1,
      comments: nextComments,
    };
    await persistActiveComments(nextStore);
    session.bundle = { ...session.bundle, comments: nextStore };
    return updated;
  },

  async deleteComment(id: string): Promise<{ deleted: boolean }> {
    const session = await ensureActiveSession();
    const before = session.bundle.comments.comments.length;
    const nextComments = session.bundle.comments.comments.filter((c) => c.id !== id);
    const deleted = nextComments.length !== before;
    if (deleted) {
      const nextStore: CommentsStore = {
        schemaVersion: session.bundle.comments.schemaVersion || 1,
        comments: nextComments,
      };
      await persistActiveComments(nextStore);
      session.bundle = { ...session.bundle, comments: nextStore };
    }
    return { deleted };
  },

  async readSourceFile(path: string): Promise<{ path: string; content: string }> {
    const session = await ensureActiveSession();
    const found = session.files.find(([rel]) => rel === path);
    if (!found) {
      throw new Error(`File not found: ${path}`);
    }
    return { path: found[0], content: found[1] };
  },

  async exportMarkdown(): Promise<{ filename: string; markdown: string }> {
    const session = await ensureActiveSession();
    const wasm = await ensureWasm();
    const raw = wasm.export_markdown_json(
      JSON.stringify(session.bundle.ir),
      JSON.stringify(session.bundle.state),
      JSON.stringify(session.bundle.comments)
    );
    return parseWasmJson<{ filename: string; markdown: string }>(raw);
  },

  async exportProjectZip(opts?: { includeSvg?: boolean; preset?: string | null }): Promise<{
    filename: string;
    base64: string;
    docCount: number;
    svgCount: number;
    totalFiles: number;
    fallbackDiagrams: string[];
  }> {
    const session = await ensureActiveSession();
    const wasm = await ensureWasm();
    const optsPayload = {
      includeSvg: opts?.includeSvg ?? true,
      ...(opts?.preset ? { preset: opts.preset } : {}),
    };
    const raw = wasm.export_zip_json(
      JSON.stringify(session.bundle.ir),
      JSON.stringify(session.bundle.state),
      JSON.stringify(session.bundle.comments),
      JSON.stringify(optsPayload)
    );
    return parseWasmJson<{
      filename: string;
      base64: string;
      docCount: number;
      svgCount: number;
      totalFiles: number;
      fallbackDiagrams: string[];
    }>(raw);
  },
};
