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
import {
  ChatCircleDots,
  CornersOut,
  Key,
  ListBullets,
  Rows,
  X,
} from '@phosphor-icons/react';
import type {
  CommentEntry,
  CommentTarget,
  DecisionValue,
  ErIr,
  FocusRequest,
  WorkspaceIr,
} from '../types/arch';
import { badgeStyle, collectExprDecisions, evalCondition } from '../lib/eval';
import { hasInlineCodeAnchors, splitTextWithCodeAnchors } from '../lib/codeAnchors';
import { CodeAnchorInlineChip } from './CodeAnchorChip';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { ArchEdge, type ArchEdgeRoutingData } from './ArchEdge';
import { ContextualBranchBar } from './CanvasDecisionControls';

const CARD_W = 276;
const GAP_X = 52;
const GAP_Y = 92;
const KEY_TAGS = new Set(['PK', 'FK', 'UK', 'NEW']);

type ErEntity = ErIr['entities'][number];
type ErField = ErEntity['fields'][number];
type ErRelation = ErIr['relations'][number];

interface ErNodeData {
  entity: ErEntity;
  ir: WorkspaceIr;
  visibleFields: ErField[];
  hiddenCount: number;
  expanded: boolean;
  compactMode: boolean;
  active: boolean;
  [key: string]: unknown;
}

interface ErInteractionCtxValue {
  selectedEntityId: string | null;
  focusEntityIds: Set<string>;
  hasFocusFilter: boolean;
  entityComments: Map<string, number>;
  onToggleExpand: (entityId: string) => void;
  onInspectEntity: (entityId: string) => void;
}

const ErInteractionCtx = createContext<ErInteractionCtxValue>({
  selectedEntityId: null,
  focusEntityIds: new Set(),
  hasFocusFilter: false,
  entityComments: new Map(),
  onToggleExpand: () => {},
  onInspectEntity: () => {},
});

function pickEntityFields(
  entity: ErEntity,
  decisions: Record<string, DecisionValue>,
  renderMode: string,
  compactMode: boolean,
  isExpanded: boolean
): { visibleFields: ErField[]; hiddenCount: number } {
  const allActive = entity.fields.filter(
    (f) => evalCondition(f.when, decisions) || renderMode === 'ghost'
  );
  if (!compactMode || isExpanded || allActive.length <= 5) {
    return { visibleFields: allActive, hiddenCount: 0 };
  }
  const keyFields = allActive.filter((f) => f.tags.some((t) => KEY_TAGS.has(t)));
  const picked = keyFields.length >= 2 ? keyFields.slice(0, 7) : allActive.slice(0, 5);
  return {
    visibleFields: picked,
    hiddenCount: Math.max(0, allActive.length - picked.length),
  };
}

function estimateCardHeight(visibleCount: number, hasHiddenBtn: boolean, compactMode: boolean, expanded: boolean): number {
  const rowH = !compactMode || expanded ? 40 : 30;
  return 54 + Math.max(1, visibleCount) * rowH + (hasHiddenBtn ? 30 : 0) + 8;
}

function computeErCanvasLayout(
  er: ErIr,
  ir: WorkspaceIr,
  decisions: Record<string, DecisionValue>,
  renderMode: string,
  compactMode: boolean,
  expandedIds: Set<string>
): { nodes: Node[]; edges: Edge[] } {
  const visibleEntities = er.entities.filter(
    (e) => evalCondition(e.when, decisions) || renderMode === 'ghost'
  );
  const entIds = new Set(visibleEntities.map((e) => e.id));
  const visibleRels = er.relations.filter(
    (r) =>
      entIds.has(r.from) &&
      entIds.has(r.to) &&
      (evalCondition(r.when, decisions) || renderMode === 'ghost')
  );

  // Build undirected adjacency & degree maps
  const adj = new Map<string, Set<string>>();
  for (const e of visibleEntities) adj.set(e.id, new Set());
  for (const r of visibleRels) {
    if (r.from !== r.to) {
      adj.get(r.from)?.add(r.to);
      adj.get(r.to)?.add(r.from);
    }
  }

  // Identify primary hub (highest degree) & secondary hub(s) (neighbors of primary hub with degree >= 3)
  let primaryHub = visibleEntities[0]?.id ?? '';
  let maxDeg = -1;
  for (const e of visibleEntities) {
    const d = adj.get(e.id)?.size ?? 0;
    if (d > maxDeg) {
      maxDeg = d;
      primaryHub = e.id;
    }
  }

  const secondaryHubs = new Set<string>();
  for (const nb of adj.get(primaryHub) ?? []) {
    const nbDeg = adj.get(nb)?.size ?? 0;
    const isOneToOne = visibleRels.some(
      (r) =>
        ((r.from === primaryHub && r.to === nb) || (r.from === nb && r.to === primaryHub)) &&
        r.cardinality.includes('1--1')
    );
    if (isOneToOne && nbDeg >= 3) {
      secondaryHubs.add(nb);
    }
  }

  // Classify entities into 4 clean tiers:
  // Tier 0: 1:1 / leaf audit satellites of primary hub (compact top row)
  // Tier 1: Primary hub + secondary hub(s)
  // Tier 2: Direct children of primary/secondary hubs
  // Tier 3: 2-hop+ upstream / dictionary entities
  const tierOf = new Map<string, number>();
  if (primaryHub) tierOf.set(primaryHub, 1);
  for (const sh of secondaryHubs) tierOf.set(sh, 1);

  for (const e of visibleEntities) {
    if (tierOf.has(e.id)) continue;
    const nbs = adj.get(e.id) ?? new Set();
    if (nbs.has(primaryHub)) {
      const deg = nbs.size;
      const is11 = visibleRels.some(
        (r) =>
          ((r.from === primaryHub && r.to === e.id) || (r.from === e.id && r.to === primaryHub)) &&
          (r.cardinality === '1--1' || r.cardinality === '1:1')
      );
      if (deg === 1 && (is11 || e.id.includes('audit') || e.id.includes('tag'))) {
        tierOf.set(e.id, 0);
      } else {
        tierOf.set(e.id, 2);
      }
    } else if ([...secondaryHubs].some((sh) => nbs.has(sh))) {
      tierOf.set(e.id, 2);
    } else {
      tierOf.set(e.id, 3);
    }
  }

  // Group into non-empty tier rows, keeping secondary-hub children grouped on the right of Tier 2
  const rawTiers: ErEntity[][] = [[], [], [], []];
  for (const e of visibleEntities) {
    const t = tierOf.get(e.id) ?? 2;
    rawTiers[t].push(e);
  }
  if (secondaryHubs.size > 0) {
    rawTiers[2].sort((a, b) => {
      const aSec = [...secondaryHubs].some((sh) => adj.get(a.id)?.has(sh)) ? 1 : 0;
      const bSec = [...secondaryHubs].some((sh) => adj.get(b.id)?.has(sh)) ? 1 : 0;
      return aSec - bSec;
    });
  }

  const tiers = rawTiers.filter((row) => row.length > 0);
  const fieldPlan = new Map<
    string,
    { visibleFields: ErField[]; hiddenCount: number; h: number }
  >();
  for (const e of visibleEntities) {
    const expanded = expandedIds.has(e.id);
    const { visibleFields, hiddenCount } = pickEntityFields(
      e,
      decisions,
      renderMode,
      compactMode,
      expanded
    );
    const h = estimateCardHeight(visibleFields.length, hiddenCount > 0 || expanded, compactMode, expanded);
    fieldPlan.set(e.id, { visibleFields, hiddenCount, h });
  }

  // Compute max tier width to center rows cleanly
  const tierWidths = tiers.map((row) => row.length * CARD_W + Math.max(0, row.length - 1) * GAP_X);
  const maxWidth = Math.max(960, ...tierWidths);

  // Position nodes tier by tier with barycenter sorting on Tier 3 (referencing Tier 2)
  const rectMap = new Map<string, { x: number; y: number; w: number; h: number; tierIdx: number; colIdx: number }>();
  const tierBounds: { top: number; bottom: number }[] = [];
  let cursorY = 32;

  tiers.forEach((row, ti) => {
    if (ti === tiers.length - 1 && ti > 0) {
      row.sort((a, b) => {
        const avgX = (id: string) => {
          const xs: number[] = [];
          for (const nb of adj.get(id) ?? []) {
            const r = rectMap.get(nb);
            if (r) xs.push(r.x + r.w / 2);
          }
          return xs.length > 0 ? xs.reduce((s, v) => s + v, 0) / xs.length : maxWidth / 2;
        };
        return avgX(a.id) - avgX(b.id);
      });
    }

    const rowW = row.length * CARD_W + Math.max(0, row.length - 1) * GAP_X;
    let startX = Math.round((maxWidth - rowW) / 2);
    // For hub tier with primary + secondary hub, space them wide to align over their children
    const customSpacing =
      row.length === 2 && secondaryHubs.size > 0 && row[0].id === primaryHub
        ? Math.max(GAP_X * 3, Math.round(maxWidth * 0.42) - CARD_W)
        : GAP_X;
    if (customSpacing !== GAP_X) {
      const spanW = 2 * CARD_W + customSpacing;
      startX = Math.round((maxWidth - spanW) / 2);
    }

    let maxH = 0;
    row.forEach((e, ci) => {
      const h = fieldPlan.get(e.id)?.h ?? 160;
      maxH = Math.max(maxH, h);
      const x = startX + ci * (CARD_W + customSpacing);
      rectMap.set(e.id, { x, y: cursorY, w: CARD_W, h, tierIdx: ti, colIdx: ci });
    });
    tierBounds.push({ top: cursorY, bottom: cursorY + maxH });
    cursorY += maxH + GAP_Y;
  });

  const nodes: Node[] = visibleEntities.map((e) => {
    const r = rectMap.get(e.id)!;
    const plan = fieldPlan.get(e.id)!;
    const entActive = evalCondition(e.when, decisions);
    return {
      id: e.id,
      type: 'erEntity',
      position: { x: r.x, y: r.y },
      zIndex: 10,
      style: { width: CARD_W },
      data: {
        entity: e,
        ir,
        visibleFields: plan.visibleFields,
        hiddenCount: plan.hiddenCount,
        expanded: expandedIds.has(e.id),
        compactMode,
        active: entActive,
      } satisfies ErNodeData,
    };
  });

  // Route orthogonal edges cleanly using ArchEdge patterns
  const pairBusCounter = new Map<string, number>();
  const relPairIndex = new Map<string, number>();
  const channelCounter = { left: 0, right: 0 };

  const edges: Edge[] = visibleRels.map((rel) => {
    const pairKey = `${rel.from}->${rel.to}`;
    const edgeIndex = relPairIndex.get(pairKey) ?? 0;
    relPairIndex.set(pairKey, edgeIndex + 1);
    const src = rectMap.get(rel.from)!;
    const dst = rectMap.get(rel.to)!;
    const active = evalCondition(rel.when, decisions);
    const labelText = rel.label ? `${rel.cardinality} · ${rel.label}` : rel.cardinality;

    let sourceHandle = 'bottom-out';
    let targetHandle = 'top-in';
    const routing: ArchEdgeRoutingData = { active, strong: false };

    if (src.tierIdx === dst.tierIdx) {
      const goingRight = src.x <= dst.x;
      const adjacent = Math.abs(src.colIdx - dst.colIdx) === 1;
      if (adjacent) {
        sourceHandle = goingRight ? 'right-out' : 'left-out';
        targetHandle = goingRight ? 'left-in' : 'right-in';
        routing.pattern = 'straight-h';
      } else {
        sourceHandle = 'bottom-out';
        targetHandle = 'bottom-in';
        const k = `same-${src.tierIdx}`;
        const slot = pairBusCounter.get(k) ?? 0;
        pairBusCounter.set(k, slot + 1);
        routing.pattern = 'row-skip-below';
        routing.corridorY = tierBounds[src.tierIdx].bottom + 20 + slot * 14;
      }
    } else if (Math.abs(src.tierIdx - dst.tierIdx) === 1) {
      const goingDown = src.tierIdx < dst.tierIdx;
      sourceHandle = goingDown ? 'bottom-out' : 'top-out';
      targetHandle = goingDown ? 'top-in' : 'bottom-in';
      const upperTier = Math.min(src.tierIdx, dst.tierIdx);
      const lowerTier = Math.max(src.tierIdx, dst.tierIdx);
      const k = `bus-${upperTier}-${lowerTier}`;
      const slot = pairBusCounter.get(k) ?? 0;
      pairBusCounter.set(k, slot + 1);
      const gapTop = tierBounds[upperTier].bottom;
      const gapBot = tierBounds[lowerTier].top;
      const mid = (gapTop + gapBot) / 2;
      const offset = ((slot % 5) - 2) * 12;
      routing.pattern = 'v-bus';
      routing.corridorY = Math.max(gapTop + 16, Math.min(gapBot - 16, mid + offset));
    } else {
      const goingDown = src.tierIdx < dst.tierIdx;
      sourceHandle = goingDown ? 'bottom-out' : 'top-out';
      targetHandle = goingDown ? 'top-in' : 'bottom-in';
      const srcCenterX = src.x + src.w / 2;
      const useRight = srcCenterX >= maxWidth / 2;
      const sideIdx = useRight ? channelCounter.right++ : channelCounter.left++;
      const chX = useRight ? maxWidth + 36 + sideIdx * 18 : -36 - sideIdx * 18;
      routing.pattern = 'v-channel';
      routing.channelX = chX;
      routing.upperY = goingDown ? src.y + src.h + 22 : src.y - 22;
      routing.lowerY = goingDown ? dst.y - 22 : dst.y + dst.h + 22;
    }

    const stroke = active ? '#64748B' : '#CBD5E1';
    return {
      id: rel.id,
      type: 'archEdge',
      source: rel.from,
      target: rel.to,
      sourceHandle,
      targetHandle,
      label: labelText,
      zIndex: 12,
      style: {
        stroke,
        strokeWidth: 1.6,
        strokeDasharray: active ? undefined : '5 4',
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: stroke,
        width: 14,
        height: 14,
      },
      data: {
        ...routing,
        rel,
        edgeIndex,
      },
    };
  });

  return { nodes, edges };
}

const handleCls = '!w-1.5 !h-1.5 !opacity-0 pointer-events-none';

const ErEntityNode = React.memo(function ErEntityNode({ data }: NodeProps) {
  const { t } = useI18n();
  const d = data as ErNodeData;
  const { entity, ir, visibleFields, hiddenCount, expanded, compactMode, active } = d;
  const {
    selectedEntityId,
    focusEntityIds,
    hasFocusFilter,
    entityComments,
    onToggleExpand,
    onInspectEntity,
  } = useContext(ErInteractionCtx);

  const isSelected = selectedEntityId === entity.id;
  const isNeighbor = focusEntityIds.has(entity.id);
  const isDimmed = hasFocusFilter && !isNeighbor;
  const primaryBadge = entity.badges[0];
  const badgeSt = primaryBadge ? badgeStyle(primaryBadge, ir) : null;
  const commentCount = entityComments.get(entity.id) ?? 0;

  return (
    <div
      onDoubleClick={(ev) => {
        ev.stopPropagation();
        onInspectEntity(entity.id);
      }}
      className="relative select-none cursor-pointer"
    >
      <Handle type="target" position={Position.Top} id="top-in" className={handleCls} />
      <Handle type="source" position={Position.Top} id="top-out" className={handleCls} />
      <Handle type="target" position={Position.Bottom} id="bottom-in" className={handleCls} />
      <Handle type="source" position={Position.Bottom} id="bottom-out" className={handleCls} />
      <Handle type="target" position={Position.Left} id="left-in" className={handleCls} />
      <Handle type="source" position={Position.Left} id="left-out" className={handleCls} />
      <Handle type="target" position={Position.Right} id="right-in" className={handleCls} />
      <Handle type="source" position={Position.Right} id="right-out" className={handleCls} />

      {commentCount > 0 && (
        <button
          type="button"
          onClick={(ev) => {
            ev.stopPropagation();
            onInspectEntity(entity.id);
          }}
          aria-label={t('graph.openCommentsAria', { count: commentCount })}
          className="nodrag nopan absolute -top-2.5 -right-2.5 z-20 inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[11px] font-semibold text-white shadow-sm tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
        >
          <ChatCircleDots size={12} weight="fill" aria-hidden="true" />
          {commentCount}
        </button>
      )}

      <div
        className={[
          'overflow-hidden rounded-xl border bg-white shadow-xs transition-colors duration-150',
          !active ? 'opacity-40 border-dashed' : isDimmed ? 'opacity-25' : 'opacity-100',
          isSelected
            ? 'ring-2 ring-blue-600 border-blue-500 shadow-md'
            : isNeighbor && hasFocusFilter
              ? 'border-blue-400 shadow-sm'
              : 'border-slate-200/90 hover:border-slate-300',
        ].join(' ')}
      >

      {/* Header */}
      <div
        className="flex items-start justify-between gap-2 border-b border-slate-200 bg-slate-900 px-3 py-2 text-white"
        style={{
          borderTopWidth: badgeSt ? 3 : 0,
          borderTopColor: badgeSt ? badgeSt.dot : undefined,
        }}
      >
        <div className="min-w-0">
          <div className="truncate text-[12px] font-semibold leading-snug">{entity.title}</div>
          <div className="truncate font-mono text-[10.5px] text-slate-400">{entity.id}</div>
        </div>
        {primaryBadge && badgeSt && (
          <span
            className="mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none"
            style={{ backgroundColor: badgeSt.bg, color: badgeSt.text }}
          >
            {primaryBadge}
          </span>
        )}
      </div>

      {/* Fields */}
      <div className="divide-y divide-slate-100">
        {visibleFields.map((f) => {
          const isNew = f.tags.includes('NEW');
          return (
            <div
              key={f.name}
              className={[
                'flex items-center justify-between gap-2 px-3 py-1.5 text-[11px]',
                isNew ? 'bg-amber-50/75' : '',
              ].join(' ')}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1">
                  {f.tags.includes('PK') && (
                    <Key size={11} weight="fill" className="shrink-0 text-amber-600" aria-hidden="true" />
                  )}
                  <span className="truncate font-mono font-medium text-slate-900">{f.name}</span>
                </div>
                {(!compactMode || expanded) && f.note && (
                  <p className="mt-0.5 truncate text-[10px] text-slate-500">
                    {hasInlineCodeAnchors(f.note)
                      ? splitTextWithCodeAnchors(f.note, ir.meta).map((seg, sIdx) =>
                          seg.kind === 'code' ? (
                            <CodeAnchorInlineChip key={sIdx} anchor={seg.anchor} />
                          ) : (
                            <React.Fragment key={sIdx}>{seg.text}</React.Fragment>
                          )
                        )
                      : f.note}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <span className="font-mono text-[10px] text-slate-400">{f.fieldType}</span>
                {f.tags.slice(0, 2).map((t) => (
                  <span
                    key={t}
                    className={[
                      'rounded px-1 py-0.5 text-[9.5px] font-semibold leading-none',
                      t === 'PK'
                        ? 'bg-amber-100 text-amber-800'
                        : t === 'FK'
                          ? 'bg-blue-100 text-blue-700'
                          : t === 'NEW'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-slate-100 text-slate-600',
                    ].join(' ')}
                  >
                    {t}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* Inline Expand/Collapse Toggle */}
      {(hiddenCount > 0 || (compactMode && expanded)) && (
        <button
          type="button"
          onClick={(ev) => {
            ev.stopPropagation();
            onToggleExpand(entity.id);
          }}
          className="nodrag nopan flex w-full items-center justify-center border-t border-slate-100 bg-slate-50/80 py-1 text-[10.5px] font-medium text-blue-600 transition-colors hover:bg-blue-50/70 hover:text-blue-800 cursor-pointer"
        >
          {expanded ? t('er.collapseKeyCols') : t('er.expandMoreCols', { count: hiddenCount })}
        </button>
      )}
      </div>
    </div>
  );
});

const erNodeTypes = { erEntity: ErEntityNode };
const erEdgeTypes = { archEdge: ArchEdge };

export interface ErCanvasProps {
  er: ErIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  renderMode: string;
  comments: CommentEntry[];
  selectedTarget: CommentTarget | null;
  focusRequest: FocusRequest | null;
  inline?: boolean;
  onSelectTarget: (target: CommentTarget | null) => void;
  onInspectTarget?: (target: CommentTarget) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
}

function ErCanvasInner({
  er,
  ir,
  decisions,
  renderMode,
  comments,
  selectedTarget,
  focusRequest,
  inline = false,
  onSelectTarget,
  onInspectTarget,
  onChangeDecision,
  onToggleRenderMode,
}: ErCanvasProps) {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  const { fitView, setCenter } = useReactFlow();
  const [compactMode, setCompactMode] = useState(true);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [hoveredEntityId, setHoveredEntityId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<Node[]>([]);
  const [baseEdges, setBaseEdges] = useState<Edge[]>([]);
  const fitDoneRef = useRef<string | null>(null);
  const lastFocusSeqRef = useRef<number>(-1);

  const selectedEntityId =
    selectedTarget?.kind === 'node' && selectedTarget.diagram === er.id
      ? selectedTarget.id
      : null;

  const usedDecisions = useMemo(() => {
    const usedIds = new Set<string>();
    for (const rel of er.relations) collectExprDecisions(rel.when, usedIds);
    for (const ent of er.entities) {
      collectExprDecisions(ent.when, usedIds);
      for (const f of ent.fields) collectExprDecisions(f.when, usedIds);
    }
    return ir.decisions.filter((d) => usedIds.has(d.id));
  }, [er, ir.decisions]);

  const handleToggleExpand = useCallback((entityId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) next.delete(entityId);
      else next.add(entityId);
      return next;
    });
  }, []);

  const layoutResult = useMemo(
    () => computeErCanvasLayout(er, ir, decisions, renderMode, compactMode, expandedIds),
    [er, ir, decisions, renderMode, compactMode, expandedIds]
  );

  const latestFocusRef = useRef(focusRequest);
  latestFocusRef.current = focusRequest;

  useEffect(() => {
    setNodes(layoutResult.nodes);
    setBaseEdges(layoutResult.edges);
    if (fitDoneRef.current !== er.id) {
      fitDoneRef.current = er.id;
      const pf = latestFocusRef.current;
      const hasPendingFocus =
        pf !== null && pf.diagram === er.id && pf.seq !== lastFocusSeqRef.current;
      if (!hasPendingFocus) {
        requestAnimationFrame(() => fitView({ padding: 0.12, duration: 220 }));
      }
    }
  }, [layoutResult, er.id, fitView]);

  // Smoothly focus & center jumped-to entity or relation edge (skipping overview fitView to avoid camera race)
  useEffect(() => {
    if (!focusRequest || focusRequest.diagram !== er.id) return;
    if (lastFocusSeqRef.current === focusRequest.seq) return;
    if (focusRequest.kind === 'edge' && focusRequest.edgeFrom && focusRequest.edgeTo) {
      const a = nodes.find((n) => n.id === focusRequest.edgeFrom);
      const b = nodes.find((n) => n.id === focusRequest.edgeTo);
      if (!a || !b) return;
      lastFocusSeqRef.current = focusRequest.seq;
      fitDoneRef.current = er.id;
      const ax = a.position.x + Number(a.measured?.width ?? a.style?.width ?? CARD_W) / 2;
      const ay = a.position.y + Number(a.measured?.height ?? 180) / 2;
      const bx = b.position.x + Number(b.measured?.width ?? b.style?.width ?? CARD_W) / 2;
      const by = b.position.y + Number(b.measured?.height ?? 180) / 2;
      setTimeout(() => {
        setCenter((ax + bx) / 2, (ay + by) / 2, { zoom: 0.9, duration: 300 });
      }, 30);
      return;
    }
    const targetNode = nodes.find((n) => n.id === focusRequest.id);
    if (!targetNode) return;
    lastFocusSeqRef.current = focusRequest.seq;
    fitDoneRef.current = er.id;
    const w = Number(targetNode.measured?.width ?? targetNode.style?.width ?? CARD_W);
    const h = Number(targetNode.measured?.height ?? 200);
    const cx = targetNode.position.x + w / 2;
    const cy = targetNode.position.y + h / 2;
    setTimeout(() => {
      setCenter(cx, cy, { zoom: 0.92, duration: 300 });
    }, 30);
  }, [focusRequest, er.id, nodes, setCenter]);

  // Neighbor highlighting around active entity (selected takes priority, else hovered)
  const focusSeedId = selectedEntityId ?? hoveredEntityId;
  const focusEntityIds = useMemo(() => {
    const set = new Set<string>();
    if (!focusSeedId) return set;
    set.add(focusSeedId);
    for (const e of baseEdges) {
      if (e.source === focusSeedId) set.add(e.target);
      if (e.target === focusSeedId) set.add(e.source);
    }
    return set;
  }, [focusSeedId, baseEdges]);

  const hasFocusFilter = focusSeedId !== null;

  const edgeComments = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (c.status === 'open' && c.target.kind === 'edge' && c.target.diagram === er.id) {
        const key = `${c.target.from}->${c.target.to}#${c.target.edgeIndex ?? 0}`;
        map.set(key, (map.get(key) ?? 0) + 1);
      }
    }
    return map;
  }, [comments, er.id]);

  const edges = useMemo(() => {
    return baseEdges.map((e) => {
      const meta = e.data as { active?: boolean; rel?: ErIr['relations'][number]; edgeIndex?: number } | undefined;
      const rel = meta?.rel;
      const edgeIdx = meta?.edgeIndex ?? 0;
      const commentCount = rel
        ? (edgeComments.get(`${rel.from}->${rel.to}#${edgeIdx}`) ?? 0)
        : 0;
      const isSelected = Boolean(
        rel &&
          selectedTarget?.kind === 'edge' &&
          selectedTarget.diagram === er.id &&
          selectedTarget.from === rel.from &&
          selectedTarget.to === rel.to &&
          (selectedTarget.edgeIndex ?? 0) === edgeIdx
      );
      const edgeTarget: CommentTarget | null = rel
        ? {
            kind: 'edge',
            diagram: er.id,
            from: rel.from,
            to: rel.to,
            edgeIndex: edgeIdx,
          }
        : null;
      const interactiveData = {
        ...e.data,
        commentCount,
        selected: isSelected,
        onSelectEdge: edgeTarget ? () => onSelectTarget(edgeTarget) : undefined,
        onInspectEdge: edgeTarget && onInspectTarget ? () => onInspectTarget(edgeTarget) : undefined,
      };

      if (!hasFocusFilter) {
        return {
          ...e,
          zIndex: isSelected ? 18 : e.zIndex,
          style: isSelected
            ? { ...e.style, stroke: '#1D4ED8', strokeWidth: 2.4, opacity: 1 }
            : e.style,
          data: interactiveData,
        };
      }
      const connected = isSelected || e.source === focusSeedId || e.target === focusSeedId;
      const edgeActive = meta?.active ?? true;
      if (connected) {
        const stroke = edgeActive ? '#1D4ED8' : '#94A3B8';
        return {
          ...e,
          zIndex: isSelected ? 18 : 15,
          style: { ...e.style, stroke, strokeWidth: 2.3, opacity: 1 },
          markerEnd: { type: MarkerType.ArrowClosed, color: stroke, width: 15, height: 15 },
          data: interactiveData,
        };
      }
      return {
        ...e,
        zIndex: 5,
        label: undefined,
        style: { ...e.style, stroke: '#CBD5E1', strokeWidth: 1.2, opacity: 0.22 },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#CBD5E1', width: 12, height: 12 },
        data: interactiveData,
      };
    });
  }, [
    baseEdges,
    hasFocusFilter,
    focusSeedId,
    edgeComments,
    selectedTarget,
    er.id,
    onSelectTarget,
    onInspectTarget,
  ]);

  const entityComments = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (c.status === 'open' && c.target.kind === 'node' && c.target.diagram === er.id) {
        map.set(c.target.id, (map.get(c.target.id) ?? 0) + 1);
      }
    }
    return map;
  }, [comments, er.id]);

  const interactionCtx = useMemo<ErInteractionCtxValue>(
    () => ({
      selectedEntityId,
      focusEntityIds,
      hasFocusFilter,
      entityComments,
      onToggleExpand: handleToggleExpand,
      onInspectEntity: (entityId: string) =>
        onInspectTarget?.({ kind: 'node', diagram: er.id, id: entityId }),
    }),
    [selectedEntityId, focusEntityIds, hasFocusFilter, entityComments, handleToggleExpand, onInspectTarget, er.id]
  );

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setNodes((prev) => applyNodeChanges(changes, prev));
  }, []);

  const selectedEntityObj = selectedEntityId
    ? er.entities.find((e) => e.id === selectedEntityId)
    : null;

  return (
    <ErInteractionCtx.Provider value={interactionCtx}>
      <div className="flex h-full flex-col bg-[#F3F5F8]">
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

        {/* Compact ER Canvas Header */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white ${
            inline ? 'px-3 py-1.5' : 'px-4 py-2'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            {!inline && (
              <h3 className="truncate text-[13px] font-semibold text-slate-900">{er.title}</h3>
            )}
            <span className="shrink-0 text-[12px] text-slate-500 tabular-nums">
              {t('er.statsSummary', { entities: nodes.length, relations: baseEdges.length })}
            </span>
            {selectedEntityObj && (
              <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                <span>
                  {t('er.focusedEntity', {
                    id: selectedEntityObj.id,
                    count: Math.max(0, focusEntityIds.size - 1),
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => onSelectTarget(null)}
                  aria-label={t('graph.clearFocusAria')}
                  className="rounded-full p-0.5 hover:bg-blue-100 cursor-pointer"
                >
                  <X size={10} aria-hidden="true" />
                </button>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <div
              role="group"
              aria-label={t('er.fieldModeAria')}
              className="inline-flex h-7 items-center rounded-lg bg-slate-100 p-0.5 text-[12px] font-medium"
            >
              <button
                type="button"
                aria-pressed={compactMode}
                onClick={() => {
                  setCompactMode(true);
                  setExpandedIds(new Set());
                }}
                className={[
                  'inline-flex h-6 items-center gap-1 rounded-md px-2 transition-colors duration-150 cursor-pointer',
                  compactMode
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900',
                ].join(' ')}
              >
                <Rows size={13} aria-hidden="true" />
                {t('er.compactCols')}
              </button>
              <button
                type="button"
                aria-pressed={!compactMode}
                onClick={() => setCompactMode(false)}
                className={[
                  'inline-flex h-6 items-center gap-1 rounded-md px-2 transition-colors duration-150 cursor-pointer',
                  !compactMode
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900',
                ].join(' ')}
              >
                <ListBullets size={13} aria-hidden="true" />
                {t('er.fullCols')}
              </button>
            </div>
            <button
              type="button"
              onClick={() => fitView({ padding: 0.12, duration: 260 })}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 cursor-pointer"
            >
              <CornersOut size={13} aria-hidden="true" />
              {t('er.fitView')}
            </button>
          </div>
        </div>

        {/* Interactive React Flow ER Canvas */}
        <div className="relative flex-1 min-h-0">
          <ReactFlow
            colorMode={resolvedTheme}
            nodes={nodes}
            edges={edges}
            nodeTypes={erNodeTypes}
            edgeTypes={erEdgeTypes}
            onNodesChange={onNodesChange}
            onPaneClick={() => onSelectTarget(null)}
            onNodeClick={(_, n) => onSelectTarget({ kind: 'node', diagram: er.id, id: n.id })}
            onNodeDoubleClick={(_, n) => onInspectTarget?.({ kind: 'node', diagram: er.id, id: n.id })}
            onEdgeClick={(_, e) => {
              const meta = e.data as { rel?: ErIr['relations'][number]; edgeIndex?: number } | undefined;
              if (meta?.rel) {
                onSelectTarget({
                  kind: 'edge',
                  diagram: er.id,
                  from: meta.rel.from,
                  to: meta.rel.to,
                  edgeIndex: meta.edgeIndex ?? 0,
                });
              }
            }}
            onEdgeDoubleClick={(_, e) => {
              const meta = e.data as { rel?: ErIr['relations'][number]; edgeIndex?: number } | undefined;
              if (meta?.rel) {
                onInspectTarget?.({
                  kind: 'edge',
                  diagram: er.id,
                  from: meta.rel.from,
                  to: meta.rel.to,
                  edgeIndex: meta.edgeIndex ?? 0,
                });
              }
            }}
            onNodeMouseEnter={(_, n) => setHoveredEntityId(n.id)}
            onNodeMouseLeave={() => setHoveredEntityId(null)}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={true}
            panOnDrag={true}
            zoomOnDoubleClick={false}
            minZoom={0.2}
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
                  focusEntityIds.has(n.id) ? '#3B82F6' : isDark ? '#475569' : '#94A3B8'
                }
                maskColor={isDark ? 'rgba(11, 17, 32, 0.72)' : 'rgba(241, 245, 249, 0.72)'}
                style={{ width: 132, height: 88 }}
                className="!hidden sm:!block !border !border-slate-200 !rounded-lg !shadow-xs"
              />
            )}
          </ReactFlow>
        </div>
      </div>
    </ErInteractionCtx.Provider>
  );
}

export function ErCanvas(props: ErCanvasProps) {
  return (
    <ReactFlowProvider>
      <ErCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
