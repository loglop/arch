import React, { useEffect, useMemo, useRef } from 'react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECElementEvent, ECharts, EChartsCoreOption } from 'echarts/core';
import { ChartBarHorizontal, ChatCircleDots, CursorClick, WarningCircle } from '@phosphor-icons/react';
import type {
  CommentTarget,
  DecisionValue,
  DocBlockIr,
  DocChartSpec,
  GraphIr,
  PresetDef,
  WorkspaceIr,
} from '../types/arch';
import {
  badgeStyle,
  collectExprDecisions,
  enforceConfirmedDecisions,
  evalCondition,
} from '../lib/eval';
import { formatMessage, useI18n, type Locale } from '../lib/i18n';

// 按需注册 ECharts 核心模块，采用 SVG 渲染器以在桌面端 WebView 与高分屏保持锐利清晰。
echarts.use([BarChart, GridComponent, TooltipComponent, SVGRenderer]);

interface ChartSegment {
  badge: string;
  count: number;
  weight: number;
}

interface ChartRow {
  key: string;
  label: string;
  shortLabel: string;
  decisionTitle?: string;
  optionNote?: string | null;
  isCurrent: boolean;
  isBaseline: boolean;
  totalWeight: number;
  totalNodes: number;
  deltaVsBaseline: number | null;
  segments: ChartSegment[];
  activeNodeTitles: string[];
  action:
    | { kind: 'preset'; preset: PresetDef }
    | { kind: 'decision'; decisionId: string; value: DecisionValue }
    | null;
  /** 决策拆解图中用于区分决策分组边界的索引 */
  groupIndex?: number;
}

function decisionValueAsStr(v: DecisionValue | undefined): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return v.join(',');
  return '';
}

function buildDefaultDecisions(ir: WorkspaceIr): Record<string, DecisionValue> {
  const map: Record<string, DecisionValue> = {};
  for (const d of ir.decisions) {
    if (d.defaultValue !== undefined && d.defaultValue !== null) {
      map[d.id] = d.defaultValue;
    } else if (d.kind === 'bool') {
      map[d.id] = false;
    } else if (d.options.length > 0) {
      map[d.id] = d.options[0].id;
    }
  }
  return map;
}

function resolveStackBadges(ir: WorkspaceIr, spec: DocChartSpec): string[] {
  if (spec.stackBy.length > 0) return spec.stackBy;
  return Object.entries(ir.meta.badges)
    .filter(([, def]) => typeof def.weight === 'number')
    .sort((a, b) => (b[1].weight ?? 0) - (a[1].weight ?? 0) || a[0].localeCompare(b[0]))
    .map(([name]) => name);
}

function getBadgeWeight(ir: WorkspaceIr, badge: string): number {
  const w = ir.meta.badges[badge]?.weight;
  return typeof w === 'number' && w > 0 ? w : 0;
}

function truncateLabel(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars - 1).join('')}…`;
}

/** 紧凑化决策标题前缀：优先保留语义词边界，避免把 `No.35 VA` 等英文标识拦腰截断。 */
function compactDecisionTitle(title: string, maxChars = 9): string {
  const cleaned = title.replace(/\s*\([^)]*\)/g, '').trim();
  if (Array.from(cleaned).length <= maxChars) return cleaned;
  // 若含空格且前段本身足够表意（如 "No.35 VA 历史时间" -> "No.35 VA"），优先截在最后一个不超限的空格处。
  const parts = cleaned.split(/\s+/);
  if (parts.length > 1) {
    let acc = '';
    for (const p of parts) {
      const next = acc ? `${acc} ${p}` : p;
      if (Array.from(next).length <= maxChars) {
        acc = next;
      } else {
        break;
      }
    }
    if (Array.from(acc).length >= 3) return acc;
  }
  return truncateLabel(cleaned, maxChars);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function calcSegments(
  ir: WorkspaceIr,
  graph: GraphIr,
  state: Record<string, DecisionValue>,
  stackBadges: string[],
  onlyDecisionId?: string
): { segments: ChartSegment[]; totalWeight: number; totalNodes: number; activeNodeTitles: string[] } {
  const counts = new Map<string, number>();
  for (const b of stackBadges) counts.set(b, 0);
  const activeNodeTitles: string[] = [];

  for (const node of graph.nodes) {
    if (!evalCondition(node.when, state)) continue;
    if (onlyDecisionId) {
      const mentioned = new Set<string>();
      collectExprDecisions(node.when, mentioned);
      const belongs = node.choice?.decision === onlyDecisionId || mentioned.has(onlyDecisionId);
      if (!belongs) continue;
    }
    let bestBadge: string | null = null;
    let bestWeight = -1;
    for (const b of node.badges) {
      if (!counts.has(b)) continue;
      const w = getBadgeWeight(ir, b);
      if (w > bestWeight) {
        bestWeight = w;
        bestBadge = b;
      }
    }
    if (bestBadge) {
      counts.set(bestBadge, (counts.get(bestBadge) ?? 0) + 1);
      activeNodeTitles.push(`${node.title} [${bestBadge}]`);
    }
  }

  let totalWeight = 0;
  let totalNodes = 0;
  const segments: ChartSegment[] = stackBadges.map((badge) => {
    const count = counts.get(badge) ?? 0;
    const weight = count * getBadgeWeight(ir, badge);
    totalWeight += weight;
    totalNodes += count;
    return { badge, count, weight };
  });

  return { segments, totalWeight, totalNodes, activeNodeTitles };
}

function decisionsEqual(
  a: Record<string, DecisionValue>,
  b: Record<string, DecisionValue>,
  ir: WorkspaceIr
): boolean {
  for (const d of ir.decisions) {
    if (decisionValueAsStr(a[d.id]) !== decisionValueAsStr(b[d.id])) return false;
  }
  return true;
}

function computeChartRows(
  ir: WorkspaceIr,
  graph: GraphIr,
  spec: DocChartSpec,
  decisions: Record<string, DecisionValue>,
  stackBadges: string[],
  locale: Locale
): ChartRow[] {
  if (spec.chartKind === 'preset_compare') {
    const defaults = buildDefaultDecisions(ir);
    let matchedPreset = false;
    let baselineWeight: number | null = null;
    const rows: ChartRow[] = [];

    for (const preset of ir.presets) {
      // 预设对比始终遵守已定案(confirmed)决策的锁定值，确保总工量反映真实定案基线
      const sim: Record<string, DecisionValue> = enforceConfirmedDecisions(ir, {
        ...defaults,
        ...preset.values,
      });
      const isCurrent = decisionsEqual(sim, decisions, ir);
      if (isCurrent) matchedPreset = true;
      const { segments, totalWeight, totalNodes, activeNodeTitles } = calcSegments(
        ir,
        graph,
        sim,
        stackBadges
      );
      const isBaseline = spec.baseline === preset.name;
      if (isBaseline) baselineWeight = totalWeight;
      rows.push({
        key: `preset:${preset.name}`,
        label: preset.name,
        shortLabel: truncateLabel(preset.name, 13),
        isCurrent,
        isBaseline,
        totalWeight,
        totalNodes,
        deltaVsBaseline: null,
        segments,
        activeNodeTitles,
        action: { kind: 'preset', preset },
      });
    }

    if (!matchedPreset) {
      const { segments, totalWeight, totalNodes, activeNodeTitles } = calcSegments(
        ir,
        graph,
        decisions,
        stackBadges
      );
      const customLabel = formatMessage(locale, 'chart.customSelection');
      rows.push({
        key: 'preset:__custom__',
        label: customLabel,
        shortLabel: truncateLabel(customLabel, 15),
        isCurrent: true,
        isBaseline: false,
        totalWeight,
        totalNodes,
        deltaVsBaseline: null,
        segments,
        activeNodeTitles,
        action: null,
      });
    }

    if (baselineWeight !== null) {
      for (const r of rows) {
        r.deltaVsBaseline = r.totalWeight - baselineWeight;
      }
    }
    return rows;
  }

  if (spec.chartKind === 'decision_breakdown') {
    const referenced = new Set<string>();
    for (const ch of graph.choices ?? []) referenced.add(ch.decision);
    for (const n of graph.nodes) collectExprDecisions(n.when, referenced);

    // 逐决策工量拆解跳过已定案(confirmed)决策，仅聚焦剩余待拍板分支
    const targetDecisions = ir.decisions.filter(
      (d) => d.status !== 'confirmed' && (referenced.size === 0 || referenced.has(d.id))
    );
    const rows: ChartRow[] = [];

    targetDecisions.forEach((dec, groupIndex) => {
      const curStr = decisionValueAsStr(decisions[dec.id]);
      const options: { id: string; label: string; value: DecisionValue; note?: string | null }[] =
        dec.kind === 'bool'
          ? [
              { id: 'true', label: formatMessage(locale, 'common.enable'), value: true, note: dec.note },
              { id: 'false', label: formatMessage(locale, 'common.disable'), value: false, note: dec.note },
            ]
          : dec.options.map((o) => ({
              id: o.id,
              label: o.label,
              value: o.id,
              note: o.note,
            }));

      const compactDec = compactDecisionTitle(dec.title, 9);
      for (const opt of options) {
        const sim: Record<string, DecisionValue> = { ...decisions, [dec.id]: opt.value };
        const { segments, totalWeight, totalNodes, activeNodeTitles } = calcSegments(
          ir,
          graph,
          sim,
          stackBadges,
          dec.id
        );
        const compactOpt = truncateLabel(opt.label, 12);
        rows.push({
          key: `dec:${dec.id}:${opt.id}`,
          label: `${dec.title} · ${opt.label}`,
          shortLabel: `${compactDec} · ${compactOpt}`,
          decisionTitle: dec.title,
          optionNote: opt.note,
          isCurrent: curStr === opt.id,
          isBaseline: false,
          totalWeight,
          totalNodes,
          deltaVsBaseline: null,
          segments,
          activeNodeTitles,
          action: { kind: 'decision', decisionId: dec.id, value: opt.value },
          groupIndex,
        });
      }
    });

    return rows;
  }

  return [];
}

function ArchEChart({
  option,
  height,
  onIndexClick,
}: {
  option: EChartsCoreOption;
  height: number;
  onIndexClick?: (rowIndex: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<ECharts | null>(null);
  const clickHandlerRef = useRef(onIndexClick);
  clickHandlerRef.current = onIndexClick;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: 'svg' });
    instanceRef.current = chart;

    const handleClick = (params: ECElementEvent) => {
      if (!clickHandlerRef.current) return;
      if (typeof params.dataIndex === 'number' && params.dataIndex >= 0) {
        clickHandlerRef.current(params.dataIndex);
      }
    };
    chart.on('click', handleClick);

    const ro = new ResizeObserver(() => {
      chart.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.off('click', handleClick);
      chart.dispose();
      instanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = instanceRef.current;
    if (!chart) return;
    chart.setOption(option, { notMerge: true });
    chart.resize();
  }, [option, height]);

  return <div ref={containerRef} style={{ height }} className="w-full" />;
}

export function DocChartBlock({
  docId,
  block,
  ir,
  decisions,
  active,
  selected,
  commentCount = 0,
  onSelectTarget,
  onInspectTarget,
  onChangeDecision,
  onApplyPreset,
}: {
  docId: string;
  block: DocBlockIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  active: boolean;
  selected: boolean;
  commentCount?: number;
  onSelectTarget: (t: CommentTarget | null) => void;
  onInspectTarget: (t: CommentTarget) => void;
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onApplyPreset: (preset: PresetDef) => void;
}) {
  const { locale, t } = useI18n();
  const spec = block.chart;
  const graph = useMemo(
    () => (spec ? ir.graphs.find((g) => g.id === spec.sourceGraph) ?? null : null),
    [ir.graphs, spec]
  );

  const stackBadges = useMemo(
    () => (spec ? resolveStackBadges(ir, spec) : []),
    [ir, spec]
  );

  const rows = useMemo(() => {
    if (!spec || !graph) return [];
    return computeChartRows(ir, graph, spec, decisions, stackBadges, locale);
  }, [ir, graph, spec, decisions, stackBadges, locale]);

  const unit = spec?.unit ?? t('chart.defaultUnit');
  const weightedBadges = useMemo(
    () => stackBadges.filter((b) => getBadgeWeight(ir, b) > 0),
    [ir, stackBadges]
  );

  // ECharts 水平图默认从下往上绘制，此处反转行顺序使第 0 项显示在最上方。
  const displayRows = useMemo(() => [...rows].reverse(), [rows]);

  const chartHeight = useMemo(() => {
    if (spec?.height && spec.height >= 120) return spec.height;
    const perRow = spec?.chartKind === 'decision_breakdown' ? 30 : 40;
    return Math.max(150, displayRows.length * perRow + 24);
  }, [spec?.height, spec?.chartKind, displayRows.length]);

  const option = useMemo<EChartsCoreOption>(() => {
    const maxWeight = Math.max(1, ...displayRows.map((r) => r.totalWeight));
    // 右侧给柱尾汇总文案预留足够空间，防止在窄屏分栏中被裁切。
    const axisMax = Math.ceil(maxWeight * 1.48);

    const series: unknown[] = [];

    // 透明满宽背景点击层：确保 0 分（零开发）行点击空白轨道也能触发分支切换。
    series.push({
      name: '__hit_track__',
      type: 'bar',
      barGap: '-100%',
      barWidth: spec?.chartKind === 'decision_breakdown' ? 16 : 20,
      silent: false,
      z: 1,
      cursor: 'pointer',
      tooltip: { show: false },
      data: displayRows.map((r) => ({
        value: axisMax,
        itemStyle: {
          color: r.isCurrent ? 'rgba(37, 99, 235, 0.08)' : 'rgba(226, 232, 240, 0.45)',
          borderRadius: 5,
          borderColor: r.isCurrent ? 'rgba(59, 130, 246, 0.35)' : 'transparent',
          borderWidth: r.isCurrent ? 1 : 0,
        },
      })),
    });

    const activeSeriesBadges = weightedBadges.length > 0 ? weightedBadges : stackBadges;
    activeSeriesBadges.forEach((badge, sIdx) => {
      const st = badgeStyle(badge, ir);
      series.push({
        name: badge,
        type: 'bar',
        stack: 'effort',
        barWidth: spec?.chartKind === 'decision_breakdown' ? 16 : 20,
        z: 3,
        cursor: 'pointer',
        itemStyle: {
          color: st.dot,
          borderRadius: sIdx === 0 ? [4, 0, 0, 4] : 0,
        },
        emphasis: {
          focus: 'none',
          itemStyle: { opacity: 0.92 },
        },
        data: displayRows.map((r) => {
          const seg = r.segments.find((s) => s.badge === badge);
          const val = seg ? seg.weight : 0;
          return {
            value: val,
            itemStyle: {
              opacity: r.isCurrent ? 1 : 0.78,
            },
          };
        }),
      });
    });

    // 透明零宽尾标签系列：统一把「总分 + 增量/定性提醒」锚定在每根柱条末尾，零重叠。
    series.push({
      name: '__summary_label__',
      type: 'bar',
      stack: 'effort',
      barWidth: spec?.chartKind === 'decision_breakdown' ? 16 : 20,
      z: 4,
      silent: false,
      cursor: 'pointer',
      tooltip: { show: false },
      itemStyle: { color: 'transparent' },
      label: {
        show: true,
        position: 'right',
        distance: 6,
        formatter: (params: { dataIndex: number }) => {
          const r = displayRows[params.dataIndex];
          if (!r) return '';
          if (r.totalWeight === 0) {
            const zeroText = t('chart.zeroDev', { unit });
            return r.isCurrent ? `{zeroCur|${zeroText}}` : `{zero|${zeroText}}`;
          }
          const base = r.isCurrent
            ? `{scoreCur|${r.totalWeight} ${unit}}`
            : `{score|${r.totalWeight} ${unit}}`;
          if (r.isBaseline) return `${base} {base|${t('chart.baselineTag')}}`;
          if (r.deltaVsBaseline !== null && r.deltaVsBaseline > 0) {
            return `${base} {plus|+${r.deltaVsBaseline}}`;
          }
          if (r.deltaVsBaseline !== null && r.deltaVsBaseline < 0) {
            return `${base} {minus|${r.deltaVsBaseline}}`;
          }
          const topBadges = r.segments
            .filter((s) => s.count > 0 && getBadgeWeight(ir, s.badge) > 0)
            .map((s) => `${s.badge}×${s.count}`)
            .join(' ');
          return topBadges ? `${base} {meta|${topBadges}}` : base;
        },
        rich: {
          scoreCur: { color: '#1D4ED8', fontSize: 11, fontWeight: 700 },
          score: { color: '#334155', fontSize: 11, fontWeight: 600 },
          zeroCur: { color: '#047857', fontSize: 11, fontWeight: 700 },
          zero: { color: '#059669', fontSize: 10.5, fontWeight: 500 },
          base: {
            color: '#047857',
            backgroundColor: '#ECFDF5',
            borderColor: '#A7F3D0',
            borderWidth: 1,
            borderRadius: 4,
            padding: [1, 4],
            fontSize: 10,
            fontWeight: 600,
          },
          plus: {
            color: '#B91C1C',
            backgroundColor: '#FEF2F2',
            borderColor: '#FECACA',
            borderWidth: 1,
            borderRadius: 4,
            padding: [1, 4],
            fontSize: 10,
            fontWeight: 600,
          },
          minus: {
            color: '#047857',
            backgroundColor: '#ECFDF5',
            borderRadius: 4,
            padding: [1, 4],
            fontSize: 10,
            fontWeight: 600,
          },
          meta: { color: '#64748B', fontSize: 10.5, fontWeight: 500 },
        },
      },
      data: displayRows.map(() => 0),
    });

    return {
      animationDuration: 260,
      animationEasing: 'cubicOut',
      grid: {
        top: 6,
        bottom: 6,
        left: 8,
        right: 12,
        containLabel: true,
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'none' },
        backgroundColor: '#0F172A',
        borderColor: '#1E293B',
        borderWidth: 1,
        padding: [8, 10],
        textStyle: { color: '#F8FAFC', fontSize: 11.5 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const first = list[0] as { dataIndex?: number } | undefined;
          const idx = first?.dataIndex;
          if (typeof idx !== 'number') return '';
          const r = displayRows[idx];
          if (!r) return '';
          const lines: string[] = [];
          const badgeTag = r.isCurrent
            ? `<span style="color:#60A5FA;font-weight:700;">${escapeHtml(t('chart.tooltipCurrent'))}</span> `
            : '';
          lines.push(
            `<div style="font-weight:600;margin-bottom:4px;">${badgeTag}${escapeHtml(r.label)}</div>`
          );
          if (r.optionNote) {
            lines.push(
              `<div style="color:#CBD5E1;font-size:11px;margin-bottom:6px;max-width:260px;white-space:normal;">${escapeHtml(r.optionNote)}</div>`
            );
          }
          const segHtml = r.segments
            .map((seg) => {
              const st = badgeStyle(seg.badge, ir);
              const itemCountText = t('chart.tooltipItemCount', {
                count: seg.count,
                weight: seg.weight,
                unit,
              });
              return `<div style="display:flex;justify-content:space-between;gap:16px;font-size:11px;line-height:1.6;">
                <span><span style="display:inline-block;width:7px;height:7px;border-radius:2px;background:${st.dot};margin-right:6px;"></span>${escapeHtml(seg.badge)}</span>
                <span style="font-variant-numeric:tabular-nums;">${escapeHtml(itemCountText)}</span>
              </div>`;
            })
            .join('');
          lines.push(segHtml);
          const deltaText = r.isBaseline
            ? t('chart.tooltipBaseline')
            : r.deltaVsBaseline !== null && r.deltaVsBaseline !== 0
              ? t('chart.tooltipDelta', {
                  sign: r.deltaVsBaseline > 0 ? '+' : '',
                  delta: r.deltaVsBaseline,
                  unit,
                })
              : '';
          const totalLine = t('chart.tooltipTotal', {
            weight: r.totalWeight,
            unit,
            delta: deltaText,
          });
          lines.push(
            `<div style="margin-top:5px;padding-top:5px;border-top:1px solid rgba(148,163,184,0.25);font-weight:600;font-size:11px;">${escapeHtml(totalLine)}</div>`
          );
          if (r.action) {
            lines.push(
              `<div style="margin-top:4px;color:#93C5FD;font-size:10.5px;">${escapeHtml(t('chart.tooltipClickToSwitch'))}</div>`
            );
          }
          return lines.join('');
        },
      },
      xAxis: {
        type: 'value',
        min: 0,
        max: axisMax,
        show: false,
      },
      yAxis: {
        type: 'category',
        triggerEvent: true,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: {
          show: spec?.chartKind === 'decision_breakdown',
          lineStyle: { color: '#F1F5F9', type: 'dashed' },
        },
        data: displayRows.map((r) => ({
          value: r.shortLabel,
          textStyle: {
            color: r.isCurrent ? '#1D4ED8' : '#334155',
            fontWeight: r.isCurrent ? 700 : 500,
            fontSize: 11.5,
          },
        })),
        axisLabel: {
          margin: 10,
          formatter: (val: string, idx: number) => {
            const r = displayRows[idx];
            return r?.isCurrent ? `● ${val}` : val;
          },
        },
      },
      series,
    };
  }, [displayRows, ir, spec?.chartKind, stackBadges, t, unit, weightedBadges]);

  const currentRow = useMemo(() => rows.find((r) => r.isCurrent) ?? null, [rows]);

  const handleRowClick = (displayIdx: number) => {
    const row = displayRows[displayIdx];
    if (!row?.action) return;
    if (row.action.kind === 'preset') {
      onApplyPreset(row.action.preset);
    } else if (row.action.kind === 'decision') {
      onChangeDecision(row.action.decisionId, row.action.value);
    }
  };

  if (!spec || !graph) {
    return (
      <div
        data-block-id={block.id}
        className="rounded-xl border border-rose-200 bg-rose-50/70 px-3.5 py-3 text-xs text-rose-800"
      >
        <div className="flex items-center gap-1.5 font-semibold">
          <WarningCircle size={14} weight="fill" aria-hidden="true" />
          {t('chart.invalidConfigTitle', { title: block.title ?? block.id })}
        </div>
        <p className="mt-1 text-[11px] opacity-80">
          {t('chart.invalidConfigDesc', { graph: spec?.sourceGraph ?? '' })}
        </p>
      </div>
    );
  }

  return (
    <div
      data-block-id={block.id}
      onClick={() => onSelectTarget({ kind: 'doc_block', doc: docId, blockId: block.id })}
      onDoubleClick={() => onInspectTarget({ kind: 'doc_block', doc: docId, blockId: block.id })}
      className={[
        'relative flex flex-col rounded-xl border border-slate-200 bg-white shadow-2xs transition-colors duration-150',
        active ? '' : 'opacity-35 border-dashed',
        selected ? 'ring-2 ring-blue-600' : 'hover:border-slate-300',
      ].join(' ')}
    >
      {commentCount > 0 && (
        <button
          type="button"
          onClick={(ev) => {
            ev.stopPropagation();
            onInspectTarget({ kind: 'doc_block', doc: docId, blockId: block.id });
          }}
          aria-label={t('graph.openCommentsAria', { count: commentCount })}
          className="absolute -top-2 -right-2 z-20 inline-flex items-center gap-0.5 rounded-full bg-rose-600 px-1.5 py-0.5 text-[11px] font-semibold text-white shadow-sm tabular-nums transition-transform duration-150 hover:scale-105 cursor-pointer"
        >
          <ChatCircleDots size={12} weight="fill" aria-hidden="true" />
          {commentCount}
        </button>
      )}
      {/* 卡片头部：标题 + 徽章权重图例 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <ChartBarHorizontal
            size={15}
            weight="duotone"
            className="shrink-0 text-blue-600"
            aria-hidden="true"
          />
          <span className="truncate text-xs font-semibold text-slate-900">
            {block.title ?? block.id}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {stackBadges.map((b) => {
            const st = badgeStyle(b, ir);
            const w = getBadgeWeight(ir, b);
            return (
              <span
                key={b}
                className="inline-flex items-center gap-1 text-[10.5px] font-medium text-slate-600 tabular-nums"
              >
                <span
                  className="h-2 w-2 rounded-xs"
                  style={{ backgroundColor: st.dot }}
                  aria-hidden="true"
                />
                {b}
                <span className="text-slate-400">×{w}</span>
              </span>
            );
          })}
        </div>
      </div>

      {/* ECharts SVG 画布 */}
      <div className="flex-1 px-2 py-2">
        {displayRows.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            {t('chart.emptyData')}
          </div>
        ) : (
          <ArchEChart option={option} height={chartHeight} onIndexClick={handleRowClick} />
        )}
      </div>

      {/* 预设对比图底部摘要条：展示当前激活组合的各徽章项数构成，平衡左右卡片重心 */}
      {spec.chartKind === 'preset_compare' && currentRow && (
        <div className="mx-3.5 mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/80 px-2.5 py-1.5 text-[11px]">
          <span className="font-medium text-slate-700">
            {t('chart.currentLabel')}{' '}
            <span className="font-semibold text-blue-700">{currentRow.label}</span>
          </span>
          <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
            {currentRow.segments.map((seg) => {
              const st = badgeStyle(seg.badge, ir);
              return (
                <span
                  key={seg.badge}
                  className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] font-medium"
                  style={{ backgroundColor: st.bg, color: st.text, borderColor: st.border }}
                >
                  {seg.badge} {seg.count}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* 底部轻提示 */}
      <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/60 px-3.5 py-1.5 text-[10.5px] text-slate-500 rounded-b-xl">
        <span className="inline-flex items-center gap-1">
          <CursorClick size={12} aria-hidden="true" />
          {spec.chartKind === 'preset_compare' ? t('chart.hintPreset') : t('chart.hintDecision')}
        </span>
        <span className="font-mono text-[10px] text-slate-400">source: @{graph.id}</span>
      </div>
    </div>
  );
}
