/**
 * 统一代码锚点渲染组件。
 * 支持两种形态：
 * - `inline`：正文、文档块、表格单元格、看板描述中的紧凑行内可点击芯片；
 * - `card`：检视抽屉与看板详情中的结构化锚点卡片（文件名、行号区间、仓库徽章、一键外链与复制）。
 */
import React, { useState } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  ArrowSquareOut,
  Check,
  Copy,
  FileCode,
  GitBranch,
} from '@phosphor-icons/react';
import type { CodeAnchorIr } from '../types/arch';
import { copyText, openExternalUrl } from '../lib/api';
import { formatCodeLineBadge } from '../lib/codeAnchors';
import { useI18n } from '../lib/i18n';

function CodeAnchorTooltipBody({ anchor }: { anchor: CodeAnchorIr }) {
  const { t } = useI18n();
  const lineBadge = formatCodeLineBadge(anchor);
  return (
    <Tooltip.Popup className="max-w-[380px] rounded-xl border border-slate-700/80 bg-slate-900 px-3 py-2 text-[11.5px] leading-snug text-white shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 font-mono font-semibold text-white [overflow-wrap:anywhere]">
          {anchor.label}
        </span>
        {lineBadge && (
          <span className="shrink-0 rounded bg-blue-500/25 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-200">
            {lineBadge}
          </span>
        )}
      </div>
      {anchor.path && anchor.path !== anchor.label && (
        <div className="mt-1 break-all font-mono text-[10.5px] text-slate-300">
          {anchor.path}
        </div>
      )}
      {(anchor.repo || anchor.ref) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 border-t border-slate-700/80 pt-1.5 text-[10.5px] text-slate-300">
          {anchor.repo && (
            <span>
              <span className="text-slate-400">{t('code.repoLabel')}：</span>
              <span className="font-mono text-slate-100">{anchor.repo}</span>
            </span>
          )}
          {anchor.ref && (
            <span className="inline-flex items-center gap-0.5 font-mono text-slate-200">
              <GitBranch size={11} aria-hidden="true" />
              {anchor.ref}
            </span>
          )}
        </div>
      )}
      <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-slate-700/80 pt-1 text-[10px]">
        {anchor.url ? (
          <>
            <span className="truncate font-mono text-slate-400">{anchor.url}</span>
            <span className="inline-flex shrink-0 items-center gap-0.5 text-blue-300">
              <ArrowSquareOut size={11} aria-hidden="true" />
              {t('code.openInGit')}
            </span>
          </>
        ) : (
          <span className="text-slate-400">{t('code.plainHint')}</span>
        )}
      </div>
    </Tooltip.Popup>
  );
}

/** 行内代码锚点胶囊：用于文档正文、表格单元格、图元备注与看板卡片。 */
export function CodeAnchorInlineChip({ anchor }: { anchor: CodeAnchorIr }) {
  const { t } = useI18n();
  const lineBadge = formatCodeLineBadge(anchor);
  const clickable = Boolean(anchor.url);

  const handleOpen = (ev: React.MouseEvent | React.KeyboardEvent) => {
    ev.stopPropagation();
    if (!anchor.url) return;
    ev.preventDefault();
    void openExternalUrl(anchor.url);
  };

  const triggerEl = clickable ? (
    <a
      href={anchor.url!}
      target="_blank"
      rel="noopener noreferrer"
      onPointerDown={(ev) => ev.stopPropagation()}
      onClick={handleOpen}
      aria-label={t('code.openInGitAria', {
        label: lineBadge ? `${anchor.label}:${lineBadge}` : anchor.label,
      })}
      className="nodrag nopan mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md border border-slate-300/90 bg-slate-100/90 px-1.5 py-0.5 align-baseline font-mono text-[11px] leading-tight text-slate-800 no-underline transition-colors duration-150 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-500 focus-visible:outline-offset-1 cursor-pointer"
    >
      <FileCode size={12} className="shrink-0 text-slate-500" aria-hidden="true" />
      {anchor.repo && (
        <span className="shrink-0 rounded bg-white/90 px-1 text-[9.5px] font-medium text-slate-500 ring-1 ring-inset ring-slate-200/90">
          {anchor.repo}
        </span>
      )}
      <span className="truncate font-medium">{anchor.label}</span>
      {lineBadge && (
        <span className="shrink-0 rounded bg-blue-100/90 px-1 text-[10px] font-semibold text-blue-700">
          {lineBadge}
        </span>
      )}
      <ArrowSquareOut size={11} className="shrink-0 text-blue-600/80" aria-hidden="true" />
    </a>
  ) : (
    <span
      onPointerDown={(ev) => ev.stopPropagation()}
      className="nodrag nopan mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md border border-slate-200 bg-slate-100/80 px-1.5 py-0.5 align-baseline font-mono text-[11px] leading-tight text-slate-700"
    >
      <FileCode size={12} className="shrink-0 text-slate-400" aria-hidden="true" />
      <span className="truncate">{anchor.label}</span>
      {lineBadge && (
        <span className="shrink-0 rounded bg-slate-200/80 px-1 text-[10px] font-semibold text-slate-700">
          {lineBadge}
        </span>
      )}
    </span>
  );

  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={triggerEl} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50">
          <CodeAnchorTooltipBody anchor={anchor} />
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** 检视抽屉中的代码锚点列表卡片：支持精确行号高亮、一键跳转仓库与复制定位。 */
export function CodeAnchorList({ anchors }: { anchors: CodeAnchorIr[] }) {
  const { t } = useI18n();
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  if (anchors.length === 0) return null;

  const handleCopy = async (ev: React.MouseEvent, idx: number, anchor: CodeAnchorIr) => {
    ev.stopPropagation();
    ev.preventDefault();
    const copyVal = anchor.url ?? anchor.raw;
    try {
      await copyText(copyVal);
      setCopiedIdx(idx);
      window.setTimeout(() => {
        setCopiedIdx((prev) => (prev === idx ? null : prev));
      }, 1400);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  };

  return (
    <div className="space-y-1.5">
      {anchors.map((anchor, idx) => {
        const lineBadge = formatCodeLineBadge(anchor);
        const clickable = Boolean(anchor.url);
        const showSubPath = Boolean(anchor.path && anchor.path !== anchor.label);
        const isCopied = copiedIdx === idx;

        return (
          <div
            key={`${anchor.raw}-${idx}`}
            className={[
              'group flex items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition-colors duration-150',
              clickable
                ? 'border-slate-200/90 bg-slate-50/90 hover:border-blue-300 hover:bg-blue-50/60'
                : 'border-slate-200/70 bg-slate-100/75',
            ].join(' ')}
          >
            {clickable ? (
              <Tooltip.Root>
                <Tooltip.Trigger
                  render={
                    <a
                      href={anchor.url!}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(ev) => {
                        ev.preventDefault();
                        void openExternalUrl(anchor.url!);
                      }}
                      aria-label={t('code.openInGitAria', {
                        label: lineBadge ? `${anchor.label}:${lineBadge}` : anchor.label,
                      })}
                      className="min-w-0 flex-1 no-underline cursor-pointer"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <FileCode
                          size={13}
                          className="shrink-0 text-blue-600/80"
                          aria-hidden="true"
                        />
                        <span className="truncate font-mono text-[12px] font-semibold text-slate-900 group-hover:text-blue-800">
                          {anchor.label}
                        </span>
                        {lineBadge && (
                          <span className="shrink-0 rounded bg-blue-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-blue-700">
                            {lineBadge}
                          </span>
                        )}
                        {anchor.repo && (
                          <span className="shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-slate-500 ring-1 ring-inset ring-slate-200">
                            {anchor.repo}
                          </span>
                        )}
                      </div>
                      {showSubPath && (
                        <div className="mt-0.5 truncate pl-4.5 font-mono text-[10.5px] text-slate-500">
                          {anchor.path}
                        </div>
                      )}
                    </a>
                  }
                />
                <Tooltip.Portal>
                  <Tooltip.Positioner sideOffset={6} className="z-50">
                    <CodeAnchorTooltipBody anchor={anchor} />
                  </Tooltip.Positioner>
                </Tooltip.Portal>
              </Tooltip.Root>
            ) : (
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <FileCode size={13} className="shrink-0 text-slate-400" aria-hidden="true" />
                  <span className="break-all font-mono text-[12px] text-slate-800">
                    {anchor.label}
                  </span>
                  {lineBadge && (
                    <span className="shrink-0 rounded bg-slate-200/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-slate-700">
                      {lineBadge}
                    </span>
                  )}
                  {anchor.repo && (
                    <span className="shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-amber-700 ring-1 ring-inset ring-amber-200">
                      {anchor.repo}
                    </span>
                  )}
                </div>
                {showSubPath && (
                  <div className="mt-0.5 truncate pl-4.5 font-mono text-[10.5px] text-slate-500">
                    {anchor.path}
                  </div>
                )}
              </div>
            )}

            <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
              <Tooltip.Root>
                <Tooltip.Trigger
                  render={
                    <button
                      type="button"
                      onClick={(ev) => void handleCopy(ev, idx, anchor)}
                      aria-label={isCopied ? t('code.copied') : t('code.copyAnchor')}
                      className="rounded p-1 text-slate-400 transition-colors hover:bg-white hover:text-slate-700 cursor-pointer"
                    >
                      {isCopied ? (
                        <Check size={12} weight="bold" className="text-emerald-600" aria-hidden="true" />
                      ) : (
                        <Copy size={12} aria-hidden="true" />
                      )}
                    </button>
                  }
                />
                <Tooltip.Portal>
                  <Tooltip.Positioner sideOffset={6} className="z-50">
                    <Tooltip.Popup className="rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white shadow-md">
                      {isCopied ? t('code.copied') : t('code.copyAnchor')}
                    </Tooltip.Popup>
                  </Tooltip.Positioner>
                </Tooltip.Portal>
              </Tooltip.Root>

              {clickable && (
                <Tooltip.Root>
                  <Tooltip.Trigger
                    render={
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void openExternalUrl(anchor.url!);
                        }}
                        aria-label={t('code.openInGit')}
                        className="rounded p-1 text-blue-600/80 transition-colors hover:bg-blue-100/80 hover:text-blue-700 cursor-pointer"
                      >
                        <ArrowSquareOut size={13} aria-hidden="true" />
                      </button>
                    }
                  />
                  <Tooltip.Portal>
                    <Tooltip.Positioner sideOffset={6} className="z-50">
                      <Tooltip.Popup className="rounded-lg bg-slate-900 px-2 py-1 text-[11px] font-medium text-white shadow-md">
                        {t('code.openInGit')}
                      </Tooltip.Popup>
                    </Tooltip.Positioner>
                  </Tooltip.Portal>
                </Tooltip.Root>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
