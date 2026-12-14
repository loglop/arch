import React, { useEffect, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import {
  CircleNotch,
  ImageBroken,
  MagnifyingGlassPlus,
  Pause,
  Play,
  SpeakerHigh,
  X,
} from '@phosphor-icons/react';
import type { MediaRefIr } from '../types/arch';
import {
  isMcpInlineMode,
  isMcpMode,
  resolveWorkspaceAssetUrl,
  resolveWorkspaceAssetUrlAsync,
} from '../lib/api';

export type RichSegment =
  | { kind: 'text'; text: string }
  | { kind: 'media'; media: MediaRefIr; raw: string };

const imageLoadCache = new Map<string, Promise<HTMLImageElement>>();
let activeAudioEl: HTMLAudioElement | null = null;

export function buildWorkspaceAssetUrl(mount: string, relPath: string): string {
  return resolveWorkspaceAssetUrl(mount, relPath);
}

/** 统一解析工作区媒体资产 URL：Web/Desktop/WASM 同步返回路径，MCP 沙盒异步拉取内联 data URI。 */
function useWorkspaceAssetUrl(mount: string, relPath: string): {
  url: string;
  resolving: boolean;
  resolveError: boolean;
} {
  const mcp = isMcpMode() || isMcpInlineMode();
  const syncUrl = mcp ? '' : buildWorkspaceAssetUrl(mount, relPath);
  const [asyncState, setAsyncState] = useState<{
    url: string;
    resolving: boolean;
    resolveError: boolean;
  }>(() => ({
    url: syncUrl,
    resolving: mcp,
    resolveError: false,
  }));

  useEffect(() => {
    if (!mcp) {
      setAsyncState({ url: syncUrl, resolving: false, resolveError: false });
      return;
    }
    let cancelled = false;
    setAsyncState({ url: '', resolving: true, resolveError: false });
    void resolveWorkspaceAssetUrlAsync(mount, relPath)
      .then((resolved) => {
        if (!cancelled) {
          setAsyncState({ url: resolved, resolving: false, resolveError: !resolved });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAsyncState({ url: '', resolving: false, resolveError: true });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mcp, mount, relPath, syncUrl]);

  return mcp ? asyncState : { url: syncUrl, resolving: false, resolveError: false };
}

function loadCachedImage(url: string): Promise<HTMLImageElement> {
  const existing = imageLoadCache.get(url);
  if (existing) return existing;
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => {
      imageLoadCache.delete(url);
      reject(new Error(`Failed to load ${url}`));
    };
    img.src = url;
  });
  imageLoadCache.set(url, promise);
  return promise;
}

function resolveCropRect(media: MediaRefIr): [number, number, number, number] | null {
  if (media.crop && media.crop.length === 4) {
    return media.crop;
  }
  if (media.tile && media.tile.length === 3) {
    const [index, cols, size] = media.tile;
    if (cols > 0 && size > 0) {
      const col = index % cols;
      const row = Math.floor(index / cols);
      return [col * size, row * size, size, size];
    }
  }
  if (media.grid && media.grid.length === 4) {
    const [col, row, w, h] = media.grid;
    if (w > 0 && h > 0) {
      return [col * w, row * h, w, h];
    }
  }
  return null;
}

function findMatchingParen(str: string, start: number): number {
  let depth = 1;
  let quote: string | null = null;
  let escaped = false;
  for (let i = start; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelCommas(str: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '(') depth += 1;
    else if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      const seg = str.slice(start, i).trim();
      if (seg) parts.push(seg);
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function unquote(s: string): string {
  const t = s.trim();
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
  ) {
    return t.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  }
  return t;
}

function parseNumArray(raw: string): number[] | null {
  const t = raw.trim();
  if (!t.startsWith('[') || !t.endsWith(']')) return null;
  const nums = t
    .slice(1, -1)
    .split(',')
    .map((x) => Number(x.trim()));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return nums;
}

function parseMediaArgs(kind: 'image' | 'audio', inner: string): MediaRefIr | null {
  const parts = splitTopLevelCommas(inner);
  if (parts.length < 2) return null;
  const mount = unquote(parts[0]);
  const path = unquote(parts[1]);
  if (!mount || !path) return null;

  const media: MediaRefIr = {
    kind,
    mount,
    path,
    crop: null,
    tile: null,
    grid: null,
    scale: null,
    pixelated: false,
    label: null,
  };

  for (let i = 2; i < parts.length; i += 1) {
    const colon = parts[i].indexOf(':');
    if (colon < 0) continue;
    const key = parts[i].slice(0, colon).trim();
    const val = parts[i].slice(colon + 1).trim();
    if (key === 'crop') {
      const a = parseNumArray(val);
      if (a && a.length === 4) media.crop = [a[0], a[1], a[2], a[3]];
    } else if (key === 'tile') {
      const a = parseNumArray(val);
      if (a && a.length === 3) media.tile = [a[0], a[1], a[2]];
    } else if (key === 'grid') {
      const a = parseNumArray(val);
      if (a && a.length === 4) media.grid = [a[0], a[1], a[2], a[3]];
    } else if (key === 'scale') {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) media.scale = n;
    } else if (key === 'pixelated') {
      media.pixelated = val === 'true' || val === '1';
    } else if (key === 'label' || key === 'alt') {
      media.label = unquote(val);
    }
  }
  return media;
}

/** 将文本切分为普通文本片段与内联 `@img(...)` / `@audio(...)` 媒体片段。 */
export function splitTextWithMedia(text: string): RichSegment[] {
  const out: RichSegment[] = [];
  let cursor = 0;
  let i = 0;
  while (i < text.length) {
    let kind: 'image' | 'audio' | null = null;
    let prefixLen = 0;
    if (text.startsWith('@img(', i)) {
      kind = 'image';
      prefixLen = 5;
    } else if (text.startsWith('@audio(', i)) {
      kind = 'audio';
      prefixLen = 7;
    }
    if (!kind) {
      i += 1;
      continue;
    }
    const endIdx = findMatchingParen(text, i + prefixLen);
    if (endIdx < 0) {
      i += prefixLen;
      continue;
    }
    const inner = text.slice(i + prefixLen, endIdx);
    const parsed = parseMediaArgs(kind, inner);
    if (parsed) {
      if (i > cursor) {
        out.push({ kind: 'text', text: text.slice(cursor, i) });
      }
      out.push({ kind: 'media', media: parsed, raw: text.slice(i, endIdx + 1) });
      cursor = endIdx + 1;
      i = endIdx + 1;
    } else {
      i = endIdx + 1;
    }
  }
  if (cursor < text.length) {
    out.push({ kind: 'text', text: text.slice(cursor) });
  }
  return out;
}

export function hasInlineMedia(text: string): boolean {
  return text.includes('@img(') || text.includes('@audio(');
}

export function InlineImageChip({
  media,
  compact = true,
}: {
  media: MediaRefIr;
  compact?: boolean;
}) {
  const { url, resolving, resolveError } = useWorkspaceAssetUrl(media.mount, media.path);
  const cropRect = resolveCropRect(media);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const scale = media.scale ?? (cropRect ? 2 : 1);
  const displayW = cropRect ? Math.min(180, Math.max(20, Math.round(cropRect[2] * scale))) : undefined;
  const displayH = cropRect ? Math.min(120, Math.max(20, Math.round(cropRect[3] * scale))) : undefined;

  useEffect(() => {
    let cancelled = false;
    if (resolving) {
      setStatus('loading');
      return;
    }
    if (resolveError || !url) {
      setStatus('error');
      return;
    }
    setStatus('loading');
    loadCachedImage(url)
      .then((img) => {
        if (cancelled) return;
        setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
        if (cropRect && canvasRef.current) {
          const [sx, sy, sw, sh] = cropRect;
          const canvas = canvasRef.current;
          canvas.width = sw;
          canvas.height = sh;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.clearRect(0, 0, sw, sh);
            ctx.imageSmoothingEnabled = !media.pixelated;
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
          }
        }
        setStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [url, resolving, resolveError, cropRect?.[0], cropRect?.[1], cropRect?.[2], cropRect?.[3], media.pixelated]);

  if (status === 'error') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-mono text-amber-800"
        title={`${media.mount}:${media.path}`}
      >
        <ImageBroken size={12} aria-hidden="true" />
        <span className="max-w-[140px] truncate">{media.label ?? media.path}</span>
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={(ev) => {
          ev.stopPropagation();
          setLightboxOpen(true);
        }}
        className="group relative inline-flex items-center gap-1.5 rounded-md border border-slate-200/90 bg-slate-900/5 p-1 align-middle transition-colors hover:border-blue-400 hover:bg-blue-50/40 cursor-pointer"
        aria-label={media.label ? `预览图片 ${media.label}` : `预览图片 ${media.path}`}
      >
        {cropRect ? (
          <canvas
            ref={canvasRef}
            style={{
              width: displayW,
              height: displayH,
              imageRendering: media.pixelated ? 'pixelated' : 'auto',
            }}
            className="block rounded-xs bg-slate-950/90"
          />
        ) : (
          <img
            src={url}
            alt={media.label ?? media.path}
            loading="lazy"
            style={{
              maxHeight: compact ? 64 : 180,
              maxWidth: compact ? 140 : 320,
              imageRendering: media.pixelated ? 'pixelated' : 'auto',
            }}
            className="block rounded-xs object-contain"
          />
        )}
        {status === 'loading' && (
          <CircleNotch size={12} className="animate-spin text-slate-400" aria-hidden="true" />
        )}
        {media.label && (
          <span className="max-w-[120px] truncate pr-1 text-[11px] font-medium text-slate-700">
            {media.label}
          </span>
        )}
        <span className="pointer-events-none absolute top-0.5 right-0.5 hidden rounded bg-slate-900/70 p-0.5 text-white group-hover:inline-flex">
          <MagnifyingGlassPlus size={10} aria-hidden="true" />
        </span>
      </button>

      <Dialog.Root open={lightboxOpen} onOpenChange={setLightboxOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px]" />
          <Dialog.Popup
            onClick={(ev) => ev.stopPropagation()}
            className="fixed top-1/2 left-1/2 z-50 flex max-h-[86vh] w-[min(760px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <div className="min-w-0">
                <Dialog.Title className="truncate text-sm font-semibold text-slate-900">
                  {media.label ?? media.path}
                </Dialog.Title>
                <p className="truncate font-mono text-[11px] text-slate-500">
                  {media.mount}://{media.path}
                  {cropRect
                    ? ` · crop [${cropRect.join(', ')}]`
                    : naturalSize
                      ? ` · ${naturalSize.w}×${naturalSize.h}px`
                      : ''}
                </p>
              </div>
              <Dialog.Close
                aria-label="关闭预览"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
              >
                <X size={15} aria-hidden="true" />
              </Dialog.Close>
            </div>
            <div className="flex-1 overflow-auto bg-slate-50 p-4">
              {cropRect && (
                <div className="mb-4 flex flex-col items-center rounded-xl border border-slate-200 bg-slate-950 p-4">
                  <LightboxCropCanvas
                    url={url}
                    cropRect={cropRect}
                    pixelated={Boolean(media.pixelated)}
                  />
                  <span className="mt-2 font-mono text-[11px] text-slate-400">
                    切片放大预览 ({cropRect[2]}×{cropRect[3]}px)
                  </span>
                </div>
              )}
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="mb-2 text-[11px] font-medium text-slate-500">
                  原始图集定位{naturalSize ? ` (${naturalSize.w}×${naturalSize.h}px)` : ''}
                </div>
                <div className="relative inline-block max-w-full overflow-auto rounded border border-slate-200 bg-slate-950">
                  <img
                    src={url}
                    alt={media.path}
                    style={{ imageRendering: media.pixelated ? 'pixelated' : 'auto' }}
                    className="block max-h-[42vh] w-auto"
                  />
                  {cropRect && naturalSize && naturalSize.w > 0 && naturalSize.h > 0 && (
                    <div
                      className="pointer-events-none absolute border-2 border-rose-500 bg-rose-500/15 shadow-[0_0_0_1px_rgba(255,255,255,0.8)]"
                      style={{
                        left: `${(cropRect[0] / naturalSize.w) * 100}%`,
                        top: `${(cropRect[1] / naturalSize.h) * 100}%`,
                        width: `${(cropRect[2] / naturalSize.w) * 100}%`,
                        height: `${(cropRect[3] / naturalSize.h) * 100}%`,
                      }}
                    />
                  )}
                </div>
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

function LightboxCropCanvas({
  url,
  cropRect,
  pixelated,
}: {
  url: string;
  cropRect: [number, number, number, number];
  pixelated: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    loadCachedImage(url)
      .then((img) => {
        if (cancelled || !ref.current) return;
        const [sx, sy, sw, sh] = cropRect;
        const c = ref.current;
        c.width = sw;
        c.height = sh;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, sw, sh);
          ctx.imageSmoothingEnabled = !pixelated;
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [url, cropRect, pixelated]);

  const zoom = Math.min(6, Math.max(2, Math.floor(144 / Math.max(cropRect[2], cropRect[3], 1))));
  return (
    <canvas
      ref={ref}
      style={{
        width: cropRect[2] * zoom,
        height: cropRect[3] * zoom,
        imageRendering: pixelated ? 'pixelated' : 'auto',
      }}
      className="block rounded"
    />
  );
}

export function InlineAudioChip({ media }: { media: MediaRefIr }) {
  const { url, resolving, resolveError } = useWorkspaceAssetUrl(media.mount, media.path);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);

  const togglePlay = (ev: React.MouseEvent) => {
    ev.stopPropagation();
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      return;
    }
    if (resolving) return;
    if (resolveError || !url) {
      setFailed(true);
      return;
    }
    if (activeAudioEl && activeAudioEl !== el) {
      activeAudioEl.pause();
    }
    activeAudioEl = el;
    setLoading(true);
    setFailed(false);
    void el.play().catch(() => {
      setLoading(false);
      setFailed(true);
    });
  };

  const label = media.label ?? media.path.split('/').pop() ?? media.path;
  const formatSec = (sec: number) => {
    if (!Number.isFinite(sec) || sec <= 0) return '--:--';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <span
      onClick={(ev) => ev.stopPropagation()}
      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 align-middle text-[11px] text-slate-700"
    >
      <audio
        ref={audioRef}
        src={url}
        preload="none"
        onPlay={() => {
          setPlaying(true);
          setLoading(false);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
        }}
        onLoadedMetadata={(ev) => setDuration(ev.currentTarget.duration)}
        onTimeUpdate={(ev) => {
          const cur = ev.currentTarget.currentTime;
          const dur = ev.currentTarget.duration;
          if (dur > 0) setProgress((cur / dur) * 100);
        }}
        onError={() => {
          setLoading(false);
          setPlaying(false);
          setFailed(true);
        }}
      />
      <button
        type="button"
        onClick={togglePlay}
        disabled={loading}
        aria-busy={loading}
        aria-label={playing ? `暂停 ${label}` : `播放 ${label}`}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white transition-colors hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
      >
        {loading ? (
          <CircleNotch size={11} className="animate-spin" aria-hidden="true" />
        ) : playing ? (
          <Pause size={11} weight="fill" aria-hidden="true" />
        ) : (
          <Play size={11} weight="fill" aria-hidden="true" />
        )}
      </button>
      <SpeakerHigh size={12} className="shrink-0 text-slate-400" aria-hidden="true" />
      <span className="max-w-[110px] truncate font-medium">{label}</span>
      {failed ? (
        <span className="text-[10px] text-rose-600">加载失败</span>
      ) : (
        <span className="inline-flex items-center gap-1">
          <span className="h-1 w-10 overflow-hidden rounded-full bg-slate-200">
            <span
              className="block h-full bg-blue-600 transition-all duration-150"
              style={{ width: `${Math.min(100, progress)}%` }}
            />
          </span>
          {duration > 0 && (
            <span className="font-mono text-[10px] text-slate-400 tabular-nums">
              {formatSec(duration)}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

export function MediaRefPreview({
  media,
  compact = true,
}: {
  media: MediaRefIr;
  compact?: boolean;
}) {
  if (media.kind === 'audio') {
    return <InlineAudioChip media={media} />;
  }
  return <InlineImageChip media={media} compact={compact} />;
}
