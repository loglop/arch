import React, { useCallback, useRef, useState } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  Browsers,
  Columns,
  Copy,
  Database,
  FileText,
  FlowArrow,
  Graph,
  Kanban,
  Rows,
  Table as TableIcon,
  Timer,
  X,
  XCircle,
} from '@phosphor-icons/react';
import type { ViewIr, WorkspaceIr } from '../types/arch';
import { formatViewCopyId } from '../lib/copyId';
import { useI18n } from '../lib/i18n';
import { ArchContextMenu, type ArchContextMenuEntry } from './ArchContextMenu';

export type WorkbenchItemKind =
  | 'graph'
  | 'timeline'
  | 'er'
  | 'sequence'
  | 'table'
  | 'doc'
  | 'board'
  | 'ui';

export interface WorkbenchTab {
  id: string; // `${kind}:${targetId}`
  kind: WorkbenchItemKind;
  targetId: string;
}

export interface LeafPane {
  type: 'leaf';
  id: string;
  tabs: WorkbenchTab[];
  activeTabId: string;
}

export interface SplitContainer {
  type: 'split';
  id: string;
  direction: 'horizontal' | 'vertical'; // horizontal = left|right, vertical = top|bottom
  ratio: number; // 0.2..0.8
  first: SplitNode;
  second: SplitNode;
}

export type SplitNode = LeafPane | SplitContainer;

export type DropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

let seqCounter = 1;
function nextId(prefix: string): string {
  seqCounter += 1;
  return `${prefix}_${seqCounter}_${Math.random().toString(36).slice(2, 6)}`;
}

export function makeTab(kind: WorkbenchItemKind, targetId: string): WorkbenchTab {
  return { id: `${kind}:${targetId}`, kind, targetId };
}

export function createSinglePaneTree(tabs: WorkbenchTab[], activeTabId?: string): SplitNode {
  const firstId = activeTabId ?? tabs[0]?.id ?? '';
  return {
    type: 'leaf',
    id: nextId('pane'),
    tabs,
    activeTabId: firstId,
  };
}

export function buildTreeFromView(view: ViewIr): { tree: SplitNode; activePaneId: string } {
  const panels = view.panels;
  if (panels.length === 0) {
    const pane = createSinglePaneTree([]) as LeafPane;
    return { tree: pane, activePaneId: pane.id };
  }

  const buildLeaf = (p: ViewIr['panels'][number]): LeafPane => {
    const raw = [{ kind: p.kind, targetId: p.targetId }, ...p.tabs];
    const seen = new Set<string>();
    const tabs: WorkbenchTab[] = [];
    for (const item of raw) {
      const t = makeTab(item.kind as WorkbenchItemKind, item.targetId);
      if (!seen.has(t.id)) {
        seen.add(t.id);
        tabs.push(t);
      }
    }
    return {
      type: 'leaf',
      id: nextId('pane'),
      tabs,
      activeTabId: tabs[0]?.id ?? '',
    };
  };

  if (panels.length === 1) {
    const leaf = buildLeaf(panels[0]);
    return { tree: leaf, activePaneId: leaf.id };
  }

  const first = buildLeaf(panels[0]);
  const second = buildLeaf(panels[1]);
  const tree: SplitContainer = {
    type: 'split',
    id: nextId('split'),
    direction: 'vertical', // Default: top graph + bottom wide table/doc
    ratio: 0.58,
    first,
    second,
  };
  return { tree, activePaneId: first.id };
}

export function collectAllLeaves(node: SplitNode | null): LeafPane[] {
  if (!node) return [];
  if (node.type === 'leaf') return [node];
  return [...collectAllLeaves(node.first), ...collectAllLeaves(node.second)];
}

export function findPaneContainingTab(node: SplitNode | null, tabId: string): LeafPane | null {
  if (!node) return null;
  if (node.type === 'leaf') {
    return node.tabs.some((t) => t.id === tabId) ? node : null;
  }
  return findPaneContainingTab(node.first, tabId) ?? findPaneContainingTab(node.second, tabId);
}

export function findPaneById(node: SplitNode | null, paneId: string): LeafPane | null {
  if (!node) return null;
  if (node.type === 'leaf') return node.id === paneId ? node : null;
  return findPaneById(node.first, paneId) ?? findPaneById(node.second, paneId);
}

export function openTabInTree(
  tree: SplitNode | null,
  activePaneId: string | null,
  tab: WorkbenchTab
): { tree: SplitNode; activePaneId: string } {
  if (!tree) {
    const leaf = createSinglePaneTree([tab], tab.id) as LeafPane;
    return { tree: leaf, activePaneId: leaf.id };
  }

  // If already open in any pane, activate it in place!
  const existing = findPaneContainingTab(tree, tab.id);
  if (existing) {
    return {
      tree: activateTabInTree(tree, existing.id, tab.id),
      activePaneId: existing.id,
    };
  }

  const targetId =
    (activePaneId && findPaneById(tree, activePaneId)?.id) ?? collectAllLeaves(tree)[0]?.id;

  const insert = (n: SplitNode): SplitNode => {
    if (n.type === 'leaf') {
      if (n.id !== targetId) return n;
      return {
        ...n,
        tabs: [...n.tabs, tab],
        activeTabId: tab.id,
      };
    }
    return { ...n, first: insert(n.first), second: insert(n.second) };
  };

  return { tree: insert(tree), activePaneId: targetId ?? '' };
}

export function activateTabInTree(tree: SplitNode, paneId: string, tabId: string): SplitNode {
  if (tree.type === 'leaf') {
    if (tree.id !== paneId) return tree;
    return { ...tree, activeTabId: tabId };
  }
  return {
    ...tree,
    first: activateTabInTree(tree.first, paneId, tabId),
    second: activateTabInTree(tree.second, paneId, tabId),
  };
}

function pruneEmptyPanes(node: SplitNode): SplitNode | null {
  if (node.type === 'leaf') {
    return node.tabs.length > 0 ? node : null;
  }
  const f = pruneEmptyPanes(node.first);
  const s = pruneEmptyPanes(node.second);
  if (f && s) return { ...node, first: f, second: s };
  return f ?? s;
}

export function closeTabInTree(
  tree: SplitNode,
  paneId: string,
  tabId: string
): { tree: SplitNode | null; nextActivePaneId: string | null } {
  const remove = (n: SplitNode): SplitNode => {
    if (n.type === 'leaf') {
      if (n.id !== paneId) return n;
      const idx = n.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return n;
      const nextTabs = n.tabs.filter((t) => t.id !== tabId);
      const nextActive =
        n.activeTabId === tabId
          ? nextTabs[Math.min(idx, nextTabs.length - 1)]?.id ?? ''
          : n.activeTabId;
      return { ...n, tabs: nextTabs, activeTabId: nextActive };
    }
    return { ...n, first: remove(n.first), second: remove(n.second) };
  };

  const pruned = pruneEmptyPanes(remove(tree));
  if (!pruned) return { tree: null, nextActivePaneId: null };
  const kept = findPaneById(pruned, paneId);
  return {
    tree: pruned,
    nextActivePaneId: kept ? kept.id : collectAllLeaves(pruned)[0]?.id ?? null,
  };
}

export function closePaneInTree(
  tree: SplitNode,
  paneId: string
): { tree: SplitNode | null; nextActivePaneId: string | null } {
  const removePane = (n: SplitNode): SplitNode => {
    if (n.type === 'leaf') {
      if (n.id !== paneId) return n;
      return { ...n, tabs: [], activeTabId: '' };
    }
    return { ...n, first: removePane(n.first), second: removePane(n.second) };
  };
  const pruned = pruneEmptyPanes(removePane(tree));
  if (!pruned) return { tree: null, nextActivePaneId: null };
  return {
    tree: pruned,
    nextActivePaneId: collectAllLeaves(pruned)[0]?.id ?? null,
  };
}

/** 关闭指定分屏内除目标页签之外的其他页签。 */
export function closeOtherTabsInPane(
  tree: SplitNode,
  paneId: string,
  keepTabId: string
): SplitNode {
  const apply = (n: SplitNode): SplitNode => {
    if (n.type === 'leaf') {
      if (n.id !== paneId) return n;
      const kept = n.tabs.filter((t) => t.id === keepTabId);
      if (kept.length === 0) return n;
      return { ...n, tabs: kept, activeTabId: keepTabId };
    }
    return { ...n, first: apply(n.first), second: apply(n.second) };
  };
  return apply(tree);
}

/** 关闭指定分屏内目标页签右侧的全部页签。 */
export function closeTabsToRightInPane(
  tree: SplitNode,
  paneId: string,
  tabId: string
): SplitNode {
  const apply = (n: SplitNode): SplitNode => {
    if (n.type === 'leaf') {
      if (n.id !== paneId) return n;
      const idx = n.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1 || idx >= n.tabs.length - 1) return n;
      const nextTabs = n.tabs.slice(0, idx + 1);
      const activeStillExists = nextTabs.some((t) => t.id === n.activeTabId);
      return {
        ...n,
        tabs: nextTabs,
        activeTabId: activeStillExists ? n.activeTabId : tabId,
      };
    }
    return { ...n, first: apply(n.first), second: apply(n.second) };
  };
  return apply(tree);
}

/** 将视图直接打开到当前活跃分屏右侧的新建分屏中（用于大纲右键「在右侧分屏打开」）。 */
export function openTabInRightSplit(
  tree: SplitNode | null,
  activePaneId: string | null,
  tab: WorkbenchTab
): { tree: SplitNode; activePaneId: string } {
  if (!tree) {
    const leaf = createSinglePaneTree([tab], tab.id) as LeafPane;
    return { tree: leaf, activePaneId: leaf.id };
  }
  const existing = findPaneContainingTab(tree, tab.id);
  const targetPaneId =
    (activePaneId && findPaneById(tree, activePaneId)?.id) ?? collectAllLeaves(tree)[0]?.id ?? '';

  if (existing) {
    if (existing.id === targetPaneId && existing.tabs.length <= 1) {
      return { tree: activateTabInTree(tree, existing.id, tab.id), activePaneId: existing.id };
    }
    return moveOrSplitTabInTree(tree, existing.id, tab.id, targetPaneId, 'right');
  }

  const newLeaf: LeafPane = {
    type: 'leaf',
    id: nextId('pane'),
    tabs: [tab],
    activeTabId: tab.id,
  };
  const split = (n: SplitNode): SplitNode => {
    if (n.type === 'leaf') {
      if (n.id !== targetPaneId) return n;
      return {
        type: 'split',
        id: nextId('split'),
        direction: 'horizontal',
        ratio: 0.5,
        first: n,
        second: newLeaf,
      };
    }
    return { ...n, first: split(n.first), second: split(n.second) };
  };
  return { tree: split(tree), activePaneId: newLeaf.id };
}

export function moveOrSplitTabInTree(
  tree: SplitNode,
  sourcePaneId: string,
  tabId: string,
  targetPaneId: string,
  zone: DropZone,
  insertBeforeTabId?: string
): { tree: SplitNode; activePaneId: string } {
  const sourcePane = findPaneById(tree, sourcePaneId);
  const tab = sourcePane?.tabs.find((t) => t.id === tabId);
  if (!sourcePane || !tab) {
    return { tree, activePaneId: targetPaneId };
  }

  // No-op if trying to split a pane's only tab against itself
  if (sourcePaneId === targetPaneId && sourcePane.tabs.length <= 1 && zone !== 'center') {
    return { tree, activePaneId: targetPaneId };
  }

  // Same-pane reorder on tab bar
  if (sourcePaneId === targetPaneId && zone === 'center') {
    if (!insertBeforeTabId || insertBeforeTabId === tabId) {
      return { tree: activateTabInTree(tree, targetPaneId, tabId), activePaneId: targetPaneId };
    }
    const reorder = (n: SplitNode): SplitNode => {
      if (n.type === 'leaf') {
        if (n.id !== targetPaneId) return n;
        const without = n.tabs.filter((t) => t.id !== tabId);
        const idx = without.findIndex((t) => t.id === insertBeforeTabId);
        const nextTabs =
          idx >= 0 ? [...without.slice(0, idx), tab, ...without.slice(idx)] : [...without, tab];
        return { ...n, tabs: nextTabs, activeTabId: tab.id };
      }
      return { ...n, first: reorder(n.first), second: reorder(n.second) };
    };
    return { tree: reorder(tree), activePaneId: targetPaneId };
  }

  // 1. Remove from source pane (without pruning yet if targetPaneId === sourcePaneId)
  const removeFromSource = (n: SplitNode): SplitNode => {
    if (n.type === 'leaf') {
      if (n.id !== sourcePaneId) return n;
      const idx = n.tabs.findIndex((t) => t.id === tabId);
      const nextTabs = n.tabs.filter((t) => t.id !== tabId);
      const nextActive =
        n.activeTabId === tabId
          ? nextTabs[Math.min(idx, nextTabs.length - 1)]?.id ?? ''
          : n.activeTabId;
      return { ...n, tabs: nextTabs, activeTabId: nextActive };
    }
    return { ...n, first: removeFromSource(n.first), second: removeFromSource(n.second) };
  };

  let newActivePaneId = targetPaneId;

  // 2. Insert into target pane (merge or split)
  const applyTarget = (n: SplitNode): SplitNode => {
    if (n.type === 'leaf') {
      if (n.id !== targetPaneId) return n;
      if (zone === 'center') {
        const withoutDup = n.tabs.filter((t) => t.id !== tab.id);
        const idx = insertBeforeTabId
          ? withoutDup.findIndex((t) => t.id === insertBeforeTabId)
          : -1;
        const nextTabs =
          idx >= 0
            ? [...withoutDup.slice(0, idx), tab, ...withoutDup.slice(idx)]
            : [...withoutDup, tab];
        return { ...n, tabs: nextTabs, activeTabId: tab.id };
      }

      const newLeaf: LeafPane = {
        type: 'leaf',
        id: nextId('pane'),
        tabs: [tab],
        activeTabId: tab.id,
      };
      newActivePaneId = newLeaf.id;
      const direction: 'horizontal' | 'vertical' =
        zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical';
      const firstIsNew = zone === 'left' || zone === 'top';
      return {
        type: 'split',
        id: nextId('split'),
        direction,
        ratio: 0.5,
        first: firstIsNew ? newLeaf : n,
        second: firstIsNew ? n : newLeaf,
      };
    }
    return { ...n, first: applyTarget(n.first), second: applyTarget(n.second) };
  };

  const afterBoth = applyTarget(removeFromSource(tree));
  const pruned = pruneEmptyPanes(afterBoth) ?? tree;
  return { tree: pruned, activePaneId: newActivePaneId };
}

export function updateSplitRatio(tree: SplitNode, splitId: string, ratio: number): SplitNode {
  const clamped = Math.max(0.2, Math.min(0.8, ratio));
  if (tree.type === 'leaf') return tree;
  if (tree.id === splitId) {
    return { ...tree, ratio: clamped };
  }
  return {
    ...tree,
    first: updateSplitRatio(tree.first, splitId, clamped),
    second: updateSplitRatio(tree.second, splitId, clamped),
  };
}

function tabExistsInIr(ir: WorkspaceIr, tab: WorkbenchTab): boolean {
  switch (tab.kind) {
    case 'graph':
      return ir.graphs.some((x) => x.id === tab.targetId);
    case 'timeline':
      return ir.timelines.some((x) => x.id === tab.targetId);
    case 'er':
      return ir.ers.some((x) => x.id === tab.targetId);
    case 'sequence':
      return ir.sequences.some((x) => x.id === tab.targetId);
    case 'table':
      return ir.tables.some((x) => x.id === tab.targetId);
    case 'doc':
      return ir.docs.some((x) => x.id === tab.targetId);
    case 'board':
      return (ir.boards ?? []).some((x) => x.id === tab.targetId);
    case 'ui':
      return (ir.uis ?? []).some((x) => x.id === tab.targetId);
    default:
      return false;
  }
}

export function sanitizeSplitTree(raw: unknown, ir: WorkspaceIr): SplitNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === 'leaf' && Array.isArray(obj.tabs)) {
    const validTabs: WorkbenchTab[] = [];
    const seen = new Set<string>();
    for (const t of obj.tabs) {
      if (!t || typeof t !== 'object') continue;
      const item = t as Partial<WorkbenchTab>;
      if (typeof item.kind !== 'string' || typeof item.targetId !== 'string') continue;
      const tab = makeTab(item.kind as WorkbenchItemKind, item.targetId);
      if (!seen.has(tab.id) && tabExistsInIr(ir, tab)) {
        seen.add(tab.id);
        validTabs.push(tab);
      }
    }
    if (validTabs.length === 0) return null;
    const rawActive = typeof obj.activeTabId === 'string' ? obj.activeTabId : '';
    const activeTabId = validTabs.some((t) => t.id === rawActive) ? rawActive : validTabs[0].id;
    return {
      type: 'leaf',
      id: typeof obj.id === 'string' && obj.id ? obj.id : nextId('pane'),
      tabs: validTabs,
      activeTabId,
    };
  }
  if (obj.type === 'split') {
    const first = sanitizeSplitTree(obj.first, ir);
    const second = sanitizeSplitTree(obj.second, ir);
    if (first && second) {
      const direction = obj.direction === 'horizontal' ? 'horizontal' : 'vertical';
      const rawRatio = typeof obj.ratio === 'number' && Number.isFinite(obj.ratio) ? obj.ratio : 0.5;
      return {
        type: 'split',
        id: typeof obj.id === 'string' && obj.id ? obj.id : nextId('split'),
        direction,
        ratio: Math.max(0.2, Math.min(0.8, rawRatio)),
        first,
        second,
      };
    }
    return first ?? second;
  }
  return null;
}

export function lookupWorkbenchTitle(ir: WorkspaceIr, kind: WorkbenchItemKind, id: string): string {
  if (kind === 'graph') return ir.graphs.find((x) => x.id === id)?.title ?? id;
  if (kind === 'timeline') return ir.timelines.find((x) => x.id === id)?.title ?? id;
  if (kind === 'er') return ir.ers.find((x) => x.id === id)?.title ?? id;
  if (kind === 'sequence') return ir.sequences.find((x) => x.id === id)?.title ?? id;
  if (kind === 'table') return ir.tables.find((x) => x.id === id)?.title ?? id;
  if (kind === 'doc') return ir.docs.find((x) => x.id === id)?.title ?? id;
  if (kind === 'board') return (ir.boards ?? []).find((x) => x.id === id)?.title ?? id;
  if (kind === 'ui') return (ir.uis ?? []).find((x) => x.id === id)?.title ?? id;
  return id;
}

function TabIcon({ kind }: { kind: WorkbenchItemKind }) {
  switch (kind) {
    case 'graph':
      return <Graph size={14} className="shrink-0" aria-hidden="true" />;
    case 'timeline':
      return <Timer size={14} className="shrink-0" aria-hidden="true" />;
    case 'er':
      return <Database size={14} className="shrink-0" aria-hidden="true" />;
    case 'sequence':
      return <FlowArrow size={14} className="shrink-0" aria-hidden="true" />;
    case 'table':
      return <TableIcon size={14} className="shrink-0" aria-hidden="true" />;
    case 'doc':
      return <FileText size={14} className="shrink-0" aria-hidden="true" />;
    case 'board':
      return <Kanban size={14} className="shrink-0" aria-hidden="true" />;
    case 'ui':
      return <Browsers size={14} className="shrink-0" aria-hidden="true" />;
  }
}

interface DragPayload {
  paneId: string;
  tabId: string;
}

interface SplitWorkbenchProps {
  tree: SplitNode | null;
  activePaneId: string | null;
  ir: WorkspaceIr;
  onActivatePane: (paneId: string) => void;
  onSelectTab: (paneId: string, tabId: string) => void;
  onCloseTab: (paneId: string, tabId: string) => void;
  onCloseOtherTabs?: (paneId: string, tabId: string) => void;
  onCloseRightTabs?: (paneId: string, tabId: string) => void;
  onClosePane: (paneId: string) => void;
  onCopyText?: (text: string) => void;
  onDropTab: (
    sourcePaneId: string,
    tabId: string,
    targetPaneId: string,
    zone: DropZone,
    insertBeforeTabId?: string
  ) => void;
  onResizeSplit: (splitId: string, ratio: number) => void;
  renderTabContent: (tab: WorkbenchTab) => React.ReactNode;
}

export function SplitWorkbench({
  tree,
  activePaneId,
  ir,
  onActivatePane,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseRightTabs,
  onClosePane,
  onCopyText,
  onDropTab,
  onResizeSplit,
  renderTabContent,
}: SplitWorkbenchProps) {
  const { t } = useI18n();
  const dragRef = useRef<DragPayload | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropPreview, setDropPreview] = useState<{ paneId: string; zone: DropZone } | null>(null);

  const clearDrag = useCallback(() => {
    dragRef.current = null;
    setDraggingId(null);
    setDropPreview(null);
  }, []);

  if (!tree) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-[#F3F5F8] p-8 text-center">
        <p className="text-[14px] font-medium text-slate-700">{t('workbench.emptyTitle')}</p>
        <p className="mt-1 text-[13px] text-slate-500">{t('workbench.emptyDesc')}</p>
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-hidden bg-[#F3F5F8]">
      <SplitNodeView
        node={tree}
        treeRoot={tree}
        activePaneId={activePaneId}
        ir={ir}
        dragRef={dragRef}
        draggingId={draggingId}
        dropPreview={dropPreview}
        onStartDrag={(p) => {
          dragRef.current = p;
          setDraggingId(p.tabId);
        }}
        onEndDrag={clearDrag}
        onHoverDrop={setDropPreview}
        onActivatePane={onActivatePane}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onCloseOtherTabs={onCloseOtherTabs}
        onCloseRightTabs={onCloseRightTabs}
        onClosePane={onClosePane}
        onCopyText={onCopyText}
        onDropTab={(srcPane, tabId, tgtPane, zone, beforeId) => {
          onDropTab(srcPane, tabId, tgtPane, zone, beforeId);
          clearDrag();
        }}
        onResizeSplit={onResizeSplit}
        renderTabContent={renderTabContent}
      />
    </div>
  );
}

function SplitNodeView({
  node,
  treeRoot,
  activePaneId,
  ir,
  dragRef,
  draggingId,
  dropPreview,
  onStartDrag,
  onEndDrag,
  onHoverDrop,
  onActivatePane,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseRightTabs,
  onClosePane,
  onCopyText,
  onDropTab,
  onResizeSplit,
  renderTabContent,
}: {
  node: SplitNode;
  treeRoot: SplitNode;
  activePaneId: string | null;
  ir: WorkspaceIr;
  dragRef: React.MutableRefObject<DragPayload | null>;
  draggingId: string | null;
  dropPreview: { paneId: string; zone: DropZone } | null;
  onStartDrag: (p: DragPayload) => void;
  onEndDrag: () => void;
  onHoverDrop: (preview: { paneId: string; zone: DropZone } | null) => void;
  onActivatePane: (paneId: string) => void;
  onSelectTab: (paneId: string, tabId: string) => void;
  onCloseTab: (paneId: string, tabId: string) => void;
  onCloseOtherTabs?: (paneId: string, tabId: string) => void;
  onCloseRightTabs?: (paneId: string, tabId: string) => void;
  onClosePane: (paneId: string) => void;
  onCopyText?: (text: string) => void;
  onDropTab: (
    sourcePaneId: string,
    tabId: string,
    targetPaneId: string,
    zone: DropZone,
    insertBeforeTabId?: string
  ) => void;
  onResizeSplit: (splitId: string, ratio: number) => void;
  renderTabContent: (tab: WorkbenchTab) => React.ReactNode;
}) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);

  if (node.type === 'split') {
    const isHoriz = node.direction === 'horizontal';

    const handleSashPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
      ev.preventDefault();
      const target = ev.currentTarget;
      target.setPointerCapture(ev.pointerId);
      const container = containerRef.current;
      if (!container) return;

      const onMove = (me: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        const ratio = isHoriz
          ? (me.clientX - rect.left) / rect.width
          : (me.clientY - rect.top) / rect.height;
        onResizeSplit(node.id, ratio);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };

    return (
      <div
        ref={containerRef}
        className={['flex h-full w-full overflow-hidden', isHoriz ? 'flex-row' : 'flex-col'].join(' ')}
      >
        <div
          className="min-h-0 min-w-0 overflow-hidden"
          style={{ flexBasis: `${node.ratio * 100}%`, flexGrow: 0, flexShrink: 0 }}
        >
          <SplitNodeView
            node={node.first}
            treeRoot={treeRoot}
            activePaneId={activePaneId}
            ir={ir}
            dragRef={dragRef}
            draggingId={draggingId}
            dropPreview={dropPreview}
            onStartDrag={onStartDrag}
            onEndDrag={onEndDrag}
            onHoverDrop={onHoverDrop}
            onActivatePane={onActivatePane}
            onSelectTab={onSelectTab}
            onCloseTab={onCloseTab}
            onCloseOtherTabs={onCloseOtherTabs}
            onCloseRightTabs={onCloseRightTabs}
            onClosePane={onClosePane}
            onCopyText={onCopyText}
            onDropTab={onDropTab}
            onResizeSplit={onResizeSplit}
            renderTabContent={renderTabContent}
          />
        </div>

        {/* Draggable Split Sash */}
        <div
          role="separator"
          aria-orientation={isHoriz ? 'vertical' : 'horizontal'}
          onPointerDown={handleSashPointerDown}
          className={[
            'group relative z-20 shrink-0 bg-slate-200 transition-colors duration-150 hover:bg-blue-500',
            isHoriz ? 'w-[3px] cursor-col-resize' : 'h-[3px] cursor-row-resize',
          ].join(' ')}
        />

        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <SplitNodeView
            node={node.second}
            treeRoot={treeRoot}
            activePaneId={activePaneId}
            ir={ir}
            dragRef={dragRef}
            draggingId={draggingId}
            dropPreview={dropPreview}
            onStartDrag={onStartDrag}
            onEndDrag={onEndDrag}
            onHoverDrop={onHoverDrop}
            onActivatePane={onActivatePane}
            onSelectTab={onSelectTab}
            onCloseTab={onCloseTab}
            onCloseOtherTabs={onCloseOtherTabs}
            onCloseRightTabs={onCloseRightTabs}
            onClosePane={onClosePane}
            onCopyText={onCopyText}
            onDropTab={onDropTab}
            onResizeSplit={onResizeSplit}
            renderTabContent={renderTabContent}
          />
        </div>
      </div>
    );
  }

  // Leaf Pane
  const isActivePane = activePaneId === node.id;
  const activeTab = node.tabs.find((t) => t.id === node.activeTabId) ?? node.tabs[0];
  const paneDropZone = dropPreview?.paneId === node.id ? dropPreview.zone : null;

  const parsePayload = (dt: DataTransfer): DragPayload | null => {
    if (dragRef.current) return dragRef.current;
    try {
      const raw = dt.getData('application/x-arch-tab') || dt.getData('text/plain');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as DragPayload;
      if (parsed.paneId && parsed.tabId) return parsed;
    } catch {
      return null;
    }
    return null;
  };

  const canSplitAgainstSelf = (srcPaneId: string): boolean => {
    if (srcPaneId !== node.id) return true;
    const p = findPaneById(treeRoot, srcPaneId);
    return (p?.tabs.length ?? 0) > 1;
  };

  const handleBodyDragOver = (ev: React.DragEvent<HTMLDivElement>) => {
    const payload = parsePayload(ev.dataTransfer);
    if (!payload) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
    const rect = ev.currentTarget.getBoundingClientRect();
    const rx = (ev.clientX - rect.left) / Math.max(1, rect.width);
    const ry = (ev.clientY - rect.top) / Math.max(1, rect.height);

    let zone: DropZone = 'center';
    if (rx < 0.25) zone = 'left';
    else if (rx > 0.75) zone = 'right';
    else if (ry < 0.25) zone = 'top';
    else if (ry > 0.75) zone = 'bottom';

    if (zone !== 'center' && !canSplitAgainstSelf(payload.paneId)) {
      onHoverDrop(null);
      return;
    }
    if (zone === 'center' && payload.paneId === node.id) {
      onHoverDrop(null);
      return;
    }
    if (dropPreview?.paneId !== node.id || dropPreview?.zone !== zone) {
      onHoverDrop({ paneId: node.id, zone });
    }
  };

  const handleBodyDrop = (ev: React.DragEvent<HTMLDivElement>) => {
    const payload = parsePayload(ev.dataTransfer);
    if (!payload) return;
    ev.preventDefault();
    const rect = ev.currentTarget.getBoundingClientRect();
    const rx = (ev.clientX - rect.left) / Math.max(1, rect.width);
    const ry = (ev.clientY - rect.top) / Math.max(1, rect.height);
    let zone: DropZone = 'center';
    if (rx < 0.25) zone = 'left';
    else if (rx > 0.75) zone = 'right';
    else if (ry < 0.25) zone = 'top';
    else if (ry > 0.75) zone = 'bottom';

    if (zone !== 'center' && !canSplitAgainstSelf(payload.paneId)) {
      onEndDrag();
      return;
    }
    onDropTab(payload.paneId, payload.tabId, node.id, zone);
  };

  return (
    <section
      data-pane-id={node.id}
      onMouseDown={() => {
        if (!isActivePane) onActivatePane(node.id);
      }}
      className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-white"
    >
      {/* Horizontal Draggable Tab Bar (36px) + Rightmost Close-Pane Button */}
      <div
        className={[
          'flex h-9 shrink-0 items-stretch border-b border-slate-200',
          isActivePane ? 'bg-slate-50/90' : 'bg-slate-100/70',
        ].join(' ')}
      >
        <div
          role="tablist"
          aria-label={t('workbench.tabsAria')}
          onDragOver={(ev) => {
            const payload = parsePayload(ev.dataTransfer);
            if (!payload) return;
            ev.preventDefault();
            ev.dataTransfer.dropEffect = 'move';
          }}
          onDrop={(ev) => {
            const payload = parsePayload(ev.dataTransfer);
            if (!payload) return;
            ev.preventDefault();
            onDropTab(payload.paneId, payload.tabId, node.id, 'center');
          }}
          className="flex min-w-0 flex-1 items-stretch overflow-x-auto pl-1"
        >
          {node.tabs.map((tab, tabIdx) => {
            const isCur = tab.id === activeTab?.id;
            const label = lookupWorkbenchTitle(ir, tab.kind, tab.targetId);
            const hasOthers = node.tabs.length > 1;
            const hasRight = tabIdx < node.tabs.length - 1;
            const viewCopyId = formatViewCopyId(tab.kind, tab.targetId);
            const tabMenuItems: ArchContextMenuEntry[] = [
              { kind: 'label', id: 'lbl', text: viewCopyId },
              ...(onCopyText
                ? [
                    {
                      kind: 'item' as const,
                      id: 'copy-id',
                      label: t('contextMenu.copyViewId'),
                      icon: <Copy size={13} aria-hidden="true" />,
                      onSelect: () => onCopyText(viewCopyId),
                    },
                    { kind: 'separator' as const, id: 'sep-copy' },
                  ]
                : []),
              {
                kind: 'item',
                id: 'split-right',
                label: t('contextMenu.splitRight'),
                icon: <Columns size={13} aria-hidden="true" />,
                disabled: !hasOthers,
                onSelect: () => onDropTab(node.id, tab.id, node.id, 'right'),
              },
              {
                kind: 'item',
                id: 'split-down',
                label: t('contextMenu.splitDown'),
                icon: <Rows size={13} aria-hidden="true" />,
                disabled: !hasOthers,
                onSelect: () => onDropTab(node.id, tab.id, node.id, 'bottom'),
              },
              { kind: 'separator', id: 'sep-close' },
              {
                kind: 'item',
                id: 'close',
                label: t('contextMenu.closeTab'),
                icon: <X size={13} aria-hidden="true" />,
                onSelect: () => onCloseTab(node.id, tab.id),
              },
              {
                kind: 'item',
                id: 'close-others',
                label: t('contextMenu.closeOtherTabs'),
                disabled: !hasOthers || !onCloseOtherTabs,
                onSelect: () => onCloseOtherTabs?.(node.id, tab.id),
              },
              {
                kind: 'item',
                id: 'close-right',
                label: t('contextMenu.closeRightTabs'),
                disabled: !hasRight || !onCloseRightTabs,
                onSelect: () => onCloseRightTabs?.(node.id, tab.id),
              },
              {
                kind: 'item',
                id: 'close-all',
                label: t('contextMenu.closeAllTabs'),
                icon: <XCircle size={13} aria-hidden="true" />,
                danger: true,
                onSelect: () => onClosePane(node.id),
              },
            ];
            return (
              <ArchContextMenu key={tab.id} items={tabMenuItems}>
                <div
                  role="tab"
                  aria-selected={isCur}
                  draggable
                  data-tab-id={tab.id}
                  onDragStart={(ev) => {
                    const payload: DragPayload = { paneId: node.id, tabId: tab.id };
                    ev.dataTransfer.effectAllowed = 'move';
                    ev.dataTransfer.setData('application/x-arch-tab', JSON.stringify(payload));
                    ev.dataTransfer.setData('text/plain', JSON.stringify(payload));
                    onStartDrag(payload);
                  }}
                  onDragEnd={onEndDrag}
                  onDragOver={(ev) => {
                    const payload = parsePayload(ev.dataTransfer);
                    if (!payload) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                  }}
                  onDrop={(ev) => {
                    const payload = parsePayload(ev.dataTransfer);
                    if (!payload) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    onDropTab(payload.paneId, payload.tabId, node.id, 'center', tab.id);
                  }}
                  onClick={() => onSelectTab(node.id, tab.id)}
                  onAuxClick={(ev) => {
                    if (ev.button === 1) {
                      ev.preventDefault();
                      onCloseTab(node.id, tab.id);
                    }
                  }}
                  className={[
                    'group relative flex max-w-[240px] shrink-0 items-center gap-1.5 border-r border-slate-200/70 px-3 text-[13px] select-none transition-colors duration-150 cursor-pointer',
                    isCur
                      ? 'bg-white font-semibold text-slate-900 after:absolute after:inset-x-0 after:top-0 after:h-[2px] after:bg-blue-600'
                      : 'text-slate-600 hover:bg-white/70 hover:text-slate-900',
                    draggingId === tab.id ? 'opacity-45' : '',
                  ].join(' ')}
                >
                  <span className={isCur ? 'text-blue-600' : 'text-slate-400'}>
                    <TabIcon kind={tab.kind} />
                  </span>
                  <span className="truncate">{label}</span>
                  <button
                    type="button"
                    aria-label={t('workbench.closeTabAria', { label })}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onCloseTab(node.id, tab.id);
                    }}
                    className={[
                      'ml-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 transition-colors duration-150 hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer',
                      isCur ? 'opacity-80 hover:opacity-100' : 'opacity-0 group-hover:opacity-100',
                    ].join(' ')}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              </ArchContextMenu>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center border-l border-slate-200/80 px-1">
          <Tooltip.Root>
            <Tooltip.Trigger
              render={
                <button
                  type="button"
                  aria-label={t('workbench.closePaneAria')}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onClosePane(node.id);
                  }}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors duration-150 hover:bg-slate-200/70 hover:text-slate-900 cursor-pointer"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              }
            />
            <Tooltip.Portal>
              <Tooltip.Positioner sideOffset={6} className="z-50">
                <Tooltip.Popup className="rounded-lg bg-slate-900 px-2.5 py-1 text-[12px] font-medium text-white shadow-md">
                  {t('workbench.closePaneAria')}
                </Tooltip.Popup>
              </Tooltip.Positioner>
            </Tooltip.Portal>
          </Tooltip.Root>
        </div>
      </div>

      {/* Pane Body + Live 4-Direction Split Drop Overlay */}
      <div
        onDragOver={handleBodyDragOver}
        onDragLeave={(ev) => {
          if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
            if (dropPreview?.paneId === node.id) onHoverDrop(null);
          }
        }}
        onDrop={handleBodyDrop}
        className="relative min-h-0 flex-1 overflow-hidden bg-white"
      >
        {activeTab && (
          <div className="h-full w-full overflow-auto">{renderTabContent(activeTab)}</div>
        )}

        {paneDropZone && (
          <div className="pointer-events-none absolute inset-0 z-30">
            <div
              className={[
                'absolute flex items-center justify-center rounded-lg border-2 border-blue-500/80 bg-blue-500/12 text-[13px] font-semibold text-blue-800 backdrop-blur-[1px] transition-all duration-150',
                paneDropZone === 'left'
                  ? 'inset-y-2 left-2 w-[calc(50%-0.5rem)]'
                  : paneDropZone === 'right'
                    ? 'inset-y-2 right-2 w-[calc(50%-0.5rem)]'
                    : paneDropZone === 'top'
                      ? 'inset-x-2 top-2 h-[calc(50%-0.5rem)]'
                      : paneDropZone === 'bottom'
                        ? 'inset-x-2 bottom-2 h-[calc(50%-0.5rem)]'
                        : 'inset-2',
              ].join(' ')}
            >
              <span className="rounded-md bg-white/95 px-2.5 py-1 shadow-xs">
                {paneDropZone === 'left'
                  ? t('workbench.dropLeft')
                  : paneDropZone === 'right'
                    ? t('workbench.dropRight')
                    : paneDropZone === 'top'
                      ? t('workbench.dropTop')
                      : paneDropZone === 'bottom'
                        ? t('workbench.dropBottom')
                        : t('workbench.dropCenter')}
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
