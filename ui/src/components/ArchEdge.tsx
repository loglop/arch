import React from 'react';
import { ChatCircleDots, CheckCircle, Copy, Info } from '@phosphor-icons/react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  Position,
  type EdgeProps,
} from '@xyflow/react';
import { useI18n } from '../lib/i18n';
import { ArchContextMenu, type ArchContextMenuEntry } from './ArchContextMenu';

export interface ArchEdgeRoutingData {
  /** Intermediate orthogonal control points (excluding live source/target endpoints). */
  midPoints?: [number, number][];
  /** Routing pattern hint for snapping live React Flow handle coords cleanly. */
  pattern?:
    | 'straight-h'
    | 'row-skip-below'
    | 'row-skip-above'
    | 'v-bus'
    | 'v-channel'
    | 'back-side';
  /** Fixed corridor coordinate(s) computed by layoutEngine. */
  corridorY?: number;
  upperY?: number;
  lowerY?: number;
  channelX?: number;
  /** Label style metadata */
  active?: boolean;
  strong?: boolean;
  commentCount?: number;
  resolvedCommentCount?: number;
  edgeCopyId?: string;
  selected?: boolean;
  onSelectEdge?: () => void;
  onInspectEdge?: () => void;
  onCopyText?: (text: string) => void;
  [key: string]: unknown;
}

/**
 * Convert an orthogonal polyline into an SVG path with crisp rounded corners.
 */
function buildRoundedOrthoPath(pts: [number, number][], radius = 10): string {
  // Collapse consecutive near-identical points & collinear midpoints
  const clean: [number, number][] = [];
  for (const p of pts) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 0.5) {
      clean.push(p);
    }
  }
  const simplified: [number, number][] = [];
  for (let i = 0; i < clean.length; i++) {
    const prev = simplified[simplified.length - 1];
    const cur = clean[i];
    const next = clean[i + 1];
    if (prev && next) {
      const sameX = Math.abs(prev[0] - cur[0]) < 0.5 && Math.abs(cur[0] - next[0]) < 0.5;
      const sameY = Math.abs(prev[1] - cur[1]) < 0.5 && Math.abs(cur[1] - next[1]) < 0.5;
      if (sameX || sameY) continue;
    }
    simplified.push(cur);
  }

  if (simplified.length === 0) return '';
  if (simplified.length === 1) return `M ${simplified[0][0]} ${simplified[0][1]}`;
  if (simplified.length === 2) {
    return `M ${simplified[0][0]} ${simplified[0][1]} L ${simplified[1][0]} ${simplified[1][1]}`;
  }

  let d = `M ${simplified[0][0]} ${simplified[0][1]}`;
  for (let i = 1; i < simplified.length - 1; i++) {
    const p0 = simplified[i - 1];
    const p1 = simplified[i];
    const p2 = simplified[i + 1];

    const v1x = p1[0] - p0[0];
    const v1y = p1[1] - p0[1];
    const l1 = Math.hypot(v1x, v1y);

    const v2x = p2[0] - p1[0];
    const v2y = p2[1] - p1[1];
    const l2 = Math.hypot(v2x, v2y);

    const r = Math.min(radius, l1 / 2, l2 / 2);
    if (r < 0.5) {
      d += ` L ${p1[0]} ${p1[1]}`;
      continue;
    }

    const startX = p1[0] - (v1x / l1) * r;
    const startY = p1[1] - (v1y / l1) * r;
    const endX = p1[0] + (v2x / l2) * r;
    const endY = p1[1] + (v2y / l2) * r;

    d += ` L ${startX} ${startY} Q ${p1[0]} ${p1[1]} ${endX} ${endY}`;
  }

  const last = simplified[simplified.length - 1];
  d += ` L ${last[0]} ${last[1]}`;
  return d;
}

/**
 * Pick the longest clear segment (preferring horizontal bus segments) for edge label placement.
 */
function pickLabelPoint(pts: [number, number][]): [number, number] {
  if (pts.length < 2) return pts[0] ?? [0, 0];
  let bestScore = -1;
  let bestPt: [number, number] = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const isHoriz = Math.abs(b[1] - a[1]) < 1;
    // Slight preference for horizontal segments & interior segments
    const interiorBonus = i > 0 && i < pts.length - 2 ? 1.25 : 1.0;
    const score = len * (isHoriz ? 1.2 : 1.0) * interiorBonus;
    if (score > bestScore) {
      bestScore = score;
      bestPt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
  }
  return bestPt;
}

function computePoints(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  sourcePosition: Position,
  targetPosition: Position,
  routing?: ArchEdgeRoutingData
): [number, number][] {
  const pattern = routing?.pattern;

  if (pattern === 'straight-h') {
    if (Math.abs(sourceY - targetY) < 8) {
      const y = (sourceY + targetY) / 2;
      return [
        [sourceX, y],
        [targetX, y],
      ];
    }
    const midX = (sourceX + targetX) / 2;
    return [
      [sourceX, sourceY],
      [midX, sourceY],
      [midX, targetY],
      [targetX, targetY],
    ];
  }

  if (pattern === 'row-skip-below' && routing?.corridorY !== undefined) {
    const y = Math.max(routing.corridorY, sourceY + 14, targetY + 14);
    return [
      [sourceX, sourceY],
      [sourceX, y],
      [targetX, y],
      [targetX, targetY],
    ];
  }

  if (pattern === 'row-skip-above' && routing?.corridorY !== undefined) {
    const y = Math.min(routing.corridorY, sourceY - 14, targetY - 14);
    return [
      [sourceX, sourceY],
      [sourceX, y],
      [targetX, y],
      [targetX, targetY],
    ];
  }

  if (pattern === 'v-bus') {
    if (Math.abs(sourceX - targetX) < 8) {
      const x = (sourceX + targetX) / 2;
      return [
        [x, sourceY],
        [x, targetY],
      ];
    }
    const rawMid = routing?.corridorY ?? (sourceY + targetY) / 2;
    // Clamp cleanly between actual measured sourceY & targetY
    const minY = sourceY + 12;
    const maxY = targetY - 12;
    const midY = minY <= maxY ? Math.max(minY, Math.min(maxY, rawMid)) : (sourceY + targetY) / 2;
    return [
      [sourceX, sourceY],
      [sourceX, midY],
      [targetX, midY],
      [targetX, targetY],
    ];
  }

  if (
    pattern === 'v-channel' &&
    routing?.channelX !== undefined &&
    routing?.upperY !== undefined &&
    routing?.lowerY !== undefined
  ) {
    const uy = Math.max(sourceY + 12, routing.upperY);
    const ly = Math.min(targetY - 12, routing.lowerY);
    const cx = routing.channelX;
    if (uy < ly) {
      return [
        [sourceX, sourceY],
        [sourceX, uy],
        [cx, uy],
        [cx, ly],
        [targetX, ly],
        [targetX, targetY],
      ];
    }
  }

  if (pattern === 'back-side' && routing?.channelX !== undefined) {
    const cx = routing.channelX;
    return [
      [sourceX, sourceY],
      [cx, sourceY],
      [cx, targetY],
      [targetX, targetY],
    ];
  }

  // Clean orthogonal fallback based on actual handle sides
  if (
    (sourcePosition === Position.Right && targetPosition === Position.Left) ||
    (sourcePosition === Position.Left && targetPosition === Position.Right)
  ) {
    const midX = (sourceX + targetX) / 2;
    return [
      [sourceX, sourceY],
      [midX, sourceY],
      [midX, targetY],
      [targetX, targetY],
    ];
  }

  const midY = (sourceY + targetY) / 2;
  return [
    [sourceX, sourceY],
    [sourceX, midY],
    [targetX, midY],
    [targetX, targetY],
  ];
}

export const ArchEdge = React.memo(function ArchEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  label,
  data,
}: EdgeProps) {
  const { t } = useI18n();
  const routing = data as ArchEdgeRoutingData | undefined;
  const pts = computePoints(
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    routing
  );
  const edgePath = buildRoundedOrthoPath(pts, 10);
  const [rawLabelX, rawLabelY] = pickLabelPoint(pts);
  // Lift labels on short straight horizontal edges slightly above the arrow so they never cover adjacent cards
  const isShortStraightH =
    routing?.pattern === 'straight-h' && Math.abs(targetX - sourceX) < 110;
  const labelX = rawLabelX;
  const labelY = isShortStraightH ? rawLabelY - 16 : rawLabelY;
  const active = routing?.active ?? true;
  const strong = routing?.strong ?? false;
  const commentCount = routing?.commentCount ?? 0;
  const resolvedCommentCount = routing?.resolvedCommentCount ?? 0;
  const isSelected = Boolean(routing?.selected);
  const hasInteractiveLabel = Boolean(label) || commentCount > 0 || resolvedCommentCount > 0;

  return (
    <>
      <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />
      {hasInteractiveLabel && (
        <EdgeLabelRenderer>
          {(() => {
            const edgeMenuItems: ArchContextMenuEntry[] = [
              ...(routing?.edgeCopyId
                ? [{ kind: 'label' as const, id: 'lbl', text: routing.edgeCopyId }]
                : []),
              ...(routing?.onCopyText && routing?.edgeCopyId
                ? [
                    {
                      kind: 'item' as const,
                      id: 'copy-id',
                      label: t('contextMenu.copyEdgeId'),
                      icon: <Copy size={13} aria-hidden="true" />,
                      onSelect: () => routing.onCopyText!(routing.edgeCopyId!),
                    },
                  ]
                : []),
              ...(routing?.onInspectEdge
                ? [
                    ...(routing?.onCopyText && routing?.edgeCopyId
                      ? [{ kind: 'separator' as const, id: 'sep' }]
                      : []),
                    {
                      kind: 'item' as const,
                      id: 'inspect',
                      label: t('contextMenu.inspectAndComment'),
                      icon: <Info size={13} aria-hidden="true" />,
                      onSelect: () => routing.onInspectEdge!(),
                    },
                  ]
                : []),
            ];
            return (
              <ArchContextMenu items={edgeMenuItems}>
                <div
                  style={{
                    position: 'absolute',
                    transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
                    pointerEvents: 'all',
                    zIndex: isSelected ? 25 : 20,
                  }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    routing?.onSelectEdge?.();
                  }}
                  onDoubleClick={(ev) => {
                    ev.stopPropagation();
                    routing?.onInspectEdge?.();
                  }}
                  className="nodrag nopan inline-flex items-center gap-1 cursor-pointer"
                >
                  {label && (
                    <span
                      className={[
                        'rounded-md border px-2 py-0.5 text-[11px] leading-tight whitespace-nowrap shadow-2xs transition-colors duration-150',
                        isSelected
                          ? 'border-blue-500 bg-blue-50/95 font-semibold text-blue-900 ring-2 ring-blue-600/70'
                          : active
                            ? strong
                              ? 'border-slate-300 bg-white/95 font-semibold text-slate-800 hover:border-blue-400'
                              : 'border-slate-200 bg-white/95 font-medium text-slate-600 hover:border-blue-400'
                            : 'border-slate-200/70 bg-white/70 text-slate-400',
                      ].join(' ')}
                    >
                      {label}
                    </span>
                  )}
                  {commentCount > 0 && (
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        routing?.onInspectEdge?.();
                      }}
                      aria-label={t('graph.openCommentsAria', { count: commentCount })}
                      className="inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white shadow-sm tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
                    >
                      <ChatCircleDots size={11} weight="fill" aria-hidden="true" />
                      {commentCount}
                    </button>
                  )}
                  {resolvedCommentCount > 0 && (
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        routing?.onInspectEdge?.();
                      }}
                      aria-label={t('graph.resolvedCommentsAria', { count: resolvedCommentCount })}
                      className="inline-flex items-center gap-0.5 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white shadow-sm tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
                    >
                      <CheckCircle size={11} weight="fill" aria-hidden="true" />
                      {resolvedCommentCount}
                    </button>
                  )}
                </div>
              </ArchContextMenu>
            );
          })()}
        </EdgeLabelRenderer>
      )}
    </>
  );
});
