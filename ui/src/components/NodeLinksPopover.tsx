/**
 * 节点卡片统一链接聚合标签与悬停展开浮层。
 * 将节点的正向跨图链接与反向关联表格明细合并为单颗计数胶囊，
 * 通过 Base UI Popover（openOnHover）在鼠标移入时展开可点击列表，保持画布卡片简洁。
 */
import React, { useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { ArrowSquareOut, Funnel, LinkSimple, Table as TableIcon } from '@phosphor-icons/react';
import type { RefTarget, TableRefFilter, WorkspaceIr } from '../types/arch';
import { formatTableRowPreview, type TableBacklinkGroup } from '../lib/backlinks';
import { useI18n } from '../lib/i18n';
import { resolveRefDisplay } from '../lib/refDisplay';

interface NodeLinksPopoverProps {
  graphId: string;
  nodeId: string;
  nodeTitle: string;
  links: RefTarget[];
  backlinks: TableBacklinkGroup[];
  ir: WorkspaceIr;
  onJumpRef: (ref: RefTarget) => void;
  onOpenTableFilter: (filter: TableRefFilter) => void;
}

export function NodeLinksPopover({
  graphId,
  nodeId,
  nodeTitle,
  links,
  backlinks,
  ir,
  onJumpRef,
  onOpenTableFilter,
}: NodeLinksPopoverProps) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);

  const totalGroups = links.length + backlinks.length;
  if (totalGroups === 0) return null;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        openOnHover
        delay={110}
        closeDelay={180}
        render={
          <button
            type="button"
            onPointerDown={(ev) => ev.stopPropagation()}
            onClick={(ev) => ev.stopPropagation()}
            aria-label={t('graph.linksTagAria', { count: totalGroups })}
            className={[
              'nodrag nopan inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium transition-colors duration-150 cursor-pointer',
              open
                ? 'border-blue-300 bg-blue-100 text-blue-800'
                : 'border-blue-200/90 bg-blue-50/90 text-blue-700 hover:bg-blue-100',
            ].join(' ')}
          >
            <LinkSimple size={11} weight="bold" className="shrink-0" aria-hidden="true" />
            <span>{t('graph.linksTag')}</span>
            <span className="shrink-0 rounded bg-blue-100/90 px-1 text-[10px] font-semibold tabular-nums text-blue-800">
              {totalGroups}
            </span>
          </button>
        }
      />
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-50">
          <Popover.Popup
            onPointerDown={(ev) => ev.stopPropagation()}
            onClick={(ev) => ev.stopPropagation()}
            className="nodrag nopan w-[310px] max-w-[92vw] max-h-[380px] overflow-y-auto rounded-xl border border-slate-200 bg-white p-2.5 shadow-lg space-y-2.5"
          >
            {links.length > 0 && (
              <div>
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-slate-500">
                  <span>{t('graph.linksPopoverForward')}</span>
                  <span className="tabular-nums text-slate-400">{links.length}</span>
                </div>
                <div className="space-y-1">
                  {links.map((lk, idx) => {
                    const display = resolveRefDisplay(lk, ir, links, locale);
                    const Icon = display.Icon;
                    return (
                      <button
                        key={`${lk.diagram}-${lk.element ?? idx}`}
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setOpen(false);
                          onJumpRef(lk);
                        }}
                        className="flex w-full items-start gap-2 rounded-lg border border-transparent px-2 py-1.5 text-left transition-colors duration-150 hover:border-blue-200/80 hover:bg-blue-50/70 cursor-pointer"
                      >
                        <Icon
                          size={14}
                          className="mt-0.5 shrink-0 text-blue-600"
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] font-medium text-slate-800">
                            {display.inspectorLabel}
                          </span>
                          {display.tooltipDetail && (
                            <span className="block truncate text-[11px] text-slate-500">
                              {display.tooltipDetail}
                            </span>
                          )}
                          <span className="block truncate font-mono text-[10px] text-slate-400">
                            {display.rawRef}
                          </span>
                        </span>
                        <ArrowSquareOut
                          size={12}
                          className="mt-0.5 shrink-0 text-slate-400"
                          aria-hidden="true"
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {backlinks.length > 0 && (
              <div className={links.length > 0 ? 'border-t border-slate-100 pt-2' : ''}>
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-slate-500">
                  <span>{t('graph.linksPopoverBacklinks')}</span>
                  <span className="tabular-nums text-slate-400">{backlinks.length}</span>
                </div>
                <div className="space-y-1.5">
                  {backlinks.map((bl) => {
                    const previewRows = bl.rows.slice(0, 4);
                    const remain = bl.rows.length - previewRows.length;
                    return (
                      <div
                        key={bl.tableId}
                        className="rounded-lg border border-indigo-200/75 bg-indigo-50/45 p-1.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="flex min-w-0 items-center gap-1 text-[11.5px] font-semibold text-indigo-900">
                            <TableIcon
                              size={12}
                              className="shrink-0 text-indigo-600"
                              aria-hidden="true"
                            />
                            <span className="truncate">{bl.tableTitle}</span>
                            <span className="shrink-0 rounded bg-indigo-100 px-1 text-[10px] font-semibold tabular-nums text-indigo-700">
                              {bl.rows.length}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setOpen(false);
                              onOpenTableFilter({
                                tableId: bl.tableId,
                                diagram: graphId,
                                nodeId,
                                nodeTitle,
                              });
                            }}
                            className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-indigo-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100/70 cursor-pointer"
                          >
                            <Funnel size={10} weight="fill" aria-hidden="true" />
                            <span>{t('inspector.filterInTable')}</span>
                          </button>
                        </div>
                        <div className="mt-1 space-y-0.5">
                          {previewRows.map((row) => (
                            <button
                              key={row.id}
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setOpen(false);
                                onJumpRef({ diagram: bl.tableId, element: row.id });
                              }}
                              className="block w-full truncate rounded px-1.5 py-0.5 text-left text-[11px] text-slate-700 transition-colors hover:bg-white hover:text-blue-700 cursor-pointer"
                            >
                              · {formatTableRowPreview(row)}
                            </button>
                          ))}
                          {remain > 0 && (
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setOpen(false);
                                onOpenTableFilter({
                                  tableId: bl.tableId,
                                  diagram: graphId,
                                  nodeId,
                                  nodeTitle,
                                });
                              }}
                              className="block w-full px-1.5 pt-0.5 text-left text-[10.5px] font-medium text-indigo-600 hover:underline cursor-pointer"
                            >
                              {t('inspector.viewAllBacklinks', { count: bl.rows.length })}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
