/**
 * Chat 内联轻量单文件 Arch 渲染壳（`ui://arch/inline.html`，`VITE_ARCH_MODE=mcp-inline`）。
 * 直接复用 `ui/` 完整的 7 类画布组件与 ELK/ReactFlow 排版引擎，
 * 去掉工作区 Hub、大纲侧栏、分屏工作台与导出抽屉，以零 RPC 自包含载荷在对话流内即时展开。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  ArrowLeft,
  ArrowsInSimple,
  ArrowsOutSimple,
  CaretDown,
  Check,
  Copy,
  FileCode,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {
  CommentTarget,
  DecisionValue,
  FocusRequest,
  PresetDef,
  RefTarget,
  TableRefFilter,
  WorkspaceBundle,
} from './types/arch';
import { copyText, isMcpInlineMode } from './lib/api';
import { enforceConfirmedDecisions } from './lib/eval';
import { useI18n } from './lib/i18n';
import {
  ensureMcpConnected,
  setMcpActiveWorkspace,
  subscribeMcpRawResult,
  subscribeMcpToolLoading,
} from './lib/mcpRuntime';
import { GraphCanvas } from './components/GraphCanvas';
import { ErCanvas } from './components/ErCanvas';
import { BoardView } from './components/BoardView';
import { UiCanvas } from './components/UiCanvas';
import { DocView, SequenceView, TableView, TimelineView } from './components/RichDiagrams';

type InlineDiagramKind = 'graph' | 'sequence' | 'er' | 'timeline' | 'table' | 'doc' | 'board' | 'ui';

interface InlineDiagramItem {
  kind: InlineDiagramKind;
  id: string;
  title: string;
}

interface InlineToolPayload {
  schemaVersion?: number;
  mode?: string;
  filename?: string;
  source?: string;
  sourceFile?: string | null;
  height?: number;
  initialDiagramKind?: InlineDiagramKind | null;
  initialDiagramId?: string | null;
  warning?: string | null;
  bundle?: WorkspaceBundle;
}

interface DrilldownCrumb {
  kind: InlineDiagramKind;
  id: string;
  title: string;
}

function collectDiagrams(bundle: WorkspaceBundle): InlineDiagramItem[] {
  const { ir } = bundle;
  const items: InlineDiagramItem[] = [];
  for (const g of ir.graphs) items.push({ kind: 'graph', id: g.id, title: g.title });
  for (const s of ir.sequences) items.push({ kind: 'sequence', id: s.id, title: s.title });
  for (const e of ir.ers) items.push({ kind: 'er', id: e.id, title: e.title });
  for (const t of ir.timelines) items.push({ kind: 'timeline', id: t.id, title: t.title });
  for (const tb of ir.tables) items.push({ kind: 'table', id: tb.id, title: tb.title });
  for (const d of ir.docs) items.push({ kind: 'doc', id: d.id, title: d.title });
  for (const b of ir.boards ?? []) items.push({ kind: 'board', id: b.id, title: b.title });
  for (const u of ir.uis ?? []) items.push({ kind: 'ui', id: u.id, title: u.title });
  return items;
}

function CompactIconButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        type="button"
        aria-label={label}
        aria-pressed={active}
        onClick={onClick}
        className={[
          'inline-flex h-7 w-7 items-center justify-center rounded-md border text-slate-600 transition-colors duration-150 cursor-pointer',
          active
            ? 'border-blue-300 bg-blue-50 text-blue-700'
            : 'border-slate-200 bg-white hover:bg-slate-50 hover:text-slate-900',
        ].join(' ')}
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50">
          <Tooltip.Popup className="rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white shadow-md">
            {label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function InlineApp() {
  const { locale } = useI18n();
  const isZh = locale === 'zh';

  const [bundle, setBundle] = useState<WorkspaceBundle | null>(null);
  const [sourceText, setSourceText] = useState<string | null>(null);
  const [filename, setFilename] = useState<string>('inline.arch');
  const [baseHeight, setBaseHeight] = useState<number>(540);
  const [expanded, setExpanded] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [warningMsg, setWarningMsg] = useState<string | null>(null);

  const [activeItem, setActiveItem] = useState<{ kind: InlineDiagramKind; id: string } | null>(
    null
  );
  const [drillStack, setDrillStack] = useState<DrilldownCrumb[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<CommentTarget | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [tableRefFilters, setTableRefFilters] = useState<Record<string, TableRefFilter>>({});
  const [showSource, setShowSource] = useState<boolean>(false);
  const [showDiagnostics, setShowDiagnostics] = useState<boolean>(false);
  const [copiedDsl, setCopiedDsl] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => {
      setToast((cur) => (cur === text ? null : cur));
    }, 2200);
  }, []);

  useEffect(() => {
    const unsubLoading = subscribeMcpToolLoading((isLoading) => {
      if (isLoading) setLoading(true);
    });

    const unsubResult = subscribeMcpRawResult((raw) => {
      const payload = raw as unknown as InlineToolPayload;
      if (!payload || !payload.bundle?.ir) {
        setErrorMsg(
          typeof raw.error === 'string'
            ? raw.error
            : isZh
              ? '未收到可渲染的 ArchDSL 内联载荷'
              : 'No renderable inline ArchDSL payload received'
        );
        setLoading(false);
        return;
      }

      const nextBundle = payload.bundle;
      if (isMcpInlineMode() && nextBundle.ir.workspaceDir && !nextBundle.ir.workspaceDir.startsWith('inline://')) {
        setMcpActiveWorkspace(nextBundle.ir.workspaceDir);
      }

      const items = collectDiagrams(nextBundle);
      const preferred =
        payload.initialDiagramKind &&
        payload.initialDiagramId &&
        items.some((x) => x.kind === payload.initialDiagramKind && x.id === payload.initialDiagramId)
          ? { kind: payload.initialDiagramKind, id: payload.initialDiagramId }
          : items[0]
            ? { kind: items[0].kind, id: items[0].id }
            : null;

      setBundle(nextBundle);
      setSourceText(typeof payload.source === 'string' ? payload.source : null);
      setFilename(payload.filename || 'inline.arch');
      setBaseHeight(
        typeof payload.height === 'number'
          ? Math.max(280, Math.min(780, Math.round(payload.height)))
          : 540
      );
      setWarningMsg(payload.warning ?? null);
      setErrorMsg(null);
      setActiveItem(preferred);
      setDrillStack([]);
      setSelectedTarget(null);
      setFocusRequest(null);
      setShowSource(false);
      // 若没有任何可渲染图谱但存在编译错误，直接展开诊断视图方便定位
      const hasErrors = nextBundle.ir.diagnostics.some((d) => d.severity === 'error');
      setShowDiagnostics(!preferred && hasErrors);
      setLoading(false);
    });

    void ensureMcpConnected().catch((err) => {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setLoading(false);
    });

    return () => {
      unsubLoading();
      unsubResult();
    };
  }, [isZh]);

  const diagrams = useMemo(() => (bundle ? collectDiagrams(bundle) : []), [bundle]);

  const activeDiagram = useMemo(() => {
    if (!bundle) return null;
    if (drillStack.length > 0) {
      const top = drillStack[drillStack.length - 1];
      return { kind: top.kind, id: top.id, title: top.title };
    }
    if (activeItem) {
      const found = diagrams.find((d) => d.kind === activeItem.kind && d.id === activeItem.id);
      if (found) return found;
    }
    return diagrams[0] ?? null;
  }, [bundle, drillStack, activeItem, diagrams]);

  const activeMetrics = useMemo(() => {
    if (!bundle) return [];
    const firstView = bundle.ir.views[0];
    return firstView ? bundle.metrics[firstView.id] ?? [] : [];
  }, [bundle]);

  const selectedGraphNode = useMemo(() => {
    if (!bundle || selectedTarget?.kind !== 'node') return null;
    const g = bundle.ir.graphs.find((x) => x.id === selectedTarget.diagram);
    const n = g?.nodes.find((x) => x.id === selectedTarget.id);
    if (!g || !n) return null;
    return { diagram: g.id, nodeId: n.id, title: n.title };
  }, [bundle, selectedTarget]);

  const handleChangeDecision = useCallback((id: string, val: DecisionValue) => {
    setBundle((prev) => {
      if (!prev) return prev;
      const nextDecisions = enforceConfirmedDecisions(prev.ir, {
        ...prev.state.decisions,
        [id]: val,
      });
      return {
        ...prev,
        state: {
          ...prev.state,
          activePreset: null,
          decisions: nextDecisions,
        },
      };
    });
  }, []);

  const handleApplyPreset = useCallback((preset: PresetDef) => {
    setBundle((prev) => {
      if (!prev) return prev;
      const nextDecisions = enforceConfirmedDecisions(prev.ir, {
        ...prev.state.decisions,
        ...preset.values,
      });
      return {
        ...prev,
        state: {
          ...prev.state,
          activePreset: preset.name,
          decisions: nextDecisions,
        },
      };
    });
  }, []);

  const handleToggleRenderMode = useCallback(() => {
    setBundle((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        state: {
          ...prev.state,
          renderMode: prev.state.renderMode === 'clean' ? 'ghost' : 'clean',
        },
      };
    });
  }, []);

  const handleJumpRef = useCallback(
    (ref: RefTarget) => {
      if (!bundle) return;
      const matched = diagrams.find((d) => d.id === ref.diagram);
      if (!matched) return;
      setDrillStack([]);
      setActiveItem({ kind: matched.kind, id: matched.id });
      if (ref.element) {
        setFocusRequest({
          diagram: matched.id,
          id: ref.element,
          seq: Date.now(),
        });
      }
    },
    [bundle, diagrams]
  );

  const handleDrilldown = useCallback(
    (_fromGraph: string, _fromNode: string, ref: RefTarget) => {
      if (!bundle) return;
      const matched = diagrams.find((d) => d.id === ref.diagram);
      if (!matched) return;
      setDrillStack((prev) => [...prev, matched]);
      if (ref.element) {
        setFocusRequest({
          diagram: matched.id,
          id: ref.element,
          seq: Date.now(),
        });
      }
    },
    [bundle, diagrams]
  );

  const handleOpenTableFilter = useCallback(
    (filter: TableRefFilter) => {
      setTableRefFilters((prev) => ({ ...prev, [filter.tableId]: filter }));
      if (diagrams.some((d) => d.kind === 'table' && d.id === filter.tableId)) {
        setDrillStack([]);
        setActiveItem({ kind: 'table', id: filter.tableId });
      }
    },
    [diagrams]
  );

  const handleCopyDsl = useCallback(async () => {
    if (!sourceText) return;
    try {
      await copyText(sourceText);
      setCopiedDsl(true);
      notify(isZh ? '已复制 ArchDSL 源码' : 'Copied ArchDSL source');
      window.setTimeout(() => setCopiedDsl(false), 1600);
    } catch {
      notify(isZh ? '复制失败' : 'Copy failed');
    }
  }, [isZh, notify, sourceText]);

  const handleCopyWithToast = useCallback(
    (text: string, label?: string) => {
      void copyText(text)
        .then(() => notify(label ?? (isZh ? `已复制 ${text}` : `Copied ${text}`)))
        .catch(() => {});
    },
    [isZh, notify]
  );

  const panelHeight = expanded ? 760 : baseHeight;
  const diagnostics = bundle?.ir.diagnostics ?? [];
  const hasErrors = diagnostics.some((d) => d.severity === 'error');

  if (loading) {
    return (
      <div
        style={{ height: panelHeight }}
        className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-[var(--arch-canvas)] text-[var(--arch-ink)]"
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-3">
          <div className="flex items-center gap-2">
            <div className="h-4 w-10 animate-pulse rounded bg-slate-200" />
            <div className="h-4 w-36 animate-pulse rounded bg-slate-200" />
          </div>
          <div className="flex items-center gap-1.5">
            <div className="h-6 w-6 animate-pulse rounded bg-slate-200" />
            <div className="h-6 w-6 animate-pulse rounded bg-slate-200" />
          </div>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
          <div className="h-24 w-64 animate-pulse rounded-xl border border-slate-200/80 bg-white/80" />
          <div className="flex gap-4">
            <div className="h-16 w-40 animate-pulse rounded-xl border border-slate-200/80 bg-white/70" />
            <div className="h-16 w-40 animate-pulse rounded-xl border border-slate-200/80 bg-white/70" />
          </div>
        </div>
      </div>
    );
  }

  if (errorMsg || !bundle) {
    return (
      <div className="flex flex-col gap-2 rounded-xl border border-rose-200 bg-rose-50/70 p-4 text-[13px] text-rose-900">
        <div className="flex items-center gap-2 font-semibold">
          <WarningCircle size={16} weight="fill" className="text-rose-600" aria-hidden="true" />
          <span>{isZh ? '内联 Arch 图谱加载失败' : 'Failed to render inline Arch diagram'}</span>
        </div>
        <p className="font-mono text-[12px] text-rose-800">{errorMsg ?? 'Empty bundle'}</p>
      </div>
    );
  }

  const { ir, state, comments } = bundle;

  let canvasBody: React.ReactNode = null;
  if (activeDiagram) {
    if (activeDiagram.kind === 'graph') {
      const g = ir.graphs.find((x) => x.id === activeDiagram.id);
      if (g) {
        canvasBody = (
          <GraphCanvas
            key={`graph:${g.id}`}
            graph={g}
            ir={ir}
            decisions={state.decisions}
            presets={ir.presets}
            activePreset={state.activePreset}
            metrics={activeMetrics}
            renderMode={state.renderMode}
            comments={comments.comments}
            showResolved={false}
            selectedTarget={selectedTarget}
            focusRequest={focusRequest}
            inline={true}
            onSelectTarget={setSelectedTarget}
            onJumpRef={handleJumpRef}
            onDrilldown={handleDrilldown}
            onOpenTableFilter={handleOpenTableFilter}
            onChangeDecision={handleChangeDecision}
            onApplyPreset={handleApplyPreset}
            onToggleRenderMode={handleToggleRenderMode}
            onCopyText={handleCopyWithToast}
          />
        );
      }
    } else if (activeDiagram.kind === 'er') {
      const e = ir.ers.find((x) => x.id === activeDiagram.id);
      if (e) {
        canvasBody = (
          <ErCanvas
            key={`er:${e.id}`}
            er={e}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            selectedTarget={selectedTarget}
            focusRequest={focusRequest}
            inline={true}
            onSelectTarget={setSelectedTarget}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
          />
        );
      }
    } else if (activeDiagram.kind === 'sequence') {
      const s = ir.sequences.find((x) => x.id === activeDiagram.id);
      if (s) {
        canvasBody = (
          <SequenceView
            key={`seq:${s.id}`}
            sequence={s}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            selectedTarget={selectedTarget}
            inline={true}
            onJumpRef={handleJumpRef}
            onSelectTarget={setSelectedTarget}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
          />
        );
      }
    } else if (activeDiagram.kind === 'timeline') {
      const tl = ir.timelines.find((x) => x.id === activeDiagram.id);
      if (tl) {
        canvasBody = (
          <TimelineView
            key={`tl:${tl.id}`}
            timeline={tl}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            selectedTarget={selectedTarget}
            inline={true}
            onJumpRef={handleJumpRef}
            onSelectTarget={setSelectedTarget}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
          />
        );
      }
    } else if (activeDiagram.kind === 'table') {
      const tb = ir.tables.find((x) => x.id === activeDiagram.id);
      if (tb) {
        canvasBody = (
          <TableView
            key={`table:${tb.id}`}
            table={tb}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            selectedTarget={selectedTarget}
            selectedGraphNode={selectedGraphNode}
            refFilter={tableRefFilters[tb.id] ?? null}
            inline={true}
            onJumpRef={handleJumpRef}
            onApplyRefFilter={handleOpenTableFilter}
            onClearRefFilter={() =>
              setTableRefFilters((prev) => {
                const next = { ...prev };
                delete next[tb.id];
                return next;
              })
            }
            onSelectTarget={setSelectedTarget}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
            onCopyText={handleCopyWithToast}
          />
        );
      }
    } else if (activeDiagram.kind === 'doc') {
      const d = ir.docs.find((x) => x.id === activeDiagram.id);
      if (d) {
        canvasBody = (
          <DocView
            key={`doc:${d.id}`}
            doc={d}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            issues={bundle.issues?.issues ?? []}
            selectedTarget={selectedTarget}
            inline={true}
            onJumpRef={handleJumpRef}
            onSelectTarget={setSelectedTarget}
            onChangeDecision={handleChangeDecision}
            onApplyPreset={handleApplyPreset}
            onToggleRenderMode={handleToggleRenderMode}
            onCopyText={handleCopyWithToast}
          />
        );
      }
    } else if (activeDiagram.kind === 'board') {
      const bd = (ir.boards ?? []).find((x) => x.id === activeDiagram.id);
      if (bd) {
        canvasBody = (
          <BoardView
            key={`board:${bd.id}`}
            board={bd}
            ir={ir}
            decisions={state.decisions}
            issues={bundle.issues?.issues ?? []}
            inline={true}
            readOnly={true}
            onJumpRef={handleJumpRef}
          />
        );
      }
    } else if (activeDiagram.kind === 'ui') {
      const u = (ir.uis ?? []).find((x) => x.id === activeDiagram.id);
      if (u) {
        canvasBody = (
          <UiCanvas
            key={`ui:${u.id}`}
            ui={u}
            ir={ir}
            decisions={state.decisions}
            renderMode={state.renderMode}
            comments={comments.comments}
            selectedTarget={selectedTarget}
            focusRequest={focusRequest}
            inline={true}
            onSelectTarget={setSelectedTarget}
            onJumpRef={handleJumpRef}
            onChangeDecision={handleChangeDecision}
            onToggleRenderMode={handleToggleRenderMode}
            onCopyText={handleCopyWithToast}
          />
        );
      }
    }
  }

  return (
    <Tooltip.Provider delay={280}>
      <div
        style={{ height: panelHeight }}
        className="relative flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-[var(--arch-canvas)] text-[var(--arch-ink)]"
      >
        {/* Ultra-compact chromeless inline header (40px) */}
        <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            {drillStack.length > 0 && (
              <button
                type="button"
                onClick={() => setDrillStack((prev) => prev.slice(0, -1))}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 text-[11.5px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <ArrowLeft size={12} aria-hidden="true" />
                {isZh ? '返回' : 'Back'}
              </button>
            )}

            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-bold tracking-[-0.03em] text-slate-800">
              arch
            </span>

            <span className="min-w-0 truncate text-[12.5px] font-semibold text-slate-900">
              {ir.meta.title}
            </span>

            {diagrams.length > 1 && diagrams.length <= 3 && (
              <div className="ml-1 flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                {diagrams.map((d) => {
                  const selected =
                    drillStack.length === 0 &&
                    activeDiagram?.kind === d.kind &&
                    activeDiagram?.id === d.id;
                  return (
                    <button
                      key={`${d.kind}:${d.id}`}
                      type="button"
                      onClick={() => {
                        setDrillStack([]);
                        setActiveItem({ kind: d.kind, id: d.id });
                        setShowSource(false);
                        setShowDiagnostics(false);
                      }}
                      className={[
                        'max-w-[130px] truncate rounded-md px-2 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                        selected
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900',
                      ].join(' ')}
                    >
                      {d.title}
                    </button>
                  );
                })}
              </div>
            )}

            {diagrams.length > 3 && activeDiagram && (
              <Menu.Root>
                <Menu.Trigger className="ml-1 inline-flex h-7 max-w-[180px] shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 text-[11.5px] font-medium text-slate-800 hover:bg-slate-100 cursor-pointer">
                  <span className="truncate">{activeDiagram.title}</span>
                  <CaretDown size={11} className="shrink-0 text-slate-400" aria-hidden="true" />
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Positioner sideOffset={4} align="start" className="z-50">
                    <Menu.Popup className="max-h-64 w-56 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
                      {diagrams.map((d) => {
                        const selected =
                          activeDiagram.kind === d.kind && activeDiagram.id === d.id;
                        return (
                          <Menu.Item
                            key={`${d.kind}:${d.id}`}
                            onClick={() => {
                              setDrillStack([]);
                              setActiveItem({ kind: d.kind, id: d.id });
                              setShowSource(false);
                              setShowDiagnostics(false);
                            }}
                            className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12px] text-slate-800 data-[highlighted]:bg-slate-100 cursor-pointer"
                          >
                            <span className="truncate">{d.title}</span>
                            <span className="shrink-0 font-mono text-[10.5px] text-slate-400">
                              {d.kind}
                            </span>
                          </Menu.Item>
                        );
                      })}
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {diagnostics.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setShowDiagnostics((v) => !v);
                  setShowSource(false);
                }}
                className={[
                  'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium tabular-nums transition-colors cursor-pointer',
                  hasErrors
                    ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                    : 'border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100',
                ].join(' ')}
              >
                <WarningCircle size={13} weight="fill" aria-hidden="true" />
                {diagnostics.length}
              </button>
            )}

            {sourceText && (
              <>
                <CompactIconButton
                  label={showSource ? (isZh ? '返回图谱' : 'Back to diagram') : (isZh ? '查看 ArchDSL 源码' : 'View ArchDSL source')}
                  active={showSource}
                  onClick={() => {
                    setShowSource((v) => !v);
                    setShowDiagnostics(false);
                  }}
                >
                  <FileCode size={14} aria-hidden="true" />
                </CompactIconButton>
                <CompactIconButton
                  label={isZh ? '复制 ArchDSL 源码' : 'Copy ArchDSL source'}
                  onClick={() => void handleCopyDsl()}
                >
                  {copiedDsl ? (
                    <Check size={14} className="text-emerald-600" aria-hidden="true" />
                  ) : (
                    <Copy size={14} aria-hidden="true" />
                  )}
                </CompactIconButton>
              </>
            )}

            <CompactIconButton
              label={expanded ? (isZh ? '恢复紧凑高度' : 'Compact height') : (isZh ? '展开更高画布' : 'Expand height')}
              active={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? (
                <ArrowsInSimple size={14} aria-hidden="true" />
              ) : (
                <ArrowsOutSimple size={14} aria-hidden="true" />
              )}
            </CompactIconButton>
          </div>
        </header>

        {warningMsg && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-3 py-1 text-[11.5px] text-amber-800">
            <span className="truncate">{warningMsg}</span>
            <button
              type="button"
              aria-label={isZh ? '关闭提示' : 'Dismiss'}
              onClick={() => setWarningMsg(null)}
              className="shrink-0 text-amber-700 hover:text-amber-950 cursor-pointer"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Main Canvas / Source / Diagnostics */}
        <main className="relative min-h-0 flex-1 overflow-hidden">
          {showDiagnostics ? (
            <div className="h-full overflow-y-auto bg-white p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-slate-900">
                  {isZh ? `编译诊断（${diagnostics.length}）` : `Diagnostics (${diagnostics.length})`}
                </span>
                {activeDiagram && (
                  <button
                    type="button"
                    onClick={() => setShowDiagnostics(false)}
                    className="rounded-md px-2 py-0.5 text-[11.5px] text-blue-600 hover:bg-blue-50 cursor-pointer"
                  >
                    {isZh ? '返回图谱' : 'Back to diagram'}
                  </button>
                )}
              </div>
              <div className="space-y-1.5">
                {diagnostics.map((d, idx) => (
                  <div
                    key={`${d.file}:${d.line}:${d.col}:${idx}`}
                    className={[
                      'rounded-lg border px-2.5 py-2 text-[12px]',
                      d.severity === 'error'
                        ? 'border-rose-200 bg-rose-50/70 text-rose-900'
                        : 'border-amber-200 bg-amber-50/70 text-amber-900',
                    ].join(' ')}
                  >
                    <div className="font-mono text-[11px] opacity-80">
                      {d.file}:{d.line}:{d.col} · {d.severity}
                    </div>
                    <div className="mt-0.5">{d.message}</div>
                  </div>
                ))}
              </div>
            </div>
          ) : showSource && sourceText ? (
            <div className="flex h-full flex-col bg-slate-950 text-slate-100">
              <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-3 py-1.5 text-[11.5px] text-slate-400">
                <span className="font-mono">{filename}</span>
                <button
                  type="button"
                  onClick={() => setShowSource(false)}
                  className="rounded px-1.5 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
                >
                  {isZh ? '返回图谱' : 'Back to diagram'}
                </button>
              </div>
              <pre className="min-h-0 flex-1 overflow-auto p-3 font-mono text-[11.5px] leading-relaxed">
                {sourceText}
              </pre>
            </div>
          ) : canvasBody ? (
            canvasBody
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-[13px] text-slate-500">
              {isZh ? '该单文件未定义可渲染视图' : 'No renderable diagram found in this file'}
            </div>
          )}

          {toast && (
            <div className="pointer-events-none absolute right-3 bottom-3 z-40 rounded-lg bg-slate-900/90 px-2.5 py-1.5 text-[11.5px] font-medium text-white shadow-md">
              {toast}
            </div>
          )}
        </main>
      </div>
    </Tooltip.Provider>
  );
}
