/**
 * 正文内联引用渲染组件。
 * 统一渲染正文中的显式 `@diagram#element` 芯片与自动识别的结构化编号（悬停展示目标摘要卡片，点击跳转定位）。
 */
import React, { useMemo } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { ArrowSquareOut } from '@phosphor-icons/react';
import type { DecisionValue, RefTarget, WorkspaceIr } from '../types/arch';
import { badgeStyle } from '../lib/eval';
import { useI18n } from '../lib/i18n';
import {
  tokenizeInlineRefs,
  type CodeRefEntry,
  type InlineRefContext,
} from '../lib/codeRefIndex';
import { splitTextWithCodeAnchors } from '../lib/codeAnchors';
import { CodeAnchorInlineChip } from './CodeAnchorChip';
import { RefLinkChip } from './RefLinkChip';

function CodeRefInlineLink({
  text,
  entry,
  ir,
  onJumpRef,
}: {
  text: string;
  entry: CodeRefEntry;
  ir: WorkspaceIr;
  onJumpRef: (ref: RefTarget) => void;
}) {
  const { t } = useI18n();
  const badgeSt = entry.badge ? badgeStyle(entry.badge, ir) : null;
  const rawRef = entry.refTarget.element
    ? `@${entry.refTarget.diagram}#${entry.refTarget.element}`
    : `@${entry.refTarget.diagram}`;

  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <span
            role="button"
            tabIndex={0}
            onPointerDown={(ev) => ev.stopPropagation()}
            onClick={(ev) => {
              ev.stopPropagation();
              onJumpRef(entry.refTarget);
            }}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                ev.stopPropagation();
                onJumpRef(entry.refTarget);
              }
            }}
            aria-label={t('ref.codeRefAria', { title: entry.title })}
            className="nodrag nopan inline rounded-[3px] px-0.5 font-medium text-blue-700 underline decoration-blue-400/80 decoration-dashed underline-offset-2 [overflow-wrap:anywhere] transition-colors duration-150 hover:bg-blue-50 hover:text-blue-800 hover:decoration-solid focus-visible:outline-2 focus-visible:outline-blue-500 focus-visible:outline-offset-1 cursor-pointer"
          >
            {text}
          </span>
        }
      />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50">
          <Tooltip.Popup className="max-w-[340px] rounded-xl border border-slate-700/80 bg-slate-900 px-3 py-2 text-[11.5px] leading-snug text-white shadow-lg">
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 font-semibold text-white [overflow-wrap:anywhere]">
                {entry.title}
              </span>
              {entry.badge && badgeSt && (
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none"
                  style={{ backgroundColor: badgeSt.bg, color: badgeSt.text }}
                >
                  {entry.badge}
                </span>
              )}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-400">{entry.sourceTitle}</div>
            {entry.details.length > 0 && (
              <div className="mt-1.5 space-y-1 border-t border-slate-700/80 pt-1.5 text-[11px] text-slate-200">
                {entry.details.map((d, idx) => (
                  <div key={idx} className="line-clamp-2 break-words [overflow-wrap:anywhere]">
                    {d.label ? (
                      <>
                        <span className="font-medium text-slate-400">{d.label}：</span>
                        <span>{d.value}</span>
                      </>
                    ) : (
                      <span>{d.value}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-slate-700/80 pt-1 text-[10px]">
              <span className="truncate font-mono text-slate-400">{rawRef}</span>
              <span className="inline-flex shrink-0 items-center gap-0.5 text-blue-300">
                <ArrowSquareOut size={11} aria-hidden="true" />
                {t('ref.clickToJump')}
              </span>
            </div>
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** 渲染包含内联 `@code(...)`、编号与 `@diagram#element` 引用的正文片段，无命中时退化为纯文本零额外 DOM。 */
export function InlineRefText({
  text,
  ir,
  decisions,
  onJumpRef,
  preferredDiagrams,
  currentTarget,
}: {
  text: string;
  ir: WorkspaceIr;
  decisions?: Record<string, DecisionValue>;
  onJumpRef: (ref: RefTarget) => void;
  preferredDiagrams?: ReadonlySet<string>;
  currentTarget?: { diagram: string; element: string };
}) {
  const codeSegments = useMemo(
    () => splitTextWithCodeAnchors(text, ir.meta),
    [text, ir.meta]
  );

  const rendered = useMemo(() => {
    const ctx: InlineRefContext = { decisions, preferredDiagrams, currentTarget };
    return codeSegments.map((cseg) => {
      if (cseg.kind === 'code') {
        return { kind: 'codeAnchor' as const, anchor: cseg.anchor };
      }
      return {
        kind: 'refTokens' as const,
        tokens: tokenizeInlineRefs(cseg.text, ir, ctx),
      };
    });
  }, [codeSegments, ir, decisions, preferredDiagrams, currentTarget]);

  if (rendered.length === 0) return null;
  if (
    rendered.length === 1 &&
    rendered[0].kind === 'refTokens' &&
    rendered[0].tokens.length === 1 &&
    rendered[0].tokens[0].kind === 'text'
  ) {
    return <>{rendered[0].tokens[0].text}</>;
  }

  return (
    <>
      {rendered.map((part, pIdx) => {
        if (part.kind === 'codeAnchor') {
          return <CodeAnchorInlineChip key={`c-${pIdx}`} anchor={part.anchor} />;
        }
        return (
          <React.Fragment key={`r-${pIdx}`}>
            {part.tokens.map((seg, idx) => {
              if (seg.kind === 'text') {
                return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
              }
              if (seg.kind === 'explicit') {
                return (
                  <RefLinkChip
                    key={idx}
                    refTarget={seg.refTarget}
                    ir={ir}
                    onJumpRef={onJumpRef}
                    variant="inline-doc"
                  />
                );
              }
              return (
                <CodeRefInlineLink
                  key={idx}
                  text={seg.text}
                  entry={seg.entry}
                  ir={ir}
                  onJumpRef={onJumpRef}
                />
              );
            })}
          </React.Fragment>
        );
      })}
    </>
  );
}
