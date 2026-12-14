import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Menu } from '@base-ui/react/menu';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  ArrowLeft,
  ArrowSquareOut,
  ArrowsClockwise,
  BookmarkSimple,
  Browsers,
  CaretDown,
  CaretRight,
  ChatCircleDots,
  Check,
  CheckCircle,
  CircleNotch,
  Compass,
  Copy,
  Database,
  DotsThree,
  DownloadSimple,
  FileArchive,
  FileCode,
  FileText,
  FloppyDisk,
  FlowArrow,
  FolderOpen,
  FolderPlus,
  Graph,
  Info,
  Kanban,
  Layout,
  Monitor,
  Moon,
  PaperPlaneTilt,
  PencilSimple,
  Plus,
  Robot,
  ShieldCheck,
  SidebarSimple,
  SignOut,
  SlidersHorizontal,
  Sparkle,
  Sun,
  Table as TableIcon,
  TerminalWindow,
  Timer,
  Translate,
  Trash,
  TreeStructure,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {
  CommentTarget,
  DecisionValue,
  DiscoveredWorkspace,
  FocusRequest,
  PresetDef,
  RecentWorkspace,
  RefTarget,
  SavedWorkbenchLayout,
  ServerCapabilities,
  TableRefFilter,
  ViewIr,
  WorkspaceBundle,
  WorkspaceState,
} from './types/arch';
import {
  archApi,
  copyText,
  downloadBase64File,
  downloadText,
  isMcpMode,
  isStandaloneMode,
  mcpHelpers,
  openExternalUrl,
  standaloneHelpers,
  subscribeWorkspaceEvents,
  type McpHostCapabilities,
  type McpLaunchPayload,
  type StandaloneSourceInfo,
} from './lib/api';
import {
  ARCH_SKILL_FILENAME,
  ARCH_SKILL_INSTALL_CMD,
  ARCH_SKILL_ZIP_FILENAME,
  buildAgentHandoffPrompt,
  buildArchSkillZipBase64,
  collectOpenBoardIssues,
  getArchSkillMarkdown,
} from './lib/agentSkill';
import { enforceConfirmedDecisions, evalCondition, findDocBlock, findUiElement } from './lib/eval';
import {
  buildDrilldownParentMap,
  deriveStaticBreadcrumbTrail,
  resolveDiagramMeta,
  type DrilldownStep,
} from './lib/drilldown';
import { useI18n } from './lib/i18n';
import { formatShortcut, isMacPlatform, resolveShortcutKeys, type ShortcutSpec } from './lib/shortcuts';
import { useTheme } from './lib/theme';
import {
  CommandPaletteTriggerButton,
  ShortcutKeys,
  ShortcutProvider,
  ShortcutsTriggerButton,
  useCommandItems,
  useShortcutContextOptional,
  useShortcutKeys,
  useShortcuts,
  type CommandItem,
} from './components/ShortcutProvider';
import { GraphCanvas } from './components/GraphCanvas';
import { ErCanvas } from './components/ErCanvas';
import { BoardView } from './components/BoardView';
import { UiCanvas } from './components/UiCanvas';
import { DocView, SequenceView, TableView, TimelineView } from './components/RichDiagrams';
import { StudioSidebar } from './components/StudioSidebar';
import { CommentsDrawer, InspectorDrawer } from './components/InspectorDrawer';
import { ServerFolderBrowserDialog } from './components/ServerFolderBrowserDialog';
import {
  activateTabInTree,
  buildTreeFromView,
  closeOtherTabsInPane,
  closePaneInTree,
  closeTabInTree,
  closeTabsToRightInPane,
  collectAllLeaves,
  createSinglePaneTree,
  findPaneById,
  makeTab,
  moveOrSplitTabInTree,
  openTabInRightSplit,
  openTabInTree,
  sanitizeSplitTree,
  SplitWorkbench,
  updateSplitRatio,
  type DropZone,
  type SplitNode,
  type WorkbenchItemKind,
  type WorkbenchTab,
} from './components/SplitWorkbench';

const TEMP_LAYOUT_STORAGE_PREFIX = 'arch.tempLayout.v1:';

interface StoredTempLayout {
  version: 1;
  tree: SplitNode;
  activePaneId: string | null;
  activeLayoutId: string | null;
  updatedAt: string;
}

function resolveWorkspaceLayoutKey(
  workspacePath: string | null | undefined,
  b: WorkspaceBundle
): string {
  const trimmed = workspacePath?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : `title:${b.ir.meta.title}`;
}

/** 从浏览器 localStorage 读取当前工作区上次临时布局，并按最新 IR 清洗失效页签。 */
function loadTempLayoutForBundle(
  b: WorkspaceBundle,
  workspaceKey: string | null
): {
  tree: SplitNode;
  activePaneId: string | null;
  layoutId: string | null;
} | null {
  if (isStandaloneMode() || isMcpMode() || typeof window === 'undefined' || !workspaceKey) return null;
  try {
    const raw = window.localStorage.getItem(`${TEMP_LAYOUT_STORAGE_PREFIX}${workspaceKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTempLayout>;
    if (!parsed || parsed.version !== 1 || !parsed.tree) return null;
    const sanitized = sanitizeSplitTree(parsed.tree, b.ir);
    if (!sanitized) return null;
    const paneId =
      (parsed.activePaneId && findPaneById(sanitized, parsed.activePaneId)?.id) ??
      collectAllLeaves(sanitized)[0]?.id ??
      null;
    let layoutId: string | null = null;
    if (typeof parsed.activeLayoutId === 'string') {
      if (parsed.activeLayoutId.startsWith('dsl:')) {
        const viewId = parsed.activeLayoutId.slice(4);
        if (b.ir.views.some((v) => v.id === viewId)) layoutId = parsed.activeLayoutId;
      } else if ((b.state.savedLayouts ?? []).some((l) => l.id === parsed.activeLayoutId)) {
        layoutId = parsed.activeLayoutId;
      }
    }
    return { tree: sanitized, activePaneId: paneId, layoutId };
  } catch {
    return null;
  }
}

/** 将当前分屏工作台状态持久化为临时布局，刷新后自动恢复且不污染 .arch/state.json。 */
function saveTempLayout(
  workspaceKey: string | null,
  tree: SplitNode | null,
  activePaneId: string | null,
  activeLayoutId: string | null
): void {
  if (isStandaloneMode() || isMcpMode() || typeof window === 'undefined' || !workspaceKey || !tree) return;
  try {
    const payload: StoredTempLayout = {
      version: 1,
      tree,
      activePaneId,
      activeLayoutId,
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(
      `${TEMP_LAYOUT_STORAGE_PREFIX}${workspaceKey}`,
      JSON.stringify(payload)
    );
  } catch {
    // 忽略无痕模式或配额受限导致的存储异常
  }
}

function initialWorkbenchForBundle(
  b: WorkspaceBundle,
  workspaceKey: string | null = null
): {
  tree: SplitNode | null;
  activePaneId: string | null;
  layoutId: string | null;
} {
  const restored = loadTempLayoutForBundle(b, workspaceKey);
  if (restored) {
    return restored;
  }
  const saved = b.state.savedLayouts ?? [];
  if (b.state.activeLayoutId) {
    const matched = saved.find((l) => l.id === b.state.activeLayoutId);
    if (matched) {
      const sanitized = sanitizeSplitTree(matched.tree, b.ir);
      if (sanitized) {
        const paneId =
          (matched.activePaneId && findPaneById(sanitized, matched.activePaneId)?.id) ??
          collectAllLeaves(sanitized)[0]?.id ??
          null;
        return { tree: sanitized, activePaneId: paneId, layoutId: matched.id };
      }
    }
  }
  if (b.ir.views.length > 0) {
    const v = b.ir.views[0];
    const res = buildTreeFromView(v);
    return { ...res, layoutId: `dsl:${v.id}` };
  }
  if (b.ir.graphs.length > 0) {
    const t = makeTab('graph', b.ir.graphs[0].id);
    const leaf = createSinglePaneTree([t], t.id);
    return { tree: leaf, activePaneId: leaf.id, layoutId: null };
  }
  if (b.ir.tables.length > 0) {
    const t = makeTab('table', b.ir.tables[0].id);
    const leaf = createSinglePaneTree([t], t.id);
    return { tree: leaf, activePaneId: leaf.id, layoutId: null };
  }
  if (b.ir.docs.length > 0) {
    const t = makeTab('doc', b.ir.docs[0].id);
    const leaf = createSinglePaneTree([t], t.id);
    return { tree: leaf, activePaneId: leaf.id, layoutId: null };
  }
  if ((b.ir.uis ?? []).length > 0) {
    const t = makeTab('ui', b.ir.uis![0].id);
    const leaf = createSinglePaneTree([t], t.id);
    return { tree: leaf, activePaneId: leaf.id, layoutId: null };
  }
  return { tree: null, activePaneId: null, layoutId: null };
}

export function App() {
  const { t } = useI18n();
  const isMac = isMacPlatform();
  return (
    <ShortcutProvider
      enableCommandPalette
      helpGroupTitle={t('shortcuts.groupGeneral')}
      helpItemLabel={t('shortcuts.openHelp')}
      helpItemDescription={isMac ? t('shortcuts.openHelpDescMac') : t('shortcuts.openHelpDescOther')}
      paletteGroupTitle={t('shortcuts.groupGeneral')}
      paletteItemLabel={t('shortcuts.openCommandPalette')}
      paletteItemDescription={
        isMac ? t('shortcuts.openCommandPaletteDescMac') : t('shortcuts.openCommandPaletteDescOther')
      }
      modalProps={{
        title: t('shortcuts.modalTitle'),
        description: t('shortcuts.modalDesc'),
        emptyText: t('shortcuts.empty'),
        orText: t('shortcuts.or'),
        closeLabel: t('common.close'),
      }}
      commandPaletteProps={{
        title: t('palette.title'),
        placeholder: t('palette.placeholder'),
        emptyText: t('palette.empty'),
        defaultGroupTitle: t('palette.groupActions'),
        closeLabel: t('common.close'),
        clearLabel: t('common.clear'),
        footerHints: {
          navigate: t('palette.hintNavigate'),
          select: t('palette.hintSelect'),
          close: t('palette.hintClose'),
        },
      }}
    >
      <ArchStudioApp />
    </ShortcutProvider>
  );
}

function ArchStudioApp() {
  const { locale, toggleLocale, t } = useI18n();
  const isMac = isMacPlatform();
  const shortcutHelpKey = formatShortcut({ key: '/', mod: true }, isMac).join(isMac ? '' : '+');
  const shortcutPaletteKey = formatShortcut({ key: 'k', mod: true }, isMac).join(isMac ? '' : '+');
  const { preference: themePref, resolvedTheme, setPreference: setThemePref, setWorkspaceDefaultTheme } =
    useTheme();
  const standalone = isStandaloneMode();
  const mcp = isMcpMode();
  const hasFsa = standalone && standaloneHelpers.hasFileSystemAccess();
  const [bundle, setBundle] = useState<WorkspaceBundle | null>(null);
  const [mcpCaps, setMcpCaps] = useState<McpHostCapabilities>(() => mcpHelpers.getCapabilities());
  const [mcpStudioUrl, setMcpStudioUrl] = useState<string | null>(() => mcpHelpers.getStudioUrl());
  const [refreshingMcp, setRefreshingMcp] = useState(false);
  const [sendingMcpHandoff, setSendingMcpHandoff] = useState(false);
  const mcpLaunchReceivedRef = useRef(false);

  useEffect(() => {
    setWorkspaceDefaultTheme(bundle?.ir.meta.theme ?? null);
  }, [bundle?.ir.meta.theme, setWorkspaceDefaultTheme]);
  const [recent, setRecent] = useState<RecentWorkspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(false);
  const [exportingZip, setExportingZip] = useState(false);
  const [refreshingLocal, setRefreshingLocal] = useState(false);
  const [standaloneSource, setStandaloneSource] = useState<StandaloneSourceInfo | null>(null);
  const [hasUnsavedReadonlyComments, setHasUnsavedReadonlyComments] = useState(false);
  const [standaloneInitDialog, setStandaloneInitDialog] = useState(false);
  const [standaloneInitTitle, setStandaloneInitTitle] = useState('');
  const [dragOverWindow, setDragOverWindow] = useState(false);
  const dragDepthRef = useRef(0);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  // 回调 ref 确保 loading 骨架屏切换后挂载的 <input> 必然带有目录选择属性
  const bindFolderInput = useCallback((el: HTMLInputElement | null) => {
    folderInputRef.current = el;
    if (!el) return;
    el.setAttribute('webkitdirectory', '');
    el.setAttribute('directory', '');
  }, []);

  // IDE Split Workbench state
  const [splitTree, setSplitTree] = useState<SplitNode | null>(null);
  const [activePaneId, setActivePaneId] = useState<string | null>(null);
  const [activeLayoutId, setActiveLayoutId] = useState<string | null>(null);
  // 记录当前 splitTree 归属的工作区键，防止切换工作区时串写旧树到新工作区
  const layoutWorkspaceKeyRef = useRef<string | null>(null);
  const latestTempLayoutRef = useRef<{
    tree: SplitNode | null;
    activePaneId: string | null;
    activeLayoutId: string | null;
  }>({ tree: null, activePaneId: null, activeLayoutId: null });
  latestTempLayoutRef.current = { tree: splitTree, activePaneId, activeLayoutId };

  // Selection & Inspector / All Comments Drawer
  const [selectedTarget, setSelectedTarget] = useState<CommentTarget | null>(null);
  const [tableRefFilters, setTableRefFilters] = useState<Record<string, TableRefFilter>>({});
  /** 按宿主 Tab ID 维护同 Tab 原位下钻栈，下钻子图不新开 Tab。 */
  const [tabDrilldowns, setTabDrilldowns] = useState<Record<string, DrilldownStep[]>>({});
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [toast, setToast] = useState<{ kind: 'info' | 'err'; text: string } | null>(null);

  // Chrome visibility (MCP aux_pane 宽度偏窄，默认折叠大纲侧栏把画布让给主图)
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    !mcp && (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true)
  );
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [showWorkspaceHub, setShowWorkspaceHub] = useState(false);

  // Modals & server directory browser
  const [activeWorkspacePath, setActiveWorkspacePath] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<ServerCapabilities | null>(null);
  const [browserDialog, setBrowserDialog] = useState<{
    open: boolean;
    tab: 'discover' | 'browse';
  }>({ open: false, tab: 'discover' });
  const [hubDiscovered, setHubDiscovered] = useState<DiscoveredWorkspace[] | null>(null);
  const [loadingHubDiscover, setLoadingHubDiscover] = useState(false);
  const [openDialog, setOpenDialog] = useState(false);
  const [openPathInput, setOpenPathInput] = useState('');
  const [saveLayoutDialog, setSaveLayoutDialog] = useState(false);
  const [saveLayoutName, setSaveLayoutName] = useState('');
  const [renameLayoutTarget, setRenameLayoutTarget] = useState<SavedWorkbenchLayout | null>(null);
  const [renameLayoutDraft, setRenameLayoutDraft] = useState('');
  const [sourceDialog, setSourceDialog] = useState<{
    open: boolean;
    file: string;
    content: string;
    highlightLine?: number;
  }>({
    open: false,
    file: '',
    content: '',
  });
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnosticFilter, setDiagnosticFilter] = useState<'all' | 'error' | 'warning'>('all');

  const notify = useCallback((text: string, kind: 'info' | 'err' = 'info') => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((cur) => (cur?.text === text ? null : cur));
    }, 3200);
  }, []);

  const refresh = useCallback(
    async (silent = false, mcpLaunch?: McpLaunchPayload) => {
      if (!silent) setLoading(true);
      try {
        const [wsList, cur] = await Promise.all([archApi.listWorkspaces(), archApi.getCurrent()]);
        setRecent(wsList.recent);
        setActiveWorkspacePath(wsList.active);
        if (wsList.capabilities) {
          setCapabilities(wsList.capabilities);
        }
        if (standalone) {
          const info = await standaloneHelpers.getSourceInfo();
          setStandaloneSource(info);
        }
        if (cur && !cur.empty && cur.ir) {
          let effectiveBundle: WorkspaceBundle = cur;
          // 当 Agent 调用 arch_preview 指定了 preset 或 decisions 覆盖时，在面板会话态即时生效
          if (mcpLaunch) {
            const nextDecisions: Record<string, DecisionValue> = { ...cur.state.decisions };
            let nextPreset = cur.state.activePreset ?? null;
            let overridden = false;
            if (mcpLaunch.initialPreset) {
              const matchedPreset = cur.ir.presets.find((p) => p.name === mcpLaunch.initialPreset);
              if (matchedPreset) {
                Object.assign(nextDecisions, matchedPreset.values);
                nextPreset = matchedPreset.name;
                overridden = true;
              }
            }
            if (mcpLaunch.decisionOverrides && Object.keys(mcpLaunch.decisionOverrides).length > 0) {
              Object.assign(nextDecisions, mcpLaunch.decisionOverrides);
              overridden = true;
            }
            if (overridden) {
              effectiveBundle = {
                ...cur,
                state: {
                  ...cur.state,
                  activePreset: nextPreset,
                  decisions: enforceConfirmedDecisions(cur.ir, nextDecisions),
                },
              };
            }
          }

          const wsKey = resolveWorkspaceLayoutKey(wsList.active ?? effectiveBundle.ir.workspaceDir, effectiveBundle);
          setBundle(effectiveBundle);
          if (mcp) {
            setShowWorkspaceHub(false);
            const resolvedStudioUrl = mcpLaunch?.studioUrl ?? mcpHelpers.getStudioUrl();
            if (resolvedStudioUrl) setMcpStudioUrl(resolvedStudioUrl);
          }

          const targetView = mcpLaunch?.initialView
            ? effectiveBundle.ir.views.find((v) => v.id === mcpLaunch.initialView)
            : undefined;
          const targetKind = mcpLaunch?.initialDiagramKind as WorkbenchItemKind | null | undefined;
          const targetDiagramId = mcpLaunch?.initialDiagramId ?? null;

          if (targetView) {
            const res = buildTreeFromView(targetView);
            layoutWorkspaceKeyRef.current = wsKey;
            setSplitTree(res.tree);
            setActivePaneId(res.activePaneId);
            setActiveLayoutId(`dsl:${targetView.id}`);
          } else if (targetKind && targetDiagramId) {
            const tab = makeTab(targetKind, targetDiagramId);
            const leaf = createSinglePaneTree([tab], tab.id);
            layoutWorkspaceKeyRef.current = wsKey;
            setSplitTree(leaf);
            setActivePaneId(leaf.id);
            setActiveLayoutId(null);
          } else {
            setSplitTree((prev) => {
              if (prev && layoutWorkspaceKeyRef.current === wsKey) return prev;
              const init = initialWorkbenchForBundle(effectiveBundle, wsKey);
              layoutWorkspaceKeyRef.current = wsKey;
              setActivePaneId(init.activePaneId);
              setActiveLayoutId(init.layoutId);
              return init.tree;
            });
          }
        } else {
          layoutWorkspaceKeyRef.current = null;
          setBundle(null);
        }
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'err');
      } finally {
        setLoading(false);
      }
    },
    [mcp, notify, standalone]
  );

  useEffect(() => {
    if (!mcp) {
      void refresh();
      return subscribeWorkspaceEvents(() => {
        void refresh(true);
      });
    }

    const unsubCaps = mcpHelpers.subscribeCapabilities(setMcpCaps);
    const unsubLaunch = mcpHelpers.subscribeLaunch((launch) => {
      mcpLaunchReceivedRef.current = true;
      if (launch.studioUrl) setMcpStudioUrl(launch.studioUrl);
      if (launch.warning) notify(launch.warning, 'err');
      if (launch.error) {
        notify(launch.error, 'err');
      }
      if (launch.empty || !launch.workspace?.path) {
        mcpHelpers.setActiveWorkspace(null);
        layoutWorkspaceKeyRef.current = null;
        setBundle(null);
        setShowWorkspaceHub(true);
        void refresh(false);
        return;
      }
      mcpHelpers.setActiveWorkspace(launch.workspace.path);
      void refresh(false, launch);
    });

    let fallbackTimer: number | null = null;
    void mcpHelpers
      .ensureConnected()
      .then(() => {
        fallbackTimer = window.setTimeout(() => {
          if (!mcpLaunchReceivedRef.current) {
            void refresh();
          }
        }, 650);
      })
      .catch((e) => {
        notify(e instanceof Error ? e.message : String(e), 'err');
        setLoading(false);
      });

    const unsubEvents = subscribeWorkspaceEvents(() => {
      if (mcpLaunchReceivedRef.current) {
        void refresh(true);
      }
    });

    return () => {
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      unsubCaps();
      unsubLaunch();
      unsubEvents();
    };
  }, [mcp, notify, refresh]);

  // 只读 WASM 会话存在未导出评论改动时，阻止手滑刷新/关页造成丢失
  useEffect(() => {
    if (!standalone || !hasUnsavedReadonlyComments) return;
    const onBeforeUnload = (ev: BeforeUnloadEvent) => {
      ev.preventDefault();
      ev.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [standalone, hasUnsavedReadonlyComments]);

  // 自动记忆临时分屏布局（防抖落盘 + 页面离开前同步刷盘，刷新不丢；standalone / mcp 模式零缓存跳过）
  useEffect(() => {
    if (standalone || mcp) return;
    const wsKey = layoutWorkspaceKeyRef.current;
    if (!wsKey || !splitTree) return;
    const timer = window.setTimeout(() => {
      saveTempLayout(wsKey, splitTree, activePaneId, activeLayoutId);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [standalone, mcp, splitTree, activePaneId, activeLayoutId]);

  useEffect(() => {
    if (standalone || mcp) return;
    const flushTempLayout = () => {
      const wsKey = layoutWorkspaceKeyRef.current;
      const cur = latestTempLayoutRef.current;
      saveTempLayout(wsKey, cur.tree, cur.activePaneId, cur.activeLayoutId);
    };
    window.addEventListener('pagehide', flushTempLayout);
    window.addEventListener('beforeunload', flushTempLayout);
    return () => {
      window.removeEventListener('pagehide', flushTempLayout);
      window.removeEventListener('beforeunload', flushTempLayout);
    };
  }, [standalone, mcp]);

  useEffect(() => {
    if (bundle && !showWorkspaceHub) return;
    let cancelled = false;
    setLoadingHubDiscover(true);
    archApi
      .discoverWorkspaces()
      .then((res) => {
        if (!cancelled) setHubDiscovered(res.workspaces);
      })
      .catch(() => {
        if (!cancelled) setHubDiscovered([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingHubDiscover(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bundle, showWorkspaceHub]);

  const persistState = useCallback(
    async (nextState: WorkspaceState) => {
      if (!bundle) return;
      const wasWritable = Boolean(standaloneSource?.writable);
      setBundle({ ...bundle, state: nextState });
      try {
        const updated = await archApi.saveState(nextState);
        setBundle(updated);
        if (standalone) {
          const info = await standaloneHelpers.getSourceInfo();
          setStandaloneSource(info);
          if (wasWritable && info && !info.writable) {
            notify(t('standalone.localWriteFallback'));
          }
        }
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'err');
      }
    },
    [bundle, notify, standalone, standaloneSource?.writable, t]
  );

  const handleChangeDecision = useCallback(
    (id: string, value: DecisionValue) => {
      if (!bundle) return;
      // 已定案(confirmed)决策锁定不可修改
      const dec = bundle.ir.decisions.find((d) => d.id === id);
      if (dec?.status === 'confirmed') return;
      persistState({
        ...bundle.state,
        activePreset: null,
        decisions: enforceConfirmedDecisions(bundle.ir, { ...bundle.state.decisions, [id]: value }),
      });
    },
    [bundle, persistState]
  );

  const handleApplyPreset = useCallback(
    (preset: PresetDef) => {
      if (!bundle) return;
      persistState({
        ...bundle.state,
        activePreset: preset.name,
        decisions: enforceConfirmedDecisions(bundle.ir, {
          ...bundle.state.decisions,
          ...preset.values,
        }),
      });
      notify(t('toast.presetApplied', { name: preset.name }));
    },
    [bundle, persistState, notify, t]
  );

  const handleToggleRenderMode = useCallback(
    (mode: 'ghost' | 'clean') => {
      if (!bundle) return;
      persistState({ ...bundle.state, renderMode: mode });
    },
    [bundle, persistState]
  );

  const handleSelectTarget = useCallback((t: CommentTarget | null) => {
    setSelectedTarget(t);
  }, []);

  const handleInspectTarget = useCallback((target: CommentTarget) => {
    setSelectedTarget(target);
    setInspectorOpen(true);
    if (window.innerWidth < 1280) {
      setCommentsOpen(false);
    }
  }, []);

  const handleCopyWithToast = useCallback(
    (text: string) => {
      copyText(text)
        .then(() => notify(t('toast.copiedId', { text })))
        .catch(() => {});
    },
    [notify, t]
  );

  const handleOpenWorkbenchItem = useCallback(
    (kind: WorkbenchItemKind, targetId: string) => {
      const tab = makeTab(kind, targetId);
      // 从侧栏显式点击某图谱时，若该 Tab 正停留在子图下钻态，重置回该图谱顶层
      setTabDrilldowns((prev) => {
        if (!(tab.id in prev)) return prev;
        const next = { ...prev };
        delete next[tab.id];
        return next;
      });
      setSplitTree((prev) => {
        const res = openTabInTree(prev, activePaneId, tab);
        setActivePaneId(res.activePaneId);
        return res.tree;
      });
    },
    [activePaneId]
  );

  const handleOpenWorkbenchItemSplitRight = useCallback(
    (kind: WorkbenchItemKind, targetId: string) => {
      const tab = makeTab(kind, targetId);
      setSplitTree((prev) => {
        const res = openTabInRightSplit(prev, activePaneId, tab);
        setActivePaneId(res.activePaneId);
        return res.tree;
      });
    },
    [activePaneId]
  );

  const handleOpenViewPreset = useCallback(
    (view: ViewIr) => {
      const res = buildTreeFromView(view);
      setSplitTree(res.tree);
      setActivePaneId(res.activePaneId);
      setActiveLayoutId(`dsl:${view.id}`);
      if (bundle && bundle.state.activeLayoutId) {
        persistState({ ...bundle.state, activeLayoutId: null });
      }
    },
    [bundle, persistState]
  );

  const handleRequestSaveLayout = useCallback(() => {
    if (!bundle || !splitTree) return;
    const saved = bundle.state.savedLayouts ?? [];
    const curSaved = saved.find((l) => l.id === activeLayoutId);
    setSaveLayoutName(
      curSaved ? curSaved.name : t('dialog.defaultLayoutName', { index: saved.length + 1 })
    );
    setSaveLayoutDialog(true);
  }, [bundle, splitTree, activeLayoutId, t]);

  const handleConfirmSaveLayout = useCallback(async () => {
    if (!bundle || !splitTree) return;
    const trimmed = saveLayoutName.trim();
    if (!trimmed) return;
    const existing = bundle.state.savedLayouts ?? [];
    const matched = existing.find((l) => l.name === trimmed);
    const id = matched ? matched.id : `layout_${Date.now().toString(36)}`;
    const entry: SavedWorkbenchLayout = {
      id,
      name: trimmed,
      updatedAt: new Date().toISOString(),
      tree: splitTree,
      activePaneId,
    };
    const nextLayouts = matched
      ? existing.map((l) => (l.id === matched.id ? entry : l))
      : [...existing, entry];

    setActiveLayoutId(id);
    setSaveLayoutDialog(false);
    await persistState({
      ...bundle.state,
      activeLayoutId: id,
      savedLayouts: nextLayouts,
    });
    notify(
      matched
        ? t('toast.layoutUpdated', { name: trimmed })
        : t('toast.layoutSaved', { name: trimmed })
    );
  }, [bundle, splitTree, saveLayoutName, activePaneId, persistState, notify, t]);

  const handleOverwriteSavedLayout = useCallback(
    async (layout: SavedWorkbenchLayout) => {
      if (!bundle || !splitTree) return;
      const existing = bundle.state.savedLayouts ?? [];
      const updated: SavedWorkbenchLayout = {
        ...layout,
        updatedAt: new Date().toISOString(),
        tree: splitTree,
        activePaneId,
      };
      setActiveLayoutId(layout.id);
      await persistState({
        ...bundle.state,
        activeLayoutId: layout.id,
        savedLayouts: existing.map((l) => (l.id === layout.id ? updated : l)),
      });
      notify(t('toast.layoutOverwritten', { name: layout.name }));
    },
    [bundle, splitTree, activePaneId, persistState, notify, t]
  );

  const handleOpenSavedLayout = useCallback(
    async (layout: SavedWorkbenchLayout) => {
      if (!bundle) return;
      const sanitized = sanitizeSplitTree(layout.tree, bundle.ir);
      if (!sanitized) {
        notify(t('toast.layoutTabsMissing', { name: layout.name }), 'err');
        return;
      }
      const nextPane =
        (layout.activePaneId && findPaneById(sanitized, layout.activePaneId)?.id) ??
        collectAllLeaves(sanitized)[0]?.id ??
        null;
      setSplitTree(sanitized);
      setActivePaneId(nextPane);
      setActiveLayoutId(layout.id);
      await persistState({
        ...bundle.state,
        activeLayoutId: layout.id,
      });
      notify(t('toast.layoutOpened', { name: layout.name }));
    },
    [bundle, persistState, notify, t]
  );

  const handleRenameSavedLayout = useCallback(
    async (layout: SavedWorkbenchLayout, nextName: string) => {
      if (!bundle) return;
      const trimmed = nextName.trim();
      if (!trimmed || trimmed === layout.name) return;
      const existing = bundle.state.savedLayouts ?? [];
      if (existing.some((l) => l.id !== layout.id && l.name === trimmed)) {
        notify(t('toast.layoutDuplicate', { name: trimmed }), 'err');
        return;
      }
      const nextLayouts = existing.map((l) =>
        l.id === layout.id
          ? { ...l, name: trimmed, updatedAt: new Date().toISOString() }
          : l
      );
      await persistState({
        ...bundle.state,
        savedLayouts: nextLayouts,
      });
      notify(t('toast.layoutRenamed', { name: trimmed }));
    },
    [bundle, persistState, notify, t]
  );

  const handleDeleteSavedLayout = useCallback(
    async (layout: SavedWorkbenchLayout) => {
      if (!bundle) return;
      const nextLayouts = (bundle.state.savedLayouts ?? []).filter((l) => l.id !== layout.id);
      const nextActive = bundle.state.activeLayoutId === layout.id ? null : bundle.state.activeLayoutId;
      if (activeLayoutId === layout.id) setActiveLayoutId(null);
      await persistState({
        ...bundle.state,
        activeLayoutId: nextActive,
        savedLayouts: nextLayouts,
      });
      notify(t('toast.layoutDeleted', { name: layout.name }));
    },
    [bundle, activeLayoutId, persistState, notify, t]
  );

  const handleOpenTableFilter = useCallback(
    (filter: TableRefFilter) => {
      if (!bundle) return;
      const tab = makeTab('table', filter.tableId);
      setSplitTree((prev) => {
        // 多分屏时优先在非源图谱所在分屏打开表格，避免覆盖正在查看的流程图
        const leaves = collectAllLeaves(prev);
        const sourceTabId = `graph:${filter.diagram}`;
        const preferredPane =
          leaves.find((l) => l.tabs.some((t) => t.id === tab.id)) ??
          leaves.find((l) => !l.tabs.some((t) => t.id === sourceTabId)) ??
          (activePaneId ? findPaneById(prev, activePaneId) : null);
        const res = openTabInTree(prev, preferredPane?.id ?? activePaneId, tab);
        setActivePaneId(res.activePaneId);
        return res.tree;
      });
      setTableRefFilters((prev) => ({ ...prev, [filter.tableId]: filter }));
      setSelectedTarget({ kind: 'node', diagram: filter.diagram, id: filter.nodeId });
    },
    [bundle, activePaneId]
  );

  const handleClearTableRefFilter = useCallback((tableId: string) => {
    setTableRefFilters((prev) => {
      if (!(tableId in prev)) return prev;
      const next = { ...prev };
      delete next[tableId];
      return next;
    });
  }, []);

  const drilldownParentMap = useMemo(
    () => (bundle ? buildDrilldownParentMap(bundle.ir) : new Map()),
    [bundle]
  );

  // 切换工作区时重置全部原位下钻栈
  useEffect(() => {
    setTabDrilldowns({});
  }, [activeWorkspacePath]);

  const handleDrilldown = useCallback(
    (fromGraphId: string, fromNodeId: string, ref: RefTarget, hostTabId?: string) => {
      if (!bundle) return;
      const { ir } = bundle;
      const targetMeta = resolveDiagramMeta(ir, ref.diagram);
      if (!targetMeta) {
        notify(t('toast.refNotFound', { diagram: ref.diagram }), 'err');
        return;
      }
      const fromGraph = ir.graphs.find((g) => g.id === fromGraphId);
      const fromNode = fromGraph?.nodes.find((n) => n.id === fromNodeId);
      const nextStep: DrilldownStep = {
        fromKind: 'graph',
        fromDiagramId: fromGraphId,
        fromDiagramTitle: fromGraph?.title ?? fromGraphId,
        fromNodeId,
        fromNodeTitle: fromNode?.title ?? fromNodeId,
        toKind: targetMeta.kind,
        toDiagramId: targetMeta.id,
        toDiagramTitle: targetMeta.title,
      };

      // 解析宿主 Tab：优先显式传入，其次匹配当前正渲染 fromGraphId 的 Tab，不新开 Tab
      let resolvedHostTabId = hostTabId;
      if (!resolvedHostTabId) {
        const leaves = collectAllLeaves(splitTree);
        const allTabs = leaves.flatMap((l) => l.tabs);
        const matched =
          allTabs.find((tb) => {
            const stack = tabDrilldowns[tb.id];
            if (stack && stack.length > 0) {
              const top = stack[stack.length - 1];
              return top.toKind === 'graph' && top.toDiagramId === fromGraphId;
            }
            return tb.id === `graph:${fromGraphId}`;
          }) ?? allTabs.find((tb) => tb.id === `graph:${fromGraphId}`);
        resolvedHostTabId = matched?.id ?? `graph:${fromGraphId}`;
      }

      setTabDrilldowns((prev) => {
        const cur = prev[resolvedHostTabId] ?? [];
        // 若循环回到栈中祖先层级，截断至该层（回到顶层则清除栈）
        const loopIdx = cur.findIndex((s) => s.fromDiagramId === targetMeta.id);
        if (loopIdx === 0) {
          const next = { ...prev };
          delete next[resolvedHostTabId];
          return next;
        }
        if (loopIdx > 0) {
          return { ...prev, [resolvedHostTabId]: cur.slice(0, loopIdx) };
        }
        if (cur.length > 0 && cur[cur.length - 1].toDiagramId === fromGraphId) {
          return { ...prev, [resolvedHostTabId]: [...cur, nextStep] };
        }
        return { ...prev, [resolvedHostTabId]: [nextStep] };
      });

      if (ref.element) {
        if (targetMeta.kind === 'graph' || targetMeta.kind === 'er') {
          setSelectedTarget({ kind: 'node', diagram: targetMeta.id, id: ref.element });
          setFocusRequest((prev) => ({
            diagram: targetMeta.id,
            kind: 'node',
            id: ref.element!,
            seq: (prev?.seq ?? 0) + 1,
          }));
        } else if (targetMeta.kind === 'table') {
          setSelectedTarget({ kind: 'table_row', table: targetMeta.id, rowId: ref.element });
        } else if (targetMeta.kind === 'doc') {
          setSelectedTarget({ kind: 'doc_block', doc: targetMeta.id, blockId: ref.element });
        } else {
          setSelectedTarget({ kind: 'node', diagram: targetMeta.id, id: ref.element });
        }
      } else {
        setSelectedTarget(null);
      }
    },
    [bundle, splitTree, tabDrilldowns, notify, t]
  );

  const handleDrilldownBackTo = useCallback(
    (trail: DrilldownStep[], stepIdx: number, inTabHostId?: string) => {
      const targetStep = trail[stepIdx];
      if (!targetStep) return;

      if (inTabHostId) {
        // 同 Tab 原位返回上级，不切换也不新开 Tab
        setTabDrilldowns((prev) => {
          const nextStack = trail.slice(0, stepIdx);
          if (nextStack.length === 0) {
            const next = { ...prev };
            delete next[inTabHostId];
            return next;
          }
          return { ...prev, [inTabHostId]: nextStack };
        });
      } else {
        // 独立打开的子图 Tab：跳回父图并聚焦来源节点
        const tab = makeTab(targetStep.fromKind, targetStep.fromDiagramId);
        setSplitTree((prev) => {
          const leaves = collectAllLeaves(prev);
          const curTabId = `${trail[trail.length - 1].toKind}:${trail[trail.length - 1].toDiagramId}`;
          const preferredPane =
            leaves.find((l) => l.tabs.some((tb) => tb.id === tab.id)) ??
            leaves.find((l) => l.tabs.some((tb) => tb.id === curTabId)) ??
            (activePaneId ? findPaneById(prev, activePaneId) : null);
          const res = openTabInTree(prev, preferredPane?.id ?? activePaneId, tab);
          setActivePaneId(res.activePaneId);
          return res.tree;
        });
      }

      setSelectedTarget({
        kind: 'node',
        diagram: targetStep.fromDiagramId,
        id: targetStep.fromNodeId,
      });
      setFocusRequest((prev) => ({
        diagram: targetStep.fromDiagramId,
        kind: 'node',
        id: targetStep.fromNodeId,
        seq: (prev?.seq ?? 0) + 1,
      }));
    },
    [activePaneId]
  );

  const handleJumpRef = useCallback(
    (ref: RefTarget) => {
      if (!bundle) return;
      const { ir } = bundle;
      let kind: WorkbenchItemKind | null = null;
      if (ir.graphs.some((g) => g.id === ref.diagram)) kind = 'graph';
      else if (ir.timelines.some((t) => t.id === ref.diagram)) kind = 'timeline';
      else if (ir.ers.some((e) => e.id === ref.diagram)) kind = 'er';
      else if (ir.sequences.some((s) => s.id === ref.diagram)) kind = 'sequence';
      else if (ir.tables.some((t) => t.id === ref.diagram)) kind = 'table';
      else if (ir.docs.some((d) => d.id === ref.diagram)) kind = 'doc';
      else if ((ir.boards ?? []).some((b) => b.id === ref.diagram)) kind = 'board';
      else if ((ir.uis ?? []).some((u) => u.id === ref.diagram)) kind = 'ui';

      if (!kind) {
        notify(t('toast.refNotFound', { diagram: ref.diagram }), 'err');
        return;
      }

      handleOpenWorkbenchItem(kind, ref.diagram);
      if (ref.element) {
        if (kind === 'graph' || kind === 'er' || kind === 'ui') {
          setSelectedTarget({ kind: 'node', diagram: ref.diagram, id: ref.element });
          setFocusRequest((prev) => ({
            diagram: ref.diagram,
            kind: 'node',
            id: ref.element!,
            seq: (prev?.seq ?? 0) + 1,
          }));
        } else if (kind === 'table') {
          setSelectedTarget({ kind: 'table_row', table: ref.diagram, rowId: ref.element });
        } else if (kind === 'doc') {
          setSelectedTarget({ kind: 'doc_block', doc: ref.diagram, blockId: ref.element });
        } else {
          setSelectedTarget({ kind: 'node', diagram: ref.diagram, id: ref.element });
        }
      }
    },
    [bundle, handleOpenWorkbenchItem, notify, t]
  );

  /** 根据评论目标切换对应视图 Tab 并聚焦到目标元素（位于隐藏分支时自动切至对比态）。 */
  const handleLocateCommentTarget = useCallback(
    (target: CommentTarget) => {
      if (!bundle) return;
      const { ir, state } = bundle;
      const decisions = state.decisions;
      let isHiddenInClean = false;

      if (target.kind === 'table_row') {
        handleOpenWorkbenchItem('table', target.table);
        const tb = ir.tables.find((t) => t.id === target.table);
        const row = tb?.rows.find((r) => r.id === target.rowId);
        if (row && !evalCondition(row.when, decisions)) isHiddenInClean = true;
        setSelectedTarget(target);
      } else if (target.kind === 'doc_block') {
        handleOpenWorkbenchItem('doc', target.doc);
        const doc = ir.docs.find((d) => d.id === target.doc);
        const blk = findDocBlock(doc?.blocks, target.blockId);
        if (blk && !evalCondition(blk.when, decisions)) isHiddenInClean = true;
        setSelectedTarget(target);
      } else if (target.kind === 'decision') {
        setSelectedTarget(target);
        notify(t('toast.decisionSelected', { id: target.id }));
        return;
      } else if (target.kind === 'group') {
        handleOpenWorkbenchItem('graph', target.diagram);
        const g = ir.graphs.find((x) => x.id === target.diagram);
        const grp = g?.groups.find((x) => x.id === target.id);
        if (grp && !evalCondition(grp.when, decisions)) isHiddenInClean = true;
        setSelectedTarget(target);
        setFocusRequest((prev) => ({
          diagram: target.diagram,
          kind: 'group',
          id: target.id,
          seq: (prev?.seq ?? 0) + 1,
        }));
      } else if (target.kind === 'edge') {
        const g = ir.graphs.find((x) => x.id === target.diagram);
        const er = g ? null : ir.ers.find((x) => x.id === target.diagram);
        if (g) {
          handleOpenWorkbenchItem('graph', target.diagram);
          const matched = g.edges.filter((e) => e.from === target.from && e.to === target.to);
          const edge = matched[target.edgeIndex ?? 0] ?? matched[0];
          if (edge && !evalCondition(edge.when, decisions)) isHiddenInClean = true;
        } else if (er) {
          handleOpenWorkbenchItem('er', target.diagram);
          const matched = er.relations.filter((r) => r.from === target.from && r.to === target.to);
          const rel = matched[target.edgeIndex ?? 0] ?? matched[0];
          if (rel && !evalCondition(rel.when, decisions)) isHiddenInClean = true;
        } else {
          notify(t('toast.commentDiagramNotFound', { diagram: target.diagram }), 'err');
          return;
        }
        setSelectedTarget(target);
        setFocusRequest((prev) => ({
          diagram: target.diagram,
          kind: 'edge',
          id: `${target.from}->${target.to}`,
          edgeFrom: target.from,
          edgeTo: target.to,
          seq: (prev?.seq ?? 0) + 1,
        }));
      } else if (target.kind === 'canvas') {
        handleOpenWorkbenchItem('graph', target.diagram);
        setSelectedTarget(target);
        setFocusRequest((prev) => ({
          diagram: target.diagram,
          kind: 'canvas',
          id: target.group ?? 'canvas',
          x: target.x,
          y: target.y,
          seq: (prev?.seq ?? 0) + 1,
        }));
      } else if (target.kind === 'node') {
        let kind: WorkbenchItemKind | null = null;
        const g = ir.graphs.find((x) => x.id === target.diagram);
        if (g) {
          kind = 'graph';
          const n = g.nodes.find((x) => x.id === target.id);
          if (n && !evalCondition(n.when, decisions)) isHiddenInClean = true;
        } else {
          const er = ir.ers.find((x) => x.id === target.diagram);
          if (er) {
            kind = 'er';
            const ent = er.entities.find((x) => x.id === target.id);
            if (ent && !evalCondition(ent.when, decisions)) isHiddenInClean = true;
          } else {
            const tl = ir.timelines.find((tItem) => tItem.id === target.diagram);
            if (tl) {
              kind = 'timeline';
              const ms = tl.milestones.find((m) => m.id === target.id);
              if (ms && !evalCondition(ms.when, decisions)) isHiddenInClean = true;
              for (const lane of tl.lanes) {
                const bar = lane.bars.find((b) => b.id === target.id);
                if (bar && !evalCondition(bar.when, decisions)) isHiddenInClean = true;
              }
            } else {
              const seq = ir.sequences.find((s) => s.id === target.diagram);
              if (seq) {
                kind = 'sequence';
                const st = seq.steps.find((s) => s.id === target.id);
                if (st && !evalCondition(st.when, decisions)) isHiddenInClean = true;
              } else {
                const ui = (ir.uis ?? []).find((u) => u.id === target.diagram);
                if (ui) {
                  kind = 'ui';
                  const hit = findUiElement(ui, target.id);
                  if (hit?.type === 'screen' && !evalCondition(hit.screen.when, decisions)) {
                    isHiddenInClean = true;
                  } else if (
                    hit?.type === 'node' &&
                    (!evalCondition(hit.screen.when, decisions) ||
                      !evalCondition(hit.node.when, decisions))
                  ) {
                    isHiddenInClean = true;
                  }
                }
              }
            }
          }
        }
        if (!kind) {
          notify(t('toast.commentDiagramNotFound', { diagram: target.diagram }), 'err');
          return;
        }
        handleOpenWorkbenchItem(kind, target.diagram);
        setSelectedTarget(target);
        if (kind === 'graph' || kind === 'er' || kind === 'ui') {
          setFocusRequest((prev) => ({
            diagram: target.diagram,
            kind: 'node',
            id: target.id,
            seq: (prev?.seq ?? 0) + 1,
          }));
        }
      }

      if (isHiddenInClean && state.renderMode === 'clean') {
        persistState({ ...state, renderMode: 'ghost' });
        notify(t('toast.switchedToGhostForLocate'));
      }
    },
    [bundle, handleOpenWorkbenchItem, persistState, notify, t]
  );

  const applyOpenedBundle = useCallback(
    async (next: WorkspaceBundle, fallbackPath?: string | null) => {
      const wsList = await archApi.listWorkspaces();
      const wsKey = resolveWorkspaceLayoutKey(wsList.active ?? fallbackPath, next);
      layoutWorkspaceKeyRef.current = wsKey;
      setBundle(next);
      const init = initialWorkbenchForBundle(next, wsKey);
      setSplitTree(init.tree);
      setActivePaneId(init.activePaneId);
      setActiveLayoutId(init.layoutId);
      setSelectedTarget(null);
      setTableRefFilters({});
      setInspectorOpen(false);
      setCommentsOpen(false);
      setShowWorkspaceHub(false);
      setOpenDialog(false);
      setRecent(wsList.recent);
      setActiveWorkspacePath(wsList.active);
      if (wsList.capabilities) setCapabilities(wsList.capabilities);
      if (standalone) {
        const info = await standaloneHelpers.getSourceInfo();
        setStandaloneSource(info);
        setHasUnsavedReadonlyComments(false);
      }
    },
    [standalone]
  );

  const handleRemoveRecent = async (path: string, ev: React.MouseEvent) => {
    ev.stopPropagation();
    ev.preventDefault();
    try {
      const res = await archApi.removeRecentWorkspace(path);
      setRecent(res.recent);
      notify(t('toast.recentRemoved'));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    }
  };

  const handleOpenPath = async (path: string) => {
    setBusyAction(true);
    try {
      const next = await archApi.openWorkspace(path);
      await applyOpenedBundle(next, path);
      notify(t('toast.workspaceOpened', { title: next.ir.meta.title }));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusyAction(false);
    }
  };

  const handleInitPath = async (path: string, title: string) => {
    setBusyAction(true);
    try {
      const next = await archApi.initWorkspace(path, title);
      await applyOpenedBundle(next, path);
      notify(t('toast.workspaceInited', { title: next.ir.meta.title }));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
      throw e;
    } finally {
      setBusyAction(false);
    }
  };

  const handleTriggerFolderInput = () => {
    const input = folderInputRef.current;
    if (!input) return;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    input.value = '';
    input.click();
  };

  const handleFolderInputChange = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const files = ev.target.files;
    if (!files || files.length === 0) return;
    setBusyAction(true);
    try {
      const next = await standaloneHelpers.openFileList(files);
      await applyOpenedBundle(next);
      notify(t('toast.workspaceOpened', { title: next.ir.meta.title }));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusyAction(false);
      ev.target.value = '';
    }
  };

  // 仅拦截操作系统外部文件/目录拖入，避免干扰分屏页签内部拖拽
  const isExternalFileDrag = (dt: DataTransfer | null | undefined): boolean => {
    if (!dt) return false;
    const types = Array.from(dt.types ?? []);
    return types.includes('Files') && !types.includes('application/x-arch-tab');
  };

  const handleWindowDragEnter = (ev: React.DragEvent<HTMLDivElement>) => {
    if (!standalone || !isExternalFileDrag(ev.dataTransfer)) return;
    ev.preventDefault();
    dragDepthRef.current += 1;
    setDragOverWindow(true);
  };

  const handleWindowDragOver = (ev: React.DragEvent<HTMLDivElement>) => {
    if (!standalone || !isExternalFileDrag(ev.dataTransfer)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
  };

  const handleWindowDragLeave = (ev: React.DragEvent<HTMLDivElement>) => {
    if (!standalone || !isExternalFileDrag(ev.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0 || ev.relatedTarget === null) {
      dragDepthRef.current = 0;
      setDragOverWindow(false);
    }
  };

  const handleDropStandaloneFolder = async (ev: React.DragEvent<HTMLDivElement>) => {
    if (!standalone || !isExternalFileDrag(ev.dataTransfer)) return;
    ev.preventDefault();
    dragDepthRef.current = 0;
    setDragOverWindow(false);
    setBusyAction(true);
    try {
      const res = await standaloneHelpers.openDataTransfer(ev.dataTransfer);
      if (res.kind === 'comments') {
        setBundle(res.bundle);
        notify(t('toast.commentsJsonLoaded', { count: res.bundle.comments.comments.length }));
      } else {
        await applyOpenedBundle(res.bundle);
        notify(t('toast.workspaceOpened', { title: res.bundle.ir.meta.title }));
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusyAction(false);
    }
  };

  const handleInitStandaloneLocal = async () => {
    const title = standaloneInitTitle.trim() || 'New Arch Spec';
    setBusyAction(true);
    try {
      const res = await standaloneHelpers.initLocalFolder(title);
      setStandaloneInitDialog(false);
      setStandaloneInitTitle('');
      if (!res.cancelled && res.ir) {
        await applyOpenedBundle(res);
        notify(t('toast.workspaceInited', { title: res.ir.meta.title }));
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRefreshStandaloneLocal = async () => {
    if (!standalone || refreshingLocal) return;
    setRefreshingLocal(true);
    try {
      const ok = await standaloneHelpers.refreshLocalWorkspace();
      if (ok) {
        await refresh(true);
        notify(t('standalone.localRefreshed'));
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setRefreshingLocal(false);
    }
  };

  const handlePickFolder = async () => {
    if (standalone) {
      if (!hasFsa) {
        handleTriggerFolderInput();
        return;
      }
      setBusyAction(true);
      try {
        const res = await archApi.pickWorkspace();
        if (res.unsupported) {
          notify(t('standalone.fsaUnsupported'));
          handleTriggerFolderInput();
          return;
        }
        if (!res.cancelled && res.ir) {
          await applyOpenedBundle(res);
          notify(t('toast.workspaceOpened', { title: res.ir.meta.title }));
        }
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'err');
      } finally {
        setBusyAction(false);
      }
      return;
    }

    if (capabilities && !capabilities.nativePicker) {
      setBrowserDialog({ open: true, tab: 'discover' });
      return;
    }
    setBusyAction(true);
    try {
      const res = await archApi.pickWorkspace();
      if (res.unsupported) {
        setBrowserDialog({ open: true, tab: 'browse' });
        return;
      }
      if (!res.cancelled && res.ir) {
        await applyOpenedBundle(res);
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusyAction(false);
    }
  };

  // 动态创建全新的无 accept 单文件 <input>，避免与 webkitdirectory 串用原生面板状态或被 Safari UTI 过滤置灰
  const handleTriggerImportCommentsJson = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = false;
    input.className = 'hidden';
    input.setAttribute('aria-hidden', 'true');
    input.tabIndex = -1;
    const cleanup = () => {
      input.remove();
    };
    input.addEventListener(
      'change',
      () => {
        const file = input.files?.[0];
        cleanup();
        if (!file) return;
        setBusyAction(true);
        void (async () => {
          try {
            const text = await file.text();
            const next = await standaloneHelpers.importCommentsJson(text);
            setBundle(next);
            notify(t('toast.commentsJsonLoaded', { count: next.comments.comments.length }));
          } catch (e) {
            notify(e instanceof Error ? e.message : String(e), 'err');
          } finally {
            setBusyAction(false);
          }
        })();
      },
      { once: true }
    );
    input.addEventListener('cancel', cleanup, { once: true });
    document.body.appendChild(input);
    input.click();
  };

  const handleExportCommentsJson = () => {
    if (!bundle) return;
    const content = `${JSON.stringify(bundle.comments, null, 2)}\n`;
    void downloadText('comments.json', content, 'application/json;charset=utf-8');
    setHasUnsavedReadonlyComments(false);
    notify(t('toast.commentsJsonExported'));
  };

  const handleCreateIssue = useCallback(
    async (payload: {
      boardId: string;
      title: string;
      column: string;
      priority: string;
      tags: string[];
      description: string;
      reproSteps: string | null;
      target: RefTarget | null;
    }) => {
      try {
        const created = await archApi.addIssue(payload);
        await refresh(true);
        notify(`已录入 ${created.id}：${created.title}`);
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'err');
      }
    },
    [refresh, notify]
  );

  const handleUpdateIssue = useCallback(
    async (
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
      try {
        await archApi.updateIssue(id, patch);
        await refresh(true);
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'err');
      }
    },
    [refresh, notify]
  );

  const handleDeleteIssue = useCallback(
    async (id: string) => {
      try {
        await archApi.deleteIssue(id);
        await refresh(true);
        notify(`已删除条目 ${id}`);
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'err');
      }
    },
    [refresh, notify]
  );

  const handleAddComment = async (target: CommentTarget, body: string) => {
    if (!bundle) return;
    setBusyAction(true);
    try {
      await archApi.addComment(target, body, bundle.state.decisions);
      await refresh(true);
      setSelectedTarget(target);
      const latestSource = standalone ? await standaloneHelpers.getSourceInfo() : null;
      if (standalone) {
        setStandaloneSource(latestSource);
        if (latestSource && !latestSource.writable && latestSource.mode !== 'builtin') {
          setHasUnsavedReadonlyComments(true);
        }
      }
      notify(
        standalone && !latestSource?.writable
          ? t('toast.commentSavedBrowser')
          : t('toast.commentSaved')
      );
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusyAction(false);
    }
  };

  const handleUpdateCommentBody = async (id: string, body: string): Promise<boolean> => {
    setBusyAction(true);
    try {
      const wasWritable = Boolean(standaloneSource?.writable);
      await archApi.updateComment(id, { body });
      await refresh(true);
      if (standalone) {
        const latestSource = await standaloneHelpers.getSourceInfo();
        setStandaloneSource(latestSource);
        if (latestSource && !latestSource.writable && latestSource.mode !== 'builtin') {
          setHasUnsavedReadonlyComments(true);
        }
        if (wasWritable && latestSource && !latestSource.writable) {
          notify(t('standalone.localWriteFallback'));
          return true;
        }
      }
      notify(t('toast.commentUpdated'));
      return true;
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
      return false;
    } finally {
      setBusyAction(false);
    }
  };

  const handleToggleCommentStatus = async (id: string, nextStatus: 'open' | 'resolved') => {
    setBusyAction(true);
    try {
      await archApi.updateComment(id, { status: nextStatus });
      await refresh(true);
      if (standalone) {
        const latestSource = await standaloneHelpers.getSourceInfo();
        setStandaloneSource(latestSource);
        if (latestSource && !latestSource.writable && latestSource.mode !== 'builtin') {
          setHasUnsavedReadonlyComments(true);
        }
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteComment = async (id: string) => {
    setBusyAction(true);
    try {
      await archApi.deleteComment(id);
      await refresh(true);
      if (standalone) {
        const latestSource = await standaloneHelpers.getSourceInfo();
        setStandaloneSource(latestSource);
        if (latestSource && !latestSource.writable && latestSource.mode !== 'builtin') {
          setHasUnsavedReadonlyComments(true);
        }
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusyAction(false);
    }
  };

  const handleExportMd = async () => {
    setBusyAction(true);
    try {
      const res = await archApi.exportMarkdown();
      await downloadText(res.filename, res.markdown);
      notify(t('toast.exportedFile', { filename: res.filename }));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusyAction(false);
    }
  };

  const handleExportProjectZip = async (includeSvg = true) => {
    setExportingZip(true);
    try {
      const res = await archApi.exportProjectZip({ includeSvg });
      const saved = await downloadBase64File(res.filename, res.base64, 'application/zip');
      if (!saved) {
        notify(t('toast.exportCancelled'));
        return;
      }
      if (res.svgCount > 0) {
        const fb =
          res.fallbackDiagrams.length > 0
            ? t('toast.exportZipFallbackSuffix', { count: res.fallbackDiagrams.length })
            : '';
        notify(
          t('toast.exportZipWithSvg', {
            filename: res.filename,
            docCount: res.docCount,
            svgCount: res.svgCount,
            fallback: fb,
          })
        );
      } else {
        notify(
          t('toast.exportZipNoSvg', {
            filename: res.filename,
            docCount: res.docCount,
          })
        );
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setExportingZip(false);
    }
  };

  const handleOpenSource = async (relPath: string, highlightLine?: number) => {
    try {
      const res = await archApi.readSourceFile(relPath);
      setSourceDialog({ open: true, file: res.path, content: res.content, highlightLine });
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    }
  };

  const activeMetrics = useMemo(() => {
    if (!bundle) return [];
    const firstView = bundle.ir.views[0];
    return firstView ? bundle.metrics[firstView.id] ?? [] : [];
  }, [bundle]);

  const openCommentsCount = useMemo(
    () => bundle?.comments.comments.filter((c) => c.status === 'open').length ?? 0,
    [bundle]
  );

  const openIssuesCount = useMemo(
    () => (bundle ? collectOpenBoardIssues(bundle).length : 0),
    [bundle]
  );

  const handleCopyAgentHandoff = async () => {
    if (!bundle) return;
    try {
      const prompt = buildAgentHandoffPrompt(bundle, locale, activeWorkspacePath);
      await copyText(prompt);
      notify(
        t('toast.agentHandoffCopied', {
          comments: openCommentsCount,
          issues: openIssuesCount,
        })
      );
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    }
  };

  const handleSendMcpHandoff = async () => {
    if (!bundle || sendingMcpHandoff) return;
    setSendingMcpHandoff(true);
    try {
      const prompt = buildAgentHandoffPrompt(bundle, locale, activeWorkspacePath);
      await mcpHelpers.sendMessage(prompt);
      notify(
        t('mcp.sentToChat', {
          comments: openCommentsCount,
          issues: openIssuesCount,
        })
      );
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setSendingMcpHandoff(false);
    }
  };

  const handleRefreshMcp = async () => {
    if (refreshingMcp) return;
    setRefreshingMcp(true);
    try {
      await refresh(true);
    } finally {
      setRefreshingMcp(false);
    }
  };

  const workspaceActive = Boolean(bundle && !showWorkspaceHub);
  const hasModalOpen =
    diagnosticsOpen ||
    sourceDialog.open ||
    saveLayoutDialog ||
    openDialog ||
    browserDialog.open ||
    standaloneInitDialog ||
    renameLayoutTarget !== null;
  const canRefreshWorkspace =
    !standalone ||
    standaloneSource?.mode === 'fsa-rw' ||
    standaloneSource?.mode === 'fsa-ro';

  const handleToggleInspector = useCallback(() => {
    setInspectorOpen((prev) => {
      const next = !prev;
      if (next && typeof window !== 'undefined' && window.innerWidth < 1280) {
        setCommentsOpen(false);
      }
      return next;
    });
  }, []);

  const handleToggleComments = useCallback(() => {
    setCommentsOpen((prev) => {
      const next = !prev;
      if (next && typeof window !== 'undefined' && window.innerWidth < 1280) {
        setInspectorOpen(false);
      }
      return next;
    });
  }, []);

  const triggerRefreshWorkspaceRef = useRef<() => void>(() => {});
  triggerRefreshWorkspaceRef.current = () => {
    if (mcp) {
      void handleRefreshMcp();
    } else if (standalone) {
      void handleRefreshStandaloneLocal();
    } else {
      void refresh(true);
    }
  };
  const triggerRefreshWorkspace = useCallback(() => {
    triggerRefreshWorkspaceRef.current();
  }, []);

  useShortcuts([
    {
      id: 'arch.clearSelection',
      key: 'Escape',
      group: t('shortcuts.groupNavigation'),
      label: t('shortcuts.clearSelection'),
      enabled: workspaceActive && !hasModalOpen && selectedTarget !== null,
      allowInInput: false,
      handler: () => setSelectedTarget(null),
    },
    {
      id: 'arch.toggleSidebar',
      key: 'b',
      group: t('shortcuts.groupPanels'),
      label: t('shortcuts.toggleSidebar'),
      enabled: workspaceActive && !hasModalOpen,
      allowInInput: false,
      handler: () => setSidebarOpen((v) => !v),
    },
    {
      id: 'arch.toggleInspector',
      key: 'i',
      group: t('shortcuts.groupPanels'),
      label: t('shortcuts.toggleInspector'),
      enabled: workspaceActive && !hasModalOpen,
      allowInInput: false,
      handler: handleToggleInspector,
    },
    {
      id: 'arch.toggleComments',
      key: 'c',
      group: t('shortcuts.groupPanels'),
      label: t('shortcuts.toggleComments'),
      enabled: workspaceActive && !hasModalOpen,
      allowInInput: false,
      handler: handleToggleComments,
    },
    {
      id: 'arch.refreshWorkspace',
      key: 'r',
      group: t('shortcuts.groupGeneral'),
      label: t('shortcuts.refreshWorkspace'),
      enabled: workspaceActive && !hasModalOpen && canRefreshWorkspace,
      allowInInput: false,
      handler: triggerRefreshWorkspace,
    },
    {
      id: 'arch.canvasZoom',
      key: 'Scroll',
      docOnly: true,
      group: t('shortcuts.groupNavigation'),
      label: t('shortcuts.canvasZoom'),
      displayKeys: [isMac ? '⌘' : 'Ctrl', t('shortcuts.keyScroll')],
      enabled: workspaceActive,
    },
    {
      id: 'arch.saveCommentEdit',
      key: 'Enter',
      mod: true,
      docOnly: true,
      group: t('shortcuts.groupEditing'),
      label: t('shortcuts.saveCommentEdit'),
      enabled: workspaceActive,
    },
  ]);

  const domainCommandItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [];

    if (workspaceActive && bundle) {
      const { ir, state } = bundle;
      const diagramGroup = t('palette.groupDiagrams');

      for (const g of ir.graphs) {
        items.push({
          id: `diagram:graph:${g.id}`,
          group: diagramGroup,
          label: g.title,
          description: `${t('palette.kindGraph')} · ${g.id}`,
          keywords: ['graph', 'architecture', 'diagram', '图谱', '架构', g.id],
          icon: <Graph size={15} aria-hidden="true" />,
          onSelect: () => handleOpenWorkbenchItem('graph', g.id),
        });
      }
      for (const s of ir.sequences) {
        items.push({
          id: `diagram:sequence:${s.id}`,
          group: diagramGroup,
          label: s.title,
          description: `${t('palette.kindSequence')} · ${s.id}`,
          keywords: ['sequence', 'flow', '时序', '流程', s.id],
          icon: <FlowArrow size={15} aria-hidden="true" />,
          onSelect: () => handleOpenWorkbenchItem('sequence', s.id),
        });
      }
      for (const e of ir.ers) {
        items.push({
          id: `diagram:er:${e.id}`,
          group: diagramGroup,
          label: e.title,
          description: `${t('palette.kindEr')} · ${e.id}`,
          keywords: ['er', 'entity', 'schema', 'database', '数据模型', '实体', e.id],
          icon: <Database size={15} aria-hidden="true" />,
          onSelect: () => handleOpenWorkbenchItem('er', e.id),
        });
      }
      for (const tl of ir.timelines) {
        items.push({
          id: `diagram:timeline:${tl.id}`,
          group: diagramGroup,
          label: tl.title,
          description: `${t('palette.kindTimeline')} · ${tl.id}`,
          keywords: ['timeline', 'roadmap', '时间轴', '路线图', tl.id],
          icon: <Timer size={15} aria-hidden="true" />,
          onSelect: () => handleOpenWorkbenchItem('timeline', tl.id),
        });
      }
      for (const tb of ir.tables) {
        items.push({
          id: `diagram:table:${tb.id}`,
          group: diagramGroup,
          label: tb.title,
          description: `${t('palette.kindTable')} · ${tb.id}`,
          keywords: ['table', 'matrix', '表格', '矩阵', tb.id],
          icon: <TableIcon size={15} aria-hidden="true" />,
          onSelect: () => handleOpenWorkbenchItem('table', tb.id),
        });
      }
      for (const doc of ir.docs) {
        items.push({
          id: `diagram:doc:${doc.id}`,
          group: diagramGroup,
          label: doc.title,
          description: `${t('palette.kindDoc')} · ${doc.id}`,
          keywords: ['doc', 'document', 'markdown', '文档', doc.id],
          icon: <FileText size={15} aria-hidden="true" />,
          onSelect: () => handleOpenWorkbenchItem('doc', doc.id),
        });
      }
      for (const bd of ir.boards ?? []) {
        items.push({
          id: `diagram:board:${bd.id}`,
          group: diagramGroup,
          label: bd.title,
          description: `${t('palette.kindBoard')} · ${bd.id}`,
          keywords: ['board', 'kanban', 'issues', '看板', '问题', bd.id],
          icon: <Kanban size={15} aria-hidden="true" />,
          onSelect: () => handleOpenWorkbenchItem('board', bd.id),
        });
      }
      for (const u of ir.uis ?? []) {
        items.push({
          id: `diagram:ui:${u.id}`,
          group: diagramGroup,
          label: u.title,
          description: `${t('palette.kindUi')} · ${u.id}`,
          keywords: ['ui', 'prototype', 'screen', 'wireframe', '界面', '原型', u.id],
          icon: <Browsers size={15} aria-hidden="true" />,
          onSelect: () => handleOpenWorkbenchItem('ui', u.id),
        });
      }
      for (const v of ir.views) {
        items.push({
          id: `diagram:view:${v.id}`,
          group: diagramGroup,
          label: v.title,
          description: `${t('palette.kindView')} · ${v.id}`,
          keywords: ['view', 'layout', 'preset', 'split', '视图', '分屏', v.id],
          icon: <Layout size={15} aria-hidden="true" />,
          onSelect: () => handleOpenViewPreset(v),
        });
      }

      if (ir.presets.length > 0) {
        const presetGroup = t('palette.groupPresets');
        for (const preset of ir.presets) {
          const isActivePreset = state.activePreset === preset.name;
          const presetSummary = Object.entries(preset.values)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(', ');
          items.push({
            id: `preset:${preset.name}`,
            group: presetGroup,
            label: preset.name,
            description: isActivePreset
              ? t('palette.activePresetDesc')
              : presetSummary || t('palette.applyPresetDesc'),
            keywords: [
              'preset',
              'decision',
              'scenario',
              '预设',
              '决策',
              preset.name,
              ...Object.keys(preset.values),
              ...Object.values(preset.values).map((v) => String(v)),
            ],
            icon: isActivePreset ? (
              <Check size={15} weight="bold" aria-hidden="true" />
            ) : (
              <SlidersHorizontal size={15} aria-hidden="true" />
            ),
            onSelect: () => handleApplyPreset(preset),
          });
        }
      }

      const panelsGroup = t('shortcuts.groupPanels');
      items.push(
        {
          id: 'arch.toggleSidebar',
          group: panelsGroup,
          label: t('shortcuts.toggleSidebar'),
          keywords: ['sidebar', 'outline', 'panel', '侧栏', '大纲'],
          icon: <SidebarSimple size={15} aria-hidden="true" />,
          shortcutId: 'arch.toggleSidebar',
          onSelect: () => setSidebarOpen((v) => !v),
        },
        {
          id: 'arch.toggleInspector',
          group: panelsGroup,
          label: t('shortcuts.toggleInspector'),
          keywords: ['inspector', 'details', 'properties', '检视', '详情'],
          icon: <Info size={15} aria-hidden="true" />,
          shortcutId: 'arch.toggleInspector',
          onSelect: handleToggleInspector,
        },
        {
          id: 'arch.toggleComments',
          group: panelsGroup,
          label: t('shortcuts.toggleComments'),
          keywords: ['comments', 'review', 'notes', '评论', '批注'],
          icon: <ChatCircleDots size={15} aria-hidden="true" />,
          shortcutId: 'arch.toggleComments',
          onSelect: handleToggleComments,
        }
      );

      const workspaceGroup = t('palette.groupWorkspace');
      if (canRefreshWorkspace) {
        items.push({
          id: 'arch.refreshWorkspace',
          group: workspaceGroup,
          label: t('shortcuts.refreshWorkspace'),
          keywords: ['refresh', 'reload', 'recompile', '刷新', '重新编译'],
          icon: <ArrowsClockwise size={15} aria-hidden="true" />,
          shortcutId: 'arch.refreshWorkspace',
          onSelect: triggerRefreshWorkspace,
        });
      }

      const diagErrors = ir.diagnostics.filter((d) => d.severity === 'error').length;
      const diagWarnings = ir.diagnostics.length - diagErrors;
      items.push(
        {
          id: 'arch.openDiagnostics',
          group: workspaceGroup,
          label: t('palette.openDiagnostics'),
          description: t('diagnostics.summary', { errors: diagErrors, warnings: diagWarnings }),
          keywords: ['diagnostics', 'errors', 'warnings', 'compiler', '诊断', '警告', '错误'],
          icon: <WarningCircle size={15} aria-hidden="true" />,
          onSelect: () => {
            setDiagnosticFilter('all');
            setDiagnosticsOpen(true);
          },
        },
        {
          id: 'arch.switchWorkspace',
          group: workspaceGroup,
          label: t('palette.switchWorkspace'),
          description: t('palette.switchWorkspaceDesc'),
          keywords: ['workspace', 'project', 'hub', 'switch', 'open', '工作区', '切换项目'],
          icon: <FolderOpen size={15} aria-hidden="true" />,
          onSelect: () => {
            setInspectorOpen(false);
            setCommentsOpen(false);
            setShowWorkspaceHub(true);
          },
        }
      );
    }

    const prefsGroup = t('palette.groupPreferences');
    items.push(
      {
        id: 'arch.toggleTheme',
        group: prefsGroup,
        label:
          resolvedTheme === 'dark'
            ? t('palette.toggleThemeToLight')
            : t('palette.toggleThemeToDark'),
        description: t('palette.toggleThemeDesc'),
        keywords: ['theme', 'dark', 'light', 'appearance', '主题', '暗色', '亮色', '深色', '浅色'],
        icon:
          resolvedTheme === 'dark' ? (
            <Sun size={15} aria-hidden="true" />
          ) : (
            <Moon size={15} aria-hidden="true" />
          ),
        onSelect: () => setThemePref(resolvedTheme === 'dark' ? 'light' : 'dark'),
      },
      {
        id: 'arch.toggleLanguage',
        group: prefsGroup,
        label: t('palette.toggleLanguage'),
        description: t('palette.toggleLanguageDesc'),
        keywords: ['language', 'locale', 'i18n', 'english', 'chinese', '语言', '中英文'],
        icon: <Translate size={15} aria-hidden="true" />,
        onSelect: toggleLocale,
      }
    );

    return items;
  }, [
    workspaceActive,
    bundle,
    canRefreshWorkspace,
    resolvedTheme,
    t,
    handleOpenWorkbenchItem,
    handleOpenViewPreset,
    handleApplyPreset,
    handleToggleInspector,
    handleToggleComments,
    triggerRefreshWorkspace,
    setThemePref,
    toggleLocale,
  ]);

  useCommandItems(domainCommandItems);

  const handleDownloadSkillMd = async () => {
    try {
      await downloadText(ARCH_SKILL_FILENAME, getArchSkillMarkdown(), 'text/markdown;charset=utf-8');
      notify(t('toast.skillMdDownloaded'));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    }
  };

  const handleDownloadSkillZip = async () => {
    try {
      const saved = await downloadBase64File(
        ARCH_SKILL_ZIP_FILENAME,
        buildArchSkillZipBase64(),
        'application/zip'
      );
      if (!saved) {
        notify(t('toast.exportCancelled'));
        return;
      }
      notify(t('toast.skillZipDownloaded'));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    }
  };

  const handleCopySkillInstallCmd = async () => {
    try {
      await copyText(ARCH_SKILL_INSTALL_CMD);
      notify(t('toast.skillInstallCmdCopied'));
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'err');
    }
  };

  const { openTabIds, activeTabId } = useMemo(() => {
    const leaves = collectAllLeaves(splitTree);
    const ids = new Set<string>();
    for (const l of leaves) {
      for (const tb of l.tabs) ids.add(tb.id);
    }
    const activeLeaf = (activePaneId ? findPaneById(splitTree, activePaneId) : null) ?? leaves[0] ?? null;
    const rawActiveId = activeLeaf?.activeTabId ?? null;
    const stack = rawActiveId ? tabDrilldowns[rawActiveId] : undefined;
    const effectiveActiveId =
      stack && stack.length > 0
        ? `${stack[stack.length - 1].toKind}:${stack[stack.length - 1].toDiagramId}`
        : rawActiveId;
    return { openTabIds: ids, activeTabId: effectiveActiveId };
  }, [splitTree, activePaneId, tabDrilldowns]);

  const selectedGraphNode = useMemo(() => {
    if (!bundle || selectedTarget?.kind !== 'node') return null;
    const g = bundle.ir.graphs.find((x) => x.id === selectedTarget.diagram);
    const n = g?.nodes.find((x) => x.id === selectedTarget.id);
    if (!g || !n) return null;
    return { diagram: g.id, nodeId: n.id, title: n.title };
  }, [bundle, selectedTarget]);

  const renderTabContent = useCallback(
    (tab: WorkbenchTab) => {
      if (!bundle) return null;
      const { ir, state, comments } = bundle;

      // 同 Tab 原位下钻栈：非空时在当前 Tab 内原位展示栈顶子图，不新增 Tab
      const inTabTrail = tabDrilldowns[tab.id] ?? [];
      const isInTabDrilldown = inTabTrail.length > 0;
      const topStep = isInTabDrilldown ? inTabTrail[inTabTrail.length - 1] : null;
      const effectiveKind: WorkbenchItemKind = topStep ? topStep.toKind : tab.kind;
      const effectiveTargetId: string = topStep ? topStep.toDiagramId : tab.targetId;

      const activeTrail: DrilldownStep[] = isInTabDrilldown
        ? inTabTrail
        : deriveStaticBreadcrumbTrail(ir, tab.kind, tab.targetId, drilldownParentMap);

      const wrapWithBreadcrumb = (content: React.ReactNode) => {
        if (!content || activeTrail.length === 0) return content;
        const lastStep = activeTrail[activeTrail.length - 1];
        const backHostId = isInTabDrilldown ? tab.id : undefined;
        return (
          <div className="flex h-full min-h-0 flex-col">
            <nav
              aria-label={t('drilldown.trailAria')}
              className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-blue-200/80 bg-blue-50/70 px-3 py-1.5 text-[12px] text-slate-700"
            >
              <button
                type="button"
                onClick={() => handleDrilldownBackTo(activeTrail, activeTrail.length - 1, backHostId)}
                aria-label={t('drilldown.backToParentAria', { title: lastStep.fromDiagramTitle })}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200 bg-white px-2 py-0.5 text-[11.5px] font-semibold text-blue-700 shadow-2xs transition-colors duration-150 hover:bg-blue-600 hover:text-white cursor-pointer"
              >
                <ArrowLeft size={12} weight="bold" aria-hidden="true" />
                {t('drilldown.back')}
              </button>
              <ol className="flex min-w-0 items-center gap-1 whitespace-nowrap">
                {activeTrail.map((step, idx) => (
                  <React.Fragment key={`${step.fromDiagramId}-${step.fromNodeId}-${idx}`}>
                    <li>
                      <button
                        type="button"
                        onClick={() => handleDrilldownBackTo(activeTrail, idx, backHostId)}
                        className="rounded px-1.5 py-0.5 font-medium text-blue-800 transition-colors duration-150 hover:bg-blue-100 cursor-pointer"
                      >
                        {step.fromDiagramTitle}
                      </button>
                    </li>
                    <CaretRight size={11} className="shrink-0 text-slate-400" aria-hidden="true" />
                    <li className="text-[11.5px] text-slate-500">{step.fromNodeTitle}</li>
                    <CaretRight size={11} className="shrink-0 text-slate-400" aria-hidden="true" />
                  </React.Fragment>
                ))}
                <li className="font-semibold text-slate-900">{lastStep.toDiagramTitle}</li>
              </ol>
            </nav>
            <div className="relative min-h-0 flex-1">{content}</div>
          </div>
        );
      };

      let body: React.ReactNode = null;
      if (effectiveKind === 'graph') {
        const g = ir.graphs.find((x) => x.id === effectiveTargetId);
        if (!g) {
          body = (
            <div className="p-6 text-[13px] text-slate-500">
              {t('dialog.graphNotFound', { id: effectiveTargetId })}
            </div>
          );
        } else {
          body = (
            <GraphCanvas
              key={`graph:${g.id}`}
              graph={g}
              ir={ir}
              decisions={state.decisions}
              presets={ir.presets}
              activePreset={state.activePreset}
              metrics={activeMetrics}
              renderMode={state.renderMode}
              comments={comments.comments}
              showResolved={showResolved}
              selectedTarget={selectedTarget}
              focusRequest={focusRequest}
              onSelectTarget={handleSelectTarget}
              onInspectTarget={handleInspectTarget}
              onJumpRef={handleJumpRef}
              onDrilldown={(fromG, fromN, ref) => handleDrilldown(fromG, fromN, ref, tab.id)}
              onOpenTableFilter={handleOpenTableFilter}
              onChangeDecision={handleChangeDecision}
              onApplyPreset={handleApplyPreset}
              onToggleRenderMode={handleToggleRenderMode}
              onToggleShowResolved={() => setShowResolved((v) => !v)}
              onCopyText={handleCopyWithToast}
            />
          );
        }
      } else if (effectiveKind === 'timeline') {
        const tl = ir.timelines.find((x) => x.id === effectiveTargetId);
        body = tl ? (
          <TimelineView
            key={`timeline:${tl.id}`}
            timeline={tl}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            selectedTarget={selectedTarget}
            onJumpRef={handleJumpRef}
            onSelectTarget={handleSelectTarget}
            onInspectTarget={handleInspectTarget}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
          />
        ) : null;
      } else if (effectiveKind === 'er') {
        const e = ir.ers.find((x) => x.id === effectiveTargetId);
        body = e ? (
          <ErCanvas
            key={`er:${e.id}`}
            er={e}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            selectedTarget={selectedTarget}
            focusRequest={focusRequest}
            onSelectTarget={handleSelectTarget}
            onInspectTarget={handleInspectTarget}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
          />
        ) : null;
      } else if (effectiveKind === 'sequence') {
        const s = ir.sequences.find((x) => x.id === effectiveTargetId);
        body = s ? (
          <SequenceView
            key={`seq:${s.id}`}
            sequence={s}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            selectedTarget={selectedTarget}
            onJumpRef={handleJumpRef}
            onSelectTarget={handleSelectTarget}
            onInspectTarget={handleInspectTarget}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
          />
        ) : null;
      } else if (effectiveKind === 'table') {
        const tb = ir.tables.find((x) => x.id === effectiveTargetId);
        body = tb ? (
          <TableView
            key={`table:${tb.id}`}
            table={tb}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            selectedTarget={selectedTarget}
            selectedGraphNode={selectedGraphNode}
            refFilter={tableRefFilters[tb.id] ?? null}
            onJumpRef={handleJumpRef}
            onApplyRefFilter={handleOpenTableFilter}
            onClearRefFilter={() => handleClearTableRefFilter(tb.id)}
            onSelectTarget={handleSelectTarget}
            onInspectTarget={handleInspectTarget}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
            onCreateIssue={handleCreateIssue}
            onCopyText={handleCopyWithToast}
          />
        ) : null;
      } else if (effectiveKind === 'doc') {
        const d = ir.docs.find((x) => x.id === effectiveTargetId);
        body = d ? (
          <DocView
            key={`doc:${d.id}`}
            doc={d}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            issues={bundle.issues?.issues ?? []}
            selectedTarget={selectedTarget}
            onJumpRef={handleJumpRef}
            onSelectTarget={handleSelectTarget}
            onInspectTarget={handleInspectTarget}
            onChangeDecision={handleChangeDecision}
            onApplyPreset={handleApplyPreset}
            onToggleRenderMode={handleToggleRenderMode}
            onCopyText={handleCopyWithToast}
          />
        ) : null;
      } else if (effectiveKind === 'board') {
        const bd = (ir.boards ?? []).find((x) => x.id === effectiveTargetId);
        body = bd ? (
          <BoardView
            key={`board:${bd.id}`}
            board={bd}
            ir={ir}
            decisions={state.decisions}
            issues={bundle.issues?.issues ?? []}
            onJumpRef={handleJumpRef}
            onCreateIssue={handleCreateIssue}
            onUpdateIssue={handleUpdateIssue}
            onDeleteIssue={handleDeleteIssue}
          />
        ) : null;
      } else if (effectiveKind === 'ui') {
        const u = (ir.uis ?? []).find((x) => x.id === effectiveTargetId);
        body = u ? (
          <UiCanvas
            key={`ui:${u.id}`}
            ui={u}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            showResolved={showResolved}
            selectedTarget={selectedTarget}
            focusRequest={focusRequest}
            onSelectTarget={handleSelectTarget}
            onInspectTarget={handleInspectTarget}
            onJumpRef={handleJumpRef}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
            onCopyText={handleCopyWithToast}
          />
        ) : null;
      }
      return wrapWithBreadcrumb(body);
    },
    [
      bundle,
      activeMetrics,
      showResolved,
      selectedTarget,
      focusRequest,
      selectedGraphNode,
      tableRefFilters,
      tabDrilldowns,
      drilldownParentMap,
      handleDrilldown,
      handleDrilldownBackTo,
      handleSelectTarget,
      handleInspectTarget,
      handleJumpRef,
      handleOpenTableFilter,
      handleClearTableRefFilter,
      handleChangeDecision,
      handleApplyPreset,
      handleCreateIssue,
      handleUpdateIssue,
      handleDeleteIssue,
      handleToggleRenderMode,
      handleCopyWithToast,
      t,
    ]
  );

  if (loading) {
    return (
      <div className="flex h-screen flex-col bg-[#F3F5F8]">
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4">
          <div className="flex items-center gap-3">
            <div className="h-5 w-12 animate-pulse rounded bg-slate-200" />
            <div className="h-5 w-48 animate-pulse rounded bg-slate-100" />
          </div>
          <div className="h-7 w-24 animate-pulse rounded-lg bg-slate-100" />
        </div>
        <div className="flex flex-1 overflow-hidden">
          <div className="hidden w-[248px] shrink-0 border-r border-slate-200 bg-white p-4 space-y-3 lg:block">
            <div className="h-6 w-24 animate-pulse rounded bg-slate-100" />
            <div className="h-8 w-full animate-pulse rounded-lg bg-slate-100" />
            <div className="h-8 w-full animate-pulse rounded-lg bg-slate-100" />
            <div className="h-8 w-full animate-pulse rounded-lg bg-slate-100" />
          </div>
          <div className="flex-1 p-6">
            <div className="h-full w-full animate-pulse rounded-xl bg-white/60" />
          </div>
        </div>
      </div>
    );
  }

  const standaloneBadgeLabel =
    standaloneSource?.mode === 'fsa-rw'
      ? t('standalone.badgeLocalRw')
      : standaloneSource?.mode === 'fsa-ro' || standaloneSource?.mode === 'files-ro'
        ? t('standalone.badgeLocalRo')
        : t('standalone.badgeBuiltIn');

  return (
    <Tooltip.Provider delay={300}>
      <div
        onDragEnter={handleWindowDragEnter}
        onDragOver={handleWindowDragOver}
        onDragLeave={handleWindowDragLeave}
        onDrop={(ev) => void handleDropStandaloneFolder(ev)}
        className="relative flex h-screen flex-col overflow-hidden bg-[#F3F5F8] text-slate-900"
      >
        {standalone && (
          <input
            ref={bindFolderInput}
            type="file"
            multiple
            onChange={(ev) => void handleFolderInputChange(ev)}
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
          />
        )}
        {standalone && dragOverWindow && (
          <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-slate-900/20 p-6 backdrop-blur-[2px]">
            <div className="flex max-w-md flex-col items-center gap-2.5 rounded-2xl border-2 border-dashed border-blue-500 bg-white/95 px-8 py-7 text-center shadow-xl">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <FolderOpen size={22} weight="duotone" aria-hidden="true" />
              </div>
              <div className="text-[14px] font-semibold text-slate-900">
                {t('standalone.dropActive')}
              </div>
              <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-700">
                <ShieldCheck size={14} weight="fill" className="shrink-0" aria-hidden="true" />
                <span>{t('standalone.privacyShort')}</span>
              </div>
            </div>
          </div>
        )}

        {/* Ultra-Clean Single-Row Header (48px) */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-2.5 sm:px-3">
          {/* Left: Outline Toggle + Wordmark + Workspace Switcher */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden sm:gap-2">
            {bundle && !showWorkspaceHub && (
              <IconTooltip
                label={sidebarOpen ? t('header.collapseOutline') : t('header.expandOutline')}
                shortcutId="arch.toggleSidebar"
              >
                <button
                  type="button"
                  onClick={() => setSidebarOpen((v) => !v)}
                  aria-label={sidebarOpen ? t('header.collapseOutline') : t('header.expandOutline')}
                  aria-pressed={sidebarOpen}
                  className={[
                    'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors duration-150 cursor-pointer',
                    sidebarOpen
                      ? 'bg-slate-100 text-slate-900'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                  ].join(' ')}
                >
                  <SidebarSimple size={17} weight={sidebarOpen ? 'fill' : 'regular'} aria-hidden="true" />
                </button>
              </IconTooltip>
            )}

            <button
              type="button"
              onClick={() => setShowWorkspaceHub(true)}
              aria-label={t('header.backToHub')}
              className="shrink-0 rounded-md px-1 text-[16px] font-bold tracking-[-0.04em] text-slate-950 transition-colors duration-150 hover:bg-slate-100 cursor-pointer"
            >
              arch
            </button>

            <span className="hidden text-slate-300 select-none sm:inline">/</span>

            {/* Workspace Switcher */}
            <Menu.Root>
              <Menu.Trigger className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-lg px-1.5 text-[13px] font-medium text-slate-800 transition-colors duration-150 hover:bg-slate-100 sm:max-w-[300px] sm:px-2 md:max-w-[360px] cursor-pointer">
                <FolderOpen size={15} className="shrink-0 text-slate-500" aria-hidden="true" />
                <span className="min-w-0 truncate">
                  {bundle?.ir.meta.title ?? t('header.openWorkspace')}
                </span>
                <CaretDown size={12} className="shrink-0 text-slate-400" aria-hidden="true" />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner sideOffset={6} align="start" className="z-50">
                  <Menu.Popup className="w-80 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                    {standalone ? (
                      <>
                        <Menu.Item
                          onClick={handlePickFolder}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                        >
                          <FolderOpen size={15} className="text-blue-600" aria-hidden="true" />
                          {hasFsa
                            ? t('standalone.openLocalFolder')
                            : t('standalone.openLocalFolderReadOnly')}
                        </Menu.Item>
                        {hasFsa && (
                          <Menu.Item
                            onClick={() => {
                              setStandaloneInitTitle('');
                              setStandaloneInitDialog(true);
                            }}
                            className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                          >
                            <FolderPlus size={15} className="text-slate-500" aria-hidden="true" />
                            {t('standalone.initLocalFolder')}
                          </Menu.Item>
                        )}
                        <Menu.Item
                          onClick={() => void handleOpenPath(standaloneHelpers.showcasePath)}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                        >
                          <Sparkle size={15} className="text-amber-600" aria-hidden="true" />
                          {t('standalone.openBuiltInShowcase')}
                        </Menu.Item>
                        <div className="mx-1 mt-1.5 space-y-1 rounded-lg border border-emerald-200/80 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] leading-snug text-emerald-900">
                          <div className="flex items-start gap-1.5">
                            <ShieldCheck
                              size={14}
                              weight="fill"
                              className="mt-0.5 shrink-0 text-emerald-600"
                              aria-hidden="true"
                            />
                            <span>{t('standalone.privacyHint')}</span>
                          </div>
                          {!hasFsa && (
                            <p className="pl-[20px] text-[10.5px] text-emerald-800/90">
                              {t('standalone.fallbackPickerNote')}
                            </p>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        <Menu.Item
                          onClick={() => setBrowserDialog({ open: true, tab: 'discover' })}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                        >
                          <Compass size={15} className="text-blue-600" aria-hidden="true" />
                          {capabilities?.nativePicker === false
                            ? t('header.browseServerOrDiscover')
                            : t('header.browseOrDiscover')}
                        </Menu.Item>
                        {capabilities?.nativePicker !== false && (
                          <Menu.Item
                            onClick={handlePickFolder}
                            className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                          >
                            <FolderOpen size={15} className="text-slate-600" aria-hidden="true" />
                            {capabilities?.platform === 'macos'
                              ? t('header.systemFolderPickerFinder')
                              : t('header.systemFolderPicker')}
                          </Menu.Item>
                        )}
                        <Menu.Item
                          onClick={() => setOpenDialog(true)}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                        >
                          <Plus size={15} className="text-slate-600" aria-hidden="true" />
                          {t('header.openByPath')}
                        </Menu.Item>
                      </>
                    )}
                    {!standalone && recent.length > 0 && (
                      <>
                        <div className="my-1 border-t border-slate-100 px-2.5 pt-2 text-[12px] font-medium text-slate-400">
                          {t('header.recentWorkspaces')}
                        </div>
                        {recent.map((r) => (
                          <div key={r.path} className="group flex items-center gap-1 rounded-lg pr-1 hover:bg-slate-100">
                            <Menu.Item
                              onClick={() => handleOpenPath(r.path)}
                              className="flex min-w-0 flex-1 flex-col rounded-lg px-2.5 py-1.5 text-[13px] data-[highlighted]:bg-slate-100 cursor-pointer"
                            >
                              <span className="flex items-center gap-1.5">
                                <span
                                  className={[
                                    'truncate font-medium',
                                    r.exists === false ? 'text-slate-400 line-through' : 'text-slate-800',
                                  ].join(' ')}
                                >
                                  {r.title}
                                </span>
                                {r.exists === false && (
                                  <span className="shrink-0 rounded bg-amber-50 px-1 py-0.2 text-[10px] font-medium text-amber-700">
                                    {t('header.stalePath')}
                                  </span>
                                )}
                              </span>
                              <span className="truncate font-mono text-[12px] text-slate-400">
                                {r.path}
                              </span>
                            </Menu.Item>
                            <button
                              type="button"
                              aria-label={t('header.removeRecentAria', { title: r.title })}
                              onClick={(ev) => void handleRemoveRecent(r.path, ev)}
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash size={13} aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                      </>
                    )}
                    {bundle && !showWorkspaceHub && (
                      <>
                        <div className="my-1 border-t border-slate-100" />
                        <Menu.Item
                          onClick={() => {
                            setInspectorOpen(false);
                            setCommentsOpen(false);
                            setShowWorkspaceHub(true);
                          }}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                        >
                          <SignOut size={15} className="text-slate-500" aria-hidden="true" />
                          {t('header.exitToHub')}
                        </Menu.Item>
                      </>
                    )}
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>

            {standalone && bundle && !showWorkspaceHub && standaloneSource && (
              <span className="hidden items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 md:inline-flex">
                {standaloneBadgeLabel}
              </span>
            )}
          </div>

          {/* Right: Workspace Actions + Language Toggle */}
          <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
            <IconTooltip
              label={t('palette.triggerTooltip')}
              shortcut={{ key: 'k', mod: true }}
            >
              <CommandPaletteTriggerButton
                compact={mcp}
                placeholder={t('palette.triggerPlaceholder')}
                ariaLabel={t('palette.triggerAria', { key: shortcutPaletteKey })}
              />
            </IconTooltip>

            {bundle && !showWorkspaceHub && (
              <>
                {mcp && (
                  <>
                    <IconTooltip label={t('mcp.refreshTooltip')} shortcutId="arch.refreshWorkspace">
                      <button
                        type="button"
                        disabled={refreshingMcp}
                        aria-busy={refreshingMcp}
                        aria-label={t('common.refresh')}
                        onClick={() => void handleRefreshMcp()}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
                      >
                        <ArrowsClockwise
                          size={15}
                          className={refreshingMcp ? 'animate-spin text-blue-600' : undefined}
                          aria-hidden="true"
                        />
                      </button>
                    </IconTooltip>
                    {mcpCaps.openLinks && mcpStudioUrl && (
                      <IconTooltip label={t('mcp.openInStudioTooltip')}>
                        <button
                          type="button"
                          aria-label={t('mcp.openInStudioTooltip')}
                          onClick={() => void openExternalUrl(mcpHelpers.getStudioUrl() ?? mcpStudioUrl)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
                        >
                          <ArrowSquareOut size={15} aria-hidden="true" />
                        </button>
                      </IconTooltip>
                    )}
                  </>
                )}

                {standalone &&
                  (standaloneSource?.mode === 'fsa-rw' || standaloneSource?.mode === 'fsa-ro') && (
                    <IconTooltip
                      label={t('header.refreshLocalTooltip')}
                      shortcutId="arch.refreshWorkspace"
                    >
                      <button
                        type="button"
                        disabled={refreshingLocal}
                        aria-busy={refreshingLocal}
                        aria-label={t('common.refresh')}
                        onClick={() => void handleRefreshStandaloneLocal()}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
                      >
                        <ArrowsClockwise
                          size={15}
                          className={refreshingLocal ? 'animate-spin text-blue-600' : undefined}
                          aria-hidden="true"
                        />
                      </button>
                    </IconTooltip>
                  )}

                {bundle.ir.diagnostics.length > 0 && (() => {
                  const hasErrors = bundle.ir.diagnostics.some((d) => d.severity === 'error');
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        setDiagnosticFilter('all');
                        setDiagnosticsOpen(true);
                      }}
                      aria-label={t('header.diagnosticsAria', { count: bundle.ir.diagnostics.length })}
                      className={[
                        'inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[12px] font-medium tabular-nums transition-colors duration-150 cursor-pointer',
                        hasErrors
                          ? 'border-rose-200 bg-rose-50 text-rose-800 hover:border-rose-300 hover:bg-rose-100'
                          : 'border-amber-200 bg-amber-50 text-amber-800 hover:border-amber-300 hover:bg-amber-100',
                      ].join(' ')}
                    >
                      <WarningCircle size={14} weight="fill" aria-hidden="true" />
                      {t('header.diagnosticsCount', { count: bundle.ir.diagnostics.length })}
                    </button>
                  );
                })()}

                {/* Saved & Preset Layouts Menu */}
                <Menu.Root>
                  <Menu.Trigger className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[13px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 cursor-pointer">
                    <Layout size={15} className="text-slate-500" aria-hidden="true" />
                    <span className="hidden sm:inline">{t('header.layouts')}</span>
                    <CaretDown size={11} className="text-slate-400" aria-hidden="true" />
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Positioner sideOffset={6} align="end" className="z-50">
                      <Menu.Popup className="w-72 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                        <Menu.Item
                          disabled={!splitTree}
                          onClick={handleRequestSaveLayout}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-blue-700 data-[highlighted]:bg-blue-50 cursor-pointer"
                        >
                          <FloppyDisk size={15} aria-hidden="true" />
                          {t('header.saveCurrentLayout')}
                        </Menu.Item>

                        {(() => {
                          const curSaved = (bundle.state.savedLayouts ?? []).find(
                            (l) => l.id === activeLayoutId
                          );
                          if (!curSaved || !splitTree) return null;
                          return (
                            <Menu.Item
                              onClick={() => handleOverwriteSavedLayout(curSaved)}
                              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                            >
                              <ArrowsClockwise size={15} className="text-slate-500" aria-hidden="true" />
                              <span className="truncate">
                                {t('header.overwriteLayout', { name: curSaved.name })}
                              </span>
                            </Menu.Item>
                          );
                        })()}

                        {(bundle.state.savedLayouts ?? []).length > 0 && (
                          <>
                            <div className="my-1 border-t border-slate-100 px-2.5 pt-2 text-[12px] font-medium text-slate-400">
                              {t('header.savedLayouts')}
                            </div>
                            {(bundle.state.savedLayouts ?? []).map((ly) => (
                              <div
                                key={ly.id}
                                className="group flex items-center gap-1 rounded-lg pr-1 hover:bg-slate-100"
                              >
                                <Menu.Item
                                  onClick={() => handleOpenSavedLayout(ly)}
                                  className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                                >
                                  <span className="inline-flex min-w-0 items-center gap-2">
                                    <BookmarkSimple
                                      size={14}
                                      weight={activeLayoutId === ly.id ? 'fill' : 'regular'}
                                      className={
                                        activeLayoutId === ly.id
                                          ? 'shrink-0 text-blue-600'
                                          : 'shrink-0 text-slate-400'
                                      }
                                      aria-hidden="true"
                                    />
                                    <span className="truncate">{ly.name}</span>
                                  </span>
                                  {activeLayoutId === ly.id && (
                                    <Check size={14} className="shrink-0 text-blue-600" aria-hidden="true" />
                                  )}
                                </Menu.Item>
                                <button
                                  type="button"
                                  aria-label={t('header.renameLayoutAria', { name: ly.name })}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    setRenameLayoutTarget(ly);
                                    setRenameLayoutDraft(ly.name);
                                  }}
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-white hover:text-slate-900 cursor-pointer"
                                >
                                  <PencilSimple size={12} aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={t('header.deleteLayoutAria', { name: ly.name })}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    void handleDeleteSavedLayout(ly);
                                  }}
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                                >
                                  <Trash size={12} aria-hidden="true" />
                                </button>
                              </div>
                            ))}
                          </>
                        )}

                        {bundle.ir.views.length > 0 && (
                          <>
                            <div className="my-1 border-t border-slate-100 px-2.5 pt-2 text-[12px] font-medium text-slate-400">
                              {t('header.dslPresetLayouts')}
                            </div>
                            {bundle.ir.views.map((v) => (
                              <Menu.Item
                                key={v.id}
                                onClick={() => handleOpenViewPreset(v)}
                                className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                              >
                                <span className="inline-flex min-w-0 items-center gap-2">
                                  <Layout size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
                                  <span className="truncate">{v.title}</span>
                                </span>
                                {activeLayoutId === `dsl:${v.id}` && (
                                  <Check size={14} className="shrink-0 text-blue-600" aria-hidden="true" />
                                )}
                              </Menu.Item>
                            ))}
                          </>
                        )}
                      </Menu.Popup>
                    </Menu.Positioner>
                  </Menu.Portal>
                </Menu.Root>

                <IconTooltip label={t('header.exportZipTooltip')}>
                  <button
                    type="button"
                    disabled={exportingZip}
                    aria-busy={exportingZip}
                    onClick={() => handleExportProjectZip(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[13px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                  >
                    {exportingZip ? (
                      <CircleNotch size={15} className="animate-spin text-blue-600" aria-hidden="true" />
                    ) : (
                      <FileArchive size={15} className="text-slate-600" aria-hidden="true" />
                    )}
                    <span className="hidden sm:inline">
                      {exportingZip ? t('header.exporting') : t('header.export')}
                    </span>
                  </button>
                </IconTooltip>

                <IconTooltip
                  label={t('shortcuts.toggleInspector')}
                  shortcutId="arch.toggleInspector"
                >
                  <button
                    type="button"
                    onClick={handleToggleInspector}
                    aria-label={t('shortcuts.toggleInspector')}
                    aria-pressed={inspectorOpen}
                    className={[
                      'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2 text-[13px] font-medium transition-colors duration-150 cursor-pointer',
                      inspectorOpen
                        ? 'border-blue-200 bg-blue-50 text-blue-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                    ].join(' ')}
                  >
                    <Info
                      size={15}
                      weight={inspectorOpen ? 'fill' : 'regular'}
                      aria-hidden="true"
                    />
                    <span className="hidden xl:inline">{t('header.inspector')}</span>
                  </button>
                </IconTooltip>

                <IconTooltip
                  label={t('shortcuts.toggleComments')}
                  shortcutId="arch.toggleComments"
                >
                  <button
                    type="button"
                    onClick={handleToggleComments}
                    aria-pressed={commentsOpen}
                    className={[
                      'relative inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-medium transition-colors duration-150 cursor-pointer',
                      commentsOpen
                        ? 'border-blue-200 bg-blue-50 text-blue-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                    ].join(' ')}
                  >
                    <ChatCircleDots
                      size={15}
                      weight={commentsOpen ? 'fill' : 'regular'}
                      aria-hidden="true"
                    />
                    <span className="hidden sm:inline">{t('header.allComments')}</span>
                    {openCommentsCount > 0 && (
                      <span className="rounded-full bg-rose-50 px-1.5 py-0.2 text-[11px] font-semibold text-rose-700 tabular-nums">
                        {openCommentsCount}
                      </span>
                    )}
                  </button>
                </IconTooltip>

                <Menu.Root>
                  <Menu.Trigger
                    aria-label={t('header.moreActions')}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors duration-150 hover:bg-slate-50 cursor-pointer"
                  >
                    {busyAction ? (
                      <CircleNotch size={15} className="animate-spin text-blue-600" aria-hidden="true" />
                    ) : (
                      <DotsThree size={18} weight="bold" aria-hidden="true" />
                    )}
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Positioner sideOffset={6} align="end" className="z-50">
                      <Menu.Popup className="w-60 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                        <Menu.Item
                          onClick={() => setShowResolved((v) => !v)}
                          className="flex items-center justify-between rounded-lg px-2.5 py-2 text-[13px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                        >
                          <span>{t('header.showResolvedComments')}</span>
                          {showResolved && <Check size={14} className="text-blue-600" aria-hidden="true" />}
                        </Menu.Item>

                        <Menu.Item
                          disabled={exportingZip}
                          onClick={() => handleExportProjectZip(true)}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-blue-700 data-[highlighted]:bg-blue-50 cursor-pointer"
                        >
                          <FileArchive size={15} className="text-blue-600" aria-hidden="true" />
                          {t('header.exportProjectZip')}
                        </Menu.Item>

                        <Menu.Item
                          disabled={exportingZip}
                          onClick={() => handleExportProjectZip(false)}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                        >
                          <DownloadSimple size={15} className="text-slate-500" aria-hidden="true" />
                          {t('header.exportProjectZipText')}
                        </Menu.Item>

                        <Menu.Item
                          disabled={busyAction}
                          onClick={handleExportMd}
                          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                        >
                          <DownloadSimple size={15} className="text-slate-500" aria-hidden="true" />
                          {t('header.exportSingleMarkdown')}
                        </Menu.Item>

                        {bundle.ir.files.length > 0 && (
                          <>
                            <div className="my-1 border-t border-slate-100 px-2.5 pt-2 text-[12px] font-medium text-slate-400">
                              {t('header.viewDslSource')}
                            </div>
                            {bundle.ir.files.map((f) => (
                              <Menu.Item
                                key={f.relPath}
                                onClick={() => handleOpenSource(f.relPath)}
                                className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                              >
                                <span className="inline-flex min-w-0 items-center gap-1.5">
                                  <FileCode size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
                                  <span className="truncate font-mono text-[12px]">{f.relPath}</span>
                                </span>
                                <span className="shrink-0 text-[12px] text-slate-400 tabular-nums">
                                  {t('common.lines', { count: f.lines })}
                                </span>
                              </Menu.Item>
                            ))}
                          </>
                        )}
                      </Menu.Popup>
                    </Menu.Positioner>
                  </Menu.Portal>
                </Menu.Root>
              </>
            )}

            {/* Agent Collaboration & Skill Download Menu (works on Hub, Desktop, Server, and WASM) */}
            <Menu.Root>
              <Menu.Trigger
                aria-label={t('header.agentMenuAria')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[13px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-950 cursor-pointer"
              >
                <Robot size={15} className="text-blue-600" aria-hidden="true" />
                <span className="hidden sm:inline">{t('header.agentMenu')}</span>
                <CaretDown size={12} className="text-slate-400" aria-hidden="true" />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner sideOffset={6} align="end" className="z-50">
                  <Menu.Popup className="w-72 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                    {bundle && !showWorkspaceHub && (
                      <>
                        {mcp && mcpCaps.message && (
                          <Menu.Item
                            disabled={sendingMcpHandoff}
                            onClick={() => void handleSendMcpHandoff()}
                            className="flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-slate-800 data-[highlighted]:bg-blue-50 cursor-pointer"
                          >
                            {sendingMcpHandoff ? (
                              <CircleNotch
                                size={15}
                                className="mt-0.5 shrink-0 animate-spin text-blue-600"
                                aria-hidden="true"
                              />
                            ) : (
                              <PaperPlaneTilt
                                size={15}
                                className="mt-0.5 shrink-0 text-blue-600"
                                aria-hidden="true"
                              />
                            )}
                            <div className="min-w-0">
                              <div className="text-[13px] font-medium text-blue-700">
                                {sendingMcpHandoff ? t('mcp.sendingToChat') : t('mcp.sendToChatTitle')}
                              </div>
                              <div className="mt-0.5 text-[11.5px] text-slate-500">
                                {t('mcp.sendToChatDesc')}
                              </div>
                            </div>
                          </Menu.Item>
                        )}
                        <Menu.Item
                          onClick={handleCopyAgentHandoff}
                          className="flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-slate-800 data-[highlighted]:bg-blue-50 cursor-pointer"
                        >
                          <Copy size={15} className="mt-0.5 shrink-0 text-blue-600" aria-hidden="true" />
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-blue-700">
                              {t('header.agentHandoffTitle')}
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-slate-500">
                              {t('header.agentHandoffDesc', {
                                comments: openCommentsCount,
                                issues: openIssuesCount,
                              })}
                            </div>
                          </div>
                        </Menu.Item>
                        <div className="my-1 border-t border-slate-100" />
                      </>
                    )}

                    <div className="px-2.5 pt-1 pb-1 text-[11.5px] font-medium text-slate-400">
                      {t('header.agentSectionSkill')}
                    </div>

                    <Menu.Item
                      onClick={handleDownloadSkillMd}
                      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                    >
                      <DownloadSimple size={15} className="text-slate-500" aria-hidden="true" />
                      <span>{t('header.downloadSkillMd')}</span>
                    </Menu.Item>

                    <Menu.Item
                      onClick={handleDownloadSkillZip}
                      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                    >
                      <FileArchive size={15} className="text-slate-500" aria-hidden="true" />
                      <span>{t('header.downloadSkillZip')}</span>
                    </Menu.Item>

                    <Menu.Item
                      onClick={handleCopySkillInstallCmd}
                      className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-slate-700 data-[highlighted]:bg-slate-100 cursor-pointer"
                    >
                      <TerminalWindow size={15} className="text-slate-500" aria-hidden="true" />
                      <span className="font-mono text-[12px]">{t('header.copySkillInstallCmd')}</span>
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>

            {/* Keyboard Shortcuts Trigger */}
            <IconTooltip
              label={t('shortcuts.modalTitle')}
              shortcut={{ key: '/', mod: true }}
            >
              <ShortcutsTriggerButton
                ariaLabel={t('shortcuts.triggerAria', { key: shortcutHelpKey })}
              />
            </IconTooltip>

            {/* Theme Switcher (Light / Dark / System) */}
            <Menu.Root>
              <Menu.Trigger
                aria-label="切换明暗主题"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
              >
                {resolvedTheme === 'dark' ? (
                  <Moon size={15} weight="duotone" className="text-blue-400" aria-hidden="true" />
                ) : (
                  <Sun size={15} weight="duotone" className="text-amber-500" aria-hidden="true" />
                )}
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner sideOffset={6} align="end" className="z-50">
                  <Menu.Popup className="w-40 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                    {(
                      [
                        { id: 'light', label: '浅色主题', Icon: Sun },
                        { id: 'dark', label: '暗色主题', Icon: Moon },
                        { id: 'system', label: '跟随系统', Icon: Monitor },
                      ] as const
                    ).map(({ id, label, Icon }) => (
                      <Menu.Item
                        key={id}
                        onClick={() => setThemePref(id)}
                        className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Icon size={14} className="text-slate-500" aria-hidden="true" />
                          {label}
                        </span>
                        {themePref === id && (
                          <Check size={13} className="text-blue-600" aria-hidden="true" />
                        )}
                      </Menu.Item>
                    ))}
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>

            {/* Compact Bilingual Toggle (EN / 中文) */}
            <IconTooltip label={t('lang.switchTooltip')}>
              <button
                type="button"
                onClick={toggleLocale}
                aria-label={t('lang.switchAria')}
                data-locale={locale}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[12px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-950 cursor-pointer"
              >
                <Translate size={14} className="text-slate-500" aria-hidden="true" />
                <span>{t('lang.toggleLabel')}</span>
              </button>
            </IconTooltip>
          </div>
        </header>

        {/* Main Body */}
        {!bundle || showWorkspaceHub ? (
          <main className="flex flex-1 flex-col items-center justify-center overflow-y-auto p-6">
            <div
              className={[
                'w-full max-w-xl rounded-2xl border bg-white p-7 shadow-xs transition-colors duration-150',
                dragOverWindow ? 'border-blue-500 ring-2 ring-blue-500/20 bg-blue-50/30' : 'border-slate-200',
              ].join(' ')}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white">
                    <TreeStructure size={20} aria-hidden="true" />
                  </div>
                  <div>
                    <h1 className="text-[16px] font-semibold text-slate-900">{t('hub.title')}</h1>
                    <p className="mt-0.5 text-[13px] text-slate-500">
                      {standalone ? (
                        t('hub.standaloneDesc')
                      ) : (
                        <>
                          {t('hub.descBefore')}
                          <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[12px]">
                            .arch
                          </code>
                          {t('hub.descAfter')}
                        </>
                      )}
                    </p>
                  </div>
                </div>
                {bundle && (
                  <button
                    type="button"
                    onClick={() => setShowWorkspaceHub(false)}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 cursor-pointer"
                  >
                    {t('hub.continueCurrent')}
                  </button>
                )}
              </div>

              {standalone ? (
                <>
                  <div className="mt-5 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={handlePickFolder}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                    >
                      <FolderOpen size={15} aria-hidden="true" />
                      {hasFsa
                        ? t('standalone.openLocalFolder')
                        : t('standalone.openLocalFolderReadOnly')}
                    </button>
                    {hasFsa && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => {
                          setStandaloneInitTitle('');
                          setStandaloneInitDialog(true);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 text-[13px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                      >
                        <FolderPlus size={15} aria-hidden="true" />
                        {t('standalone.initLocalFolder')}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleOpenPath(standaloneHelpers.showcasePath)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 text-[13px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                    >
                      <Sparkle size={15} className="text-amber-600" aria-hidden="true" />
                      {t('standalone.openBuiltInShowcase')}
                    </button>
                  </div>

                  {/* Drag-and-drop & Local WASM Privacy Hint */}
                  <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-3 text-[12px] text-slate-600">
                    <div className="flex items-center gap-2">
                      <FolderOpen size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
                      <span>
                        {dragOverWindow ? t('standalone.dropActive') : t('standalone.dropHint')}
                      </span>
                    </div>
                    <div className="mt-2 flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-700">
                      <ShieldCheck size={14} weight="fill" className="shrink-0" aria-hidden="true" />
                      <span>{t('standalone.privacyHint')}</span>
                    </div>
                    {!hasFsa && (
                      <p className="mt-1.5 pl-[20px] text-[11px] leading-relaxed text-slate-500">
                        {t('standalone.fallbackPickerNote')}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <div className="mt-5 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setBrowserDialog({ open: true, tab: 'browse' })}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-slate-800 cursor-pointer"
                  >
                    <FolderOpen size={15} aria-hidden="true" />
                    {capabilities?.nativePicker === false
                      ? t('hub.browseServerDir')
                      : t('hub.browseDir')}
                  </button>
                  {capabilities?.nativePicker !== false && (
                    <button
                      type="button"
                      onClick={handlePickFolder}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 text-[13px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 cursor-pointer"
                    >
                      <Compass size={15} aria-hidden="true" />
                      {t('hub.systemPicker')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setOpenDialog(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 text-[13px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 cursor-pointer"
                  >
                    <Plus size={15} aria-hidden="true" />
                    {t('hub.enterPath')}
                  </button>
                </div>
              )}

              {!standalone && recent.length > 0 && (
                <div className="mt-6 border-t border-slate-200 pt-4">
                  <div className="mb-2 text-[12px] font-semibold text-slate-500">
                    {t('hub.recentTitle')}
                  </div>
                  <div className="divide-y divide-slate-100">
                    {recent.map((r) => (
                      <div
                        key={r.path}
                        className="flex items-center justify-between gap-2 py-2 -mx-2 px-2 rounded-lg transition-colors duration-150 hover:bg-slate-50"
                      >
                        <button
                          type="button"
                          onClick={() => handleOpenPath(r.path)}
                          className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span
                                className={[
                                  'truncate text-[13px] font-medium',
                                  r.exists === false ? 'text-slate-400 line-through' : 'text-slate-900',
                                ].join(' ')}
                              >
                                {r.title}
                              </span>
                              {r.exists === false && (
                                <span className="shrink-0 rounded bg-amber-50 px-1.5 py-0.2 text-[10.5px] font-medium text-amber-700">
                                  {t('hub.pathNotFound')}
                                </span>
                              )}
                            </div>
                            <div className="truncate font-mono text-[12px] text-slate-400">{r.path}</div>
                          </div>
                          <span className="shrink-0 text-[12px] font-medium text-blue-700">
                            {t('common.open')}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={t('header.removeRecentAria', { title: r.title })}
                          onClick={(ev) => void handleRemoveRecent(r.path, ev)}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash size={14} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!standalone && (loadingHubDiscover || (hubDiscovered && hubDiscovered.length > 0)) && (
                <div className="mt-6 border-t border-slate-200 pt-4">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-slate-500">
                      {t('hub.discoveredTitle')}
                    </span>
                    {hubDiscovered && hubDiscovered.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setBrowserDialog({ open: true, tab: 'discover' })}
                        className="text-[12px] font-medium text-blue-700 hover:underline cursor-pointer"
                      >
                        {t('hub.viewAllCount', { count: hubDiscovered.length })}
                      </button>
                    )}
                  </div>
                  {loadingHubDiscover && !hubDiscovered ? (
                    <div className="space-y-2 py-1" aria-label={t('hub.discoveringAria')}>
                      {[0, 1, 2].map((k) => (
                        <div key={k} className="space-y-1.5 py-1.5">
                          <div className="h-3.5 w-40 animate-pulse rounded bg-slate-200/80" />
                          <div className="h-3 w-64 animate-pulse rounded bg-slate-100" />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {(hubDiscovered ?? []).slice(0, 5).map((ws) => (
                        <button
                          key={ws.path}
                          type="button"
                          onClick={() => handleOpenPath(ws.path)}
                          className="flex w-full items-center justify-between gap-3 py-2.5 text-left transition-colors duration-150 hover:bg-slate-50 -mx-2 px-2 rounded-lg cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-[13px] font-medium text-slate-900">
                                {ws.title}
                              </span>
                              <span className="shrink-0 rounded-full bg-blue-50 px-1.5 py-0.2 text-[10.5px] font-medium text-blue-700 tabular-nums">
                                {t('common.archFilesCount', { count: ws.archFileCount })}
                              </span>
                            </div>
                            <div className="truncate font-mono text-[12px] text-slate-400">
                              {ws.displayPath}
                            </div>
                          </div>
                          <span className="shrink-0 text-[12px] font-medium text-blue-700">
                            {t('common.open')}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </main>
        ) : (
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            {/* Pure Left Outline Sidebar */}
            <StudioSidebar
              open={sidebarOpen}
              onCloseMobile={() => {
                if (window.innerWidth < 768) setSidebarOpen(false);
              }}
              ir={bundle.ir}
              activeTabId={activeTabId}
              openTabIds={openTabIds}
              onOpenItem={handleOpenWorkbenchItem}
              onOpenItemSplitRight={handleOpenWorkbenchItemSplitRight}
              onCopyText={handleCopyWithToast}
            />

            {/* Right Multi-Tab + Drag-to-Split Workbench */}
            <main className="min-w-0 flex-1 overflow-hidden">
              <SplitWorkbench
                tree={splitTree}
                activePaneId={activePaneId}
                ir={bundle.ir}
                onActivatePane={setActivePaneId}
                onSelectTab={(paneId, tabId) => {
                  setActivePaneId(paneId);
                  setSplitTree((prev) => (prev ? activateTabInTree(prev, paneId, tabId) : prev));
                }}
                onCloseTab={(paneId, tabId) => {
                  setTabDrilldowns((prev) => {
                    if (!(tabId in prev)) return prev;
                    const next = { ...prev };
                    delete next[tabId];
                    return next;
                  });
                  setSplitTree((prev) => {
                    if (!prev) return null;
                    const res = closeTabInTree(prev, paneId, tabId);
                    setActivePaneId(res.nextActivePaneId);
                    return res.tree;
                  });
                }}
                onCloseOtherTabs={(paneId, tabId) => {
                  setSplitTree((prev) => (prev ? closeOtherTabsInPane(prev, paneId, tabId) : prev));
                  setActivePaneId(paneId);
                }}
                onCloseRightTabs={(paneId, tabId) => {
                  setSplitTree((prev) => (prev ? closeTabsToRightInPane(prev, paneId, tabId) : prev));
                  setActivePaneId(paneId);
                }}
                onClosePane={(paneId) => {
                  setSplitTree((prev) => {
                    if (!prev) return null;
                    const res = closePaneInTree(prev, paneId);
                    setActivePaneId(res.nextActivePaneId);
                    return res.tree;
                  });
                }}
                onCopyText={handleCopyWithToast}
                onDropTab={(
                  sourcePaneId: string,
                  tabId: string,
                  targetPaneId: string,
                  zone: DropZone,
                  insertBeforeTabId?: string
                ) => {
                  setSplitTree((prev) => {
                    if (!prev) return null;
                    const res = moveOrSplitTabInTree(
                      prev,
                      sourcePaneId,
                      tabId,
                      targetPaneId,
                      zone,
                      insertBeforeTabId
                    );
                    setActivePaneId(res.activePaneId);
                    return res.tree;
                  });
                }}
                onResizeSplit={(splitId, ratio) => {
                  setSplitTree((prev) => (prev ? updateSplitRatio(prev, splitId, ratio) : prev));
                }}
                renderTabContent={renderTabContent}
              />
            </main>

            {/* Independent Element Inspector Drawer */}
            <InspectorDrawer
              open={inspectorOpen}
              onCloseDrawer={() => setInspectorOpen(false)}
              ir={bundle.ir}
              decisions={bundle.state.decisions}
              comments={bundle.comments.comments}
              showResolved={showResolved}
              onToggleShowResolved={() => setShowResolved((v) => !v)}
              selectedTarget={selectedTarget}
              submitting={busyAction}
              onCloseSelection={() => setSelectedTarget(null)}
              onLocateTarget={handleLocateCommentTarget}
              onAddComment={handleAddComment}
              onUpdateCommentBody={handleUpdateCommentBody}
              onToggleCommentStatus={handleToggleCommentStatus}
              onDeleteComment={handleDeleteComment}
              onJumpRef={handleJumpRef}
              onDrilldown={handleDrilldown}
              onOpenTableFilter={handleOpenTableFilter}
              onChangeDecision={handleChangeDecision}
              browserStorageMode={standalone && !standaloneSource?.writable}
              onExportCommentsJson={
                standalone &&
                !standaloneSource?.writable &&
                standaloneSource?.mode !== 'builtin'
                  ? handleExportCommentsJson
                  : undefined
              }
            />

            {/* Independent All Comments Drawer */}
            <CommentsDrawer
              open={commentsOpen}
              onClose={() => setCommentsOpen(false)}
              ir={bundle.ir}
              comments={bundle.comments.comments}
              selectedTarget={selectedTarget}
              onLocateTarget={handleLocateCommentTarget}
              onInspectTarget={(target) => {
                handleLocateCommentTarget(target);
                handleInspectTarget(target);
              }}
              onUpdateCommentBody={handleUpdateCommentBody}
              onToggleCommentStatus={handleToggleCommentStatus}
              onDeleteComment={handleDeleteComment}
              browserStorageMode={standalone && !standaloneSource?.writable}
              onImportCommentsJson={
                standalone &&
                !standaloneSource?.writable &&
                standaloneSource?.mode !== 'builtin'
                  ? handleTriggerImportCommentsJson
                  : undefined
              }
              onExportCommentsJson={
                standalone &&
                !standaloneSource?.writable &&
                standaloneSource?.mode !== 'builtin'
                  ? handleExportCommentsJson
                  : undefined
              }
            />
          </div>
        )}

        {/* Standalone Initialize Local Project Dialog */}
        {standalone && (
          <Dialog.Root open={standaloneInitDialog} onOpenChange={setStandaloneInitDialog}>
            <Dialog.Portal>
              <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[1px]" />
              <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
                <div className="flex items-center justify-between">
                  <Dialog.Title className="text-[14px] font-semibold text-slate-900">
                    {t('standalone.initDialogTitle')}
                  </Dialog.Title>
                  <Dialog.Close className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
                    <X size={15} aria-hidden="true" />
                  </Dialog.Close>
                </div>
                <p className="mt-1 text-[12px] text-slate-500">{t('standalone.initDialogDesc')}</p>
                <form
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    void handleInitStandaloneLocal();
                  }}
                >
                  <input
                    type="text"
                    autoFocus
                    value={standaloneInitTitle}
                    onChange={(e) => setStandaloneInitTitle(e.target.value)}
                    placeholder={t('standalone.initDialogPlaceholder')}
                    className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-2 text-[13px] text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                  <div className="mt-3 flex items-center gap-1.5 text-[11.5px] text-emerald-700">
                    <ShieldCheck size={14} weight="fill" className="shrink-0" aria-hidden="true" />
                    <span>{t('standalone.privacyShort')}</span>
                  </div>
                  <div className="mt-4 flex justify-end gap-2">
                    <Dialog.Close className="rounded-lg border border-slate-200 px-3 py-1.5 text-[13px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer">
                      {t('common.cancel')}
                    </Dialog.Close>
                    <button
                      type="submit"
                      disabled={busyAction}
                      aria-busy={busyAction}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                    >
                      {busyAction && <CircleNotch size={13} className="animate-spin" aria-hidden="true" />}
                      <FolderPlus size={14} aria-hidden="true" />
                      {t('standalone.initDialogConfirm')}
                    </button>
                  </div>
                </form>
              </Dialog.Popup>
            </Dialog.Portal>
          </Dialog.Root>
        )}

        {/* Rename Saved Layout Dialog (@base-ui/react/dialog) */}
        <Dialog.Root
          open={renameLayoutTarget !== null}
          onOpenChange={(open) => {
            if (!open) setRenameLayoutTarget(null);
          }}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[1px]" />
            <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
              <div className="flex items-center justify-between">
                <Dialog.Title className="text-[14px] font-semibold text-slate-900">
                  {t('dialog.renameLayoutTitle')}
                </Dialog.Title>
                <Dialog.Close className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
                  <X size={15} aria-hidden="true" />
                </Dialog.Close>
              </div>
              <form
                onSubmit={(ev) => {
                  ev.preventDefault();
                  if (!renameLayoutTarget || !renameLayoutDraft.trim()) return;
                  const target = renameLayoutTarget;
                  const nextName = renameLayoutDraft.trim();
                  setRenameLayoutTarget(null);
                  void handleRenameSavedLayout(target, nextName);
                }}
              >
                <input
                  type="text"
                  autoFocus
                  value={renameLayoutDraft}
                  onChange={(e) => setRenameLayoutDraft(e.target.value)}
                  placeholder={t('dialog.renameLayoutPlaceholder')}
                  className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-2 text-[13px] text-slate-900 focus:border-blue-500 focus:outline-none"
                />
                <div className="mt-4 flex justify-end gap-2">
                  <Dialog.Close className="rounded-lg border border-slate-200 px-3 py-1.5 text-[13px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer">
                    {t('common.cancel')}
                  </Dialog.Close>
                  <button
                    type="submit"
                    disabled={!renameLayoutDraft.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    {t('dialog.renameLayoutConfirm')}
                  </button>
                </div>
              </form>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Save Split Layout Dialog (@base-ui/react/dialog) */}
        <Dialog.Root open={saveLayoutDialog} onOpenChange={setSaveLayoutDialog}>
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[1px]" />
            <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
              <div className="flex items-center justify-between">
                <Dialog.Title className="text-[14px] font-semibold text-slate-900">
                  {t('dialog.saveLayoutTitle')}
                </Dialog.Title>
                <Dialog.Close className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
                  <X size={15} aria-hidden="true" />
                </Dialog.Close>
              </div>
              <p className="mt-1 text-[12px] text-slate-500">
                {t('dialog.saveLayoutDescBefore')}
                <code className="font-mono">.arch/state.json</code>
                {t('dialog.saveLayoutDescAfter')}
              </p>
              <form
                onSubmit={(ev) => {
                  ev.preventDefault();
                  handleConfirmSaveLayout();
                }}
              >
                <input
                  type="text"
                  autoFocus
                  value={saveLayoutName}
                  onChange={(e) => setSaveLayoutName(e.target.value)}
                  placeholder={t('dialog.saveLayoutPlaceholder')}
                  className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-2 text-[13px] text-slate-900 focus:border-blue-500 focus:outline-none"
                />
                {bundle &&
                  (bundle.state.savedLayouts ?? []).some(
                    (l) => l.name === saveLayoutName.trim()
                  ) && (
                    <p className="mt-1.5 text-[12px] text-amber-700">
                      {t('dialog.saveLayoutExistsWarn')}
                    </p>
                  )}
                {bundle && (bundle.state.savedLayouts ?? []).length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="text-[12px] text-slate-400">{t('dialog.quickOverwrite')}</span>
                    {(bundle.state.savedLayouts ?? []).map((ly) => (
                      <button
                        key={ly.id}
                        type="button"
                        onClick={() => setSaveLayoutName(ly.name)}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[12px] text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        {ly.name}
                      </button>
                    ))}
                  </div>
                )}
                <div className="mt-4 flex justify-end gap-2">
                  <Dialog.Close className="rounded-lg border border-slate-200 px-3 py-1.5 text-[13px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer">
                    {t('common.cancel')}
                  </Dialog.Close>
                  <button
                    type="submit"
                    disabled={busyAction || !saveLayoutName.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    <FloppyDisk size={14} aria-hidden="true" />
                    {t('dialog.saveLayoutConfirm')}
                  </button>
                </div>
              </form>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Server Folder Browser & Workspace Discovery Dialog */}
        {!standalone && (
          <ServerFolderBrowserDialog
            open={browserDialog.open}
            onOpenChange={(open) => setBrowserDialog((prev) => ({ ...prev, open }))}
            initialTab={browserDialog.tab}
            initialPath={activeWorkspacePath}
            capabilities={capabilities}
            busyAction={busyAction}
            onOpenWorkspace={handleOpenPath}
            onInitWorkspace={handleInitPath}
          />
        )}

        {/* Open Path Dialog (@base-ui/react/dialog) */}
        {!standalone && (
          <Dialog.Root open={openDialog} onOpenChange={setOpenDialog}>
            <Dialog.Portal>
              <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[1px]" />
              <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
                <div className="flex items-center justify-between">
                  <Dialog.Title className="text-[14px] font-semibold text-slate-900">
                    {t('dialog.openPathTitle')}
                  </Dialog.Title>
                  <Dialog.Close className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
                    <X size={15} aria-hidden="true" />
                  </Dialog.Close>
                </div>
                <input
                  type="text"
                  value={openPathInput}
                  onChange={(e) => setOpenPathInput(e.target.value)}
                  placeholder={t('dialog.openPathPlaceholder')}
                  className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-[13px] text-slate-900 focus:border-blue-500 focus:outline-none"
                />
                <div className="mt-4 flex justify-end gap-2">
                  <Dialog.Close className="rounded-lg border border-slate-200 px-3 py-1.5 text-[13px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer">
                    {t('common.cancel')}
                  </Dialog.Close>
                  <button
                    type="button"
                    disabled={busyAction || !openPathInput.trim()}
                    onClick={() => handleOpenPath(openPathInput.trim())}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-[13px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    {busyAction && <CircleNotch size={13} className="animate-spin" aria-hidden="true" />}
                    {t('common.open')}
                  </button>
                </div>
              </Dialog.Popup>
            </Dialog.Portal>
          </Dialog.Root>
        )}

        {/* Compiler Diagnostics Detail Dialog */}
        {bundle && (
          <Dialog.Root open={diagnosticsOpen} onOpenChange={setDiagnosticsOpen}>
            <Dialog.Portal>
              <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[1px]" />
              <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[82vh] w-[92vw] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
                {(() => {
                  const allDiags = bundle.ir.diagnostics;
                  const errorCount = allDiags.filter((d) => d.severity === 'error').length;
                  const warningCount = allDiags.length - errorCount;
                  const filtered =
                    diagnosticFilter === 'all'
                      ? allDiags
                      : allDiags.filter((d) => d.severity === diagnosticFilter);
                  const handleCopyDiagnostics = async () => {
                    const text = filtered
                      .map((d) => `[${d.severity}] ${d.file}:${d.line}:${d.col}  ${d.message}`)
                      .join('\n');
                    try {
                      await copyText(text);
                      notify(t('diagnostics.copiedToast', { count: filtered.length }));
                    } catch (e) {
                      notify(e instanceof Error ? e.message : String(e), 'err');
                    }
                  };
                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
                        <div className="flex items-center gap-2">
                          <WarningCircle
                            size={16}
                            weight="fill"
                            className={errorCount > 0 ? 'text-rose-600' : 'text-amber-600'}
                            aria-hidden="true"
                          />
                          <Dialog.Title className="text-[14px] font-semibold text-slate-900">
                            {t('diagnostics.title')}
                          </Dialog.Title>
                          <span className="text-[12px] text-slate-500 tabular-nums">
                            {t('diagnostics.summary', { errors: errorCount, warnings: warningCount })}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={filtered.length === 0}
                            onClick={handleCopyDiagnostics}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                          >
                            <Copy size={13} aria-hidden="true" />
                            {t('diagnostics.copyAll')}
                          </button>
                          <Dialog.Close className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
                            <X size={15} aria-hidden="true" />
                          </Dialog.Close>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 border-b border-slate-100 bg-slate-50/80 px-4 py-2">
                        {(
                          [
                            ['all', t('diagnostics.filterAll', { count: allDiags.length })],
                            ['error', t('diagnostics.filterError', { count: errorCount })],
                            ['warning', t('diagnostics.filterWarning', { count: warningCount })],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setDiagnosticFilter(key)}
                            className={[
                              'rounded-md px-2.5 py-1 text-[12px] font-medium tabular-nums transition-colors cursor-pointer',
                              diagnosticFilter === key
                                ? 'bg-slate-900 text-white'
                                : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900',
                            ].join(' ')}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 px-4 py-2">
                        {filtered.length === 0 ? (
                          <div className="py-10 text-center text-[13px] text-slate-500">
                            {t('diagnostics.emptyFilter')}
                          </div>
                        ) : (
                          filtered.map((d, idx) => {
                            const isErr = d.severity === 'error';
                            const canOpenFile = d.file && !d.file.startsWith('<');
                            return (
                              <div
                                key={`${d.file}-${d.line}-${d.col}-${idx}`}
                                className="flex items-start gap-2.5 py-2.5"
                              >
                                <span
                                  className={[
                                    'mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold leading-none',
                                    isErr
                                      ? 'bg-rose-100 text-rose-800'
                                      : 'bg-amber-100 text-amber-800',
                                  ].join(' ')}
                                >
                                  {isErr
                                    ? t('diagnostics.severityError')
                                    : t('diagnostics.severityWarning')}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="text-[12.5px] leading-snug text-slate-900 break-words">
                                    {d.message}
                                  </div>
                                  <div className="mt-1 flex items-center gap-2">
                                    {canOpenFile ? (
                                      <button
                                        type="button"
                                        aria-label={t('diagnostics.openSourceAria', {
                                          file: d.file,
                                          line: d.line,
                                        })}
                                        onClick={() => handleOpenSource(d.file, d.line)}
                                        className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-blue-700 transition-colors hover:bg-blue-50 hover:text-blue-800 cursor-pointer"
                                      >
                                        <FileCode size={12} aria-hidden="true" />
                                        {d.file}:{d.line}:{d.col}
                                      </button>
                                    ) : (
                                      <span className="font-mono text-[11px] text-slate-500">
                                        {d.file}:{d.line}:{d.col}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </>
                  );
                })()}
              </Dialog.Popup>
            </Dialog.Portal>
          </Dialog.Root>
        )}

        {/* DSL Source Viewer Dialog */}
        <Dialog.Root
          open={sourceDialog.open}
          onOpenChange={(open) => setSourceDialog((s) => ({ ...s, open }))}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[1px]" />
            <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[82vh] w-[92vw] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                <Dialog.Title className="font-mono text-[13px] font-semibold text-slate-800">
                  {sourceDialog.file}
                  {sourceDialog.highlightLine ? `:${sourceDialog.highlightLine}` : ''}
                </Dialog.Title>
                <Dialog.Close className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
                  <X size={15} aria-hidden="true" />
                </Dialog.Close>
              </div>
              <div className="flex-1 overflow-auto bg-slate-950 py-3 font-mono text-[12px] leading-relaxed text-slate-100">
                {sourceDialog.content.split('\n').map((lineText, idx) => {
                  const lineNo = idx + 1;
                  const isHl = sourceDialog.highlightLine === lineNo;
                  return (
                    <div
                      key={lineNo}
                      ref={
                        isHl
                          ? (el) => {
                              el?.scrollIntoView({ block: 'center' });
                            }
                          : undefined
                      }
                      className={[
                        'flex px-4',
                        isHl ? 'bg-rose-500/25 text-white' : '',
                      ].join(' ')}
                    >
                      <span className="mr-4 w-10 shrink-0 select-none text-right text-slate-500 tabular-nums">
                        {lineNo}
                      </span>
                      <span className="whitespace-pre">{lineText || ' '}</span>
                    </div>
                  );
                })}
              </div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Application Toast */}
        {toast && (
          <div
            role="status"
            className={[
              'fixed bottom-4 left-1/2 z-50 -translate-x-1/2 inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-[13px] font-medium shadow-lg',
              toast.kind === 'err'
                ? 'border-rose-200 bg-rose-50 text-rose-800'
                : 'border-slate-800 bg-slate-900 text-white',
            ].join(' ')}
          >
            {toast.kind === 'err' ? (
              <WarningCircle size={15} weight="fill" aria-hidden="true" />
            ) : (
              <CheckCircle size={15} weight="fill" className="text-emerald-400" aria-hidden="true" />
            )}
            {toast.text}
          </div>
        )}
      </div>
    </Tooltip.Provider>
  );
}

function IconTooltip({
  label,
  shortcut,
  shortcutId,
  children,
}: {
  label: string;
  shortcut?: string | readonly string[] | ShortcutSpec;
  shortcutId?: string;
  children: React.ReactElement;
}) {
  const ctx = useShortcutContextOptional();
  const isMac = ctx?.isMac ?? isMacPlatform();
  const idKeys = useShortcutKeys(shortcutId);
  const resolvedKeys =
    shortcutId !== undefined
      ? idKeys
      : shortcut !== undefined
        ? resolveShortcutKeys(shortcut, isMac)
        : null;
  const hasKeys = Boolean(resolvedKeys && resolvedKeys.length > 0);

  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50">
          <Tooltip.Popup className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-2.5 py-1 text-[12px] font-medium text-white shadow-md dark:border dark:border-slate-700">
            <span>{label}</span>
            {hasKeys && resolvedKeys && (
              <ShortcutKeys keys={resolvedKeys} size="xs" variant="inverted" />
            )}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
