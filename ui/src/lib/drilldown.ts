/**
 * 节点子图下钻（drilldown）索引、面包屑推导与大纲嵌套辅助模块。
 * 保持子图与父图独立编译和工量隔离，同时提供一致的双向导航与防环保护。
 */

import type { GraphIr, RefTarget, WorkspaceIr } from '../types/arch';
import type { WorkbenchItemKind } from '../components/SplitWorkbench';

export interface DiagramMeta {
  kind: WorkbenchItemKind;
  id: string;
  title: string;
}

export interface DrilldownParentEdge {
  parentGraphId: string;
  parentGraphTitle: string;
  parentNodeId: string;
  parentNodeTitle: string;
}

export interface DrilldownStep {
  fromKind: WorkbenchItemKind;
  fromDiagramId: string;
  fromDiagramTitle: string;
  fromNodeId: string;
  fromNodeTitle: string;
  toKind: WorkbenchItemKind;
  toDiagramId: string;
  toDiagramTitle: string;
}

export interface GraphOutlineNode {
  graph: GraphIr;
  parentNodeTitle?: string;
  children: GraphOutlineNode[];
  descendantCount: number;
}

/** 按图谱 ID 解析其在工作区中的类型与标题。 */
export function resolveDiagramMeta(ir: WorkspaceIr, diagramId: string): DiagramMeta | null {
  const g = ir.graphs.find((x) => x.id === diagramId);
  if (g) return { kind: 'graph', id: g.id, title: g.title };
  const t = ir.timelines.find((x) => x.id === diagramId);
  if (t) return { kind: 'timeline', id: t.id, title: t.title };
  const e = ir.ers.find((x) => x.id === diagramId);
  if (e) return { kind: 'er', id: e.id, title: e.title };
  const s = ir.sequences.find((x) => x.id === diagramId);
  if (s) return { kind: 'sequence', id: s.id, title: s.title };
  const tb = ir.tables.find((x) => x.id === diagramId);
  if (tb) return { kind: 'table', id: tb.id, title: tb.title };
  const d = ir.docs.find((x) => x.id === diagramId);
  if (d) return { kind: 'doc', id: d.id, title: d.title };
  const bd = (ir.boards ?? []).find((x) => x.id === diagramId);
  if (bd) return { kind: 'board', id: bd.id, title: bd.title };
  const ui = (ir.uis ?? []).find((x) => x.id === diagramId);
  if (ui) return { kind: 'ui', id: ui.id, title: ui.title };
  return null;
}

/** 解析下钻引用的目标展示名称与元素规模提示（用于在卡片底栏直观展示子图信息）。 */
export function resolveDrilldownLabel(
  ir: WorkspaceIr,
  ref: RefTarget
): { kind: WorkbenchItemKind; title: string; count?: number } | null {
  const g = ir.graphs.find((x) => x.id === ref.diagram);
  if (g) return { kind: 'graph', title: g.title, count: g.nodes.length };
  const tb = ir.tables.find((x) => x.id === ref.diagram);
  if (tb) return { kind: 'table', title: tb.title, count: tb.rows.length };
  const s = ir.sequences.find((x) => x.id === ref.diagram);
  if (s) return { kind: 'sequence', title: s.title, count: s.steps.length };
  const e = ir.ers.find((x) => x.id === ref.diagram);
  if (e) return { kind: 'er', title: e.title, count: e.entities.length };
  const t = ir.timelines.find((x) => x.id === ref.diagram);
  if (t) return { kind: 'timeline', title: t.title };
  const d = ir.docs.find((x) => x.id === ref.diagram);
  if (d) return { kind: 'doc', title: d.title };
  const bd = (ir.boards ?? []).find((x) => x.id === ref.diagram);
  if (bd) return { kind: 'board', title: bd.title };
  const ui = (ir.uis ?? []).find((x) => x.id === ref.diagram);
  if (ui) return { kind: 'ui', title: ui.title, count: ui.screens.length };
  return null;
}

/**
 * 构建 `targetDiagramId -> 上级节点列表` 的反向索引。
 * 用于直接打开子图（未经点击下钻）时也能反推出上级入口并一键返回。
 */
export function buildDrilldownParentMap(ir: WorkspaceIr): Map<string, DrilldownParentEdge[]> {
  const map = new Map<string, DrilldownParentEdge[]>();
  for (const g of ir.graphs) {
    for (const n of g.nodes) {
      if (!n.drilldown) continue;
      const targetId = n.drilldown.diagram;
      if (targetId === g.id) continue;
      const list = map.get(targetId) ?? [];
      if (!list.some((x) => x.parentGraphId === g.id && x.parentNodeId === n.id)) {
        list.push({
          parentGraphId: g.id,
          parentGraphTitle: g.title,
          parentNodeId: n.id,
          parentNodeTitle: n.title,
        });
        map.set(targetId, list);
      }
    }
  }
  return map;
}

/**
 * 若当前浏览位置无显式交互下钻栈，则按静态父索引向上追溯祖先链（含防环保护）。
 */
export function deriveStaticBreadcrumbTrail(
  ir: WorkspaceIr,
  targetKind: WorkbenchItemKind,
  targetId: string,
  parentMap: Map<string, DrilldownParentEdge[]>
): DrilldownStep[] {
  const steps: DrilldownStep[] = [];
  const visited = new Set<string>([targetId]);
  let curId = targetId;
  let curKind = targetKind;

  for (let depth = 0; depth < 8; depth += 1) {
    const parents = parentMap.get(curId);
    const parent = parents?.[0];
    if (!parent || visited.has(parent.parentGraphId)) break;
    visited.add(parent.parentGraphId);
    const curMeta = resolveDiagramMeta(ir, curId);
    steps.unshift({
      fromKind: 'graph',
      fromDiagramId: parent.parentGraphId,
      fromDiagramTitle: parent.parentGraphTitle,
      fromNodeId: parent.parentNodeId,
      fromNodeTitle: parent.parentNodeTitle,
      toKind: curKind,
      toDiagramId: curId,
      toDiagramTitle: curMeta?.title ?? curId,
    });
    curId = parent.parentGraphId;
    curKind = 'graph';
  }
  return steps;
}

/**
 * 构建侧栏图谱递归层级大纲树：将通过 `drilldown` 挂载的子图嵌套到首个父图 `children` 下，
 * 默认由侧栏折叠收起；对循环互指图提供防环与兜底保留。
 */
export function buildGraphOutlineTree(ir: WorkspaceIr): GraphOutlineNode[] {
  const graphById = new Map(ir.graphs.map((g) => [g.id, g]));
  const childrenByParent = new Map<string, { childId: string; nodeTitle: string }[]>();
  const hasParent = new Set<string>();

  for (const g of ir.graphs) {
    for (const n of g.nodes) {
      const targetId = n.drilldown?.diagram;
      if (!targetId || targetId === g.id || !graphById.has(targetId)) continue;
      if (!hasParent.has(targetId)) {
        hasParent.add(targetId);
        const list = childrenByParent.get(g.id) ?? [];
        list.push({ childId: targetId, nodeTitle: n.title });
        childrenByParent.set(g.id, list);
      }
    }
  }

  const visited = new Set<string>();

  const buildNode = (g: GraphIr, parentNodeTitle?: string): GraphOutlineNode => {
    visited.add(g.id);
    const children: GraphOutlineNode[] = [];
    for (const child of childrenByParent.get(g.id) ?? []) {
      const cg = graphById.get(child.childId);
      if (cg && !visited.has(cg.id)) {
        children.push(buildNode(cg, child.nodeTitle));
      }
    }
    const descendantCount = children.reduce((sum, c) => sum + 1 + c.descendantCount, 0);
    return { graph: g, parentNodeTitle, children, descendantCount };
  };

  const roots: GraphOutlineNode[] = [];
  for (const g of ir.graphs) {
    if (!hasParent.has(g.id) && !visited.has(g.id)) {
      roots.push(buildNode(g));
    }
  }
  // 兜底：若存在纯循环互指图，保证仍可在大纲顶层访问
  for (const g of ir.graphs) {
    if (!visited.has(g.id)) {
      roots.push(buildNode(g));
    }
  }

  return roots;
}
