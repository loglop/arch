import ELK from 'elkjs/lib/elk.bundled.js';
import type { Edge, Node } from '@xyflow/react';
import { MarkerType } from '@xyflow/react';
import type {
  CommentEntry,
  ContainerLayout,
  DecisionValue,
  GraphIr,
  WorkspaceIr,
} from '../types/arch';
import { evalCondition, resolveNode, type ResolvedNode } from './eval';
import { buildGraphBacklinkIndex } from './backlinks';

const elk = new ELK();

const DEFAULT_NODE_W = 256;
const META_NODE_W = 312;
const DEFAULT_NODE_H = 88;
const GROUP_PAD_X = 24;
const GROUP_PAD_TOP = 46;
const GROUP_PAD_BOTTOM = 28;
const CHOICE_PAD_X = 12;
const CHOICE_HEAD_H = 30;
const CHOICE_PAD_BOTTOM = 12;

interface ChoiceBoxRect {
  choiceId: string;
  decisionId: string;
  optionCount: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ComputedGraphLayout {
  nodes: Node[];
  edges: Edge[];
  width: number;
  height: number;
}

function estimateTextVisualWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code > 0x7f) {
      w += 1.0;
    } else if (code >= 65 && code <= 90) {
      // 大写 ASCII（含 UPPER_SNAKE_CASE 键名）在无衬线字体下显著宽于小写字母
      w += 0.74;
    } else if ((code >= 48 && code <= 57) || ch === '_' || ch === '-' || ch === '/') {
      w += 0.62;
    } else {
      w += 0.56;
    }
  }
  return w;
}

function estimateNodeSize(
  node: ResolvedNode,
  ruleW?: number | null,
  ruleMinH?: number | null,
  backlinkChipCount = 0,
  measuredHeight?: number | null
): [number, number] {
  const hasMeta = node.meta.length > 0;
  const w = ruleW ?? (hasMeta ? META_NODE_W : DEFAULT_NODE_W);
  // 标题多行估算：扣除卡片内边距与右侧风险/状态角标宽度
  const titleCharsPerLine = Math.max(12, Math.floor(((w - 60) / 13) * 0.92));
  const titleLines = Math.max(1, Math.ceil(estimateTextVisualWidth(node.title) / titleCharsPerLine));
  const extraTitleHeight = (titleLines - 1) * 18;

  const charsPerLine = Math.max(16, Math.floor(((w - 32) / 11.5) * 0.92));
  const subLines = node.sub ? Math.max(1, Math.ceil(estimateTextVisualWidth(node.sub) / charsPerLine)) : 0;

  let metaHeight = 0;
  if (hasMeta) {
    metaHeight += 14; // border-t + padding
    for (const item of node.meta) {
      const keyW = Math.min(80, Math.max(40, estimateTextVisualWidth(item.key) * 10.5 + 14));
      // 乘 0.9 计入中英混排与词边界换行带来的右侧留白损耗
      const valCharsPerLine = Math.max(10, Math.floor(((w - 38 - keyW) / 11) * 0.9));
      const lines = Math.max(1, Math.ceil(estimateTextVisualWidth(item.value) / valCharsPerLine));
      metaHeight += lines * 16 + 5;
    }
  }

  // 正向链接与反向关联表统一收纳为 1 颗「关联 N」胶囊，按 1 枚芯片估算高度避免留白过大；"?" 角标渲染在右上角不占底栏
  const linkTagCount = node.links.length > 0 || backlinkChipCount > 0 ? 1 : 0;
  const visibleBottomBadges = node.badges.filter((b) => b !== '?');
  const totalChips = visibleBottomBadges.length + linkTagCount;
  const chipsPerRow = w >= 300 ? 3.0 : 2.2;
  const chipRows = totalChips === 0 ? 0 : Math.ceil(totalChips / chipsPerRow);
  const chipHeight = chipRows > 0 ? chipRows * 23 + 8 : 0;
  const drilldownFooterHeight = node.drilldown ? 36 : 0;

  const baseH = 44 + extraTitleHeight + subLines * 17 + metaHeight + chipHeight + drilldownFooterHeight;
  const measuredH = measuredHeight && measuredHeight > 0 ? Math.ceil(measuredHeight) : 0;
  return [w, Math.max(ruleMinH ?? DEFAULT_NODE_H, baseH, measuredH)];
}

function applyOrder<T extends { id: string }>(items: T[], orderIds: string[] | undefined): T[] {
  if (!orderIds || orderIds.length === 0) return items;
  const rank = new Map(orderIds.map((id, idx) => [id, idx]));
  return [...items].sort((a, b) => {
    const ra = rank.get(a.id) ?? 9999;
    const rb = rank.get(b.id) ?? 9999;
    return ra - rb;
  });
}

function layoutChildrenInBox(
  nodes: ResolvedNode[],
  sizes: Map<string, [number, number]>,
  container: ContainerLayout | undefined,
  graph: GraphIr,
  renderMode: string
): {
  positions: Map<string, [number, number]>;
  choiceBoxes: ChoiceBoxRect[];
  boxW: number;
  boxH: number;
} {
  const positions = new Map<string, [number, number]>();
  const choiceBoxes: ChoiceBoxRect[] = [];
  if (nodes.length === 0) return { positions, choiceBoxes, boxW: 320, boxH: 100 };

  const mode = container?.mode ?? 'row';
  const [rawGapX, gapY] = container?.gap ?? [44, 24];
  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const hasIntraEdges = graph.edges.some(
    (e) => e.kind !== 'hidden' && nodeIdSet.has(e.from) && nodeIdSet.has(e.to)
  );
  // Give horizontal rows with arrows clean visual breathing room
  const gapX = mode === 'row' && hasIntraEdges ? Math.max(rawGapX, 44) : rawGapX;

  if (mode === 'manual') {
    const unit = container?.unit ?? 1;
    let maxX = 320;
    let maxY = 120;
    nodes.forEach((n, idx) => {
      const [w, h] = sizes.get(n.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
      const rule = graph.layout.nodes[n.id];
      const x = rule?.at ? rule.at[0] * unit : GROUP_PAD_X + (idx % 3) * (w + gapX);
      const y = rule?.at ? rule.at[1] * unit : GROUP_PAD_TOP + Math.floor(idx / 3) * (h + gapY);
      positions.set(n.id, [x, y]);
      maxX = Math.max(maxX, x + w + GROUP_PAD_X);
      maxY = Math.max(maxY, y + h + GROUP_PAD_BOTTOM);
    });
    return { positions, choiceBoxes, boxW: maxX, boxH: maxY };
  }

  if (mode === 'col') {
    let y = GROUP_PAD_TOP;
    let maxW = 0;
    for (const n of nodes) {
      const [w] = sizes.get(n.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
      maxW = Math.max(maxW, w);
    }
    const align = container?.align ?? 'center';
    for (const n of nodes) {
      const [w, h] = sizes.get(n.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
      const x =
        align === 'start'
          ? GROUP_PAD_X
          : align === 'end'
            ? GROUP_PAD_X + (maxW - w)
            : GROUP_PAD_X + (maxW - w) / 2;
      positions.set(n.id, [x, y]);
      y += h + gapY;
    }
    return {
      positions,
      choiceBoxes,
      boxW: maxW + GROUP_PAD_X * 2,
      boxH: y - gapY + GROUP_PAD_BOTTOM,
    };
  }

  if (mode === 'grid' || mode === 'lanes') {
    const cols = Math.max(1, container?.cols ?? Math.min(3, nodes.length));
    const colWidths = new Array<number>(cols).fill(DEFAULT_NODE_W);
    const rowHeights: number[] = [];
    const cellCoords: { node: ResolvedNode; row: number; col: number; spanC: number }[] = [];

    let cursor = 0;
    for (const n of nodes) {
      const rule = graph.layout.nodes[n.id];
      const [w, h] = sizes.get(n.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
      let r: number;
      let c: number;
      const spanC = rule?.span?.[1] ?? 1;
      if (rule?.at) {
        r = Math.max(0, Math.floor(rule.at[0]) - 1);
        c = Math.max(0, Math.floor(rule.at[1]) - 1);
      } else {
        r = Math.floor(cursor / cols);
        c = cursor % cols;
        cursor += spanC;
      }
      if (spanC === 1) colWidths[c] = Math.max(colWidths[c] ?? DEFAULT_NODE_W, w);
      rowHeights[r] = Math.max(rowHeights[r] ?? DEFAULT_NODE_H, h);
      cellCoords.push({ node: n, row: r, col: c, spanC });
    }

    const colX: number[] = [];
    let cx = GROUP_PAD_X;
    for (let c = 0; c < cols; c++) {
      colX.push(cx);
      cx += colWidths[c] + gapX;
    }
    const rowY: number[] = [];
    let cy = GROUP_PAD_TOP;
    for (let r = 0; r < rowHeights.length; r++) {
      rowY.push(cy);
      cy += (rowHeights[r] ?? DEFAULT_NODE_H) + gapY;
    }

    // 网格模式默认按行等高、单列卡片按列等宽拉伸，避免同排卡片高矮不齐导致横向连线在窄缝内折弯
    const align = container?.align ?? 'stretch';
    for (const item of cellCoords) {
      const [w, h] = sizes.get(item.node.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
      const rowH = rowHeights[item.row] ?? h;
      const cellW = item.spanC === 1 ? (colWidths[item.col] ?? w) : w;
      if (align === 'stretch') {
        sizes.set(item.node.id, [cellW, rowH]);
      }
      const yOffset =
        align === 'center'
          ? Math.max(0, (rowH - h) / 2)
          : align === 'end'
            ? Math.max(0, rowH - h)
            : 0;
      positions.set(item.node.id, [
        colX[item.col] ?? GROUP_PAD_X,
        (rowY[item.row] ?? GROUP_PAD_TOP) + yOffset,
      ]);
    }
    return {
      positions,
      choiceBoxes,
      boxW: Math.max(320, cx - gapX + GROUP_PAD_X),
      boxH: Math.max(120, cy - gapY + GROUP_PAD_BOTTOM),
    };
  }

  // Default: `row` (horizontal flexbox, grouping `choice` branches into visual XOR rails in ghost mode)
  const choiceBuckets = new Map<string, ResolvedNode[]>();
  if (renderMode === 'ghost') {
    for (const n of nodes) {
      const cid = n.choice?.choiceId;
      if (!cid) continue;
      const list = choiceBuckets.get(cid) ?? [];
      list.push(n);
      choiceBuckets.set(cid, list);
    }
  }

  type RowItem =
    | { kind: 'single'; node: ResolvedNode; w: number; h: number }
    | {
        kind: 'choice';
        choiceId: string;
        decisionId: string;
        nodes: ResolvedNode[];
        innerGap: number;
        maxCardH: number;
        w: number;
        h: number;
      };

  const items: RowItem[] = [];
  const emittedChoices = new Set<string>();
  const innerChoiceGap = Math.min(gapX, 14);

  for (const n of nodes) {
    const cid = n.choice?.choiceId;
    const bucket = cid ? choiceBuckets.get(cid) : undefined;
    if (cid && bucket && bucket.length >= 2) {
      if (emittedChoices.has(cid)) continue;
      emittedChoices.add(cid);
      let maxCardH = 0;
      let sumW = 0;
      for (const cn of bucket) {
        const [cw, ch] = sizes.get(cn.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
        maxCardH = Math.max(maxCardH, ch);
        sumW += cw;
      }
      const totalInnerW = sumW + innerChoiceGap * (bucket.length - 1);
      items.push({
        kind: 'choice',
        choiceId: cid,
        decisionId: n.choice!.decision,
        nodes: bucket,
        innerGap: innerChoiceGap,
        maxCardH,
        w: totalInnerW + CHOICE_PAD_X * 2,
        h: CHOICE_HEAD_H + maxCardH + CHOICE_PAD_BOTTOM,
      });
    } else {
      const [w, h] = sizes.get(n.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
      items.push({ kind: 'single', node: n, w, h });
    }
  }

  const hasChoiceRail = items.some((it) => it.kind === 'choice');
  let maxRowH = 0;
  for (const it of items) {
    maxRowH = Math.max(maxRowH, it.h);
  }

  let x = GROUP_PAD_X;
  const align = container?.align ?? 'stretch';
  for (const it of items) {
    if (it.kind === 'choice') {
      const railH = align === 'stretch' ? maxRowH : it.h;
      const railY =
        align === 'center'
          ? GROUP_PAD_TOP + (maxRowH - railH) / 2
          : align === 'end'
            ? GROUP_PAD_TOP + (maxRowH - railH)
            : GROUP_PAD_TOP;
      choiceBoxes.push({
        choiceId: it.choiceId,
        decisionId: it.decisionId,
        optionCount: it.nodes.length,
        x,
        y: railY,
        w: it.w,
        h: railH,
      });
      const cardH = Math.max(it.maxCardH, railH - CHOICE_HEAD_H - CHOICE_PAD_BOTTOM);
      let cx = x + CHOICE_PAD_X;
      for (const cn of it.nodes) {
        const [cw] = sizes.get(cn.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
        sizes.set(cn.id, [cw, cardH]);
        positions.set(cn.id, [cx, railY + CHOICE_HEAD_H]);
        cx += cw + it.innerGap;
      }
      x += it.w + gapX;
    } else {
      const [w, h] = sizes.get(it.node.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
      if (align === 'stretch' && !hasChoiceRail) {
        sizes.set(it.node.id, [w, maxRowH]);
      }
      const y = hasChoiceRail
        ? GROUP_PAD_TOP + Math.max(0, (maxRowH - h) / 2)
        : align === 'center'
          ? GROUP_PAD_TOP + (maxRowH - h) / 2
          : align === 'end'
            ? GROUP_PAD_TOP + (maxRowH - h)
            : GROUP_PAD_TOP;
      positions.set(it.node.id, [x, y]);
      x += w + gapX;
    }
  }
  return {
    positions,
    choiceBoxes,
    boxW: x - gapX + GROUP_PAD_X,
    boxH: GROUP_PAD_TOP + maxRowH + GROUP_PAD_BOTTOM,
  };
}

export async function computeGraphLayout(
  graph: GraphIr,
  ir: WorkspaceIr,
  decisions: Record<string, DecisionValue>,
  renderMode: string,
  comments: CommentEntry[],
  measuredHeights?: ReadonlyMap<string, number>
): Promise<ComputedGraphLayout> {
  const resolvedNodes = graph.nodes.map((n) => resolveNode(n, decisions));
  const visibleNodes =
    renderMode === 'clean' ? resolvedNodes.filter((n) => n.active) : resolvedNodes;
  const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));

  const backlinkIndex = buildGraphBacklinkIndex(ir, graph.id, decisions);
  const sizes = new Map<string, [number, number]>();
  for (const n of visibleNodes) {
    const rule = graph.layout.nodes[n.id];
    const blCount = backlinkIndex.get(n.id)?.length ?? 0;
    sizes.set(
      n.id,
      estimateNodeSize(n, rule?.width, rule?.minHeight, blCount, measuredHeights?.get(n.id))
    );
  }

  // Comment counts by node/group
  const nodeCommentCount = new Map<string, number>();
  const groupCommentCount = new Map<string, number>();
  for (const c of comments) {
    if (c.status !== 'open') continue;
    if (c.target.kind === 'node' && c.target.diagram === graph.id) {
      nodeCommentCount.set(c.target.id, (nodeCommentCount.get(c.target.id) ?? 0) + 1);
    } else if (c.target.kind === 'group' && c.target.diagram === graph.id) {
      groupCommentCount.set(c.target.id, (groupCommentCount.get(c.target.id) ?? 0) + 1);
    }
  }

  const canvasMode = graph.layout.canvas?.mode ?? (graph.groups.length > 0 ? 'col' : 'auto');
  const [rawCanvasGapX, rawCanvasGapY] = graph.layout.canvas?.gap ?? [44, 46];
  const canvasGapX = rawCanvasGapX;
  const canvasGapY = Math.max(rawCanvasGapY, 44);

  const rfNodes: Node[] = [];
  const absPositions = new Map<string, [number, number]>();
  let totalW = 960;
  let totalH = 600;

  if (canvasMode === 'auto' && graph.groups.length === 0) {
    // Pure ELK auto layout for ungrouped graphs
    const elkGraph = {
      id: graph.id,
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': graph.direction === 'LR' ? 'RIGHT' : 'DOWN',
        'elk.spacing.nodeNode': String(canvasGapX),
        'elk.layered.spacing.nodeNodeBetweenLayers': String(canvasGapY),
      },
      children: visibleNodes.map((n) => {
        const [w, h] = sizes.get(n.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
        return { id: n.id, width: w, height: h };
      }),
      edges: graph.edges
        .filter((e) => visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to))
        .map((e) => ({ id: e.id, sources: [e.from], targets: [e.to] })),
    };
    const laid = await elk.layout(elkGraph);
    for (const child of laid.children ?? []) {
      absPositions.set(child.id, [child.x ?? 0, child.y ?? 0]);
    }
    const laidBox = laid as { width?: number; height?: number };
    totalW = laidBox.width ?? 960;
    totalH = laidBox.height ?? 600;
  } else {
    // Tier 1 & 2 Deterministic Container Layout (col / row / grid / manual)
    const activeGroups = graph.groups.filter((g) => {
      const groupNodes = visibleNodes.filter((n) => n.group === g.id);
      if (renderMode === 'clean' && groupNodes.length === 0) return false;
      return evalCondition(g.when, decisions) || renderMode === 'ghost';
    });

    const ungrouped = visibleNodes.filter((n) => !n.group);
    const groupOrder = graph.layout.orders.find((o) => !o.scope)?.items;
    const orderedGroups = applyOrder(activeGroups, groupOrder);

    // Pre-layout every group box
    const groupBoxes: {
      id: string;
      title: string;
      active: boolean;
      nodes: ResolvedNode[];
      localPos: Map<string, [number, number]>;
      choiceBoxes: ChoiceBoxRect[];
      w: number;
      h: number;
    }[] = [];

    for (const g of orderedGroups) {
      const orderRule = graph.layout.orders.find((o) => o.scope === g.id)?.items;
      const gNodes = applyOrder(
        visibleNodes.filter((n) => n.group === g.id),
        orderRule
      );
      const cl = graph.layout.containers[g.id];
      const laid = layoutChildrenInBox(gNodes, sizes, cl, graph, renderMode);
      groupBoxes.push({
        id: g.id,
        title: g.title,
        active: evalCondition(g.when, decisions) && (gNodes.length === 0 || gNodes.some((n) => n.active)),
        nodes: gNodes,
        localPos: laid.positions,
        choiceBoxes: laid.choiceBoxes,
        w: laid.boxW,
        h: laid.boxH,
      });
    }

    const maxGroupW = Math.max(
      760,
      graph.layout.canvas?.maxWidth ?? 0,
      ...groupBoxes.map((b) => b.w)
    );
    const align = graph.layout.canvas?.align ?? 'center';
    let curY = 24;
    let curX = 24;

    if (canvasMode === 'row') {
      let maxH = 0;
      for (const box of groupBoxes) {
        rfNodes.push({
          id: `__group__${box.id}`,
          type: 'archGroup',
          position: { x: curX, y: 24 },
          zIndex: 0,
          style: { width: box.w, height: box.h, zIndex: 0 },
          data: {
            groupId: box.id,
            title: box.title,
            active: box.active,
            commentCount: groupCommentCount.get(box.id) ?? 0,
          },
          draggable: false,
          selectable: true,
        });
        for (const cb of box.choiceBoxes) {
          rfNodes.push({
            id: `__choice__${cb.choiceId}`,
            type: 'archChoice',
            position: { x: curX + cb.x, y: 24 + cb.y },
            zIndex: 4,
            style: { width: cb.w, height: cb.h, zIndex: 4, pointerEvents: 'none' },
            data: {
              choiceId: cb.choiceId,
              decisionId: cb.decisionId,
              optionCount: cb.optionCount,
              ir,
            },
            draggable: false,
            selectable: false,
          });
        }
        for (const n of box.nodes) {
          const [lx, ly] = box.localPos.get(n.id) ?? [GROUP_PAD_X, GROUP_PAD_TOP];
          absPositions.set(n.id, [curX + lx, 24 + ly]);
        }
        curX += box.w + canvasGapX;
        maxH = Math.max(maxH, box.h);
      }
      totalW = curX + 24;
      totalH = maxH + 64;
    } else {
      // Vertical stage stacking (`col`, default)
      for (const box of groupBoxes) {
        const containerRule = graph.layout.containers[box.id];
        const boxW = containerRule?.width === 'full' ? maxGroupW : Math.max(box.w, maxGroupW);
        const gx = align === 'start' ? 24 : 24 + (maxGroupW - boxW) / 2;
        const innerOffsetX = Math.max(0, (boxW - box.w) / 2);

        rfNodes.push({
          id: `__group__${box.id}`,
          type: 'archGroup',
          position: { x: gx, y: curY },
          zIndex: 0,
          style: { width: boxW, height: box.h, zIndex: 0 },
          data: {
            groupId: box.id,
            title: box.title,
            active: box.active,
            commentCount: groupCommentCount.get(box.id) ?? 0,
          },
          draggable: false,
          selectable: true,
        });

        for (const cb of box.choiceBoxes) {
          rfNodes.push({
            id: `__choice__${cb.choiceId}`,
            type: 'archChoice',
            position: { x: gx + innerOffsetX + cb.x, y: curY + cb.y },
            zIndex: 4,
            style: { width: cb.w, height: cb.h, zIndex: 4, pointerEvents: 'none' },
            data: {
              choiceId: cb.choiceId,
              decisionId: cb.decisionId,
              optionCount: cb.optionCount,
              ir,
            },
            draggable: false,
            selectable: false,
          });
        }

        for (const n of box.nodes) {
          const [lx, ly] = box.localPos.get(n.id) ?? [GROUP_PAD_X, GROUP_PAD_TOP];
          absPositions.set(n.id, [gx + innerOffsetX + lx, curY + ly]);
        }
        curY += box.h + canvasGapY;
      }

      if (ungrouped.length > 0) {
        const laid = layoutChildrenInBox(ungrouped, sizes, { mode: 'row', gap: [24, 20] }, graph, renderMode);
        for (const cb of laid.choiceBoxes) {
          rfNodes.push({
            id: `__choice__${cb.choiceId}`,
            type: 'archChoice',
            position: { x: 24 + cb.x, y: curY + cb.y },
            zIndex: 4,
            style: { width: cb.w, height: cb.h, zIndex: 4, pointerEvents: 'none' },
            data: {
              choiceId: cb.choiceId,
              decisionId: cb.decisionId,
              optionCount: cb.optionCount,
              ir,
            },
            draggable: false,
            selectable: false,
          });
        }
        for (const n of ungrouped) {
          const [lx, ly] = laid.positions.get(n.id) ?? [24, 0];
          absPositions.set(n.id, [24 + lx, curY + ly]);
        }
        curY += laid.boxH + 24;
      }
      totalW = maxGroupW + 64;
      totalH = curY + 32;
    }
  }

  // Tier 2 relative placements (`place B right-of A (gap: 48)`)
  for (const pl of graph.layout.placements) {
    const anchorPos = absPositions.get(pl.anchor);
    if (!anchorPos) continue;
    const [aw, ah] = sizes.get(pl.anchor) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
    const [nw, nh] = sizes.get(pl.node) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
    const g = pl.gap ?? 36;
    if (pl.relation === 'right-of') {
      absPositions.set(pl.node, [anchorPos[0] + aw + g, anchorPos[1]]);
    } else if (pl.relation === 'left-of') {
      absPositions.set(pl.node, [anchorPos[0] - nw - g, anchorPos[1]]);
    } else if (pl.relation === 'below') {
      absPositions.set(pl.node, [anchorPos[0], anchorPos[1] + ah + g]);
    } else if (pl.relation === 'above') {
      absPositions.set(pl.node, [anchorPos[0], anchorPos[1] - nh - g]);
    }
  }

  // Tier 2 align rules
  for (const al of graph.layout.aligns) {
    const pts = al.items.map((id) => absPositions.get(id)).filter(Boolean) as [number, number][];
    if (pts.length < 2) continue;
    const refY = pts[0][1];
    const refX = pts[0][0];
    for (const id of al.items) {
      const cur = absPositions.get(id);
      if (!cur) continue;
      if (al.axis === 'top') absPositions.set(id, [cur[0], refY]);
      if (al.axis === 'left') absPositions.set(id, [refX, cur[1]]);
    }
  }

  // Push actual clickable (non-draggable) ArchNode cards
  for (const n of visibleNodes) {
    const [x, y] = absPositions.get(n.id) ?? [40, 40];
    const [w, h] = sizes.get(n.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
    rfNodes.push({
      id: n.id,
      type: 'archNode',
      position: { x, y },
      draggable: false,
      selectable: true,
      zIndex: 10,
      style: { width: w, minHeight: h, display: 'flex', flexDirection: 'column', zIndex: 10 },
      data: {
        node: n,
        ir,
        commentCount: nodeCommentCount.get(n.id) ?? 0,
      },
    });
  }

  // Track group vertical bounds so inter-group corridors stay strictly in the gap between groups
  const groupBoundsMap = new Map<string, { top: number; bottom: number }>();
  for (const rfn of rfNodes) {
    if (rfn.type === 'archGroup') {
      const gid = String((rfn.data as { groupId?: string }).groupId ?? '');
      const gh = Number((rfn.style as { height?: number } | undefined)?.height ?? 0);
      if (gid && gh > 0) {
        groupBoundsMap.set(gid, { top: rfn.position.y, bottom: rfn.position.y + gh });
      }
    }
  }
  const nodeGroupMap = new Map<string, string | null | undefined>(
    visibleNodes.map((n) => [n.id, n.group])
  );

  // Build geometry-aware, obstacle-avoiding orthogonal edges
  interface RectBox {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    cx: number;
    cy: number;
    right: number;
    bottom: number;
  }

  const nodeBoxes = new Map<string, RectBox>();
  let graphMinX = Infinity;
  let graphMaxX = -Infinity;
  for (const n of visibleNodes) {
    const [x, y] = absPositions.get(n.id) ?? [40, 40];
    const [w, h] = sizes.get(n.id) ?? [DEFAULT_NODE_W, DEFAULT_NODE_H];
    nodeBoxes.set(n.id, {
      id: n.id,
      x,
      y,
      w,
      h,
      cx: x + w / 2,
      cy: y + h / 2,
      right: x + w,
      bottom: y + h,
    });
    graphMinX = Math.min(graphMinX, x);
    graphMaxX = Math.max(graphMaxX, x + w);
  }
  if (!Number.isFinite(graphMinX)) {
    graphMinX = 24;
    graphMaxX = totalW - 24;
  }

  const allBoxes = Array.from(nodeBoxes.values());
  const edgeRuleMap = new Map(
    graph.layout.edges.map((r) => [`${r.fromNode}->${r.toNode}`, r])
  );

  // Filter renderable edges first so we can coordinate shared buses & staggered corridors
  const pairIndexCounter = new Map<string, number>();
  const activeEdgeSpecs = graph.edges
    .filter((e) => e.kind !== 'hidden' && visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to))
    .map((e) => {
      const pairKey = `${e.from}->${e.to}`;
      const edgeIndex = pairIndexCounter.get(pairKey) ?? 0;
      pairIndexCounter.set(pairKey, edgeIndex + 1);
      const fromActive = visibleNodes.find((n) => n.id === e.from)?.active ?? true;
      const toActive = visibleNodes.find((n) => n.id === e.to)?.active ?? true;
      const edgeActive = fromActive && toActive && evalCondition(e.when, decisions);
      return { edge: e, edgeActive, edgeIndex };
    })
    .filter(({ edgeActive }) => !(renderMode === 'clean' && !edgeActive));

  // Precompute shared bus Y per (sourceId, targetRowBand) for clean 1->N downward fan-outs
  const fanOutMinTargetTop = new Map<string, number>();
  for (const { edge } of activeEdgeSpecs) {
    const a = nodeBoxes.get(edge.from);
    const b = nodeBoxes.get(edge.to);
    if (!a || !b) continue;
    if (b.y >= a.bottom - 6) {
      const bandKey = `${edge.from}::${Math.round(b.y / 60)}`;
      const prev = fanOutMinTargetTop.get(bandKey);
      fanOutMinTargetTop.set(bandKey, prev === undefined ? b.y : Math.min(prev, b.y));
    }
  }

  const corridorUsage = new Map<number, number>();
  const channelUsage = new Map<number, number>();
  const allocCorridorY = (baseY: number, sharedKey?: string, sharedMap?: Map<string, number>) => {
    if (sharedKey && sharedMap?.has(sharedKey)) {
      return sharedMap.get(sharedKey)!;
    }
    const bucket = Math.round(baseY / 16);
    const used = corridorUsage.get(bucket) ?? 0;
    corridorUsage.set(bucket, used + 1);
    const offset = used === 0 ? 0 : (used % 2 === 1 ? 1 : -1) * Math.ceil(used / 2) * 8;
    const res = baseY + offset;
    if (sharedKey && sharedMap) sharedMap.set(sharedKey, res);
    return res;
  };
  const sharedBusY = new Map<string, number>();

  const allocChannelX = (baseX: number) => {
    const bucket = Math.round(baseX / 18);
    const used = channelUsage.get(bucket) ?? 0;
    channelUsage.set(bucket, used + 1);
    const offset = used === 0 ? 0 : (used % 2 === 1 ? 1 : -1) * Math.ceil(used / 2) * 10;
    return baseX + offset;
  };

  const rfEdges: Edge[] = [];
  for (const { edge: e, edgeActive, edgeIndex } of activeEdgeSpecs) {
    const a = nodeBoxes.get(e.from);
    const b = nodeBoxes.get(e.to);
    if (!a || !b) continue;

    const rule = edgeRuleMap.get(`${e.from}->${e.to}`);
    const explicitFrom = e.fromPort ?? rule?.fromPort ?? null;
    const explicitTo = e.toPort ?? rule?.toPort ?? null;
    const route = rule?.route ?? 'auto';

    // 1. Geometry-aware Smart Port Selection
    const vOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
    const sameRow =
      vOverlap > Math.min(a.h, b.h) * 0.25 || Math.abs(a.cy - b.cy) < Math.min(a.h, b.h) * 0.45;
    const goingDown = !sameRow && b.y >= a.bottom - 8;
    const goingUp = !sameRow && a.y >= b.bottom - 8;

    let fromPort: string;
    let toPort: string;
    let routingData: Record<string, unknown> = {};

    if (explicitFrom || explicitTo) {
      fromPort = explicitFrom ?? (sameRow ? (b.cx >= a.cx ? 'right' : 'left') : 'bottom');
      toPort = explicitTo ?? (sameRow ? (b.cx >= a.cx ? 'left' : 'right') : 'top');
    } else if (sameRow) {
      // Check if any OTHER node sits horizontally between A and B on the same row!
      const minX = Math.min(a.right, b.right);
      const maxX = Math.max(a.x, b.x);
      const rowTop = Math.min(a.y, b.y);
      const rowBottom = Math.max(a.bottom, b.bottom);
      const blockers = allBoxes.filter(
        (box) =>
          box.id !== a.id &&
          box.id !== b.id &&
          box.right > minX + 4 &&
          box.x < maxX - 4 &&
          box.bottom > rowTop + 6 &&
          box.y < rowBottom - 6
      );

      if (blockers.length === 0) {
        // Adjacent horizontally -> clean straight horizontal arrow!
        fromPort = b.cx >= a.cx ? 'right' : 'left';
        toPort = b.cx >= a.cx ? 'left' : 'right';
        routingData = { pattern: 'straight-h' };
      } else {
        // Skipping over intermediate card(s) in the same row -> clean U-arc underneath!
        fromPort = 'bottom';
        toPort = 'bottom';
        const maxBlockerBottom = Math.max(rowBottom, ...blockers.map((x) => x.bottom));
        routingData = {
          pattern: 'row-skip-below',
          corridorY: allocCorridorY(maxBlockerBottom + 16),
        };
      }
    } else if (goingDown) {
      fromPort = 'bottom';
      toPort = 'top';

      // Check for intermediate nodes strictly between A.bottom and B.top
      const intermediates = allBoxes.filter(
        (box) =>
          box.id !== a.id &&
          box.id !== b.id &&
          box.bottom > a.bottom + 8 &&
          box.y < b.y - 8
      );

      if (intermediates.length === 0) {
        // Adjacent downward layer -> clean bus / fork routing strictly in the inter-group gap!
        const bandKey = `${e.from}::${Math.round(b.y / 60)}`;
        const nearestTop = fanOutMinTargetTop.get(bandKey) ?? b.y;
        const srcGrp = nodeGroupMap.get(e.from);
        const dstGrp = nodeGroupMap.get(e.to);
        const srcGB = srcGrp ? groupBoundsMap.get(srcGrp) : undefined;
        const dstGB = dstGrp ? groupBoundsMap.get(dstGrp) : undefined;
        let baseMidY = (a.bottom + nearestTop) / 2;
        if (srcGB && dstGB && srcGrp !== dstGrp && dstGB.top >= srcGB.bottom) {
          // Place corridor strictly in the clear whitespace between Group A bottom & Group B top
          baseMidY = (srcGB.bottom + dstGB.top) / 2;
        }
        const midY = allocCorridorY(baseMidY, bandKey, sharedBusY);
        routingData = { pattern: 'v-bus', corridorY: midY };
      } else {
        // Multi-layer jump -> find shortest unobstructed vertical channel X!
        const minInterY = Math.min(...intermediates.map((x) => x.y));
        const maxInterBottom = Math.max(...intermediates.map((x) => x.bottom));
        const srcGrp = nodeGroupMap.get(e.from);
        const dstGrp = nodeGroupMap.get(e.to);
        const srcGB = srcGrp ? groupBoundsMap.get(srcGrp) : undefined;
        const dstGB = dstGrp ? groupBoundsMap.get(dstGrp) : undefined;
        const upperBase = srcGB ? srcGB.bottom + 14 : (a.bottom + minInterY) / 2;
        const lowerBase = dstGB ? dstGB.top - 14 : (maxInterBottom + b.y) / 2;
        const upperY = allocCorridorY(Math.min(upperBase, minInterY - 14));
        const lowerY = allocCorridorY(Math.max(lowerBase, maxInterBottom + 14));

        const isClearChannel = (cx: number) =>
          intermediates.every((box) => cx < box.x - 10 || cx > box.right + 10);

        // Candidate channels: direct source/target X, inner gaps between intermediate boxes, and outer gutters
        const sortedInter = [...intermediates].sort((p, q) => p.x - q.x);
        const candidates: { x: number; penalty: number }[] = [
          { x: a.cx, penalty: 0 },
          { x: b.cx, penalty: 0 },
          { x: graphMinX - 24, penalty: 30 },
          { x: graphMaxX + 24, penalty: 30 },
        ];
        for (let i = 0; i < sortedInter.length - 1; i++) {
          const gapStart = sortedInter[i].right;
          const gapEnd = sortedInter[i + 1].x;
          if (gapEnd - gapStart >= 22) {
            candidates.push({ x: (gapStart + gapEnd) / 2, penalty: 5 });
          }
        }

        let bestX = graphMaxX + 24;
        let bestScore = Infinity;
        for (const c of candidates) {
          if (!isClearChannel(c.x)) continue;
          const score = Math.abs(a.cx - c.x) + Math.abs(b.cx - c.x) + c.penalty;
          if (score < bestScore) {
            bestScore = score;
            bestX = c.x;
          }
        }

        routingData = {
          pattern: 'v-channel',
          upperY,
          lowerY,
          channelX: allocChannelX(bestX),
        };
      }
    } else if (goingUp) {
      // Back-edge -> route cleanly along the nearest outer gutter!
      const useRight = (a.cx + b.cx) / 2 >= (graphMinX + graphMaxX) / 2;
      fromPort = useRight ? 'right' : 'left';
      toPort = useRight ? 'right' : 'left';
      routingData = {
        pattern: 'back-side',
        channelX: allocChannelX(useRight ? graphMaxX + 28 : graphMinX - 28),
      };
    } else {
      fromPort = b.cx >= a.cx ? 'right' : 'left';
      toPort = b.cx >= a.cx ? 'left' : 'right';
      routingData = { pattern: 'straight-h' };
    }

    const isStrong = e.kind === 'strong';
    const isDashed = e.kind === 'dashed';

    const stroke = !edgeActive
      ? '#CBD5E1'
      : isStrong
        ? '#0F172A'
        : '#64748B';

    rfEdges.push({
      id: e.id,
      source: e.from,
      target: e.to,
      sourceHandle: `${fromPort}-out`,
      targetHandle: `${toPort}-in`,
      type: route === 'straight' ? 'straight' : 'archEdge',
      zIndex: edgeActive ? 12 : 8,
      label: edgeActive ? (e.label ?? undefined) : undefined,
      animated: false,
      style: {
        stroke,
        strokeWidth: !edgeActive ? 1.15 : isStrong ? 2.2 : 1.6,
        strokeDasharray: !edgeActive ? '4 4' : isDashed ? '6 4' : undefined,
        opacity: edgeActive ? 1 : 0.22,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: stroke,
        width: edgeActive ? 15 : 11,
        height: edgeActive ? 15 : 11,
      },
      data: {
        edge: e,
        edgeIndex,
        active: edgeActive,
        strong: isStrong,
        rawLabel: e.label ?? undefined,
        ...routingData,
      },
    });
  }

  return { nodes: rfNodes, edges: rfEdges, width: totalW, height: totalH };
}
