/**
 * 宿主无关的键盘快捷键匹配、平台归一化与输入态守卫引擎。
 * 统一处理 macOS/Win/Linux 修饰键、中文 IME 组字态、物理键 `Slash` 兜底与可编辑区/忽略区隔离，
 * 不依赖 React 或外部组件库。
 */

/** 单条快捷键按键匹配规格。 */
export interface ShortcutSpec {
  /** 目标按键名（如 `"k"`、`"/"`、`"?""`、`"Enter"`、`"Escape"`、`"b"`）。 */
  key: string;
  /** 平台主修饰键：macOS 匹配 Meta (`⌘`)，其他平台匹配 Ctrl。 */
  mod?: boolean;
  /** 兼容双端任意主修饰键（同时接受 Meta 或 Ctrl，适合在 IDE 侧栏中对 `Cmd+/` 提供 `Ctrl+/` 兜底）。 */
  anyMod?: boolean;
  /** 显式要求 Control 键（即使在 macOS 上也仅匹配 Ctrl 而非 Meta，适合 macOS 非输入态 `Ctrl+K` 兜底）。 */
  ctrl?: boolean;
  /** 是否需要 Shift 修饰键（`?` 与 `!` 等内置 Shift 符号自动放行）。 */
  shift?: boolean;
  /** 是否需要 Alt / Option 修饰键。 */
  alt?: boolean;
  /** 是否允许在输入框、`textarea`、`contenteditable` 或 `.cm-editor` 内触发（默认 `false`）。 */
  allowInInput?: boolean;
  /** 是否启用该快捷键（默认 `true`）。 */
  enabled?: boolean;
  /** 可选物理键位兜底（如 `"Slash"`），用于中文输入法或 macOS Option 组合键产出非 ASCII 字符时仍准确命中。 */
  code?: string;
}

/** 快捷键绑定项（兼具运行时触发与速查弹窗元数据）。 */
export interface ShortcutBinding extends ShortcutSpec {
  /** 可选唯一标识，用于在注册表中去重或覆盖同 ID 条目。 */
  id?: string;
  /** 速查弹窗分组标题；与 `label` 同时提供时自动收录进 `ShortcutsModal`。 */
  group?: string;
  /** 速查弹窗功能名称。 */
  label?: string;
  /** 速查弹窗补充说明。 */
  description?: string;
  /** 自定义速查展示键帽；缺省时由按键规格按当前平台自动格式化。 */
  displayKeys?: string | readonly string[];
  /** 仅作为速查说明收录，不注册全局 `keydown` 监听（适合由独立组件或浏览器原生托管的按键）。 */
  docOnly?: boolean;
  /** 匹配优先级（数值越大越优先，默认 `0`）。 */
  priority?: number;
  /** 命中回调（`docOnly: true` 时可省略）。 */
  handler?: (event: KeyboardEvent) => void;
  /** 命中时是否调用 `event.preventDefault()`（默认 `true`）。 */
  preventDefault?: boolean;
  /** 命中时是否调用 `event.stopPropagation()`（默认 `false`）。 */
  stopPropagation?: boolean;
  /** 是否在速查弹窗中隐藏（默认 `false`）。 */
  hiddenInHelp?: boolean;
}

/** 单条快捷键速查说明项。 */
export interface ShortcutItem {
  /** 功能名称。 */
  label: string;
  /** 按键组合（支持数组或 `+` 分隔字符串）。 */
  keys: string | readonly string[];
  /** 可选备选按键组合（如 `⌘/` 的备选 `?`）。 */
  altKeys?: string | readonly string[];
  /** 可选补充说明。 */
  description?: string;
}

/** 快捷键速查分组定义。 */
export interface ShortcutGroup {
  /** 分组标题。 */
  title: string;
  /** 分组内快捷键列表。 */
  items: readonly ShortcutItem[];
}

/** `matchesShortcut` 可接受的最小事件对象形状，便于在纯单测中构造。 */
export interface KeyboardEventLike {
  key: string;
  code?: string;
  keyCode?: number;
  isComposing?: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target?: unknown;
}

/** 判断当前运行环境是否为 Apple 平台（macOS / iOS）。 */
export function isMacPlatform(platform?: string): boolean {
  const value =
    platform ??
    (typeof navigator !== 'undefined'
      ? ((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
          ?.platform ??
          navigator.platform ??
          '')
      : '');
  return /mac|iphone|ipad|ipod/i.test(value);
}

/** 判断键盘事件是否正处于中文等 IME 组字态（含 Chromium/WebKit 的 `keyCode === 229`）。 */
export function isImeComposingEvent(event: KeyboardEventLike): boolean {
  return Boolean(event.isComposing) || event.keyCode === 229 || event.key === 'Process';
}

function asElementLike(target: unknown): {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
} | null {
  if (!target || typeof target !== 'object') {
    return null;
  }
  return target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
}

/**
 * 判断目标节点是否位于强制屏蔽全部全局快捷键的独占区域。
 * 命中 `[data-shortcuts-ignore="all"]` 时，即使声明了 `allowInInput: true` 也会放行给目标控件本身。
 */
export function isAllShortcutsIgnoredTarget(target: unknown): boolean {
  const el = asElementLike(target);
  if (!el) {
    return false;
  }
  if (typeof el.getAttribute === 'function' && el.getAttribute('data-shortcuts-ignore') === 'all') {
    return true;
  }
  if (typeof el.closest === 'function' && el.closest('[data-shortcuts-ignore="all"]')) {
    return true;
  }
  return false;
}

/**
 * 判断目标节点是否属于可编辑控件或显式忽略单键快捷键的区域。
 * 包含 `input`、`textarea`、`select`、`contenteditable`、CodeMirror（`.cm-editor`）及 `[data-shortcuts-ignore]`。
 */
export function isEditableTarget(target: unknown): boolean {
  const el = asElementLike(target);
  if (!el) {
    return false;
  }
  const tag = (el.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (el.isContentEditable) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const ce = el.getAttribute('contenteditable');
    if (ce === 'true' || ce === '') {
      return true;
    }
    const ignore = el.getAttribute('data-shortcuts-ignore');
    if (ignore !== null && ignore !== 'false') {
      return true;
    }
  }
  if (
    typeof el.closest === 'function' &&
    el.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], .cm-editor, [data-shortcuts-ignore]:not([data-shortcuts-ignore="false"])'
    )
  ) {
    return true;
  }
  return false;
}

function normalizeKey(key: string): string {
  if (key === ' ') {
    return 'space';
  }
  return key.toLowerCase();
}

/**
 * 判断键盘事件是否命中给定快捷键规格。
 * 自动处理 IME 组字态拦截、可编辑区守卫、平台修饰键映射以及中文输入法下 `/`、`?` 与 macOS Option 的物理键兜底。
 */
export function matchesShortcut(
  event: KeyboardEventLike,
  spec: ShortcutSpec,
  options?: { isMac?: boolean }
): boolean {
  if (spec.enabled === false) {
    return false;
  }
  if (isImeComposingEvent(event)) {
    return false;
  }

  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  if (isAllShortcutsIgnoredTarget(event.target) || isAllShortcutsIgnoredTarget(activeEl)) {
    return false;
  }
  if (!spec.allowInInput && (isEditableTarget(event.target) || isEditableTarget(activeEl))) {
    return false;
  }

  const isMac = options?.isMac ?? isMacPlatform();
  const wantAnyMod = Boolean(spec.anyMod);
  const wantMod = Boolean(spec.mod) || wantAnyMod;
  const wantCtrl = Boolean(spec.ctrl);
  const wantShift = Boolean(spec.shift);
  const wantAlt = Boolean(spec.alt);

  if (wantAnyMod) {
    if (!event.metaKey && !event.ctrlKey) {
      return false;
    }
  } else if (wantCtrl && !wantMod) {
    if (!event.ctrlKey || event.metaKey) {
      return false;
    }
  } else if (wantCtrl && wantMod && isMac) {
    if (!event.metaKey || !event.ctrlKey) {
      return false;
    }
  } else {
    const hasMod = isMac ? event.metaKey : event.ctrlKey;
    const hasOppositeMod = isMac ? event.ctrlKey : event.metaKey;
    if (wantMod !== hasMod) {
      return false;
    }
    if (hasOppositeMod) {
      return false;
    }
  }

  if (wantAlt !== event.altKey) {
    return false;
  }

  const expectedKey = normalizeKey(spec.key);
  const actualKey = normalizeKey(event.key);
  const isShiftedSymbol = expectedKey === '?' || expectedKey === '!';
  if (!isShiftedSymbol && wantShift !== event.shiftKey) {
    return false;
  }

  if (actualKey === expectedKey) {
    return true;
  }

  // 显式指定物理键兜底
  if (spec.code && event.code === spec.code) {
    return true;
  }

  // 中文输入法非组字态下 `/` 产出全角 `、`、`Shift+/` 产出全角 `？`
  if (expectedKey === '/' && (event.key === '、' || event.code === 'Slash')) {
    return !event.shiftKey || wantShift;
  }
  if (expectedKey === '?' && (event.key === '？' || (event.shiftKey && event.code === 'Slash'))) {
    return true;
  }

  // macOS Option+字母/数字/括号 会产出特殊字符（如 Alt+1 -> '¡'、Alt+I -> 'ˆ'），按物理键兜底
  if (wantAlt && event.code) {
    if (expectedKey.length === 1 && event.code.toLowerCase() === `key${expectedKey}`) {
      return true;
    }
    if (expectedKey.length === 1 && /^[0-9]$/.test(expectedKey) && event.code === `Digit${expectedKey}`) {
      return true;
    }
    if (expectedKey === '[' && event.code === 'BracketLeft') {
      return true;
    }
    if (expectedKey === ']' && event.code === 'BracketRight') {
      return true;
    }
  }

  // 组合修饰键下字母按键的物理键兜底（应对中文 IME 下 Cmd+K / Ctrl+K 等产出非英文字符的场景）
  if ((wantMod || wantCtrl) && event.code && expectedKey.length === 1 && /^[a-z]$/.test(expectedKey)) {
    if (event.code.toLowerCase() === `key${expectedKey}`) {
      return true;
    }
  }

  return false;
}

/** 将快捷键规格格式化为适配当前平台的键帽令牌数组（如 `["⌘", "/"]` 或 `["Ctrl", "/"]`）。 */
export function formatShortcut(
  spec: Pick<ShortcutSpec, 'key' | 'mod' | 'anyMod' | 'ctrl' | 'shift' | 'alt'>,
  isMac = isMacPlatform()
): string[] {
  const parts: string[] = [];
  if (spec.mod || spec.anyMod) {
    parts.push(isMac ? '⌘' : 'Ctrl');
  }
  if (spec.ctrl && (!spec.mod || isMac) && !spec.anyMod) {
    parts.push(isMac ? '⌃' : 'Ctrl');
  }
  if (spec.alt) {
    parts.push(isMac ? '⌥' : 'Alt');
  }
  if (spec.shift) {
    parts.push(isMac ? '⇧' : 'Shift');
  }

  const key = spec.key;
  let label: string;
  switch (key) {
    case 'Enter':
      label = '↵';
      break;
    case 'Escape':
      label = 'Esc';
      break;
    case 'Backspace':
      label = '⌫';
      break;
    case 'Delete':
      label = 'Del';
      break;
    case 'ArrowUp':
      label = '↑';
      break;
    case 'ArrowDown':
      label = '↓';
      break;
    case 'ArrowLeft':
      label = '←';
      break;
    case 'ArrowRight':
      label = '→';
      break;
    case ' ':
    case 'Space':
      label = 'Space';
      break;
    default:
      label = key.length === 1 ? key.toUpperCase() : key;
      break;
  }
  parts.push(label);
  return parts;
}

/**
 * 将字符串或字符串数组规范化为非空按键令牌列表。
 * 字符串按 `+` 拆分并去除首尾空白，同时妥善保留 `"+"`、`"Cmd++"`、`"Cmd + +"` 中的字面加号键。
 */
export function parseShortcutKeys(keys: string | readonly string[]): string[] {
  if (typeof keys !== 'string') {
    return keys.map((token) => token.trim()).filter((token) => token.length > 0);
  }
  const raw = keys.trim();
  if (raw.length === 0) {
    return [];
  }
  if (raw === '+') {
    return ['+'];
  }

  const tokens: string[] = [];
  let current = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '+') {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        tokens.push(trimmed);
        current = '';
      } else {
        // 连续或首尾出现的 `+` 代表字面加号按键本身，而非分隔符
        current += ch;
      }
    } else {
      current += ch;
    }
  }

  const tail = current.trim();
  if (tail.length > 0) {
    tokens.push(tail);
  }
  return tokens;
}

/** 判断未知值是否为结构化 `ShortcutSpec`（区别于字符串或键帽数组）。 */
export function isShortcutSpec(value: unknown): value is ShortcutSpec {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { key?: unknown }).key === 'string'
  );
}

/**
 * 将字符串、键帽数组或 `ShortcutSpec` 统一解析为适配当前平台的键帽令牌列表。
 * 若规格显式标记 `enabled: false`，返回空数组。
 */
export function resolveShortcutKeys(
  input: string | readonly string[] | ShortcutSpec | undefined | null,
  isMac = isMacPlatform()
): string[] {
  if (input === undefined || input === null) {
    return [];
  }
  if (isShortcutSpec(input)) {
    if (input.enabled === false) {
      return [];
    }
    return formatShortcut(input, isMac);
  }
  return parseShortcutKeys(input);
}

/**
 * 决策 3A 命令面板呼出键判定：
 * - 全平台主入口：`Mod+K`（`allowInInput: true`，物理键 `KeyK` 兜底）
 * - macOS 额外兜底：非输入态 `Ctrl+K`（`allowInInput: false`，避免冲突 macOS 输入框内 Emacs 行尾删除，同时适配拦截 `Cmd+K` 的 IDE 侧栏）
 */
export function matchesCommandPaletteShortcut(
  event: KeyboardEventLike,
  options?: { isMac?: boolean }
): boolean {
  const isMac = options?.isMac ?? isMacPlatform();
  if (
    matchesShortcut(
      event,
      { key: 'k', mod: true, allowInInput: true, code: 'KeyK' },
      { isMac }
    )
  ) {
    return true;
  }
  if (
    isMac &&
    matchesShortcut(
      event,
      { key: 'k', ctrl: true, allowInInput: false, code: 'KeyK' },
      { isMac }
    )
  ) {
    return true;
  }
  return false;
}

/** 最小作用域条目结构，供纯函数聚合活跃绑定。 */
export interface ShortcutScopeLike {
  order: number;
  getBindings: () => readonly ShortcutBinding[];
}

/**
 * 从已挂载作用域列表中聚合当前全部活跃（`enabled !== false`）绑定。
 * 同 `id` 绑定按优先级降序、后挂载优先去重，确保与全局派发及单源键帽查询保持一致。
 */
export function collectActiveBindings(
  scopes: readonly ShortcutScopeLike[]
): ShortcutBinding[] {
  interface RankedEntry {
    binding: ShortcutBinding;
    priority: number;
    order: number;
    seq: number;
  }

  const byId = new Map<string, RankedEntry>();
  const anonymous: RankedEntry[] = [];
  let seq = 0;

  for (const scope of scopes) {
    for (const binding of scope.getBindings()) {
      if (binding.enabled === false) {
        continue;
      }
      const entry: RankedEntry = {
        binding,
        priority: binding.priority ?? 0,
        order: scope.order,
        seq: seq++,
      };
      if (binding.id) {
        const existing = byId.get(binding.id);
        if (
          !existing ||
          entry.priority > existing.priority ||
          (entry.priority === existing.priority && entry.order >= existing.order)
        ) {
          byId.set(binding.id, entry);
        }
      } else {
        anonymous.push(entry);
      }
    }
  }

  const merged = [...byId.values(), ...anonymous].sort((a, b) => a.seq - b.seq);
  return merged.map((item) => item.binding);
}

/**
 * 按唯一 `id` 从活跃绑定列表查询当前平台格式化后的键帽令牌数组。
 * 未找到或已禁用时返回 `null`。
 */
export function getShortcutKeysFromBindings(
  bindings: readonly ShortcutBinding[],
  id: string,
  isMac = isMacPlatform()
): string[] | null {
  if (!id) {
    return null;
  }
  for (const binding of bindings) {
    if (binding.id !== id || binding.enabled === false) {
      continue;
    }
    const keys =
      binding.displayKeys !== undefined
        ? parseShortcutKeys(binding.displayKeys)
        : formatShortcut(binding, isMac);
    return keys.length > 0 ? keys : null;
  }
  return null;
}

/** 命令面板单条命令数据模型（框架无关基类）。 */
export interface CommandItemBase<TIcon = unknown> {
  /** 唯一标识，用于去重与渲染 key。 */
  id: string;
  /** 命令主标题。 */
  label: string;
  /** 所属分组标题；缺省时归入默认分组。 */
  group?: string;
  /** 可选补充描述文字。 */
  description?: string;
  /** 额外检索关键词（支持英文别名、ID、中文同义词等）。 */
  keywords?: readonly string[];
  /** 可选前置图标。 */
  icon?: TIcon;
  /** 可选静态或规格化快捷键展示。 */
  shortcut?: string | readonly string[] | ShortcutSpec;
  /** 可选关联的活跃快捷键 ID（自动从单源注册表解析键帽）。 */
  shortcutId?: string;
  /** 是否禁用（键盘导航自动跳过且不可触发）。 */
  disabled?: boolean;
  /** 是否在命令面板中隐藏。 */
  hidden?: boolean;
  /** 选中执行回调。 */
  onSelect: () => void;
}

/** 命令面板分组结果。 */
export interface CommandGroup<T extends CommandItemBase<unknown> = CommandItemBase> {
  title: string;
  items: readonly T[];
}

function createSyntheticKeyboardEvent(key: string): KeyboardEvent {
  if (typeof KeyboardEvent !== 'undefined') {
    return new KeyboardEvent('keydown', { key });
  }
  return {
    key,
    preventDefault() {},
    stopPropagation() {},
  } as unknown as KeyboardEvent;
}

/**
 * 将当前活跃且可执行的 `ShortcutBinding`（排除 `docOnly`、禁用项及无 `handler`/`label` 项）
 * 自动转换为命令面板条目，并可附带内置快捷键速查命令。
 */
export function buildCommandsFromBindings(
  bindings: readonly ShortcutBinding[],
  options?: {
    isMac?: boolean;
    defaultGroup?: string;
    includeHelpItem?: boolean;
    helpGroupTitle?: string;
    helpItemLabel?: string;
    helpItemDescription?: string;
    onOpenHelp?: () => void;
  }
): CommandItemBase<never>[] {
  const isMac = options?.isMac ?? isMacPlatform();
  const defaultGroup = options?.defaultGroup ?? 'General';
  const items: CommandItemBase<never>[] = [];
  const seenIds = new Set<string>();

  for (const binding of bindings) {
    if (binding.docOnly || binding.enabled === false || !binding.handler) {
      continue;
    }
    const label = binding.label?.trim();
    if (!label) {
      continue;
    }
    const group = binding.group?.trim() || defaultGroup;
    const keys =
      binding.displayKeys !== undefined
        ? parseShortcutKeys(binding.displayKeys)
        : formatShortcut(binding, isMac);
    const id = binding.id ?? `__binding__:${group}:${label}:${keys.join('+')}`;
    if (seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);
    const handler = binding.handler;
    items.push({
      id,
      label,
      group,
      description: binding.description,
      shortcut: keys,
      shortcutId: binding.id,
      onSelect: () => {
        handler(createSyntheticKeyboardEvent(binding.key));
      },
    });
  }

  if (options?.includeHelpItem && options.onOpenHelp) {
    const helpId = '__arch_help_modal__';
    if (!seenIds.has(helpId)) {
      const onOpenHelp = options.onOpenHelp;
      items.push({
        id: helpId,
        label: options.helpItemLabel ?? 'Toggle shortcuts help',
        group: options.helpGroupTitle ?? defaultGroup,
        description: options.helpItemDescription,
        keywords: ['shortcuts', 'keyboard', 'help', 'keybindings', '快捷键', '帮助'],
        shortcut: formatShortcut({ key: '/', mod: true }, isMac),
        onSelect: () => {
          onOpenHelp();
        },
      });
    }
  }

  return items;
}

/**
 * 合并显式注册的业务命令与自动转换的快捷键命令：
 * 显式命令优先保留（含图标、关键词与排序），按 `id` 及 `shortcutId` 去重，避免重复展示同一操作。
 */
export function mergeCommandItems<T extends CommandItemBase<unknown>>(
  explicitItems: readonly T[],
  bindingItems: readonly T[]
): T[] {
  const merged: T[] = [];
  const seenIds = new Set<string>();
  const claimedShortcutIds = new Set<string>();

  for (const item of explicitItems) {
    if (!item.id || seenIds.has(item.id)) {
      continue;
    }
    seenIds.add(item.id);
    if (item.shortcutId) {
      claimedShortcutIds.add(item.shortcutId);
    }
    merged.push(item);
  }

  for (const item of bindingItems) {
    if (!item.id || seenIds.has(item.id)) {
      continue;
    }
    if (item.shortcutId && claimedShortcutIds.has(item.shortcutId)) {
      continue;
    }
    seenIds.add(item.id);
    merged.push(item);
  }

  return merged;
}

function scoreCommandMatch(item: CommandItemBase<unknown>, tokens: readonly string[]): number {
  const label = item.label.toLowerCase();
  const description = (item.description ?? '').toLowerCase();
  const group = (item.group ?? '').toLowerCase();
  const id = item.id.toLowerCase();
  const keywords = (item.keywords ?? []).map((k) => k.toLowerCase());

  let totalScore = 0;
  for (const token of tokens) {
    if (label === token) {
      totalScore += 120;
    } else if (label.startsWith(token)) {
      totalScore += 80;
    } else if (label.includes(token)) {
      totalScore += 50;
    } else if (keywords.some((k) => k === token || k.startsWith(token))) {
      totalScore += 40;
    } else if (keywords.some((k) => k.includes(token))) {
      totalScore += 30;
    } else if (description.includes(token)) {
      totalScore += 20;
    } else if (group.includes(token) || id.includes(token)) {
      totalScore += 10;
    } else {
      return -1;
    }
  }
  return totalScore;
}

/**
 * 对命令列表执行多词不区分大小写过滤与分组，保留空查询时的原始顺序并在非空查询时按匹配度组内排序。
 */
export function filterAndGroupCommands<T extends CommandItemBase<unknown>>(
  items: readonly T[],
  query: string,
  defaultGroupTitle = 'General'
): CommandGroup<T>[] {
  const normalized = query.trim().toLowerCase();
  const tokens = normalized.length > 0 ? normalized.split(/\s+/).filter(Boolean) : [];
  const buckets = new Map<string, Array<{ item: T; score: number; index: number }>>();

  items.forEach((item, index) => {
    if (item.hidden) {
      return;
    }
    let score = 0;
    if (tokens.length > 0) {
      score = scoreCommandMatch(item, tokens);
      if (score < 0) {
        return;
      }
    }
    const groupTitle = item.group?.trim() || defaultGroupTitle;
    let bucket = buckets.get(groupTitle);
    if (!bucket) {
      bucket = [];
      buckets.set(groupTitle, bucket);
    }
    bucket.push({ item, score, index });
  });

  const groups: CommandGroup<T>[] = [];
  for (const [title, entries] of buckets.entries()) {
    if (tokens.length > 0) {
      entries.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
    }
    groups.push({
      title,
      items: entries.map((e) => e.item),
    });
  }
  return groups;
}

/**
 * 循环键盘导航索引查找（跳过 `disabled: true` 项）。
 * 若全部不可用或列表为空则返回 `-1`。
 */
export function findNextEnabledCommandIndex(
  items: readonly { disabled?: boolean }[],
  currentIndex: number,
  direction: 1 | -1
): number {
  const len = items.length;
  if (len === 0) {
    return -1;
  }

  if (currentIndex < 0 || currentIndex >= len) {
    const start = direction === 1 ? 0 : len - 1;
    for (let step = 0; step < len; step += 1) {
      const idx = (start + direction * step + len) % len;
      if (!items[idx]?.disabled) {
        return idx;
      }
    }
    return -1;
  }

  for (let step = 1; step <= len; step += 1) {
    const idx = (currentIndex + direction * step + len * 2) % len;
    if (!items[idx]?.disabled) {
      return idx;
    }
  }
  return -1;
}
