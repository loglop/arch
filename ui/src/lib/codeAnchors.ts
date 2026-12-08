/**
 * 前端代码锚点解析与展示工具。
 * 与 Rust `arch-ir/src/code.rs` 保持同构口径，用于正文中内联 `@code(...)` 的实时分词、
 * 行号范围展示及 GitHub / 企业 GHE 链接构造。
 */
import type { CodeAnchorIr, WorkspaceIr } from '../types/arch';

export type InlineCodeSegment =
  | { kind: 'text'; text: string }
  | { kind: 'code'; raw: string; anchor: CodeAnchorIr };

function findMatchingParen(s: string, start: number): number {
  let depth = 1;
  let quote: string | null = null;
  let escaped = false;
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i];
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
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function unquoteArg(raw: string): string {
  const t = raw.trim();
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function parseLineSpec(
  spec: string,
  requireL: boolean
): { lineStart: number; lineEnd: number | null } | null {
  const re = requireL
    ? /^[Ll](\d+)(?:-[Ll]?(\d+))?$/
    : /^[Ll]?(\d+)(?:-[Ll]?(\d+))?$/;
  const m = spec.match(re);
  if (!m) return null;
  const start = Number.parseInt(m[1], 10);
  const end = m[2] ? Number.parseInt(m[2], 10) : null;
  if (!Number.isFinite(start) || start < 1) return null;
  if (end !== null && (!Number.isFinite(end) || end < start)) return null;
  return { lineStart: start, lineEnd: end !== null && end > start ? end : null };
}

function splitLineSuffix(input: string): {
  base: string;
  lineStart: number | null;
  lineEnd: number | null;
} {
  const hashIdx = input.lastIndexOf('#');
  if (hashIdx >= 0) {
    const parsed = parseLineSpec(input.slice(hashIdx + 1), true);
    if (parsed) {
      return { base: input.slice(0, hashIdx), ...parsed };
    }
  }
  const colonIdx = input.lastIndexOf(':');
  if (colonIdx >= 0) {
    const parsed = parseLineSpec(input.slice(colonIdx + 1), false);
    if (parsed) {
      return { base: input.slice(0, colonIdx), ...parsed };
    }
  }
  return { base: input, lineStart: null, lineEnd: null };
}

function basenameOf(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  const idx = trimmed.lastIndexOf('/');
  return idx >= 0 ? trimmed.slice(idx + 1) || trimmed : trimmed;
}

function normalizeRelPath(raw: string): string | null {
  const parts: string[] = [];
  for (const seg of raw.trim().replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return null;
    parts.push(seg);
  }
  return parts.length > 0 ? parts.join('/') : null;
}

function encodeUrlPath(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function buildBlobUrl(
  repoUrl: string,
  gitRef: string,
  relPath: string,
  lineStart: number | null,
  lineEnd: number | null
): string {
  const base = repoUrl.trim().replace(/\/+$/, '');
  const encodedRef = encodeUrlPath(gitRef.trim());
  const encodedPath = encodeUrlPath(relPath.replace(/^\/+/, ''));
  let url = `${base}/blob/${encodedRef}/${encodedPath}`;
  if (lineStart !== null && lineEnd !== null && lineEnd > lineStart) {
    url += `#L${lineStart}-L${lineEnd}`;
  } else if (lineStart !== null) {
    url += `#L${lineStart}`;
  }
  return url;
}

/** 格式化行号区间徽章文案（如 `L42` 或 `L42-L98`）。 */
export function formatCodeLineBadge(anchor: CodeAnchorIr): string | null {
  if (anchor.lineStart != null && anchor.lineEnd != null && anchor.lineEnd > anchor.lineStart) {
    return `L${anchor.lineStart}-L${anchor.lineEnd}`;
  }
  if (anchor.lineStart != null) {
    return `L${anchor.lineStart}`;
  }
  return null;
}

/** 结合工作区仓库配置解析单条代码锚点字符串（供正文内联 `@code(...)` 及旧数据兜底使用）。 */
export function resolveCodeAnchor(raw: string, meta?: WorkspaceIr['meta']): CodeAnchorIr {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { raw, label: '' };
  }

  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) {
    return { raw: trimmed, label: trimmed, url: null };
  }

  if (/^https?:\/\//i.test(trimmed) && !/\s/.test(trimmed)) {
    const hashIdx = trimmed.lastIndexOf('#');
    let urlNoHash = trimmed;
    let lineStart: number | null = null;
    let lineEnd: number | null = null;
    if (hashIdx >= 0) {
      const parsed = parseLineSpec(trimmed.slice(hashIdx + 1), true);
      if (parsed) {
        urlNoHash = trimmed.slice(0, hashIdx);
        lineStart = parsed.lineStart;
        lineEnd = parsed.lineEnd;
      }
    }
    const noQuery = urlNoHash.split('?')[0];
    const blobIdx = noQuery.indexOf('/blob/');
    let ref: string | null = null;
    let path: string | null = null;
    let label = basenameOf(noQuery);
    if (blobIdx >= 0) {
      const afterBlob = noQuery.slice(blobIdx + 6);
      const slashIdx = afterBlob.indexOf('/');
      if (slashIdx > 0 && slashIdx < afterBlob.length - 1) {
        ref = afterBlob.slice(0, slashIdx);
        path = afterBlob.slice(slashIdx + 1);
        label = basenameOf(path);
      }
    }
    return { raw: trimmed, label, repo: null, ref, path, lineStart, lineEnd, url: trimmed };
  }

  const { base, lineStart, lineEnd } = splitLineSuffix(trimmed);
  const repos = meta?.repos ?? {};

  // Explicit `alias[@ref]:rel/path`
  const colonIdx = base.indexOf(':');
  if (colonIdx > 0) {
    const lhs = base.slice(0, colonIdx);
    const rhs = base.slice(colonIdx + 1);
    const aliasMatch = lhs.match(/^([A-Za-z0-9_-]+)(?:@([^\s:]+))?$/);
    if (aliasMatch && rhs.length > 0 && !/\s/.test(rhs)) {
      const alias = aliasMatch[1];
      const refOverride = aliasMatch[2] ?? null;
      const repoDef = repos[alias];
      if (repoDef) {
        const gitRef = refOverride || repoDef.ref || 'main';
        const cleanRel = normalizeRelPath(rhs);
        const cleanRoot = repoDef.root ? normalizeRelPath(repoDef.root) : null;
        if (cleanRel) {
          const fullPath = cleanRoot ? `${cleanRoot}/${cleanRel}` : cleanRel;
          return {
            raw: trimmed,
            label: basenameOf(fullPath),
            repo: alias,
            ref: gitRef,
            path: fullPath,
            lineStart,
            lineEnd,
            url: buildBlobUrl(repoDef.url, gitRef, fullPath, lineStart, lineEnd),
          };
        }
      }
      return {
        raw: trimmed,
        label: basenameOf(rhs),
        repo: alias,
        ref: refOverride,
        path: rhs,
        lineStart,
        lineEnd,
        url: null,
      };
    }
  }

  // Implicit default repo for relative paths containing `/`
  const repoValues = Object.values(repos);
  const defaultRepo = repos.default ?? (repoValues.length === 1 ? repoValues[0] : undefined);
  if (defaultRepo && base.length > 0 && !base.startsWith('/') && !/\s/.test(base) && base.includes('/')) {
    const cleanRel = normalizeRelPath(base);
    const cleanRoot = defaultRepo.root ? normalizeRelPath(defaultRepo.root) : null;
    if (cleanRel) {
      const fullPath = cleanRoot ? `${cleanRoot}/${cleanRel}` : cleanRel;
      const gitRef = defaultRepo.ref || 'main';
      return {
        raw: trimmed,
        label: basenameOf(fullPath),
        repo: defaultRepo.name,
        ref: gitRef,
        path: fullPath,
        lineStart,
        lineEnd,
        url: buildBlobUrl(defaultRepo.url, gitRef, fullPath, lineStart, lineEnd),
      };
    }
  }

  if (lineStart !== null && base.length > 0 && !/\s/.test(base)) {
    return {
      raw: trimmed,
      label: basenameOf(base),
      path: base,
      lineStart,
      lineEnd,
      url: null,
    };
  }

  return { raw: trimmed, label: trimmed, url: null };
}

/** 从预编译 `codeRefs` 或原始 `code` 列表中返回统一的 `CodeAnchorIr[]`。 */
export function normalizeCodeAnchors(
  codeRefs: CodeAnchorIr[] | undefined,
  rawCode: string[] | undefined,
  meta?: WorkspaceIr['meta']
): CodeAnchorIr[] {
  if (codeRefs && codeRefs.length > 0) return codeRefs;
  if (!rawCode || rawCode.length === 0) return [];
  return rawCode.map((raw) => resolveCodeAnchor(raw, meta));
}

export function hasInlineCodeAnchors(text: string): boolean {
  return text.includes('@code(');
}

/** 将包含内联 `@code(...)` 的正文切分为普通文本与结构化代码锚点段。 */
export function splitTextWithCodeAnchors(
  text: string,
  meta?: WorkspaceIr['meta']
): InlineCodeSegment[] {
  if (!hasInlineCodeAnchors(text)) {
    return text.length > 0 ? [{ kind: 'text', text }] : [];
  }
  const segments: InlineCodeSegment[] = [];
  let cursor = 0;
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('@code(', i)) {
      const endParen = findMatchingParen(text, i + 6);
      if (endParen >= 0) {
        const inner = unquoteArg(text.slice(i + 6, endParen));
        if (inner.length > 0) {
          if (i > cursor) {
            segments.push({ kind: 'text', text: text.slice(cursor, i) });
          }
          segments.push({
            kind: 'code',
            raw: inner,
            anchor: resolveCodeAnchor(inner, meta),
          });
          cursor = endParen + 1;
          i = endParen + 1;
          continue;
        }
      }
    }
    i += 1;
  }
  if (cursor < text.length) {
    segments.push({ kind: 'text', text: text.slice(cursor) });
  }
  return segments;
}
