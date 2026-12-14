import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  ArrowCounterClockwise,
  ArrowSquareIn,
  ArrowUpRight,
  ChatCircleDots,
  Check,
  CheckCircle,
  CircleNotch,
  Code,
  Copy,
  Crosshair,
  DownloadSimple,
  FolderOpen,
  Funnel,
  Info,
  PaperPlaneRight,
  PencilSimple,
  Prohibit,
  PushPin,
  Swap,
  Table as TableIcon,
  Trash,
  Warning,
  X,
} from '@phosphor-icons/react';
import type {
  CommentEntry,
  CommentTarget,
  DecisionValue,
  RefTarget,
  TableRefFilter,
  WorkspaceIr,
} from '../types/arch';
import {
  badgeStyle,
  evalCondition,
  extractSimpleActivation,
  findDocBlock,
  findUiElement,
  isNodeDeprecated,
  resolveNode,
  uiNodeDisplayTitle,
} from '../lib/eval';
import { copyText } from '../lib/api';
import { formatTargetCopyId } from '../lib/copyId';
import { computeNodeBacklinks, formatTableRowPreview } from '../lib/backlinks';
import { resolveDrilldownLabel } from '../lib/drilldown';
import { formatMessage, useI18n, type Locale } from '../lib/i18n';
import { MediaRefPreview } from './InlineMedia';
import { InlineRefText } from './InlineRefText';
import { CodeAnchorList } from './CodeAnchorChip';
import { normalizeCodeAnchors } from '../lib/codeAnchors';
import { RefLinkChip } from './RefLinkChip';

export interface CommentsDrawerProps {
  open: boolean;
  onClose: () => void;
  ir: WorkspaceIr;
  comments: CommentEntry[];
  selectedTarget: CommentTarget | null;
  onLocateTarget: (target: CommentTarget) => void;
  onInspectTarget: (target: CommentTarget) => void;
  onUpdateCommentBody: (id: string, body: string) => Promise<boolean>;
  onToggleCommentStatus: (id: string, nextStatus: 'open' | 'resolved') => Promise<void>;
  onDeleteComment: (id: string) => Promise<void>;
  browserStorageMode?: boolean;
  onImportCommentsJson?: () => void;
  onExportCommentsJson?: () => void;
}

interface InspectorDrawerProps {
  open: boolean;
  onCloseDrawer: () => void;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  comments: CommentEntry[];
  showResolved: boolean;
  onToggleShowResolved?: () => void;
  selectedTarget: CommentTarget | null;
  submitting: boolean;
  onCloseSelection: () => void;
  onLocateTarget: (target: CommentTarget) => void;
  onAddComment: (target: CommentTarget, body: string) => Promise<void>;
  onUpdateCommentBody: (id: string, body: string) => Promise<boolean>;
  onToggleCommentStatus: (id: string, nextStatus: 'open' | 'resolved') => Promise<void>;
  onDeleteComment: (id: string) => Promise<void>;
  onJumpRef: (ref: RefTarget) => void;
  onDrilldown?: (fromGraphId: string, fromNodeId: string, ref: RefTarget) => void;
  onOpenTableFilter: (filter: TableRefFilter) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  browserStorageMode?: boolean;
  onExportCommentsJson?: () => void;
}

interface TargetDisplayInfo {
  kindLabel: string;
  diagramTitle: string;
  elementTitle: string;
  rawRef: string;
}

/** 将结构化 CommentTarget 解析为人类可读的图谱名与元素标题，便于在全部评论中快速识别与定位。 */
function describeCommentTarget(ir: WorkspaceIr, t: CommentTarget, locale: Locale): TargetDisplayInfo {
  switch (t.kind) {
    case 'node': {
      const g = ir.graphs.find((x) => x.id === t.diagram);
      if (g) {
        const n = g.nodes.find((x) => x.id === t.id);
        return {
          kindLabel: formatMessage(locale, 'inspector.kindNode'),
          diagramTitle: g.title,
          elementTitle: n?.title ?? t.id,
          rawRef: `${t.diagram}#${t.id}`,
        };
      }
      const er = ir.ers.find((x) => x.id === t.diagram);
      if (er) {
        const e = er.entities.find((x) => x.id === t.id);
        return {
          kindLabel: formatMessage(locale, 'inspector.kindEntity'),
          diagramTitle: er.title,
          elementTitle: e?.title ?? t.id,
          rawRef: `${t.diagram}#${t.id}`,
        };
      }
      const tl = ir.timelines.find((x) => x.id === t.diagram);
      if (tl) {
        for (const lane of tl.lanes) {
          const bar = lane.bars.find((b) => b.id === t.id);
          if (bar) {
            return {
              kindLabel: formatMessage(locale, 'inspector.kindTimeline'),
              diagramTitle: tl.title,
              elementTitle: bar.title,
              rawRef: `${t.diagram}#${t.id}`,
            };
          }
        }
        const ms = tl.milestones.find((m) => m.id === t.id);
        if (ms) {
          return {
            kindLabel: formatMessage(locale, 'inspector.kindTimeline'),
            diagramTitle: tl.title,
            elementTitle: `${ms.at} ${ms.title}`,
            rawRef: `${t.diagram}#${t.id}`,
          };
        }
        return {
          kindLabel: formatMessage(locale, 'inspector.kindTimeline'),
          diagramTitle: tl.title,
          elementTitle: t.id,
          rawRef: `${t.diagram}#${t.id}`,
        };
      }
      const seq = ir.sequences.find((x) => x.id === t.diagram);
      if (seq) {
        const p = seq.participants.find((x) => x.id === t.id);
        const st = seq.steps.find((x) => x.id === t.id);
        const title =
          p?.title ??
          (st ? (st.kind === 'message' ? st.label : st.text.slice(0, 48)) : t.id);
        return {
          kindLabel: formatMessage(locale, 'inspector.kindSequence'),
          diagramTitle: seq.title,
          elementTitle: title,
          rawRef: `${t.diagram}#${t.id}`,
        };
      }
      const ui = (ir.uis ?? []).find((x) => x.id === t.diagram);
      if (ui) {
        const hit = findUiElement(ui, t.id);
        if (hit?.type === 'screen') {
          return {
            kindLabel: formatMessage(locale, 'inspector.kindUiScreen'),
            diagramTitle: ui.title,
            elementTitle: hit.screen.title,
            rawRef: `${t.diagram}#${t.id}`,
          };
        }
        if (hit?.type === 'node') {
          return {
            kindLabel: formatMessage(locale, 'inspector.kindUi'),
            diagramTitle: ui.title,
            elementTitle: uiNodeDisplayTitle(hit.node),
            rawRef: `${t.diagram}#${t.id}`,
          };
        }
        return {
          kindLabel: formatMessage(locale, 'inspector.kindUi'),
          diagramTitle: ui.title,
          elementTitle: t.id,
          rawRef: `${t.diagram}#${t.id}`,
        };
      }
      return {
        kindLabel: formatMessage(locale, 'inspector.kindNode'),
        diagramTitle: t.diagram,
        elementTitle: t.id,
        rawRef: `${t.diagram}#${t.id}`,
      };
    }
    case 'group': {
      const g = ir.graphs.find((x) => x.id === t.diagram);
      const grp = g?.groups.find((x) => x.id === t.id);
      return {
        kindLabel: formatMessage(locale, 'inspector.kindGroup'),
        diagramTitle: g?.title ?? t.diagram,
        elementTitle: grp?.title ?? t.id,
        rawRef: `${t.diagram}#${t.id}`,
      };
    }
    case 'edge': {
      const g = ir.graphs.find((x) => x.id === t.diagram);
      if (g) {
        const matched = g.edges.filter((e) => e.from === t.from && e.to === t.to);
        const edge = matched[t.edgeIndex ?? 0] ?? matched[0];
        return {
          kindLabel: formatMessage(locale, 'inspector.kindEdge'),
          diagramTitle: g.title,
          elementTitle: edge?.label ? `${edge.label} (${t.from} → ${t.to})` : `${t.from} → ${t.to}`,
          rawRef: `${t.diagram}: ${t.from} → ${t.to}`,
        };
      }
      const er = ir.ers.find((x) => x.id === t.diagram);
      if (er) {
        const matched = er.relations.filter((r) => r.from === t.from && r.to === t.to);
        const rel = matched[t.edgeIndex ?? 0] ?? matched[0];
        const relLabel = rel ? (rel.label ? `${rel.cardinality} · ${rel.label}` : rel.cardinality) : '';
        return {
          kindLabel: formatMessage(locale, 'inspector.kindEdge'),
          diagramTitle: er.title,
          elementTitle: relLabel ? `${relLabel} (${t.from} → ${t.to})` : `${t.from} → ${t.to}`,
          rawRef: `${t.diagram}: ${t.from} → ${t.to}`,
        };
      }
      return {
        kindLabel: formatMessage(locale, 'inspector.kindEdge'),
        diagramTitle: t.diagram,
        elementTitle: `${t.from} → ${t.to}`,
        rawRef: `${t.diagram}: ${t.from} → ${t.to}`,
      };
    }
    case 'table_row': {
      const tb = ir.tables.find((x) => x.id === t.table);
      const row = tb?.rows.find((r) => r.id === t.rowId);
      const preview = row?.cells.find((c) => c.trim().length > 0) ?? t.rowId;
      return {
        kindLabel: formatMessage(locale, 'inspector.kindTableRow'),
        diagramTitle: tb?.title ?? t.table,
        elementTitle: preview,
        rawRef: `${t.table}#${t.rowId}`,
      };
    }
    case 'doc_block': {
      const doc = ir.docs.find((x) => x.id === t.doc);
      const blk = findDocBlock(doc?.blocks, t.blockId);
      return {
        kindLabel:
          blk?.kind === 'chart'
            ? formatMessage(locale, 'inspector.kindChart')
            : formatMessage(locale, 'inspector.kindDoc'),
        diagramTitle: doc?.title ?? t.doc,
        elementTitle: blk?.title ?? t.blockId,
        rawRef: `${t.doc}#${t.blockId}`,
      };
    }
    case 'decision': {
      const dec = ir.decisions.find((d) => d.id === t.id);
      return {
        kindLabel: formatMessage(locale, 'inspector.kindDecision'),
        diagramTitle: formatMessage(locale, 'inspector.decisionDiagramTitle'),
        elementTitle: dec?.title ?? t.id,
        rawRef: t.id,
      };
    }
    case 'canvas': {
      const g = ir.graphs.find((x) => x.id === t.diagram);
      return {
        kindLabel: formatMessage(locale, 'inspector.kindCanvas'),
        diagramTitle: g?.title ?? t.diagram,
        elementTitle: t.group
          ? formatMessage(locale, 'inspector.canvasGroupCoord', {
              group: t.group,
              x: t.x,
              y: t.y,
            })
          : formatMessage(locale, 'inspector.canvasCoord', { x: t.x, y: t.y }),
        rawRef: `${t.diagram} (${t.x}, ${t.y})`,
      };
    }
  }
}

function targetLabel(t: CommentTarget, locale: Locale): string {
  switch (t.kind) {
    case 'node':
      return formatMessage(locale, 'inspector.targetNode', { diagram: t.diagram, id: t.id });
    case 'edge':
      return formatMessage(locale, 'inspector.targetEdge', {
        diagram: t.diagram,
        from: t.from,
        to: t.to,
      });
    case 'group':
      return formatMessage(locale, 'inspector.targetGroup', { diagram: t.diagram, id: t.id });
    case 'table_row':
      return formatMessage(locale, 'inspector.targetTableRow', {
        table: t.table,
        rowId: t.rowId,
      });
    case 'doc_block':
      return formatMessage(locale, 'inspector.targetDocBlock', {
        doc: t.doc,
        blockId: t.blockId,
      });
    case 'decision':
      return formatMessage(locale, 'inspector.targetDecision', { id: t.id });
    case 'canvas':
      return formatMessage(locale, 'inspector.targetCanvas', {
        diagram: t.diagram,
        group: t.group ? `/${t.group}` : '',
        x: t.x,
        y: t.y,
      });
  }
}

function sameTarget(a: CommentTarget, b: CommentTarget): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'node':
      return b.kind === 'node' && a.diagram === b.diagram && a.id === b.id;
    case 'group':
      return b.kind === 'group' && a.diagram === b.diagram && a.id === b.id;
    case 'edge':
      return (
        b.kind === 'edge' &&
        a.diagram === b.diagram &&
        a.from === b.from &&
        a.to === b.to &&
        (a.edgeIndex ?? 0) === (b.edgeIndex ?? 0)
      );
    case 'table_row':
      return b.kind === 'table_row' && a.table === b.table && a.rowId === b.rowId;
    case 'doc_block':
      return b.kind === 'doc_block' && a.doc === b.doc && a.blockId === b.blockId;
    case 'decision':
      return b.kind === 'decision' && a.id === b.id;
    case 'canvas':
      return (
        b.kind === 'canvas' &&
        a.diagram === b.diagram &&
        (a.group ?? null) === (b.group ?? null) &&
        a.x === b.x &&
        a.y === b.y
      );
  }
}

/** 独立全局评论抽屉，与元素详情抽屉解耦，宽屏支持并排停靠。 */
export function CommentsDrawer({
  open,
  onClose,
  ir,
  comments,
  selectedTarget,
  onLocateTarget,
  onInspectTarget,
  onUpdateCommentBody,
  onToggleCommentStatus,
  onDeleteComment,
  browserStorageMode = false,
  onImportCommentsJson,
  onExportCommentsJson,
}: CommentsDrawerProps) {
  const { locale, t } = useI18n();
  const [commentFilter, setCommentFilter] = useState<'open' | 'resolved' | 'all'>('open');

  const openCommentsCount = useMemo(
    () => comments.filter((c) => c.status === 'open').length,
    [comments]
  );
  const resolvedCommentsCount = useMemo(
    () => comments.filter((c) => c.status !== 'open').length,
    [comments]
  );

  const filteredAllComments = useMemo(() => {
    const list =
      commentFilter === 'open'
        ? comments.filter((c) => c.status === 'open')
        : commentFilter === 'resolved'
          ? comments.filter((c) => c.status !== 'open')
          : comments;
    return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [comments, commentFilter]);

  if (!open) return null;

  return (
    <>
      <div
        onClick={onClose}
        className="fixed inset-0 top-12 z-30 bg-slate-950/25 lg:hidden"
        aria-hidden="true"
      />
      <aside
        aria-label={t('inspector.drawerCommentsAria')}
        className="fixed inset-y-0 top-12 right-0 z-40 flex w-[340px] max-w-[92vw] shrink-0 flex-col border-l border-slate-200 bg-white lg:static lg:inset-auto lg:z-auto"
      >
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <ChatCircleDots size={15} weight="fill" className="shrink-0 text-blue-600" aria-hidden="true" />
            <span className="truncate text-[13px] font-semibold text-slate-900">
              {t('inspector.titleAllComments')}
            </span>
            <span className="rounded-full bg-slate-100 px-1.5 py-0.2 text-[11px] font-medium text-slate-600 tabular-nums">
              {comments.length}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('inspector.collapseCommentsAria')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="shrink-0 border-b border-slate-100 bg-slate-50/70 px-3.5 py-2">
            <div
              role="tablist"
              aria-label={t('inspector.filterStatusAria')}
              className="grid grid-cols-3 rounded-lg bg-slate-200/70 p-0.5 text-[12px] font-medium"
            >
              {(
                [
                  { id: 'open', label: t('inspector.filterOpen'), count: openCommentsCount },
                  { id: 'resolved', label: t('inspector.filterResolved'), count: resolvedCommentsCount },
                  { id: 'all', label: t('inspector.filterAll'), count: comments.length },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={commentFilter === item.id}
                  onClick={() => setCommentFilter(item.id)}
                  className={[
                    'inline-flex h-7 items-center justify-center gap-1 rounded-md transition-colors duration-150 cursor-pointer',
                    commentFilter === item.id
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900',
                  ].join(' ')}
                >
                  <span>{item.label}</span>
                  <span className="text-[11px] text-slate-400 tabular-nums">{item.count}</span>
                </button>
              ))}
            </div>
            {browserStorageMode && (onImportCommentsJson || onExportCommentsJson) && (
              <div className="mt-2 space-y-2 rounded-lg border border-amber-200/80 bg-amber-50/70 px-2.5 py-2 text-[11px] text-amber-900">
                <p className="leading-relaxed">{t('inspector.readonlyCommentsHint')}</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  {onImportCommentsJson && (
                    <button
                      type="button"
                      onClick={onImportCommentsJson}
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-amber-300 bg-white px-2 text-[11px] font-medium text-amber-900 transition-colors hover:bg-amber-100/70 cursor-pointer"
                    >
                      <FolderOpen size={12} aria-hidden="true" />
                      <span>{t('inspector.loadCommentsJson')}</span>
                    </button>
                  )}
                  {onExportCommentsJson && (
                    <button
                      type="button"
                      onClick={onExportCommentsJson}
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-amber-300 bg-white px-2 text-[11px] font-medium text-amber-900 transition-colors hover:bg-amber-100/70 cursor-pointer"
                    >
                      <DownloadSimple size={12} aria-hidden="true" />
                      <span>{t('inspector.exportCommentsJson')}</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {filteredAllComments.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center text-[13px] text-slate-500">
                <ChatCircleDots size={28} className="mb-2.5 text-slate-300" aria-hidden="true" />
                <p className="font-medium text-slate-800">
                  {commentFilter === 'open'
                    ? t('inspector.emptyOpen')
                    : commentFilter === 'resolved'
                      ? t('inspector.emptyResolved')
                      : t('inspector.emptyAll')}
                </p>
                <p className="mt-1.5 max-w-[26ch] leading-relaxed text-slate-500">
                  {t('inspector.emptyHint')}
                </p>
              </div>
            ) : (
              filteredAllComments.map((c) => {
                const info = describeCommentTarget(ir, c.target, locale);
                const isFocused = Boolean(selectedTarget && sameTarget(c.target, selectedTarget));
                return (
                  <AllCommentCard
                    key={c.id}
                    entry={c}
                    info={info}
                    isFocused={isFocused}
                    onLocate={() => onLocateTarget(c.target)}
                    onInspect={() => onInspectTarget(c.target)}
                    onEditBody={onUpdateCommentBody}
                    onToggle={onToggleCommentStatus}
                    onDelete={onDeleteComment}
                  />
                );
              })
            )}
          </div>
        </div>
      </aside>
    </>
  );
}

/** 独立元素检视抽屉：展示选中节点/连线/分组/表行/文档块详情及其关联评论。 */
export function InspectorDrawer({
  open,
  onCloseDrawer,
  ir,
  decisions,
  comments,
  showResolved,
  onToggleShowResolved,
  selectedTarget,
  submitting,
  onCloseSelection,
  onLocateTarget,
  onAddComment,
  onUpdateCommentBody,
  onToggleCommentStatus,
  onDeleteComment,
  onJumpRef,
  onDrilldown,
  onOpenTableFilter,
  onChangeDecision,
  browserStorageMode = false,
  onExportCommentsJson,
}: InspectorDrawerProps) {
  const { locale, t } = useI18n();
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const activeTarget = selectedTarget;
  const activeCopyId = activeTarget ? formatTargetCopyId(activeTarget, ir) : null;

  useEffect(() => {
    setCopiedId(null);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [activeCopyId]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    []
  );

  const handleCopyTargetId = async () => {
    if (!activeCopyId) return;
    try {
      await copyText(activeCopyId);
      setCopiedId(activeCopyId);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId(null);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      // 剪贴板不可用时静默降级，不中断详情区交互
    }
  };

  const selectedNode = useMemo(() => {
    if (!activeTarget || activeTarget.kind !== 'node') return null;
    const g = ir.graphs.find((x) => x.id === activeTarget.diagram);
    const n = g?.nodes.find((x) => x.id === activeTarget.id);
    return n ? resolveNode(n, decisions) : null;
  }, [activeTarget, ir.graphs, decisions]);

  const selectedNodeBacklinks = useMemo(() => {
    if (!selectedNode || !activeTarget || activeTarget.kind !== 'node') return [];
    return computeNodeBacklinks(
      ir,
      activeTarget.diagram,
      selectedNode.id,
      decisions,
      selectedNode.active
    );
  }, [selectedNode, activeTarget, ir, decisions]);

  const selectedExtra = useMemo(() => {
    if (!activeTarget || selectedNode) return null;
    if (activeTarget.kind === 'table_row') {
      const tb = ir.tables.find((t) => t.id === activeTarget.table);
      const row = tb?.rows.find((r) => r.id === activeTarget.rowId);
      if (!tb || !row) return null;
      return {
        title: row.cells[0] || row.id,
        subtitle: tb.title,
        fields: tb.columns.map((col, i) => ({ label: col, value: row.cells[i] ?? '-' })),
        note: null as string | null,
        codeRefs: normalizeCodeAnchors(row.codeRefs, row.code, ir.meta),
        links: row.refs,
      };
    }
    if (activeTarget.kind === 'doc_block') {
      const doc = ir.docs.find((d) => d.id === activeTarget.doc);
      const blk = findDocBlock(doc?.blocks, activeTarget.blockId);
      if (!doc || !blk) return null;
      const chartFields =
        blk.kind === 'chart' && blk.chart
          ? [
              { label: t('inspector.chartKindLabel'), value: blk.chart.chartKind },
              { label: t('inspector.chartSourceLabel'), value: `@${blk.chart.sourceGraph}` },
              ...(blk.chart.stackBy.length > 0
                ? [{ label: t('inspector.chartStackLabel'), value: blk.chart.stackBy.join(' / ') }]
                : []),
              ...(blk.chart.baseline
                ? [{ label: t('inspector.chartBaselineLabel'), value: blk.chart.baseline }]
                : []),
            ]
          : [];
      return {
        title: blk.title ?? doc.title,
        subtitle: doc.title,
        fields: chartFields,
        note: blk.content || null,
        links: blk.chart?.sourceGraph ? [{ diagram: blk.chart.sourceGraph, element: null }] : ([] as RefTarget[]),
      };
    }
    if (activeTarget.kind === 'group') {
      const g = ir.graphs.find((x) => x.id === activeTarget.diagram);
      const grp = g?.groups.find((x) => x.id === activeTarget.id);
      if (!grp) return null;
      const memberCount = g?.nodes.filter((n) => n.group === grp.id).length ?? 0;
      return {
        title: grp.title,
        subtitle: t('inspector.groupSubtitle', { count: memberCount }),
        fields: [] as { label: string; value: string }[],
        note: null,
        links: [] as RefTarget[],
      };
    }
    if (activeTarget.kind === 'edge') {
      const g = ir.graphs.find((x) => x.id === activeTarget.diagram);
      if (g) {
        const matched = g.edges.filter((e) => e.from === activeTarget.from && e.to === activeTarget.to);
        const edge = matched[activeTarget.edgeIndex ?? 0] ?? matched[0];
        if (edge) {
          return {
            title: edge.label || `${edge.from} → ${edge.to}`,
            subtitle: t('inspector.edgeSubtitle', { from: edge.from, to: edge.to }),
            fields: [] as { label: string; value: string }[],
            note: edge.note ?? null,
            links: [
              { diagram: activeTarget.diagram, element: edge.from },
              { diagram: activeTarget.diagram, element: edge.to },
            ],
          };
        }
      }
      const er = ir.ers.find((x) => x.id === activeTarget.diagram);
      if (er) {
        const matched = er.relations.filter(
          (r) => r.from === activeTarget.from && r.to === activeTarget.to
        );
        const rel = matched[activeTarget.edgeIndex ?? 0] ?? matched[0];
        if (rel) {
          return {
            title: rel.label ? `${rel.cardinality} · ${rel.label}` : rel.cardinality,
            subtitle: t('inspector.erRelationSubtitle', { from: rel.from, to: rel.to }),
            fields: [] as { label: string; value: string }[],
            note: null,
            links: [
              { diagram: activeTarget.diagram, element: rel.from },
              { diagram: activeTarget.diagram, element: rel.to },
            ],
          };
        }
      }
      return null;
    }
    if (activeTarget.kind === 'decision') {
      const dec = ir.decisions.find((d) => d.id === activeTarget.id);
      if (!dec) return null;
      return {
        title: dec.title,
        subtitle:
          dec.status === 'confirmed'
            ? t('controls.statusConfirmed')
            : t('controls.statusPending'),
        fields: dec.options.map((o) => ({
          label: o.label,
          value: o.note ? `${o.id} — ${o.note}` : o.id,
        })),
        note: dec.note ?? null,
        links: [] as RefTarget[],
      };
    }
    if (activeTarget.kind === 'node') {
      // Timeline bar or milestone
      const tl = ir.timelines.find((tItem) => tItem.id === activeTarget.diagram);
      if (tl) {
        for (const lane of tl.lanes) {
          const bar = lane.bars.find((b) => b.id === activeTarget.id);
          if (bar) {
            return {
              title: bar.title,
              subtitle: `${lane.title} · ${bar.start} – ${bar.end}${bar.tentative ? t('inspector.tentativeParens') : ''}`,
              fields: [] as { label: string; value: string }[],
              note: bar.note ?? null,
              risk: bar.risk ?? null,
              codeRefs: normalizeCodeAnchors(bar.codeRefs, bar.code, ir.meta),
              links: bar.links,
            };
          }
        }
        const ms = tl.milestones.find((m) => m.id === activeTarget.id);
        if (ms) {
          return {
            title: ms.title,
            subtitle: t('inspector.milestoneSubtitle', { at: ms.at }),
            fields: [] as { label: string; value: string }[],
            note: ms.note ?? null,
            links: [] as RefTarget[],
          };
        }
      }
      // ER entity
      const er = ir.ers.find((e) => e.id === activeTarget.diagram);
      if (er) {
        const ent = er.entities.find((e) => e.id === activeTarget.id);
        if (ent) {
          return {
            title: ent.title,
            subtitle: t('inspector.entitySubtitle', { count: ent.fields.length }),
            fields: ent.fields.map((f) => ({
              label: f.name,
              value: `${f.fieldType}${f.tags.length > 0 ? ` [${f.tags.join(', ')}]` : ''}${f.note ? ` — ${f.note}` : ''}`,
            })),
            note: ent.note ?? null,
            codeRefs: normalizeCodeAnchors(ent.codeRefs, ent.code, ir.meta),
            links: [] as RefTarget[],
          };
        }
      }
      // Sequence participant or step (message / note)
      const seq = ir.sequences.find((s) => s.id === activeTarget.diagram);
      if (seq) {
        const p = seq.participants.find((x) => x.id === activeTarget.id);
        if (p) {
          return {
            title: p.title,
            subtitle: t('inspector.participantSubtitle', { id: p.id }),
            fields: [] as { label: string; value: string }[],
            note: null,
            codeRefs: normalizeCodeAnchors(p.codeRefs, p.code, ir.meta),
            links: p.links,
          };
        }
        const st = seq.steps.find((x) => x.id === activeTarget.id);
        if (st && st.kind === 'message') {
          return {
            title: st.label,
            subtitle: t('inspector.messageSubtitle', { from: st.from, to: st.to }),
            fields: [] as { label: string; value: string }[],
            note: st.note ?? null,
            codeRefs: normalizeCodeAnchors(st.codeRefs, st.code, ir.meta),
            links: [] as RefTarget[],
          };
        }
        if (st && st.kind === 'note') {
          return {
            title: st.over.length > 0 ? `[${st.over.join(' · ')}]` : t('inspector.seqNoteTitle'),
            subtitle: t('inspector.seqNoteSubtitle'),
            fields: [] as { label: string; value: string }[],
            note: st.text,
            links: [] as RefTarget[],
          };
        }
      }
      // UI prototype screen or recursive component node
      const ui = (ir.uis ?? []).find((u) => u.id === activeTarget.diagram);
      if (ui) {
        const hit = findUiElement(ui, activeTarget.id);
        if (hit?.type === 'screen') {
          const sc = hit.screen;
          const active = evalCondition(sc.when, decisions);
          return {
            title: sc.title,
            subtitle: t('inspector.uiScreenSubtitle', { device: sc.device }),
            kindBadge: `screen · ${sc.device}`,
            badges: sc.badges,
            fields: [] as { label: string; value: string }[],
            note: sc.note ?? null,
            go: null as RefTarget | null,
            codeRefs: normalizeCodeAnchors(sc.codeRefs, sc.code, ir.meta),
            links: sc.links,
            backlinks: computeNodeBacklinks(ir, ui.id, sc.id, decisions, active),
            uiElemId: sc.id,
            uiDiagramId: ui.id,
          };
        }
        if (hit?.type === 'node') {
          const { screen, node } = hit;
          const active = evalCondition(screen.when, decisions) && evalCondition(node.when, decisions);
          const fields: { label: string; value: string }[] = [];
          if (node.value) fields.push({ label: 'value', value: node.value });
          if (node.sub) fields.push({ label: 'sub', value: node.sub });
          if (node.variant) fields.push({ label: 'variant', value: node.variant });
          if (node.placeholder) fields.push({ label: 'placeholder', value: node.placeholder });
          if (node.items.length > 0) fields.push({ label: 'items', value: node.items.join(', ') });
          return {
            title: uiNodeDisplayTitle(node),
            subtitle: t('inspector.uiNodeSubtitle', { kind: node.kind, screen: screen.title }),
            kindBadge: node.kind,
            badges: node.badges,
            fields,
            note: node.note ?? null,
            go: node.go ?? null,
            codeRefs: normalizeCodeAnchors(node.codeRefs, node.code, ir.meta),
            links: node.links,
            backlinks: computeNodeBacklinks(ir, ui.id, node.id, decisions, active),
            uiElemId: node.id,
            uiDiagramId: ui.id,
          };
        }
      }
    }
    return null;
  }, [activeTarget, selectedNode, ir, decisions, t]);

  const activePreferredDiagrams = useMemo(() => {
    const set = new Set<string>();
    if (selectedNode) {
      for (const lk of selectedNode.links) set.add(lk.diagram);
    } else if (selectedExtra) {
      for (const lk of selectedExtra.links) set.add(lk.diagram);
    }
    return set;
  }, [selectedNode, selectedExtra]);

  const activeInlineCurrentTarget = useMemo(() => {
    if (!activeTarget) return undefined;
    if (activeTarget.kind === 'node') {
      return { diagram: activeTarget.diagram, element: activeTarget.id };
    }
    if (activeTarget.kind === 'table_row') {
      return { diagram: activeTarget.table, element: activeTarget.rowId };
    }
    return undefined;
  }, [activeTarget]);

  const { targetComments, targetOpenCount, targetResolvedCount } = useMemo(() => {
    if (!activeTarget) {
      return { targetComments: [] as CommentEntry[], targetOpenCount: 0, targetResolvedCount: 0 };
    }
    const openList: CommentEntry[] = [];
    const resolvedList: CommentEntry[] = [];
    for (const c of comments) {
      if (!sameTarget(c.target, activeTarget)) continue;
      if (c.status === 'open') {
        openList.push(c);
      } else {
        resolvedList.push(c);
      }
    }
    return {
      targetComments: showResolved ? [...openList, ...resolvedList] : openList,
      targetOpenCount: openList.length,
      targetResolvedCount: resolvedList.length,
    };
  }, [comments, activeTarget, showResolved]);

  if (!open) return null;

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!activeTarget || !draft.trim()) return;
    await onAddComment(activeTarget, draft.trim());
    setDraft('');
  };

  return (
    <>
      <div
        onClick={onCloseDrawer}
        className="fixed inset-0 top-12 z-30 bg-slate-950/25 lg:hidden"
        aria-hidden="true"
      />
      <aside
        aria-label={t('inspector.drawerInspectAria')}
        className="fixed inset-y-0 top-12 right-0 z-40 flex w-[340px] max-w-[92vw] shrink-0 flex-col border-l border-slate-200 bg-white lg:static lg:inset-auto lg:z-auto"
      >
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <Info size={15} weight="fill" className="shrink-0 text-blue-600" aria-hidden="true" />
            <span className="truncate text-[13px] font-semibold text-slate-900">
              {t('inspector.titleInspect')}
            </span>
          </div>
          <button
            type="button"
            onClick={onCloseDrawer}
            aria-label={t('inspector.collapseInspectAria')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!activeTarget ? (
              <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-[13px] text-slate-500">
                <ChatCircleDots size={28} className="mb-2.5 text-slate-300" aria-hidden="true" />
                <p className="font-medium text-slate-800">{t('inspector.selectPromptTitle')}</p>
                <p className="mt-1.5 max-w-[26ch] leading-relaxed text-slate-500">
                  {t('inspector.selectPromptDesc')}
                </p>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {/* Target Locator Bar */}
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/70 px-3.5 py-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <PushPin size={14} weight="fill" className="shrink-0 text-blue-600" aria-hidden="true" />
                    <span className="truncate font-mono text-[12px] font-medium text-slate-700">
                      {targetLabel(activeTarget, locale)}
                    </span>
                    {activeCopyId && (
                      <Tooltip.Root>
                        <Tooltip.Trigger
                          render={
                            <button
                              type="button"
                              onClick={handleCopyTargetId}
                              aria-label={t('inspector.copyIdAria', { id: activeCopyId })}
                              className={[
                                'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors duration-150 cursor-pointer',
                                copiedId === activeCopyId
                                  ? 'bg-emerald-50 text-emerald-600'
                                  : 'text-slate-400 hover:bg-slate-200/70 hover:text-slate-700',
                              ].join(' ')}
                            >
                              {copiedId === activeCopyId ? (
                                <Check size={13} weight="bold" aria-hidden="true" />
                              ) : (
                                <Copy size={13} aria-hidden="true" />
                              )}
                            </button>
                          }
                        />
                        <Tooltip.Portal>
                          <Tooltip.Positioner sideOffset={6} className="z-50">
                            <Tooltip.Popup className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-md">
                              {copiedId === activeCopyId
                                ? t('inspector.copiedIdTooltip', { id: activeCopyId })
                                : t('inspector.copyIdTooltip', { id: activeCopyId })}
                            </Tooltip.Popup>
                          </Tooltip.Positioner>
                        </Tooltip.Portal>
                      </Tooltip.Root>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onLocateTarget(activeTarget)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] font-medium text-blue-700 transition-colors hover:bg-blue-50 cursor-pointer"
                    >
                      <Crosshair size={13} aria-hidden="true" />
                      {t('common.locate')}
                    </button>
                    <button
                      type="button"
                      onClick={onCloseSelection}
                      className="text-[12px] font-medium text-slate-500 transition-colors duration-150 hover:text-slate-900 cursor-pointer"
                    >
                      {t('common.clear')}
                    </button>
                  </div>
                </div>

                {/* Scrollable Details + Comments */}
                <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80">
                  {selectedNode && (
                    <div className="space-y-3.5 px-4 py-3.5">
                      <div>
                        <h3 className="text-[14px] font-semibold leading-snug text-slate-900">
                          {selectedNode.title}
                        </h3>
                        {selectedNode.sub && (
                          <p className="mt-1 text-[13px] leading-relaxed text-slate-600">
                            <InlineRefText
                              text={selectedNode.sub}
                              ir={ir}
                              decisions={decisions}
                              onJumpRef={onJumpRef}
                              preferredDiagrams={activePreferredDiagrams}
                              currentTarget={activeInlineCurrentTarget}
                            />
                          </p>
                        )}
                      </div>

                      {!selectedNode.active && (() => {
                        if (isNodeDeprecated(selectedNode, ir, selectedNode.active)) {
                          return (
                            <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-[12px] font-medium text-slate-600">
                              <Prohibit size={14} className="shrink-0 text-slate-500" aria-hidden="true" />
                              {t('inspector.deprecatedNotice')}
                            </div>
                          );
                        }
                        const act = extractSimpleActivation(selectedNode.when);
                        if (!act) return null;
                        return (
                          <button
                            type="button"
                            onClick={() => onChangeDecision(act.decisionId, act.value)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 text-[12px] font-semibold text-blue-700 transition-colors duration-150 hover:bg-blue-600 hover:text-white cursor-pointer"
                          >
                            <Swap size={14} aria-hidden="true" />
                            {t('inspector.switchActivateBranch')}
                          </button>
                        );
                      })()}

                      {selectedNode.badges.length > 0 && (
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px]">
                          {selectedNode.badges.map((b) => {
                            const st = badgeStyle(b, ir);
                            return (
                              <span
                                key={b}
                                className="inline-flex items-center gap-1.5 font-medium"
                                style={{ color: st.text }}
                              >
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: st.dot }}
                                />
                                {b}
                              </span>
                            );
                          })}
                        </div>
                      )}

                      {(selectedNode.media || selectedNode.audio) && (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200/80 bg-slate-50/75 p-2.5">
                          {selectedNode.media && (
                            <MediaRefPreview media={selectedNode.media} compact={false} />
                          )}
                          {selectedNode.audio && (
                            <MediaRefPreview media={selectedNode.audio} compact={false} />
                          )}
                        </div>
                      )}

                      {selectedNode.meta.length > 0 && (
                        <dl className="space-y-1.5 rounded-lg border border-slate-200/80 bg-slate-50/75 p-2.5">
                          {selectedNode.meta.map((item) => (
                            <div key={item.key} className="flex items-start gap-2 text-[12.5px] leading-relaxed">
                              <dt className="mt-0.5 shrink-0 rounded bg-white px-1.5 py-0.5 text-[11px] font-semibold leading-none text-slate-600 ring-1 ring-inset ring-slate-200">
                                {item.key}
                              </dt>
                              <dd className="min-w-0 flex-1 text-slate-800 break-words">
                                <InlineRefText
                                  text={item.value}
                                  ir={ir}
                                  decisions={decisions}
                                  onJumpRef={onJumpRef}
                                  preferredDiagrams={activePreferredDiagrams}
                                  currentTarget={activeInlineCurrentTarget}
                                />
                              </dd>
                            </div>
                          ))}
                        </dl>
                      )}

                      {selectedNode.note && (
                        <div className="border-l-2 border-slate-300 pl-3 text-[13px] leading-relaxed text-slate-700">
                          <div className="mb-0.5 text-[12px] font-medium text-slate-500">
                            {t('inspector.sectionNote')}
                          </div>
                          <InlineRefText
                            text={selectedNode.note}
                            ir={ir}
                            decisions={decisions}
                            onJumpRef={onJumpRef}
                            preferredDiagrams={activePreferredDiagrams}
                            currentTarget={activeInlineCurrentTarget}
                          />
                        </div>
                      )}

                      {selectedNode.risk && (
                        <div className="border-l-2 border-amber-500 bg-amber-50/70 py-2 pr-3 pl-3 text-[13px] leading-relaxed text-amber-950">
                          <div className="mb-0.5 flex items-center gap-1 text-[12px] font-semibold text-amber-800">
                            <Warning size={14} weight="fill" aria-hidden="true" />
                            {t('inspector.sectionRisk')}
                          </div>
                          <InlineRefText
                            text={selectedNode.risk}
                            ir={ir}
                            decisions={decisions}
                            onJumpRef={onJumpRef}
                            preferredDiagrams={activePreferredDiagrams}
                            currentTarget={activeInlineCurrentTarget}
                          />
                        </div>
                      )}

                      {(selectedNode.code.length > 0 || (selectedNode.codeRefs?.length ?? 0) > 0) && (
                        <div>
                          <div className="mb-1.5 flex items-center gap-1 text-[12px] font-medium text-slate-500">
                            <Code size={14} aria-hidden="true" />
                            {t('inspector.sectionCode')}
                          </div>
                          <CodeAnchorList
                            anchors={normalizeCodeAnchors(
                              selectedNode.codeRefs,
                              selectedNode.code,
                              ir.meta
                            )}
                          />
                        </div>
                      )}

                      {selectedNode.jira.length > 0 && (
                        <div className="flex flex-wrap gap-2 text-[12px] font-mono font-medium text-blue-700">
                          {selectedNode.jira.map((j) => (
                            <span key={j}>{j}</span>
                          ))}
                        </div>
                      )}

                      {selectedNode.drilldown && activeTarget?.kind === 'node' && (() => {
                        const ddRef = selectedNode.drilldown;
                        const meta = resolveDrilldownLabel(ir, ddRef);
                        return (
                          <div>
                            <div className="mb-1.5 text-[12px] font-medium text-slate-500">
                              {t('inspector.sectionDrilldown')}
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                if (onDrilldown) {
                                  onDrilldown(activeTarget.diagram, selectedNode.id, ddRef);
                                } else {
                                  onJumpRef(ddRef);
                                }
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-lg border border-blue-200/90 bg-blue-50/70 px-3 py-2 text-left transition-colors hover:border-blue-300 hover:bg-blue-100/80 cursor-pointer"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <ArrowSquareIn size={16} weight="bold" className="shrink-0 text-blue-600" aria-hidden="true" />
                                <span className="min-w-0">
                                  <span className="block truncate text-[12.5px] font-semibold text-blue-950">
                                    {meta?.title ?? ddRef.diagram}
                                  </span>
                                  <span className="block font-mono text-[10.5px] text-blue-700/80">
                                    @{ddRef.diagram}{ddRef.element ? `#${ddRef.element}` : ''}
                                  </span>
                                </span>
                              </span>
                              <span className="shrink-0 rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white">
                                {t('inspector.openDrilldown')}
                              </span>
                            </button>
                          </div>
                        );
                      })()}

                      {selectedNode.links.length > 0 && (
                        <div>
                          <div className="mb-1.5 text-[12px] font-medium text-slate-500">
                            {t('inspector.sectionLinks')}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {selectedNode.links.map((lk, idx) => (
                              <RefLinkChip
                                key={`${lk.diagram}-${lk.element ?? idx}`}
                                refTarget={lk}
                                ir={ir}
                                onJumpRef={onJumpRef}
                                variant="inspector"
                                siblingRefs={selectedNode.links}
                              />
                            ))}
                          </div>
                        </div>
                      )}

                      {selectedNodeBacklinks.length > 0 && activeTarget?.kind === 'node' && (
                        <div>
                          <div className="mb-1.5 text-[12px] font-medium text-slate-500">
                            {t('inspector.sectionBacklinks')}
                          </div>
                          <div className="space-y-2">
                            {selectedNodeBacklinks.map((bl) => (
                              <div
                                key={bl.tableId}
                                className="rounded-lg border border-indigo-200/80 bg-indigo-50/40 p-2"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-indigo-950">
                                    <TableIcon size={13} className="shrink-0 text-indigo-600" aria-hidden="true" />
                                    <span className="truncate">{bl.tableTitle}</span>
                                    <span className="shrink-0 rounded bg-indigo-100 px-1 text-[10.5px] tabular-nums text-indigo-700">
                                      {bl.rows.length}
                                    </span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onOpenTableFilter({
                                        tableId: bl.tableId,
                                        diagram: activeTarget.diagram,
                                        nodeId: selectedNode.id,
                                        nodeTitle: selectedNode.title,
                                      })
                                    }
                                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100/70 cursor-pointer"
                                  >
                                    <Funnel size={11} weight="fill" aria-hidden="true" />
                                    {t('inspector.filterInTable')}
                                  </button>
                                </div>
                                <div className="mt-1.5 space-y-0.5">
                                  {bl.rows.slice(0, 6).map((row) => (
                                    <button
                                      key={row.id}
                                      type="button"
                                      onClick={() =>
                                        onJumpRef({ diagram: bl.tableId, element: row.id })
                                      }
                                      className="block w-full truncate rounded px-1.5 py-0.5 text-left text-[11.5px] text-slate-700 transition-colors hover:bg-white hover:text-blue-700 cursor-pointer"
                                    >
                                      · {formatTableRowPreview(row)}
                                    </button>
                                  ))}
                                  {bl.rows.length > 6 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenTableFilter({
                                          tableId: bl.tableId,
                                          diagram: activeTarget.diagram,
                                          nodeId: selectedNode.id,
                                          nodeTitle: selectedNode.title,
                                        })
                                      }
                                      className="block w-full px-1.5 pt-1 text-left text-[11px] font-medium text-indigo-600 hover:underline cursor-pointer"
                                    >
                                      {t('inspector.viewAllBacklinks', { count: bl.rows.length })}
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {selectedExtra && (
                    <div className="space-y-3.5 px-4 py-3.5">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {'kindBadge' in selectedExtra && selectedExtra.kindBadge && (
                            <span className="inline-flex shrink-0 items-center rounded-md border border-blue-200 bg-blue-50 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-blue-700">
                              {selectedExtra.kindBadge}
                            </span>
                          )}
                          <h3 className="text-[14px] font-semibold leading-snug text-slate-900">
                            {selectedExtra.title}
                          </h3>
                        </div>
                        <p className="mt-0.5 text-[12px] text-slate-500">{selectedExtra.subtitle}</p>
                      </div>

                      {'badges' in selectedExtra &&
                        selectedExtra.badges &&
                        selectedExtra.badges.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px]">
                            {selectedExtra.badges.map((b) => {
                              const st = badgeStyle(b, ir);
                              return (
                                <span
                                  key={b}
                                  className="inline-flex items-center gap-1.5 font-medium"
                                  style={{ color: st.text }}
                                >
                                  <span
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ backgroundColor: st.dot }}
                                  />
                                  {b}
                                </span>
                              );
                            })}
                          </div>
                        )}

                      {'go' in selectedExtra && selectedExtra.go && (
                        <div>
                          <div className="mb-1.5 flex items-center gap-1 text-[12px] font-medium text-slate-500">
                            <ArrowUpRight size={13} aria-hidden="true" />
                            {t('inspector.sectionGo')}
                          </div>
                          <RefLinkChip
                            refTarget={
                              selectedExtra.go.diagram
                                ? selectedExtra.go
                                : {
                                    diagram:
                                      'uiDiagramId' in selectedExtra && selectedExtra.uiDiagramId
                                        ? selectedExtra.uiDiagramId
                                        : '',
                                    element: selectedExtra.go.element,
                                  }
                            }
                            ir={ir}
                            onJumpRef={onJumpRef}
                            variant="inspector"
                          />
                        </div>
                      )}

                      {selectedExtra.note && (
                        <div className="border-l-2 border-slate-300 pl-3 text-[13px] leading-relaxed text-slate-700 whitespace-pre-line">
                          <InlineRefText
                            text={selectedExtra.note}
                            ir={ir}
                            decisions={decisions}
                            onJumpRef={onJumpRef}
                            preferredDiagrams={activePreferredDiagrams}
                            currentTarget={activeInlineCurrentTarget}
                          />
                        </div>
                      )}

                      {'risk' in selectedExtra && selectedExtra.risk && (
                        <div className="border-l-2 border-amber-500 bg-amber-50/70 py-2 pr-3 pl-3 text-[13px] leading-relaxed text-amber-950">
                          <div className="mb-0.5 flex items-center gap-1 text-[12px] font-semibold text-amber-800">
                            <Warning size={14} weight="fill" aria-hidden="true" />
                            {t('inspector.sectionTimelineRisk')}
                          </div>
                          <InlineRefText
                            text={selectedExtra.risk}
                            ir={ir}
                            decisions={decisions}
                            onJumpRef={onJumpRef}
                            preferredDiagrams={activePreferredDiagrams}
                            currentTarget={activeInlineCurrentTarget}
                          />
                        </div>
                      )}

                      {'codeRefs' in selectedExtra &&
                        selectedExtra.codeRefs &&
                        selectedExtra.codeRefs.length > 0 && (
                          <div>
                            <div className="mb-1.5 flex items-center gap-1 text-[12px] font-medium text-slate-500">
                              <Code size={14} aria-hidden="true" />
                              {t('inspector.sectionCode')}
                            </div>
                            <CodeAnchorList anchors={selectedExtra.codeRefs} />
                          </div>
                        )}

                      {selectedExtra.fields.length > 0 && (
                        <dl className="divide-y divide-slate-100 border-t border-slate-100">
                          {selectedExtra.fields.map((f) => (
                            <div key={f.label} className="py-1.5 text-[12px]">
                              <dt className="font-medium text-slate-500">{f.label}</dt>
                              <dd className="mt-0.5 text-slate-800 break-words">
                                <InlineRefText
                                  text={f.value}
                                  ir={ir}
                                  decisions={decisions}
                                  onJumpRef={onJumpRef}
                                  preferredDiagrams={activePreferredDiagrams}
                                  currentTarget={activeInlineCurrentTarget}
                                />
                              </dd>
                            </div>
                          ))}
                        </dl>
                      )}

                      {selectedExtra.links.length > 0 && (
                        <div>
                          <div className="mb-1.5 text-[12px] font-medium text-slate-500">
                            {t('inspector.sectionLinks')}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {selectedExtra.links.map((lk, idx) => (
                              <RefLinkChip
                                key={`${lk.diagram}-${lk.element ?? idx}`}
                                refTarget={lk}
                                ir={ir}
                                onJumpRef={onJumpRef}
                                variant="inspector"
                                siblingRefs={selectedExtra.links}
                              />
                            ))}
                          </div>
                        </div>
                      )}

                      {'backlinks' in selectedExtra &&
                        selectedExtra.backlinks &&
                        selectedExtra.backlinks.length > 0 &&
                        'uiDiagramId' in selectedExtra &&
                        selectedExtra.uiDiagramId &&
                        'uiElemId' in selectedExtra &&
                        selectedExtra.uiElemId && (
                          <div>
                            <div className="mb-1.5 text-[12px] font-medium text-slate-500">
                              {t('inspector.sectionBacklinks')}
                            </div>
                            <div className="space-y-2">
                              {selectedExtra.backlinks.map((bl) => (
                                <div
                                  key={bl.tableId}
                                  className="rounded-lg border border-indigo-200/80 bg-indigo-50/40 p-2"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-indigo-950">
                                      <TableIcon size={13} className="shrink-0 text-indigo-600" aria-hidden="true" />
                                      <span className="truncate">{bl.tableTitle}</span>
                                      <span className="shrink-0 rounded bg-indigo-100 px-1 text-[10.5px] tabular-nums text-indigo-700">
                                        {bl.rows.length}
                                      </span>
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenTableFilter({
                                          tableId: bl.tableId,
                                          diagram: selectedExtra.uiDiagramId!,
                                          nodeId: selectedExtra.uiElemId!,
                                          nodeTitle: selectedExtra.title,
                                        })
                                      }
                                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100/70 cursor-pointer"
                                    >
                                      <Funnel size={11} weight="fill" aria-hidden="true" />
                                      {t('inspector.filterInTable')}
                                    </button>
                                  </div>
                                  <div className="mt-1.5 space-y-0.5">
                                    {bl.rows.slice(0, 6).map((row) => (
                                      <button
                                        key={row.id}
                                        type="button"
                                        onClick={() =>
                                          onJumpRef({ diagram: bl.tableId, element: row.id })
                                        }
                                        className="block w-full truncate rounded px-1.5 py-0.5 text-left text-[11.5px] text-slate-700 transition-colors hover:bg-white hover:text-blue-700 cursor-pointer"
                                      >
                                        · {formatTableRowPreview(row)}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                    </div>
                  )}

                  {/* Comments for active target */}
                  <div className="px-4 py-3.5">
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12px] font-semibold text-slate-500">
                          {t('inspector.relatedComments', { count: targetComments.length })}
                        </span>
                        {showResolved && targetResolvedCount > 0 && (
                          <span className="rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.2 text-[10.5px] font-medium text-emerald-700 tabular-nums">
                            {t('inspector.relatedCommentsBreakdown', {
                              open: targetOpenCount,
                              resolved: targetResolvedCount,
                            })}
                          </span>
                        )}
                      </div>
                      {targetResolvedCount > 0 && onToggleShowResolved && (
                        <button
                          type="button"
                          onClick={onToggleShowResolved}
                          className={[
                            'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors duration-150 cursor-pointer',
                            showResolved
                              ? 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
                          ].join(' ')}
                        >
                          <CheckCircle size={12} weight="fill" className="text-emerald-600" aria-hidden="true" />
                          <span>
                            {showResolved
                              ? t('inspector.hideResolved')
                              : t('inspector.showHiddenResolved', { count: targetResolvedCount })}
                          </span>
                        </button>
                      )}
                    </div>
                    {targetComments.length === 0 ? (
                      <p className="text-[12px] text-slate-400">{t('inspector.noTargetComments')}</p>
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {targetComments.map((c) => (
                          <CommentRow
                            key={c.id}
                            entry={c}
                            onEditBody={onUpdateCommentBody}
                            onToggle={onToggleCommentStatus}
                            onDelete={onDeleteComment}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Add Comment Form */}
                <form onSubmit={handleSubmit} className="shrink-0 border-t border-slate-200 bg-slate-50/80 p-3.5">
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    rows={3}
                    placeholder={
                      browserStorageMode
                        ? t('inspector.commentPlaceholderBrowser')
                        : t('inspector.commentPlaceholder')
                    }
                    className="w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                  />
                  <div className="mt-2 flex items-center justify-between gap-2">
                    {browserStorageMode && onExportCommentsJson ? (
                      <button
                        type="button"
                        onClick={onExportCommentsJson}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                      >
                        <DownloadSimple size={13} aria-hidden="true" />
                        <span>{t('inspector.exportCommentsJson')}</span>
                      </button>
                    ) : (
                      <span />
                    )}
                    <button
                      type="submit"
                      disabled={submitting || !draft.trim()}
                      aria-busy={submitting}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                    >
                      {submitting ? (
                        <CircleNotch size={14} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <PaperPlaneRight size={14} weight="fill" aria-hidden="true" />
                      )}
                      {t('inspector.addComment')}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
      </aside>
    </>
  );
}

/** 评论正文原位编辑器：展示态支持双击进入编辑，编辑态支持 ⌘/Ctrl+Enter 保存与 Esc 取消。 */
function EditableCommentBody({
  body,
  editing,
  saving,
  draft,
  onDraftChange,
  onStartEdit,
  onCancel,
  onSave,
  className = '',
}: {
  body: string;
  editing: boolean;
  saving: boolean;
  draft: string;
  onDraftChange: (value: string) => void;
  onStartEdit: () => void;
  onCancel: () => void;
  onSave: () => Promise<void>;
  className?: string;
}) {
  const { t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!editing) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, [editing]);

  if (!editing) {
    return (
      <p
        onDoubleClick={(ev) => {
          ev.stopPropagation();
          onStartEdit();
        }}
        className={[
          '-mx-1.5 rounded-md px-1.5 py-1 leading-relaxed text-slate-800 whitespace-pre-wrap break-words transition-colors duration-150 hover:bg-slate-50 cursor-text',
          className,
        ].join(' ')}
      >
        {body}
      </p>
    );
  }

  const trimmed = draft.trim();
  const rows = Math.min(10, Math.max(3, draft.split('\n').length + 1));

  return (
    <div className={['space-y-2', className].join(' ')} onDoubleClick={(ev) => ev.stopPropagation()}>
      <textarea
        ref={textareaRef}
        value={draft}
        disabled={saving}
        rows={rows}
        aria-label={t('inspector.editCommentAria')}
        onChange={(ev) => onDraftChange(ev.target.value)}
        onKeyDown={(ev) => {
          // 避免中文输入法组合确认时误触保存或取消
          if (ev.nativeEvent.isComposing) return;
          if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
            ev.preventDefault();
            void onSave();
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            if (!saving) onCancel();
          }
        }}
        className="w-full resize-y rounded-lg border border-blue-400 bg-white px-2.5 py-2 text-[13px] leading-relaxed text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-slate-400">{t('inspector.editShortcuts')}</span>
        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="inline-flex h-7 items-center rounded-md border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={saving || !trimmed}
            aria-busy={saving}
            onClick={() => void onSave()}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-blue-600 px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
          >
            {saving ? (
              <>
                <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
                {t('common.saving')}
              </>
            ) : (
              <>
                <Check size={12} weight="bold" aria-hidden="true" />
                {t('common.save')}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 评论卡片编辑按钮（配 Base UI Tooltip 提示可双击正文修改）。 */
function EditCommentButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <button
            type="button"
            disabled={disabled}
            onClick={onClick}
            aria-label={t('inspector.editButtonAria')}
            className="rounded p-1 text-slate-400 transition-colors duration-150 hover:bg-blue-50 hover:text-blue-600 disabled:opacity-40 cursor-pointer"
          >
            <PencilSimple size={13} aria-hidden="true" />
          </button>
        }
      />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50">
          <Tooltip.Popup className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-md">
            {t('inspector.editTooltip')}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function CommentRow({
  entry,
  onEditBody,
  onToggle,
  onDelete,
}: {
  entry: CommentEntry;
  onEditBody: (id: string, body: string) => Promise<boolean>;
  onToggle: (id: string, nextStatus: 'open' | 'resolved') => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const isOpen = entry.status === 'open';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.body);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(entry.body);
  }, [entry.body, editing]);

  const startEdit = () => {
    setDraft(entry.body);
    setEditing(true);
  };

  const cancelEdit = () => {
    setDraft(entry.body);
    setEditing(false);
  };

  const saveEdit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || saving) return;
    if (trimmed === entry.body) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      const ok = await onEditBody(entry.id, trimmed);
      if (ok) setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={['py-3 text-[13px]', isOpen || editing ? 'opacity-100' : 'opacity-80'].join(' ')}>
      {!isOpen && (
        <div className="mb-1.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700">
            <CheckCircle size={11} weight="fill" className="text-emerald-600" aria-hidden="true" />
            {t('inspector.resolvedBadge')}
          </span>
        </div>
      )}
      <EditableCommentBody
        body={entry.body}
        editing={editing}
        saving={saving}
        draft={draft}
        onDraftChange={setDraft}
        onStartEdit={startEdit}
        onCancel={cancelEdit}
        onSave={saveEdit}
      />
      {entry.resolution?.note && (
        <p className="mt-1.5 rounded-md bg-emerald-50 px-2.5 py-1.5 text-[12px] text-emerald-900">
          {t('inspector.resolvedNotePrefix', { note: entry.resolution.note })}
        </p>
      )}
      <div className="mt-2 flex items-center justify-between text-[12px] text-slate-400">
        <span className="font-mono">{entry.id}</span>
        <div className="inline-flex items-center gap-1.5">
          <EditCommentButton disabled={editing || saving} onClick={startEdit} />
          <button
            type="button"
            onClick={() => onToggle(entry.id, isOpen ? 'resolved' : 'open')}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-slate-600 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            {isOpen ? (
              <>
                <CheckCircle size={13} className="text-emerald-600" aria-hidden="true" />
                {t('inspector.resolve')}
              </>
            ) : (
              <>
                <ArrowCounterClockwise size={13} aria-hidden="true" />
                {t('inspector.reopen')}
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => onDelete(entry.id)}
            aria-label={t('inspector.deleteCommentAria')}
            className="rounded p-1 text-slate-400 transition-colors duration-150 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
          >
            <Trash size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

function AllCommentCard({
  entry,
  info,
  isFocused,
  onLocate,
  onInspect,
  onEditBody,
  onToggle,
  onDelete,
}: {
  entry: CommentEntry;
  info: TargetDisplayInfo;
  isFocused: boolean;
  onLocate: () => void;
  onInspect: () => void;
  onEditBody: (id: string, body: string) => Promise<boolean>;
  onToggle: (id: string, nextStatus: 'open' | 'resolved') => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const isOpen = entry.status === 'open';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.body);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(entry.body);
  }, [entry.body, editing]);

  const startEdit = () => {
    setDraft(entry.body);
    setEditing(true);
  };

  const cancelEdit = () => {
    setDraft(entry.body);
    setEditing(false);
  };

  const saveEdit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || saving) return;
    if (trimmed === entry.body) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      const ok = await onEditBody(entry.id, trimmed);
      if (ok) setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={[
        'rounded-xl border bg-white p-3 text-[13px] transition-colors duration-150',
        isFocused
          ? 'border-blue-400 ring-2 ring-blue-500/20'
          : 'border-slate-200/90 hover:border-slate-300',
        isOpen || editing ? 'opacity-100' : 'opacity-75',
      ].join(' ')}
    >
      {/* Target Header + Locate / Inspect Actions */}
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={onLocate}
          className="group flex min-w-0 flex-1 flex-col text-left cursor-pointer"
        >
          <div className="flex items-center gap-1.5">
            <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.2 text-[10.5px] font-semibold text-blue-700">
              {info.kindLabel}
            </span>
            <span className="truncate text-[12px] font-semibold text-slate-900 group-hover:text-blue-700">
              {info.elementTitle}
            </span>
          </div>
          <span className="mt-0.5 truncate text-[11px] text-slate-400">
            {info.diagramTitle} · <span className="font-mono">{info.rawRef}</span>
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onLocate}
            aria-label={t('inspector.locateTargetAria', { title: info.elementTitle })}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-blue-200 bg-blue-50/70 px-1.5 text-[11px] font-medium text-blue-700 transition-colors hover:bg-blue-100 cursor-pointer"
          >
            <Crosshair size={12} aria-hidden="true" />
            {t('common.locate')}
          </button>
          <button
            type="button"
            onClick={onInspect}
            aria-label={t('inspector.inspectTargetAria', { title: info.elementTitle })}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <Info size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Body (double-click to edit inline) */}
      <EditableCommentBody
        body={entry.body}
        editing={editing}
        saving={saving}
        draft={draft}
        onDraftChange={setDraft}
        onStartEdit={startEdit}
        onCancel={cancelEdit}
        onSave={saveEdit}
        className="mt-1.5"
      />

      {entry.resolution?.note && (
        <p className="mt-1.5 rounded-md bg-emerald-50 px-2.5 py-1.5 text-[12px] text-emerald-900">
          {t('inspector.resolvedNotePrefix', { note: entry.resolution.note })}
        </p>
      )}

      {/* Footer Actions */}
      <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-[11.5px] text-slate-400">
        <span className="font-mono">{entry.id}</span>
        <div className="inline-flex items-center gap-1.5">
          <EditCommentButton disabled={editing || saving} onClick={startEdit} />
          <button
            type="button"
            onClick={() => onToggle(entry.id, isOpen ? 'resolved' : 'open')}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-slate-600 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            {isOpen ? (
              <>
                <CheckCircle size={13} className="text-emerald-600" aria-hidden="true" />
                {t('inspector.resolve')}
              </>
            ) : (
              <>
                <ArrowCounterClockwise size={13} aria-hidden="true" />
                {t('inspector.reopen')}
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => onDelete(entry.id)}
            aria-label={t('inspector.deleteCommentAria')}
            className="rounded p-1 text-slate-400 transition-colors duration-150 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
          >
            <Trash size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
