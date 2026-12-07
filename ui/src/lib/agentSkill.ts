import archSkillMd from '../../../skills/arch/SKILL.md?raw';
import type { CommentTarget, WorkspaceBundle } from '../types/arch';

/** 单一真相源：直接复用仓库根目录 skills/arch/SKILL.md，避免前后端文档漂移。 */
export const ARCH_SKILL_FILENAME = 'SKILL.md';
export const ARCH_SKILL_ZIP_FILENAME = 'arch-skill.zip';
export const ARCH_SKILL_INSTALL_CMD = 'arch skill install';

export interface OpenIssueSummary {
  id: string;
  boardId: string;
  title: string;
  column: string;
  priority: string;
  priorityRank: number;
}

export function getArchSkillMarkdown(): string {
  return archSkillMd;
}

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * 零依赖构造标准 Store(method=0) 单文件 ZIP，兼容 Desktop WebView 与浏览器 WASM。
 * 固定 DOS 时间戳（1980-01-01 00:00:00）与 UTF-8 标志位（bit 11），保证产物确定性。
 */
export function buildSingleFileZipBase64(entryPath: string, content: string): string {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(entryPath);
  const dataBytes = encoder.encode(content);
  const crc = computeCrc32(dataBytes);
  const size = dataBytes.length;
  const nameLen = nameBytes.length;

  const localHeaderLen = 30 + nameLen;
  const centralHeaderLen = 46 + nameLen;
  const endRecordLen = 22;
  const totalLen = localHeaderLen + size + centralHeaderLen + endRecordLen;

  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  let pos = 0;

  // Local file header
  view.setUint32(pos, 0x04034b50, true);
  view.setUint16(pos + 4, 20, true); // version needed
  view.setUint16(pos + 6, 0x0800, true); // UTF-8 filename flag
  view.setUint16(pos + 8, 0, true); // store
  view.setUint16(pos + 10, 0, true); // mod time
  view.setUint16(pos + 12, 0x0021, true); // mod date (1980-01-01)
  view.setUint32(pos + 14, crc, true);
  view.setUint32(pos + 18, size, true);
  view.setUint32(pos + 22, size, true);
  view.setUint16(pos + 26, nameLen, true);
  view.setUint16(pos + 28, 0, true);
  pos += 30;
  out.set(nameBytes, pos);
  pos += nameLen;
  out.set(dataBytes, pos);
  pos += size;

  const centralOffset = pos;

  // Central directory header
  view.setUint32(pos, 0x02014b50, true);
  view.setUint16(pos + 4, (3 << 8) | 20, true); // Unix + 2.0
  view.setUint16(pos + 6, 20, true);
  view.setUint16(pos + 8, 0x0800, true);
  view.setUint16(pos + 10, 0, true);
  view.setUint16(pos + 12, 0, true);
  view.setUint16(pos + 14, 0x0021, true);
  view.setUint32(pos + 16, crc, true);
  view.setUint32(pos + 20, size, true);
  view.setUint32(pos + 24, size, true);
  view.setUint16(pos + 28, nameLen, true);
  view.setUint16(pos + 30, 0, true);
  view.setUint16(pos + 32, 0, true);
  view.setUint16(pos + 34, 0, true);
  view.setUint16(pos + 36, 0, true);
  view.setUint32(pos + 38, 0o100644 << 16, true); // -rw-r--r--
  view.setUint32(pos + 42, 0, true); // local header offset
  pos += 46;
  out.set(nameBytes, pos);
  pos += nameLen;

  // End of central directory record
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, 1, true);
  view.setUint16(pos + 10, 1, true);
  view.setUint32(pos + 12, centralHeaderLen, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true);

  return uint8ToBase64(out);
}

export function buildArchSkillZipBase64(): string {
  return buildSingleFileZipBase64('arch/SKILL.md', archSkillMd);
}

function formatCommentTargetShort(target: CommentTarget): string {
  switch (target.kind) {
    case 'node':
    case 'group':
      return `@${target.diagram}#${target.id}`;
    case 'edge':
      return `@${target.diagram} (${target.from} -> ${target.to})`;
    case 'table_row':
      return `@${target.table}#${target.rowId}`;
    case 'doc_block':
      return `@${target.doc}#${target.blockId}`;
    case 'decision':
      return `decision:${target.id}`;
    case 'canvas':
      return `@${target.diagram}`;
  }
}

/** 合并 DSL 种子条目与 .arch/issues.json 侧车条目，返回所有未进入终态列的看板项。 */
export function collectOpenBoardIssues(bundle: WorkspaceBundle): OpenIssueSummary[] {
  const boards = bundle.ir.boards ?? [];
  if (boards.length === 0) return [];

  const sidecarByKey = new Map<string, NonNullable<WorkspaceBundle['issues']>['issues'][number]>();
  for (const item of bundle.issues?.issues ?? []) {
    sidecarByKey.set(`${item.boardId}::${item.id.toLowerCase()}`, item);
  }

  const results: OpenIssueSummary[] = [];

  for (const board of boards) {
    const terminalCols = new Set(
      board.columns
        .filter((c) => c.terminal || c.id === 'done' || c.id === 'closed')
        .map((c) => c.id)
    );
    const priorityRankOf = (p: string): number => {
      const idx = board.priorities.indexOf(p);
      return idx >= 0 ? idx : 99;
    };
    const seen = new Set<string>();

    for (const seed of board.items) {
      const key = `${board.id}::${seed.id.toLowerCase()}`;
      seen.add(key);
      const override = sidecarByKey.get(key);
      const column = override ? override.column : seed.column;
      if (terminalCols.has(column)) continue;
      const priority = override ? override.priority : seed.priority;
      results.push({
        id: override ? override.id : seed.id,
        boardId: board.id,
        title: override ? override.title : seed.title,
        column,
        priority,
        priorityRank: priorityRankOf(priority),
      });
    }

    for (const item of bundle.issues?.issues ?? []) {
      if (item.boardId !== board.id) continue;
      const key = `${board.id}::${item.id.toLowerCase()}`;
      if (seen.has(key)) continue;
      if (terminalCols.has(item.column)) continue;
      results.push({
        id: item.id,
        boardId: board.id,
        title: item.title,
        column: item.column,
        priority: item.priority,
        priorityRank: priorityRankOf(item.priority),
      });
    }
  }

  results.sort((a, b) => a.priorityRank - b.priorityRank || a.id.localeCompare(b.id));
  return results;
}

function truncateLine(text: string, maxLen = 72): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1)}…`;
}

/**
 * 生成可直接粘贴给任意编程 Agent 的低 Token 交接 Prompt，
 * 聚合当前工作区路径、待处理评论、看板未闭环项与标准 CLI 入口。
 */
export function buildAgentHandoffPrompt(
  bundle: WorkspaceBundle,
  locale: 'zh' | 'en',
  workspacePath?: string | null
): string {
  const rawPath = workspacePath?.trim() || bundle.ir.workspaceDir?.trim() || '';
  const cliDir =
    rawPath && !rawPath.startsWith('builtin://') && !rawPath.startsWith('local://')
      ? rawPath
      : '<arch-workspace-dir>';

  const openComments = bundle.comments.comments.filter((c) => c.status !== 'resolved');
  const openIssues = collectOpenBoardIssues(bundle);
  const pendingDecisions = bundle.ir.decisions.filter((d) => d.status === 'pending').length;
  const confirmedDecisions = bundle.ir.decisions.filter((d) => d.status === 'confirmed').length;

  const lines: string[] = [];
  if (locale === 'zh') {
    lines.push(`请使用 \`arch\` CLI 处理当前 Arch 工作区「${bundle.ir.meta.title}」的待办事项：`);
    lines.push(`- 工作区目录：\`${cliDir}\``);
    lines.push(
      `- 当前状态：未解评论 ${openComments.length} 条 · 看板待办 ${openIssues.length} 项 · 决策（待确认 ${pendingDecisions} / 已锁定 ${confirmedDecisions}）`
    );
    if (openComments.length > 0) {
      lines.push('');
      lines.push('待处理评审评论（节选）：');
      for (const c of openComments.slice(0, 5)) {
        lines.push(`- [${c.id}] ${formatCommentTargetShort(c.target)}: ${truncateLine(c.body)}`);
      }
      if (openComments.length > 5) {
        lines.push(`- ... 其余 ${openComments.length - 5} 条请用 CLI 拉取`);
      }
    }
    if (openIssues.length > 0) {
      lines.push('');
      lines.push('看板未闭环条目（按优先级节选）：');
      for (const item of openIssues.slice(0, 5)) {
        lines.push(`- [${item.id}] (${item.priority} · ${item.column}) ${truncateLine(item.title)}`);
      }
      if (openIssues.length > 5) {
        lines.push(`- ... 其余 ${openIssues.length - 5} 项请用 CLI 拉取`);
      }
    }
    lines.push('');
    lines.push('请按以下闭环命令执行（如需语法请先运行 `arch dsl <topic>`）：');
    lines.push('```bash');
    if (openComments.length > 0) {
      lines.push(`arch comments "${cliDir}" --open --json`);
    }
    if (openIssues.length > 0) {
      lines.push(`arch issues list "${cliDir}" --open --compact --json`);
    }
    if (openComments.length === 0 && openIssues.length === 0) {
      lines.push(`arch dsl --list`);
    }
    lines.push(`arch check "${cliDir}" --json`);
    if (openComments.length > 0) {
      lines.push(`# 修改 .arch 并通过 check 后消评：arch resolve "${cliDir}" <comment-id> --note "..."`);
    }
    if (openIssues.length > 0) {
      lines.push(
        `# 推进看板状态：arch issues update "${cliDir}" <issue-id> --column verify --resolution "..."`
      );
    }
    lines.push('```');
    lines.push('提示：若当前环境尚未安装 Arch Skill，可先运行 `arch skill install`。');
  } else {
    lines.push(
      `Please work on the Arch workspace "${bundle.ir.meta.title}" using the \`arch\` CLI:`
    );
    lines.push(`- Workspace directory: \`${cliDir}\``);
    lines.push(
      `- Snapshot: ${openComments.length} open comments · ${openIssues.length} open board items · decisions (${pendingDecisions} pending / ${confirmedDecisions} confirmed)`
    );
    if (openComments.length > 0) {
      lines.push('');
      lines.push('Open review comments (preview):');
      for (const c of openComments.slice(0, 5)) {
        lines.push(`- [${c.id}] ${formatCommentTargetShort(c.target)}: ${truncateLine(c.body)}`);
      }
      if (openComments.length > 5) {
        lines.push(`- ... plus ${openComments.length - 5} more via CLI`);
      }
    }
    if (openIssues.length > 0) {
      lines.push('');
      lines.push('Open board items (top priority preview):');
      for (const item of openIssues.slice(0, 5)) {
        lines.push(`- [${item.id}] (${item.priority} · ${item.column}) ${truncateLine(item.title)}`);
      }
      if (openIssues.length > 5) {
        lines.push(`- ... plus ${openIssues.length - 5} more via CLI`);
      }
    }
    lines.push('');
    lines.push('Run the standard collaboration loop (use `arch dsl <topic>` for syntax lookup):');
    lines.push('```bash');
    if (openComments.length > 0) {
      lines.push(`arch comments "${cliDir}" --open --json`);
    }
    if (openIssues.length > 0) {
      lines.push(`arch issues list "${cliDir}" --open --compact --json`);
    }
    if (openComments.length === 0 && openIssues.length === 0) {
      lines.push(`arch dsl --list`);
    }
    lines.push(`arch check "${cliDir}" --json`);
    if (openComments.length > 0) {
      lines.push(
        `# After editing .arch and passing check: arch resolve "${cliDir}" <comment-id> --note "..."`
      );
    }
    if (openIssues.length > 0) {
      lines.push(
        `# Advance board status: arch issues update "${cliDir}" <issue-id> --column verify --resolution "..."`
      );
    }
    lines.push('```');
    lines.push('Tip: Install the built-in Agent Skill anytime with `arch skill install`.');
  }

  return lines.join('\n');
}
