/**
 * Arch 统一带命名空间前缀的复制标识格式化工具。
 * 统一输出 `arch:<kind>:<id>` 格式（如 `arch:graph:jobs`、`arch:graph:cutover#S0_INIT`），
 * 消除自然语言或跨工作区对话中的裸名歧义。
 */
import type { CommentTarget, WorkspaceIr } from '../types/arch';

export type ArchCopyKind =
  | 'graph'
  | 'timeline'
  | 'er'
  | 'sequence'
  | 'table'
  | 'doc'
  | 'board'
  | 'ui'
  | 'group'
  | 'edge'
  | 'decision'
  | 'canvas';

/** 格式化视图级复制 ID，如 `arch:graph:jobs`、`arch:doc:cutover_runbook_doc`。 */
export function formatViewCopyId(kind: ArchCopyKind, viewId: string): string {
  return `arch:${kind}:${viewId}`;
}

/** 格式化元素级复制 ID，如 `arch:graph:cutover#S0_INIT`、`arch:table:all_44_tags#T24`。 */
export function formatElementCopyId(
  kind: ArchCopyKind,
  diagramId: string,
  elementId: string
): string {
  return `arch:${kind}:${diagramId}#${elementId}`;
}

/** 格式化连线级复制 ID，如 `arch:edge:cutover:S0_SWITCH->S0_DICT`。 */
export function formatEdgeCopyId(diagramId: string, from: string, to: string): string {
  return `arch:edge:${diagramId}:${from}->${to}`;
}

function inferNodeDiagramKind(ir: WorkspaceIr | undefined, diagramId: string): ArchCopyKind {
  if (!ir) return 'graph';
  if (ir.graphs.some((g) => g.id === diagramId)) return 'graph';
  if (ir.ers.some((e) => e.id === diagramId)) return 'er';
  if (ir.timelines.some((t) => t.id === diagramId)) return 'timeline';
  if (ir.sequences.some((s) => s.id === diagramId)) return 'sequence';
  if ((ir.uis ?? []).some((u) => u.id === diagramId)) return 'ui';
  return 'graph';
}

/** 将结构化 CommentTarget 格式化为统一带前缀的复制 ID。 */
export function formatTargetCopyId(target: CommentTarget, ir?: WorkspaceIr): string {
  switch (target.kind) {
    case 'node':
      return formatElementCopyId(inferNodeDiagramKind(ir, target.diagram), target.diagram, target.id);
    case 'group':
      return formatElementCopyId('group', target.diagram, target.id);
    case 'edge':
      return formatEdgeCopyId(target.diagram, target.from, target.to);
    case 'table_row':
      return formatElementCopyId('table', target.table, target.rowId);
    case 'doc_block':
      return formatElementCopyId('doc', target.doc, target.blockId);
    case 'decision':
      return formatViewCopyId('decision', target.id);
    case 'canvas': {
      const grp = target.group ? `#${target.group}` : '';
      return `arch:canvas:${target.diagram}${grp}(${target.x},${target.y})`;
    }
  }
}
