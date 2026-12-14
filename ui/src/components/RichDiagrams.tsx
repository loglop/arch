import React from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Select } from '@base-ui/react/select';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  ArrowSquareOut,
  CaretDown,
  ChatCircleDots,
  Check,
  CircleNotch,
  Copy,
  Crosshair,
  Funnel,
  Info,
  Key,
  Lightbulb,
  MagnifyingGlass,
  Plus,
  Tag,
  Warning,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {
  CommentEntry,
  CommentTarget,
  DecisionValue,
  DocBlockIr,
  DocIr,
  ErIr,
  IssueEntry,
  PresetDef,
  RefTarget,
  SequenceIr,
  TableIr,
  TableRefFilter,
  TimelineIr,
  WorkspaceIr,
} from '../types/arch';
import { badgeStyle, collectExprDecisions, evalCondition } from '../lib/eval';
import { formatElementCopyId, formatViewCopyId } from '../lib/copyId';
import { useI18n } from '../lib/i18n';
import { resolveRefDisplay } from '../lib/refDisplay';
import { ArchContextMenu, type ArchContextMenuEntry } from './ArchContextMenu';
import { ContextualBranchBar } from './CanvasDecisionControls';
import { DocChartBlock } from './DocChartBlock';
import { MediaRefPreview, hasInlineMedia, splitTextWithMedia } from './InlineMedia';
import { InlineRefText } from './InlineRefText';
import { CodeAnchorInlineChip } from './CodeAnchorChip';
import { normalizeCodeAnchors } from '../lib/codeAnchors';
import { RefLinkChip } from './RefLinkChip';
import { ZoomableCanvasStage } from './ZoomableCanvasStage';

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function TimelineView({
  timeline,
  ir,
  decisions,
  renderMode,
  comments,
  selectedTarget,
  inline = false,
  onJumpRef,
  onSelectTarget,
  onInspectTarget,
  onChangeDecision,
  onToggleRenderMode,
}: {
  timeline: TimelineIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  renderMode: string;
  comments: CommentEntry[];
  selectedTarget: CommentTarget | null;
  inline?: boolean;
  onJumpRef: (ref: RefTarget) => void;
  onSelectTarget: (t: CommentTarget | null) => void;
  onInspectTarget?: (t: CommentTarget) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
}) {
  const { t } = useI18n();
  const timelineScrollRef = React.useRef<HTMLDivElement>(null);

  const barComments = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (c.status === 'open' && c.target.kind === 'node' && c.target.diagram === timeline.id) {
        map.set(c.target.id, (map.get(c.target.id) ?? 0) + 1);
      }
    }
    return map;
  }, [comments, timeline.id]);

  React.useEffect(() => {
    if (selectedTarget?.kind !== 'node' || selectedTarget.diagram !== timeline.id) return;
    const escaped = CSS.escape(selectedTarget.id);
    const el =
      timelineScrollRef.current?.querySelector(`[data-bar-id="${escaped}"]`) ??
      timelineScrollRef.current?.querySelector(`[data-milestone-id="${escaped}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
  }, [selectedTarget, timeline.id]);

  const usedIds = new Set<string>();
  for (const ms of timeline.milestones) collectExprDecisions(ms.when, usedIds);
  for (const lane of timeline.lanes) {
    for (const bar of lane.bars) collectExprDecisions(bar.when, usedIds);
  }
  const usedDecisions = ir.decisions.filter((d) => usedIds.has(d.id));

  const isStages = timeline.axisKind === 'stages' && (timeline.stages?.length ?? 0) > 0;
  const stages = timeline.stages ?? [];
  const stageCount = Math.max(1, stages.length);
  const stageIndexOf = (val: string) => {
    const idx = stages.indexOf(val);
    return idx >= 0 ? idx : 0;
  };

  const startMin = parseMinutes(timeline.axisStart);
  const endMin = Math.max(startMin + 60, parseMinutes(timeline.axisEnd));
  const span = endMin - startMin;
  const ticks: number[] = [];
  if (!isStages) {
    for (let t = startMin; t <= endMin; t += 120) ticks.push(t);
  }

  const hasTentativeOrRisk = timeline.lanes.some((l) =>
    l.bars.some((b) => Boolean(b.tentative) || Boolean(b.risk))
  );

  const laneColRem = inline ? 8.5 : 11;
  const laneColCls = inline ? 'w-[8.5rem]' : 'w-44';

  return (
    <div className="flex h-full flex-col bg-white">
      <ContextualBranchBar
        decisions={usedDecisions}
        values={decisions}
        renderMode={renderMode}
        comments={comments}
        onChangeDecision={onChangeDecision}
        onToggleRenderMode={onToggleRenderMode}
        onInspectDecision={onInspectTarget ? (id) => onInspectTarget({ kind: 'decision', id }) : undefined}
      />
      <ZoomableCanvasStage
        scrollRef={timelineScrollRef}
        inline={inline}
        contentWidth={(avail) => Math.max(inline ? 580 : 760, avail)}
      >
        {() => (
          <>
            {(!inline || hasTentativeOrRisk) && (
              <div className={inline ? 'mb-2.5 flex flex-wrap items-center justify-between gap-2' : 'mb-4 flex flex-wrap items-center justify-between gap-2'}>
                {!inline ? (
                  <div>
                    <h3 className="text-[14px] font-semibold text-slate-900">{timeline.title}</h3>
                    <p className="text-[12px] text-slate-500">
                      {t('timeline.subtitle', { start: timeline.axisStart, end: timeline.axisEnd })}
                    </p>
                  </div>
                ) : (
                  <span className="text-[12px] text-slate-500 tabular-nums">
                    {t('timeline.subtitle', { start: timeline.axisStart, end: timeline.axisEnd })}
                  </span>
                )}
                {hasTentativeOrRisk && (
                  <div className="inline-flex items-center gap-2 rounded-lg border border-purple-200/90 bg-purple-50/75 px-2.5 py-1 text-[11px] font-medium text-purple-900">
                    <span
                      className="inline-block h-3 w-5 rounded border border-dashed border-purple-400"
                      style={{
                        backgroundColor: 'var(--arch-badge-purple-bg)',
                        backgroundImage:
                          'repeating-linear-gradient(-45deg, transparent, transparent 3px, rgba(139, 92, 246, 0.22) 3px, rgba(139, 92, 246, 0.22) 6px)',
                      }}
                      aria-hidden="true"
                    />
                    <span className="inline-flex items-center gap-1">
                      <WarningCircle size={14} weight="fill" className="text-amber-500" aria-hidden="true" />
                      {t('timeline.tentativeLegend')}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="w-full rounded-xl border border-slate-200 bg-slate-50/60">
              {/* Time Axis Header */}
              <div className="relative flex border-b border-slate-200 bg-white rounded-t-xl">
                <div className={`${laneColCls} shrink-0 border-r border-slate-200 px-3 py-2 text-[12px] font-semibold text-slate-600`}>
                  {t('timeline.laneHeader')}
                </div>
          <div className="relative flex-1 h-9">
            {isStages
              ? stages.map((stLabel, idx) => {
                  const centerPct = ((idx + 0.5) / stageCount) * 100;
                  return (
                    <span
                      key={`${stLabel}-${idx}`}
                      className="absolute top-2 -translate-x-1/2 text-[11px] font-semibold text-slate-600"
                      style={{ left: `${centerPct}%` }}
                    >
                      {stLabel}
                    </span>
                  );
                })
              : ticks.map((t) => {
                  const pct = ((t - startMin) / span) * 100;
                  const hh = String(Math.floor(t / 60)).padStart(2, '0');
                  return (
                    <span
                      key={t}
                      className="absolute top-2 -translate-x-1/2 text-[11px] font-medium text-slate-500 tabular-nums"
                      style={{ left: `${pct}%` }}
                    >
                      {hh}:00
                    </span>
                  );
                })}
          </div>
        </div>

        {/* Lanes */}
        <div className="relative divide-y divide-slate-200">
          {(() => {
            const visibleMilestones = timeline.milestones
              .map((ms) => ({
                ms,
                active: evalCondition(ms.when, decisions),
                pct: isStages
                  ? ((stageIndexOf(ms.at) + 0.5) / stageCount) * 100
                  : ((parseMinutes(ms.at) - startMin) / span) * 100,
              }))
              .filter((m) => m.active || renderMode === 'ghost')
              .sort((a, b) => a.pct - b.pct);

            if (visibleMilestones.length === 0) return null;

            const laneRightEnd: number[] = [];
            const placed = visibleMilestones.map((item) => {
              let row = 0;
              while (row < laneRightEnd.length && item.pct < laneRightEnd[row] + 24) {
                row += 1;
              }
              laneRightEnd[row] = item.pct;
              return { ...item, row };
            });
            const rowCount = Math.max(1, laneRightEnd.length);
            const stripH = rowCount * 24 + 8;

            return (
              <>
                {/* Dedicated milestone header strip so pills never overlap lanes or each other */}
                <div className="flex bg-slate-50/90" style={{ height: stripH }}>
                  <div className={`flex ${laneColCls} shrink-0 items-center border-r border-slate-200 px-3 text-[11px] font-medium text-slate-500`}>
                    {t('timeline.milestoneHeader')}
                  </div>
                  <div className="relative flex-1" />
                </div>

                {/* Vertical dashed lines + staggered interactive pills */}
                {placed.map(({ ms, active, pct, row }) => {
                  const st = badgeStyle(ms.badges[0] ?? '卡点', ir);
                  const isBlocker = !ms.badges[0] || ms.badges[0] === '卡点';
                  const lineColor = isBlocker ? '#E11D48' : st.border;
                  const pillBg = isBlocker ? '#E11D48' : st.bg;
                  const pillText = isBlocker ? '#FFFFFF' : st.text;
                  const pillBorder = isBlocker ? '#E11D48' : st.border;
                  const isMsSelected =
                    selectedTarget?.kind === 'node' &&
                    selectedTarget.diagram === timeline.id &&
                    selectedTarget.id === ms.id;
                  const msCommentCount = barComments.get(ms.id) ?? 0;
                  return (
                    <div
                      key={ms.id}
                      className={[
                        'pointer-events-none absolute top-0 bottom-0 z-10 border-l-2 border-dashed',
                        active ? '' : 'opacity-35',
                      ].join(' ')}
                      style={{
                        left: `calc(${laneColRem}rem + (100% - ${laneColRem}rem) * ${pct / 100})`,
                        borderColor: lineColor,
                      }}
                    >
                      <div
                        data-milestone-id={ms.id}
                        role="button"
                        tabIndex={0}
                        onClick={() =>
                          onSelectTarget({ kind: 'node', diagram: timeline.id, id: ms.id })
                        }
                        onDoubleClick={() =>
                          onInspectTarget?.({ kind: 'node', diagram: timeline.id, id: ms.id })
                        }
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            onSelectTarget({ kind: 'node', diagram: timeline.id, id: ms.id });
                          }
                        }}
                        className={[
                          'pointer-events-auto absolute left-1.5 inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold shadow-2xs whitespace-nowrap transition-opacity duration-150 hover:brightness-95 cursor-pointer',
                          isMsSelected ? 'ring-2 ring-blue-600 ring-offset-1' : '',
                        ].join(' ')}
                        style={{
                          top: 4 + row * 24,
                          backgroundColor: pillBg,
                          color: pillText,
                          borderColor: pillBorder,
                        }}
                      >
                        <span>
                          {ms.at} {ms.title}
                        </span>
                        {msCommentCount > 0 && onInspectTarget && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onInspectTarget({ kind: 'node', diagram: timeline.id, id: ms.id });
                            }}
                            aria-label={t('graph.openCommentsAria', { count: msCommentCount })}
                            className="ml-0.5 inline-flex items-center gap-0.5 rounded-full bg-slate-900/85 px-1.5 py-0.2 text-[10px] font-semibold text-white tabular-nums cursor-pointer"
                          >
                            <ChatCircleDots size={10} weight="fill" aria-hidden="true" />
                            {msCommentCount}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </>
            );
          })()}

          {timeline.lanes.map((lane) => {
            const visibleBars = lane.bars.filter(
              (b) => evalCondition(b.when, decisions) || renderMode === 'ghost'
            );
            return (
              <div key={lane.id} className="flex min-h-[60px]">
                <div className={`${laneColCls} shrink-0 border-r border-slate-200 bg-white/80 px-3 py-2.5 text-[12px] font-semibold text-slate-700`}>
                  {lane.title}
                </div>
                <div className="relative flex-1 py-2.5">
                  {isStages
                    ? stages.map((stLabel, idx) => (
                        <div
                          key={`${stLabel}-${idx}`}
                          className="pointer-events-none absolute top-0 bottom-0 border-l border-slate-200/60"
                          style={{ left: `${(idx / stageCount) * 100}%` }}
                        />
                      ))
                    : ticks.map((t) => (
                        <div
                          key={t}
                          className="pointer-events-none absolute top-0 bottom-0 border-l border-slate-200/60"
                          style={{ left: `${((t - startMin) / span) * 100}%` }}
                        />
                      ))}
                  <div className="space-y-1.5 px-1">
                    {visibleBars.map((bar) => {
                      const active = evalCondition(bar.when, decisions);
                      const isPoint = !isStages && bar.start === bar.end;
                      const leftPct = isStages
                        ? (stageIndexOf(bar.start) / stageCount) * 100
                        : Math.max(0, ((parseMinutes(bar.start) - startMin) / span) * 100);
                      const widthPct = isStages
                        ? ((Math.max(stageIndexOf(bar.end), stageIndexOf(bar.start)) - stageIndexOf(bar.start) + 1) / stageCount) * 100
                        : Math.max(
                            3.5,
                            ((parseMinutes(bar.end) - parseMinutes(bar.start)) / span) * 100
                          );
                      const st = badgeStyle(bar.badges[0] ?? '主链', ir);
                      const isSelected =
                        selectedTarget?.kind === 'node' &&
                        selectedTarget.diagram === timeline.id &&
                        selectedTarget.id === bar.id;
                      const alignRight = isPoint && leftPct > 62;
                      const isNarrowRange = !isPoint && widthPct < 18;
                      const isTentative = Boolean(bar.tentative);
                      const hasRisk = Boolean(bar.risk && bar.risk.trim().length > 0);
                      const commentCount = barComments.get(bar.id) ?? 0;
                      return (
                        <div key={bar.id} data-bar-id={bar.id} className="relative h-8">
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() =>
                              onSelectTarget({ kind: 'node', diagram: timeline.id, id: bar.id })
                            }
                            onDoubleClick={() =>
                              onInspectTarget?.({ kind: 'node', diagram: timeline.id, id: bar.id })
                            }
                            onKeyDown={(ev) => {
                              if (ev.key === 'Enter' || ev.key === ' ') {
                                ev.preventDefault();
                                onSelectTarget({ kind: 'node', diagram: timeline.id, id: bar.id });
                              }
                            }}
                            className={[
                              'absolute top-0 flex h-7 items-center justify-between gap-1.5 rounded-lg border px-2 text-left text-[11px] font-medium shadow-2xs transition-colors duration-150 hover:brightness-95 cursor-pointer',
                              isPoint ? 'w-fit max-w-[420px]' : '',
                              isTentative ? 'border-dashed border-[1.5px]' : '',
                              active ? 'opacity-100' : 'opacity-35 border-dashed',
                              isSelected ? 'ring-2 ring-blue-600' : '',
                            ].join(' ')}
                            style={{
                              ...(alignRight
                                ? { right: `${Math.max(0, 100 - leftPct)}%` }
                                : { left: `${leftPct}%` }),
                              ...(isPoint ? {} : { width: `${widthPct}%` }),
                              backgroundColor: st.bg,
                              ...(isTentative
                                ? {
                                    backgroundImage:
                                      'repeating-linear-gradient(-45deg, transparent, transparent 6px, var(--arch-hatch-stripe) 6px, var(--arch-hatch-stripe) 12px)',
                                  }
                                : {}),
                              color: st.text,
                              borderColor: isTentative ? st.dot : st.border,
                            }}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                              {isPoint && (
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: st.dot }}
                                  aria-hidden="true"
                                />
                              )}
                              <span className="truncate font-semibold">{bar.title}</span>
                              {!isNarrowRange && (
                                <span className="shrink-0 text-[10px] opacity-80 tabular-nums">
                                  {isPoint
                                    ? `${bar.start}${isTentative ? t('timeline.tentativeSuffix') : ''}`
                                    : `${bar.start}–${bar.end}${isTentative ? t('timeline.tentativeSuffix') : ''}`}
                                </span>
                              )}
                            </div>
                            {bar.links.length > 0 && (
                              <div className="flex shrink-0 items-center gap-1 pr-1">
                                {bar.links.map((lnk, li) => (
                                  <RefLinkChip
                                    key={`${lnk.diagram}-${lnk.element ?? li}`}
                                    refTarget={lnk}
                                    ir={ir}
                                    onJumpRef={onJumpRef}
                                    variant="timeline-icon"
                                    siblingRefs={bar.links}
                                  />
                                ))}
                              </div>
                            )}
                            {(commentCount > 0 && onInspectTarget || (hasRisk && bar.risk)) && (
                              <div className="absolute -top-2 -right-2 z-20 flex items-center gap-1">
                                {commentCount > 0 && onInspectTarget && (
                                  <button
                                    type="button"
                                    aria-label={t('graph.openCommentsAria', { count: commentCount })}
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      onInspectTarget({
                                        kind: 'node',
                                        diagram: timeline.id,
                                        id: bar.id,
                                      });
                                    }}
                                    className="inline-flex h-[18px] items-center gap-0.5 rounded-full bg-rose-600 px-1.5 text-[10.5px] font-semibold text-white shadow-sm tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
                                  >
                                    <ChatCircleDots size={11} weight="fill" aria-hidden="true" />
                                    {commentCount}
                                  </button>
                                )}
                                {hasRisk && bar.risk && (
                                  <Tooltip.Root>
                                    <Tooltip.Trigger
                                      render={
                                        <span
                                          role="img"
                                          aria-label={t('timeline.riskAria', { risk: bar.risk })}
                                          onClick={(ev) => {
                                            ev.stopPropagation();
                                            onInspectTarget?.({
                                              kind: 'node',
                                              diagram: timeline.id,
                                              id: bar.id,
                                            });
                                          }}
                                          className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full bg-white text-amber-500 shadow-sm ring-1 ring-amber-300/90 transition-transform duration-150 hover:scale-110"
                                        >
                                          <WarningCircle size={16} weight="fill" aria-hidden="true" />
                                        </span>
                                      }
                                    />
                                    <Tooltip.Portal>
                                      <Tooltip.Positioner sideOffset={6} className="z-50">
                                        <Tooltip.Popup className="max-w-[300px] rounded-lg bg-slate-900 px-2.5 py-2 text-[11px] leading-relaxed text-white shadow-md">
                                          <div className="flex items-center gap-1 font-semibold text-amber-300">
                                            <WarningCircle size={13} weight="fill" aria-hidden="true" />
                                            {isTentative
                                              ? t('timeline.riskTitleTentative')
                                              : t('timeline.riskTitleNormal')}
                                          </div>
                                          <div className="mt-1 text-slate-100">{bar.risk}</div>
                                        </Tooltip.Popup>
                                      </Tooltip.Positioner>
                                    </Tooltip.Portal>
                                  </Tooltip.Root>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
          </>
        )}
      </ZoomableCanvasStage>
    </div>
  );
}

export function ErView({
  er,
  ir,
  decisions,
  renderMode,
  selectedTarget,
  onSelectTarget,
  onChangeDecision,
  onToggleRenderMode,
}: {
  er: ErIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  renderMode: string;
  selectedTarget: CommentTarget | null;
  onSelectTarget: (t: CommentTarget) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
}) {
  const { t } = useI18n();
  const usedIds = new Set<string>();
  for (const rel of er.relations) collectExprDecisions(rel.when, usedIds);
  for (const ent of er.entities) {
    collectExprDecisions(ent.when, usedIds);
    for (const f of ent.fields) collectExprDecisions(f.when, usedIds);
  }
  const usedDecisions = ir.decisions.filter((d) => usedIds.has(d.id));

  const cols = er.layout.canvas?.cols ?? Math.min(3, Math.max(1, er.entities.length));
  return (
    <div className="flex h-full flex-col bg-[#F3F5F8]">
      <ContextualBranchBar
        decisions={usedDecisions}
        values={decisions}
        renderMode={renderMode}
        onChangeDecision={onChangeDecision}
        onToggleRenderMode={onToggleRenderMode}
      />
      <div className="flex-1 overflow-auto p-5">
      <div className="mb-4 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">{er.title}</h3>
          <span className="shrink-0 rounded-full bg-white border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
            {t('er.statsSummary', { entities: er.entities.length, relations: er.relations.length })}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {er.relations.map((rel) => {
            const active = evalCondition(rel.when, decisions);
            if (!active && renderMode === 'clean') return null;
            return (
              <span
                key={rel.id}
                className={[
                  'inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] text-slate-700',
                  active ? '' : 'opacity-40',
                ].join(' ')}
              >
                <span className="font-mono font-semibold text-blue-700">{rel.from}</span>
                <span className="text-slate-400">{rel.cardinality}</span>
                <span className="font-mono font-semibold text-blue-700">{rel.to}</span>
                {rel.label && <span className="text-slate-500">· {rel.label}</span>}
              </span>
            );
          })}
        </div>
      </div>

      <div
        className="grid gap-4"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(260px, 1fr))` }}
      >
        {er.entities.map((ent) => {
          const entActive = evalCondition(ent.when, decisions);
          if (!entActive && renderMode === 'clean') return null;
          const isSelected =
            selectedTarget?.kind === 'node' &&
            selectedTarget.diagram === er.id &&
            selectedTarget.id === ent.id;
          return (
            <div
              key={ent.id}
              onClick={() => onSelectTarget({ kind: 'node', diagram: er.id, id: ent.id })}
              className={[
                'overflow-hidden rounded-xl border bg-white shadow-2xs transition-colors duration-150 cursor-pointer',
                entActive ? '' : 'opacity-40 border-dashed',
                isSelected ? 'ring-2 ring-blue-600 border-blue-500' : 'border-slate-200 hover:border-slate-300',
              ].join(' ')}
            >
              <div className="border-b border-slate-200 bg-slate-900 px-3.5 py-2.5 text-white">
                <div className="text-xs font-semibold">{ent.title}</div>
                <div className="font-mono text-[11px] text-slate-400">{ent.id}</div>
              </div>
              <div className="divide-y divide-slate-100">
                {ent.fields.map((f) => {
                  const active = evalCondition(f.when, decisions);
                  if (!active && renderMode === 'clean') return null;
                  return (
                    <div
                      key={f.name}
                      className={[
                        'flex items-center justify-between gap-2 px-3.5 py-2 text-xs',
                        active ? '' : 'opacity-35 bg-slate-50',
                        f.tags.includes('NEW') && active ? 'bg-amber-50/70' : '',
                      ].join(' ')}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {f.tags.includes('PK') && (
                            <Key size={12} weight="fill" className="text-amber-600 shrink-0" aria-hidden="true" />
                          )}
                          <span className="font-mono font-medium text-slate-900 truncate">{f.name}</span>
                        </div>
                        {f.note && <p className="mt-0.5 text-[11px] text-slate-500">{f.note}</p>}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="font-mono text-[11px] text-slate-500">{f.fieldType}</span>
                        {f.tags.map((t) => (
                          <span
                            key={t}
                            className={[
                              'rounded px-1 py-0.5 text-[10px] font-semibold',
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
            </div>
          );
        })}
      </div>
      </div>
    </div>
  );
}

export function SequenceView({
  sequence,
  ir,
  decisions,
  renderMode,
  comments,
  selectedTarget,
  inline = false,
  onJumpRef,
  onSelectTarget,
  onInspectTarget,
  onChangeDecision,
  onToggleRenderMode,
}: {
  sequence: SequenceIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  renderMode: string;
  comments: CommentEntry[];
  selectedTarget: CommentTarget | null;
  inline?: boolean;
  onJumpRef: (ref: RefTarget) => void;
  onSelectTarget: (t: CommentTarget | null) => void;
  onInspectTarget?: (t: CommentTarget) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
}) {
  const { t } = useI18n();
  const seqComments = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (c.status === 'open' && c.target.kind === 'node' && c.target.diagram === sequence.id) {
        map.set(c.target.id, (map.get(c.target.id) ?? 0) + 1);
      }
    }
    return map;
  }, [comments, sequence.id]);
  const usedIds = new Set<string>();
  for (const st of sequence.steps) collectExprDecisions(st.when, usedIds);
  const usedDecisions = ir.decisions.filter((d) => usedIds.has(d.id));

  const count = Math.max(1, sequence.participants.length);
  const indexMap = new Map(sequence.participants.map((p, i) => [p.id, i]));
  const cardPadX = inline ? 0 : 48;
  const minColW = inline ? 152 : 184;
  const maxColW = 240;

  const computeColW = (availW: number) => {
    const usable = Math.max(280, availW - cardPadX);
    return Math.max(minColW, Math.min(maxColW, Math.floor(usable / count)));
  };

  const seqScrollRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (selectedTarget?.kind !== 'node' || selectedTarget.diagram !== sequence.id) return;
    const el = seqScrollRef.current?.querySelector(`[data-seq-id="${CSS.escape(selectedTarget.id)}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    }
  }, [selectedTarget, sequence.id]);

  return (
    <div className={`flex h-full flex-col ${inline ? 'bg-[var(--arch-canvas)]' : 'bg-[#F3F5F8]'}`}>
      <ContextualBranchBar
        decisions={usedDecisions}
        values={decisions}
        renderMode={renderMode}
        comments={comments}
        onChangeDecision={onChangeDecision}
        onToggleRenderMode={onToggleRenderMode}
        onInspectDecision={onInspectTarget ? (id) => onInspectTarget({ kind: 'decision', id }) : undefined}
      />
      <ZoomableCanvasStage
        scrollRef={seqScrollRef}
        inline={inline}
        contentWidth={(availW) => computeColW(availW) * count + cardPadX}
      >
        {({ availableWidth }) => {
          const colW = computeColW(availableWidth);
          const totalW = count * colW;
          const centerX = (idx: number) => idx * colW + colW / 2;
          let msgSeq = 0;

          return (
            <div
              className={
                inline
                  ? 'mx-auto py-1'
                  : 'mx-auto rounded-2xl border border-slate-200/90 bg-white px-6 py-6 shadow-2xs'
              }
              style={{ width: totalW + cardPadX }}
            >
              {!inline && (
                <div className="mb-5 flex items-baseline justify-between gap-4 border-b border-slate-100 pb-3">
                  <h3 className="text-[14px] font-semibold text-slate-900">{sequence.title}</h3>
                  <span className="text-[12px] text-slate-400 tabular-nums">
                    {t('sequence.statsSummary', {
                      participants: sequence.participants.length,
                      steps: sequence.steps.length,
                    })}
                  </span>
                </div>
              )}

              <div className="relative" style={{ width: totalW }}>
                {/* Continuous vertical dashed lifelines behind steps */}
                <div className="pointer-events-none absolute inset-x-0 top-[62px] bottom-[40px] z-0">
                  {sequence.participants.map((p, idx) => (
                    <div
                      key={`line-${p.id}`}
                      className="absolute top-0 bottom-0 border-l-[1.5px] border-dashed border-slate-300"
                      style={{ left: centerX(idx) }}
                    />
                  ))}
                </div>

                {/* Top Participant Headers */}
                <div
                  className="relative z-10 grid"
                  style={{ gridTemplateColumns: `repeat(${count}, ${colW}px)` }}
                >
                  {sequence.participants.map((p) => {
                    const badge = p.badges[0];
                    const st = badge ? badgeStyle(badge, ir) : null;
                    const isSelected =
                      selectedTarget?.kind === 'node' &&
                      selectedTarget.diagram === sequence.id &&
                      selectedTarget.id === p.id;
                    const pCommentCount = seqComments.get(p.id) ?? 0;
                    return (
                      <div key={p.id} data-seq-id={p.id} className={inline ? 'px-1.5' : 'px-3'}>
                        <div
                          onClick={() => onSelectTarget({ kind: 'node', diagram: sequence.id, id: p.id })}
                          onDoubleClick={() =>
                            onInspectTarget?.({ kind: 'node', diagram: sequence.id, id: p.id })
                          }
                          className={[
                            'relative rounded-xl border bg-white px-2.5 py-2 text-center shadow-2xs transition-colors duration-150 cursor-pointer',
                            isSelected
                              ? 'ring-2 ring-blue-600 border-blue-500'
                              : 'border-slate-200 hover:border-slate-300',
                          ].join(' ')}
                          style={{
                            borderTopWidth: st ? 3 : 1,
                            borderTopColor: st ? st.dot : undefined,
                          }}
                        >
                          {pCommentCount > 0 && onInspectTarget && (
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                onInspectTarget({ kind: 'node', diagram: sequence.id, id: p.id });
                              }}
                              aria-label={t('graph.openCommentsAria', { count: pCommentCount })}
                              className="absolute -top-2 -right-2 z-20 inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white shadow-sm tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
                            >
                              <ChatCircleDots size={11} weight="fill" aria-hidden="true" />
                              {pCommentCount}
                            </button>
                          )}
                          <div className="truncate text-[13px] font-semibold text-slate-900 leading-snug">
                            {p.title}
                          </div>
                          <div className="mt-0.5 flex items-center justify-center gap-1.5">
                            <span className="font-mono text-[11px] text-slate-500">{p.id}</span>
                            {badge && st && (
                              <span
                                className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium leading-none"
                                style={{ backgroundColor: st.bg, color: st.text }}
                              >
                                {badge}
                              </span>
                            )}
                          </div>
                          {p.links.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap justify-center gap-1">
                              {p.links.map((lnk, li) => (
                                <RefLinkChip
                                  key={`${lnk.diagram}-${lnk.element ?? li}`}
                                  refTarget={lnk}
                                  ir={ir}
                                  onJumpRef={onJumpRef}
                                  variant="node-chip"
                                  siblingRefs={p.links}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Sequence Steps (Messages + Notes) */}
                <div className={inline ? 'relative z-10 my-4 space-y-3.5' : 'relative z-10 my-6 space-y-5'}>
                  {sequence.steps.map((step) => {
                    const active = evalCondition(step.when, decisions);
                    if (!active && renderMode === 'clean') return null;

                    if (step.kind === 'note') {
                      const idxs = step.over
                        .map((pid) => indexMap.get(pid))
                        .filter((v): v is number => v !== undefined);
                      const minIdx = idxs.length > 0 ? Math.min(...idxs) : 0;
                      const maxIdx = idxs.length > 0 ? Math.max(...idxs) : count - 1;
                      const noteW = Math.min(
                        totalW - 16,
                        Math.max(Math.min(300, totalW - 16), (maxIdx - minIdx + 1) * colW - 24)
                      );
                      const midX = (centerX(minIdx) + centerX(maxIdx)) / 2;
                      const leftPx = Math.max(8, Math.min(totalW - noteW - 8, midX - noteW / 2));

                      const noteCommentCount = seqComments.get(step.id) ?? 0;
                      const isNoteSelected =
                        selectedTarget?.kind === 'node' &&
                        selectedTarget.diagram === sequence.id &&
                        selectedTarget.id === step.id;

                      return (
                        <div
                          key={step.id}
                          data-seq-id={step.id}
                          className={['relative py-0.5', active ? '' : 'opacity-35'].join(' ')}
                        >
                          <div
                            onClick={() =>
                              onSelectTarget({ kind: 'node', diagram: sequence.id, id: step.id })
                            }
                            onDoubleClick={() =>
                              onInspectTarget?.({ kind: 'node', diagram: sequence.id, id: step.id })
                            }
                            className={[
                              'relative rounded-xl border px-3 py-2 text-[12px] leading-relaxed shadow-2xs transition-colors duration-150 cursor-pointer',
                              isNoteSelected ? 'ring-2 ring-blue-500' : '',
                            ].join(' ')}
                            style={{
                              marginLeft: leftPx,
                              width: noteW,
                              backgroundColor: 'var(--arch-tone-amber-bg)',
                              borderColor: isNoteSelected
                                ? 'var(--arch-accent)'
                                : 'var(--arch-tone-amber-border)',
                              color: 'var(--arch-tone-amber-ink)',
                            }}
                          >
                            {noteCommentCount > 0 && onInspectTarget && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  onInspectTarget({ kind: 'node', diagram: sequence.id, id: step.id });
                                }}
                                aria-label={t('graph.openCommentsAria', { count: noteCommentCount })}
                                className="absolute -top-2 -right-2 z-20 inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white shadow-sm tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
                              >
                                <ChatCircleDots size={11} weight="fill" aria-hidden="true" />
                                {noteCommentCount}
                              </button>
                            )}
                            <div className="flex items-start gap-2">
                              <Info
                                size={15}
                                weight="fill"
                                className="mt-0.5 shrink-0"
                                style={{ color: 'var(--arch-tone-amber-muted)' }}
                                aria-hidden="true"
                              />
                              <div className="min-w-0">
                                {step.over.length > 0 && (
                                  <span
                                    className="mr-1.5 font-mono text-[11px] font-semibold"
                                    style={{ color: 'var(--arch-tone-amber-muted)' }}
                                  >
                                    [{step.over.join(' · ')}]
                                  </span>
                                )}
                                <span>{step.text}</span>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    }

                    msgSeq += 1;
                    const stepNum = msgSeq;
                    const fi = indexMap.get(step.from) ?? 0;
                    const ti = indexMap.get(step.to) ?? 0;
                    const fromX = centerX(fi);
                    const toX = centerX(ti);
                    const isSelf = fi === ti;
                    const isDashed = step.arrow === 'async';
                    const strokeColor = active
                      ? 'var(--arch-ink-secondary)'
                      : 'var(--arch-ink-subtle)';

                    const stepCommentCount = seqComments.get(step.id) ?? 0;

                    if (isSelf) {
                      // 最右列自动镜像到生命线左侧，并用正常文档流撑开高度，杜绝右界挤压与纵向溢出
                      const loopW = 46;
                      const flipLeft = count > 1 && fi === count - 1;
                      const singleParticipant = count === 1;
                      const rightAvail = totalW - (fromX + loopW + 14);
                      const leftAvail = fromX - loopW - 14;
                      const selfLabelMaxW = singleParticipant
                        ? Math.max(160, totalW - 24)
                        : flipLeft
                          ? Math.max(160, Math.min(340, leftAvail))
                          : Math.max(160, Math.min(340, rightAvail));
                      const selfLabelLeft = singleParticipant
                        ? 12
                        : flipLeft
                          ? Math.max(8, fromX - loopW - 10 - selfLabelMaxW)
                          : fromX + loopW + 10;

                      return (
                        <div
                          key={step.id}
                          data-seq-id={step.id}
                          onClick={() =>
                            onSelectTarget({ kind: 'node', diagram: sequence.id, id: step.id })
                          }
                          onDoubleClick={() =>
                            onInspectTarget?.({ kind: 'node', diagram: sequence.id, id: step.id })
                          }
                          className={[
                            'relative min-h-[56px] rounded-lg transition-colors duration-150 cursor-pointer',
                            selectedTarget?.kind === 'node' &&
                            selectedTarget.diagram === sequence.id &&
                            selectedTarget.id === step.id
                              ? 'bg-blue-50/70 ring-1 ring-blue-400'
                              : 'hover:bg-slate-50/70',
                            active ? '' : 'opacity-35',
                          ].join(' ')}
                        >
                          <svg
                            width={totalW}
                            height={54}
                            className="pointer-events-none absolute top-0 left-0 overflow-visible"
                            aria-hidden="true"
                          >
                            {flipLeft ? (
                              <>
                                <path
                                  d={`M ${fromX} 12 H ${fromX - loopW} V 42 H ${fromX - 7}`}
                                  fill="none"
                                  stroke={strokeColor}
                                  strokeWidth={1.75}
                                  strokeDasharray={isDashed ? '5 4' : undefined}
                                />
                                <polygon
                                  points={`${fromX},42 ${fromX - 9},37 ${fromX - 9},47`}
                                  fill={strokeColor}
                                />
                              </>
                            ) : (
                              <>
                                <path
                                  d={`M ${fromX} 12 H ${fromX + loopW} V 42 H ${fromX + 7}`}
                                  fill="none"
                                  stroke={strokeColor}
                                  strokeWidth={1.75}
                                  strokeDasharray={isDashed ? '5 4' : undefined}
                                />
                                <polygon
                                  points={`${fromX},42 ${fromX + 9},37 ${fromX + 9},47`}
                                  fill={strokeColor}
                                />
                              </>
                            )}
                            <circle cx={fromX} cy={12} r={3.5} fill="var(--arch-accent)" />
                          </svg>

                          <div
                            className={[
                              'relative z-10 flex flex-col py-1.5',
                              singleParticipant
                                ? 'pt-14 items-center text-center'
                                : flipLeft
                                  ? 'items-end text-right'
                                  : 'items-start text-left',
                            ].join(' ')}
                            style={{ marginLeft: selfLabelLeft, width: selfLabelMaxW }}
                          >
                            <span className="inline-flex max-w-full items-start gap-1.5 rounded-md border border-slate-200/70 bg-white/95 px-2.5 py-1 text-[12.5px] leading-snug text-slate-800 shadow-2xs">
                              <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[10px] font-bold text-white tabular-nums">
                                {stepNum}
                              </span>
                              <span className="text-left font-medium break-words">{step.label}</span>
                              {stepCommentCount > 0 && onInspectTarget && (
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    onInspectTarget({
                                      kind: 'node',
                                      diagram: sequence.id,
                                      id: step.id,
                                    });
                                  }}
                                  aria-label={t('graph.openCommentsAria', { count: stepCommentCount })}
                                  className="mt-0.5 inline-flex shrink-0 items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white shadow-xs tabular-nums cursor-pointer"
                                >
                                  <ChatCircleDots size={11} weight="fill" aria-hidden="true" />
                                  {stepCommentCount}
                                </button>
                              )}
                            </span>
                            {step.note && (
                              <div className="mt-1 text-[11px] text-slate-500">{step.note}</div>
                            )}
                          </div>
                        </div>
                      );
                    }

                    const minX = Math.min(fromX, toX);
                    const maxX = Math.max(fromX, toX);
                    const spanW = maxX - minX;
                    const goingRight = toX > fromX;
                    const labelW = Math.min(totalW - 16, Math.max(spanW - 12, 220));
                    const labelLeft = Math.max(
                      8,
                      Math.min(totalW - labelW - 8, (fromX + toX) / 2 - labelW / 2)
                    );

                    return (
                      <div
                        key={step.id}
                        data-seq-id={step.id}
                        onClick={() =>
                          onSelectTarget({ kind: 'node', diagram: sequence.id, id: step.id })
                        }
                        onDoubleClick={() =>
                          onInspectTarget?.({ kind: 'node', diagram: sequence.id, id: step.id })
                        }
                        className={[
                          'group relative rounded-lg py-1 transition-colors duration-150 cursor-pointer',
                          selectedTarget?.kind === 'node' &&
                          selectedTarget.diagram === sequence.id &&
                          selectedTarget.id === step.id
                            ? 'bg-blue-50/70 ring-1 ring-blue-400'
                            : 'hover:bg-slate-50/70',
                          active ? '' : 'opacity-35',
                        ].join(' ')}
                      >
                        {/* Full unwrapped label sitting cleanly above the arrow */}
                        <div
                          className="mb-1 flex items-start justify-center px-1 text-center"
                          style={{ marginLeft: labelLeft, width: labelW }}
                        >
                          <span className="inline-flex items-start gap-1.5 rounded-md bg-white/95 px-2 py-0.5 text-[12.5px] leading-snug text-slate-800">
                            <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[10px] font-bold text-white tabular-nums">
                              {stepNum}
                            </span>
                            <span className="text-left font-medium">{step.label}</span>
                            {stepCommentCount > 0 && onInspectTarget && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  onInspectTarget({
                                    kind: 'node',
                                    diagram: sequence.id,
                                    id: step.id,
                                  });
                                }}
                                aria-label={t('graph.openCommentsAria', { count: stepCommentCount })}
                                className="mt-0.5 inline-flex shrink-0 items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white shadow-xs tabular-nums cursor-pointer"
                              >
                                <ChatCircleDots size={11} weight="fill" aria-hidden="true" />
                                {stepCommentCount}
                              </button>
                            )}
                          </span>
                        </div>

                        {/* Crisp SVG Vector Arrow connecting sender lifeline -> receiver lifeline */}
                        <svg
                          width={totalW}
                          height={18}
                          className="block overflow-visible"
                          aria-hidden="true"
                        >
                          {/* Sender origin dot */}
                          <circle cx={fromX} cy={9} r={3.5} fill="var(--arch-accent)" />
                          {/* Receiver activation pill */}
                          <rect
                            x={toX - 4}
                            y={1}
                            width={8}
                            height={16}
                            rx={2}
                            fill="var(--arch-accent-soft)"
                            stroke="var(--arch-accent)"
                            strokeWidth={1.2}
                          />
                          {/* Shaft */}
                          <line
                            x1={goingRight ? fromX + 3 : fromX - 3}
                            y1={9}
                            x2={goingRight ? toX - 11 : toX + 11}
                            y2={9}
                            stroke={strokeColor}
                            strokeWidth={1.8}
                            strokeDasharray={isDashed ? '6 4' : undefined}
                          />
                          {/* Arrowhead */}
                          {goingRight ? (
                            <polygon
                              points={`${toX - 4},9 ${toX - 13},4.5 ${toX - 13},13.5`}
                              fill={strokeColor}
                            />
                          ) : (
                            <polygon
                              points={`${toX + 4},9 ${toX + 13},4.5 ${toX + 13},13.5`}
                              fill={strokeColor}
                            />
                          )}
                        </svg>

                        {step.note && (
                          <div
                            className="mt-1 text-center text-[11px] text-slate-500"
                            style={{ marginLeft: labelLeft, width: labelW }}
                          >
                            {step.note}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Bottom Mirrored Participant Footers */}
                <div
                  className="relative z-10 grid"
                  style={{ gridTemplateColumns: `repeat(${count}, ${colW}px)` }}
                >
                  {sequence.participants.map((p) => (
                    <div key={`foot-${p.id}`} className={inline ? 'px-2' : 'px-6'}>
                      <div className="truncate rounded-lg border border-slate-200/80 bg-slate-50 px-2 py-1.5 text-center text-[12px] font-medium text-slate-600">
                        {p.title}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          );
        }}
      </ZoomableCanvasStage>
    </div>
  );
}

export function TableView({
  table,
  ir,
  decisions,
  renderMode,
  comments,
  selectedTarget,
  selectedGraphNode,
  refFilter,
  inline = false,
  onJumpRef,
  onApplyRefFilter,
  onClearRefFilter,
  onSelectTarget,
  onInspectTarget,
  onChangeDecision,
  onToggleRenderMode,
  onCreateIssue,
  onCopyText,
}: {
  table: TableIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  renderMode: string;
  comments: CommentEntry[];
  selectedTarget: CommentTarget | null;
  selectedGraphNode: { diagram: string; nodeId: string; title: string } | null;
  refFilter: TableRefFilter | null;
  inline?: boolean;
  onJumpRef: (ref: RefTarget) => void;
  onApplyRefFilter: (filter: TableRefFilter) => void;
  onClearRefFilter: () => void;
  onSelectTarget: (t: CommentTarget | null) => void;
  onInspectTarget?: (t: CommentTarget) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
  onCreateIssue?: (payload: {
    boardId: string;
    title: string;
    column: string;
    priority: string;
    tags: string[];
    description: string;
    reproSteps: string | null;
    target: RefTarget | null;
  }) => Promise<void>;
  onCopyText?: (text: string) => void;
}) {
  const { locale, t } = useI18n();
  const [query, setQuery] = React.useState('');
  const [category, setCategory] = React.useState<string>('__ALL__');
  const [badgeFilter, setBadgeFilter] = React.useState<string>('__ALL__');
  const [issueDraft, setIssueDraft] = React.useState<{
    rowId: string;
    boardId: string;
    column: string;
    priority: string;
    title: string;
    description: string;
  } | null>(null);
  const [submittingIssue, setSubmittingIssue] = React.useState(false);
  const tbodyRef = React.useRef<HTMLTableSectionElement>(null);

  React.useEffect(() => {
    setQuery('');
    setCategory('__ALL__');
    setBadgeFilter('__ALL__');
  }, [table.id]);

  React.useEffect(() => {
    if (selectedTarget?.kind !== 'table_row' || selectedTarget.table !== table.id) return;
    const targetRowId = selectedTarget.rowId;
    const scrollToRow = () => {
      const el = tbodyRef.current?.querySelector(`tr[data-row-id="${CSS.escape(targetRowId)}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return true;
      }
      return false;
    };
    if (!scrollToRow()) {
      setQuery('');
      setCategory('__ALL__');
      setBadgeFilter('__ALL__');
      onClearRefFilter();
      requestAnimationFrame(() => scrollToRow());
    }
  }, [selectedTarget, table.id, onClearRefFilter]);

  const usedIds = new Set<string>();
  for (const r of table.rows) collectExprDecisions(r.when, usedIds);
  const usedDecisions = ir.decisions.filter((d) => usedIds.has(d.id));

  const rowComments = new Map<string, number>();
  for (const c of comments) {
    if (c.status === 'open' && c.target.kind === 'table_row' && c.target.table === table.id) {
      rowComments.set(c.target.rowId, (rowComments.get(c.target.rowId) ?? 0) + 1);
    }
  }

  const activeRefFilter = refFilter && refFilter.tableId === table.id ? refFilter : null;

  const selectedNodeMatchCount = React.useMemo(() => {
    if (!selectedGraphNode) return 0;
    let count = 0;
    for (const row of table.rows) {
      if (
        row.refs.some(
          (rf) =>
            rf.diagram === selectedGraphNode.diagram && rf.element === selectedGraphNode.nodeId
        )
      ) {
        const active = evalCondition(row.when, decisions);
        if (active || renderMode === 'ghost') count += 1;
      }
    }
    return count;
  }, [table.rows, selectedGraphNode, decisions, renderMode]);

  const categoryCounts = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const r of table.rows) {
      if (
        activeRefFilter &&
        !r.refs.some(
          (rf) => rf.diagram === activeRefFilter.diagram && rf.element === activeRefFilter.nodeId
        )
      ) {
        continue;
      }
      const active = evalCondition(r.when, decisions);
      if (!active && renderMode === 'clean') continue;
      const val = (r.cells[0] ?? '').trim();
      if (!val) continue;
      map.set(val, (map.get(val) ?? 0) + 1);
    }
    return Array.from(map.entries());
  }, [table.rows, decisions, renderMode, activeRefFilter]);

  const badgeCounts = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const r of table.rows) {
      if (
        activeRefFilter &&
        !r.refs.some(
          (rf) => rf.diagram === activeRefFilter.diagram && rf.element === activeRefFilter.nodeId
        )
      ) {
        continue;
      }
      const active = evalCondition(r.when, decisions);
      if (!active && renderMode === 'clean') continue;
      const seen = new Set<string>();
      for (const cell of r.cells) {
        for (const m of cell.matchAll(/\[([^\]]+)\]/g)) {
          const b = m[1].trim();
          if (b && ir.meta.badges[b] && !seen.has(b)) {
            seen.add(b);
            map.set(b, (map.get(b) ?? 0) + 1);
          }
        }
      }
    }
    return Array.from(map.entries());
  }, [table.rows, decisions, renderMode, activeRefFilter, ir.meta.badges]);

  const showSearch = table.rows.length >= 5;
  const showCategory = table.rows.length >= 6 && categoryCounts.length >= 2 && categoryCounts.length <= 24;
  const showBadgeFilter = badgeCounts.length >= 2;
  const normalizedQuery = query.trim().toLowerCase();
  const hasFilter =
    normalizedQuery.length > 0 ||
    category !== '__ALL__' ||
    badgeFilter !== '__ALL__' ||
    activeRefFilter !== null;

  const activeTotal = table.rows.filter((r) => evalCondition(r.when, decisions)).length;
  const visibleRows = React.useMemo(() => {
    const refMatchedAll = activeRefFilter
      ? table.rows.filter((row) =>
          row.refs.some(
            (rf) =>
              rf.diagram === activeRefFilter.diagram && rf.element === activeRefFilter.nodeId
          )
        )
      : table.rows;
    const hasActiveRefMatch =
      activeRefFilter !== null && refMatchedAll.some((r) => evalCondition(r.when, decisions));

    return refMatchedAll.filter((row) => {
      const active = evalCondition(row.when, decisions);
      if (!active && renderMode === 'clean' && (activeRefFilter === null || hasActiveRefMatch)) {
        return false;
      }
      if (category !== '__ALL__' && (row.cells[0] ?? '').trim() !== category) return false;
      if (badgeFilter !== '__ALL__' && !row.cells.some((c) => c.includes(`[${badgeFilter}]`))) {
        return false;
      }
      if (normalizedQuery) {
        const hay = `${row.id} ${row.cells.join(' ')}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) return false;
      }
      return true;
    });
  }, [table.rows, decisions, renderMode, category, badgeFilter, normalizedQuery, activeRefFilter]);

  const boards = ir.boards ?? [];
  const openCreateIssueForRow = (row: (typeof table.rows)[number]) => {
    if (boards.length === 0) return;
    const defaultBoard = boards[0];
    const cleanCells = row.cells
      .map((c) => c.replace(/@(?:img|audio)\([^)]*\)/g, '').trim())
      .filter(Boolean);
    const rowTitle = cleanCells.slice(0, 2).join(' · ').slice(0, 80) || row.id;
    const summaryLines = table.columns.map((col, idx) => {
      const val = (row.cells[idx] ?? '').replace(/@(?:img|audio)\([^)]*\)/g, '[媒体]').trim();
      return `- ${col}: ${val || '-'}`;
    });
    setIssueDraft({
      rowId: row.id,
      boardId: defaultBoard.id,
      column: defaultBoard.columns[0]?.id ?? 'open',
      priority: defaultBoard.priorities[1] ?? defaultBoard.priorities[0] ?? 'P2',
      title: `[${table.title}] ${rowTitle}`,
      description: `来源清单行：@${table.id}#${row.id}\n${summaryLines.join('\n')}`,
    });
  };

  const handleSubmitRowIssue = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!issueDraft || !onCreateIssue || !issueDraft.title.trim()) return;
    setSubmittingIssue(true);
    try {
      await onCreateIssue({
        boardId: issueDraft.boardId,
        title: issueDraft.title.trim(),
        column: issueDraft.column,
        priority: issueDraft.priority,
        tags: [],
        description: issueDraft.description.trim(),
        reproSteps: null,
        target: { diagram: table.id, element: issueDraft.rowId },
      });
      setIssueDraft(null);
    } finally {
      setSubmittingIssue(false);
    }
  };

  const showQuickNodeFilter =
    selectedGraphNode !== null &&
    selectedNodeMatchCount > 0 &&
    !(
      activeRefFilter &&
      activeRefFilter.diagram === selectedGraphNode.diagram &&
      activeRefFilter.nodeId === selectedGraphNode.nodeId
    );

  const hasToolbarControls =
    showSearch || showCategory || showBadgeFilter || showQuickNodeFilter || hasFilter;
  const showActionsColumn =
    Boolean(onInspectTarget) ||
    (boards.length > 0 && Boolean(onCreateIssue)) ||
    table.rows.some(
      (row) => row.refs.length > 0 || normalizeCodeAnchors(row.codeRefs, row.code, ir.meta).length > 0
    );

  return (
    <div className="flex h-full flex-col bg-white">
      <ContextualBranchBar
        decisions={usedDecisions}
        values={decisions}
        renderMode={renderMode}
        comments={comments}
        onChangeDecision={onChangeDecision}
        onToggleRenderMode={onToggleRenderMode}
        onInspectDecision={onInspectTarget ? (id) => onInspectTarget({ kind: 'decision', id }) : undefined}
      />
      {(!inline || hasToolbarControls) && (
        <div className={`flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 ${inline ? 'px-3 py-1.5' : 'px-4 py-2'}`}>
          <div className="flex min-w-0 items-center gap-2">
            {!inline && (
              <h3 className="truncate text-[13px] font-semibold text-slate-900">{table.title}</h3>
            )}
            <span className="shrink-0 text-[12px] text-slate-500 tabular-nums">
              {hasFilter
                ? t('table.matchedRows', { visible: visibleRows.length, active: activeTotal })
                : t('table.activeRows', { active: activeTotal, total: table.rows.length })}
            </span>
          </div>
          {hasToolbarControls && (
          <div className="flex flex-wrap items-center gap-1.5">
            {showQuickNodeFilter && selectedGraphNode && (
              <button
                type="button"
                onClick={() =>
                  onApplyRefFilter({
                    tableId: table.id,
                    diagram: selectedGraphNode.diagram,
                    nodeId: selectedGraphNode.nodeId,
                    nodeTitle: selectedGraphNode.title,
                  })
                }
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/90 px-2 text-[11.5px] font-medium text-indigo-700 transition-colors duration-150 hover:bg-indigo-100 cursor-pointer"
              >
                <Funnel size={12} weight="fill" aria-hidden="true" />
                <span className="max-w-[140px] truncate">
                  {t('table.onlyShowNode', { title: selectedGraphNode.title })}
                </span>
                <span className="rounded bg-indigo-100 px-1 text-[10.5px] font-semibold tabular-nums">
                  {selectedNodeMatchCount}
                </span>
              </button>
            )}
            {showCategory && (
              <Select.Root
                value={category}
                onValueChange={(val) => {
                  if (typeof val === 'string') setCategory(val);
                }}
              >
                <Select.Trigger
                  aria-label={t('table.filterByColAria', {
                    col: table.columns[0] ?? t('table.defaultCategoryCol'),
                  })}
                  className="inline-flex h-7 max-w-[200px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 text-[12px] text-slate-700 transition-colors duration-150 hover:border-blue-300 hover:bg-blue-50/40 cursor-pointer"
                >
                  <Funnel size={12} className="shrink-0 text-slate-400" aria-hidden="true" />
                  <span className="truncate font-medium">
                    {category === '__ALL__'
                      ? t('table.allCategories', {
                          col: table.columns[0] ?? t('table.defaultCategoryCol'),
                        })
                      : category}
                  </span>
                  <CaretDown size={11} className="shrink-0 text-slate-400" aria-hidden="true" />
                </Select.Trigger>
                <Select.Portal>
                  <Select.Positioner sideOffset={6} align="end" className="z-50">
                    <Select.Popup className="max-h-[320px] w-[240px] overflow-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                      <Select.Item
                        value="__ALL__"
                        className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                      >
                        <Select.ItemText className="font-medium">
                          {t('table.allCategories', {
                            col: table.columns[0] ?? t('table.defaultCategoryCol'),
                          })}
                        </Select.ItemText>
                        <span className="flex items-center gap-1.5">
                          <span className="text-[11px] text-slate-400 tabular-nums">{activeTotal}</span>
                          <Select.ItemIndicator>
                            <Check size={13} className="text-blue-600" aria-hidden="true" />
                          </Select.ItemIndicator>
                        </span>
                      </Select.Item>
                      {categoryCounts.map(([cat, cnt]) => (
                        <Select.Item
                          key={cat}
                          value={cat}
                          className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                        >
                          <Select.ItemText className="truncate font-medium">{cat}</Select.ItemText>
                          <span className="flex shrink-0 items-center gap-1.5">
                            <span className="text-[11px] text-slate-400 tabular-nums">{cnt}</span>
                            <Select.ItemIndicator>
                              <Check size={13} className="text-blue-600" aria-hidden="true" />
                            </Select.ItemIndicator>
                          </span>
                        </Select.Item>
                      ))}
                    </Select.Popup>
                  </Select.Positioner>
                </Select.Portal>
              </Select.Root>
            )}
            {showBadgeFilter && (
              <Select.Root
                value={badgeFilter}
                onValueChange={(val) => {
                  if (typeof val === 'string') setBadgeFilter(val);
                }}
              >
                <Select.Trigger
                  aria-label="按状态徽章筛选"
                  className="inline-flex h-7 max-w-[160px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 text-[12px] text-slate-700 transition-colors duration-150 hover:border-blue-300 hover:bg-blue-50/40 cursor-pointer"
                >
                  <Tag size={12} className="shrink-0 text-slate-400" aria-hidden="true" />
                  <span className="truncate font-medium">
                    {badgeFilter === '__ALL__' ? '全部状态' : badgeFilter}
                  </span>
                  <CaretDown size={11} className="shrink-0 text-slate-400" aria-hidden="true" />
                </Select.Trigger>
                <Select.Portal>
                  <Select.Positioner sideOffset={6} align="end" className="z-50">
                    <Select.Popup className="max-h-[280px] w-[190px] overflow-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                      <Select.Item
                        value="__ALL__"
                        className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                      >
                        <Select.ItemText className="font-medium">全部状态</Select.ItemText>
                        <span className="flex items-center gap-1.5">
                          <span className="text-[11px] text-slate-400 tabular-nums">{activeTotal}</span>
                          <Select.ItemIndicator>
                            <Check size={13} className="text-blue-600" aria-hidden="true" />
                          </Select.ItemIndicator>
                        </span>
                      </Select.Item>
                      {badgeCounts.map(([bName, cnt]) => {
                        const st = badgeStyle(bName, ir);
                        return (
                          <Select.Item
                            key={bName}
                            value={bName}
                            className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                          >
                            <Select.ItemText className="inline-flex items-center gap-1.5 truncate font-medium">
                              <span
                                className="inline-block h-2 w-2 rounded-full"
                                style={{ backgroundColor: st.dot }}
                                aria-hidden="true"
                              />
                              {bName}
                            </Select.ItemText>
                            <span className="flex shrink-0 items-center gap-1.5">
                              <span className="text-[11px] text-slate-400 tabular-nums">{cnt}</span>
                              <Select.ItemIndicator>
                                <Check size={13} className="text-blue-600" aria-hidden="true" />
                              </Select.ItemIndicator>
                            </span>
                          </Select.Item>
                        );
                      })}
                    </Select.Popup>
                  </Select.Positioner>
                </Select.Portal>
              </Select.Root>
            )}
            {showSearch && (
              <div className="relative">
                <MagnifyingGlass
                  size={13}
                  className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('table.searchPlaceholder')}
                  aria-label={t('table.searchAria')}
                  className="h-7 w-[180px] rounded-lg border border-slate-200 bg-slate-50/70 pl-7 pr-6 text-[12px] text-slate-800 placeholder:text-slate-400 transition-colors duration-150 focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/15 outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label={t('table.clearSearchAria')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            {hasFilter && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setCategory('__ALL__');
                  setBadgeFilter('__ALL__');
                  onClearRefFilter();
                }}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
              >
                {t('common.reset')}
              </button>
            )}
          </div>
        )}
        </div>
      )}
      {activeRefFilter && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200/80 bg-indigo-50/75 px-4 py-1.5 text-[12px] text-indigo-900">
          <div className="flex min-w-0 items-center gap-1.5">
            <Funnel size={13} weight="fill" className="shrink-0 text-indigo-600" aria-hidden="true" />
            <span className="truncate">
              {t('table.linkedFilterBanner', {
                title: activeRefFilter.nodeTitle,
                count: visibleRows.length,
              })}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                onJumpRef({ diagram: activeRefFilter.diagram, element: activeRefFilter.nodeId })
              }
              className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100/70 cursor-pointer"
            >
              <Crosshair size={12} aria-hidden="true" />
              {t('table.locateNode')}
            </button>
            <button
              type="button"
              onClick={onClearRefFilter}
              className="inline-flex items-center gap-0.5 rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
            >
              <X size={11} aria-hidden="true" />
              {t('table.clearFilter')}
            </button>
          </div>
        </div>
      )}
      <div className="flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600 border-b border-slate-200">
            <tr>
              {table.columns.map((col) => (
                <th key={col} className="px-3 py-2 font-semibold whitespace-nowrap">
                  {col}
                </th>
              ))}
              {showActionsColumn && (
                <th className="w-28 px-2 py-2 font-semibold text-right whitespace-nowrap">
                  {t('table.colLinks')}
                </th>
              )}
            </tr>
          </thead>
          <tbody ref={tbodyRef} className="divide-y divide-slate-100">
            {visibleRows.length === 0 ? (
              <tr>
                <td
                  colSpan={table.columns.length + (showActionsColumn ? 1 : 0)}
                  className="px-4 py-10 text-center text-xs text-slate-500"
                >
                  {t('table.noMatchedRows')}
                  {hasFilter && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        setCategory('__ALL__');
                        onClearRefFilter();
                      }}
                      className="ml-2 font-medium text-blue-600 hover:underline cursor-pointer"
                    >
                      {t('table.clearFilters')}
                    </button>
                  )}
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => {
                const active = evalCondition(row.when, decisions);
                const linkedToSelected =
                  selectedGraphNode !== null &&
                  row.refs.some(
                    (rf) =>
                      rf.diagram === selectedGraphNode.diagram &&
                      rf.element === selectedGraphNode.nodeId
                  );
                const rowSelected =
                  selectedTarget?.kind === 'table_row' &&
                  selectedTarget.table === table.id &&
                  selectedTarget.rowId === row.id;
                const cCount = rowComments.get(row.id) ?? 0;
                const rowCopyId = formatElementCopyId('table', table.id, row.id);
                const tableCopyId = formatViewCopyId('table', table.id);
                const rowMenuItems: ArchContextMenuEntry[] = [
                  { kind: 'label', id: 'lbl', text: rowCopyId },
                  ...(onCopyText
                    ? [
                        {
                          kind: 'item' as const,
                          id: 'copy-row-id',
                          label: t('contextMenu.copyRowId'),
                          icon: <Copy size={13} aria-hidden="true" />,
                          onSelect: () => onCopyText(rowCopyId),
                        },
                        {
                          kind: 'item' as const,
                          id: 'copy-table-id',
                          label: t('contextMenu.copyTableId'),
                          icon: <Copy size={13} aria-hidden="true" />,
                          onSelect: () => onCopyText(tableCopyId),
                        },
                        { kind: 'separator' as const, id: 'sep-copy' },
                      ]
                    : []),
                  ...(onInspectTarget
                    ? [
                        {
                          kind: 'item' as const,
                          id: 'inspect',
                          label: t('contextMenu.inspectAndComment'),
                          icon: <Info size={13} aria-hidden="true" />,
                          onSelect: () =>
                            onInspectTarget({ kind: 'table_row', table: table.id, rowId: row.id }),
                        },
                      ]
                    : []),
                  ...(row.refs.length > 0
                    ? [
                        { kind: 'separator' as const, id: 'sep-refs' },
                        ...row.refs.slice(0, 4).map((rf, rIdx) => {
                          const disp = resolveRefDisplay(rf, ir, row.refs, locale);
                          return {
                            kind: 'item' as const,
                            id: `jump-${rIdx}`,
                            label: t('ref.jumpTo', { title: disp.inspectorLabel }),
                            icon: <ArrowSquareOut size={13} aria-hidden="true" />,
                            onSelect: () => onJumpRef(rf),
                          };
                        }),
                      ]
                    : []),
                ];

                return (
                  <ArchContextMenu key={row.id} items={rowMenuItems}>
                    <tr
                      data-row-id={row.id}
                      onClick={() =>
                        onSelectTarget({ kind: 'table_row', table: table.id, rowId: row.id })
                      }
                      onDoubleClick={() =>
                        onInspectTarget?.({ kind: 'table_row', table: table.id, rowId: row.id })
                      }
                      className={[
                        'transition-colors cursor-pointer',
                        active ? 'hover:bg-slate-50' : 'opacity-35 bg-slate-50/50',
                        rowSelected || linkedToSelected
                          ? 'bg-blue-50/80 ring-1 ring-inset ring-blue-300'
                          : '',
                      ].join(' ')}
                    >
                    {row.cells.map((cell, ci) => {
                      const badgeMatch = cell.match(/^\[([^\]]+)\]$/);
                      if (badgeMatch) {
                        const st = badgeStyle(badgeMatch[1], ir);
                        return (
                          <td key={ci} className="px-3 py-2 whitespace-nowrap">
                            <span
                              className="inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium"
                              style={{ backgroundColor: st.bg, color: st.text, borderColor: st.border }}
                            >
                              {badgeMatch[1]}
                            </span>
                          </td>
                        );
                      }
                      const rowPreferredDiagrams = new Set(row.refs.map((r) => r.diagram));
                      const rowCurrentTarget = { diagram: table.id, element: row.id };
                      if (hasInlineMedia(cell)) {
                        const segs = splitTextWithMedia(cell);
                        return (
                          <td key={ci} className="px-3 py-2 text-slate-700 leading-relaxed">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {segs.map((seg, si) =>
                                seg.kind === 'media' ? (
                                  <MediaRefPreview key={si} media={seg.media} compact />
                                ) : (
                                  <span key={si}>
                                    <InlineRefText
                                      text={seg.text}
                                      ir={ir}
                                      decisions={decisions}
                                      onJumpRef={onJumpRef}
                                      preferredDiagrams={rowPreferredDiagrams}
                                      currentTarget={rowCurrentTarget}
                                    />
                                  </span>
                                )
                              )}
                            </div>
                          </td>
                        );
                      }
                      return (
                        <td key={ci} className="px-3 py-2 text-slate-700 leading-relaxed">
                          <InlineRefText
                            text={cell}
                            ir={ir}
                            decisions={decisions}
                            onJumpRef={onJumpRef}
                            preferredDiagrams={rowPreferredDiagrams}
                            currentTarget={rowCurrentTarget}
                          />
                        </td>
                      );
                    })}
                    {showActionsColumn && (
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-0.5">
                          {normalizeCodeAnchors(row.codeRefs, row.code, ir.meta).map((anchor, ci) => (
                            <CodeAnchorInlineChip key={`${anchor.raw}-${ci}`} anchor={anchor} />
                          ))}
                          {row.refs.map((rf, ri) => (
                            <RefLinkChip
                              key={`${rf.diagram}-${rf.element ?? ri}`}
                              refTarget={rf}
                              ir={ir}
                              onJumpRef={onJumpRef}
                              variant="table-action"
                              siblingRefs={row.refs}
                            />
                          ))}
                          {boards.length > 0 && onCreateIssue && (
                            <Tooltip.Root>
                              <Tooltip.Trigger
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  openCreateIssueForRow(row);
                                }}
                                aria-label="从此行转为看板卡片"
                                className="inline-flex h-6 items-center gap-0.5 rounded px-1.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
                              >
                                <Plus size={11} aria-hidden="true" />
                                <span>建单</span>
                              </Tooltip.Trigger>
                              <Tooltip.Portal>
                                <Tooltip.Positioner sideOffset={4} className="z-50">
                                  <Tooltip.Popup className="rounded-md bg-slate-900 px-2 py-1 text-[11px] text-white shadow">
                                    从此行一键创建看板单据（自动关联 @{table.id}#{row.id}）
                                  </Tooltip.Popup>
                                </Tooltip.Positioner>
                              </Tooltip.Portal>
                            </Tooltip.Root>
                          )}
                          {onInspectTarget && (
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                onInspectTarget({ kind: 'table_row', table: table.id, rowId: row.id });
                              }}
                              className={
                                cCount > 0
                                  ? 'inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white shadow-2xs tabular-nums transition-colors hover:bg-rose-700 cursor-pointer'
                                  : 'relative rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer'
                              }
                              aria-label={
                                cCount > 0
                                  ? t('graph.openCommentsAria', { count: cCount })
                                  : t('table.addRowCommentAria')
                              }
                            >
                              <ChatCircleDots
                                size={cCount > 0 ? 11 : 14}
                                weight={cCount > 0 ? 'fill' : 'regular'}
                                aria-hidden="true"
                              />
                              {cCount > 0 && <span>{cCount}</span>}
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                  </ArchContextMenu>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Dialog.Root
        open={issueDraft !== null}
        onOpenChange={(open) => {
          if (!open) setIssueDraft(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-[min(520px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <div className="mb-3 flex items-center justify-between gap-2">
              <Dialog.Title className="text-sm font-semibold text-slate-900">
                从清单行创建看板卡片
              </Dialog.Title>
              <Dialog.Close
                aria-label="关闭弹窗"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X size={14} aria-hidden="true" />
              </Dialog.Close>
            </div>
            {issueDraft && (
              <form onSubmit={(ev) => void handleSubmitRowIssue(ev)} className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">目标看板</span>
                    <Select.Root
                      value={issueDraft.boardId}
                      onValueChange={(val) => {
                        if (typeof val !== 'string') return;
                        const nextBd = boards.find((b) => b.id === val);
                        setIssueDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                boardId: val,
                                column: nextBd?.columns[0]?.id ?? prev.column,
                                priority: nextBd?.priorities[1] ?? nextBd?.priorities[0] ?? prev.priority,
                              }
                            : null
                        );
                      }}
                    >
                      <Select.Trigger className="flex h-8 w-full items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 text-slate-800 cursor-pointer">
                        <span className="truncate">
                          {boards.find((b) => b.id === issueDraft.boardId)?.title ?? issueDraft.boardId}
                        </span>
                        <CaretDown size={12} className="text-slate-400" aria-hidden="true" />
                      </Select.Trigger>
                      <Select.Portal>
                        <Select.Positioner sideOffset={4} className="z-50">
                          <Select.Popup className="w-[220px] rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
                            {boards.map((bd) => (
                              <Select.Item
                                key={bd.id}
                                value={bd.id}
                                className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                              >
                                <Select.ItemText>{bd.title}</Select.ItemText>
                                <Select.ItemIndicator>
                                  <Check size={12} className="text-blue-600" aria-hidden="true" />
                                </Select.ItemIndicator>
                              </Select.Item>
                            ))}
                          </Select.Popup>
                        </Select.Positioner>
                      </Select.Portal>
                    </Select.Root>
                  </label>

                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">优先级</span>
                    <Select.Root
                      value={issueDraft.priority}
                      onValueChange={(val) => {
                        if (typeof val === 'string') {
                          setIssueDraft((prev) => (prev ? { ...prev, priority: val } : null));
                        }
                      }}
                    >
                      <Select.Trigger className="flex h-8 w-full items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 text-slate-800 cursor-pointer">
                        <span>{issueDraft.priority}</span>
                        <CaretDown size={12} className="text-slate-400" aria-hidden="true" />
                      </Select.Trigger>
                      <Select.Portal>
                        <Select.Positioner sideOffset={4} className="z-50">
                          <Select.Popup className="w-[160px] rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
                            {(boards.find((b) => b.id === issueDraft.boardId)?.priorities ?? ['P0', 'P1', 'P2', 'P3']).map(
                              (p) => (
                                <Select.Item
                                  key={p}
                                  value={p}
                                  className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                                >
                                  <Select.ItemText>{p}</Select.ItemText>
                                  <Select.ItemIndicator>
                                    <Check size={12} className="text-blue-600" aria-hidden="true" />
                                  </Select.ItemIndicator>
                                </Select.Item>
                              )
                            )}
                          </Select.Popup>
                        </Select.Positioner>
                      </Select.Portal>
                    </Select.Root>
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="font-medium text-slate-600">标题</span>
                  <input
                    type="text"
                    required
                    value={issueDraft.title}
                    onChange={(ev) =>
                      setIssueDraft((prev) => (prev ? { ...prev, title: ev.target.value } : null))
                    }
                    className="h-8 w-full rounded-lg border border-slate-200 px-2.5 text-slate-800 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 outline-none"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium text-slate-600">说明与核对摘录</span>
                  <textarea
                    rows={4}
                    value={issueDraft.description}
                    onChange={(ev) =>
                      setIssueDraft((prev) => (prev ? { ...prev, description: ev.target.value } : null))
                    }
                    className="w-full rounded-lg border border-slate-200 p-2.5 text-slate-800 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 outline-none"
                  />
                </label>

                <div className="flex items-center justify-between pt-1">
                  <span className="font-mono text-[11px] text-slate-400">
                    自动关联：@{table.id}#{issueDraft.rowId}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIssueDraft(null)}
                      className="h-8 rounded-lg border border-slate-200 px-3 font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      disabled={submittingIssue || !issueDraft.title.trim()}
                      aria-busy={submittingIssue}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                    >
                      {submittingIssue && (
                        <CircleNotch size={13} className="animate-spin" aria-hidden="true" />
                      )}
                      {submittingIssue ? '提交中...' : '创建卡片'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

export function DocView({
  doc,
  ir,
  decisions,
  renderMode,
  comments,
  issues = [],
  selectedTarget,
  inline = false,
  onJumpRef,
  onSelectTarget,
  onInspectTarget,
  onChangeDecision,
  onApplyPreset,
  onToggleRenderMode,
  onCopyText,
}: {
  doc: DocIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  renderMode: string;
  comments: CommentEntry[];
  issues?: IssueEntry[];
  selectedTarget: CommentTarget | null;
  inline?: boolean;
  onJumpRef: (ref: RefTarget) => void;
  onSelectTarget: (t: CommentTarget | null) => void;
  onInspectTarget?: (t: CommentTarget) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onApplyPreset: (preset: PresetDef) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
  onCopyText?: (text: string) => void;
}) {
  const { t } = useI18n();
  const blockComments = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (c.status === 'open' && c.target.kind === 'doc_block' && c.target.doc === doc.id) {
        map.set(c.target.blockId, (map.get(c.target.blockId) ?? 0) + 1);
      }
    }
    return map;
  }, [comments, doc.id]);
  const usedIds = new Set<string>();
  const collectBlockDecisions = (blocks: DocBlockIr[]) => {
    for (const b of blocks) {
      collectExprDecisions(b.when, usedIds);
      if (b.kind === 'chart' && b.chart?.sourceGraph) {
        const g = ir.graphs.find((x) => x.id === b.chart!.sourceGraph);
        if (g) {
          for (const ch of g.choices ?? []) usedIds.add(ch.decision);
          for (const n of g.nodes) collectExprDecisions(n.when, usedIds);
        }
      }
      if (b.children && b.children.length > 0) {
        collectBlockDecisions(b.children);
      }
    }
  };
  collectBlockDecisions(doc.blocks);
  const usedDecisions = ir.decisions.filter((d) => usedIds.has(d.id));

  const renderRichText = (text: string) => {
    const mediaSegs = splitTextWithMedia(text);
    return mediaSegs.map((seg, sIdx) => {
      if (seg.kind === 'media') {
        return <MediaRefPreview key={`m-${sIdx}`} media={seg.media} compact={false} />;
      }
      return (
        <InlineRefText
          key={`t-${sIdx}`}
          text={seg.text}
          ir={ir}
          decisions={decisions}
          onJumpRef={onJumpRef}
        />
      );
    });
  };

  const docScrollRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (selectedTarget?.kind !== 'doc_block' || selectedTarget.doc !== doc.id) return;
    const el = docScrollRef.current?.querySelector(`[data-block-id="${CSS.escape(selectedTarget.blockId)}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [selectedTarget, doc.id]);

  const renderBlock = (b: DocBlockIr): React.ReactNode => {
    const active = evalCondition(b.when, decisions);
    if (!active && renderMode === 'clean') return null;

    if (b.kind === 'row') {
      const children = b.children ?? [];
      if (children.length === 0) return null;
      const renderedChildren = children.map((child) => renderBlock(child)).filter(Boolean);
      if (renderedChildren.length === 0) return null;
      const colsTemplate =
        b.cols && b.cols.trim().length > 0
          ? b.cols.trim()
          : `repeat(${Math.max(1, renderedChildren.length)}, minmax(0, 1fr))`;
      const gapPx = typeof b.gap === 'number' ? b.gap : 12;
      return (
        <div
          key={b.id}
          data-block-id={b.id}
          className={['arch-doc-row', active ? '' : 'opacity-35'].join(' ')}
          style={
            {
              '--doc-row-cols': colsTemplate,
              gap: `${gapPx}px`,
            } as React.CSSProperties
          }
        >
          {renderedChildren}
        </div>
      );
    }

    const isSelected =
      selectedTarget?.kind === 'doc_block' &&
      selectedTarget.doc === doc.id &&
      selectedTarget.blockId === b.id;
    const commentCount = blockComments.get(b.id) ?? 0;

    if (b.kind === 'chart') {
      return (
        <DocChartBlock
          key={b.id}
          docId={doc.id}
          block={b}
          ir={ir}
          decisions={decisions}
          issues={issues}
          active={active}
          selected={isSelected}
          commentCount={commentCount}
          onJumpRef={onJumpRef}
          onSelectTarget={onSelectTarget}
          onInspectTarget={onInspectTarget}
          onChangeDecision={onChangeDecision}
          onApplyPreset={onApplyPreset}
        />
      );
    }

    const style =
      b.kind === 'warn'
        ? { wrap: 'border-amber-200 bg-amber-50/70 text-amber-950', Icon: Warning, iconCls: 'text-amber-600' }
        : b.kind === 'tip'
          ? { wrap: 'border-emerald-200 bg-emerald-50/70 text-emerald-950', Icon: Lightbulb, iconCls: 'text-emerald-600' }
          : { wrap: 'border-blue-200 bg-blue-50/60 text-slate-800', Icon: Info, iconCls: 'text-blue-600' };
    const Icon = style.Icon;
    const docCopyId = formatViewCopyId('doc', doc.id);
    const blockCopyId = formatElementCopyId('doc', doc.id, b.id);
    const blockMenuItems: ArchContextMenuEntry[] = [
      { kind: 'label', id: 'lbl', text: blockCopyId },
      ...(onCopyText
        ? [
            {
              kind: 'item' as const,
              id: 'copy-doc-id',
              label: t('contextMenu.copyDocId'),
              icon: <Copy size={13} aria-hidden="true" />,
              onSelect: () => onCopyText(docCopyId),
            },
            {
              kind: 'item' as const,
              id: 'copy-block-id',
              label: t('contextMenu.copyBlockId'),
              icon: <Copy size={13} aria-hidden="true" />,
              onSelect: () => onCopyText(blockCopyId),
            },
            { kind: 'separator' as const, id: 'sep-copy' },
          ]
        : []),
      ...(onInspectTarget
        ? [
            {
              kind: 'item' as const,
              id: 'inspect',
              label: t('contextMenu.inspectAndComment'),
              icon: <Info size={13} aria-hidden="true" />,
              onSelect: () => onInspectTarget({ kind: 'doc_block', doc: doc.id, blockId: b.id }),
            },
          ]
        : []),
    ];
    return (
      <ArchContextMenu key={b.id} items={blockMenuItems}>
        <div
          data-block-id={b.id}
          onClick={() => onSelectTarget({ kind: 'doc_block', doc: doc.id, blockId: b.id })}
          onDoubleClick={() => onInspectTarget?.({ kind: 'doc_block', doc: doc.id, blockId: b.id })}
          className={[
            'relative rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed transition-colors duration-150 cursor-pointer',
            style.wrap,
            active ? '' : 'opacity-35 border-dashed',
            isSelected ? 'ring-2 ring-blue-600' : '',
          ].join(' ')}
        >
          {commentCount > 0 && onInspectTarget && (
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                onInspectTarget({ kind: 'doc_block', doc: doc.id, blockId: b.id });
              }}
              aria-label={t('graph.openCommentsAria', { count: commentCount })}
              className="absolute -top-2 -right-2 z-20 inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[11px] font-semibold text-white shadow-sm tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
            >
              <ChatCircleDots size={12} weight="fill" aria-hidden="true" />
              {commentCount}
            </button>
          )}
          {b.title && (
            <div className="mb-1 flex items-center gap-1.5 font-semibold">
              <Icon size={14} weight="fill" className={style.iconCls} aria-hidden="true" />
              {b.title}
            </div>
          )}
          <div className="whitespace-pre-line">{renderRichText(b.content)}</div>
        </div>
      </ArchContextMenu>
    );
  };

  const docViewCopyId = formatViewCopyId('doc', doc.id);
  const docCanvasMenuItems: ArchContextMenuEntry[] = onCopyText
    ? [
        { kind: 'label', id: 'lbl', text: docViewCopyId },
        {
          kind: 'item',
          id: 'copy-doc-id',
          label: t('contextMenu.copyDocId'),
          icon: <Copy size={13} aria-hidden="true" />,
          onSelect: () => onCopyText(docViewCopyId),
        },
      ]
    : [];

  return (
    <div className="flex h-full flex-col bg-white">
      <ContextualBranchBar
        decisions={usedDecisions}
        values={decisions}
        renderMode={renderMode}
        comments={comments}
        onChangeDecision={onChangeDecision}
        onToggleRenderMode={onToggleRenderMode}
        onInspectDecision={onInspectTarget ? (id) => onInspectTarget({ kind: 'decision', id }) : undefined}
      />
      <ArchContextMenu items={docCanvasMenuItems}>
        <div ref={docScrollRef} className={`arch-doc-canvas flex-1 overflow-auto space-y-3 ${inline ? 'p-3' : 'p-4'}`}>
          {doc.blocks.map((b) => renderBlock(b))}
        </div>
      </ArchContextMenu>
    </div>
  );
}
