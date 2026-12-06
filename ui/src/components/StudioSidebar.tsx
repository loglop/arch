/**
 * 左侧纯内容视图大纲侧栏。
 * 按「架构与拓扑图 / 时间轴与模型 / 联动表与文档」三段式展示工作区图表，与导出文档大纲保持一致；
 * 分屏布局管理已统一收拢至顶栏「布局」菜单。
 */

import React from 'react';
import {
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
import { useI18n } from '../lib/i18n';
import type { WorkbenchItemKind } from './SplitWorkbench';

interface StudioSidebarProps {
  open: boolean;
  onCloseMobile: () => void;
  ir: WorkspaceIr;
  activeTabId: string | null;
  openTabIds: Set<string>;
  onOpenItem: (kind: WorkbenchItemKind, targetId: string) => void;
}

/** 左侧视图大纲组件。 */
export function StudioSidebar({
  open,
  onCloseMobile,
  ir,
  activeTabId,
  openTabIds,
  onOpenItem,
}: StudioSidebarProps) {
  const { t } = useI18n();
  if (!open) return null;

  const isOpen = (kind: WorkbenchItemKind, id: string) => openTabIds.has(`${kind}:${id}`);
  const isActive = (kind: WorkbenchItemKind, id: string) => activeTabId === `${kind}:${id}`;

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
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 md:hidden cursor-pointer"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        {/* Vertical Outline Tree */}
        <nav aria-label={t('sidebar.navAria')} className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
          {ir.graphs.length > 0 && (
            <OutlineGroup title={t('sidebar.groupGraphs')}>
              {ir.graphs.map((g) => (
                <OutlineRow
                  key={`graph-${g.id}`}
                  active={isActive('graph', g.id)}
                  opened={isOpen('graph', g.id)}
                  icon={<Graph size={15} aria-hidden="true" />}
                  label={g.title}
                  onClick={() => {
                    onOpenItem('graph', g.id);
                    onCloseMobile();
                  }}
                />
              ))}
            </OutlineGroup>
          )}

          {(ir.timelines.length > 0 || ir.ers.length > 0 || ir.sequences.length > 0) && (
            <OutlineGroup title={t('sidebar.groupModels')}>
              {ir.timelines.map((t) => (
                <OutlineRow
                  key={`timeline-${t.id}`}
                  active={isActive('timeline', t.id)}
                  opened={isOpen('timeline', t.id)}
                  icon={<Timer size={15} aria-hidden="true" />}
                  label={t.title}
                  onClick={() => {
                    onOpenItem('timeline', t.id);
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
                  onClick={() => {
                    onOpenItem('sequence', s.id);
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
  onClick,
}: {
  active: boolean;
  opened: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  const { t } = useI18n();
  return (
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
  );
}
