import type {
  ConditionExpr,
  DecisionValue,
  DocBlockIr,
  NodeChoiceMeta,
  NodeIr,
  UiIr,
  UiNodeIr,
  UiScreenIr,
  WorkspaceIr,
} from '../types/arch';

function asStr(v: DecisionValue | undefined): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return undefined;
}

function asBool(v: DecisionValue | undefined): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.length > 0 && v !== 'false' && v !== 'none';
  if (Array.isArray(v)) return v.length > 0;
  return false;
}

export function evalCondition(
  expr: ConditionExpr | null | undefined,
  decisions: Record<string, DecisionValue>
): boolean {
  if (!expr) return true;
  switch (expr.op) {
    case 'var':
      return asBool(decisions[expr.name]);
    case 'eq':
      return asStr(decisions[expr.name]) === asStr(expr.value);
    case 'neq':
      return asStr(decisions[expr.name]) !== asStr(expr.value);
    case 'in': {
      const s = asStr(decisions[expr.name]);
      return s !== undefined && expr.values.includes(s);
    }
    case 'not_in': {
      const s = asStr(decisions[expr.name]);
      return s === undefined || !expr.values.includes(s);
    }
    case 'contains': {
      const cur = decisions[expr.name];
      if (Array.isArray(cur)) return cur.includes(expr.value);
      return cur === expr.value;
    }
    case 'not':
      return !evalCondition(expr.expr, decisions);
    case 'and':
      return evalCondition(expr.left, decisions) && evalCondition(expr.right, decisions);
    case 'or':
      return evalCondition(expr.left, decisions) || evalCondition(expr.right, decisions);
  }
}

export function collectExprDecisions(
  expr: ConditionExpr | null | undefined,
  out: Set<string>
): void {
  if (!expr) return;
  switch (expr.op) {
    case 'var':
    case 'eq':
    case 'neq':
    case 'in':
    case 'not_in':
    case 'contains':
      out.add(expr.name);
      return;
    case 'not':
      collectExprDecisions(expr.expr, out);
      return;
    case 'and':
    case 'or':
      collectExprDecisions(expr.left, out);
      collectExprDecisions(expr.right, out);
      return;
  }
}

export function extractSimpleActivation(
  expr: ConditionExpr | null | undefined
): { decisionId: string; value: DecisionValue } | null {
  if (!expr) return null;
  if (expr.op === 'eq') {
    return { decisionId: expr.name, value: expr.value };
  }
  if (expr.op === 'var') {
    return { decisionId: expr.name, value: true };
  }
  return null;
}

export function extractNodeActivation(
  node: { choice?: NodeChoiceMeta | null; when?: ConditionExpr | null },
  ir?: WorkspaceIr
): { decisionId: string; value: DecisionValue } | null {
  if (node.choice) {
    const dec = ir?.decisions.find((d) => d.id === node.choice!.decision);
    if (dec?.kind === 'bool') {
      return {
        decisionId: node.choice.decision,
        value: node.choice.option === 'true',
      };
    }
    return {
      decisionId: node.choice.decision,
      value: node.choice.option,
    };
  }
  return extractSimpleActivation(node.when);
}

export interface ResolvedNode extends NodeIr {
  active: boolean;
}

/** 强制将 status === 'confirmed' 的决策锁定为定案默认值，防止旧状态或预设覆盖已定案决策。 */
export function enforceConfirmedDecisions(
  ir: WorkspaceIr,
  decisions: Record<string, DecisionValue>
): Record<string, DecisionValue> {
  let changed = false;
  const next = { ...decisions };
  for (const dec of ir.decisions) {
    if (dec.status !== 'confirmed') continue;
    const locked =
      dec.defaultValue ??
      (dec.kind === 'bool' ? false : dec.options[0]?.id ?? '');
    if (next[dec.id] !== locked) {
      next[dec.id] = locked;
      changed = true;
    }
  }
  return changed ? next : decisions;
}

/** 判断未激活节点是否归属已定案(confirmed)决策的落选分支，用于渲染「已弃用/禁用态」。 */
export function isNodeDeprecated(
  node: { choice?: NodeChoiceMeta | null; when?: ConditionExpr | null },
  ir: WorkspaceIr,
  active: boolean
): boolean {
  if (active) return false;
  const activation = extractNodeActivation(node, ir);
  if (!activation) return false;
  const dec = ir.decisions.find((d) => d.id === activation.decisionId);
  return dec?.status === 'confirmed';
}

export function resolveNode(node: NodeIr, decisions: Record<string, DecisionValue>): ResolvedNode {
  const active = evalCondition(node.when, decisions);
  return { ...node, active };
}

export function findDocBlock(blocks: DocBlockIr[] | undefined, blockId: string): DocBlockIr | undefined {
  if (!blocks) return undefined;
  for (const b of blocks) {
    if (b.id === blockId) return b;
    const found = findDocBlock(b.children, blockId);
    if (found) return found;
  }
  return undefined;
}

export function findUiNodeInTree(nodes: UiNodeIr[] | undefined, nodeId: string): UiNodeIr | undefined {
  if (!nodes) return undefined;
  for (const n of nodes) {
    if (n.id === nodeId) return n;
    const found = findUiNodeInTree(n.children, nodeId);
    if (found) return found;
  }
  return undefined;
}

export type ResolvedUiElement =
  | { type: 'screen'; screen: UiScreenIr }
  | { type: 'node'; screen: UiScreenIr; node: UiNodeIr };

export function findUiElement(ui: UiIr | undefined, elemId: string): ResolvedUiElement | null {
  if (!ui) return null;
  for (const screen of ui.screens) {
    if (screen.id === elemId) {
      return { type: 'screen', screen };
    }
    const found = findUiNodeInTree(screen.children, elemId);
    if (found) {
      return { type: 'node', screen, node: found };
    }
  }
  return null;
}

export function uiNodeDisplayTitle(node: UiNodeIr): string {
  if (node.label && node.label.trim().length > 0) return node.label.trim();
  if (node.value && node.value.trim().length > 0) return node.value.trim();
  if (node.placeholder && node.placeholder.trim().length > 0) return node.placeholder.trim();
  return node.explicitId ? `${node.kind} #${node.id}` : node.kind;
}

function collectUiNodeDecisions(nodes: UiNodeIr[], out: Set<string>): void {
  for (const n of nodes) {
    collectExprDecisions(n.when, out);
    if (n.choice?.decision) out.add(n.choice.decision);
    if (n.children.length > 0) collectUiNodeDecisions(n.children, out);
  }
}

export function collectUiDecisions(ui: UiIr, out: Set<string>): void {
  for (const ch of ui.choices ?? []) {
    if (ch.decision) out.add(ch.decision);
  }
  for (const sc of ui.screens) {
    collectExprDecisions(sc.when, out);
    if (sc.choice?.decision) out.add(sc.choice.decision);
    collectUiNodeDecisions(sc.children, out);
  }
}

export function badgeStyle(name: string, ir: WorkspaceIr): { bg: string; text: string; border: string; dot: string } {
  const color = ir.meta.badges[name]?.color || guessColor(name);
  switch (color) {
    case 'red':
    case 'crimson':
      return {
        bg: 'var(--arch-badge-red-bg)',
        text: 'var(--arch-badge-red-text)',
        border: 'var(--arch-badge-red-border)',
        dot: '#EF4444',
      };
    case 'amber':
    case 'yellow':
      return {
        bg: 'var(--arch-badge-amber-bg)',
        text: 'var(--arch-badge-amber-text)',
        border: 'var(--arch-badge-amber-border)',
        dot: '#F59E0B',
      };
    case 'green':
      return {
        bg: 'var(--arch-badge-green-bg)',
        text: 'var(--arch-badge-green-text)',
        border: 'var(--arch-badge-green-border)',
        dot: '#10B981',
      };
    case 'blue':
      return {
        bg: 'var(--arch-badge-blue-bg)',
        text: 'var(--arch-badge-blue-text)',
        border: 'var(--arch-badge-blue-border)',
        dot: '#3B82F6',
      };
    case 'purple':
      return {
        bg: 'var(--arch-badge-purple-bg)',
        text: 'var(--arch-badge-purple-text)',
        border: 'var(--arch-badge-purple-border)',
        dot: '#8B5CF6',
      };
    case 'cyan':
      return {
        bg: 'var(--arch-badge-cyan-bg)',
        text: 'var(--arch-badge-cyan-text)',
        border: 'var(--arch-badge-cyan-border)',
        dot: '#06B6D4',
      };
    default:
      return {
        bg: 'var(--arch-badge-slate-bg)',
        text: 'var(--arch-badge-slate-text)',
        border: 'var(--arch-badge-slate-border)',
        dot: '#64748B',
      };
  }
}

function guessColor(name: string): string {
  if (/新开发|卡点|阻塞|NEW|blocker/i.test(name)) return 'red';
  if (/微调|倒挂|warn|tweak/i.test(name)) return 'amber';
  if (/复用|底座|reuse/i.test(name)) return 'green';
  if (/主链|核心|PK|FK/i.test(name)) return 'blue';
  if (/上游|外部/i.test(name)) return 'purple';
  if (/前序/i.test(name)) return 'cyan';
  return 'slate';
}
