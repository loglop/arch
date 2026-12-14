/**
 * UI 原型画布渲染器（ArchDSL 第 8 类视图：`ui`）。
 * - 复用 `ZoomableCanvasStage` 提供平滑缩放、自适应宽度与滚轮缩放；
 * - 支持「单页交互」与「多页总览」双模式，还原 desktop / tablet / mobile / modal / drawer 设备视口壳；
 * - 单页模式下点击带 `go` 的组件自动切换目标页面，目标为 modal / drawer 时以半透明浮层叠盖展示，不丢失上下文；
 * - 完整支持首期容器、展示、导航、表单动作原语，并集成决策分支切换（对比态/终态）、元素选中检视与评论角标。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Checkbox } from '@base-ui/react/checkbox';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Select } from '@base-ui/react/select';
import { Switch } from '@base-ui/react/switch';
import { Tabs } from '@base-ui/react/tabs';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Browser,
  Browsers,
  Calendar,
  CaretDown,
  CaretLeft,
  CaretRight,
  ChartBar,
  ChatCircleDots,
  Check,
  CheckCircle,
  Code,
  Copy,
  Desktop,
  DeviceMobile,
  DeviceTablet,
  DownloadSimple,
  EnvelopeSimple,
  Eye,
  FileText,
  Folder,
  Funnel,
  Gear,
  GridFour,
  House,
  Image as ImageIcon,
  Info,
  LinkSimple,
  LockSimple,
  MagnifyingGlass,
  Note,
  PencilSimple,
  Plus,
  Prohibit,
  SidebarSimple,
  SquaresFour,
  Star,
  Swap,
  Trash,
  Tray,
  UploadSimple,
  User,
  Warning,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {
  CommentEntry,
  CommentTarget,
  DecisionValue,
  FocusRequest,
  RefTarget,
  UiChoiceGroupIr,
  UiIr,
  UiNodeIr,
  UiScreenIr,
  WorkspaceIr,
} from '../types/arch';
import {
  badgeStyle,
  collectUiDecisions,
  evalCondition,
  extractNodeActivation,
  findUiElement,
  isNodeDeprecated,
  uiNodeDisplayTitle,
} from '../lib/eval';
import { formatElementCopyId } from '../lib/copyId';
import { useI18n } from '../lib/i18n';
import { resolveRefDisplay } from '../lib/refDisplay';
import { ArchContextMenu, type ArchContextMenuEntry } from './ArchContextMenu';
import { ContextualBranchBar } from './CanvasDecisionControls';
import { MediaRefPreview } from './InlineMedia';
import { ZoomableCanvasStage } from './ZoomableCanvasStage';

export interface UiCanvasProps {
  ui: UiIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  renderMode: string;
  comments: CommentEntry[];
  showResolved?: boolean;
  selectedTarget: CommentTarget | null;
  focusRequest?: FocusRequest | null;
  inline?: boolean;
  onSelectTarget: (target: CommentTarget | null) => void;
  onInspectTarget?: (target: CommentTarget) => void;
  onJumpRef: (ref: RefTarget) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
  onCopyText?: (text: string) => void;
}

type UiViewMode = 'single' | 'overview';

interface ElementCommentCounts {
  open: Map<string, number>;
  resolved: Map<string, number>;
}

interface OutgoingGoItem {
  fromNodeId: string;
  fromLabel: string;
  target: RefTarget;
  isLocal: boolean;
  localScreen?: UiScreenIr;
}

const DEVICE_WIDTH: Record<string, number> = {
  desktop: 960,
  tablet: 680,
  mobile: 375,
  modal: 540,
  drawer: 420,
};

function isOverlayDevice(device: string): boolean {
  return device === 'modal' || device === 'drawer';
}

function getDeviceWidth(device: string): number {
  return DEVICE_WIDTH[device] ?? 960;
}

function DeviceIcon({ device, size = 14 }: { device: string; size?: number }) {
  switch (device) {
    case 'tablet':
      return <DeviceTablet size={size} className="shrink-0" aria-hidden="true" />;
    case 'mobile':
      return <DeviceMobile size={size} className="shrink-0" aria-hidden="true" />;
    case 'modal':
      return <Browser size={size} className="shrink-0" aria-hidden="true" />;
    case 'drawer':
      return <SidebarSimple size={size} className="shrink-0" aria-hidden="true" />;
    default:
      return <Desktop size={size} className="shrink-0" aria-hidden="true" />;
  }
}

function deviceLabel(device: string, t: (k: any) => string): string {
  switch (device) {
    case 'tablet':
      return t('ui.deviceTablet');
    case 'mobile':
      return t('ui.deviceMobile');
    case 'modal':
      return t('ui.deviceModal');
    case 'drawer':
      return t('ui.deviceDrawer');
    case 'desktop':
      return t('ui.deviceDesktop');
    default:
      return device;
  }
}

function renderNamedIcon(name: string | null | undefined, size = 14): React.ReactNode {
  if (!name) return null;
  const k = name.trim().toLowerCase().replace(/[\s_]+/g, '-');
  switch (k) {
    case 'plus':
    case 'add':
      return <Plus size={size} className="shrink-0" aria-hidden="true" />;
    case 'search':
      return <MagnifyingGlass size={size} className="shrink-0" aria-hidden="true" />;
    case 'settings':
    case 'gear':
    case 'config':
      return <Gear size={size} className="shrink-0" aria-hidden="true" />;
    case 'user':
    case 'profile':
    case 'account':
      return <User size={size} className="shrink-0" aria-hidden="true" />;
    case 'bell':
    case 'notification':
    case 'alert':
      return <Bell size={size} className="shrink-0" aria-hidden="true" />;
    case 'home':
    case 'house':
    case 'dashboard':
      return <House size={size} className="shrink-0" aria-hidden="true" />;
    case 'check':
    case 'done':
    case 'ok':
      return <Check size={size} className="shrink-0" aria-hidden="true" />;
    case 'trash':
    case 'delete':
    case 'remove':
      return <Trash size={size} className="shrink-0" aria-hidden="true" />;
    case 'edit':
    case 'pencil':
      return <PencilSimple size={size} className="shrink-0" aria-hidden="true" />;
    case 'download':
    case 'export':
      return <DownloadSimple size={size} className="shrink-0" aria-hidden="true" />;
    case 'upload':
    case 'import':
      return <UploadSimple size={size} className="shrink-0" aria-hidden="true" />;
    case 'filter':
      return <Funnel size={size} className="shrink-0" aria-hidden="true" />;
    case 'chart':
    case 'analytics':
    case 'stats':
      return <ChartBar size={size} className="shrink-0" aria-hidden="true" />;
    case 'folder':
      return <Folder size={size} className="shrink-0" aria-hidden="true" />;
    case 'mail':
    case 'email':
    case 'inbox':
      return <EnvelopeSimple size={size} className="shrink-0" aria-hidden="true" />;
    case 'lock':
    case 'security':
      return <LockSimple size={size} className="shrink-0" aria-hidden="true" />;
    case 'star':
    case 'favorite':
      return <Star size={size} className="shrink-0" aria-hidden="true" />;
    case 'calendar':
    case 'date':
      return <Calendar size={size} className="shrink-0" aria-hidden="true" />;
    case 'file':
    case 'doc':
    case 'document':
      return <FileText size={size} className="shrink-0" aria-hidden="true" />;
    case 'grid':
    case 'apps':
      return <GridFour size={size} className="shrink-0" aria-hidden="true" />;
    case 'arrow-right':
    case 'next':
      return <ArrowRight size={size} className="shrink-0" aria-hidden="true" />;
    case 'arrow-left':
    case 'back':
      return <ArrowLeft size={size} className="shrink-0" aria-hidden="true" />;
    case 'close':
    case 'x':
      return <X size={size} className="shrink-0" aria-hidden="true" />;
    case 'eye':
    case 'preview':
      return <Eye size={size} className="shrink-0" aria-hidden="true" />;
    case 'info':
      return <Info size={size} className="shrink-0" aria-hidden="true" />;
    case 'warning':
      return <Warning size={size} className="shrink-0" aria-hidden="true" />;
    case 'link':
      return <LinkSimple size={size} className="shrink-0" aria-hidden="true" />;
    default:
      return null;
  }
}

function parseGridCols(cols: string | null | undefined, fallbackCount?: number): string {
  const trimmed = cols?.trim();
  if (!trimmed) {
    const count = Math.max(1, fallbackCount ?? 2);
    return `repeat(${count}, minmax(0, 1fr))`;
  }
  if (/^\d+$/.test(trimmed)) {
    const n = Math.max(1, Math.min(12, Number(trimmed)));
    return `repeat(${n}, minmax(0, 1fr))`;
  }
  return trimmed;
}

function mapAlignItems(align: string | null | undefined): string {
  switch (align?.toLowerCase()) {
    case 'start':
    case 'top':
    case 'left':
      return 'items-start';
    case 'center':
    case 'middle':
      return 'items-center';
    case 'end':
    case 'bottom':
    case 'right':
      return 'items-end';
    case 'stretch':
      return 'items-stretch';
    default:
      return 'items-stretch';
  }
}

function mapJustifyContent(align: string | null | undefined): string {
  switch (align?.toLowerCase()) {
    case 'between':
    case 'space-between':
      return 'justify-between';
    case 'center':
      return 'justify-center';
    case 'end':
    case 'right':
      return 'justify-end';
    case 'around':
      return 'justify-around';
    default:
      return 'justify-start';
  }
}

function collectScreenGoTargets(
  screen: UiScreenIr,
  ui: UiIr,
  decisions: Record<string, DecisionValue>,
  renderMode: string
): OutgoingGoItem[] {
  const out: OutgoingGoItem[] = [];
  const seen = new Set<string>();
  const screenById = new Map(ui.screens.map((s) => [s.id, s]));

  const visit = (nodes: UiNodeIr[], parentActive: boolean) => {
    for (const node of nodes) {
      const active = parentActive && evalCondition(node.when, decisions);
      if (renderMode === 'clean' && !active) continue;
      if (node.go) {
        const isLocal = !node.go.diagram || node.go.diagram === ui.id;
        const localElem = isLocal && node.go.element ? findUiElement(ui, node.go.element) : null;
        const localScreen = localElem
          ? localElem.type === 'screen'
            ? localElem.screen
            : localElem.screen
          : isLocal && node.go.element
            ? screenById.get(node.go.element)
            : undefined;
        const key = `${node.id}:${node.go.diagram}#${node.go.element ?? ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({
            fromNodeId: node.id,
            fromLabel: uiNodeDisplayTitle(node),
            target: node.go,
            isLocal,
            localScreen,
          });
        }
      }
      if (node.children.length > 0) visit(node.children, active);
    }
  };

  visit(screen.children, evalCondition(screen.when, decisions));
  return out;
}

function initialsOf(text: string): string {
  const clean = text.trim();
  if (!clean) return 'U';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function UiCanvas({
  ui,
  ir,
  decisions,
  renderMode,
  comments,
  showResolved = false,
  selectedTarget,
  focusRequest,
  inline = false,
  onSelectTarget,
  onInspectTarget,
  onJumpRef,
  onChangeDecision,
  onToggleRenderMode,
  onCopyText,
}: UiCanvasProps) {
  const { locale, t } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const [viewMode, setViewMode] = useState<UiViewMode>('single');

  const visibleScreens = useMemo(() => {
    return ui.screens
      .map((screen) => ({
        screen,
        active: evalCondition(screen.when, decisions),
      }))
      .filter((entry) => renderMode !== 'clean' || entry.active);
  }, [ui.screens, decisions, renderMode]);

  const defaultBaseScreenId = useMemo(() => {
    const nonOverlay = visibleScreens.find((s) => !isOverlayDevice(s.screen.device));
    return nonOverlay?.screen.id ?? visibleScreens[0]?.screen.id ?? ui.screens[0]?.id ?? '';
  }, [visibleScreens, ui.screens]);

  const [activeScreenId, setActiveScreenId] = useState<string>(defaultBaseScreenId);
  const [overlayScreenId, setOverlayScreenId] = useState<string | null>(null);

  // Local interactive preview states (tabs, switches, checkboxes, selects, radios, nav, pagination)
  const [localTabs, setLocalTabs] = useState<Record<string, string>>({});
  const [localChecked, setLocalChecked] = useState<Record<string, boolean>>({});
  const [localValues, setLocalValues] = useState<Record<string, string>>({});

  // Reset active screen when switching to a different ui diagram or when active screen disappears
  useEffect(() => {
    const exists = visibleScreens.some((s) => s.screen.id === activeScreenId);
    if (!exists) {
      setActiveScreenId(defaultBaseScreenId);
      setOverlayScreenId(null);
    }
  }, [ui.id, visibleScreens, activeScreenId, defaultBaseScreenId]);

  useEffect(() => {
    if (overlayScreenId && !visibleScreens.some((s) => s.screen.id === overlayScreenId)) {
      setOverlayScreenId(null);
    }
  }, [visibleScreens, overlayScreenId]);

  // Used decisions for ContextualBranchBar
  const usedDecisions = useMemo(() => {
    const ids = new Set<string>();
    collectUiDecisions(ui, ids);
    return ir.decisions.filter((d) => ids.has(d.id));
  }, [ui, ir.decisions]);

  // Comment counts per element id (screen or node)
  const commentCounts = useMemo<ElementCommentCounts>(() => {
    const open = new Map<string, number>();
    const resolved = new Map<string, number>();
    for (const c of comments) {
      if (c.target.kind !== 'node' || c.target.diagram !== ui.id) continue;
      const bucket = c.status === 'open' ? open : resolved;
      bucket.set(c.target.id, (bucket.get(c.target.id) ?? 0) + 1);
    }
    return { open, resolved };
  }, [comments, ui.id]);

  // Handle focusRequest (auto-switch screen / overlay and scroll element into view)
  useEffect(() => {
    if (!focusRequest || focusRequest.diagram !== ui.id) return;
    const hit = findUiElement(ui, focusRequest.id);
    if (hit) {
      const targetScreen = hit.screen;
      if (viewMode === 'single') {
        if (isOverlayDevice(targetScreen.device)) {
          setOverlayScreenId(targetScreen.id);
        } else {
          setActiveScreenId(targetScreen.id);
          setOverlayScreenId(null);
        }
      }
    }
    const timer = window.setTimeout(() => {
      const escaped = CSS.escape(focusRequest.id);
      const el = scrollRef.current?.querySelector(`[data-ui-elem-id="${escaped}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusRequest, ui, viewMode]);

  const selectedElemId =
    selectedTarget?.kind === 'node' && selectedTarget.diagram === ui.id ? selectedTarget.id : null;

  const handleSelectScreenPill = useCallback(
    (screen: UiScreenIr) => {
      if (viewMode === 'overview') {
        setViewMode('single');
      }
      if (isOverlayDevice(screen.device)) {
        // Keep base screen underneath when possible so modal/drawer has realistic context
        const hasBase = visibleScreens.some(
          (s) => s.screen.id === activeScreenId && !isOverlayDevice(s.screen.device)
        );
        if (!hasBase) {
          const fallbackBase = visibleScreens.find((s) => !isOverlayDevice(s.screen.device));
          if (fallbackBase) setActiveScreenId(fallbackBase.screen.id);
        }
        setOverlayScreenId(screen.id);
      } else {
        setActiveScreenId(screen.id);
        setOverlayScreenId(null);
      }
    },
    [viewMode, visibleScreens, activeScreenId]
  );

  const handleNavigateGo = useCallback(
    (go: RefTarget) => {
      const isLocal = !go.diagram || go.diagram === ui.id;
      if (!isLocal) {
        onJumpRef(go);
        return;
      }
      const targetId = go.element;
      if (!targetId) return;
      const hit = findUiElement(ui, targetId);
      if (!hit) return;

      const targetScreen = hit.screen;
      if (viewMode === 'overview') {
        setViewMode('single');
      }
      if (isOverlayDevice(targetScreen.device)) {
        setOverlayScreenId(targetScreen.id);
      } else {
        setActiveScreenId(targetScreen.id);
        setOverlayScreenId(null);
      }

      if (hit.type === 'node') {
        onSelectTarget({ kind: 'node', diagram: ui.id, id: hit.node.id });
        window.setTimeout(() => {
          const escaped = CSS.escape(hit.node.id);
          const el = scrollRef.current?.querySelector(`[data-ui-elem-id="${escaped}"]`);
          if (el instanceof HTMLElement) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
          }
        }, 60);
      }
    },
    [ui, viewMode, onJumpRef, onSelectTarget]
  );

  const activeScreenEntry = useMemo(() => {
    return (
      visibleScreens.find((s) => s.screen.id === activeScreenId) ?? visibleScreens[0] ?? null
    );
  }, [visibleScreens, activeScreenId]);

  const overlayScreenEntry = useMemo(() => {
    if (!overlayScreenId) return null;
    return visibleScreens.find((s) => s.screen.id === overlayScreenId) ?? null;
  }, [visibleScreens, overlayScreenId]);

  // Resolve choice groups for quick inline switching when `ui.choices` is populated (deduped by decision id)
  const resolvedChoiceGroups = useMemo(() => {
    const seen = new Set<string>();
    const out: { group: UiChoiceGroupIr; decision: (typeof ir.decisions)[number] }[] = [];
    for (const ch of ui.choices ?? []) {
      if (seen.has(ch.decision)) continue;
      const dec = ir.decisions.find((d) => d.id === ch.decision);
      if (dec) {
        seen.add(ch.decision);
        out.push({ group: ch, decision: dec });
      }
    }
    return out;
  }, [ui.choices, ir.decisions]);

  const computeStageWidth = useCallback(
    (availableWidth: number) => {
      if (viewMode === 'overview') {
        const count = Math.max(1, visibleScreens.length);
        const overviewTileW = inline ? 380 : 440;
        const cols = Math.min(count, Math.max(1, Math.floor((availableWidth + 24) / (overviewTileW + 24))));
        const natural = Math.min(count, Math.max(2, cols)) * overviewTileW + (Math.min(count, Math.max(2, cols)) - 1) * 24;
        return Math.max(availableWidth, Math.min(natural, count * (overviewTileW + 24)));
      }
      const baseDevice = activeScreenEntry?.screen.device ?? 'desktop';
      const frameW = getDeviceWidth(baseDevice);
      // If a modal/drawer is opened standalone (no non-overlay base screen), give it a clean backdrop stage
      if (isOverlayDevice(baseDevice) && !overlayScreenEntry) {
        return Math.max(Math.min(availableWidth, 760), frameW + 80);
      }
      return Math.max(frameW, Math.min(availableWidth, frameW + 32));
    },
    [viewMode, visibleScreens.length, inline, activeScreenEntry, overlayScreenEntry]
  );

  const buildElementContextMenu = useCallback(
    (elemId: string, isScreen: boolean, go?: RefTarget | null): ArchContextMenuEntry[] => {
      const copyId = formatElementCopyId('ui', ui.id, elemId);
      const target: CommentTarget = { kind: 'node', diagram: ui.id, id: elemId };
      const items: ArchContextMenuEntry[] = [
        { kind: 'label', id: 'lbl', text: copyId },
        {
          kind: 'item',
          id: 'inspect',
          label: t('contextMenu.inspectAndComment'),
          icon: <ChatCircleDots size={13} aria-hidden="true" />,
          onSelect: () => {
            if (onInspectTarget) onInspectTarget(target);
            else onSelectTarget(target);
          },
        },
      ];
      if (go) {
        items.push({
          kind: 'item',
          id: 'go',
          label: t('ui.openGoTarget'),
          icon: <ArrowUpRight size={13} aria-hidden="true" />,
          onSelect: () => handleNavigateGo(go),
        });
      }
      if (onCopyText) {
        items.push(
          { kind: 'separator', id: 'sep-copy' },
          {
            kind: 'item',
            id: 'copy-id',
            label: isScreen ? t('ui.copyScreenId') : t('ui.copyElementId'),
            icon: <Copy size={13} aria-hidden="true" />,
            onSelect: () => onCopyText(copyId),
          }
        );
      }
      return items;
    },
    [ui.id, t, onInspectTarget, onSelectTarget, handleNavigateGo, onCopyText]
  );

  const renderElementBadgesAndCounters = (
    elemId: string,
    opts: {
      note?: string | null;
      linksCount: number;
      codeCount: number;
      go?: RefTarget | null;
    }
  ) => {
    const openCnt = commentCounts.open.get(elemId) ?? 0;
    const resolvedCnt = showResolved ? commentCounts.resolved.get(elemId) ?? 0 : 0;
    const hasMeta = Boolean(opts.note || opts.linksCount > 0 || opts.codeCount > 0);
    if (openCnt === 0 && resolvedCnt === 0 && !hasMeta && !opts.go) return null;

    return (
      <div className="pointer-events-none absolute -top-2 right-1.5 z-10 flex items-center gap-1">
        {hasMeta && (
          <span className="inline-flex h-4 items-center gap-0.5 rounded-full border border-slate-200 bg-white/95 px-1 text-[9.5px] font-medium text-slate-500 shadow-2xs opacity-0 transition-opacity duration-150 group-hover/ui-el:opacity-100 group-data-[selected=true]/ui-el:opacity-100">
            {opts.note && <Note size={9} aria-hidden="true" />}
            {opts.linksCount > 0 && <LinkSimple size={9} aria-hidden="true" />}
            {opts.codeCount > 0 && <Code size={9} aria-hidden="true" />}
          </span>
        )}
        {opts.go && (
          <span className="inline-flex h-4 items-center gap-0.5 rounded-full border border-blue-200 bg-blue-50/95 px-1 text-[9.5px] font-semibold text-blue-700 shadow-2xs opacity-0 transition-opacity duration-150 group-hover/ui-el:opacity-100 group-data-[selected=true]/ui-el:opacity-100">
            <ArrowUpRight size={9} weight="bold" aria-hidden="true" />
          </span>
        )}
        {openCnt > 0 && (
          <span
            aria-label={t('graph.openCommentsAria', { count: openCnt })}
            className="inline-flex h-4 min-w-[16px] items-center justify-center gap-0.5 rounded-full bg-rose-600 px-1 text-[9.5px] font-bold text-white shadow-xs tabular-nums"
          >
            <ChatCircleDots size={9} weight="fill" aria-hidden="true" />
            {openCnt}
          </span>
        )}
        {resolvedCnt > 0 && (
          <span
            aria-label={t('graph.resolvedCommentsAria', { count: resolvedCnt })}
            className="inline-flex h-4 min-w-[16px] items-center justify-center gap-0.5 rounded-full bg-emerald-600 px-1 text-[9.5px] font-bold text-white shadow-xs tabular-nums"
          >
            <CheckCircle size={9} weight="fill" aria-hidden="true" />
            {resolvedCnt}
          </span>
        )}
      </div>
    );
  };

  const renderNode = (
    node: UiNodeIr,
    ctx: { parentActive: boolean; inSidebar?: boolean; inGrid?: boolean; interactive: boolean }
  ): React.ReactNode => {
    const nodeActive = ctx.parentActive && evalCondition(node.when, decisions);
    if (renderMode === 'clean' && !nodeActive) return null;

    const deprecated = isNodeDeprecated(node, ir, nodeActive);
    const isSelected = selectedElemId === node.id;
    const target: CommentTarget = { kind: 'node', diagram: ui.id, id: node.id };
    const codeCount = (node.codeRefs?.length ?? 0) + (node.code?.length ?? 0);

    const handleElClick = (ev: React.MouseEvent, triggerGo = true) => {
      ev.stopPropagation();
      onSelectTarget(target);
      if (triggerGo && ctx.interactive && node.go && nodeActive) {
        handleNavigateGo(node.go);
      }
    };

    const handleElDoubleClick = (ev: React.MouseEvent) => {
      ev.stopPropagation();
      if (onInspectTarget) onInspectTarget(target);
      else onSelectTarget(target);
    };

    const gridSpanStyle: React.CSSProperties | undefined =
      node.spanCols && node.spanCols > 1
        ? { gridColumn: `span ${node.spanCols} / span ${node.spanCols}` }
        : undefined;

    const ghostCls = !nodeActive
      ? deprecated
        ? 'opacity-45 grayscale-[45%] border-dashed'
        : 'opacity-55 border-dashed'
      : '';

    const selectionRingCls = isSelected
      ? 'ring-2 ring-blue-500 ring-offset-1 ring-offset-white'
      : 'hover:outline hover:outline-1 hover:outline-blue-400/60';

    const wrapSelectable = (
      content: React.ReactNode,
      extraClass = '',
      extraStyle?: React.CSSProperties,
      disableClickGo = false
    ) => {
      const activation = !nodeActive && !deprecated ? extractNodeActivation(node, ir) : null;
      return (
        <ArchContextMenu
          key={node.id}
          items={buildElementContextMenu(node.id, false, node.go)}
        >
          <div
            data-ui-elem-id={node.id}
            data-selected={isSelected ? 'true' : undefined}
            onClick={(ev) => handleElClick(ev, !disableClickGo)}
            onDoubleClick={handleElDoubleClick}
            style={{ ...gridSpanStyle, ...extraStyle }}
            className={[
              'group/ui-el relative rounded-lg transition-shadow duration-150',
              selectionRingCls,
              ghostCls,
              extraClass,
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {content}
            {renderElementBadgesAndCounters(node.id, {
              note: node.note,
              linksCount: node.links.length,
              codeCount,
              go: node.go,
            })}
            {!nodeActive && (
              <div className="pointer-events-auto absolute -top-2 left-1.5 z-10 flex items-center gap-1">
                {deprecated ? (
                  <span className="inline-flex items-center gap-0.5 rounded-full border border-slate-300 bg-slate-100 px-1.5 py-0.2 text-[9.5px] font-semibold text-slate-600">
                    <Prohibit size={9} aria-hidden="true" />
                    {t('ui.deprecated')}
                  </span>
                ) : activation ? (
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onChangeDecision(activation.decisionId, activation.value);
                    }}
                    className="inline-flex items-center gap-0.5 rounded-full border border-blue-200 bg-blue-50 px-1.5 py-0.2 text-[9.5px] font-semibold text-blue-700 hover:bg-blue-600 hover:text-white cursor-pointer"
                  >
                    <Swap size={9} aria-hidden="true" />
                    {t('ui.activateOption')}
                  </button>
                ) : (
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.2 text-[9.5px] font-medium text-amber-800">
                    {t('ui.inactiveBranch')}
                  </span>
                )}
              </div>
            )}
          </div>
        </ArchContextMenu>
      );
    };

    const renderChildren = (childCtx?: Partial<typeof ctx>) =>
      node.children.map((ch) =>
        renderNode(ch, {
          parentActive: nodeActive,
          inSidebar: childCtx?.inSidebar ?? ctx.inSidebar,
          inGrid: childCtx?.inGrid ?? false,
          interactive: ctx.interactive,
        })
      );

    const renderNodeBadges = (badges: string[]) => {
      if (badges.length === 0) return null;
      return (
        <span className="inline-flex flex-wrap items-center gap-1">
          {badges.map((b) => {
            const st = badgeStyle(b, ir);
            return (
              <span
                key={b}
                className="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.2 text-[10px] font-medium"
                style={{ backgroundColor: st.bg, color: st.text, borderColor: st.border }}
              >
                <span className="h-1 w-1 rounded-full" style={{ backgroundColor: st.dot }} />
                {b}
              </span>
            );
          })}
        </span>
      );
    };

    const kind = node.kind.toLowerCase();

    // ---- CONTAINERS ----
    if (kind === 'header') {
      return wrapSelectable(
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5">
          {node.label && (
            <div className="flex min-w-0 items-center gap-2">
              {renderNamedIcon(node.icon, 16)}
              <span className="truncate text-[13.5px] font-semibold text-slate-900">
                {node.label}
              </span>
              {node.sub && (
                <span className="truncate text-[11.5px] text-slate-500">{node.sub}</span>
              )}
              {renderNodeBadges(node.badges)}
            </div>
          )}
          {node.children.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">{renderChildren()}</div>
          )}
        </header>,
        'rounded-none'
      );
    }

    if (kind === 'sidebar') {
      return wrapSelectable(
        <aside
          className={[
            'flex h-full flex-col gap-2.5 border-r border-slate-200 bg-slate-50/80 p-3',
            ctx.inGrid ? 'w-full' : 'w-[216px] shrink-0',
          ].join(' ')}
        >
          {node.label && (
            <div className="flex items-center justify-between gap-1.5 px-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-slate-500">
              <span className="truncate">{node.label}</span>
              {renderNodeBadges(node.badges)}
            </div>
          )}
          <div className="flex flex-col gap-2">{renderChildren({ inSidebar: true })}</div>
        </aside>,
        ctx.inGrid ? 'rounded-none h-full' : 'rounded-none shrink-0'
      );
    }

    if (kind === 'main') {
      return wrapSelectable(
        <main className="flex min-w-0 flex-1 flex-col gap-3.5 bg-slate-50/35 p-4">
          {node.label && (
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-slate-900">{node.label}</h3>
                {node.sub && <p className="text-[12px] text-slate-500">{node.sub}</p>}
              </div>
              {renderNodeBadges(node.badges)}
            </div>
          )}
          {renderChildren({ inSidebar: false })}
        </main>,
        'rounded-none min-w-0 flex-1'
      );
    }

    if (kind === 'footer') {
      return wrapSelectable(
        <footer className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200 bg-slate-50/75 px-4 py-2.5 text-[12px] text-slate-600">
          {node.label && <span className="text-slate-500">{node.label}</span>}
          <div className="flex flex-wrap items-center gap-2 ml-auto">{renderChildren()}</div>
        </footer>,
        'rounded-none'
      );
    }

    if (kind === 'row') {
      const gapPx = node.gap ?? 12;
      const hasShellChild = node.children.some((c) =>
        ['sidebar', 'main'].includes(c.kind.toLowerCase())
      );
      if (node.cols) {
        return wrapSelectable(
          <div
            className={`grid ${mapAlignItems(node.align)}`}
            style={{
              gridTemplateColumns: parseGridCols(node.cols, node.children.length),
              gap: hasShellChild ? '0px' : `${gapPx}px`,
            }}
          >
            {renderChildren({ inGrid: true })}
          </div>,
          hasShellChild ? 'rounded-none flex-1' : ''
        );
      }
      return wrapSelectable(
        <div
          className={`flex flex-wrap ${mapAlignItems(node.align ?? 'center')} ${mapJustifyContent(node.align)}`}
          style={{ gap: `${gapPx}px` }}
        >
          {renderChildren()}
        </div>
      );
    }

    if (kind === 'col') {
      const gapPx = node.gap ?? 10;
      return wrapSelectable(
        <div
          className={`flex min-w-0 flex-col ${mapAlignItems(node.align)}`}
          style={{ gap: `${gapPx}px` }}
        >
          {renderChildren()}
        </div>
      );
    }

    if (kind === 'grid') {
      const gapPx = node.gap ?? 12;
      const defaultCols = Math.min(4, Math.max(2, node.children.length || 2));
      return wrapSelectable(
        <div
          className="grid"
          style={{
            gridTemplateColumns: parseGridCols(node.cols, defaultCols),
            gap: `${gapPx}px`,
          }}
        >
          {renderChildren()}
        </div>
      );
    }

    if (kind === 'card') {
      return wrapSelectable(
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
          {(node.label || node.sub || node.badges.length > 0) && (
            <div className="mb-2.5 flex items-start justify-between gap-2">
              <div className="min-w-0">
                {node.label && (
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
                    {renderNamedIcon(node.icon, 14)}
                    <span className="truncate">{node.label}</span>
                  </div>
                )}
                {node.sub && (
                  <p className="mt-0.5 text-[11.5px] leading-snug text-slate-500">{node.sub}</p>
                )}
              </div>
              {renderNodeBadges(node.badges)}
            </div>
          )}
          {node.children.length > 0 && (
            <div className="flex flex-col gap-2.5">{renderChildren()}</div>
          )}
        </div>
      );
    }

    if (kind === 'section') {
      return wrapSelectable(
        <section className="flex flex-col gap-2.5">
          {(node.label || node.sub || node.badges.length > 0) && (
            <div className="flex items-baseline justify-between gap-2 border-b border-slate-200/80 pb-1.5">
              <div className="min-w-0">
                {node.label && (
                  <h4 className="text-[12.5px] font-semibold text-slate-800">{node.label}</h4>
                )}
                {node.sub && <p className="text-[11.5px] text-slate-500">{node.sub}</p>}
              </div>
              {renderNodeBadges(node.badges)}
            </div>
          )}
          {node.children.length > 0 && (
            <div className="flex flex-col gap-2.5">{renderChildren()}</div>
          )}
        </section>
      );
    }

    if (kind === 'tabs') {
      const tabChildren = node.children.filter((c) => c.kind.toLowerCase() === 'tab');
      const useChildTabs = tabChildren.length > 0;
      const tabEntries = useChildTabs
        ? tabChildren.map((ch, idx) => ({
            key: ch.id,
            matchKeys: [ch.id, ch.label ?? ''],
            label: ch.label ?? `Tab ${idx + 1}`,
            node: ch,
          }))
        : (node.items.length > 0 ? node.items : ['Overview', 'Details']).map((label, idx) => ({
            key: `${node.id}_tab_${idx}`,
            matchKeys: [label],
            label,
            node: null as UiNodeIr | null,
          }));

      const defaultTabKey =
        tabEntries.find((e) => node.active && e.matchKeys.includes(node.active))?.key ??
        tabEntries[0]?.key ??
        '';
      const currentTabKey = localTabs[node.id] ?? defaultTabKey;

      return wrapSelectable(
        <Tabs.Root
          value={currentTabKey}
          onValueChange={(val) => {
            if (typeof val === 'string') {
              setLocalTabs((prev) => ({ ...prev, [node.id]: val }));
            }
          }}
          className="flex flex-col"
        >
          <Tabs.List className="flex items-center gap-1 border-b border-slate-200 px-0.5">
            {tabEntries.map((entry) => {
              const active = entry.key === currentTabKey;
              return (
                <Tabs.Tab
                  key={entry.key}
                  value={entry.key}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (entry.node) {
                      onSelectTarget({ kind: 'node', diagram: ui.id, id: entry.node.id });
                    }
                  }}
                  className={[
                    '-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12px] font-medium transition-colors cursor-pointer',
                    active
                      ? 'border-blue-600 text-blue-700 font-semibold'
                      : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900',
                  ].join(' ')}
                >
                  {entry.node && renderNamedIcon(entry.node.icon, 13)}
                  <span>{entry.label}</span>
                  {entry.node && entry.node.badges.length > 0 && (
                    <span className="rounded-full bg-slate-100 px-1.5 py-0.2 text-[10px] text-slate-600">
                      {entry.node.badges[0]}
                    </span>
                  )}
                </Tabs.Tab>
              );
            })}
          </Tabs.List>
          {useChildTabs &&
            tabEntries.map((entry) => (
              <Tabs.Panel
                key={entry.key}
                value={entry.key}
                className="pt-3 flex flex-col gap-2.5"
              >
                {entry.node &&
                  entry.node.children.map((ch) =>
                    renderNode(ch, { parentActive: nodeActive, interactive: ctx.interactive })
                  )}
              </Tabs.Panel>
            ))}
        </Tabs.Root>,
        '',
        undefined,
        true
      );
    }

    if (kind === 'tab') {
      // Standalone tab outside tabs container fallback
      return wrapSelectable(
        <div className="flex flex-col gap-2.5 rounded-lg border border-slate-200 bg-white p-3">
          {node.label && (
            <div className="text-[12.5px] font-semibold text-slate-800">{node.label}</div>
          )}
          {renderChildren()}
        </div>
      );
    }

    // ---- DISPLAY ----
    if (kind === 'heading') {
      const sz = (node.size ?? 'md').toLowerCase();
      const sizeCls =
        sz === 'xl'
          ? 'text-[20px] font-bold tracking-tight'
          : sz === 'lg'
            ? 'text-[17px] font-bold tracking-tight'
            : sz === 'sm'
              ? 'text-[13px] font-semibold'
              : 'text-[15px] font-semibold';
      return wrapSelectable(
        <div className="flex flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            {renderNamedIcon(node.icon, 16)}
            <span className={`${sizeCls} text-slate-900`}>{node.label ?? node.value ?? node.id}</span>
            {renderNodeBadges(node.badges)}
          </div>
          {node.sub && <p className="text-[12px] text-slate-500">{node.sub}</p>}
        </div>
      );
    }

    if (kind === 'text') {
      const v = (node.variant ?? '').toLowerCase();
      const colorCls =
        v === 'muted' || v === 'secondary'
          ? 'text-slate-500'
          : v === 'danger' || v === 'error'
            ? 'text-rose-700'
            : v === 'success'
              ? 'text-emerald-700'
              : 'text-slate-700';
      const sz = (node.size ?? 'md').toLowerCase();
      const szCls = sz === 'sm' ? 'text-[11.5px]' : sz === 'lg' ? 'text-[14px]' : 'text-[12.5px]';
      return wrapSelectable(
        <div className={`${szCls} ${colorCls} leading-relaxed`}>
          <p className="whitespace-pre-line">{node.label ?? node.value ?? ''}</p>
          {node.sub && <p className="mt-0.5 text-[11.5px] text-slate-500">{node.sub}</p>}
        </div>
      );
    }

    if (kind === 'badge') {
      const v = (node.variant ?? '').toLowerCase();
      const text = node.label ?? node.value ?? node.id;
      const customSt = ir.meta.badges[text] ? badgeStyle(text, ir) : null;
      const variantCls =
        v === 'primary' || v === 'info'
          ? 'border-blue-200 bg-blue-50 text-blue-700'
          : v === 'success'
            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
            : v === 'warning'
              ? 'border-amber-200 bg-amber-50 text-amber-800'
              : v === 'danger' || v === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-700'
                : 'border-slate-200 bg-slate-100 text-slate-700';
      return wrapSelectable(
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${customSt ? '' : variantCls}`}
          style={
            customSt
              ? { backgroundColor: customSt.bg, color: customSt.text, borderColor: customSt.border }
              : undefined
          }
        >
          {renderNamedIcon(node.icon, 11)}
          {text}
        </span>,
        'inline-block'
      );
    }

    if (kind === 'stat') {
      const subText = node.sub ?? '';
      const subCls = subText.startsWith('+')
        ? 'text-emerald-700'
        : subText.startsWith('-')
          ? 'text-rose-700'
          : 'text-slate-500';
      return wrapSelectable(
        <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-slate-500">
            <span className="truncate">{node.label ?? node.id}</span>
            {renderNamedIcon(node.icon, 14)}
          </div>
          <div className="mt-1 text-[20px] font-bold tracking-tight text-slate-900 tabular-nums">
            {node.value ?? '—'}
          </div>
          {(node.sub || node.badges.length > 0) && (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-1.5">
              {node.sub && <span className={`text-[11px] font-medium ${subCls}`}>{node.sub}</span>}
              {renderNodeBadges(node.badges)}
            </div>
          )}
        </div>
      );
    }

    if (kind === 'alert') {
      const v = (node.variant ?? 'info').toLowerCase();
      const tone =
        v === 'warning' || v === 'warn'
          ? {
              box: 'border-amber-200 bg-amber-50/75 text-amber-950',
              icon: <Warning size={15} weight="fill" className="shrink-0 text-amber-600" aria-hidden="true" />,
            }
          : v === 'danger' || v === 'error'
            ? {
                box: 'border-rose-200 bg-rose-50/70 text-rose-950',
                icon: <WarningCircle size={15} weight="fill" className="shrink-0 text-rose-600" aria-hidden="true" />,
              }
            : v === 'success'
              ? {
                  box: 'border-emerald-200 bg-emerald-50/80 text-emerald-950',
                  icon: <CheckCircle size={15} weight="fill" className="shrink-0 text-emerald-600" aria-hidden="true" />,
                }
              : {
                  box: 'border-blue-200 bg-blue-50/80 text-blue-950',
                  icon: <Info size={15} weight="fill" className="shrink-0 text-blue-600" aria-hidden="true" />,
                };
      return wrapSelectable(
        <div className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-[12.5px] ${tone.box}`}>
          <span className="mt-0.5">{tone.icon}</span>
          <div className="min-w-0 flex-1">
            {node.label && <div className="font-semibold leading-snug">{node.label}</div>}
            {(node.sub || node.value) && (
              <div className="mt-0.5 text-[12px] opacity-90">{node.sub ?? node.value}</div>
            )}
          </div>
        </div>
      );
    }

    if (kind === 'list') {
      return wrapSelectable(
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          {node.label && (
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-3 py-2 text-[12px] font-semibold text-slate-700">
              <span>{node.label}</span>
              {renderNodeBadges(node.badges)}
            </div>
          )}
          {node.items.length > 0 ? (
            <ul className="divide-y divide-slate-100">
              {node.items.map((raw, idx) => {
                const parts = raw.split('|').map((p) => p.trim());
                return (
                  <li
                    key={`${idx}-${raw}`}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] text-slate-800 hover:bg-slate-50/70"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{parts[0]}</div>
                      {parts[1] && (
                        <div className="truncate text-[11px] text-slate-500">{parts[1]}</div>
                      )}
                    </div>
                    {parts[2] && (
                      <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10.5px] font-medium text-slate-600">
                        {parts[2]}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : node.children.length > 0 ? (
            <div className="divide-y divide-slate-100 p-2 flex flex-col gap-1.5">
              {renderChildren()}
            </div>
          ) : (
            <div className="px-3 py-4 text-center text-[12px] text-slate-400">
              {t('ui.noItems')}
            </div>
          )}
        </div>
      );
    }

    if (kind === 'table') {
      const cols = node.table?.columns ?? (node.items.length > 0 ? node.items : ['Name', 'Status', 'Updated']);
      const rows =
        node.table?.rows ??
        (node.table
          ? []
          : [
              cols.map((_, ci) => (ci === 0 ? 'Item #1' : '—')),
              cols.map((_, ci) => (ci === 0 ? 'Item #2' : '—')),
            ]);
      return wrapSelectable(
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          {node.label && (
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/70 px-3.5 py-2">
              <span className="text-[12.5px] font-semibold text-slate-800">{node.label}</span>
              {renderNodeBadges(node.badges)}
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
                  {cols.map((col, ci) => (
                    <th key={`${ci}-${col}`} className="px-3 py-2 whitespace-nowrap">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(1, cols.length)} className="px-3 py-4 text-center text-slate-400">
                      {t('ui.noItems')}
                    </td>
                  </tr>
                ) : (
                  rows.map((row, ri) => (
                    <tr key={ri} className="hover:bg-slate-50/70 transition-colors">
                      {cols.map((_, ci) => {
                        const cell = row[ci] ?? '';
                        const badgeMatch = cell.trim().match(/^\[([^\]]+)\]$/);
                        if (badgeMatch) {
                          const st = badgeStyle(badgeMatch[1], ir);
                          return (
                            <td key={ci} className="px-3 py-2 whitespace-nowrap">
                              <span
                                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.2 text-[10.5px] font-medium"
                                style={{
                                  backgroundColor: st.bg,
                                  color: st.text,
                                  borderColor: st.border,
                                }}
                              >
                                {badgeMatch[1]}
                              </span>
                            </td>
                          );
                        }
                        return (
                          <td
                            key={ci}
                            className={`px-3 py-2 text-slate-700 tabular-nums ${ci === 0 ? 'font-medium text-slate-900' : ''}`}
                          >
                            {cell}
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    if (kind === 'avatar') {
      const sz = (node.size ?? 'md').toLowerCase();
      const circleCls =
        sz === 'sm' ? 'h-7 w-7 text-[10.5px]' : sz === 'lg' ? 'h-11 w-11 text-[14px]' : 'h-9 w-9 text-[12px]';
      const displayName = node.label ?? node.value ?? 'User';
      return wrapSelectable(
        <div className="inline-flex items-center gap-2.5">
          <div
            className={`inline-flex shrink-0 items-center justify-center rounded-full border border-blue-200 bg-blue-50 font-semibold text-blue-700 ${circleCls}`}
          >
            {initialsOf(displayName)}
          </div>
          {(node.label || node.sub) && (
            <div className="min-w-0">
              {node.label && (
                <div className="truncate text-[12.5px] font-semibold text-slate-900">
                  {node.label}
                </div>
              )}
              {node.sub && <div className="truncate text-[11px] text-slate-500">{node.sub}</div>}
            </div>
          )}
        </div>,
        'inline-block'
      );
    }

    if (kind === 'image') {
      if (node.media) {
        const isSmall = (node.size ?? '').toLowerCase() === 'sm';
        if (isSmall) {
          return wrapSelectable(
            <div className="inline-flex items-center gap-1.5">
              <MediaRefPreview media={node.media} compact={true} />
              {node.label && <span className="text-[11.5px] text-slate-600">{node.label}</span>}
            </div>,
            'inline-block'
          );
        }
        return wrapSelectable(
          <div className="flex flex-col gap-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-2">
            <MediaRefPreview media={node.media} compact={false} />
            {node.label && <span className="text-[11.5px] text-slate-500">{node.label}</span>}
          </div>
        );
      }
      const sz = (node.size ?? 'md').toLowerCase();
      const heightCls = sz === 'sm' ? 'h-24' : sz === 'lg' ? 'h-52' : 'h-36';
      return wrapSelectable(
        <div
          className={`relative flex ${heightCls} w-full flex-col items-center justify-center overflow-hidden rounded-xl border border-dashed border-slate-300 bg-slate-100/80 text-slate-500`}
          style={{
            backgroundImage:
              'repeating-linear-gradient(-45deg, transparent, transparent 10px, var(--arch-hatch-stripe) 10px, var(--arch-hatch-stripe) 11px)',
          }}
        >
          <ImageIcon size={24} className="text-slate-400" aria-hidden="true" />
          <span className="mt-1.5 text-[12px] font-medium text-slate-600">
            {node.label ?? t('ui.imagePlaceholder')}
          </span>
          {node.sub && <span className="mt-0.5 text-[11px] text-slate-400">{node.sub}</span>}
        </div>
      );
    }

    if (kind === 'divider') {
      return wrapSelectable(
        node.label ? (
          <div className="flex items-center gap-2.5 py-0.5 text-[11px] font-medium text-slate-400">
            <span className="h-px flex-1 bg-slate-200" />
            <span>{node.label}</span>
            <span className="h-px flex-1 bg-slate-200" />
          </div>
        ) : (
          <hr className="my-0.5 border-t border-slate-200" />
        )
      );
    }

    if (kind === 'empty') {
      return wrapSelectable(
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-6 py-8 text-center">
          <div className="mb-2 inline-flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400">
            {renderNamedIcon(node.icon, 20) ?? <Tray size={20} aria-hidden="true" />}
          </div>
          <div className="text-[13px] font-semibold text-slate-800">
            {node.label ?? t('ui.noItems')}
          </div>
          {node.sub && (
            <p className="mt-1 max-w-[36ch] text-[12px] text-slate-500">{node.sub}</p>
          )}
          {node.children.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              {renderChildren()}
            </div>
          )}
        </div>
      );
    }

    if (kind === 'skeleton') {
      const sz = (node.size ?? 'md').toLowerCase();
      const lines = sz === 'sm' ? 2 : sz === 'lg' ? 5 : 3;
      return wrapSelectable(
        <div className="space-y-2 rounded-xl border border-slate-200/80 bg-white p-3.5">
          {Array.from({ length: lines }).map((_, idx) => (
            <div
              key={idx}
              className="h-3 animate-pulse rounded bg-slate-200/80"
              style={{ width: idx === 0 ? '42%' : idx === lines - 1 ? '68%' : '100%' }}
            />
          ))}
        </div>
      );
    }

    // ---- NAVIGATION ----
    if (kind === 'nav') {
      const vertical = ctx.inSidebar || node.variant?.toLowerCase() === 'vertical';
      const activeNav = localValues[node.id] ?? node.active ?? node.items[0] ?? '';
      return wrapSelectable(
        <nav
          className={
            vertical
              ? 'flex flex-col gap-0.5'
              : 'flex flex-wrap items-center gap-1'
          }
        >
          {node.items.map((item) => {
            const isActive = item === activeNav;
            return (
              <button
                key={item}
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  setLocalValues((prev) => ({ ...prev, [node.id]: item }));
                  onSelectTarget(target);
                  if (ctx.interactive && node.go && nodeActive) {
                    handleNavigateGo(node.go);
                  }
                }}
                className={[
                  'inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer',
                  vertical ? 'w-full justify-start text-left' : '',
                  isActive
                    ? 'bg-blue-50 text-blue-700 font-semibold'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                ].join(' ')}
              >
                <span className="truncate">{item}</span>
              </button>
            );
          })}
          {node.children.length > 0 && renderChildren()}
        </nav>,
        '',
        undefined,
        true
      );
    }

    if (kind === 'breadcrumb') {
      const items = node.items.length > 0 ? node.items : [node.label ?? 'Home'];
      return wrapSelectable(
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-[12px] text-slate-500">
          {items.map((item, idx) => (
            <React.Fragment key={`${idx}-${item}`}>
              {idx > 0 && <CaretRight size={11} className="text-slate-400" aria-hidden="true" />}
              <span
                className={
                  idx === items.length - 1
                    ? 'font-semibold text-slate-900'
                    : 'hover:text-slate-800'
                }
              >
                {item}
              </span>
            </React.Fragment>
          ))}
        </nav>
      );
    }

    if (kind === 'pagination') {
      const hasCustomLabelOnly = node.items.length === 0 && Boolean(node.value && !/^\d+$/.test(node.value.trim()));
      const pages = node.items.length > 0 ? node.items : ['1', '2', '3', '…', '10'];
      const curPage = localValues[node.id] ?? node.active ?? node.value ?? pages[0];
      return wrapSelectable(
        <div className="inline-flex items-center gap-1 text-[12px]">
          <button
            type="button"
            aria-label={t('ui.pagePrev')}
            onClick={(ev) => ev.stopPropagation()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            <CaretLeft size={12} aria-hidden="true" />
          </button>
          {hasCustomLabelOnly ? (
            <span className="inline-flex h-7 items-center rounded-md border border-slate-200 bg-slate-50 px-2.5 text-[11.5px] font-medium text-slate-700 tabular-nums">
              {node.value}
            </span>
          ) : (
            pages.map((p, idx) => {
              const active = p === curPage;
              return (
                <button
                  key={`${idx}-${p}`}
                  type="button"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (p !== '…' && p !== '...') {
                      setLocalValues((prev) => ({ ...prev, [node.id]: p }));
                    }
                    onSelectTarget(target);
                  }}
                  className={[
                    'inline-flex h-7 min-w-[28px] items-center justify-center rounded-md border px-2 font-medium tabular-nums transition-colors cursor-pointer',
                    active
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                  ].join(' ')}
                >
                  {p}
                </button>
              );
            })
          )}
          <button
            type="button"
            aria-label={t('ui.pageNext')}
            onClick={(ev) => ev.stopPropagation()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            <CaretRight size={12} aria-hidden="true" />
          </button>
        </div>,
        'inline-block',
        undefined,
        true
      );
    }

    // ---- FORM / ACTION ----
    if (kind === 'button') {
      const v = (node.variant ?? 'secondary').toLowerCase();
      const sz = (node.size ?? 'md').toLowerCase();
      const variantCls =
        v === 'primary'
          ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700 shadow-2xs'
          : v === 'danger'
            ? 'border-rose-600 bg-rose-600 text-white hover:bg-rose-700 shadow-2xs'
            : v === 'ghost'
              ? 'border-transparent bg-transparent text-slate-700 hover:bg-slate-100 hover:text-slate-950'
              : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50 shadow-2xs';
      const sizeCls =
        sz === 'sm'
          ? 'h-7 px-2.5 text-[11.5px]'
          : sz === 'lg'
            ? 'h-10 px-4 text-[13.5px]'
            : 'h-8 px-3 text-[12.5px]';
      return wrapSelectable(
        <button
          type="button"
          disabled={Boolean(node.disabled)}
          className={[
            'inline-flex items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors duration-150 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer',
            variantCls,
            sizeCls,
          ].join(' ')}
        >
          {renderNamedIcon(node.icon, sz === 'sm' ? 12 : 14)}
          <span>{node.label ?? node.value ?? 'Button'}</span>
          {node.go && (
            <ArrowUpRight
              size={12}
              weight="bold"
              className={v === 'primary' || v === 'danger' ? 'opacity-85' : 'text-blue-600'}
              aria-hidden="true"
            />
          )}
        </button>,
        'inline-block'
      );
    }

    if (kind === 'input' || kind === 'search') {
      const isSearch = kind === 'search';
      const val = localValues[node.id] ?? node.value ?? '';
      return wrapSelectable(
        <div className="flex flex-col gap-1">
          {node.label && !isSearch && (
            <label className="text-[12px] font-medium text-slate-700">
              {node.label}
              {node.required && <span className="ml-0.5 text-rose-500">*</span>}
            </label>
          )}
          <div className="relative flex items-center">
            {isSearch && (
              <MagnifyingGlass
                size={14}
                className="pointer-events-none absolute left-2.5 text-slate-400"
                aria-hidden="true"
              />
            )}
            <input
              type="text"
              value={val}
              disabled={Boolean(node.disabled)}
              placeholder={
                node.placeholder ??
                (isSearch ? node.label ?? t('ui.searchPlaceholder') : '')
              }
              onClick={(ev) => ev.stopPropagation()}
              onChange={(ev) =>
                setLocalValues((prev) => ({ ...prev, [node.id]: ev.target.value }))
              }
              className={[
                'h-8 w-full rounded-lg border border-slate-200 bg-white pr-2.5 text-[12.5px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400',
                isSearch ? 'pl-8' : 'pl-2.5',
              ].join(' ')}
            />
          </div>
          {node.sub && <span className="text-[11px] text-slate-500">{node.sub}</span>}
        </div>
      );
    }

    if (kind === 'textarea') {
      const val = localValues[node.id] ?? node.value ?? '';
      return wrapSelectable(
        <div className="flex flex-col gap-1">
          {node.label && (
            <label className="text-[12px] font-medium text-slate-700">
              {node.label}
              {node.required && <span className="ml-0.5 text-rose-500">*</span>}
            </label>
          )}
          <textarea
            rows={node.size === 'lg' ? 5 : node.size === 'sm' ? 2 : 3}
            value={val}
            disabled={Boolean(node.disabled)}
            placeholder={node.placeholder ?? ''}
            onClick={(ev) => ev.stopPropagation()}
            onChange={(ev) =>
              setLocalValues((prev) => ({ ...prev, [node.id]: ev.target.value }))
            }
            className="w-full resize-none rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12.5px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
          />
          {node.sub && <span className="text-[11px] text-slate-500">{node.sub}</span>}
        </div>
      );
    }

    if (kind === 'select') {
      const options =
        node.items.length > 0
          ? node.items
          : node.value
            ? [node.value]
            : ['Option A', 'Option B'];
      const curVal = localValues[node.id] ?? node.value ?? node.active ?? options[0] ?? '';
      return wrapSelectable(
        <div className="flex flex-col gap-1" onClick={(ev) => ev.stopPropagation()}>
          {node.label && (
            <span className="text-[12px] font-medium text-slate-700">
              {node.label}
              {node.required && <span className="ml-0.5 text-rose-500">*</span>}
            </span>
          )}
          <Select.Root
            value={curVal}
            disabled={Boolean(node.disabled)}
            onValueChange={(v) => {
              if (typeof v === 'string') {
                setLocalValues((prev) => ({ ...prev, [node.id]: v }));
                onSelectTarget(target);
              }
            }}
          >
            <Select.Trigger className="inline-flex h-8 w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 text-[12.5px] text-slate-800 hover:border-slate-300 disabled:opacity-50 cursor-pointer">
              <span className="truncate">
                {curVal || node.placeholder || t('ui.selectPlaceholder')}
              </span>
              <CaretDown size={12} className="shrink-0 text-slate-400" aria-hidden="true" />
            </Select.Trigger>
            <Select.Portal>
              <Select.Positioner sideOffset={4} className="z-50">
                <Select.Popup className="min-w-[160px] rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
                  {options.map((opt) => (
                    <Select.Item
                      key={opt}
                      value={opt}
                      className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                    >
                      <Select.ItemText>{opt}</Select.ItemText>
                      <Select.ItemIndicator>
                        <Check size={13} className="text-blue-600" aria-hidden="true" />
                      </Select.ItemIndicator>
                    </Select.Item>
                  ))}
                </Select.Popup>
              </Select.Positioner>
            </Select.Portal>
          </Select.Root>
          {node.sub && <span className="text-[11px] text-slate-500">{node.sub}</span>}
        </div>,
        '',
        undefined,
        true
      );
    }

    if (kind === 'switch') {
      const checked = localChecked[node.id] ?? Boolean(node.checked);
      return wrapSelectable(
        <div
          className="flex items-center justify-between gap-3 py-0.5"
          onClick={(ev) => ev.stopPropagation()}
        >
          <div className="min-w-0">
            {node.label && (
              <div className="text-[12.5px] font-medium text-slate-800">{node.label}</div>
            )}
            {node.sub && <div className="text-[11px] text-slate-500">{node.sub}</div>}
          </div>
          <Switch.Root
            checked={checked}
            disabled={Boolean(node.disabled)}
            aria-label={node.label ?? node.id}
            onCheckedChange={(v) => {
              setLocalChecked((prev) => ({ ...prev, [node.id]: v }));
              onSelectTarget(target);
            }}
            className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-slate-300 transition-colors duration-150 data-[checked]:bg-blue-600 disabled:opacity-45 cursor-pointer"
          >
            <Switch.Thumb className="block h-3.5 w-3.5 translate-x-0.5 rounded-full bg-white shadow-xs transition-transform duration-150 data-[checked]:translate-x-[18px]" />
          </Switch.Root>
        </div>,
        '',
        undefined,
        true
      );
    }

    if (kind === 'checkbox') {
      const checked = localChecked[node.id] ?? Boolean(node.checked);
      return wrapSelectable(
        <label
          onClick={(ev) => ev.stopPropagation()}
          className="inline-flex items-start gap-2 text-[12.5px] text-slate-800 cursor-pointer"
        >
          <Checkbox.Root
            checked={checked}
            disabled={Boolean(node.disabled)}
            onCheckedChange={(v) => {
              setLocalChecked((prev) => ({ ...prev, [node.id]: Boolean(v) }));
              onSelectTarget(target);
            }}
            className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border border-slate-300 bg-white text-white transition-colors data-[checked]:border-blue-600 data-[checked]:bg-blue-600 disabled:opacity-45 cursor-pointer"
          >
            <Checkbox.Indicator className="flex items-center justify-center">
              <Check size={11} weight="bold" aria-hidden="true" />
            </Checkbox.Indicator>
          </Checkbox.Root>
          <span className="min-w-0">
            <span className="block font-medium">{node.label ?? node.value ?? node.id}</span>
            {node.sub && <span className="block text-[11px] text-slate-500">{node.sub}</span>}
          </span>
        </label>,
        'inline-block',
        undefined,
        true
      );
    }

    if (kind === 'radio') {
      const options = node.items.length > 0 ? node.items : ['Option 1', 'Option 2'];
      const curVal = localValues[node.id] ?? node.active ?? node.value ?? options[0];
      return wrapSelectable(
        <div className="flex flex-col gap-1.5" onClick={(ev) => ev.stopPropagation()}>
          {node.label && (
            <span className="text-[12px] font-medium text-slate-700">{node.label}</span>
          )}
          <RadioGroup
            value={curVal}
            disabled={Boolean(node.disabled)}
            onValueChange={(v) => {
              if (typeof v === 'string') {
                setLocalValues((prev) => ({ ...prev, [node.id]: v }));
                onSelectTarget(target);
              }
            }}
            className="flex flex-wrap items-center gap-3"
          >
            {options.map((opt) => (
              <label
                key={opt}
                className="inline-flex items-center gap-1.5 text-[12.5px] text-slate-800 cursor-pointer"
              >
                <Radio.Root
                  value={opt}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-slate-300 bg-white data-[checked]:border-blue-600 cursor-pointer"
                >
                  <Radio.Indicator className="h-2 w-2 rounded-full bg-blue-600" />
                </Radio.Root>
                <span>{opt}</span>
              </label>
            ))}
          </RadioGroup>
        </div>,
        '',
        undefined,
        true
      );
    }

    // ---- FALLBACK ----
    return wrapSelectable(
      <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-2.5 text-[12px] text-slate-700">
        <div className="flex items-center gap-1.5">
          <span className="rounded bg-slate-200/80 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-slate-600">
            {node.kind}
          </span>
          {node.label && <span className="font-medium text-slate-900">{node.label}</span>}
          {node.value && <span className="text-slate-600">{node.value}</span>}
        </div>
        {node.items.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {node.items.map((it, idx) => (
              <span
                key={idx}
                className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px]"
              >
                {it}
              </span>
            ))}
          </div>
        )}
        {node.children.length > 0 && (
          <div className="mt-2 flex flex-col gap-2">{renderChildren()}</div>
        )}
      </div>
    );
  };

  const renderScreenBody = (
    screen: UiScreenIr,
    screenActive: boolean,
    interactive: boolean
  ) => {
    const visibleChildren = screen.children.filter(
      (c) => renderMode !== 'clean' || (screenActive && evalCondition(c.when, decisions))
    );
    const hasShell = visibleChildren.some((c) =>
      ['header', 'sidebar', 'main', 'footer'].includes(c.kind.toLowerCase())
    );

    if (!hasShell) {
      return (
        <div className="flex flex-1 flex-col gap-3.5 p-4">
          {screen.children.map((ch) =>
            renderNode(ch, { parentActive: screenActive, interactive })
          )}
        </div>
      );
    }

    const headers = screen.children.filter((c) => c.kind.toLowerCase() === 'header');
    const footers = screen.children.filter((c) => c.kind.toLowerCase() === 'footer');
    const sidebars = screen.children.filter((c) => c.kind.toLowerCase() === 'sidebar');
    const middleOthers = screen.children.filter(
      (c) => !['header', 'footer', 'sidebar'].includes(c.kind.toLowerCase())
    );

    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {headers.map((ch) => renderNode(ch, { parentActive: screenActive, interactive }))}
        <div className="flex min-h-[280px] flex-1">
          {sidebars.map((ch) =>
            renderNode(ch, { parentActive: screenActive, inSidebar: true, interactive })
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            {middleOthers.map((ch) => {
              const isFlush =
                ch.kind.toLowerCase() === 'main' ||
                (ch.kind.toLowerCase() === 'row' &&
                  ch.children.some((c) => ['sidebar', 'main'].includes(c.kind.toLowerCase())));
              const rendered = renderNode(ch, { parentActive: screenActive, interactive });
              if (!rendered) return null;
              return isFlush ? (
                <React.Fragment key={ch.id}>{rendered}</React.Fragment>
              ) : (
                <div key={ch.id} className="p-4">
                  {rendered}
                </div>
              );
            })}
          </div>
        </div>
        {footers.map((ch) => renderNode(ch, { parentActive: screenActive, interactive }))}
      </div>
    );
  };

  const renderScreenFrame = (
    screen: UiScreenIr,
    screenActive: boolean,
    opts: { interactive: boolean; overview?: boolean; onCloseOverlay?: () => void }
  ) => {
    const isSelected = selectedElemId === screen.id;
    const deprecated = isNodeDeprecated(screen, ir, screenActive);
    const screenTarget: CommentTarget = { kind: 'node', diagram: ui.id, id: screen.id };
    const codeCount = (screen.codeRefs?.length ?? 0) + (screen.code?.length ?? 0);
    const device = screen.device || 'desktop';
    const isMobile = device === 'mobile';
    const isModal = device === 'modal';
    const isDrawer = device === 'drawer';

    const headerBar = (
      <ArchContextMenu items={buildElementContextMenu(screen.id, true)}>
        <div
          data-ui-elem-id={screen.id}
          data-selected={isSelected ? 'true' : undefined}
          onClick={(ev) => {
            ev.stopPropagation();
            onSelectTarget(screenTarget);
          }}
          onDoubleClick={(ev) => {
            ev.stopPropagation();
            if (onInspectTarget) onInspectTarget(screenTarget);
            else onSelectTarget(screenTarget);
          }}
          className={[
            'group/ui-el relative flex items-center justify-between gap-2 border-b border-slate-200 px-3.5 py-2 select-none cursor-pointer transition-colors',
            isSelected
              ? 'bg-blue-50/85 text-blue-900'
              : 'bg-slate-100/85 text-slate-700 hover:bg-slate-100',
          ].join(' ')}
        >
          <div className="flex min-w-0 items-center gap-2">
            {device === 'desktop' && (
              <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
                <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
                <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
                <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
              </span>
            )}
            <DeviceIcon device={device} size={13} />
            <span className="truncate text-[12px] font-semibold text-slate-900">
              {screen.title}
            </span>
            <span className="shrink-0 rounded bg-white/90 px-1.5 py-0.2 font-mono text-[10px] text-slate-500 border border-slate-200/80">
              {deviceLabel(device, t)}
            </span>
            {!screenActive && (
              <span className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.2 text-[10px] font-medium text-amber-800">
                {deprecated ? t('ui.deprecated') : t('ui.inactiveBranch')}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {screen.badges.map((b) => {
              const st = badgeStyle(b, ir);
              return (
                <span
                  key={b}
                  className="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.2 text-[10px] font-medium"
                  style={{ backgroundColor: st.bg, color: st.text, borderColor: st.border }}
                >
                  {b}
                </span>
              );
            })}
            {opts.overview && (
              <button
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  handleSelectScreenPill(screen);
                }}
                aria-label={t('ui.clickToOpenScreen')}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
              >
                <ArrowUpRight size={11} aria-hidden="true" />
              </button>
            )}
            {opts.onCloseOverlay && (
              <button
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  opts.onCloseOverlay?.();
                }}
                aria-label={t('ui.overlayBack')}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 cursor-pointer"
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
          {renderElementBadgesAndCounters(screen.id, {
            note: screen.note,
            linksCount: screen.links.length,
            codeCount,
          })}
        </div>
      </ArchContextMenu>
    );

    const frameShellCls = [
      'flex flex-col overflow-hidden border bg-white shadow-sm transition-shadow',
      isSelected ? 'border-blue-500 ring-2 ring-blue-500/25' : 'border-slate-200/90',
      !screenActive ? (deprecated ? 'opacity-50 border-dashed' : 'opacity-65 border-dashed') : '',
      isMobile
        ? 'rounded-[26px] border-2 border-slate-300 shadow-md'
        : isModal
          ? 'rounded-2xl shadow-xl'
          : isDrawer
            ? 'rounded-l-2xl rounded-r-none shadow-xl h-full'
            : 'rounded-xl',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div className={frameShellCls}>
        {isMobile && (
          <div className="flex items-center justify-center bg-slate-100/85 pt-2 pb-1">
            <span className="h-1.5 w-14 rounded-full bg-slate-300" aria-hidden="true" />
          </div>
        )}
        {headerBar}
        <div className="flex min-h-0 flex-1 flex-col bg-white">
          {renderScreenBody(screen, screenActive, opts.interactive)}
        </div>
        {isMobile && (
          <div className="flex items-center justify-center border-t border-slate-100 bg-white py-2">
            <span className="h-1 w-24 rounded-full bg-slate-300" aria-hidden="true" />
          </div>
        )}
      </div>
    );
  };

  if (ui.screens.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-[var(--arch-canvas)] p-6 text-[13px] text-slate-500">
        <Browsers size={28} className="mb-2 text-slate-300" aria-hidden="true" />
        <p>{t('ui.emptyScreens')}</p>
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-[var(--arch-canvas)]"
      onClick={() => onSelectTarget(null)}
    >
      {/* Top Toolbar: Mode Switch + Screen Switcher */}
      <div
        onClick={(ev) => ev.stopPropagation()}
        className={[
          'flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white',
          inline ? 'px-2.5 py-1.5' : 'px-4 py-2',
        ].join(' ')}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {/* Mode Toggle: Single Interactive vs Multi-Screen Overview */}
          <div
            role="group"
            aria-label={t('ui.modeAria')}
            className="inline-flex h-7 shrink-0 items-center rounded-lg bg-slate-100 p-0.5 text-[11.5px] font-medium"
          >
            <button
              type="button"
              onClick={() => setViewMode('single')}
              aria-pressed={viewMode === 'single'}
              className={[
                'inline-flex h-6 items-center gap-1 rounded-md px-2 transition-colors cursor-pointer',
                viewMode === 'single'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900',
              ].join(' ')}
            >
              <Browser size={13} aria-hidden="true" />
              <span>{t('ui.modeSingle')}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('overview')}
              aria-pressed={viewMode === 'overview'}
              className={[
                'inline-flex h-6 items-center gap-1 rounded-md px-2 transition-colors cursor-pointer',
                viewMode === 'overview'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900',
              ].join(' ')}
            >
              <SquaresFour size={13} aria-hidden="true" />
              <span>{t('ui.modeOverview')}</span>
            </button>
          </div>

          {/* Screen Switcher Pills */}
          {visibleScreens.length > 1 && (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {visibleScreens.map(({ screen, active }) => {
                const isCurrent =
                  viewMode === 'single' &&
                  (overlayScreenId
                    ? overlayScreenId === screen.id
                    : activeScreenEntry?.screen.id === screen.id);
                const openCnt = commentCounts.open.get(screen.id) ?? 0;
                return (
                  <button
                    key={screen.id}
                    type="button"
                    onClick={() => handleSelectScreenPill(screen)}
                    className={[
                      'inline-flex h-7 max-w-[190px] items-center gap-1.5 rounded-lg border px-2 text-[11.5px] font-medium transition-colors cursor-pointer',
                      isCurrent
                        ? 'border-blue-300 bg-blue-50 text-blue-800 font-semibold'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900',
                      !active ? 'opacity-60 border-dashed' : '',
                    ].join(' ')}
                  >
                    <DeviceIcon device={screen.device} size={12} />
                    <span className="truncate">{screen.title}</span>
                    {openCnt > 0 && (
                      <span className="rounded-full bg-rose-600 px-1 text-[9.5px] font-bold text-white tabular-nums">
                        {openCnt}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right info: Screen count / Overlay close shortcut */}
        <div className="flex shrink-0 items-center gap-2">
          {viewMode === 'single' && overlayScreenEntry && activeScreenEntry && (
            <button
              type="button"
              onClick={() => setOverlayScreenId(null)}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-[11.5px] font-medium text-blue-700 hover:bg-blue-100 cursor-pointer"
            >
              <ArrowLeft size={12} aria-hidden="true" />
              <span>{t('ui.overlayFrom', { title: activeScreenEntry.screen.title })}</span>
            </button>
          )}
          <span className="text-[11.5px] font-medium text-slate-400 tabular-nums">
            {t('ui.screensCount', { count: visibleScreens.length })}
          </span>
        </div>
      </div>

      {/* Decision / Choice Branch Bar (when ui references decisions) */}
      <ContextualBranchBar
        decisions={usedDecisions}
        values={decisions}
        renderMode={renderMode}
        comments={comments}
        onChangeDecision={onChangeDecision}
        onToggleRenderMode={onToggleRenderMode}
        onInspectDecision={
          onInspectTarget ? (id) => onInspectTarget({ kind: 'decision', id }) : undefined
        }
      />

      {/* Optional inline choice quick-switcher pills for ui.choices */}
      {resolvedChoiceGroups.length > 0 && (
        <div
          onClick={(ev) => ev.stopPropagation()}
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-1.5 text-[11.5px]"
        >
          {resolvedChoiceGroups.map(({ group, decision }) => {
            const curVal = decisions[decision.id];
            const isConfirmed = decision.status === 'confirmed';
            return (
              <div key={group.id} className="inline-flex flex-wrap items-center gap-1">
                <span className="font-medium text-slate-500">{decision.title}:</span>
                {decision.options.map((opt) => {
                  const selected = curVal === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isConfirmed}
                      onClick={() => onChangeDecision(decision.id, opt.id)}
                      className={[
                        'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors',
                        selected
                          ? isConfirmed
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border-blue-300 bg-blue-50 text-blue-800'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100',
                        isConfirmed ? 'cursor-default opacity-80' : 'cursor-pointer',
                      ].join(' ')}
                    >
                      {isConfirmed && selected && (
                        <LockSimple size={10} weight="fill" aria-hidden="true" />
                      )}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {/* Zoomable Blueprint Stage */}
      <ZoomableCanvasStage
        scrollRef={scrollRef}
        inline={inline}
        contentWidth={computeStageWidth}
      >
        {() =>
          viewMode === 'single' ? (
            activeScreenEntry ? (
              <div className="flex flex-col items-center">
                {/* Base Viewport Container (relative for modal/drawer overlays) */}
                <div
                  className="relative w-full"
                  style={{
                    maxWidth: isOverlayDevice(activeScreenEntry.screen.device)
                      ? 720
                      : getDeviceWidth(activeScreenEntry.screen.device),
                  }}
                >
                  {isOverlayDevice(activeScreenEntry.screen.device) && !overlayScreenEntry ? (
                    /* Standalone modal/drawer preview over clean wireframe backdrop */
                    <div
                      className={[
                        'relative flex min-h-[420px] w-full rounded-2xl border border-dashed border-slate-300 bg-slate-900/12 p-6',
                        activeScreenEntry.screen.device === 'drawer'
                          ? 'items-stretch justify-end p-0 pl-16 overflow-hidden'
                          : 'items-center justify-center',
                      ].join(' ')}
                    >
                      <div
                        className="w-full"
                        style={{ maxWidth: getDeviceWidth(activeScreenEntry.screen.device) }}
                      >
                        {renderScreenFrame(
                          activeScreenEntry.screen,
                          activeScreenEntry.active,
                          { interactive: true }
                        )}
                      </div>
                    </div>
                  ) : (
                    <>
                      {renderScreenFrame(activeScreenEntry.screen, activeScreenEntry.active, {
                        interactive: true,
                      })}

                      {/* Interactive Modal / Drawer Overlay on top of Base Screen */}
                      {overlayScreenEntry && (
                        <div
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setOverlayScreenId(null);
                          }}
                          className={[
                            'absolute inset-0 z-30 flex rounded-xl bg-slate-950/35 backdrop-blur-[1px] transition-opacity',
                            overlayScreenEntry.screen.device === 'drawer'
                              ? 'items-stretch justify-end overflow-hidden'
                              : 'items-center justify-center p-6',
                          ].join(' ')}
                        >
                          <div
                            onClick={(ev) => ev.stopPropagation()}
                            className={
                              overlayScreenEntry.screen.device === 'drawer'
                                ? 'h-full w-full max-w-[420px]'
                                : 'w-full max-w-[540px]'
                            }
                          >
                            {renderScreenFrame(
                              overlayScreenEntry.screen,
                              overlayScreenEntry.active,
                              {
                                interactive: true,
                                onCloseOverlay: () => setOverlayScreenId(null),
                              }
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : null
          ) : (
            /* Multi-Screen Overview Flow Canvas */
            <div className="flex flex-wrap items-start justify-center gap-6">
              {visibleScreens.map(({ screen, active }) => {
                const outgoing = collectScreenGoTargets(screen, ui, decisions, renderMode);
                const tileW = inline ? 380 : 440;
                const naturalW = getDeviceWidth(screen.device);
                const previewScale = Math.min(1, tileW / naturalW);

                return (
                  <div
                    key={screen.id}
                    style={{ width: tileW }}
                    className="flex shrink-0 flex-col gap-2"
                  >
                    {/* Scaled preview card */}
                    <div
                      className="flex justify-center overflow-hidden rounded-xl"
                      style={{ width: tileW }}
                    >
                      <ScaledOverviewBox scale={previewScale} naturalWidth={naturalW}>
                        {renderScreenFrame(screen, active, {
                          interactive: false,
                          overview: true,
                        })}
                      </ScaledOverviewBox>
                    </div>

                    {/* Navigation flow indicators showing outgoing `go` targets */}
                    {outgoing.length > 0 && (
                      <div
                        onClick={(ev) => ev.stopPropagation()}
                        className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white/90 px-2.5 py-1.5"
                      >
                        <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-slate-400">
                          <ArrowRight size={11} aria-hidden="true" />
                          {t('ui.navFlowSummary', { count: outgoing.length })}
                        </span>
                        {outgoing.map((item, idx) => {
                          const display = item.isLocal
                            ? item.localScreen?.title ?? item.target.element ?? ''
                            : resolveRefDisplay(item.target, ir, undefined, locale).inspectorLabel;
                          return (
                            <Tooltip.Root key={`${item.fromNodeId}-${idx}`}>
                              <Tooltip.Trigger
                                render={
                                  <button
                                    type="button"
                                    onClick={() => handleNavigateGo(item.target)}
                                    className="inline-flex max-w-[180px] items-center gap-1 rounded-md border border-blue-200/90 bg-blue-50/80 px-1.5 py-0.5 text-[10.5px] font-medium text-blue-700 hover:bg-blue-100 cursor-pointer"
                                  >
                                    <span className="truncate">{item.fromLabel}</span>
                                    <ArrowRight size={9} className="shrink-0" aria-hidden="true" />
                                    <span className="truncate font-semibold">{display}</span>
                                  </button>
                                }
                              />
                              <Tooltip.Portal>
                                <Tooltip.Positioner sideOffset={6} className="z-50">
                                  <Tooltip.Popup className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] text-white shadow-md">
                                    {t('ui.goTo', { target: display })}
                                  </Tooltip.Popup>
                                </Tooltip.Positioner>
                              </Tooltip.Portal>
                            </Tooltip.Root>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        }
      </ZoomableCanvasStage>
    </div>
  );
}

/**
 * 精准测量缩放后多页总览卡片的视觉高度，避免 CSS transform 缩放留下底部空白。
 */
function ScaledOverviewBox({
  scale,
  naturalWidth,
  children,
}: {
  scale: number;
  naturalWidth: number;
  children: React.ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [h, setH] = useState<number | null>(null);

  useEffect(() => {
    const el = innerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => setH(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [scale, naturalWidth]);

  if (scale >= 0.999) {
    return <div>{children}</div>;
  }

  return (
    <div
      style={{
        width: Math.ceil(naturalWidth * scale),
        height: h !== null ? Math.ceil(h * scale) : undefined,
      }}
    >
      <div
        ref={innerRef}
        style={{
          width: naturalWidth,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
        }}
      >
        {children}
      </div>
    </div>
  );
}
