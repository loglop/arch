/**
 * 跨图反向引用（Backlinks）聚合工具。
 * 从工作区表格行的 `@ref(@diagram#element)` 自动反算每个图谱节点关联的表格明细，
 * 用于在画布卡片显示动态计数胶囊、在检视器展示关联清单，以及一键联动筛选表格。
 */
import type { DecisionValue, TableIr, TableRowIr, UiNodeIr, WorkspaceIr } from '../types/arch';
import { evalCondition } from './eval';

export interface TableBacklinkGroup {
  tableId: string;
  tableTitle: string;
  shortLabel: string;
  rows: TableRowIr[];
  activeCount: number;
}

/** 将冗长的表标题浓缩为适合画布胶囊的紧凑短名，完整标题保留在 Tooltip 中。 */
export function shortenTableLabel(title: string): string {
  let s = title
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/^(全量|全部|所有|完整)\s*/, '')
    .replace(/(平铺总表|全量清单|明细总表|约束契约表|与约束契约表|对比表|对照表|总表|清单|明细表|字典|矩阵)$/g, '')
    .trim();
  if (!s) s = title.trim();
  if (s.length > 9) {
    s = `${s.slice(0, 8)}…`;
  }
  return s;
}

/** 提取表格行前 2~3 个非徽章单元格，生成简明人类可读预览文本。 */
export function formatTableRowPreview(row: TableRowIr): string {
  const parts: string[] = [];
  for (const raw of row.cells) {
    const t = raw.trim();
    if (!t || /^\[[^\]]+\]$/.test(t)) continue;
    parts.push(t);
    if (parts.length >= 3) break;
  }
  if (parts.length === 0) return row.id;
  // 若第 1 列是分类、第 2 列是短编号、第 3 列是名称，优先展示「编号 · 名称」
  if (parts.length >= 3 && parts[1].length <= 12 && parts[0].length > 2) {
    return `${parts[1]} · ${parts[2]}`;
  }
  return parts.slice(0, 2).join(' · ');
}

function collectGroupsForNode(
  tables: TableIr[],
  diagramId: string,
  nodeId: string,
  decisions: Record<string, DecisionValue>,
  nodeActive: boolean
): TableBacklinkGroup[] {
  const groups: TableBacklinkGroup[] = [];
  for (const tb of tables) {
    const matchedAll: TableRowIr[] = [];
    const matchedActive: TableRowIr[] = [];
    for (const row of tb.rows) {
      if (!row.refs.some((rf) => rf.diagram === diagramId && rf.element === nodeId)) continue;
      matchedAll.push(row);
      if (evalCondition(row.when, decisions)) {
        matchedActive.push(row);
      }
    }
    if (matchedAll.length === 0) continue;
    // 激活节点仅计当前激活行；未激活（ghost）分支若无激活行，展示其定义行以便对比评估影响面
    const chosen = nodeActive
      ? matchedActive
      : matchedActive.length > 0
        ? matchedActive
        : matchedAll;
    if (chosen.length === 0) continue;
    groups.push({
      tableId: tb.id,
      tableTitle: tb.title,
      shortLabel: shortenTableLabel(tb.title),
      rows: chosen,
      activeCount: matchedActive.length,
    });
  }
  return groups;
}

/** 为整张图谱构建 nodeId -> TableBacklinkGroup[] 索引。 */
export function buildGraphBacklinkIndex(
  ir: WorkspaceIr,
  graphId: string,
  decisions: Record<string, DecisionValue>
): Map<string, TableBacklinkGroup[]> {
  const index = new Map<string, TableBacklinkGroup[]>();
  const graph = ir.graphs.find((g) => g.id === graphId);
  if (!graph || ir.tables.length === 0) return index;

  for (const node of graph.nodes) {
    const nodeActive = evalCondition(node.when, decisions);
    const groups = collectGroupsForNode(ir.tables, graphId, node.id, decisions, nodeActive);
    if (groups.length > 0) {
      index.set(node.id, groups);
    }
  }
  return index;
}

/** 计算单个图谱/原型节点的表格反向引用分组（供检视器使用）。 */
export function computeNodeBacklinks(
  ir: WorkspaceIr,
  graphId: string,
  nodeId: string,
  decisions: Record<string, DecisionValue>,
  nodeActive: boolean
): TableBacklinkGroup[] {
  return collectGroupsForNode(ir.tables, graphId, nodeId, decisions, nodeActive);
}

/** 为 UI 原型图谱构建 elemId (screen/node) -> TableBacklinkGroup[] 索引。 */
export function buildUiBacklinkIndex(
  ir: WorkspaceIr,
  uiId: string,
  decisions: Record<string, DecisionValue>
): Map<string, TableBacklinkGroup[]> {
  const index = new Map<string, TableBacklinkGroup[]>();
  const ui = (ir.uis ?? []).find((u) => u.id === uiId);
  if (!ui || ir.tables.length === 0) return index;

  const visitNodes = (nodes: UiNodeIr[], parentActive: boolean) => {
    for (const node of nodes) {
      const active = parentActive && evalCondition(node.when, decisions);
      const groups = collectGroupsForNode(ir.tables, uiId, node.id, decisions, active);
      if (groups.length > 0) index.set(node.id, groups);
      if (node.children.length > 0) visitNodes(node.children, active);
    }
  };

  for (const sc of ui.screens) {
    const active = evalCondition(sc.when, decisions);
    const groups = collectGroupsForNode(ir.tables, uiId, sc.id, decisions, active);
    if (groups.length > 0) index.set(sc.id, groups);
    visitNodes(sc.children, active);
  }
  return index;
}
