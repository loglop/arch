import type { ConditionExpr, DecisionValue, DocBlockIr, NodeIr, WorkspaceIr } from '../types/arch';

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
  node: NodeIr,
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
export function isNodeDeprecated(node: NodeIr, ir: WorkspaceIr, active: boolean): boolean {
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

export function badgeStyle(name: string, ir: WorkspaceIr): { bg: string; text: string; border: string; dot: string } {
  const color = ir.meta.badges[name]?.color || guessColor(name);
  switch (color) {
    case 'red':
    case 'crimson':
      return { bg: '#FEF2F2', text: '#B91C1C', border: '#FECACA', dot: '#DC2626' };
    case 'amber':
    case 'yellow':
      return { bg: '#FFFBEB', text: '#B45309', border: '#FDE68A', dot: '#D97706' };
    case 'green':
      return { bg: '#ECFDF5', text: '#047857', border: '#A7F3D0', dot: '#059669' };
    case 'blue':
      return { bg: '#EFF6FF', text: '#1D4ED8', border: '#BFDBFE', dot: '#2563EB' };
    case 'purple':
      return { bg: '#F5F3FF', text: '#6D28D9', border: '#DDD6FE', dot: '#7C3AED' };
    case 'cyan':
      return { bg: '#ECFEFF', text: '#0E7490', border: '#A5F3FC', dot: '#0891B2' };
    default:
      return { bg: '#F1F5F9', text: '#475569', border: '#CBD5E1', dot: '#64748B' };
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
