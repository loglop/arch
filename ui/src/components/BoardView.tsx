/**
 * 通用交互式看板视图（Bug 追踪 / 任务看板 / 议题流转）。
 * 合并 `.arch` 中的种子条目与 `.arch/issues.json` 动态条目，支持在 UI 中直接录入、
 * 编辑、筛选、跨列拖拽/切换状态、关联架构节点跳转及二次确认删除。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Dialog } from '@base-ui/react/dialog';
import { Select } from '@base-ui/react/select';
import {
  ArrowRight,
  Bug,
  CaretDown,
  Check,
  CheckCircle,
  CircleNotch,
  Kanban,
  LinkSimple,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  Trash,
  X,
} from '@phosphor-icons/react';
import type {
  BoardColumnIr,
  BoardIr,
  DecisionValue,
  IssueEntry,
  RefTarget,
  WorkspaceIr,
} from '../types/arch';
import { evalCondition } from '../lib/eval';
import { normalizeCodeAnchors } from '../lib/codeAnchors';
import { CodeAnchorInlineChip } from './CodeAnchorChip';
import { InlineRefText } from './InlineRefText';

interface BoardViewProps {
  board: BoardIr;
  ir: WorkspaceIr;
  decisions: Record<string, DecisionValue>;
  issues: IssueEntry[];
  inline?: boolean;
  readOnly?: boolean;
  onJumpRef: (ref: RefTarget) => void;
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
  onUpdateIssue?: (
    id: string,
    patch: {
      title?: string;
      column?: string;
      priority?: string;
      tags?: string[];
      description?: string;
      reproSteps?: string | null;
      target?: RefTarget | null;
      resolution?: string | null;
    }
  ) => Promise<void>;
  onDeleteIssue?: (id: string) => Promise<void>;
}

const COL_DOT_STYLES: Record<string, { dot: string; headerBg: string; border: string; badge: string }> = {
  red: { dot: 'bg-rose-500', headerBg: 'bg-rose-50/70', border: 'border-rose-200/80', badge: 'bg-rose-100 text-rose-700' },
  crimson: { dot: 'bg-red-600', headerBg: 'bg-red-50/70', border: 'border-red-200/80', badge: 'bg-red-100 text-red-700' },
  amber: { dot: 'bg-amber-500', headerBg: 'bg-amber-50/70', border: 'border-amber-200/80', badge: 'bg-amber-100 text-amber-800' },
  blue: { dot: 'bg-blue-500', headerBg: 'bg-blue-50/70', border: 'border-blue-200/80', badge: 'bg-blue-100 text-blue-700' },
  cyan: { dot: 'bg-cyan-500', headerBg: 'bg-cyan-50/70', border: 'border-cyan-200/80', badge: 'bg-cyan-100 text-cyan-800' },
  purple: { dot: 'bg-purple-500', headerBg: 'bg-purple-50/70', border: 'border-purple-200/80', badge: 'bg-purple-100 text-purple-700' },
  green: { dot: 'bg-emerald-500', headerBg: 'bg-emerald-50/70', border: 'border-emerald-200/80', badge: 'bg-emerald-100 text-emerald-700' },
  slate: { dot: 'bg-slate-400', headerBg: 'bg-slate-100/70', border: 'border-slate-200', badge: 'bg-slate-200/80 text-slate-700' },
};

function priorityStyle(priority: string): string {
  switch (priority.toUpperCase()) {
    case 'P0':
      return 'bg-rose-100 text-rose-800 border-rose-200';
    case 'P1':
      return 'bg-amber-100 text-amber-800 border-amber-200';
    case 'P2':
      return 'bg-blue-50 text-blue-700 border-blue-200';
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

interface SelectOption {
  value: string;
  label: string;
}

function SimpleSelect({
  value,
  onValueChange,
  options,
  ariaLabel,
  className = '',
}: {
  value: string;
  onValueChange: (val: string) => void;
  options: SelectOption[];
  ariaLabel: string;
  className?: string;
}) {
  const current = options.find((o) => o.value === value);
  return (
    <Select.Root
      value={value}
      onValueChange={(v) => {
        if (typeof v === 'string') onValueChange(v);
      }}
    >
      <Select.Trigger
        aria-label={ariaLabel}
        className={`inline-flex items-center justify-between gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-xs hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-500 cursor-pointer ${className}`}
      >
        <Select.Value>{current?.label ?? value}</Select.Value>
        <Select.Icon>
          <CaretDown size={12} className="text-slate-400" aria-hidden="true" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner sideOffset={4} className="z-70">
          <Select.Popup className="max-h-60 min-w-[140px] overflow-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
            {options.map((opt) => (
              <Select.Item
                key={opt.value}
                value={opt.value}
                className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs text-slate-700 outline-none data-[highlighted]:bg-slate-100 data-[selected]:font-semibold data-[selected]:text-blue-700"
              >
                <Select.ItemText>{opt.label}</Select.ItemText>
                <Select.ItemIndicator>
                  <Check size={12} aria-hidden="true" />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}

/** 随内容自动撑开高度的多行输入框，便于完整展示和编辑较长的描述与修复记录。 */
function AutoResizeTextarea({
  value,
  onChange,
  minHeight = 80,
  maxHeight = 320,
  className = '',
  ...rest
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & {
  value: string;
  minHeight?: number;
  maxHeight?: number;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const resize = () => {
      const el = ref.current;
      if (!el) return;
      el.style.height = 'auto';
      const next = Math.min(maxHeight, Math.max(minHeight, el.scrollHeight + 2));
      el.style.height = `${next}px`;
    };
    resize();
    const raf = window.requestAnimationFrame(resize);
    return () => window.cancelAnimationFrame(raf);
  }, [value, minHeight, maxHeight]);

  return (
    <textarea
      ref={ref}
      value={value}
      onChange={onChange}
      className={`resize-y overflow-y-auto leading-relaxed ${className}`}
      {...rest}
    />
  );
}

/** 合并 DSL 种子条目与侧车动态条目，同 ID 以侧车为准。 */
export function mergeBoardIssues(
  board: BoardIr,
  sidecarIssues: IssueEntry[],
  decisions: Record<string, DecisionValue>
): { items: IssueEntry[]; sidecarIds: Set<string>; seedIds: Set<string> } {
  const byId = new Map<string, IssueEntry>();
  const order: string[] = [];
  const seedIds = new Set<string>();
  const sidecarIds = new Set<string>();

  for (const seed of board.items) {
    if (!evalCondition(seed.when, decisions)) continue;
    seedIds.add(seed.id);
    order.push(seed.id);
    byId.set(seed.id, {
      id: seed.id,
      boardId: board.id,
      title: seed.title,
      column: seed.column,
      priority: seed.priority || 'P2',
      tags: seed.tags ?? [],
      description: seed.description ?? '',
      reproSteps: seed.reproSteps ?? null,
      target: seed.target ?? null,
      author: null,
      createdAt: '',
      updatedAt: '',
      resolution: null,
    });
  }

  for (const entry of sidecarIssues) {
    if (entry.boardId !== board.id) continue;
    sidecarIds.add(entry.id);
    if (!byId.has(entry.id)) {
      order.push(entry.id);
    }
    byId.set(entry.id, entry);
  }

  return {
    items: order.map((id) => byId.get(id)!).filter(Boolean),
    sidecarIds,
    seedIds,
  };
}

export function BoardView({
  board,
  ir,
  decisions,
  issues,
  inline = false,
  readOnly = false,
  onJumpRef,
  onCreateIssue,
  onUpdateIssue,
  onDeleteIssue,
}: BoardViewProps) {
  const [query, setQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('__ALL__');
  const [tagFilter, setTagFilter] = useState('__ALL__');
  const [dragItemId, setDragItemId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create / Edit Dialog state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<IssueEntry | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formColumn, setFormColumn] = useState(board.columns[0]?.id ?? 'open');
  const [formPriority, setFormPriority] = useState(board.priorities[1] ?? board.priorities[0] ?? 'P1');
  const [formTags, setFormTags] = useState<string[]>([]);
  const [formCustomTag, setFormCustomTag] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formSteps, setFormSteps] = useState('');
  const [formTargetKey, setFormTargetKey] = useState('__NONE__');
  const [formResolution, setFormResolution] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);

  const { items: allItems, sidecarIds } = useMemo(
    () => mergeBoardIssues(board, issues, decisions),
    [board, issues, decisions]
  );

  const allTags = useMemo(() => {
    const set = new Set<string>(board.tags ?? []);
    for (const it of allItems) {
      for (const tg of it.tags) set.add(tg);
    }
    return Array.from(set);
  }, [board.tags, allItems]);

  const refOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = [{ value: '__NONE__', label: '不关联特定模块' }];
    for (const g of ir.graphs) {
      opts.push({ value: `${g.id}::`, label: `[图谱] ${g.title}` });
      for (const n of g.nodes) {
        opts.push({ value: `${g.id}::${n.id}`, label: `  ${g.title} / ${n.title}` });
      }
    }
    for (const t of ir.tables) {
      opts.push({ value: `${t.id}::`, label: `[清册] ${t.title}` });
    }
    return opts;
  }, [ir.graphs, ir.tables]);

  const seedCodeMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof normalizeCodeAnchors>>();
    for (const seed of board.items) {
      const anchors = normalizeCodeAnchors(seed.codeRefs, seed.code, ir.meta);
      if (anchors.length > 0) {
        map.set(seed.id, anchors);
      }
    }
    return map;
  }, [board.items, ir.meta]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allItems.filter((it) => {
      if (priorityFilter !== '__ALL__' && it.priority !== priorityFilter) return false;
      if (tagFilter !== '__ALL__' && !it.tags.includes(tagFilter)) return false;
      if (q) {
        const hay = `${it.id} ${it.title} ${it.description} ${it.reproSteps ?? ''} ${it.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allItems, priorityFilter, tagFilter, query]);

  const openCount = useMemo(() => {
    const terminalIds = new Set(board.columns.filter((c) => c.terminal).map((c) => c.id));
    return allItems.filter((it) => !terminalIds.has(it.column)).length;
  }, [allItems, board.columns]);

  const openCreateModal = (initialCol?: string) => {
    setEditingItem(null);
    setFormTitle('');
    setFormColumn(initialCol ?? board.columns[0]?.id ?? 'open');
    setFormPriority(board.priorities[1] ?? board.priorities[0] ?? 'P1');
    setFormTags([]);
    setFormCustomTag('');
    setFormDesc('');
    setFormSteps('');
    setFormTargetKey('__NONE__');
    setFormResolution('');
    setModalOpen(true);
  };

  const openEditModal = (item: IssueEntry) => {
    setEditingItem(item);
    setFormTitle(item.title);
    setFormColumn(item.column);
    setFormPriority(item.priority || 'P2');
    setFormTags([...item.tags]);
    setFormCustomTag('');
    setFormDesc(item.description);
    setFormSteps(item.reproSteps ?? '');
    setFormTargetKey(
      item.target ? `${item.target.diagram}::${item.target.element ?? ''}` : '__NONE__'
    );
    setFormResolution(item.resolution ?? '');
    setModalOpen(true);
  };

  const parseTargetKey = (key: string): RefTarget | null => {
    if (!key || key === '__NONE__') return null;
    const [diagram, element] = key.split('::');
    if (!diagram) return null;
    return { diagram, element: element || null };
  };

  const handleToggleTag = (tag: string) => {
    setFormTags((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]));
  };

  const handleAddCustomTag = () => {
    const trimmed = formCustomTag.trim();
    if (!trimmed) return;
    if (!formTags.includes(trimmed)) {
      setFormTags((prev) => [...prev, trimmed]);
    }
    setFormCustomTag('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim() || submitting) return;
    if (editingItem && !onUpdateIssue) return;
    if (!editingItem && !onCreateIssue) return;
    setSubmitting(true);
    try {
      const target = parseTargetKey(formTargetKey);
      if (editingItem) {
        await onUpdateIssue?.(editingItem.id, {
          title: formTitle.trim(),
          column: formColumn,
          priority: formPriority,
          tags: formTags,
          description: formDesc.trim(),
          reproSteps: formSteps.trim() || null,
          target,
          resolution: formResolution.trim() || null,
        });
      } else {
        await onCreateIssue?.({
          boardId: board.id,
          title: formTitle.trim(),
          column: formColumn,
          priority: formPriority,
          tags: formTags,
          description: formDesc.trim(),
          reproSteps: formSteps.trim() || null,
          target,
        });
      }
      setModalOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleMoveColumn = async (item: IssueEntry, nextColId: string) => {
    if (item.column === nextColId || busyId || !onUpdateIssue) return;
    setBusyId(item.id);
    try {
      await onUpdateIssue(item.id, { column: nextColId });
    } finally {
      setBusyId(null);
    }
  };

  const isReadOnly = readOnly || !onCreateIssue || !onUpdateIssue;

  const handleConfirmDelete = async () => {
    if (!deleteTargetId || submitting || !onDeleteIssue) return;
    setSubmitting(true);
    try {
      await onDeleteIssue(deleteTargetId);
      setDeleteTargetId(null);
      setModalOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const isBugBoard = board.kind === 'bug';
  const priorities = board.priorities.length > 0 ? board.priorities : ['P0', 'P1', 'P2', 'P3'];

  const renderColumn = (col: BoardColumnIr, colIndex: number) => {
    const palette = COL_DOT_STYLES[col.color] ?? COL_DOT_STYLES.slate;
    const colItems = filteredItems.filter((it) => it.column === col.id);
    const nextCol = board.columns[colIndex + 1] ?? null;
    const isDropTarget = dragOverCol === col.id && dragItemId !== null;

    return (
      <div
        key={col.id}
        onDragOver={(e) => {
          if (isReadOnly) return;
          e.preventDefault();
          setDragOverCol(col.id);
        }}
        onDragLeave={() => {
          if (dragOverCol === col.id) setDragOverCol(null);
        }}
        onDrop={(e) => {
          if (isReadOnly) return;
          e.preventDefault();
          setDragOverCol(null);
          const id = e.dataTransfer.getData('text/plain') || dragItemId;
          setDragItemId(null);
          const found = allItems.find((x) => x.id === id);
          if (found && found.column !== col.id) {
            void handleMoveColumn(found, col.id);
          }
        }}
        className={`flex ${inline ? 'min-w-[228px]' : 'min-w-[270px]'} flex-1 flex-col rounded-xl border bg-slate-50/70 transition-colors ${
          isDropTarget ? 'border-blue-400 bg-blue-50/40 ring-2 ring-blue-200/70' : 'border-slate-200'
        }`}
      >
        <div className={`flex items-center justify-between rounded-t-xl border-b px-3 py-2 ${palette.headerBg} ${palette.border}`}>
          <div className="flex items-center gap-2 min-w-0">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${palette.dot}`} aria-hidden="true" />
            <span className="truncate text-xs font-semibold text-slate-800">{col.title}</span>
            <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${palette.badge}`}>
              {colItems.length}
            </span>
          </div>
          {!isReadOnly && (
            <button
              type="button"
              onClick={() => openCreateModal(col.id)}
              aria-label={`在「${col.title}」中新建条目`}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-500 hover:bg-white/80 hover:text-slate-900 cursor-pointer"
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto p-2.5">
          {colItems.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 bg-white/60 px-3 py-5 text-center text-xs text-slate-400">
              {isReadOnly ? '暂无条目' : '暂无条目，可点击右上角 + 录入或拖拽卡片到此列'}
            </div>
          ) : (
            colItems.map((item) => {
              const isMoving = busyId === item.id;
              return (
                <article
                  key={item.id}
                  draggable={!isReadOnly && !isMoving}
                  onDragStart={(e) => {
                    if (isReadOnly) return;
                    setDragItemId(item.id);
                    e.dataTransfer.setData('text/plain', item.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => {
                    setDragItemId(null);
                    setDragOverCol(null);
                  }}
                  className={`group rounded-xl border border-slate-200 bg-white p-3 shadow-2xs transition-colors hover:border-slate-300 ${
                    isMoving ? 'opacity-60' : ''
                  }`}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-mono text-[11px] font-semibold text-slate-500">
                        {item.id}
                      </span>
                      <span className={`rounded border px-1.5 py-0.2 text-[10px] font-semibold ${priorityStyle(item.priority)}`}>
                        {item.priority}
                      </span>
                    </div>
                    {!isReadOnly && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditModal(item)}
                          aria-label={`编辑 ${item.id}`}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                        >
                          <PencilSimple size={13} aria-hidden="true" />
                        </button>
                        {nextCol && (
                          <button
                            type="button"
                            disabled={isMoving}
                            aria-busy={isMoving}
                            onClick={() => void handleMoveColumn(item, nextCol.id)}
                            aria-label={`推进至 ${nextCol.title}`}
                            className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50 cursor-pointer"
                          >
                            {isMoving ? (
                              <CircleNotch size={11} className="animate-spin" aria-hidden="true" />
                            ) : (
                              <ArrowRight size={11} aria-hidden="true" />
                            )}
                            <span>{nextCol.title}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {isReadOnly ? (
                    <div className="text-[13px] font-semibold leading-snug text-slate-900">
                      {item.title}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openEditModal(item)}
                      className="block w-full text-left text-[13px] font-semibold leading-snug text-slate-900 hover:text-blue-700 cursor-pointer"
                    >
                      {item.title}
                    </button>
                  )}

                  {item.description && (
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-600">
                      <InlineRefText
                        text={item.description}
                        ir={ir}
                        decisions={decisions}
                        onJumpRef={onJumpRef}
                      />
                    </p>
                  )}

                  {item.reproSteps && (
                    <div className="mt-1.5 rounded-md bg-slate-50 px-2 py-1 text-[11px] text-slate-600 line-clamp-2">
                      <span className="font-semibold text-slate-700">复现：</span>
                      <InlineRefText
                        text={item.reproSteps}
                        ir={ir}
                        decisions={decisions}
                        onJumpRef={onJumpRef}
                      />
                    </div>
                  )}

                  {item.resolution && (
                    <div className="mt-1.5 flex items-start gap-1 rounded-md bg-emerald-50/80 px-2 py-1 text-[11px] text-emerald-800">
                      <CheckCircle size={13} weight="fill" className="mt-0.5 shrink-0 text-emerald-600" aria-hidden="true" />
                      <span className="line-clamp-2 whitespace-pre-line break-words">
                        <InlineRefText
                          text={item.resolution}
                          ir={ir}
                          decisions={decisions}
                          onJumpRef={onJumpRef}
                        />
                      </span>
                    </div>
                  )}

                  {((seedCodeMap.get(item.id)?.length ?? 0) > 0) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1">
                      {seedCodeMap.get(item.id)!.map((anchor, aIdx) => (
                        <CodeAnchorInlineChip key={`${anchor.raw}-${aIdx}`} anchor={anchor} />
                      ))}
                    </div>
                  )}

                  {(item.tags.length > 0 || item.target) && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {item.tags.map((tg) => (
                        <span
                          key={tg}
                          className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600"
                        >
                          {tg}
                        </span>
                      ))}
                      {item.target && (
                        <button
                          type="button"
                          onClick={() => onJumpRef(item.target!)}
                          className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/70 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 hover:bg-blue-100 cursor-pointer"
                        >
                          <LinkSimple size={11} aria-hidden="true" />
                          <span>
                            @{item.target.diagram}
                            {item.target.element ? `#${item.target.element}` : ''}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col bg-white">
      {/* Toolbar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white ${
          inline ? 'px-3 py-2' : 'px-4 py-3'
        }`}
      >
        <div className="flex items-center gap-2.5">
          {!inline && (
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
              {isBugBoard ? <Bug size={18} aria-hidden="true" /> : <Kanban size={18} aria-hidden="true" />}
            </div>
          )}
          <div>
            <div className="flex items-center gap-2">
              {!inline && <h3 className="text-sm font-semibold text-slate-900">{board.title}</h3>}
              <span className="text-[12px] font-medium text-slate-500 tabular-nums">
                未闭环 {openCount} / 总计 {allItems.length}
              </span>
            </div>
            {!isReadOnly && (
              <p className="text-[11px] text-slate-500">
                支持直接录入、编辑与拖拽切列，实时落盘至 .arch/issues.json（Agent 可经 arch issues 消费）
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <MagnifyingGlass
              size={14}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索编号 / 标题 / 复现..."
              className={`${inline ? 'w-36' : 'w-44'} rounded-lg border border-slate-200 bg-white py-1.5 pr-2.5 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none`}
            />
          </div>

          <SimpleSelect
            value={priorityFilter}
            onValueChange={setPriorityFilter}
            ariaLabel="按优先级筛选"
            options={[
              { value: '__ALL__', label: '全部优先级' },
              ...priorities.map((p) => ({ value: p, label: p })),
            ]}
          />

          {allTags.length > 0 && (
            <SimpleSelect
              value={tagFilter}
              onValueChange={setTagFilter}
              ariaLabel="按标签筛选"
              options={[
                { value: '__ALL__', label: '全部标签' },
                ...allTags.map((t) => ({ value: t, label: t })),
              ]}
            />
          )}

          {!isReadOnly && (
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-blue-500 cursor-pointer"
            >
              <Plus size={14} weight="bold" aria-hidden="true" />
              <span>{isBugBoard ? '录入 Bug' : '新建条目'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Kanban Columns */}
      <div className={`flex flex-1 gap-3 overflow-x-auto ${inline ? 'p-3' : 'p-4'}`}>
        {board.columns.map((col, idx) => renderColumn(col, idx))}
      </div>

      {/* Create / Edit Modal */}
      <Dialog.Root open={modalOpen} onOpenChange={setModalOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[1px]" />
          <Dialog.Popup className="fixed top-1/2 left-1/2 z-60 flex max-h-[88vh] w-[min(640px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <Dialog.Title className="text-sm font-semibold text-slate-900">
                {editingItem
                  ? `编辑 ${editingItem.id}`
                  : isBugBoard
                    ? `录入新 Bug · ${board.title}`
                    : `新建条目 · ${board.title}`}
              </Dialog.Title>
              <Dialog.Close
                aria-label="关闭弹窗"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X size={16} aria-hidden="true" />
              </Dialog.Close>
            </div>

            <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  标题 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder={isBugBoard ? '例如：切换状态后界面数据未及时刷新' : '输入简洁明了的条目主题'}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">状态列</label>
                  <SimpleSelect
                    value={formColumn}
                    onValueChange={setFormColumn}
                    ariaLabel="选择状态列"
                    className="w-full"
                    options={board.columns.map((c) => ({ value: c.id, label: c.title }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">优先级</label>
                  <SimpleSelect
                    value={formPriority}
                    onValueChange={setFormPriority}
                    ariaLabel="选择优先级"
                    className="w-full"
                    options={priorities.map((p) => ({ value: p, label: p }))}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">关联架构图 / 模块（可选）</label>
                <SimpleSelect
                  value={formTargetKey}
                  onValueChange={setFormTargetKey}
                  ariaLabel="关联架构图或节点"
                  className="w-full"
                  options={refOptions}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">标签</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {allTags.map((tg) => {
                    const active = formTags.includes(tg);
                    return (
                      <button
                        key={tg}
                        type="button"
                        onClick={() => handleToggleTag(tg)}
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                          active
                            ? 'border-blue-500 bg-blue-50 text-blue-700'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {tg}
                      </button>
                    );
                  })}
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={formCustomTag}
                    onChange={(e) => setFormCustomTag(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomTag();
                      }
                    }}
                    placeholder="添加自定义标签后回车"
                    className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomTag}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    添加
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">现象与背景说明</label>
                <AutoResizeTextarea
                  rows={3}
                  minHeight={76}
                  maxHeight={220}
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder="描述期望行为、实际表现或上下文信息"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  {isBugBoard ? '复现步骤（方便 Agent 精准定位）' : '验收标准 / 实施步骤'}
                </label>
                <AutoResizeTextarea
                  rows={3}
                  minHeight={76}
                  maxHeight={220}
                  value={formSteps}
                  onChange={(e) => setFormSteps(e.target.value)}
                  placeholder={isBugBoard ? '1. 进入某地图...\n2. 与某 NPC 对话...\n3. 观察现象...' : '列出关键验收条件'}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                />
              </div>

              {editingItem && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">处理结论 / 修复记录</label>
                  <AutoResizeTextarea
                    rows={4}
                    minHeight={112}
                    maxHeight={360}
                    value={formResolution}
                    onChange={(e) => setFormResolution(e.target.value)}
                    placeholder="记录修复方案、提交号、验证结论或回复说明"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              )}
              </div>

              <div className="flex shrink-0 items-center justify-between border-t border-slate-100 bg-white px-5 py-3">
                <div>
                  {editingItem && sidecarIds.has(editingItem.id) && (
                    <button
                      type="button"
                      onClick={() => setDeleteTargetId(editingItem.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                    >
                      <Trash size={13} aria-hidden="true" />
                      <span>删除</span>
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || !formTitle.trim()}
                    aria-busy={submitting}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    {submitting && <CircleNotch size={13} className="animate-spin" aria-hidden="true" />}
                    <span>{editingItem ? '保存修改' : '确认录入'}</span>
                  </button>
                </div>
              </div>
            </form>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Delete Confirmation AlertDialog */}
      <AlertDialog.Root
        open={deleteTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTargetId(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 z-70 bg-slate-950/40" />
          <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-80 w-[min(400px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <AlertDialog.Title className="text-sm font-semibold text-slate-900">
              确认删除条目 {deleteTargetId}？
            </AlertDialog.Title>
            <AlertDialog.Description className="mt-1.5 text-xs leading-relaxed text-slate-600">
              将从当前工作区的 .arch/issues.json 中移除该条目（若为 .arch 种子条目则会恢复默认状态）。
            </AlertDialog.Description>
            <div className="mt-4 flex justify-end gap-2">
              <AlertDialog.Close className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">
                取消
              </AlertDialog.Close>
              <button
                type="button"
                disabled={submitting}
                aria-busy={submitting}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {submitting && <CircleNotch size={12} className="animate-spin" aria-hidden="true" />}
                <span>确认删除</span>
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
