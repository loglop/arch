/**
 * 跨图引用（RefTarget）的人类可读解析器。
 * 统一将 diagram_id / element_id 还原为目标图谱中文名、元素标题、类型图标及分层短标签，
 * 避免画布卡片、表格引用列、检视器与文档内联芯片裸露内部 ID 或出现多个同名「图」按钮。
 */
import type { ComponentType } from 'react';
import {
  Browsers,
  Database,
  FileText,
  FlowArrow,
  Graph,
  LinkSimple,
  Table as TableIcon,
  Timer,
} from '@phosphor-icons/react';
import type { DocBlockIr, RefTarget, TableIr, TableRowIr, WorkspaceIr } from '../types/arch';
import { findUiElement, uiNodeDisplayTitle } from './eval';
import { formatMessage, getActiveLocale, type Locale } from './i18n';

export type RefKind = 'graph' | 'timeline' | 'table' | 'er' | 'sequence' | 'doc' | 'ui' | 'other';

export interface RefIconProps {
  size?: number;
  className?: string;
  'aria-hidden'?: boolean | 'true' | 'false';
}

export interface ResolvedRefDisplay {
  kind: RefKind;
  Icon: ComponentType<RefIconProps>;
  diagramTitle: string;
  diagramShort: string;
  elementTitle: string | null;
  /** 卡片芯片主文案（不含尾部固定后缀） */
  chipMain: string;
  /** 卡片芯片不可截断的后缀（如表格行编号 "· #13"） */
  chipSuffix: string | null;
  /** 表格操作列短标签（消除同类型多图撞名） */
  tableActionLabel: string;
  /** 侧栏检视器完整短标签 */
  inspectorLabel: string;
  /** Tooltip 主行 */
  tooltipTitle: string;
  /** Tooltip 目标元素明细行 */
  tooltipDetail: string | null;
  /** 原始引用锚点（供研发溯源对照） */
  rawRef: string;
}

const BADGE_CELL_RE = /^\[[^\]]+\]$/;
const CODE_COL_RE = /编号|序号|代码|\bid\b|\bno\.?\b|#/i;
const NAME_COL_RE = /名称|名字|名|标题|模块|任务|标签|选项|实体|字段|内容|项目/i;
const LEADING_FILLER_RE = /^(?:全量相关|全量|相关|核心|所有|全部|的|与|及|[·\-—:\s])+/;

function stripParens(text: string): string {
  return text
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function commonPrefixLength(strings: string[]): number {
  if (strings.length < 2) return 0;
  const first = strings[0];
  let len = first.length;
  for (let i = 1; i < strings.length; i++) {
    const cur = strings[i];
    len = Math.min(len, cur.length);
    for (let j = 0; j < len; j++) {
      if (first[j] !== cur[j]) {
        len = j;
        break;
      }
    }
    if (len === 0) break;
  }
  return len;
}

/** 结合同类兄弟视图标题，自动剥离括号附注与共享泛化前缀，生成短且有区分度的视图短名。 */
function shortenDiagramTitle(title: string, siblingTitles: string[]): string {
  const cleaned = stripParens(title) || title.trim();
  const cleanedSiblings = siblingTitles.map((s) => stripParens(s) || s.trim()).filter(Boolean);

  let result = cleaned;
  if (cleanedSiblings.length >= 2) {
    const prefixLen = commonPrefixLength(cleanedSiblings);
    if (prefixLen >= 2) {
      const canStripAll = cleanedSiblings.every((s) => s.slice(prefixLen).trim().length >= 3);
      if (canStripAll) {
        result = result.slice(prefixLen).trim();
      }
    }
  }

  const withoutFiller = result.replace(LEADING_FILLER_RE, '').trim();
  if (withoutFiller.length >= 2) {
    result = withoutFiller;
  }
  return result || cleaned;
}

function findDocBlock(blocks: DocBlockIr[], id: string): DocBlockIr | null {
  for (const b of blocks) {
    if (b.id === id) return b;
    if (b.children && b.children.length > 0) {
      const hit = findDocBlock(b.children, id);
      if (hit) return hit;
    }
  }
  return null;
}

function extractTableRowInfo(table: TableIr, row: TableRowIr): {
  code: string | null;
  name: string | null;
  fullTitle: string;
} {
  let code: string | null = null;
  let name: string | null = null;

  table.columns.forEach((col, idx) => {
    const raw = (row.cells[idx] ?? '').trim();
    if (!raw || BADGE_CELL_RE.test(raw)) return;
    if (!code && CODE_COL_RE.test(col) && raw.length <= 20) {
      code = raw;
      return;
    }
    if (!name && NAME_COL_RE.test(col)) {
      name = stripParens(raw) || raw;
    }
  });

  if (!name) {
    for (let i = 0; i < row.cells.length; i++) {
      const raw = (row.cells[i] ?? '').trim();
      if (!raw || BADGE_CELL_RE.test(raw) || raw === code) continue;
      name = stripParens(raw) || raw;
      break;
    }
  }

  const fullTitle = [code, name].filter(Boolean).join(' ') || row.id;
  return { code, name, fullTitle };
}

function extractErEntityShort(title: string): string {
  const parts = title.split('·').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return parts[parts.length - 1];
  }
  return stripParens(title) || title;
}

function defaultKindLabel(kind: RefKind, locale: Locale): string {
  switch (kind) {
    case 'graph':
      return formatMessage(locale, 'ref.kindGraph');
    case 'timeline':
      return formatMessage(locale, 'ref.kindTimeline');
    case 'table':
      return formatMessage(locale, 'ref.kindTable');
    case 'er':
      return formatMessage(locale, 'ref.kindEr');
    case 'sequence':
      return formatMessage(locale, 'ref.kindSequence');
    case 'doc':
      return formatMessage(locale, 'ref.kindDoc');
    case 'ui':
      return formatMessage(locale, 'ref.kindUi');
    default:
      return formatMessage(locale, 'ref.kindOther');
  }
}

export function resolveRefDisplay(
  ref: RefTarget,
  ir: WorkspaceIr,
  siblingRefs?: RefTarget[],
  locale: Locale = getActiveLocale()
): ResolvedRefDisplay {
  const rawRef = ref.element ? `@${ref.diagram}#${ref.element}` : `@${ref.diagram}`;

  let kind: RefKind = 'other';
  let Icon: ComponentType<RefIconProps> = LinkSimple;
  let diagramTitle = ref.diagram;
  let siblingTitles: string[] = [];
  let sameKindCount = 1;
  let elementTitle: string | null = null;
  let chipMainOverride: string | null = null;
  let chipSuffix: string | null = null;

  const g = ir.graphs.find((x) => x.id === ref.diagram);
  const t = !g ? ir.timelines.find((x) => x.id === ref.diagram) : undefined;
  const tb = !g && !t ? ir.tables.find((x) => x.id === ref.diagram) : undefined;
  const er = !g && !t && !tb ? ir.ers.find((x) => x.id === ref.diagram) : undefined;
  const seq = !g && !t && !tb && !er ? ir.sequences.find((x) => x.id === ref.diagram) : undefined;
  const doc = !g && !t && !tb && !er && !seq ? ir.docs.find((x) => x.id === ref.diagram) : undefined;
  const ui =
    !g && !t && !tb && !er && !seq && !doc
      ? (ir.uis ?? []).find((x) => x.id === ref.diagram)
      : undefined;

  if (g) {
    kind = 'graph';
    Icon = Graph;
    diagramTitle = g.title;
    siblingTitles = ir.graphs.map((x) => x.title);
    sameKindCount = ir.graphs.length;
    if (ref.element) {
      const node = g.nodes.find((n) => n.id === ref.element);
      const group = !node ? g.groups.find((gr) => gr.id === ref.element) : undefined;
      elementTitle = node?.title ?? group?.title ?? ref.element;
    }
  } else if (t) {
    kind = 'timeline';
    Icon = Timer;
    diagramTitle = t.title;
    siblingTitles = ir.timelines.map((x) => x.title);
    sameKindCount = ir.timelines.length;
    if (ref.element) {
      for (const lane of t.lanes) {
        const bar = lane.bars.find((b) => b.id === ref.element);
        if (bar) {
          elementTitle = bar.title;
          break;
        }
        if (lane.id === ref.element) {
          elementTitle = lane.title;
          break;
        }
      }
      if (!elementTitle) {
        const ms = t.milestones.find((m) => m.id === ref.element);
        elementTitle = ms?.title ?? ref.element;
      }
    }
  } else if (tb) {
    kind = 'table';
    Icon = TableIcon;
    diagramTitle = tb.title;
    siblingTitles = ir.tables.map((x) => x.title);
    sameKindCount = ir.tables.length;
    if (ref.element) {
      const row = tb.rows.find((r) => r.id === ref.element);
      if (row) {
        const info = extractTableRowInfo(tb, row);
        elementTitle = info.fullTitle;
        if (info.code) {
          chipSuffix = `· ${info.code}`;
        } else if (info.name) {
          chipSuffix = `· ${info.name}`;
        }
      } else {
        elementTitle = ref.element;
      }
    }
  } else if (er) {
    kind = 'er';
    Icon = Database;
    diagramTitle = er.title;
    siblingTitles = ir.ers.map((x) => x.title);
    sameKindCount = ir.ers.length;
    if (ref.element) {
      const ent = er.entities.find((e) => e.id === ref.element);
      elementTitle = ent?.title ?? ref.element;
      if (ent) {
        chipMainOverride = extractErEntityShort(ent.title);
      }
    }
  } else if (seq) {
    kind = 'sequence';
    Icon = FlowArrow;
    diagramTitle = seq.title;
    siblingTitles = ir.sequences.map((x) => x.title);
    sameKindCount = ir.sequences.length;
    if (ref.element) {
      const p = seq.participants.find((x) => x.id === ref.element);
      elementTitle = p?.title ?? ref.element;
    }
  } else if (doc) {
    kind = 'doc';
    Icon = FileText;
    diagramTitle = doc.title;
    siblingTitles = ir.docs.map((x) => x.title);
    sameKindCount = ir.docs.length;
    if (ref.element) {
      const blk = findDocBlock(doc.blocks, ref.element);
      elementTitle = blk?.title ?? ref.element;
    }
  } else if (ui) {
    kind = 'ui';
    Icon = Browsers;
    diagramTitle = ui.title;
    siblingTitles = (ir.uis ?? []).map((x) => x.title);
    sameKindCount = (ir.uis ?? []).length;
    if (ref.element) {
      const hit = findUiElement(ui, ref.element);
      if (hit?.type === 'screen') {
        elementTitle = hit.screen.title;
      } else if (hit?.type === 'node') {
        elementTitle = uiNodeDisplayTitle(hit.node);
      } else {
        elementTitle = ref.element;
      }
    }
  }

  const diagramShort = shortenDiagramTitle(diagramTitle, siblingTitles);

  // 卡片芯片文案：表格保留「表短名 + 固定编号后缀」，其余有元素时直接展示元素中文名
  let chipMain: string;
  if (kind === 'table') {
    chipMain = diagramShort;
  } else if (chipMainOverride) {
    chipMain = chipMainOverride;
  } else if (elementTitle) {
    chipMain = elementTitle;
  } else {
    chipMain = diagramShort;
  }

  // 表格操作列短标签：同图多元素区分元素名；同类多图区分图谱短名；唯一图用简洁类型名
  const sameDiagramSiblings = siblingRefs
    ? siblingRefs.filter((s) => s.diagram === ref.diagram).length
    : 1;
  let tableActionLabel: string;
  if (sameDiagramSiblings > 1 && elementTitle) {
    tableActionLabel = chipMainOverride ?? elementTitle;
  } else if (sameKindCount > 1) {
    tableActionLabel = diagramShort;
  } else {
    tableActionLabel = defaultKindLabel(kind, locale);
  }

  const inspectorLabel = elementTitle ? `${diagramShort} · ${elementTitle}` : diagramTitle;
  const tooltipTitle = formatMessage(locale, 'ref.jumpTo', { title: diagramTitle });
  const tooltipDetail = elementTitle;

  return {
    kind,
    Icon,
    diagramTitle,
    diagramShort,
    elementTitle,
    chipMain,
    chipSuffix,
    tableActionLabel,
    inspectorLabel,
    tooltipTitle,
    tooltipDetail,
    rawRef,
  };
}
