/**
 * 跨图引用跳转按钮组件。
 * 统一封装图谱卡片芯片、表格操作列按钮、时间轴紧凑图标、侧栏检视器芯片与文档内联引用，
 * 均使用 Base UI Tooltip 展示完整中文跳转路径与原始引用锚点。
 */
import React from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import type { RefTarget, WorkspaceIr } from '../types/arch';
import { useI18n } from '../lib/i18n';
import { resolveRefDisplay } from '../lib/refDisplay';

export type RefLinkVariant =
  | 'node-chip'
  | 'table-action'
  | 'timeline-icon'
  | 'inspector'
  | 'inline-doc';

interface RefLinkChipProps {
  refTarget: RefTarget;
  ir: WorkspaceIr;
  onJumpRef: (ref: RefTarget) => void;
  variant: RefLinkVariant;
  /** 同组兄弟引用（用于表格操作列自动消歧义） */
  siblingRefs?: RefTarget[];
  className?: string;
}

export function RefLinkChip({
  refTarget,
  ir,
  onJumpRef,
  variant,
  siblingRefs,
  className,
}: RefLinkChipProps) {
  const { locale } = useI18n();
  const display = resolveRefDisplay(refTarget, ir, siblingRefs, locale);
  const Icon = display.Icon;
  const ariaLabel = display.tooltipDetail
    ? `${display.tooltipTitle}: ${display.tooltipDetail}`
    : display.tooltipTitle;

  const handleClick = (ev: React.MouseEvent<HTMLButtonElement>) => {
    ev.stopPropagation();
    onJumpRef(refTarget);
  };

  let buttonEl: React.ReactElement;

  if (variant === 'timeline-icon') {
    buttonEl = (
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={handleClick}
        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-white/85 text-blue-700 transition-colors hover:bg-white hover:text-blue-800 cursor-pointer ${className ?? ''}`}
      >
        <Icon size={11} aria-hidden="true" />
      </button>
    );
  } else if (variant === 'table-action') {
    buttonEl = (
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={handleClick}
        className={`inline-flex h-6 max-w-[116px] items-center gap-1 rounded px-1.5 text-[11px] font-medium text-blue-600 transition-colors hover:bg-blue-50 hover:text-blue-800 cursor-pointer ${className ?? ''}`}
      >
        <Icon size={13} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{display.tableActionLabel}</span>
      </button>
    );
  } else if (variant === 'inspector') {
    buttonEl = (
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={handleClick}
        className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50/80 px-2.5 py-1 text-left text-[12px] font-medium text-blue-700 transition-colors duration-150 hover:bg-blue-100 cursor-pointer ${className ?? ''}`}
      >
        <Icon size={13} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{display.inspectorLabel}</span>
      </button>
    );
  } else if (variant === 'inline-doc') {
    buttonEl = (
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={handleClick}
        className={`mx-0.5 inline-flex max-w-[240px] items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 align-middle text-[11.5px] font-medium text-blue-700 transition-colors hover:bg-blue-100 cursor-pointer ${className ?? ''}`}
      >
        <Icon size={12} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{display.chipMain}</span>
        {display.chipSuffix && <span className="shrink-0">{display.chipSuffix}</span>}
      </button>
    );
  } else {
    // node-chip: 画布节点卡片与时序图参与者芯片
    buttonEl = (
      <button
        type="button"
        aria-label={ariaLabel}
        onPointerDown={(ev) => ev.stopPropagation()}
        onClick={handleClick}
        className={`nodrag nopan inline-flex max-w-full items-center gap-1 rounded-md border border-blue-200/90 bg-blue-50/90 px-1.5 py-0.5 text-[10.5px] font-medium text-blue-700 transition-colors hover:bg-blue-100 cursor-pointer ${className ?? ''}`}
      >
        <Icon size={11} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{display.chipMain}</span>
        {display.chipSuffix && <span className="shrink-0">{display.chipSuffix}</span>}
      </button>
    );
  }

  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={buttonEl} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50">
          <Tooltip.Popup className="max-w-[320px] rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] leading-snug text-white shadow-md">
            <div className="font-medium text-white">{display.tooltipTitle}</div>
            {display.tooltipDetail && (
              <div className="mt-0.5 text-slate-200">{display.tooltipDetail}</div>
            )}
            <div className="mt-0.5 font-mono text-[10px] text-slate-400">{display.rawRef}</div>
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
