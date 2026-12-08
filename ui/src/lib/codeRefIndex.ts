/**
 * 工作区通用编号引用索引与正文分词器。
 * 从任意工作区的表格编号列与图谱节点标题自动提取结构化编号，
 * 支持正文内显式 `@diagram#element` 与高信号编号（含 `#8/#12`、`No.14~16` 简写）的零硬编码解析。
 */
import type {
  ConditionExpr,
  DecisionValue,
  GraphIr,
  NodeIr,
  RefTarget,
  TableIr,
  TableRowIr,
  WorkspaceIr,
} from '../types/arch';
import { evalCondition } from './eval';

export interface CodeRefDetailField {
  label: string;
  value: string;
}

export interface CodeRefEntry {
  /** 标准化查询键（小写、去多余空白） */
  key: string;
  /** 展示用编号（如 `#4`、`No.24`、`Step 0.3`、`T_ORD`） */
  code: string;
  refTarget: RefTarget;
  kind: 'table_row' | 'node';
  /** 所属图谱或表格标题 */
  sourceTitle: string;
  /** 人类可读的目标名称 */
  title: string;
  /** 状态/类型徽章（若存在） */
  badge: string | null;
  /** 悬浮预览卡片展示的关键明细字段（最多 3 条） */
  details: CodeRefDetailField[];
  /** 条件表达式，用于在多分支同名编号中优先匹配当前激活项 */
  when: ConditionExpr | null;
  /** 该条目自身声明的跨图引用（用于判定图/表同义条目消歧） */
  linkedTargets: RefTarget[];
}

export interface CodeRefIndex {
  byKey: Map<string, CodeRefEntry[]>;
}

export type InlineRefSegment =
  | { kind: 'text'; text: string }
  | { kind: 'explicit'; raw: string; refTarget: RefTarget }
  | { kind: 'code'; text: string; entry: CodeRefEntry };

export interface InlineRefContext {
  decisions?: Record<string, DecisionValue>;
  /** 当前元素已声明关联的目标图谱/表格 ID，用于同名编号消歧 */
  preferredDiagrams?: ReadonlySet<string>;
  /** 当前所处元素标识，避免正文中的自身编号产生自跳转 */
  currentTarget?: { diagram: string; element: string };
}

const BADGE_CELL_RE = /^\[([^\]]+)\]$/;
const CODE_COL_RE = /编号|序号|代码|键名|\bkey\b|\bid\b|\bno\.?\b|#/i;
const NAME_COL_RE = /名称|名字|名|标题|模块|任务|标签|选项|实体|字段|内容|项目/i;

/** 仅允许高信号结构化编号入索引，避免把普通数字、年份或常见英文词误判为引用。 */
const STRICT_INDEXABLE_CODE_RE =
  /^(?:#\d+|No\.\s*\d+|Step\s+\d+(?:\.\d+)?|[A-Z][A-Z0-9]*_[A-Z0-9_]+|[A-Z][A-Z0-9]{1,8}-\d+|[A-Z]\d+(?:\.\d+)?)$/;

/** 从标题或首列前缀中抽取结构化编号（例如 `"#4 拉取合同"` → `"#4"`、`"M1 双开关"` → `"M1"`）。 */
const LEADING_CODE_PREFIX_RE =
  /^(#\d+|No\.\s*\d+|Step\s+\d+(?:\.\d+)?|[A-Z][A-Z0-9]*_[A-Z0-9_]+|[A-Z][A-Z0-9]{1,8}-\d+|[A-Z]\d+(?:\.\d+)?)(?=[\s:：·\-—(（]|$)/;

/** 正文内显式引用与高信号编号匹配：优先匹配显式 `@diagram#element`，其次匹配复合/单个编号。 */
const INLINE_TOKEN_RE =
  /(@[A-Za-z0-9_-]+(?:#[A-Za-z0-9_-]+)?)|((?<![A-Za-z0-9_])(?:No\.\s*\d+(?:\s*[~/,、\-]\s*(?:No\.\s*)?\d+)*|#\d+|Step\s+\d+(?:\.\d+)?|[A-Z][A-Z0-9]*_[A-Z0-9_]+|[A-Z][A-Z0-9]{1,8}-\d+|[A-Z]\d+)(?![A-Za-z0-9_]))/g;

const indexCache = new WeakMap<WorkspaceIr, CodeRefIndex>();

function normalizeKey(raw: string): string {
  return raw
    .trim()
    .replace(/^no\.\s*/i, 'no.')
    .replace(/^step\s+/i, 'step ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function canonicalCodeDisplay(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (/^no\.\s*/i.test(trimmed)) {
    return `No.${trimmed.replace(/^no\.\s*/i, '')}`;
  }
  if (/^step\s+/i.test(trimmed)) {
    return `Step ${trimmed.replace(/^step\s+/i, '')}`;
  }
  return trimmed;
}

function isIndexableCode(raw: string): boolean {
  return STRICT_INDEXABLE_CODE_RE.test(raw.trim());
}

function extractLeadingCode(text: string): string | null {
  const trimmed = text.trim();
  const match = trimmed.match(LEADING_CODE_PREFIX_RE);
  if (!match) return null;
  const code = match[1].trim();
  return isIndexableCode(code) ? canonicalCodeDisplay(code) : null;
}

function buildTableRowEntry(table: TableIr, row: TableRowIr, codeColIdx: number): CodeRefEntry | null {
  const rawCell = (row.cells[codeColIdx] ?? '').trim();
  if (!rawCell || BADGE_CELL_RE.test(rawCell)) return null;

  const code = isIndexableCode(rawCell)
    ? canonicalCodeDisplay(rawCell)
    : extractLeadingCode(rawCell);
  if (!code) return null;

  let badge: string | null = null;
  let name: string | null = null;
  const details: CodeRefDetailField[] = [];

  // 若编号列同时包含名称（如 "M1 双开关直查库"），顺带截出名称部分
  if (rawCell.length > code.length) {
    const rest = rawCell.slice(code.length).replace(/^[\s:：·\-—]+/, '').trim();
    if (rest) name = rest;
  }

  table.columns.forEach((col, idx) => {
    const val = (row.cells[idx] ?? '').trim();
    if (!val || idx === codeColIdx) return;
    const bm = val.match(BADGE_CELL_RE);
    if (bm) {
      if (!badge) badge = bm[1];
      return;
    }
    if (!name && NAME_COL_RE.test(col)) {
      name = val;
      return;
    }
    if (details.length < 3) {
      details.push({ label: col, value: val });
    }
  });

  if (!name && details.length > 0) {
    const first = details.shift()!;
    name = first.value;
  }

  return {
    key: normalizeKey(code),
    code,
    refTarget: { diagram: table.id, element: row.id },
    kind: 'table_row',
    sourceTitle: table.title,
    title: name ? `${code} · ${name}` : code,
    badge,
    details,
    when: row.when ?? null,
    linkedTargets: row.refs,
  };
}

function buildGraphNodeEntry(graph: GraphIr, node: NodeIr): CodeRefEntry | null {
  const code = extractLeadingCode(node.title);
  if (!code) return null;

  const details: CodeRefDetailField[] = [];
  if (node.sub) {
    details.push({ label: '', value: node.sub });
  }
  for (const m of node.meta) {
    if (details.length >= 3) break;
    details.push({ label: m.key, value: m.value });
  }
  if (details.length < 3 && node.note) {
    details.push({ label: '', value: node.note });
  }

  return {
    key: normalizeKey(code),
    code,
    refTarget: { diagram: graph.id, element: node.id },
    kind: 'node',
    sourceTitle: graph.title,
    title: node.title,
    badge: node.badges[0] ?? null,
    details,
    when: node.when ?? null,
    linkedTargets: node.links,
  };
}

function addEntry(byKey: Map<string, CodeRefEntry[]>, entry: CodeRefEntry): void {
  const list = byKey.get(entry.key);
  if (list) {
    list.push(entry);
  } else {
    byKey.set(entry.key, [entry]);
  }
}

/** 为指定 WorkspaceIr 构建（或命中缓存获取）通用编号引用索引。 */
export function getCodeRefIndex(ir: WorkspaceIr): CodeRefIndex {
  const cached = indexCache.get(ir);
  if (cached) return cached;

  const byKey = new Map<string, CodeRefEntry[]>();

  for (const table of ir.tables) {
    let codeColIdx = table.columns.findIndex((col) => CODE_COL_RE.test(col));
    if (codeColIdx < 0 && table.columns.length > 0) {
      // 兜底检查首列是否普遍以结构化编号开头（如 Step 0.1、M1）
      const hits = table.rows.filter((r) => Boolean(extractLeadingCode(r.cells[0] ?? ''))).length;
      if (hits > 0 && hits >= Math.ceil(table.rows.length * 0.5)) {
        codeColIdx = 0;
      }
    }
    if (codeColIdx < 0) continue;

    for (const row of table.rows) {
      const entry = buildTableRowEntry(table, row, codeColIdx);
      if (entry) addEntry(byKey, entry);
    }
  }

  for (const graph of ir.graphs) {
    for (const node of graph.nodes) {
      const entry = buildGraphNodeEntry(graph, node);
      if (entry) addEntry(byKey, entry);
    }
  }

  const index: CodeRefIndex = { byKey };
  indexCache.set(ir, index);
  return index;
}

function isSameRef(a: RefTarget, b: RefTarget): boolean {
  return a.diagram === b.diagram && (a.element ?? null) === (b.element ?? null);
}

function areEntriesCrossLinked(entries: CodeRefEntry[]): boolean {
  if (entries.length < 2) return false;
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = 0; j < entries.length; j += 1) {
      if (i === j) continue;
      if (entries[i].linkedTargets.some((lk) => isSameRef(lk, entries[j].refTarget))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 按上下文安全解析单个编号候选。
 * 优先级：激活态过滤 → 当前元素显式关联视图消歧 → 跨图同义互链优先取图节点（若已在同图则取表格行）；
 * 无法消除歧义或命中自身元素时返回 null，杜绝错链与自链。
 */
export function resolveCodeRef(
  rawCode: string,
  index: CodeRefIndex,
  ctx?: InlineRefContext
): CodeRefEntry | null {
  const candidates = index.byKey.get(normalizeKey(rawCode));
  if (!candidates || candidates.length === 0) return null;

  let pool = candidates;
  if (ctx?.decisions && pool.length > 1) {
    const activeOnly = pool.filter((e) => evalCondition(e.when, ctx.decisions!));
    if (activeOnly.length > 0) {
      pool = activeOnly;
    }
  }

  let resolved: CodeRefEntry | null = null;
  if (pool.length === 1) {
    resolved = pool[0];
  } else {
    if (ctx?.preferredDiagrams && ctx.preferredDiagrams.size > 0) {
      const preferred = pool.filter((e) => ctx.preferredDiagrams!.has(e.refTarget.diagram));
      if (preferred.length === 1) {
        resolved = preferred[0];
      }
    }
    if (!resolved && areEntriesCrossLinked(pool)) {
      const currentDiagram = ctx?.currentTarget?.diagram;
      const otherView = currentDiagram
        ? pool.filter((e) => e.refTarget.diagram !== currentDiagram)
        : pool;
      const pickPool = otherView.length > 0 ? otherView : pool;
      resolved = pickPool.find((e) => e.kind === 'node') ?? pickPool[0];
    }
  }

  if (!resolved) return null;
  if (
    ctx?.currentTarget &&
    resolved.refTarget.diagram === ctx.currentTarget.diagram &&
    resolved.refTarget.element === ctx.currentTarget.element
  ) {
    return null;
  }
  return resolved;
}

/** 拆解 `No.14~16`、`No.27/28/30`、`No.19~22/25/26` 等带公共前缀的复合编号，逐项解析为独立片段。 */
function expandNoSeries(
  rawSeries: string,
  index: CodeRefIndex,
  ctx?: InlineRefContext
): InlineRefSegment[] | null {
  const parts = rawSeries.split(/(\s*[~/,、\-]\s*)/);
  if (parts.length <= 1) return null;

  const segments: InlineRefSegment[] = [];
  let matchedAny = false;

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      segments.push({ kind: 'text', text: part });
      continue;
    }
    const lookupKey = /^no\./i.test(part.trim()) ? part.trim() : `No.${part.trim()}`;
    const entry = resolveCodeRef(lookupKey, index, ctx);
    if (entry) {
      matchedAny = true;
      segments.push({ kind: 'code', text: part, entry });
    } else {
      segments.push({ kind: 'text', text: part });
    }
  }

  return matchedAny ? segments : null;
}

/** 将正文切分为普通文本、显式 `@diagram#element` 引用与自动识别的编号引用片段。 */
export function tokenizeInlineRefs(
  text: string,
  ir: WorkspaceIr,
  ctx?: InlineRefContext
): InlineRefSegment[] {
  if (!text) return [];
  const index = getCodeRefIndex(ir);
  const out: InlineRefSegment[] = [];
  let cursor = 0;

  INLINE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    const start = match.index;
    const full = match[0];

    if (match[1]) {
      const em = full.match(/^@([A-Za-z0-9_-]+)(?:#([A-Za-z0-9_-]+))?$/);
      if (em) {
        if (start > cursor) {
          out.push({ kind: 'text', text: text.slice(cursor, start) });
        }
        out.push({
          kind: 'explicit',
          raw: full,
          refTarget: { diagram: em[1], element: em[2] ?? null },
        });
        cursor = start + full.length;
      }
      continue;
    }

    if (match[2]) {
      if (/^No\./i.test(full) && /[~/,、\-]/.test(full)) {
        const expanded = expandNoSeries(full, index, ctx);
        if (expanded) {
          if (start > cursor) {
            out.push({ kind: 'text', text: text.slice(cursor, start) });
          }
          out.push(...expanded);
          cursor = start + full.length;
        }
        continue;
      }

      const entry = resolveCodeRef(full, index, ctx);
      if (entry) {
        if (start > cursor) {
          out.push({ kind: 'text', text: text.slice(cursor, start) });
        }
        out.push({ kind: 'code', text: full, entry });
        cursor = start + full.length;
      }
    }
  }

  if (cursor < text.length) {
    out.push({ kind: 'text', text: text.slice(cursor) });
  }
  return out;
}
