/**
 * 左侧纯内容视图大纲侧栏。
 * 按「架构与拓扑图 / 时间轴与模型 / 联动表与文档」三段式展示工作区图表，与导出文档大纲保持一致；
 * 通过 `drilldown` 挂载的子图默认折叠收起在父图下方，点击箭头可按需展开浏览。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowSquareOut,
  Browsers,
  CaretRight,
  Columns,
  Copy,
  Database,
  FileText,
  FlowArrow,
  Graph,
  Kanban,
  Table as TableIcon,
  Timer,
  X,
} from '@phosphor-icons/react';
import type { WorkspaceIr } from '../types/arch';
import { formatViewCopyId } from '../lib/copyId';
import { buildGraphOutlineTree, type GraphOutlineNode } from '../lib/drilldown';
import { useI18n } from '../lib/i18n';
import { ArchContextMenu, type ArchContextMenuEntry } from './ArchContextMenu';
import type { WorkbenchItemKind } from './SplitWorkbench';

interface StudioSidebarProps {
  open: boolean;
  onCloseMobile: () => void;
  ir: WorkspaceIr;
  activeTabId: string | null;
  openTabIds: Set<string>;
  onOpenItem: (kind: WorkbenchItemKind, targetId: string) => void;
  onOpenItemSplitRight?: (kind: WorkbenchItemKind, targetId: string) => void;
  onCopyText?: (text: string) => void;
}

/** 左侧视图大纲组件。 */
export function StudioSidebar({
  open,
  onCloseMobile,
  ir,
  activeTabId,
  openTabIds,
  onOpenItem,
  onOpenItemSplitRight,
  onCopyText,
}: StudioSidebarProps) {
  const { t } = useI18n();
  const graphTree = useMemo(() => buildGraphOutlineTree(ir), [ir]);
  // 子图在大纲上默认全部收起，由用户按需点击展开
  const [expandedGraphIds, setExpandedGraphIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setExpandedGraphIds(new Set());
  }, [ir.meta.title]);

  const toggleExpand = useCallback((graphId: string) => {
    setExpandedGraphIds((prev) => {
      const next = new Set(prev);
      if (next.has(graphId)) next.delete(graphId);
      else next.add(graphId);
      return next;
    });
  }, []);

  if (!open) return null;

  const isOpen = (kind: WorkbenchItemKind, id: string) => openTabIds.has(`${kind}:${id}`);
  const isActive = (kind: WorkbenchItemKind, id: string) => activeTabId === `${kind}:${id}`;

  const buildItemContextMenu = (
    kind: WorkbenchItemKind,
    targetId: string
  ): ArchContextMenuEntry[] => {
    const viewCopyId = formatViewCopyId(kind, targetId);
    return [
      { kind: 'label', id: 'lbl', text: viewCopyId },
      {
        kind: 'item',
        id: 'open-current',
        label: t('contextMenu.openInCurrentPane'),
        icon: <ArrowSquareOut size={13} aria-hidden="true" />,
        onSelect: () => {
          onOpenItem(kind, targetId);
          onCloseMobile();
        },
      },
      ...(onOpenItemSplitRight
        ? [
            {
              kind: 'item' as const,
              id: 'open-split-right',
              label: t('contextMenu.openInRightSplit'),
              icon: <Columns size={13} aria-hidden="true" />,
              onSelect: () => {
                onOpenItemSplitRight(kind, targetId);
                onCloseMobile();
              },
            },
          ]
        : []),
      ...(onCopyText
        ? [
            { kind: 'separator' as const, id: 'sep-copy' },
            {
              kind: 'item' as const,
              id: 'copy-id',
              label: t('contextMenu.copyViewId'),
              icon: <Copy size={13} aria-hidden="true" />,
              onSelect: () => onCopyText(viewCopyId),
            },
          ]
        : []),
    ];
  };

  const renderGraphBranch = (node: GraphOutlineNode, depth: number): React.ReactNode => {
    const g = node.graph;
    const hasChildren = node.children.length > 0;
    const expanded = hasChildren && expandedGraphIds.has(g.id);
    const active = isActive('graph', g.id);
    const opened = isOpen('graph', g.id);

    return (
      <div key={`graph-${g.id}`}>
        <div
          className={[
            'group/row flex items-start rounded-lg transition-colors duration-150',
            active
              ? 'bg-blue-50 text-blue-800'
              : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950',
          ].join(' ')}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => toggleExpand(g.id)}
              aria-expanded={expanded}
              aria-label={
                expanded
                  ? t('sidebar.collapseSubgraphsAria', { title: g.title })
                  : t('sidebar.expandSubgraphsAria', {
                      title: g.title,
                      count: node.descendantCount,
                    })
              }
              className="mt-1 ml-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 transition-colors duration-150 hover:bg-slate-200/70 hover:text-slate-800 cursor-pointer"
            >
              <CaretRight
                size={12}
                weight="bold"
                aria-hidden="true"
                className={[
                  'transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]',
                  expanded ? 'rotate-90 text-slate-600' : '',
                ].join(' ')}
              />
            </button>
          ) : depth === 0 ? (
            <span className="ml-1 w-5 shrink-0" aria-hidden="true" />
          ) : null}

          <ArchContextMenu items={buildItemContextMenu('graph', g.id)}>
            <button
              type="button"
              onClick={() => {
                onOpenItem('graph', g.id);
                onCloseMobile();
              }}
              className={[
                'flex min-w-0 flex-1 items-start justify-between gap-2 py-1.5 pr-2.5 text-left text-[13px] leading-snug cursor-pointer',
                depth > 0 ? 'pl-2' : 'pl-1',
                active ? 'font-semibold' : 'font-medium',
              ].join(' ')}
            >
              <span className="flex min-w-0 items-start gap-2">
                {depth === 0 && (
                  <span
                    className={['mt-0.5 shrink-0', active ? 'text-blue-600' : 'text-slate-400'].join(
                      ' '
                    )}
                  >
                    <Graph size={15} aria-hidden="true" />
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block break-words">{g.title}</span>
                  {node.parentNodeTitle && (
                    <span className="mt-0.5 block truncate text-[11px] font-normal text-slate-400">
                      {t('sidebar.subgraphOf', { node: node.parentNodeTitle })}
                    </span>
                  )}
                </span>
              </span>

              <span className="mt-0.5 flex shrink-0 items-center gap-1.5">
                {hasChildren && (
                  <span className="text-[11px] font-medium tabular-nums text-slate-400">
                    {node.descendantCount}
                  </span>
                )}
                {opened && !active ? (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-slate-300"
                    aria-label={t('sidebar.openedAria')}
                  />
                ) : null}
              </span>
            </button>
          </ArchContextMenu>
        </div>

        {expanded && (
          <div className="mt-0.5 ml-3.5 space-y-0.5 border-l border-slate-200 pl-2">
            {node.children.map((child) => renderGraphBranch(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {/* Mobile backdrop */}
      <div
        onClick={onCloseMobile}
        className="fixed inset-0 top-12 z-30 bg-slate-950/25 md:hidden"
        aria-hidden="true"
      />
      <aside
        aria-label={t('sidebar.title')}
        className="fixed inset-y-0 top-12 left-0 z-40 flex w-[256px] shrink-0 flex-col border-r border-slate-200 bg-white md:static md:inset-auto md:z-auto"
      >
        {/* Pure Outline Header */}
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-slate-200 px-3.5">
          <span className="text-[12px] font-semibold text-slate-600">{t('sidebar.title')}</span>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label={t('sidebar.collapseAria')}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 md:hidden cursor-pointer"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        {/* Vertical Outline Tree */}
        <nav aria-label={t('sidebar.navAria')} className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
          {graphTree.length > 0 && (
            <OutlineGroup title={t('sidebar.groupGraphs')}>
              {graphTree.map((root) => renderGraphBranch(root, 0))}
            </OutlineGroup>
          )}

          {(ir.timelines.length > 0 || ir.ers.length > 0 || ir.sequences.length > 0) && (
            <OutlineGroup title={t('sidebar.groupModels')}>
              {ir.timelines.map((tl) => (
                <OutlineRow
                  key={`timeline-${tl.id}`}
                  active={isActive('timeline', tl.id)}
                  opened={isOpen('timeline', tl.id)}
                  icon={<Timer size={15} aria-hidden="true" />}
                  label={tl.title}
                  contextMenuItems={buildItemContextMenu('timeline', tl.id)}
                  onClick={() => {
                    onOpenItem('timeline', tl.id);
                    onCloseMobile();
                  }}
                />
              ))}
              {ir.ers.map((e) => (
                <OutlineRow
                  key={`er-${e.id}`}
                  active={isActive('er', e.id)}
                  opened={isOpen('er', e.id)}
                  icon={<Database size={15} aria-hidden="true" />}
                  label={e.title}
                  contextMenuItems={buildItemContextMenu('er', e.id)}
                  onClick={() => {
                    onOpenItem('er', e.id);
                    onCloseMobile();
                  }}
                />
              ))}
              {ir.sequences.map((s) => (
                <OutlineRow
                  key={`seq-${s.id}`}
                  active={isActive('sequence', s.id)}
                  opened={isOpen('sequence', s.id)}
                  icon={<FlowArrow size={15} aria-hidden="true" />}
                  label={s.title}
                  contextMenuItems={buildItemContextMenu('sequence', s.id)}
                  onClick={() => {
                    onOpenItem('sequence', s.id);
                    onCloseMobile();
                  }}
                />
              ))}
            </OutlineGroup>
          )}

          {(ir.uis?.length ?? 0) > 0 && (
            <OutlineGroup title={t('sidebar.groupUi')}>
              {(ir.uis ?? []).map((u) => (
                <OutlineRow
                  key={`ui-${u.id}`}
                  active={isActive('ui', u.id)}
                  opened={isOpen('ui', u.id)}
                  icon={<Browsers size={15} aria-hidden="true" />}
                  label={u.title}
                  contextMenuItems={buildItemContextMenu('ui', u.id)}
                  onClick={() => {
                    onOpenItem('ui', u.id);
                    onCloseMobile();
                  }}
                />
              ))}
            </OutlineGroup>
          )}

          {(ir.tables.length > 0 || ir.docs.length > 0 || (ir.boards?.length ?? 0) > 0) && (
            <OutlineGroup title={t('sidebar.groupTablesDocs')}>
              {(ir.boards ?? []).map((bd) => (
                <OutlineRow
                  key={`board-${bd.id}`}
                  active={isActive('board', bd.id)}
                  opened={isOpen('board', bd.id)}
                  icon={<Kanban size={15} aria-hidden="true" />}
                  label={bd.title}
                  contextMenuItems={buildItemContextMenu('board', bd.id)}
                  onClick={() => {
                    onOpenItem('board', bd.id);
                    onCloseMobile();
                  }}
                />
              ))}
              {ir.tables.map((tb) => (
                <OutlineRow
                  key={`table-${tb.id}`}
                  active={isActive('table', tb.id)}
                  opened={isOpen('table', tb.id)}
                  icon={<TableIcon size={15} aria-hidden="true" />}
                  label={tb.title}
                  contextMenuItems={buildItemContextMenu('table', tb.id)}
                  onClick={() => {
                    onOpenItem('table', tb.id);
                    onCloseMobile();
                  }}
                />
              ))}
              {ir.docs.map((doc) => (
                <OutlineRow
                  key={`doc-${doc.id}`}
                  active={isActive('doc', doc.id)}
                  opened={isOpen('doc', doc.id)}
                  icon={<FileText size={15} aria-hidden="true" />}
                  label={doc.title}
                  contextMenuItems={buildItemContextMenu('doc', doc.id)}
                  onClick={() => {
                    onOpenItem('doc', doc.id);
                    onCloseMobile();
                  }}
                />
              ))}
            </OutlineGroup>
          )}
        </nav>
      </aside>
    </>
  );
}

function OutlineGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h2 className="mb-1.5 px-2 text-[12px] font-semibold text-slate-500">{title}</h2>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function OutlineRow({
  active,
  opened,
  icon,
  label,
  contextMenuItems,
  onClick,
}: {
  active: boolean;
  opened: boolean;
  icon: React.ReactNode;
  label: string;
  contextMenuItems: ArchContextMenuEntry[];
  onClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <ArchContextMenu items={contextMenuItems}>
      <button
        type="button"
        onClick={onClick}
        className={[
          'flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] leading-snug transition-colors duration-150 cursor-pointer',
          active
            ? 'bg-blue-50 font-semibold text-blue-800'
            : 'font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-950',
        ].join(' ')}
      >
        <span className="flex min-w-0 items-start gap-2">
          <span className={['mt-0.5 shrink-0', active ? 'text-blue-600' : 'text-slate-400'].join(' ')}>
            {icon}
          </span>
          <span className="break-words">{label}</span>
        </span>
        {opened && !active ? (
          <span
            className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300"
            aria-label={t('sidebar.openedAria')}
          />
        ) : null}
      </button>
    </ArchContextMenu>
  );
}
