/**
 * Server directory browser and ArchDSL workspace auto-discovery dialog.
 * Allows browsing server/local directories, identifying `.arch` workspaces, and opening or initializing specs.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import {
  ArrowClockwise,
  ArrowUp,
  CaretRight,
  CircleNotch,
  Compass,
  Folder,
  FolderOpen,
  FolderPlus,
  MagnifyingGlass,
  TreeStructure,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { archApi } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type {
  DiscoveredWorkspace,
  FsListResponse,
  ServerCapabilities,
} from '../types/arch';

export interface ServerFolderBrowserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: 'discover' | 'browse';
  initialPath?: string | null;
  capabilities?: ServerCapabilities | null;
  busyAction: boolean;
  onOpenWorkspace: (path: string) => Promise<void>;
  onInitWorkspace: (path: string, title: string) => Promise<void>;
}

/** 根据绝对路径生成可点击的面包屑段列表。 */
function buildBreadcrumbs(fullPath: string): { label: string; path: string }[] {
  const norm = fullPath.replace(/\\/g, '/');
  if (!norm) return [];
  const isAbs = norm.startsWith('/');
  const parts = norm.split('/').filter(Boolean);
  const crumbs: { label: string; path: string }[] = [];
  let acc = isAbs ? '' : '.';
  for (const part of parts) {
    acc = isAbs ? `${acc}/${part}` : `${acc}/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

/** 服务端目录浏览与自动发现弹窗组件。 */
export function ServerFolderBrowserDialog({
  open,
  onOpenChange,
  initialTab = 'discover',
  initialPath,
  capabilities,
  busyAction,
  onOpenWorkspace,
  onInitWorkspace,
}: ServerFolderBrowserDialogProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'discover' | 'browse'>(initialTab);
  const [listing, setListing] = useState<FsListResponse | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [filterText, setFilterText] = useState('');

  const [discovered, setDiscovered] = useState<DiscoveredWorkspace[] | null>(null);
  const [loadingDiscover, setLoadingDiscover] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [discoverFilter, setDiscoverFilter] = useState('');

  const [initExpanded, setInitExpanded] = useState(false);
  const [initTitle, setInitTitle] = useState('');
  const [pendingPath, setPendingPath] = useState<string | null>(null);

  const listReqIdRef = useRef(0);
  const discoverReqIdRef = useRef(0);

  const loadDirectory = useCallback(async (targetPath?: string) => {
    const reqId = ++listReqIdRef.current;
    setLoadingList(true);
    setListError(null);
    try {
      const res = await archApi.listDirectory(targetPath);
      if (reqId !== listReqIdRef.current) return;
      setListing(res);
      setPathInput(res.path);
      setFilterText('');
      setInitExpanded(false);
    } catch (e) {
      if (reqId !== listReqIdRef.current) return;
      setListError(e instanceof Error ? e.message : String(e));
    } finally {
      if (reqId === listReqIdRef.current) {
        setLoadingList(false);
      }
    }
  }, []);

  const loadDiscovered = useCallback(async () => {
    const reqId = ++discoverReqIdRef.current;
    setLoadingDiscover(true);
    setDiscoverError(null);
    try {
      const res = await archApi.discoverWorkspaces();
      if (reqId !== discoverReqIdRef.current) return;
      setDiscovered(res.workspaces);
    } catch (e) {
      if (reqId !== discoverReqIdRef.current) return;
      setDiscoverError(e instanceof Error ? e.message : String(e));
    } finally {
      if (reqId === discoverReqIdRef.current) {
        setLoadingDiscover(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setPendingPath(null);
    setInitExpanded(false);
    setInitTitle('');
    void loadDiscovered();
    void loadDirectory(initialPath ?? undefined);
  }, [open, initialTab, initialPath, loadDirectory, loadDiscovered]);

  const quickRoots = useMemo(
    () => listing?.quickRoots ?? capabilities?.quickRoots ?? [],
    [listing?.quickRoots, capabilities?.quickRoots]
  );

  const filteredEntries = useMemo(() => {
    if (!listing) return [];
    const q = filterText.trim().toLowerCase();
    if (!q) return listing.entries;
    return listing.entries.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        (e.workspaceTitle ?? '').toLowerCase().includes(q)
    );
  }, [listing, filterText]);

  const filteredDiscovered = useMemo(() => {
    if (!discovered) return [];
    const q = discoverFilter.trim().toLowerCase();
    if (!q) return discovered;
    return discovered.filter(
      (w) =>
        w.title.toLowerCase().includes(q) ||
        w.displayPath.toLowerCase().includes(q) ||
        w.path.toLowerCase().includes(q)
    );
  }, [discovered, discoverFilter]);

  const breadcrumbs = useMemo(
    () => (listing ? buildBreadcrumbs(listing.path) : []),
    [listing]
  );

  const handleOpenSelected = async (targetPath: string) => {
    setPendingPath(targetPath);
    try {
      await onOpenWorkspace(targetPath);
      onOpenChange(false);
    } finally {
      setPendingPath(null);
    }
  };

  const handleInitCurrent = async () => {
    if (!listing) return;
    const title = initTitle.trim() || listing.path.split('/').pop() || 'New Arch Spec';
    setPendingPath(listing.path);
    try {
      await onInitWorkspace(listing.path, title);
      onOpenChange(false);
    } finally {
      setPendingPath(null);
    }
  };

  const handlePathSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const target = pathInput.trim();
    if (!target) return;
    void loadDirectory(target);
  };

  const platformLabel =
    capabilities?.platform === 'linux'
      ? t('browser.platformLinux')
      : capabilities?.platform === 'windows'
        ? t('browser.platformWindows')
        : t('browser.platformLocal');

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[1px]" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[86dvh] w-[94vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Dialog.Title className="truncate text-[15px] font-semibold text-slate-900">
                  {t('browser.title')}
                </Dialog.Title>
                <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                  {platformLabel}
                </span>
              </div>
              <p className="mt-0.5 text-[12px] text-slate-500">
                {t('browser.subtitleBefore')}
                <code className="rounded bg-slate-100 px-1 font-mono text-[11px]">.arch</code>
                {t('browser.subtitleAfter')}
              </p>
            </div>
            <Dialog.Close
              aria-label={t('browser.closeAria')}
              className="shrink-0 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            >
              <X size={16} aria-hidden="true" />
            </Dialog.Close>
          </div>

          {/* Mode Tabs */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-2">
            <div
              role="tablist"
              aria-label={t('browser.modeTabsAria')}
              className="inline-flex h-8 items-center rounded-lg bg-slate-200/70 p-0.5 text-[12.5px] font-medium"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'discover'}
                onClick={() => setTab('discover')}
                className={[
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-3 transition-colors duration-150 cursor-pointer',
                  tab === 'discover'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900',
                ].join(' ')}
              >
                <Compass size={14} aria-hidden="true" />
                <span>{t('browser.tabDiscover')}</span>
                {discovered !== null && (
                  <span className="rounded-full bg-slate-100 px-1.5 py-0.2 text-[10.5px] tabular-nums text-slate-600">
                    {discovered.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'browse'}
                onClick={() => setTab('browse')}
                className={[
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-3 transition-colors duration-150 cursor-pointer',
                  tab === 'browse'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900',
                ].join(' ')}
              >
                <FolderOpen size={14} aria-hidden="true" />
                <span>{t('browser.tabBrowse')}</span>
              </button>
            </div>

            {tab === 'discover' && (
              <button
                type="button"
                disabled={loadingDiscover}
                aria-busy={loadingDiscover}
                onClick={() => void loadDiscovered()}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                <ArrowClockwise
                  size={13}
                  className={loadingDiscover ? 'animate-spin' : undefined}
                  aria-hidden="true"
                />
                {t('browser.rescan')}
              </button>
            )}
          </div>

          {tab === 'discover' ? (
            <div className="flex min-h-0 flex-1 flex-col">
              {/* Filter Bar */}
              <div className="border-b border-slate-100 px-5 py-2.5">
                <div className="relative">
                  <MagnifyingGlass
                    size={14}
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-400"
                  />
                  <input
                    type="search"
                    value={discoverFilter}
                    onChange={(e) => setDiscoverFilter(e.target.value)}
                    placeholder={t('browser.discoverFilterPlaceholder')}
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white pr-3 pl-8 text-[12.5px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Discovered List */}
              <div className="min-h-[260px] flex-1 overflow-y-auto px-5 py-3">
                {loadingDiscover && discovered === null ? (
                  <div className="space-y-2.5" aria-label={t('browser.scanningAria')}>
                    {[0, 1, 2, 3].map((k) => (
                      <div
                        key={k}
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 px-3.5 py-3"
                      >
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="h-3.5 w-44 animate-pulse rounded bg-slate-200/80" />
                          <div className="h-3 w-64 animate-pulse rounded bg-slate-100" />
                        </div>
                        <div className="h-7 w-14 animate-pulse rounded-lg bg-slate-100" />
                      </div>
                    ))}
                  </div>
                ) : discoverError ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-rose-200 bg-rose-50/60 px-4 py-8 text-center">
                    <WarningCircle size={22} weight="fill" className="text-rose-500" aria-hidden="true" />
                    <p className="mt-2 text-[13px] font-medium text-rose-800">{discoverError}</p>
                    <button
                      type="button"
                      onClick={() => void loadDiscovered()}
                      className="mt-3 inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-white px-3 text-[12px] font-medium text-rose-700 hover:bg-rose-50 cursor-pointer"
                    >
                      {t('browser.retryScan')}
                    </button>
                  </div>
                ) : filteredDiscovered.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 px-4 py-10 text-center">
                    <FolderOpen size={26} className="text-slate-300" aria-hidden="true" />
                    <p className="mt-2 text-[13px] font-medium text-slate-700">
                      {discovered && discovered.length > 0
                        ? t('browser.noMatchedWorkspaces')
                        : t('browser.noDiscoveredWorkspaces')}
                    </p>
                    <p className="mt-1 text-[12px] text-slate-500">
                      {t('browser.switchToBrowseHint')}
                    </p>
                    <button
                      type="button"
                      onClick={() => setTab('browse')}
                      className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-[12px] font-medium text-white hover:bg-slate-800 cursor-pointer"
                    >
                      <FolderOpen size={13} aria-hidden="true" />
                      {t('browser.switchToBrowseBtn')}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {filteredDiscovered.map((ws) => {
                      const isOpening = busyAction && pendingPath === ws.path;
                      return (
                        <div
                          key={ws.path}
                          className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 transition-colors hover:border-blue-300 hover:bg-blue-50/30"
                        >
                          <div className="flex min-w-0 items-start gap-2.5">
                            <div className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                              <TreeStructure size={15} weight="duotone" aria-hidden="true" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-[13px] font-semibold text-slate-900">
                                  {ws.title}
                                </span>
                                <span className="shrink-0 rounded-full bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-medium text-blue-700 tabular-nums">
                                  {t('common.archFilesCount', { count: ws.archFileCount })}
                                </span>
                              </div>
                              <div className="mt-0.5 truncate font-mono text-[11.5px] text-slate-500">
                                {ws.displayPath}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={busyAction}
                            aria-busy={isOpening}
                            onClick={() => void handleOpenSelected(ws.path)}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-slate-900 px-3 text-[12px] font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                          >
                            {isOpening && (
                              <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
                            )}
                            {t('common.open')}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              {/* Quick Roots + Editable Path Bar */}
              <div className="space-y-2 border-b border-slate-100 px-5 py-3">
                {quickRoots.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11.5px] font-medium text-slate-400">
                      {t('browser.quickRoots')}
                    </span>
                    {quickRoots.map((qr) => {
                      const active = listing?.path === qr.path;
                      return (
                        <button
                          key={qr.path}
                          type="button"
                          onClick={() => void loadDirectory(qr.path)}
                          className={[
                            'inline-flex h-6 items-center rounded-md border px-2 font-mono text-[11.5px] transition-colors cursor-pointer',
                            active
                              ? 'border-blue-300 bg-blue-50 font-semibold text-blue-700'
                              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900',
                          ].join(' ')}
                        >
                          {qr.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                <form onSubmit={handlePathSubmit} className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!listing?.canGoUp || loadingList}
                    aria-label={t('browser.parentDirAria')}
                    onClick={() => listing?.parent && void loadDirectory(listing.parent)}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowUp size={14} aria-hidden="true" />
                  </button>
                  <input
                    type="text"
                    value={pathInput}
                    onChange={(e) => setPathInput(e.target.value)}
                    placeholder={t('browser.pathPlaceholder')}
                    className="h-8 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[12px] text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={loadingList || !pathInput.trim()}
                    aria-busy={loadingList}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                  >
                    {loadingList && (
                      <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
                    )}
                    {t('common.go')}
                  </button>
                </form>

                {/* Breadcrumbs & In-folder filter */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 text-[11.5px] text-slate-500">
                    {breadcrumbs.slice(-4).map((c, idx, arr) => (
                      <React.Fragment key={c.path}>
                        {idx > 0 && (
                          <CaretRight size={10} className="shrink-0 text-slate-300" aria-hidden="true" />
                        )}
                        <button
                          type="button"
                          onClick={() => void loadDirectory(c.path)}
                          className={[
                            'max-w-[140px] truncate rounded px-1 py-0.5 font-mono transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer',
                            idx === arr.length - 1 ? 'font-semibold text-slate-800' : '',
                          ].join(' ')}
                        >
                          {c.label}
                        </button>
                      </React.Fragment>
                    ))}
                  </div>
                  <div className="relative w-44 shrink-0">
                    <MagnifyingGlass
                      size={12}
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      type="search"
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                      placeholder={t('browser.filterFolderPlaceholder')}
                      className="h-7 w-full rounded-md border border-slate-200 bg-slate-50/70 pr-2 pl-7 text-[11.5px] text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Subdirectory entries */}
              <div className="min-h-[240px] flex-1 overflow-y-auto px-5 py-2.5">
                {loadingList && !listing ? (
                  <div className="space-y-2" aria-label={t('browser.loadingDirAria')}>
                    {[0, 1, 2, 3, 4].map((k) => (
                      <div key={k} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2">
                        <div className="h-5 w-5 animate-pulse rounded bg-slate-200/80" />
                        <div className="h-3.5 w-48 animate-pulse rounded bg-slate-200/80" />
                      </div>
                    ))}
                  </div>
                ) : listError ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-rose-200 bg-rose-50/60 px-4 py-8 text-center">
                    <WarningCircle size={22} weight="fill" className="text-rose-500" aria-hidden="true" />
                    <p className="mt-2 text-[12.5px] font-medium text-rose-800">{listError}</p>
                    <button
                      type="button"
                      onClick={() => void loadDirectory(quickRoots[0]?.path)}
                      className="mt-3 inline-flex h-7 items-center rounded-lg border border-rose-200 bg-white px-3 text-[12px] font-medium text-rose-700 hover:bg-rose-50 cursor-pointer"
                    >
                      {t('browser.backToDefaultRoot')}
                    </button>
                  </div>
                ) : filteredEntries.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 px-4 py-10 text-center text-[12.5px] text-slate-500">
                    {listing && listing.entries.length > 0
                      ? t('browser.noMatchedSubdirs')
                      : t('browser.noSubdirs')}
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {filteredEntries.map((entry) => {
                      const isOpening = busyAction && pendingPath === entry.path;
                      return (
                        <div
                          key={entry.path}
                          className="flex items-center justify-between gap-2 py-1.5"
                        >
                          <button
                            type="button"
                            onClick={() => void loadDirectory(entry.path)}
                            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-slate-100/80 cursor-pointer"
                          >
                            {entry.hasArch ? (
                              <TreeStructure
                                size={17}
                                weight="duotone"
                                className="shrink-0 text-blue-600"
                                aria-hidden="true"
                              />
                            ) : (
                              <Folder
                                size={17}
                                weight="duotone"
                                className="shrink-0 text-slate-400"
                                aria-hidden="true"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate font-mono text-[12.5px] font-medium text-slate-900">
                                  {entry.name}
                                </span>
                                {entry.hasArch && (
                                  <span className="shrink-0 rounded-full bg-blue-50 px-1.5 py-0.2 text-[10.5px] font-medium text-blue-700 tabular-nums">
                                    {t('common.archFilesCount', { count: entry.archFileCount })}
                                  </span>
                                )}
                              </div>
                              {entry.workspaceTitle && (
                                <div className="truncate text-[11.5px] text-slate-500">
                                  {entry.workspaceTitle}
                                </div>
                              )}
                            </div>
                          </button>

                          {entry.hasArch && (
                            <button
                              type="button"
                              disabled={busyAction}
                              aria-busy={isOpening}
                              onClick={() => void handleOpenSelected(entry.path)}
                              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                            >
                              {isOpening && (
                                <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
                              )}
                              {t('common.open')}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Footer Action Bar */}
              <div className="border-t border-slate-200 bg-slate-50/70 px-5 py-3">
                {initExpanded && listing ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={initTitle}
                      onChange={(e) => setInitTitle(e.target.value)}
                      placeholder={t('browser.initTitlePlaceholder')}
                      className="h-8 min-w-[200px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[12.5px] text-slate-900 focus:border-blue-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setInitExpanded(false)}
                      className="inline-flex h-8 items-center rounded-lg border border-slate-200 bg-white px-3 text-[12px] font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction}
                      aria-busy={busyAction && pendingPath === listing.path}
                      onClick={() => void handleInitCurrent()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-[12px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                    >
                      {busyAction && pendingPath === listing.path && (
                        <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
                      )}
                      {t('browser.initAndOpen')}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 text-[12px] text-slate-600">
                      {listing?.hasArch ? (
                        <span className="inline-flex items-center gap-1.5 font-medium text-blue-700">
                          <TreeStructure size={14} weight="fill" aria-hidden="true" />
                          <span>
                            {t('browser.currentHasArch', { count: listing.archFileCount })}
                            {listing.workspaceTitle ? ` · ${listing.workspaceTitle}` : ''}
                          </span>
                        </span>
                      ) : (
                        <span>{t('browser.currentNoArch')}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {listing && !listing.hasArch && (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => setInitExpanded(true)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                        >
                          <FolderPlus size={14} aria-hidden="true" />
                          {t('browser.initHere')}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!listing?.hasArch || busyAction}
                        aria-busy={Boolean(listing && busyAction && pendingPath === listing.path)}
                        onClick={() => listing && void handleOpenSelected(listing.path)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-[12.5px] font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-45 cursor-pointer"
                      >
                        {listing && busyAction && pendingPath === listing.path && (
                          <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
                        )}
                        {t('browser.openCurrentDir')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
