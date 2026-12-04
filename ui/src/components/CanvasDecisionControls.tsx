import React from 'react';
import { Menu } from '@base-ui/react/menu';
import { Select } from '@base-ui/react/select';
import { Switch } from '@base-ui/react/switch';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  CaretDown,
  ChatCircleDots,
  Check,
  Eye,
  EyeSlash,
  LockSimple,
  SlidersHorizontal,
  Sparkle,
} from '@phosphor-icons/react';
import type { CommentEntry, DecisionDef, DecisionValue, PresetDef } from '../types/arch';
import { useI18n } from '../lib/i18n';

export function RenderModeToggle({
  renderMode,
  onToggle,
}: {
  renderMode: string;
  onToggle: (mode: 'ghost' | 'clean') => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={t('controls.renderModeAria')}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="nodrag nopan inline-flex h-7 items-center rounded-lg bg-slate-100 p-0.5 text-[12px] font-medium"
    >
      <button
        type="button"
        onClick={() => onToggle('ghost')}
        aria-pressed={renderMode === 'ghost'}
        className={[
          'inline-flex h-6 items-center gap-1 rounded-md px-2 transition-colors duration-150 cursor-pointer',
          renderMode === 'ghost'
            ? 'bg-white text-slate-900 shadow-2xs'
            : 'text-slate-600 hover:text-slate-900',
        ].join(' ')}
      >
        <Eye size={13} aria-hidden="true" />
        {t('controls.modeGhost')}
      </button>
      <button
        type="button"
        onClick={() => onToggle('clean')}
        aria-pressed={renderMode === 'clean'}
        className={[
          'inline-flex h-6 items-center gap-1 rounded-md px-2 transition-colors duration-150 cursor-pointer',
          renderMode === 'clean'
            ? 'bg-white text-slate-900 shadow-2xs'
            : 'text-slate-600 hover:text-slate-900',
        ].join(' ')}
      >
        <EyeSlash size={13} aria-hidden="true" />
        {t('controls.modeClean')}
      </button>
    </div>
  );
}

export function InlineDecisionControl({
  decision,
  value,
  onChange,
  compact = false,
}: {
  decision: DecisionDef;
  value: DecisionValue | undefined;
  onChange: (id: string, value: DecisionValue) => void;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const isConfirmed = decision.status === 'confirmed';

  // 已定案(confirmed)决策渲染为带锁只读胶囊，禁止交互切换
  if (isConfirmed) {
    const lockedLabel =
      decision.kind === 'bool'
        ? Boolean(value)
          ? t('common.enabled')
          : t('common.disabled')
        : (() => {
            const curStr = typeof value === 'string' ? value : decision.options[0]?.id ?? '';
            return decision.options.find((o) => o.id === curStr)?.label ?? curStr;
          })();
    const triggerEl = (
      <div
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        aria-label={t('controls.lockedAria', { title: decision.title, value: lockedLabel })}
        className={[
          'nodrag nopan inline-flex h-7 items-center gap-1.5 rounded-lg border border-emerald-200/90 bg-emerald-50/80 px-2 text-[12px] text-emerald-900 select-none',
          compact ? 'max-w-[260px]' : 'max-w-[300px]',
        ].join(' ')}
      >
        <LockSimple size={12} weight="fill" className="shrink-0 text-emerald-600" aria-hidden="true" />
        {!compact && <span className="shrink-0 text-emerald-700/90">{decision.title}:</span>}
        <span className="truncate font-semibold">{lockedLabel}</span>
      </div>
    );
    return (
      <Tooltip.Root>
        <Tooltip.Trigger render={triggerEl} />
        <Tooltip.Portal>
          <Tooltip.Positioner sideOffset={6} className="z-50">
            <Tooltip.Popup className="max-w-[260px] rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11.5px] leading-snug text-white shadow-md">
              <div className="font-semibold text-emerald-300">
                {t('controls.lockedHeader')}
                {decision.owner ? ` · ${decision.owner}` : ''}
              </div>
              <div className="mt-0.5 text-slate-200">
                {t('controls.lockedDetail', { title: decision.title, value: lockedLabel })}
              </div>
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
    );
  }

  if (decision.kind === 'bool') {
    const checked = Boolean(value);
    return (
      <div
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className="nodrag nopan inline-flex h-7 items-center gap-2 rounded-lg border border-slate-200 bg-white px-2 text-[12px]"
      >
        <span
          className={[
            'h-1.5 w-1.5 shrink-0 rounded-full',
            isConfirmed ? 'bg-emerald-500' : 'bg-amber-500',
          ].join(' ')}
        />
        <span className="font-medium text-slate-700">{decision.title}</span>
        <Switch.Root
          checked={checked}
          onCheckedChange={(v) => onChange(decision.id, v)}
          aria-label={decision.title}
          className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full bg-slate-300 transition-colors duration-150 data-[checked]:bg-blue-600 cursor-pointer"
        >
          <Switch.Thumb className="block h-3 w-3 translate-x-0.5 rounded-full bg-white shadow-xs transition-transform duration-150 data-[checked]:translate-x-3.5" />
        </Switch.Root>
      </div>
    );
  }

  const curStr = typeof value === 'string' ? value : decision.options[0]?.id ?? '';
  const curOpt = decision.options.find((o) => o.id === curStr);

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="nodrag nopan inline-flex"
    >
      <Select.Root
        value={curStr}
        onValueChange={(val) => {
          if (typeof val === 'string') onChange(decision.id, val);
        }}
      >
        <Select.Trigger
          className={[
            'inline-flex h-7 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2 text-[12px] transition-colors duration-150 hover:border-blue-300 hover:bg-blue-50/40 cursor-pointer',
            compact ? 'max-w-[260px]' : 'max-w-[300px]',
          ].join(' ')}
        >
          <span
            className={[
              'h-1.5 w-1.5 shrink-0 rounded-full',
              isConfirmed ? 'bg-emerald-500' : 'bg-amber-500',
            ].join(' ')}
          />
          {!compact && (
            <span className="shrink-0 text-slate-500">{decision.title}:</span>
          )}
          <span className="truncate font-semibold text-slate-900">
            {curOpt?.label ?? curStr}
          </span>
          <CaretDown size={11} className="shrink-0 text-slate-400" aria-hidden="true" />
        </Select.Trigger>
        <Select.Portal>
          <Select.Positioner sideOffset={6} align="end" className="z-50">
            <Select.Popup className="w-[300px] max-w-[90vw] rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
              <div className="mb-1 border-b border-slate-100 px-2.5 py-1.5 text-[12px] text-slate-500">
                <span className="font-semibold text-slate-800">{decision.title}</span>
                {' · '}
                {isConfirmed ? t('controls.statusConfirmed') : t('controls.statusPending')}
                {decision.owner ? ` (${decision.owner})` : ''}
              </div>
              {decision.options.map((opt) => (
                <Select.Item
                  key={opt.id}
                  value={opt.id}
                  className="flex flex-col rounded-lg px-2.5 py-2 text-[13px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Select.ItemText className="font-medium">{opt.label}</Select.ItemText>
                    <Select.ItemIndicator>
                      <Check size={14} className="shrink-0 text-blue-600" aria-hidden="true" />
                    </Select.ItemIndicator>
                  </div>
                  {opt.note && (
                    <span className="mt-0.5 text-[12px] leading-snug text-slate-500">
                      {opt.note}
                    </span>
                  )}
                </Select.Item>
              ))}
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}

function buildDecisionCommentCounts(comments?: CommentEntry[]): Map<string, number> {
  const map = new Map<string, number>();
  if (!comments) return map;
  for (const c of comments) {
    if (c.status === 'open' && c.target.kind === 'decision') {
      map.set(c.target.id, (map.get(c.target.id) ?? 0) + 1);
    }
  }
  return map;
}

function DecisionCommentButton({
  decision,
  count,
  onInspect,
}: {
  decision: DecisionDef;
  count: number;
  onInspect: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onInspect(decision.id);
      }}
      aria-label={t('controls.commentDecisionAria', { title: decision.title })}
      className={
        count > 0
          ? 'nodrag nopan inline-flex h-6 items-center gap-0.5 rounded-full bg-rose-600 px-1.5 text-[10.5px] font-semibold text-white shadow-2xs tabular-nums transition-colors hover:bg-rose-700 cursor-pointer'
          : 'nodrag nopan inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer'
      }
    >
      <ChatCircleDots size={count > 0 ? 11 : 13} weight={count > 0 ? 'fill' : 'regular'} aria-hidden="true" />
      {count > 0 && <span>{count}</span>}
    </button>
  );
}

/**
 * Floating top-right control bar rendered INSIDE a stateful GraphCanvas.
 * Only shown when the graph actually uses `when` branches.
 */
export function GraphCanvasOverlay({
  decisions,
  values,
  presets,
  activePreset,
  renderMode,
  metrics,
  comments,
  onChangeDecision,
  onApplyPreset,
  onToggleRenderMode,
  onInspectDecision,
}: {
  decisions: DecisionDef[];
  values: Record<string, DecisionValue>;
  presets: PresetDef[];
  activePreset?: string | null;
  renderMode: string;
  metrics: { label: string; value: number }[];
  comments?: CommentEntry[];
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onApplyPreset: (preset: PresetDef) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
  onInspectDecision?: (decisionId: string) => void;
}) {
  const { t } = useI18n();
  if (decisions.length === 0) return null;
  const decisionComments = buildDecisionCommentCounts(comments);

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className="nodrag nopan absolute top-3 right-3 z-20 flex flex-wrap items-center justify-end gap-1.5 rounded-xl border border-slate-200/90 bg-white/95 p-1.5 shadow-sm backdrop-blur-xs"
    >
      {presets.length > 0 && (
        <Menu.Root>
          <Menu.Trigger className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-blue-200/80 bg-blue-50/70 px-2.5 text-[12px] font-medium text-blue-800 transition-colors duration-150 hover:bg-blue-100/70 cursor-pointer">
            <Sparkle size={13} weight="fill" aria-hidden="true" />
            <span>{activePreset ?? t('controls.presetDefault')}</span>
            <CaretDown size={11} aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner sideOffset={6} align="end" className="z-50">
              <Menu.Popup className="w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                <div className="mb-1 border-b border-slate-100 px-2.5 py-1 text-[12px] font-medium text-slate-500">
                  {t('controls.applyPresetTitle')}
                </div>
                {presets.map((p) => (
                  <Menu.Item
                    key={p.name}
                    onClick={() => onApplyPreset(p)}
                    className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                  >
                    <span>{p.name}</span>
                    {activePreset === p.name && (
                      <Check size={14} className="text-blue-600" aria-hidden="true" />
                    )}
                  </Menu.Item>
                ))}
                {metrics.length > 0 && (
                  <div className="mt-1.5 grid grid-cols-3 gap-1 border-t border-slate-100 px-2 pt-2 pb-1">
                    {metrics.slice(0, 3).map((m) => (
                      <div key={m.label}>
                        <div className="truncate text-[11px] text-slate-400">{m.label}</div>
                        <div className="text-[13px] font-semibold text-slate-900 tabular-nums">
                          {m.value}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}

      {/* Quick popover for all decisions referenced by this graph */}
      <Menu.Root>
        <Menu.Trigger className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 cursor-pointer">
          <SlidersHorizontal size={13} aria-hidden="true" />
          <span>{t('controls.branchesCount', { count: decisions.length })}</span>
          <CaretDown size={11} className="text-slate-400" aria-hidden="true" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={6} align="end" className="z-50">
            <Menu.Popup className="w-[310px] max-w-[92vw] rounded-xl border border-slate-200 bg-white p-2.5 shadow-lg space-y-2.5">
              <div className="border-b border-slate-100 pb-1.5 text-[12px] font-semibold text-slate-600">
                {t('controls.graphDecisionsHeader')}
              </div>
              {decisions.map((d) => (
                <div key={d.id} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2 text-[12px] text-slate-600">
                    <span className="truncate font-medium text-slate-800">{d.title}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={
                          d.status === 'confirmed'
                            ? 'inline-flex items-center gap-1 font-medium text-emerald-600'
                            : 'text-slate-400'
                        }
                      >
                        {d.status === 'confirmed' ? (
                          <>
                            <LockSimple size={11} weight="fill" aria-hidden="true" />
                            {t('controls.statusConfirmed')}
                          </>
                        ) : (
                          t('controls.statusPending')
                        )}
                      </span>
                      {onInspectDecision && (
                        <DecisionCommentButton
                          decision={d}
                          count={decisionComments.get(d.id) ?? 0}
                          onInspect={onInspectDecision}
                        />
                      )}
                    </div>
                  </div>
                  <InlineDecisionControl
                    decision={d}
                    value={values[d.id]}
                    onChange={onChangeDecision}
                    compact
                  />
                </div>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>

      <RenderModeToggle renderMode={renderMode} onToggle={onToggleRenderMode} />
    </div>
  );
}

/**
 * Slim inline branch bar rendered INSIDE a Table / Doc / Timeline / ER / Sequence
 * ONLY when that specific document actually references at least one `when` decision.
 */
export function ContextualBranchBar({
  decisions,
  values,
  renderMode,
  comments,
  onChangeDecision,
  onToggleRenderMode,
  onInspectDecision,
}: {
  decisions: DecisionDef[];
  values: Record<string, DecisionValue>;
  renderMode: string;
  comments?: CommentEntry[];
  onChangeDecision: (id: string, value: DecisionValue) => void;
  onToggleRenderMode: (mode: 'ghost' | 'clean') => void;
  onInspectDecision?: (decisionId: string) => void;
}) {
  const { t } = useI18n();
  if (decisions.length === 0) return null;
  const decisionComments = buildDecisionCommentCounts(comments);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/75 px-4 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 inline-flex items-center gap-1 text-[12px] font-medium text-slate-500">
          <SlidersHorizontal size={13} aria-hidden="true" />
          {t('controls.viewDecisionsLabel')}
        </span>
        {decisions.map((d) => (
          <div key={d.id} className="inline-flex items-center gap-0.5">
            <InlineDecisionControl
              decision={d}
              value={values[d.id]}
              onChange={onChangeDecision}
            />
            {onInspectDecision && (
              <DecisionCommentButton
                decision={d}
                count={decisionComments.get(d.id) ?? 0}
                onInspect={onInspectDecision}
              />
            )}
          </div>
        ))}
      </div>
      <RenderModeToggle renderMode={renderMode} onToggle={onToggleRenderMode} />
    </div>
  );
}
