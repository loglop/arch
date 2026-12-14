import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  ArrowSquareIn,
  CaretRight,
  ChatCircleDots,
  CheckCircle,
  Circle,
  CircleNotch,
  Copy,
  Database,
  Funnel,
  GitFork,
  Info,
  LockSimple,
  Prohibit,
  Question,
  Queue,
  Swap,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {
  CommentEntry,
  CommentTarget,
  DecisionDef,
  DecisionValue,
  EdgeIr,
  FocusRequest,
  GraphIr,
  PresetDef,
  RefTarget,
  TableRefFilter,
  WorkspaceIr,
} from '../types/arch';
import {
  badgeStyle,
  collectExprDecisions,
  extractNodeActivation,
  isNodeDeprecated,
  type ResolvedNode,
} from '../lib/eval';
import {
  buildGraphBacklinkIndex,
  type TableBacklinkGroup,
} from '../lib/backlinks';
import { computeGraphLayout } from '../lib/layoutEngine';
import { formatEdgeCopyId, formatElementCopyId } from '../lib/copyId';
import { resolveDrilldownLabel } from '../lib/drilldown';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { MediaRefPreview } from './InlineMedia';
import { InlineRefText } from './InlineRefText';
import { ArchContextMenu, type ArchContextMenuEntry } from './ArchContextMenu';
import { ArchEdge } from './ArchEdge';
import { GraphCanvasOverlay, InlineDecisionControl } from './CanvasDecisionControls';
import { NodeLinksPopover } from './NodeLinksPopover';

interface GraphInteractionCtxValue {
  graphId: string;
  selectedNodeId: string | null;
  selectedGroupId: string | null;
  highlightedIds: Set<string>;
  hasFocusFilter: boolean;
  renderMode: string;
  showResolved: boolean;
  decisions: Record<string, DecisionValue>;
  groupDecisions: Map<string, DecisionDef[]>;
  backlinkIndex: Map<string, TableBacklinkGroup[]>;
  nodeResolvedCommentCounts: Map<string, number>;
  groupResolvedCommentCounts: Map<string, number>;
  onJumpRef: (ref: RefTarget) => void;
  onDrilldown: (sourceNodeId: string, ref: RefTarget) => void;
  onOpenTableFilter: (filter: TableRefFilter) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onInspectNode?: (nodeId: string) => void;
  onInspectGroup?: (groupId: string) => void;
  onCopyText?: (text: string) => void;
}

const GraphInteractionCtx = createContext<GraphInteractionCtxValue>({
  graphId: '',
  selectedNodeId: null,
  selectedGroupId: null,
  highlightedIds: new Set(),
  hasFocusFilter: false,
  renderMode: 'ghost',
  showResolved: false,
  decisions: {},
  groupDecisions: new Map(),
  backlinkIndex: new Map(),
  nodeResolvedCommentCounts: new Map(),
  groupResolvedCommentCounts: new Map(),
  onJumpRef: () => {},
  onDrilldown: () => {},
  onOpenTableFilter: () => {},
  onChangeDecision: () => {},
  onInspectNode: undefined,
  onInspectGroup: undefined,
  onCopyText: undefined,
});

interface ArchNodeData {
  node: ResolvedNode;
  ir: WorkspaceIr;
  commentCount: number;
  [key: string]: unknown;
}

interface ArchGroupData {
  groupId: string;
  title: string;
  active: boolean;
  commentCount: number;
  [key: string]: unknown;
}

interface ArchChoiceData {
  choiceId: string;
  decisionId: string;
  optionCount: number;
  ir: WorkspaceIr;
  [key: string]: unknown;
}

const handleCls = '!w-1.5 !h-1.5 !opacity-0 pointer-events-none';

const ArchNodeCard = React.memo(function ArchNodeCard({ data }: NodeProps) {
  const { t } = useI18n();
  const d = data as ArchNodeData;
  const { node, ir, commentCount } = d;
  const {
    graphId,
    selectedNodeId,
    highlightedIds,
    hasFocusFilter,
    renderMode,
    showResolved,
    decisions,
    backlinkIndex,
    nodeResolvedCommentCounts,
    onJumpRef,
    onDrilldown,
    onOpenTableFilter,
    onChangeDecision,
    onInspectNode,
    onCopyText,
  } = useContext(GraphInteractionCtx);
  const resolvedCommentCount = showResolved ? (nodeResolvedCommentCounts.get(node.id) ?? 0) : 0;
  const preferredDiagrams = useMemo(
    () => new Set(node.links.map((lk) => lk.diagram)),
    [node.links]
  );
  const currentRefTarget = useMemo(
    () => ({ diagram: graphId, element: node.id }),
    [graphId, node.id]
  );
  const backlinks = backlinkIndex.get(node.id) ?? [];
  const selected = selectedNodeId === node.id;
  const highlighted = highlightedIds.has(node.id);
  const dimmed = hasFocusFilter && !highlighted;

  const primaryBadge = node.badges[0];
  const primaryStyle = primaryBadge ? badgeStyle(primaryBadge, ir) : null;
  const hasQuestionBadge = node.badges.includes('?');
  const questionBadgeColor = hasQuestionBadge ? badgeStyle('?', ir).dot : null;
  const bottomBadges = node.badges.filter((b) => b !== '?');
  const activation = extractNodeActivation(node, ir);
  const isDeprecated = isNodeDeprecated(node, ir, node.active);
  const isConfirmedChoice = Boolean(
    activation && ir.decisions.find((item) => item.id === activation.decisionId)?.status === 'confirmed'
  );
  const quickSwitch = !node.active && !isConfirmedChoice ? activation : null;
  const isChoiceGhost = Boolean(node.choice) && renderMode === 'ghost';

  const ShapeIcon =
    node.shape === 'db' ? Database : node.shape === 'queue' ? Queue : null;
  const drilldownMeta = node.drilldown ? resolveDrilldownLabel(ir, node.drilldown) : null;
  const nodeCopyId = formatElementCopyId('graph', graphId, node.id);
  const nodeMenuItems: ArchContextMenuEntry[] = [
    { kind: 'label', id: 'lbl', text: nodeCopyId },
    ...(onCopyText
      ? [
          {
            kind: 'item' as const,
            id: 'copy-id',
            label: t('contextMenu.copyNodeId'),
            icon: <Copy size={13} aria-hidden="true" />,
            onSelect: () => onCopyText(nodeCopyId),
          },
          { kind: 'separator' as const, id: 'sep-copy' },
        ]
      : []),
    ...(onInspectNode
      ? [
          {
            kind: 'item' as const,
            id: 'inspect',
            label: t('contextMenu.inspectAndComment'),
            icon: <Info size={13} aria-hidden="true" />,
            onSelect: () => onInspectNode(node.id),
          },
        ]
      : []),
    ...(node.drilldown && !isDeprecated
      ? [
          {
            kind: 'item' as const,
            id: 'drilldown',
            label: t('graph.openDrilldownMenu', { title: drilldownMeta?.title ?? node.drilldown.diagram }),
            icon: <ArrowSquareIn size={13} aria-hidden="true" />,
            onSelect: () => onDrilldown(node.id, node.drilldown!),
          },
        ]
      : []),
    ...(quickSwitch
      ? [
          {
            kind: 'item' as const,
            id: 'activate-branch',
            label: t('inspector.switchActivateBranch'),
            icon: <Swap size={13} aria-hidden="true" />,
            onSelect: () => onChangeDecision(quickSwitch.decisionId, quickSwitch.value),
          },
        ]
      : []),
  ];

  return (
    <ArchContextMenu items={nodeMenuItems}>
      <div className="group/stack relative flex-1 flex flex-col isolate">
      {node.drilldown && !isDeprecated && (
        <div
          aria-hidden="true"
          className={[
            'pointer-events-none absolute inset-0 z-0 rounded-xl border transition-transform duration-150',
            dimmed
              ? 'opacity-25 translate-x-[4px] translate-y-[4px] border-blue-200/80 bg-blue-50/70'
              : node.active
                ? 'translate-x-[5px] translate-y-[5px] group-hover/stack:translate-x-[6px] group-hover/stack:translate-y-[6px] border-blue-300/90 bg-blue-50/95 shadow-2xs'
                : 'translate-x-[4px] translate-y-[4px] border-dashed border-slate-300 bg-slate-100/70',
          ].join(' ')}
        />
      )}
      <div
        onDoubleClick={(ev) => {
          ev.stopPropagation();
          onInspectNode?.(node.id);
        }}
        className={[
          'group/card relative z-10 flex-1 flex flex-col rounded-xl border px-3.5 py-2.5 transition-all duration-150 select-none cursor-pointer',
          isDeprecated
            ? 'opacity-60 border-dashed bg-slate-100/85 grayscale-[0.45] hover:opacity-80'
            : !node.active
              ? 'opacity-75 hover:opacity-100 border-dashed bg-slate-50/90 hover:bg-white'
              : dimmed
                ? 'opacity-25 bg-white shadow-2xs'
                : 'opacity-100 bg-white shadow-xs',
          selected
            ? 'ring-2 ring-blue-600 border-blue-500 shadow-md'
            : highlighted
              ? 'border-blue-400 shadow-sm'
              : isDeprecated
                ? 'border-slate-300/90'
                : node.drilldown && node.active
                  ? 'border-blue-300/90 hover:border-blue-400'
                  : isChoiceGhost && node.active
                    ? isConfirmedChoice
                      ? 'border-emerald-300/90 hover:border-emerald-400'
                      : 'border-blue-300/90 hover:border-blue-400'
                    : !node.active
                      ? 'border-slate-300/90 hover:border-blue-300'
                      : 'border-slate-200/90 hover:border-slate-300',
        ].join(' ')}
        style={{
          borderLeftWidth: primaryStyle && node.active ? 3.5 : undefined,
          borderLeftColor: primaryStyle && node.active ? primaryStyle.dot : undefined,
        }}
      >
      <Handle type="target" position={Position.Top} id="top-in" className={handleCls} />
      <Handle type="source" position={Position.Top} id="top-out" className={handleCls} />
      <Handle type="target" position={Position.Bottom} id="bottom-in" className={handleCls} />
      <Handle type="source" position={Position.Bottom} id="bottom-out" className={handleCls} />
      <Handle type="target" position={Position.Left} id="left-in" className={handleCls} />
      <Handle type="source" position={Position.Left} id="left-out" className={handleCls} />
      <Handle type="target" position={Position.Right} id="right-in" className={handleCls} />
      <Handle type="source" position={Position.Right} id="right-out" className={handleCls} />

      {(commentCount > 0 || resolvedCommentCount > 0) && (
        <div className="nodrag nopan absolute -top-2.5 -right-2.5 z-20 inline-flex items-center gap-1">
          {commentCount > 0 && (
            <button
              type="button"
              onPointerDown={(ev) => ev.stopPropagation()}
              onClick={(ev) => {
                ev.stopPropagation();
                onInspectNode?.(node.id);
              }}
              className="inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[11px] font-semibold text-white shadow-sm ring-2 ring-white tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
              aria-label={t('graph.openCommentsAria', { count: commentCount })}
            >
              <ChatCircleDots size={12} weight="fill" aria-hidden="true" />
              {commentCount}
            </button>
          )}
          {resolvedCommentCount > 0 && (
            <button
              type="button"
              onPointerDown={(ev) => ev.stopPropagation()}
              onClick={(ev) => {
                ev.stopPropagation();
                onInspectNode?.(node.id);
              }}
              className="inline-flex items-center gap-0.5 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[11px] font-semibold text-white shadow-sm ring-2 ring-white tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
              aria-label={t('graph.resolvedCommentsAria', { count: resolvedCommentCount })}
            >
              <CheckCircle size={12} weight="fill" aria-hidden="true" />
              {resolvedCommentCount}
            </button>
          )}
        </div>
      )}

      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {ShapeIcon && (
            <ShapeIcon size={15} className="shrink-0 text-slate-500" aria-hidden="true" />
          )}
          <span
            className={[
              'text-[13px] font-semibold leading-snug break-words',
              isDeprecated
                ? 'line-through text-slate-500'
                : node.active
                  ? 'text-slate-900'
                  : 'text-slate-700',
            ].join(' ')}
          >
            {node.title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1 mt-0.5">
          {hasQuestionBadge && !isDeprecated && (
            <Question
              size={15}
              weight="fill"
              className="shrink-0"
              style={{ color: questionBadgeColor ?? undefined }}
              aria-hidden="true"
            />
          )}
          {node.risk && !isDeprecated && (
            <WarningCircle
              size={15}
              weight="fill"
              className="shrink-0 text-amber-600"
              aria-hidden="true"
            />
          )}
          {isDeprecated ? (
            <span className="inline-flex items-center gap-0.5 rounded bg-slate-200/90 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-slate-600">
              <Prohibit size={11} aria-hidden="true" />
              {t('graph.deprecated')}
            </span>
          ) : isChoiceGhost && activation && isConfirmedChoice ? (
            <span
              aria-label={t('graph.confirmedAria', { title: node.title })}
              className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-emerald-700"
            >
              <CheckCircle size={12} weight="fill" aria-hidden="true" />
              {t('graph.confirmedShort')}
            </span>
          ) : isChoiceGhost && activation ? (
            <button
              type="button"
              onPointerDown={(ev) => ev.stopPropagation()}
              onClick={(ev) => {
                ev.stopPropagation();
                if (!node.active) {
                  onChangeDecision(activation.decisionId, activation.value);
                }
              }}
              aria-label={
                node.active
                  ? t('graph.selectedAria', { title: node.title })
                  : t('graph.switchToAria', { title: node.title })
              }
              aria-pressed={node.active}
              className={[
                'nodrag nopan inline-flex items-center justify-center rounded-full transition-colors duration-150',
                node.active
                  ? 'text-blue-600 cursor-default'
                  : 'text-slate-400 hover:text-blue-600 cursor-pointer',
              ].join(' ')}
            >
              {node.active ? (
                <CheckCircle size={16} weight="fill" aria-hidden="true" />
              ) : (
                <Circle size={16} weight="regular" aria-hidden="true" />
              )}
            </button>
          ) : null}
        </div>
      </div>

      {node.sub && (
        <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600 break-words">
          <InlineRefText
            text={node.sub}
            ir={ir}
            decisions={decisions}
            onJumpRef={onJumpRef}
            preferredDiagrams={preferredDiagrams}
            currentTarget={currentRefTarget}
          />
        </p>
      )}

      {(node.media || node.audio) && (
        <div className="nodrag nopan mt-1.5 flex flex-wrap items-center gap-1.5">
          {node.media && <MediaRefPreview media={node.media} compact />}
          {node.audio && <MediaRefPreview media={node.audio} compact />}
        </div>
      )}

      {node.meta.length > 0 && (
        <dl className="mt-2 space-y-1 border-t border-slate-100 pt-1.5">
          {node.meta.map((item) => (
            <div key={item.key} className="flex items-start gap-1.5 text-[11px] leading-[1.45]">
              <dt className="mt-[1px] shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-slate-600">
                {item.key}
              </dt>
              <dd className="min-w-0 flex-1 text-slate-700 break-words">
                <InlineRefText
                  text={item.value}
                  ir={ir}
                  decisions={decisions}
                  onJumpRef={onJumpRef}
                  preferredDiagrams={preferredDiagrams}
                  currentTarget={currentRefTarget}
                />
              </dd>
            </div>
          ))}
        </dl>
      )}

      {(bottomBadges.length > 0 || node.links.length > 0 || backlinks.length > 0 || quickSwitch) && (
        <div className="mt-auto pt-2 flex flex-wrap items-center gap-1">
          {bottomBadges.map((b) => {
            const st = badgeStyle(b, ir);
            return (
              <span
                key={b}
                className="inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium leading-none"
                style={{ backgroundColor: st.bg, color: st.text, borderColor: st.border }}
              >
                {b}
              </span>
            );
          })}
          {(node.links.length > 0 || backlinks.length > 0) && (
            <NodeLinksPopover
              graphId={graphId}
              nodeId={node.id}
              nodeTitle={node.title}
              links={node.links}
              backlinks={backlinks}
              ir={ir}
              onJumpRef={onJumpRef}
              onOpenTableFilter={onOpenTableFilter}
            />
          )}
          {quickSwitch && (
            <button
              type="button"
              onPointerDown={(ev) => ev.stopPropagation()}
              onClick={(ev) => {
                ev.stopPropagation();
                onChangeDecision(quickSwitch.decisionId, quickSwitch.value);
              }}
              className="nodrag nopan ml-auto inline-flex items-center gap-1 rounded-md border border-blue-300 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-blue-700 shadow-2xs transition-colors duration-150 hover:bg-blue-600 hover:text-white cursor-pointer"
            >
              <Swap size={11} aria-hidden="true" />
              {t('graph.useThisOption')}
            </button>
          )}
        </div>
      )}

      {node.drilldown && (() => {
        const ddRef = node.drilldown;
        const targetTitle = drilldownMeta?.title ?? ddRef.diagram;
        const countLabel =
          drilldownMeta?.count !== undefined
            ? drilldownMeta.kind === 'graph'
              ? t('graph.drilldownCountNodes', { count: drilldownMeta.count })
              : t('graph.drilldownCountItems', { count: drilldownMeta.count })
            : null;
        const footerBtn = (
          <button
            type="button"
            aria-label={t('graph.drilldownAria', { title: targetTitle })}
            onPointerDown={(ev) => ev.stopPropagation()}
            onDoubleClick={(ev) => ev.stopPropagation()}
            onClick={(ev) => {
              ev.stopPropagation();
              onDrilldown(node.id, ddRef);
            }}
            className="nodrag nopan group/dd mt-auto -mx-3.5 -mb-2.5 pt-2.5 block w-[calc(100%+1.75rem)] cursor-pointer text-left"
          >
            <span className="flex items-center justify-between gap-2 rounded-b-[11px] border-t border-blue-200/85 bg-blue-50/85 px-3 py-1.5 text-[11px] font-semibold text-blue-700 transition-colors duration-150 group-hover/dd:bg-blue-600 group-hover/dd:text-white">
              <span className="flex min-w-0 items-center gap-1.5">
                <ArrowSquareIn size={13} weight="bold" className="shrink-0" aria-hidden="true" />
                <span className="truncate">{targetTitle}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {countLabel && (
                  <span className="rounded bg-blue-100/90 px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-blue-800 transition-colors duration-150 group-hover/dd:bg-white/20 group-hover/dd:text-white">
                    {countLabel}
                  </span>
                )}
                <CaretRight size={12} weight="bold" className="shrink-0" aria-hidden="true" />
              </span>
            </span>
          </button>
        );
        return (
          <Tooltip.Root>
            <Tooltip.Trigger render={footerBtn} />
            <Tooltip.Portal>
              <Tooltip.Positioner sideOffset={6} className="z-50">
                <Tooltip.Popup className="max-w-[300px] rounded-lg bg-slate-900 px-2.5 py-2 text-[11px] leading-snug text-white shadow-md">
                  <div className="font-semibold text-white">
                    {t('graph.drilldownTooltipTitle', { title: targetTitle })}
                  </div>
                  <div className="mt-1 text-[10px] text-blue-300">
                    {t('graph.drilldownTooltipHint')}
                  </div>
                </Tooltip.Popup>
              </Tooltip.Positioner>
            </Tooltip.Portal>
          </Tooltip.Root>
        );
      })()}
      </div>
      </div>
    </ArchContextMenu>
  );
});

const ArchChoiceRail = React.memo(function ArchChoiceRail({ data }: NodeProps) {
  const { t } = useI18n();
  const d = data as ArchChoiceData;
  const { decisions } = useContext(GraphInteractionCtx);
  const def = d.ir.decisions.find((item) => item.id === d.decisionId);
  const isConfirmed = def?.status === 'confirmed';
  const curVal = decisions[d.decisionId];
  const curStr =
    typeof curVal === 'boolean' ? (curVal ? 'true' : 'false') : typeof curVal === 'string' ? curVal : '';
  const curLabel = def?.options.find((o) => o.id === curStr)?.label ?? curStr;

  return (
    <div
      className={[
        'pointer-events-none h-full w-full rounded-xl border border-dashed',
        isConfirmed
          ? 'border-emerald-300/80 bg-emerald-50/30'
          : 'border-blue-300/80 bg-blue-50/35',
      ].join(' ')}
    >
      <div className="flex h-[28px] items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={[
              'h-1.5 w-1.5 shrink-0 rounded-full',
              isConfirmed ? 'bg-emerald-500' : 'bg-amber-500',
            ].join(' ')}
          />
          {isConfirmed ? (
            <LockSimple size={12} weight="fill" className="shrink-0 text-emerald-600" aria-hidden="true" />
          ) : (
            <GitFork size={12} className="shrink-0 text-blue-600" aria-hidden="true" />
          )}
          <span
            className={[
              'truncate text-[11px] font-semibold',
              isConfirmed ? 'text-emerald-900' : 'text-blue-900',
            ].join(' ')}
          >
            {def?.title ?? d.decisionId}
          </span>
          <span
            className={[
              'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none tabular-nums',
              isConfirmed
                ? 'bg-emerald-100/90 text-emerald-700'
                : 'bg-blue-100/90 text-blue-700',
            ].join(' ')}
          >
            {isConfirmed
              ? t('controls.statusConfirmed')
              : t('graph.choiceOptionCount', { count: d.optionCount })}
          </span>
        </div>
        {curLabel && (
          <span
            className={[
              'truncate text-[10.5px] font-medium',
              isConfirmed ? 'text-emerald-700/90' : 'text-blue-700/85',
            ].join(' ')}
          >
            {isConfirmed
              ? t('graph.choiceConfirmedValue', { value: curLabel })
              : t('graph.choiceCurrentValue', { value: curLabel })}
          </span>
        )}
      </div>
    </div>
  );
});

const ArchGroupBox = React.memo(function ArchGroupBox({ data }: NodeProps) {
  const { t } = useI18n();
  const d = data as ArchGroupData;
  const {
    graphId,
    selectedGroupId,
    showResolved,
    decisions,
    groupDecisions,
    groupResolvedCommentCounts,
    onChangeDecision,
    onInspectGroup,
    onCopyText,
  } = useContext(GraphInteractionCtx);
  const inlineDecisions = groupDecisions.get(d.groupId) ?? [];
  const isSelected = selectedGroupId === d.groupId;
  const resolvedCommentCount = showResolved
    ? (groupResolvedCommentCounts.get(d.groupId) ?? 0)
    : 0;
  const groupCopyId = formatElementCopyId('group', graphId, d.groupId);
  const groupMenuItems: ArchContextMenuEntry[] = [
    { kind: 'label', id: 'lbl', text: groupCopyId },
    ...(onCopyText
      ? [
          {
            kind: 'item' as const,
            id: 'copy-id',
            label: t('contextMenu.copyGroupId'),
            icon: <Copy size={13} aria-hidden="true" />,
            onSelect: () => onCopyText(groupCopyId),
          },
          { kind: 'separator' as const, id: 'sep-copy' },
        ]
      : []),
    ...(onInspectGroup
      ? [
          {
            kind: 'item' as const,
            id: 'inspect',
            label: t('contextMenu.inspectAndComment'),
            icon: <Info size={13} aria-hidden="true" />,
            onSelect: () => onInspectGroup(d.groupId),
          },
        ]
      : []),
  ];

  return (
    <div
      className={[
        'h-full w-full rounded-2xl border transition-colors duration-150',
        isSelected
          ? 'border-blue-500 bg-blue-50/35 ring-2 ring-blue-600/70'
          : d.active
            ? 'border-slate-200/90 bg-slate-50/75'
            : 'border-dashed border-slate-200 bg-slate-50/35 opacity-50',
      ].join(' ')}
    >
      <ArchContextMenu items={groupMenuItems}>
        <div
          onDoubleClick={(ev) => {
            ev.stopPropagation();
            onInspectGroup?.(d.groupId);
          }}
          className="flex items-center justify-between gap-2 px-4 py-2 border-b border-slate-200/70 cursor-pointer"
        >
        <span className="truncate text-[12px] font-semibold tracking-tight text-slate-700">
          {d.title}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {inlineDecisions.map((dec) => (
            <InlineDecisionControl
              key={dec.id}
              decision={dec}
              value={decisions[dec.id]}
              onChange={onChangeDecision}
              compact
            />
          ))}
          {d.commentCount > 0 && (
            <button
              type="button"
              onPointerDown={(ev) => ev.stopPropagation()}
              onClick={(ev) => {
                ev.stopPropagation();
                onInspectGroup?.(d.groupId);
              }}
              aria-label={t('graph.openCommentsAria', { count: d.commentCount })}
              className="nodrag nopan inline-flex items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-[11px] font-semibold text-white shadow-2xs tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
            >
              <ChatCircleDots size={12} weight="fill" aria-hidden="true" />
              {d.commentCount}
            </button>
          )}
          {resolvedCommentCount > 0 && (
            <button
              type="button"
              onPointerDown={(ev) => ev.stopPropagation()}
              onClick={(ev) => {
                ev.stopPropagation();
                onInspectGroup?.(d.groupId);
              }}
              aria-label={t('graph.resolvedCommentsAria', { count: resolvedCommentCount })}
              className="nodrag nopan inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white shadow-2xs tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
            >
              <CheckCircle size={12} weight="fill" aria-hidden="true" />
              {resolvedCommentCount}
            </button>
          )}
        </div>
        </div>
      </ArchContextMenu>
    </div>
  );
});

const nodeTypes = {
  archNode: ArchNodeCard,
  archGroup: ArchGroupBox,
  archChoice: ArchChoiceRail,
};

const edgeTypes = {
  archEdge: ArchEdge,
};

export interface GraphCanvasProps {
  graph: GraphIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  presets: PresetDef[];
  activePreset?: string | null;
  metrics: { label: string; value: number }[];
  renderMode: string;
  comments: CommentEntry[];
  showResolved: boolean;
  selectedTarget: CommentTarget | null;
  focusRequest: FocusRequest | null;
  inline?: boolean;
  onSelectTarget: (target: CommentTarget | null) => void;
  onInspectTarget?: (target: CommentTarget) => void;
  onJumpRef: (ref: RefTarget) => void;
  onDrilldown?: (fromGraphId: string, fromNodeId: string, ref: RefTarget) => void;
  onOpenTableFilter: (filter: TableRefFilter) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onApplyPreset: (preset: PresetDef) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
  onToggleShowResolved?: () => void;
  onCopyText?: (text: string) => void;
}

function GraphCanvasInner(props: GraphCanvasProps) {
  const {
    graph,
    ir,
    decisions,
    presets,
    activePreset,
    metrics,
    renderMode,
    comments,
    showResolved,
    selectedTarget,
    focusRequest,
    inline = false,
    onSelectTarget,
    onInspectTarget,
    onJumpRef,
    onDrilldown,
    onOpenTableFilter,
    onChangeDecision,
    onApplyPreset,
    onToggleRenderMode,
    onToggleShowResolved,
    onCopyText,
  } = props;

  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  const { fitView, setCenter } = useReactFlow();
  const [nodes, setNodes] = useState<Node[]>([]);
  const [baseEdges, setBaseEdges] = useState<Edge[]>([]);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hardDepsOnly, setHardDepsOnly] = useState(false);
  const [computing, setComputing] = useState(true);
  const fitDoneRef = useRef<string | null>(null);

  const hasDashedEdges = useMemo(
    () => graph.edges.some((e) => e.kind === 'dashed'),
    [graph.edges]
  );

  const selectedNodeId =
    selectedTarget?.kind === 'node' && selectedTarget.diagram === graph.id
      ? selectedTarget.id
      : null;
  const selectedGroupId =
    selectedTarget?.kind === 'group' && selectedTarget.diagram === graph.id
      ? selectedTarget.id
      : null;

  // Compute which decisions belong to each group and to this graph overall
  const { groupDecisions, graphDecisions } = useMemo(() => {
    const defMap = new Map(ir.decisions.map((d) => [d.id, d]));
    const allIds = new Set<string>();
    const gMap = new Map<string, DecisionDef[]>();

    for (const g of graph.groups) {
      const gIds = new Set<string>();
      collectExprDecisions(g.when, gIds);
      for (const n of graph.nodes) {
        if (n.group !== g.id) continue;
        collectExprDecisions(n.when, gIds);
        if (n.choice) gIds.add(n.choice.decision);
      }
      const defs: DecisionDef[] = [];
      for (const id of gIds) {
        allIds.add(id);
        const def = defMap.get(id);
        if (def) defs.push(def);
      }
      if (defs.length > 0) gMap.set(g.id, defs);
    }

    for (const n of graph.nodes) {
      collectExprDecisions(n.when, allIds);
      if (n.choice) allIds.add(n.choice.decision);
    }
    for (const ch of graph.choices ?? []) {
      allIds.add(ch.decision);
    }
    for (const e of graph.edges) {
      collectExprDecisions(e.when, allIds);
    }

    const graphDecs = ir.decisions.filter((d) => allIds.has(d.id));
    return { groupDecisions: gMap, graphDecisions: graphDecs };
  }, [graph, ir.decisions]);

  const focusSeedId = selectedNodeId ?? hoveredNodeId;
  const highlightedIds = useMemo(() => {
    const set = new Set<string>();
    if (!focusSeedId) return set;
    set.add(focusSeedId);
    for (const e of graph.edges) {
      if (hardDepsOnly && e.kind === 'dashed') continue;
      if (e.from === focusSeedId) set.add(e.to);
      if (e.to === focusSeedId) set.add(e.from);
    }
    return set;
  }, [focusSeedId, graph.edges, hardDepsOnly]);

  const hasFocusFilter = focusSeedId !== null;

  const backlinkIndex = useMemo(
    () => buildGraphBacklinkIndex(ir, graph.id, decisions),
    [ir, graph.id, decisions]
  );

  // 通过 Context 实时传递已解决评论计数，切换显隐时不触发 ELK 重新排版
  const {
    nodeResolvedCommentCounts,
    groupResolvedCommentCounts,
    edgeResolvedComments,
    graphResolvedCommentsCount,
  } = useMemo(() => {
    const nodeMap = new Map<string, number>();
    const groupMap = new Map<string, number>();
    const edgeMap = new Map<string, number>();
    const graphDecisionIds = new Set(graphDecisions.map((d) => d.id));
    let total = 0;

    for (const c of comments) {
      if (c.status === 'open') continue;
      if (c.target.kind === 'node' && c.target.diagram === graph.id) {
        nodeMap.set(c.target.id, (nodeMap.get(c.target.id) ?? 0) + 1);
        total += 1;
      } else if (c.target.kind === 'group' && c.target.diagram === graph.id) {
        groupMap.set(c.target.id, (groupMap.get(c.target.id) ?? 0) + 1);
        total += 1;
      } else if (c.target.kind === 'edge' && c.target.diagram === graph.id) {
        const key = `${c.target.from}->${c.target.to}#${c.target.edgeIndex ?? 0}`;
        edgeMap.set(key, (edgeMap.get(key) ?? 0) + 1);
        total += 1;
      } else if (c.target.kind === 'decision' && graphDecisionIds.has(c.target.id)) {
        total += 1;
      }
    }
    return {
      nodeResolvedCommentCounts: nodeMap,
      groupResolvedCommentCounts: groupMap,
      edgeResolvedComments: edgeMap,
      graphResolvedCommentsCount: total,
    };
  }, [comments, graph.id, graphDecisions]);

  const interactionCtx = useMemo(
    () => ({
      graphId: graph.id,
      selectedNodeId,
      selectedGroupId,
      highlightedIds,
      hasFocusFilter,
      renderMode,
      showResolved,
      decisions,
      groupDecisions,
      backlinkIndex,
      nodeResolvedCommentCounts,
      groupResolvedCommentCounts,
      onJumpRef,
      onDrilldown: (sourceNodeId: string, ref: RefTarget) => {
        if (onDrilldown) {
          onDrilldown(graph.id, sourceNodeId, ref);
        } else {
          onJumpRef(ref);
        }
      },
      onOpenTableFilter,
      onChangeDecision,
      onInspectNode: onInspectTarget
        ? (nodeId: string) => onInspectTarget({ kind: 'node', diagram: graph.id, id: nodeId })
        : undefined,
      onInspectGroup: onInspectTarget
        ? (groupId: string) => onInspectTarget({ kind: 'group', diagram: graph.id, id: groupId })
        : undefined,
      onCopyText,
    }),
    [
      graph.id,
      selectedNodeId,
      selectedGroupId,
      highlightedIds,
      hasFocusFilter,
      renderMode,
      showResolved,
      decisions,
      groupDecisions,
      backlinkIndex,
      nodeResolvedCommentCounts,
      groupResolvedCommentCounts,
      onJumpRef,
      onDrilldown,
      onOpenTableFilter,
      onChangeDecision,
      onInspectTarget,
      onCopyText,
    ]
  );

  const semanticKey = useMemo(() => {
    const cSig = comments
      .filter(
        (c) =>
          (c.target.kind === 'node' || c.target.kind === 'group' || c.target.kind === 'edge') &&
          c.target.diagram === graph.id
      )
      .map((c) => `${c.id}:${c.status}`)
      .join('|');
    return JSON.stringify([ir.hash, graph.id, decisions, renderMode, cSig]);
  }, [ir.hash, graph.id, decisions, renderMode, comments]);

  const latestInputsRef = useRef({ graph, ir, decisions, renderMode, comments });
  latestInputsRef.current = { graph, ir, decisions, renderMode, comments };
  const lastFocusSeqRef = useRef<number>(-1);
  const latestFocusRef = useRef(focusRequest);
  latestFocusRef.current = focusRequest;
  const measuredReflowKeyRef = useRef<string | null>(null);
  const latestSemanticKeyRef = useRef(semanticKey);
  latestSemanticKeyRef.current = semanticKey;

  useEffect(() => {
    let cancelled = false;
    measuredReflowKeyRef.current = null;
    const {
      graph: curGraph,
      ir: curIr,
      decisions: curDecisions,
      renderMode: curMode,
      comments: curComments,
    } = latestInputsRef.current;

    setComputing(true);
    computeGraphLayout(curGraph, curIr, curDecisions, curMode, curComments).then((laid) => {
      if (cancelled) return;
      setNodes(laid.nodes);
      setBaseEdges(laid.edges);
      setComputing(false);

      if (fitDoneRef.current !== curGraph.id) {
        fitDoneRef.current = curGraph.id;
        const pf = latestFocusRef.current;
        const hasPendingFocus =
          pf !== null && pf.diagram === curGraph.id && pf.seq !== lastFocusSeqRef.current;
        if (!hasPendingFocus) {
          requestAnimationFrame(() => fitView({ padding: 0.14, duration: 220 }));
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [semanticKey, fitView]);

  // 首次渲染拿到 React Flow DOM 实测高度后，若存在卡片实际高度超出估算值，触发单次实测回流重算分组与边走廊
  useEffect(() => {
    if (computing || nodes.length === 0) return;
    if (measuredReflowKeyRef.current === semanticKey) return;

    const archNodes = nodes.filter((n) => n.type === 'archNode');
    if (archNodes.length === 0) return;

    const overflowHeights = new Map<string, number>();
    for (const n of archNodes) {
      const measuredH = n.measured?.height;
      if (typeof measuredH !== 'number' || measuredH <= 0) {
        return;
      }
      const plannedMinH = Number((n.style as { minHeight?: number } | undefined)?.minHeight ?? 0);
      if (measuredH > plannedMinH + 4) {
        overflowHeights.set(n.id, Math.ceil(measuredH));
      }
    }

    measuredReflowKeyRef.current = semanticKey;
    if (overflowHeights.size === 0) return;

    const reflowSemanticKey = semanticKey;
    const {
      graph: curGraph,
      ir: curIr,
      decisions: curDecisions,
      renderMode: curMode,
      comments: curComments,
    } = latestInputsRef.current;

    computeGraphLayout(curGraph, curIr, curDecisions, curMode, curComments, overflowHeights).then(
      (laid) => {
        if (latestSemanticKeyRef.current !== reflowSemanticKey) return;
        setNodes(laid.nodes);
        setBaseEdges(laid.edges);
      }
    );
  }, [nodes, computing, semanticKey]);

  const edgeComments = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (c.status === 'open' && c.target.kind === 'edge' && c.target.diagram === graph.id) {
        const key = `${c.target.from}->${c.target.to}#${c.target.edgeIndex ?? 0}`;
        map.set(key, (map.get(key) ?? 0) + 1);
      }
    }
    return map;
  }, [comments, graph.id]);

  const edges = useMemo(() => {
    const filtered = hardDepsOnly
      ? baseEdges.filter((e) => (e.data as { edge?: EdgeIr } | undefined)?.edge?.kind !== 'dashed')
      : baseEdges;
    return filtered.map((e) => {
      const meta = e.data as
        | { edge?: EdgeIr; edgeIndex?: number; active?: boolean; rawLabel?: string }
        | undefined;
      const rawEdge = meta?.edge;
      const edgeIdx = meta?.edgeIndex ?? 0;
      const commentCount = rawEdge
        ? (edgeComments.get(`${rawEdge.from}->${rawEdge.to}#${edgeIdx}`) ?? 0)
        : 0;
      const resolvedCommentCount =
        showResolved && rawEdge
          ? (edgeResolvedComments.get(`${rawEdge.from}->${rawEdge.to}#${edgeIdx}`) ?? 0)
          : 0;
      const isSelected = Boolean(
        rawEdge &&
          selectedTarget?.kind === 'edge' &&
          selectedTarget.diagram === graph.id &&
          selectedTarget.from === rawEdge.from &&
          selectedTarget.to === rawEdge.to &&
          (selectedTarget.edgeIndex ?? 0) === edgeIdx
      );
      const edgeTarget: CommentTarget | null = rawEdge
        ? {
            kind: 'edge',
            diagram: graph.id,
            from: rawEdge.from,
            to: rawEdge.to,
            edgeIndex: edgeIdx,
          }
        : null;
      const interactiveData = {
        ...e.data,
        commentCount,
        resolvedCommentCount,
        edgeCopyId: rawEdge ? formatEdgeCopyId(graph.id, rawEdge.from, rawEdge.to) : undefined,
        selected: isSelected,
        onSelectEdge: edgeTarget ? () => onSelectTarget(edgeTarget) : undefined,
        onInspectEdge: edgeTarget && onInspectTarget ? () => onInspectTarget(edgeTarget) : undefined,
        onCopyText,
      };

      if (!hasFocusFilter) {
        return {
          ...e,
          zIndex: isSelected ? 18 : e.zIndex,
          style: isSelected
            ? { ...e.style, stroke: '#1D4ED8', strokeWidth: 2.6, opacity: 1 }
            : e.style,
          data: interactiveData,
        };
      }
      const edgeActive = meta?.active ?? true;
      const isStrong = rawEdge?.kind === 'strong';
      const isHighlighted = isSelected || e.source === focusSeedId || e.target === focusSeedId;
      if (isHighlighted) {
        const stroke = edgeActive ? '#1D4ED8' : '#2563EB';
        return {
          ...e,
          zIndex: isSelected ? 18 : 15,
          label: meta?.rawLabel ?? e.label,
          animated: isStrong && edgeActive,
          style: {
            ...e.style,
            stroke,
            strokeWidth: edgeActive ? (isStrong ? 2.6 : 2.2) : 2.0,
            strokeDasharray: edgeActive ? e.style?.strokeDasharray : '5 4',
            opacity: edgeActive ? 1 : 0.92,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: stroke,
            width: 15,
            height: 15,
          },
          data: interactiveData,
        };
      }
      return {
        ...e,
        zIndex: 5,
        label: undefined,
        style: {
          ...e.style,
          stroke: '#CBD5E1',
          strokeWidth: 1.1,
          opacity: edgeActive ? 0.18 : 0.08,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: '#CBD5E1',
          width: 11,
          height: 11,
        },
        data: interactiveData,
      };
    });
  }, [
    baseEdges,
    hardDepsOnly,
    hasFocusFilter,
    focusSeedId,
    edgeComments,
    edgeResolvedComments,
    showResolved,
    selectedTarget,
    graph.id,
    onSelectTarget,
    onInspectTarget,
    onCopyText,
  ]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setNodes((prev) => applyNodeChanges(changes, prev));
  }, []);

  useEffect(() => {
    if (!focusRequest || focusRequest.diagram !== graph.id) return;
    if (lastFocusSeqRef.current === focusRequest.seq) return;
    if (nodes.length === 0) return;

    if (
      focusRequest.kind === 'canvas' &&
      focusRequest.x !== undefined &&
      focusRequest.y !== undefined
    ) {
      lastFocusSeqRef.current = focusRequest.seq;
      fitDoneRef.current = graph.id;
      const cx = focusRequest.x;
      const cy = focusRequest.y;
      setTimeout(() => {
        setCenter(cx, cy, { zoom: 0.92, duration: 300 });
      }, 30);
      return;
    }

    if (focusRequest.kind === 'edge' && focusRequest.edgeFrom && focusRequest.edgeTo) {
      const a = nodes.find((n) => n.id === focusRequest.edgeFrom);
      const b = nodes.find((n) => n.id === focusRequest.edgeTo);
      if (!a || !b) return;
      lastFocusSeqRef.current = focusRequest.seq;
      fitDoneRef.current = graph.id;
      const aw = Number(a.measured?.width ?? a.style?.width ?? 256);
      const ah = Number(a.measured?.height ?? a.style?.minHeight ?? 96);
      const bw = Number(b.measured?.width ?? b.style?.width ?? 256);
      const bh = Number(b.measured?.height ?? b.style?.minHeight ?? 96);
      const cx = (a.position.x + aw / 2 + b.position.x + bw / 2) / 2;
      const cy = (a.position.y + ah / 2 + b.position.y + bh / 2) / 2;
      setTimeout(() => {
        setCenter(cx, cy, { zoom: 0.9, duration: 300 });
      }, 30);
      return;
    }

    const targetNode =
      focusRequest.kind === 'group'
        ? nodes.find((n) => n.id === `__group__${focusRequest.id}`)
        : nodes.find((n) => n.id === focusRequest.id) ??
          nodes.find((n) => n.id === `__group__${focusRequest.id}`);
    if (!targetNode) return;
    lastFocusSeqRef.current = focusRequest.seq;
    fitDoneRef.current = graph.id;
    const w = Number(targetNode.measured?.width ?? targetNode.style?.width ?? 256);
    const h = Number(targetNode.measured?.height ?? targetNode.style?.minHeight ?? 96);
    const cx = targetNode.position.x + w / 2;
    const cy = targetNode.position.y + h / 2;
    const zoom = focusRequest.kind === 'group' ? 0.82 : 0.92;
    setTimeout(() => {
      setCenter(cx, cy, { zoom, duration: 300 });
    }, 30);
  }, [focusRequest, graph.id, nodes, setCenter]);

  return (
    <GraphInteractionCtx.Provider value={interactionCtx}>
      <div className="relative h-full w-full">
        {computing && (
          <div className="pointer-events-none absolute top-3 left-3 z-20 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white/90 px-2.5 py-1 text-xs text-slate-600 shadow-xs">
            <CircleNotch size={14} className="animate-spin text-blue-600" aria-hidden="true" />
            {t('graph.layoutComputing')}
          </div>
        )}

        {/* 顶部悬浮工具区：内联模式下合并为防重叠 flex-wrap 顶条，宽屏态维持左右角独立锚定 */}
        <div
          className={
            inline
              ? 'pointer-events-none absolute inset-x-2.5 top-2.5 z-20 flex flex-wrap items-start justify-between gap-1.5'
              : 'contents'
          }
        >
          {(hasDashedEdges || selectedNodeId) && (
            <div
              className={
                inline
                  ? 'pointer-events-auto flex flex-wrap items-center gap-1.5'
                  : 'pointer-events-auto absolute top-3 left-3 z-20 flex flex-wrap items-center gap-1.5'
              }
            >
              {hasDashedEdges && (
                <button
                  type="button"
                  aria-pressed={hardDepsOnly}
                  onClick={() => setHardDepsOnly((v) => !v)}
                  className={[
                    'inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium shadow-2xs transition-colors duration-150 cursor-pointer',
                    hardDepsOnly
                      ? 'border-blue-300 bg-blue-50 text-blue-800'
                      : 'border-slate-200/90 bg-white/95 text-slate-600 hover:bg-white hover:text-slate-900',
                  ].join(' ')}
                >
                  <Funnel size={13} weight={hardDepsOnly ? 'fill' : 'regular'} aria-hidden="true" />
                  {hardDepsOnly ? t('graph.hardDepsOnly') : t('graph.allEdges')}
                </button>
              )}
              {selectedNodeId && (
                <span className="inline-flex h-7 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/95 px-2.5 text-[11.5px] font-medium text-blue-700 shadow-2xs">
                  <span>
                    {t('graph.focusedNode', {
                      title: graph.nodes.find((n) => n.id === selectedNodeId)?.title ?? selectedNodeId,
                      count: Math.max(0, highlightedIds.size - 1),
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSelectTarget(null)}
                    aria-label={t('graph.clearFocusAria')}
                    className="rounded-full p-0.5 hover:bg-blue-100 cursor-pointer"
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </span>
              )}
            </div>
          )}

          {/* In-Canvas Floating Branch, Render Mode & Resolved Comments Controls */}
          <GraphCanvasOverlay
            decisions={graphDecisions}
            values={decisions}
            presets={presets}
            activePreset={activePreset}
            renderMode={renderMode}
            metrics={metrics}
            comments={comments}
            showResolved={showResolved}
            resolvedCommentsCount={graphResolvedCommentsCount}
            embedded={inline}
            onChangeDecision={onChangeDecision}
            onApplyPreset={onApplyPreset}
            onToggleRenderMode={onToggleRenderMode}
            onToggleShowResolved={onToggleShowResolved}
            onInspectDecision={
              onInspectTarget ? (id) => onInspectTarget({ kind: 'decision', id }) : undefined
            }
          />
        </div>

        <ReactFlow
          colorMode={resolvedTheme}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onPaneClick={() => onSelectTarget(null)}
          onNodeClick={(_, n) => {
            if (n.type === 'archChoice') return;
            if (n.type === 'archGroup') {
              onSelectTarget({
                kind: 'group',
                diagram: graph.id,
                id: String((n.data as ArchGroupData).groupId),
              });
              return;
            }
            onSelectTarget({ kind: 'node', diagram: graph.id, id: n.id });
          }}
          onNodeDoubleClick={(_, n) => {
            if (n.type === 'archChoice' || !onInspectTarget) return;
            if (n.type === 'archGroup') {
              onInspectTarget({
                kind: 'group',
                diagram: graph.id,
                id: String((n.data as ArchGroupData).groupId),
              });
              return;
            }
            onInspectTarget({ kind: 'node', diagram: graph.id, id: n.id });
          }}
          onEdgeClick={(_, e) => {
            const meta = e.data as { edge?: EdgeIr; edgeIndex?: number } | undefined;
            const raw = meta?.edge;
            if (raw) {
              onSelectTarget({
                kind: 'edge',
                diagram: graph.id,
                from: raw.from,
                to: raw.to,
                edgeIndex: meta?.edgeIndex ?? 0,
              });
            }
          }}
          onEdgeDoubleClick={(_, e) => {
            if (!onInspectTarget) return;
            const meta = e.data as { edge?: EdgeIr; edgeIndex?: number } | undefined;
            const raw = meta?.edge;
            if (raw) {
              onInspectTarget({
                kind: 'edge',
                diagram: graph.id,
                from: raw.from,
                to: raw.to,
                edgeIndex: meta?.edgeIndex ?? 0,
              });
            }
          }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={true}
          panOnDrag={true}
          zoomOnDoubleClick={false}
          onNodeMouseEnter={(_, n) => {
            if (n.type === 'archNode') setHoveredNodeId(n.id);
          }}
          onNodeMouseLeave={() => {
            setHoveredNodeId(null);
          }}
          minZoom={0.25}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={20}
            size={1}
            color={isDark ? '#334155' : '#D5DBE5'}
          />
          <Controls showInteractive={false} />
          {!inline && (
            <MiniMap
              pannable
              zoomable
              nodeColor={(n) =>
                n.type === 'archChoice'
                  ? isDark
                    ? '#1E3A5F'
                    : '#DBEAFE'
                  : n.type === 'archGroup'
                    ? isDark
                      ? '#1E293B'
                      : '#E2E8F0'
                    : isDark
                      ? '#475569'
                      : '#94A3B8'
              }
              maskColor={isDark ? 'rgba(11, 17, 32, 0.72)' : 'rgba(241, 245, 249, 0.72)'}
              style={{ width: 120, height: 84 }}
              className="!hidden sm:!block !border !border-slate-200 !rounded-lg !shadow-xs"
            />
          )}
        </ReactFlow>
      </div>
    </GraphInteractionCtx.Provider>
  );
}

export function GraphCanvas(props: GraphCanvasProps) {
  return (
    <ReactFlowProvider>
      <GraphCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
