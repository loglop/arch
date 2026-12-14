/**
 * 非 ReactFlow 图表（Sequence / Timeline）通用的轻量容器测量与缩放壳。
 * - 通过 ResizeObserver 实时向子视图提供可用宽度，优先以 100% 原生清晰度弹性排版；
 * - 当图谱超宽或用户需要全局/细节切换时，提供低调的右下角缩放控件（适应宽度 / 100% / ±）；
 * - 保持原生滚轮垂直滚动不冲突，仅在按住 Ctrl/Cmd 滚轮时触发缩放。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { CornersOut, MagnifyingGlassMinus, MagnifyingGlassPlus } from '@phosphor-icons/react';
import { useI18n } from '../lib/i18n';

interface ZoomableCanvasStageProps {
  /** 内容自然宽度（像素或按可用视口宽度动态计算的函数） */
  contentWidth: number | ((availableWidth: number) => number);
  /** 是否处于聊天内联紧凑模式 */
  inline?: boolean;
  /** 外层滚动容器附加类名 */
  className?: string;
  /** 外部滚动 ref（用于选中节点定位滚动） */
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  /** 渲染子内容，接收实时容器可用宽度、最终内容宽度与缩放比例 */
  children: (metrics: { availableWidth: number; contentWidth: number; scale: number }) => React.ReactNode;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 1.6;
const STEP = 0.15;

export function ZoomableCanvasStage({
  contentWidth,
  inline = false,
  className = '',
  scrollRef,
  children,
}: ZoomableCanvasStageProps) {
  const { locale } = useI18n();
  const isZh = locale === 'zh';
  const internalRef = useRef<HTMLDivElement | null>(null);
  const hostRef = scrollRef ?? internalRef;
  const innerMeasureRef = useRef<HTMLDivElement | null>(null);

  const [viewportW, setViewportW] = useState<number>(720);
  const [contentH, setContentH] = useState<number | null>(null);
  const [scale, setScale] = useState<number>(1);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setViewportW(el.clientWidth);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hostRef]);

  const padX = inline ? 24 : 48;
  const availableW = Math.max(320, viewportW - padX);
  const resolvedContentW =
    typeof contentWidth === 'function' ? contentWidth(availableW) : contentWidth;

  useEffect(() => {
    const el = innerMeasureRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      setContentH(el.offsetHeight);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [resolvedContentW, scale]);

  const isOverflowing = resolvedContentW > availableW + 4;
  const fitScale = isOverflowing
    ? Math.max(MIN_SCALE, Math.min(1, Number((availableW / resolvedContentW).toFixed(3))))
    : 1;

  const clampScale = useCallback((next: number) => {
    return Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(next * 100) / 100));
  }, []);

  const handleWheel = useCallback(
    (ev: React.WheelEvent<HTMLDivElement>) => {
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      const delta = ev.deltaY > 0 ? -0.1 : 0.1;
      setScale((prev) => clampScale(prev + delta));
    },
    [clampScale]
  );

  const showControls = isOverflowing || Math.abs(scale - 1) > 0.01;
  const pctLabel = `${Math.round(scale * 100)}%`;

  return (
    <div className="group/stage relative min-h-0 flex-1 overflow-hidden">
      <div
        ref={hostRef}
        onWheel={handleWheel}
        className={`h-full w-full overflow-auto ${inline ? 'p-3' : 'p-6'} ${className}`}
      >
        <div
          className="mx-auto"
          style={{
            width: Math.ceil(resolvedContentW * scale),
            height: contentH !== null ? Math.ceil(contentH * scale) : undefined,
          }}
        >
          <div
            ref={innerMeasureRef}
            style={{
              width: resolvedContentW,
              transform: scale === 1 ? undefined : `scale(${scale})`,
              transformOrigin: 'top left',
            }}
          >
            {children({ availableWidth: availableW, contentWidth: resolvedContentW, scale })}
          </div>
        </div>
      </div>

      {/* 克制悬浮缩放控件：仅在超宽或已缩放时常驻，避免无意义 UI 噪音 */}
      <div
        className={[
          'pointer-events-auto absolute right-3 bottom-3 z-20 inline-flex items-center gap-0.5 rounded-lg border border-slate-200/90 bg-white/95 p-0.5 text-[11px] font-medium text-slate-600 shadow-sm backdrop-blur-xs transition-opacity duration-150',
          showControls ? 'opacity-95' : 'opacity-0 group-hover/stage:opacity-90 focus-within:opacity-100',
        ].join(' ')}
      >
        <Tooltip.Root>
          <Tooltip.Trigger
            type="button"
            aria-label={isZh ? '缩小' : 'Zoom out'}
            onClick={() => setScale((s) => clampScale(s - STEP))}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-600 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <MagnifyingGlassMinus size={13} aria-hidden="true" />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={6} className="z-50">
              <Tooltip.Popup className="rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white shadow-md">
                {isZh ? '缩小' : 'Zoom out'}
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        <button
          type="button"
          onClick={() => setScale(1)}
          aria-label={isZh ? '重置为 100%' : 'Reset to 100%'}
          className="inline-flex h-6 min-w-[40px] items-center justify-center rounded-md px-1.5 tabular-nums text-slate-700 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
        >
          {pctLabel}
        </button>

        <Tooltip.Root>
          <Tooltip.Trigger
            type="button"
            aria-label={isZh ? '放大' : 'Zoom in'}
            onClick={() => setScale((s) => clampScale(s + STEP))}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-600 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <MagnifyingGlassPlus size={13} aria-hidden="true" />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={6} className="z-50">
              <Tooltip.Popup className="rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white shadow-md">
                {isZh ? '放大' : 'Zoom in'}
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        {isOverflowing && (
          <>
            <span className="mx-0.5 h-3.5 w-px bg-slate-200" aria-hidden="true" />
            <Tooltip.Root>
              <Tooltip.Trigger
                type="button"
                aria-label={isZh ? '适应宽度' : 'Fit width'}
                onClick={() => setScale(fitScale)}
                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-slate-700 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
              >
                <CornersOut size={12} aria-hidden="true" />
                <span>{isZh ? '适应' : 'Fit'}</span>
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Positioner sideOffset={6} className="z-50">
                  <Tooltip.Popup className="rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white shadow-md">
                    {isZh ? '缩放至完整适应当前宽度' : 'Fit diagram width'}
                  </Tooltip.Popup>
                </Tooltip.Positioner>
              </Tooltip.Portal>
            </Tooltip.Root>
          </>
        )}
      </div>
    </div>
  );
}
