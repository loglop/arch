/**
 * 声明式快捷键上下文、注册表、速查弹窗、命令面板与触发按钮。
 * 通过单一活跃注册表聚合页面与子组件快捷键，使 `ShortcutsModal`、`ShortcutHint`、
 * `IconTooltip` 与 `CommandPalette` 自动与真实活跃绑定保持单源同步：
 * - 内置 `Mod+/`（含 IDE 侧栏 `Ctrl+/` 兜底）与单键 `?` 呼出速查弹窗
 * - 可选内置 `Mod+K`（`allowInInput: true`）+ macOS 非输入态 `Ctrl+K` 兜底呼出命令面板（决策 3A）
 */
import * as React from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Keyboard, MagnifyingGlass, X } from '@phosphor-icons/react';
import {
  buildCommandsFromBindings,
  collectActiveBindings,
  filterAndGroupCommands,
  findNextEnabledCommandIndex,
  formatShortcut,
  getShortcutKeysFromBindings,
  isImeComposingEvent,
  isMacPlatform,
  isShortcutSpec,
  matchesCommandPaletteShortcut,
  matchesShortcut,
  mergeCommandItems,
  parseShortcutKeys,
  resolveShortcutKeys,
  type CommandGroup,
  type CommandItemBase,
  type ShortcutBinding,
  type ShortcutGroup,
  type ShortcutItem,
  type ShortcutSpec,
} from '../lib/shortcuts';

export type { ShortcutBinding, ShortcutGroup, ShortcutItem, ShortcutSpec };

/** 命令面板单条命令（支持 React 图标节点）。 */
export interface CommandItem extends CommandItemBase<React.ReactNode> {}

/** 快捷键上下文向外暴露的控制与只读状态。 */
export interface ShortcutContextValue {
  /** 速查弹窗当前是否打开。 */
  helpOpen: boolean;
  /** 设置速查弹窗打开状态。 */
  setHelpOpen: (open: boolean) => void;
  /** 打开速查弹窗。 */
  openHelp: () => void;
  /** 关闭速查弹窗。 */
  closeHelp: () => void;
  /** 切换速查弹窗开关状态。 */
  toggleHelp: () => void;
  /** 命令面板当前是否打开。 */
  paletteOpen: boolean;
  /** 设置命令面板打开状态。 */
  setPaletteOpen: (open: boolean) => void;
  /** 打开命令面板。 */
  openPalette: () => void;
  /** 关闭命令面板。 */
  closePalette: () => void;
  /** 切换命令面板开关状态。 */
  togglePalette: () => void;
  /** 是否已在 `ShortcutProvider` 上启用命令面板。 */
  commandPaletteEnabled: boolean;
  /** 根据当前所有已挂载作用域动态聚合出的速查分组列表。 */
  groups: readonly ShortcutGroup[];
  /** 当前所有已挂载作用域中活跃（`enabled !== false`）的快捷键绑定列表。 */
  activeBindings: readonly ShortcutBinding[];
  /** 按唯一 ID 查询当前活跃快捷键的平台格式化键帽；未注册或已禁用时返回 `null`。 */
  getShortcutKeys: (id: string) => readonly string[] | null;
  /** 当前合并后的全部命令面板条目（含显式业务命令、活跃可执行快捷键与内置速查入口）。 */
  commandItems: readonly CommandItem[];
  /** 当前判断的平台标记（`true` 为 macOS/iOS）。 */
  isMac: boolean;
  /** 注册一个快捷键作用域并返回注销函数（内部供 `useShortcuts` 使用）。 */
  registerScope: (getBindings: () => readonly ShortcutBinding[]) => () => void;
  /** 通知快捷键注册表元数据变化，触发速查分组与键帽查询重算。 */
  notifyRegistryChange: () => void;
  /** 注册一个命令作用域并返回注销函数（内部供 `useCommandItems` 使用）。 */
  registerCommandScope: (getItems: () => readonly CommandItem[]) => () => void;
  /** 通知命令注册表变化，触发命令面板条目重算。 */
  notifyCommandRegistryChange: () => void;
}

const ShortcutContext = React.createContext<ShortcutContextValue | null>(null);

interface ScopeEntry {
  scopeId: number;
  order: number;
  getBindings: () => readonly ShortcutBinding[];
}

interface CommandScopeEntry {
  scopeId: number;
  order: number;
  getItems: () => readonly CommandItem[];
}

/** 键帽尺寸规格。 */
export type KeycapSize = 'xs' | 'sm' | 'md';

/** 键帽外观变体：`default` 适配浅/暗常规表面，`inverted` 适配深色浮层（如 Tooltip）。 */
export type KeycapVariant = 'default' | 'inverted';

/** `Keycap` 组件属性。 */
export interface KeycapProps extends React.HTMLAttributes<HTMLElement> {
  size?: KeycapSize;
  variant?: KeycapVariant;
  children: React.ReactNode;
}

const KEYCAP_SIZE_CLASSES: Record<KeycapSize, string> = {
  xs: 'h-4 min-w-4 rounded px-1 text-[9.5px]',
  sm: 'h-5 min-w-5 rounded-md px-1.5 text-[10px]',
  md: 'h-6 min-w-6 rounded-md px-2 text-[11px]',
};

const KEYCAP_VARIANT_CLASSES: Record<KeycapVariant, string> = {
  default:
    'border-slate-300 bg-slate-100 text-slate-600 shadow-[inset_0_-1px_0_rgba(148,163,184,0.35)]',
  inverted: 'border-white/20 bg-white/15 text-slate-100 shadow-none',
};

/** 渲染单个 `<kbd>` 快捷键键帽。 */
export const Keycap = React.forwardRef<HTMLElement, KeycapProps>(function Keycap(
  { size = 'md', variant = 'default', className, children, ...rest },
  ref
) {
  return (
    <kbd
      ref={ref}
      className={[
        'inline-flex shrink-0 items-center justify-center border font-mono font-semibold leading-none tracking-tight whitespace-nowrap select-none',
        KEYCAP_SIZE_CLASSES[size],
        KEYCAP_VARIANT_CLASSES[variant],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </kbd>
  );
});

/** `ShortcutKeys` 组件属性。 */
export interface ShortcutKeysProps {
  keys: string | readonly string[];
  size?: KeycapSize;
  variant?: KeycapVariant;
  separator?: React.ReactNode;
  className?: string;
  ariaLabel?: string;
}

/** 渲染一组组合键键帽；当解析结果为空时返回 `null`。 */
export function ShortcutKeys({
  keys,
  size = 'md',
  variant = 'default',
  separator,
  className,
  ariaLabel,
}: ShortcutKeysProps): React.ReactElement | null {
  const parsed = parseShortcutKeys(keys);
  if (parsed.length === 0) {
    return null;
  }

  return (
    <span
      className={['inline-flex shrink-0 items-center gap-1', className].filter(Boolean).join(' ')}
      aria-label={ariaLabel}
    >
      {parsed.map((token, index) => (
        <React.Fragment key={`${token}-${index}`}>
          {index > 0 && separator !== undefined && separator !== null && (
            <span
              className={
                variant === 'inverted'
                  ? 'text-[10px] leading-none text-slate-300 select-none'
                  : 'text-[10px] leading-none text-slate-400 select-none'
              }
              aria-hidden="true"
            >
              {separator}
            </span>
          )}
          <Keycap size={size} variant={variant}>
            {token}
          </Keycap>
        </React.Fragment>
      ))}
    </span>
  );
}

/**
 * 读取指定快捷键 ID（从活跃单源注册表查询）或 `ShortcutSpec` 的当前平台格式化键帽。
 * 在 `ShortcutProvider` 外安全降级：ID 查询返回 `null`，`ShortcutSpec` 按当前平台格式化。
 */
export function useShortcutKeys(
  idOrSpec?: string | ShortcutSpec | null
): readonly string[] | null {
  const ctx = React.useContext(ShortcutContext);
  const isMac = ctx?.isMac ?? isMacPlatform();

  if (idOrSpec === undefined || idOrSpec === null) {
    return null;
  }
  if (typeof idOrSpec === 'string') {
    return ctx ? ctx.getShortcutKeys(idOrSpec) : null;
  }
  if (isShortcutSpec(idOrSpec)) {
    if (idOrSpec.enabled === false) {
      return null;
    }
    const keys = formatShortcut(idOrSpec, isMac);
    return keys.length > 0 ? keys : null;
  }
  return null;
}

/** `ShortcutHint` 组件属性。 */
export interface ShortcutHintProps {
  /** 从活跃快捷键注册表按 ID 读取键帽（未注册或已禁用时自动隐藏）。 */
  id?: string;
  /** 静态键帽字符串或令牌数组（未提供 `id` / `spec` 时生效）。 */
  keys?: string | readonly string[];
  /** 结构化快捷键规格（未提供 `id` 时按当前平台自动格式化）。 */
  spec?: ShortcutSpec;
  /** 键帽尺寸（默认 `'xs'`）。 */
  size?: KeycapSize;
  /** 键帽外观变体（默认 `'default'`）。 */
  variant?: KeycapVariant;
  /** 是否在移动端/窄屏自动隐藏（默认 `true`）。 */
  hideOnMobile?: boolean;
  /** 附加容器类名。 */
  className?: string;
  /** 可选无障碍标签；缺省时作为装饰提示添加 `aria-hidden="true"`。 */
  ariaLabel?: string;
}

/**
 * 单源内联快捷键键帽提示组件。
 * 优先从 `ShortcutProvider` 活跃注册表按 `id` 读取；当快捷键禁用或不存在时返回 `null`。
 */
export function ShortcutHint({
  id,
  keys,
  spec,
  size = 'xs',
  variant = 'default',
  hideOnMobile = true,
  className,
  ariaLabel,
}: ShortcutHintProps): React.ReactElement | null {
  const ctx = React.useContext(ShortcutContext);
  const isMac = ctx?.isMac ?? isMacPlatform();

  let resolved: readonly string[] | null = null;
  if (id !== undefined) {
    resolved = ctx ? ctx.getShortcutKeys(id) : null;
  } else if (spec !== undefined) {
    if (spec.enabled !== false) {
      resolved = formatShortcut(spec, isMac);
    }
  } else if (keys !== undefined) {
    resolved = parseShortcutKeys(keys);
  }

  if (!resolved || resolved.length === 0) {
    return null;
  }

  return (
    <span
      className={[
        hideOnMobile ? 'hidden sm:inline-flex' : 'inline-flex',
        'shrink-0 items-center',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      aria-hidden={ariaLabel ? undefined : true}
      aria-label={ariaLabel}
    >
      <ShortcutKeys keys={resolved} size={size} variant={variant} />
    </span>
  );
}

/** `ShortcutsModal` 组件属性。 */
export interface ShortcutsModalProps {
  /** 弹窗是否打开；在 `ShortcutProvider` 内可省略以自动受控。 */
  open?: boolean;
  /** 打开状态变更回调；在 `ShortcutProvider` 内可省略以自动受控。 */
  onOpenChange?: (open: boolean) => void;
  /** 要展示的快捷键分组列表；在 `ShortcutProvider` 内可省略以自动消费活跃注册表。 */
  groups?: readonly ShortcutGroup[];
  /** 在自动注册分组之外额外追加的静态分组。 */
  extraGroups?: readonly ShortcutGroup[];
  /** 弹窗主标题。 */
  title?: string;
  /** 可选副标题或说明文案。 */
  description?: string;
  /** 无任何可用快捷键时的空状态提示。 */
  emptyText?: string;
  /** 备选按键之间的连接词（如 `"or"` / `"或"`）。 */
  orText?: string;
  /** 关闭按钮无障碍标签。 */
  closeLabel?: string;
  /** 可选底部附加区域。 */
  footer?: React.ReactNode;
  /** 弹窗容器附加类名。 */
  className?: string;
}

function mergeShortcutGroups(
  primary: readonly ShortcutGroup[],
  extra?: readonly ShortcutGroup[]
): ShortcutGroup[] {
  if (!extra || extra.length === 0) {
    return [...primary];
  }
  const map = new Map<string, ShortcutItem[]>();
  for (const g of [...primary, ...extra]) {
    const existing = map.get(g.title);
    if (existing) {
      existing.push(...g.items);
    } else {
      map.set(g.title, [...g.items]);
    }
  }
  return Array.from(map.entries()).map(([title, items]) => ({ title, items }));
}

/**
 * 键盘快捷键速查弹窗（基于 `@base-ui/react/dialog`）。
 * 窄屏（含 MCP 侧栏）自动单列布局，宽屏（`>= 640px`）多分组时双列网格呈现。
 */
export function ShortcutsModal({
  open: openProp,
  onOpenChange: onOpenChangeProp,
  groups: groupsProp,
  extraGroups,
  title = 'Keyboard Shortcuts',
  description,
  emptyText = 'No shortcuts available in this view',
  orText = 'or',
  closeLabel = 'Close',
  footer,
  className,
}: ShortcutsModalProps): React.ReactElement {
  const ctx = React.useContext(ShortcutContext);
  const open = openProp ?? ctx?.helpOpen ?? false;
  const handleOpenChange = onOpenChangeProp ?? ctx?.setHelpOpen ?? (() => {});
  const resolvedGroups = mergeShortcutGroups(groupsProp ?? ctx?.groups ?? [], extraGroups);
  const isSingleColumn = resolvedGroups.length <= 1;

  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => handleOpenChange(nextOpen)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[2px] transition-opacity duration-150" />
        <Dialog.Popup
          className={[
            'fixed top-1/2 left-1/2 z-50 flex max-h-[84dvh] w-[min(92vw,42rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl outline-none',
            className,
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3.5">
            <div className="flex min-w-0 items-start gap-2.5">
              <span
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700"
                aria-hidden="true"
              >
                <Keyboard size={17} />
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <Dialog.Title className="text-[14.5px] font-semibold leading-snug text-slate-900">
                  {title}
                </Dialog.Title>
                {description && (
                  <Dialog.Description className="text-[12px] leading-snug text-slate-500">
                    {description}
                  </Dialog.Description>
                )}
              </div>
            </div>

            <Dialog.Close
              aria-label={closeLabel}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 cursor-pointer"
            >
              <X size={15} aria-hidden="true" />
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
            {resolvedGroups.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-slate-500">{emptyText}</div>
            ) : (
              <div
                className={
                  isSingleColumn
                    ? 'grid grid-cols-1 gap-5'
                    : 'grid grid-cols-1 gap-5 sm:grid-cols-2'
                }
              >
                {resolvedGroups.map((group) => (
                  <section key={group.title} className="flex min-w-0 flex-col gap-2">
                    <h3 className="border-b border-slate-200 pb-1.5 text-[12px] font-semibold text-slate-500">
                      {group.title}
                    </h3>
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {group.items.map((item, idx) => (
                        <li
                          key={`${group.title}-${item.label}-${idx}`}
                          className="flex min-h-7 items-center justify-between gap-3"
                        >
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="text-[13px] leading-snug text-slate-800">
                              {item.label}
                            </span>
                            {item.description && (
                              <span className="text-[11px] leading-snug text-slate-500">
                                {item.description}
                              </span>
                            )}
                          </div>
                          <div className="inline-flex shrink-0 items-center gap-1.5">
                            <ShortcutKeys keys={item.keys} size="sm" />
                            {item.altKeys !== undefined && (
                              <>
                                <span
                                  className="text-[11px] text-slate-400 select-none"
                                  aria-hidden="true"
                                >
                                  {orText}
                                </span>
                                <ShortcutKeys keys={item.altKeys} size="sm" />
                              </>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </div>

          {footer !== undefined && footer !== null && (
            <div className="border-t border-slate-200 bg-slate-50 px-5 py-2.5 text-[12px] text-slate-500">
              {footer}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** `CommandPalette` 底部键盘提示文案。 */
export interface CommandPaletteFooterHints {
  navigate?: string;
  select?: string;
  close?: string;
}

/** `CommandPalette` 组件属性。 */
export interface CommandPaletteProps {
  /** 是否打开；在 `ShortcutProvider` 内可省略以自动受控。 */
  open?: boolean;
  /** 打开状态变更回调；在 `ShortcutProvider` 内可省略以自动受控。 */
  onOpenChange?: (open: boolean) => void;
  /** 命令条目列表；在 `ShortcutProvider` 内可省略以自动消费聚合命令。 */
  items?: readonly CommandItem[];
  /** 无障碍对话框标题。 */
  title?: string;
  /** 搜索输入框占位符。 */
  placeholder?: string;
  /** 无匹配结果时的空状态文案。 */
  emptyText?: string;
  /** 未显式声明 `group` 的命令默认归属分组标题。 */
  defaultGroupTitle?: string;
  /** 关闭按钮无障碍标签。 */
  closeLabel?: string;
  /** 清空搜索词按钮无障碍标签。 */
  clearLabel?: string;
  /** 底部键盘操作提示文案。 */
  footerHints?: CommandPaletteFooterHints;
  /** 弹窗容器附加类名。 */
  className?: string;
}

/**
 * 自包含双语命令面板（基于 `@base-ui/react/dialog` + `@phosphor-icons/react`）。
 * 支持中文 IME 组字态安全守卫、分组过滤、循环键盘导航（跳过禁用项）、背景快捷键隔离，
 * 以及自动跟随 `arch/ui` 亮/暗主题 Token。
 */
export function CommandPalette({
  open: openProp,
  onOpenChange: onOpenChangeProp,
  items: itemsProp,
  title = 'Command Palette',
  placeholder = 'Type a command or search…',
  emptyText = 'No matching commands',
  defaultGroupTitle = 'General',
  closeLabel = 'Close',
  clearLabel = 'Clear',
  footerHints,
  className,
}: CommandPaletteProps): React.ReactElement {
  const ctx = React.useContext(ShortcutContext);
  const open = openProp ?? ctx?.paletteOpen ?? false;
  const handleOpenChange = onOpenChangeProp ?? ctx?.setPaletteOpen ?? (() => {});
  const isMac = ctx?.isMac ?? isMacPlatform();
  const sourceItems = itemsProp ?? ctx?.commandItems ?? [];

  const [query, setQuery] = React.useState('');
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const isComposingRef = React.useRef(false);
  const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const listboxId = React.useId();

  const grouped: CommandGroup<CommandItem>[] = React.useMemo(
    () => filterAndGroupCommands(sourceItems, query, defaultGroupTitle),
    [sourceItems, query, defaultGroupTitle]
  );

  const flatItems = React.useMemo(
    () => grouped.flatMap((group) => group.items),
    [grouped]
  );

  // 打开面板时重置搜索词并聚焦输入框
  React.useEffect(() => {
    if (!open) {
      isComposingRef.current = false;
      return;
    }
    setQuery('');
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  // 过滤结果变化或打开时，将高亮项重置为首个可用命令
  React.useEffect(() => {
    if (!open) {
      return;
    }
    setActiveIndex(findNextEnabledCommandIndex(flatItems, -1, 1));
  }, [open, query, flatItems]);

  // 键盘切换高亮项时自动滚入可视区域
  React.useEffect(() => {
    if (!open || activeIndex < 0) {
      return;
    }
    const el = itemRefs.current[activeIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  const executeItem = React.useCallback(
    (item: CommandItem | undefined) => {
      if (!item || item.disabled) {
        return;
      }
      handleOpenChange(false);
      // 下一微任务执行，避免目标回调打开另一弹窗时与当前 Dialog 关闭态竞争焦点
      queueMicrotask(() => {
        item.onSelect();
      });
    },
    [handleOpenChange]
  );

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const composing = isComposingRef.current || isImeComposingEvent(event.nativeEvent);
    if (composing) {
      // 中文 IME 组字期间按 Escape 仅取消组字，不关闭命令面板
      if (event.key === 'Escape') {
        event.stopPropagation();
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => findNextEnabledCommandIndex(flatItems, prev, 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => findNextEnabledCommandIndex(flatItems, prev, -1));
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(findNextEnabledCommandIndex(flatItems, -1, 1));
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(findNextEnabledCommandIndex(flatItems, -1, -1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (activeIndex >= 0 && activeIndex < flatItems.length) {
        executeItem(flatItems[activeIndex]);
      }
    }
  };

  const resolveItemKeys = (item: CommandItem): readonly string[] | null => {
    if (item.shortcutId && ctx) {
      const fromRegistry = ctx.getShortcutKeys(item.shortcutId);
      if (fromRegistry && fromRegistry.length > 0) {
        return fromRegistry;
      }
    }
    const fallback = resolveShortcutKeys(item.shortcut, isMac);
    return fallback.length > 0 ? fallback : null;
  };

  const activeOptionId =
    activeIndex >= 0 && activeIndex < flatItems.length
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  let runningFlatIndex = 0;

  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => handleOpenChange(nextOpen)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[2px] transition-opacity duration-150" />
        <Dialog.Popup
          onKeyDown={handleKeyDown}
          className={[
            'fixed top-[12vh] left-1/2 z-50 flex max-h-[min(76dvh,34rem)] w-[min(94vw,36rem)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none',
            className,
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>

          {/* Search Input Row */}
          <div className="flex shrink-0 items-center gap-2.5 border-b border-slate-200 bg-white px-4 py-3">
            <MagnifyingGlass
              size={17}
              className="shrink-0 text-slate-400"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-label={title}
              aria-expanded={open}
              aria-autocomplete="list"
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
              }}
              placeholder={placeholder}
              className="min-w-0 flex-1 border-0 !bg-transparent text-[14px] text-slate-900 placeholder:text-slate-400 focus:outline-none"
            />
            {query.length > 0 && (
              <button
                type="button"
                aria-label={clearLabel}
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
            <Dialog.Close
              aria-label={closeLabel}
              className="inline-flex h-6 shrink-0 items-center justify-center rounded-md px-1 text-slate-400 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            >
              <Keycap size="xs">Esc</Keycap>
            </Dialog.Close>
          </div>

          {/* Command List */}
          <div
            id={listboxId}
            role="listbox"
            aria-label={title}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
          >
            {grouped.length === 0 ? (
              <div className="px-4 py-10 text-center text-[13px] text-slate-500">
                {emptyText}
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {grouped.map((group) => (
                  <div
                    key={group.title}
                    role="group"
                    aria-label={group.title}
                    className="flex flex-col gap-0.5"
                  >
                    <div className="px-2.5 pt-1 pb-1 text-[11px] font-semibold tracking-wide text-slate-400 select-none">
                      {group.title}
                    </div>
                    {group.items.map((item) => {
                      const idx = runningFlatIndex++;
                      const isActive = idx === activeIndex && !item.disabled;
                      const keys = resolveItemKeys(item);
                      return (
                        <button
                          key={item.id}
                          id={`${listboxId}-opt-${idx}`}
                          ref={(node) => {
                            itemRefs.current[idx] = node;
                          }}
                          type="button"
                          role="option"
                          disabled={item.disabled}
                          aria-selected={isActive}
                          aria-disabled={item.disabled || undefined}
                          onMouseEnter={() => {
                            if (!item.disabled) {
                              setActiveIndex(idx);
                            }
                          }}
                          onClick={() => executeItem(item)}
                          className={[
                            'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors duration-100',
                            item.disabled
                              ? 'cursor-not-allowed opacity-45 text-slate-400'
                              : isActive
                                ? 'bg-blue-50 text-blue-900 cursor-pointer'
                                : 'text-slate-800 hover:bg-slate-100 cursor-pointer',
                          ].join(' ')}
                        >
                          <span className="flex min-w-0 flex-1 items-center gap-2.5">
                            {item.icon !== undefined && item.icon !== null && (
                              <span
                                className={[
                                  'inline-flex h-5 w-5 shrink-0 items-center justify-center',
                                  isActive ? 'text-blue-600' : 'text-slate-400',
                                ].join(' ')}
                                aria-hidden="true"
                              >
                                {item.icon}
                              </span>
                            )}
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate text-[13px] font-medium leading-snug">
                                {item.label}
                              </span>
                              {item.description && (
                                <span
                                  className={[
                                    'truncate text-[11.5px] leading-snug',
                                    isActive ? 'text-blue-700/85' : 'text-slate-500',
                                  ].join(' ')}
                                >
                                  {item.description}
                                </span>
                              )}
                            </span>
                          </span>
                          {keys && keys.length > 0 && (
                            <ShortcutKeys keys={keys} size="xs" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Footer Keyboard Hints */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2 text-[11px] text-slate-500 select-none">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <ShortcutKeys keys={['↑', '↓']} size="xs" />
                <span>{footerHints?.navigate ?? 'Navigate'}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Keycap size="xs">↵</Keycap>
                <span>{footerHints?.select ?? 'Select'}</span>
              </span>
            </div>
            <span className="inline-flex items-center gap-1">
              <Keycap size="xs">Esc</Keycap>
              <span>{footerHints?.close ?? 'Close'}</span>
            </span>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** `ShortcutProvider` 组件属性。 */
export interface ShortcutProviderProps {
  children: React.ReactNode;
  /** 是否启用内置 `Mod+/` 与 `?` 快捷键开关速查弹窗（默认 `true`）。 */
  enableHelpShortcut?: boolean;
  /** 是否在 Provider 内自动挂载 `ShortcutsModal`（默认 `true`）。 */
  renderModal?: boolean;
  /** 内置速查弹窗附加属性（覆盖标题、说明、页脚或追加静态分组）。 */
  modalProps?: Omit<ShortcutsModalProps, 'open' | 'onOpenChange'>;
  /** 内置速查快捷键所属分组标题。 */
  helpGroupTitle?: string;
  /** 内置速查快捷键功能标签。 */
  helpItemLabel?: string;
  /** 内置速查快捷键补充说明。 */
  helpItemDescription?: string;
  /** 是否启用内置 `Mod+K`（+ macOS 非输入态 `Ctrl+K`）命令面板（默认 `false`）。 */
  enableCommandPalette?: boolean;
  /** 内置命令面板附加属性（覆盖标题、占位符、空状态、底部提示等）。 */
  commandPaletteProps?: Omit<CommandPaletteProps, 'open' | 'onOpenChange'>;
  /** 命令面板速查条目所属分组标题（默认复用 `helpGroupTitle`）。 */
  paletteGroupTitle?: string;
  /** 命令面板速查条目功能标签。 */
  paletteItemLabel?: string;
  /** 命令面板速查条目补充说明。 */
  paletteItemDescription?: string;
  /** 覆盖平台判断（主要用于单元测试）。 */
  isMac?: boolean;
}

function buildGroupsFromScopes(
  activeBindings: readonly ShortcutBinding[],
  isMac: boolean,
  includeHelpEntry: boolean,
  helpGroupTitle: string,
  helpItemLabel: string,
  helpItemDescription: string | undefined,
  includePaletteEntry: boolean,
  paletteGroupTitle: string,
  paletteItemLabel: string,
  paletteItemDescription: string | undefined
): ShortcutGroup[] {
  const bucketMap = new Map<string, ShortcutItem[]>();
  const seenIds = new Set<string>();

  const pushItem = (groupTitle: string, item: ShortcutItem, dedupKey: string) => {
    if (seenIds.has(dedupKey)) {
      return;
    }
    seenIds.add(dedupKey);
    let list = bucketMap.get(groupTitle);
    if (!list) {
      list = [];
      bucketMap.set(groupTitle, list);
    }
    list.push(item);
  };

  for (const binding of activeBindings) {
    if (binding.enabled === false || binding.hiddenInHelp) {
      continue;
    }
    const groupTitle = binding.group?.trim();
    const label = binding.label?.trim();
    if (!groupTitle || !label) {
      continue;
    }
    const keys = binding.displayKeys ?? formatShortcut(binding, isMac);
    const keyFingerprint = Array.isArray(keys) ? keys.join('+') : String(keys);
    const dedupKey = binding.id
      ? `id:${binding.id}`
      : `${groupTitle}::${label}::${keyFingerprint}`;
    pushItem(
      groupTitle,
      {
        label,
        keys,
        description: binding.description,
      },
      dedupKey
    );
  }

  if (includePaletteEntry) {
    pushItem(
      paletteGroupTitle,
      {
        label: paletteItemLabel,
        keys: formatShortcut({ key: 'k', mod: true }, isMac),
        altKeys: isMac ? ['Ctrl', 'K'] : undefined,
        description:
          paletteItemDescription ??
          (isMac
            ? 'Works anywhere; Ctrl+K also works outside inputs'
            : 'Search views, presets, and actions from anywhere'),
      },
      'id:__arch_command_palette__'
    );
  }

  if (includeHelpEntry) {
    pushItem(
      helpGroupTitle,
      {
        label: helpItemLabel,
        keys: formatShortcut({ key: '/', mod: true }, isMac),
        altKeys: ['?'],
        description:
          helpItemDescription ??
          (isMac
            ? 'Also works with Ctrl+/ or ? inside IDE panes'
            : 'Also press ? outside text inputs'),
      },
      'id:__arch_help_modal__'
    );
  }

  return Array.from(bucketMap.entries()).map(([title, items]) => ({
    title,
    items,
  }));
}

function computeBindingsFingerprint(bindings: readonly ShortcutBinding[]): string {
  const parts: string[] = [];
  for (const b of bindings) {
    const display =
      b.displayKeys === undefined
        ? ''
        : Array.isArray(b.displayKeys)
          ? b.displayKeys.join('+')
          : String(b.displayKeys);
    parts.push(
      [
        b.id ?? '',
        b.enabled === false ? '0' : '1',
        b.docOnly ? 'd' : 'x',
        b.hiddenInHelp ? 'h' : 'v',
        b.priority ?? 0,
        `${b.mod ? 'm' : ''}${b.anyMod ? 'a' : ''}${b.ctrl ? 'c' : ''}${b.alt ? 'o' : ''}${b.shift ? 's' : ''}:${b.key}`,
        display,
        b.group ?? '',
        b.label ?? '',
        b.description ?? '',
      ].join('|')
    );
  }
  return parts.join('\n');
}

function computeCommandsFingerprint(items: readonly CommandItem[]): string {
  const parts: string[] = [];
  for (const item of items) {
    const shortcutKey =
      item.shortcut === undefined
        ? ''
        : isShortcutSpec(item.shortcut)
          ? `${item.shortcut.enabled === false ? '0' : '1'}:${item.shortcut.mod ? 'm' : ''}${item.shortcut.anyMod ? 'a' : ''}${item.shortcut.ctrl ? 'c' : ''}${item.shortcut.alt ? 'o' : ''}${item.shortcut.shift ? 's' : ''}:${item.shortcut.key}`
          : Array.isArray(item.shortcut)
            ? item.shortcut.join('+')
            : String(item.shortcut);
    parts.push(
      [
        item.id,
        item.label,
        item.group ?? '',
        item.description ?? '',
        (item.keywords ?? []).join(','),
        item.shortcutId ?? '',
        shortcutKey,
        item.disabled ? '0' : '1',
        item.hidden ? 'h' : 'v',
      ].join('|')
    );
  }
  return parts.join('\n');
}

/**
 * 全局快捷键上下文提供器。
 * 统一挂载单份 `window` 键盘监听、按优先级派发当前活跃作用域，并自动驱动 `ShortcutsModal` 与可选 `CommandPalette`。
 */
export function ShortcutProvider({
  children,
  enableHelpShortcut = true,
  renderModal = true,
  modalProps,
  helpGroupTitle = 'General',
  helpItemLabel = 'Toggle shortcuts help',
  helpItemDescription,
  enableCommandPalette = false,
  commandPaletteProps,
  paletteGroupTitle,
  paletteItemLabel = 'Open command palette',
  paletteItemDescription,
  isMac: isMacOverride,
}: ShortcutProviderProps): React.ReactElement {
  const [helpOpen, setHelpOpenState] = React.useState(false);
  const [paletteOpen, setPaletteOpenState] = React.useState(false);
  const [registryVersion, setRegistryVersion] = React.useState(0);
  const [commandRegistryVersion, setCommandRegistryVersion] = React.useState(0);

  const helpOpenRef = React.useRef(helpOpen);
  helpOpenRef.current = helpOpen;
  const paletteOpenRef = React.useRef(paletteOpen);
  paletteOpenRef.current = paletteOpen;

  const scopesRef = React.useRef<ScopeEntry[]>([]);
  const commandScopesRef = React.useRef<CommandScopeEntry[]>([]);
  const nextScopeIdRef = React.useRef(1);
  const isMac = isMacOverride ?? isMacPlatform();

  // 互斥控制：打开速查弹窗时自动关闭命令面板，反之亦然
  const setHelpOpen = React.useCallback((open: boolean) => {
    setHelpOpenState(open);
    if (open) {
      setPaletteOpenState(false);
    }
  }, []);

  const openHelp = React.useCallback(() => {
    setPaletteOpenState(false);
    setHelpOpenState(true);
  }, []);

  const closeHelp = React.useCallback(() => {
    setHelpOpenState(false);
  }, []);

  const toggleHelp = React.useCallback(() => {
    setHelpOpenState((prev) => {
      const next = !prev;
      if (next) {
        setPaletteOpenState(false);
      }
      return next;
    });
  }, []);

  const setPaletteOpen = React.useCallback((open: boolean) => {
    setPaletteOpenState(open);
    if (open) {
      setHelpOpenState(false);
    }
  }, []);

  const openPalette = React.useCallback(() => {
    setHelpOpenState(false);
    setPaletteOpenState(true);
  }, []);

  const closePalette = React.useCallback(() => {
    setPaletteOpenState(false);
  }, []);

  const togglePalette = React.useCallback(() => {
    setPaletteOpenState((prev) => {
      const next = !prev;
      if (next) {
        setHelpOpenState(false);
      }
      return next;
    });
  }, []);

  const notifyRegistryChange = React.useCallback(() => {
    setRegistryVersion((v) => v + 1);
  }, []);

  const notifyCommandRegistryChange = React.useCallback(() => {
    setCommandRegistryVersion((v) => v + 1);
  }, []);

  const registerScope = React.useCallback((getBindings: () => readonly ShortcutBinding[]) => {
    const scopeId = nextScopeIdRef.current++;
    const entry: ScopeEntry = {
      scopeId,
      order: scopeId,
      getBindings,
    };
    scopesRef.current = [...scopesRef.current, entry];
    setRegistryVersion((v) => v + 1);

    return () => {
      scopesRef.current = scopesRef.current.filter((item) => item.scopeId !== scopeId);
      setRegistryVersion((v) => v + 1);
    };
  }, []);

  const registerCommandScope = React.useCallback((getItems: () => readonly CommandItem[]) => {
    const scopeId = nextScopeIdRef.current++;
    const entry: CommandScopeEntry = {
      scopeId,
      order: scopeId,
      getItems,
    };
    commandScopesRef.current = [...commandScopesRef.current, entry];
    setCommandRegistryVersion((v) => v + 1);

    return () => {
      commandScopesRef.current = commandScopesRef.current.filter(
        (item) => item.scopeId !== scopeId
      );
      setCommandRegistryVersion((v) => v + 1);
    };
  }, []);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // 决策 3A：Mod+K（允许输入态）+ macOS 非输入态 Ctrl+K 兜底
      if (enableCommandPalette && matchesCommandPaletteShortcut(event, { isMac })) {
        event.preventDefault();
        if (paletteOpenRef.current) {
          setPaletteOpenState(false);
        } else {
          setHelpOpenState(false);
          setPaletteOpenState(true);
        }
        return;
      }

      if (enableHelpShortcut) {
        // 内置速查双入口：Mod+/（同时容错 Ctrl+/，适配 IDE 侧栏）与非输入态单键 ?（命令面板打开时不响应单键 ?）
        const hitModSlash = matchesShortcut(
          event,
          { key: '/', anyMod: true, allowInInput: true, code: 'Slash' },
          { isMac }
        );
        const hitQuestion =
          !paletteOpenRef.current &&
          matchesShortcut(event, { key: '?', allowInInput: false }, { isMac });
        if (hitModSlash || hitQuestion) {
          event.preventDefault();
          if (helpOpenRef.current) {
            setHelpOpenState(false);
          } else {
            setPaletteOpenState(false);
            setHelpOpenState(true);
          }
          return;
        }
      }

      // 速查弹窗或命令面板打开期间屏蔽底层业务快捷键，避免误触发背景操作
      if (helpOpenRef.current || paletteOpenRef.current) {
        return;
      }

      // 收集全部启用且可执行的绑定，按优先级降序、后挂载优先顺序匹配
      const candidates: Array<{ binding: ShortcutBinding; order: number; priority: number }> = [];
      for (const scope of scopesRef.current) {
        const list = scope.getBindings();
        for (const binding of list) {
          if (binding.docOnly || binding.enabled === false || !binding.handler) {
            continue;
          }
          candidates.push({
            binding,
            order: scope.order,
            priority: binding.priority ?? 0,
          });
        }
      }

      candidates.sort((a, b) => {
        if (b.priority !== a.priority) {
          return b.priority - a.priority;
        }
        return b.order - a.order;
      });

      for (const { binding } of candidates) {
        if (!matchesShortcut(event, binding, { isMac })) {
          continue;
        }
        if (binding.preventDefault !== false) {
          event.preventDefault();
        }
        if (binding.stopPropagation) {
          event.stopPropagation();
        }
        binding.handler?.(event);
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [enableCommandPalette, enableHelpShortcut, isMac]);

  const activeBindings = React.useMemo(
    () => collectActiveBindings(scopesRef.current),
    [registryVersion]
  );

  const getShortcutKeys = React.useCallback(
    (id: string): readonly string[] | null =>
      getShortcutKeysFromBindings(activeBindings, id, isMac),
    [activeBindings, isMac]
  );

  const resolvedPaletteGroupTitle = paletteGroupTitle ?? helpGroupTitle;

  const groups = React.useMemo(
    () =>
      buildGroupsFromScopes(
        activeBindings,
        isMac,
        enableHelpShortcut,
        helpGroupTitle,
        helpItemLabel,
        helpItemDescription,
        enableCommandPalette,
        resolvedPaletteGroupTitle,
        paletteItemLabel,
        paletteItemDescription
      ),
    [
      activeBindings,
      isMac,
      enableHelpShortcut,
      helpGroupTitle,
      helpItemLabel,
      helpItemDescription,
      enableCommandPalette,
      resolvedPaletteGroupTitle,
      paletteItemLabel,
      paletteItemDescription,
    ]
  );

  const commandItems = React.useMemo<readonly CommandItem[]>(() => {
    const explicit: CommandItem[] = [];
    for (const scope of commandScopesRef.current) {
      explicit.push(...scope.getItems());
    }

    const fromBindings: CommandItem[] = buildCommandsFromBindings(activeBindings, {
      isMac,
      defaultGroup: commandPaletteProps?.defaultGroupTitle ?? helpGroupTitle,
      includeHelpItem: enableHelpShortcut,
      helpGroupTitle,
      helpItemLabel,
      helpItemDescription,
      onOpenHelp: openHelp,
    }).map((cmd) => {
      if (!cmd.shortcutId) {
        return cmd;
      }
      const targetId = cmd.shortcutId;
      return {
        ...cmd,
        // 触发时从实时注册表读取最新 handler，避免闭包陈旧
        onSelect: () => {
          const liveBindings = collectActiveBindings(scopesRef.current);
          const live = liveBindings.find(
            (b) => b.id === targetId && !b.docOnly && b.enabled !== false && b.handler
          );
          if (live?.handler) {
            const synth =
              typeof KeyboardEvent !== 'undefined'
                ? new KeyboardEvent('keydown', { key: live.key })
                : ({ key: live.key, preventDefault() {}, stopPropagation() {} } as unknown as KeyboardEvent);
            live.handler(synth);
          } else {
            cmd.onSelect();
          }
        },
      };
    });

    return mergeCommandItems(explicit, fromBindings);
  }, [
    activeBindings,
    commandRegistryVersion,
    isMac,
    commandPaletteProps?.defaultGroupTitle,
    enableHelpShortcut,
    helpGroupTitle,
    helpItemLabel,
    helpItemDescription,
    openHelp,
  ]);

  const contextValue = React.useMemo<ShortcutContextValue>(
    () => ({
      helpOpen,
      setHelpOpen,
      openHelp,
      closeHelp,
      toggleHelp,
      paletteOpen,
      setPaletteOpen,
      openPalette,
      closePalette,
      togglePalette,
      commandPaletteEnabled: enableCommandPalette,
      groups,
      activeBindings,
      getShortcutKeys,
      commandItems,
      isMac,
      registerScope,
      notifyRegistryChange,
      registerCommandScope,
      notifyCommandRegistryChange,
    }),
    [
      helpOpen,
      setHelpOpen,
      openHelp,
      closeHelp,
      toggleHelp,
      paletteOpen,
      setPaletteOpen,
      openPalette,
      closePalette,
      togglePalette,
      enableCommandPalette,
      groups,
      activeBindings,
      getShortcutKeys,
      commandItems,
      isMac,
      registerScope,
      notifyRegistryChange,
      registerCommandScope,
      notifyCommandRegistryChange,
    ]
  );

  return (
    <ShortcutContext.Provider value={contextValue}>
      {children}
      {renderModal && (
        <ShortcutsModal
          {...modalProps}
          open={helpOpen}
          onOpenChange={setHelpOpen}
          groups={modalProps?.groups ?? groups}
        />
      )}
      {enableCommandPalette && (
        <CommandPalette
          {...commandPaletteProps}
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          items={commandPaletteProps?.items ?? commandItems}
        />
      )}
    </ShortcutContext.Provider>
  );
}

/** 读取最近的 `ShortcutProvider` 上下文；若未包裹 Provider 则返回 `null`。 */
export function useShortcutContextOptional(): ShortcutContextValue | null {
  return React.useContext(ShortcutContext);
}

/** 获取当前速查弹窗开关控制与动态聚合的快捷键分组。必须在 `ShortcutProvider` 内部调用。 */
export function useShortcutsHelp(): Pick<
  ShortcutContextValue,
  'helpOpen' | 'setHelpOpen' | 'openHelp' | 'closeHelp' | 'toggleHelp' | 'groups'
> {
  const ctx = React.useContext(ShortcutContext);
  if (!ctx) {
    throw new Error('useShortcutsHelp must be used inside <ShortcutProvider>');
  }
  return {
    helpOpen: ctx.helpOpen,
    setHelpOpen: ctx.setHelpOpen,
    openHelp: ctx.openHelp,
    closeHelp: ctx.closeHelp,
    toggleHelp: ctx.toggleHelp,
    groups: ctx.groups,
  };
}

/** 获取命令面板开关控制与当前聚合命令列表。必须在 `ShortcutProvider` 内部调用。 */
export function useCommandPalette(): {
  open: boolean;
  setOpen: (open: boolean) => void;
  openPalette: () => void;
  closePalette: () => void;
  togglePalette: () => void;
  enabled: boolean;
  items: readonly CommandItem[];
} {
  const ctx = React.useContext(ShortcutContext);
  if (!ctx) {
    throw new Error('useCommandPalette must be used inside <ShortcutProvider>');
  }
  return {
    open: ctx.paletteOpen,
    setOpen: ctx.setPaletteOpen,
    openPalette: ctx.openPalette,
    closePalette: ctx.closePalette,
    togglePalette: ctx.togglePalette,
    enabled: ctx.commandPaletteEnabled,
    items: ctx.commandItems,
  };
}

/**
 * 在当前组件生命周期内向命令面板注册一组业务命令。
 * 仅依赖稳定的注册表引用与元数据指纹，且每次触发时动态调用最新渲染的 `onSelect` 闭包。
 */
export function useCommandItems(items: readonly CommandItem[]): void {
  const ctx = React.useContext(ShortcutContext);
  const registerCommandScope = ctx?.registerCommandScope;
  const notifyCommandRegistryChange = ctx?.notifyCommandRegistryChange;

  const itemsRef = React.useRef<readonly CommandItem[]>(items);
  itemsRef.current = items;

  const handlersByIdRef = React.useRef<Map<string, () => void>>(new Map());
  const nextMap = new Map<string, () => void>();
  for (const item of items) {
    nextMap.set(item.id, item.onSelect);
  }
  handlersByIdRef.current = nextMap;

  const fingerprint = computeCommandsFingerprint(items);
  const prevFingerprintRef = React.useRef(fingerprint);

  React.useEffect(() => {
    if (!registerCommandScope) {
      return;
    }
    return registerCommandScope(() =>
      itemsRef.current.map((item) => ({
        ...item,
        onSelect: () => {
          handlersByIdRef.current.get(item.id)?.();
        },
      }))
    );
  }, [registerCommandScope]);

  React.useEffect(() => {
    if (!notifyCommandRegistryChange) {
      return;
    }
    if (prevFingerprintRef.current !== fingerprint) {
      prevFingerprintRef.current = fingerprint;
      notifyCommandRegistryChange();
    }
  }, [notifyCommandRegistryChange, fingerprint]);
}

/**
 * 在当前组件生命周期内注册一组快捷键。
 * 位于 `ShortcutProvider` 内时仅依赖稳定的 `registerScope` / `notifyRegistryChange` 引用，避免渲染死循环；
 * 脱离 Provider 单独调用时自动回退为局部 `window` `keydown` 监听。
 */
export function useShortcuts(
  bindings: readonly ShortcutBinding[],
  options?: { isMac?: boolean }
): void {
  const ctx = React.useContext(ShortcutContext);
  const registerScope = ctx?.registerScope;
  const notifyRegistryChange = ctx?.notifyRegistryChange;
  const bindingsRef = React.useRef<readonly ShortcutBinding[]>(bindings);
  bindingsRef.current = bindings;

  const fingerprint = computeBindingsFingerprint(bindings);
  const prevFingerprintRef = React.useRef(fingerprint);

  React.useEffect(() => {
    if (!registerScope) {
      return;
    }
    return registerScope(() => bindingsRef.current);
  }, [registerScope]);

  React.useEffect(() => {
    if (!notifyRegistryChange) {
      return;
    }
    if (prevFingerprintRef.current !== fingerprint) {
      prevFingerprintRef.current = fingerprint;
      notifyRegistryChange();
    }
  }, [notifyRegistryChange, fingerprint]);

  // 脱离 ShortcutProvider 时提供独立降级监听
  React.useEffect(() => {
    if (registerScope) {
      return;
    }
    const isMac = options?.isMac ?? isMacPlatform();
    const handleKeyDown = (event: KeyboardEvent) => {
      for (const binding of bindingsRef.current) {
        if (binding.docOnly || binding.enabled === false || !binding.handler) {
          continue;
        }
        if (!matchesShortcut(event, binding, { isMac })) {
          continue;
        }
        if (binding.preventDefault !== false) {
          event.preventDefault();
        }
        if (binding.stopPropagation) {
          event.stopPropagation();
        }
        binding.handler(event);
        return;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [registerScope, options?.isMac]);
}

/** `CommandPaletteTriggerButton` 组件属性。 */
export interface CommandPaletteTriggerButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** 宽屏搜索胶囊占位文本（如 `"Search commands…"` / `"搜索命令…"`）。 */
  placeholder?: string;
  /** 无障碍标签。 */
  ariaLabel?: string;
  /** 是否强制纯图标紧凑模式（如窄幅 MCP 侧栏）；默认 `false` 自动响应式切换。 */
  compact?: boolean;
  /** 图标像素尺寸（默认 `15`）。 */
  iconSize?: number;
}

/**
 * 顶栏命令面板触发按钮：
 * - `compact={true}` 或窄屏下渲染紧凑图标按钮
 * - 宽屏（`>= 1024px`）渲染带占位符与 `⌘K` / `Ctrl K` 键帽的搜索胶囊
 */
export const CommandPaletteTriggerButton = React.forwardRef<
  HTMLButtonElement,
  CommandPaletteTriggerButtonProps
>(function CommandPaletteTriggerButton(
  {
    placeholder = 'Search commands…',
    ariaLabel,
    compact = false,
    iconSize = 15,
    className,
    onClick,
    type = 'button',
    ...rest
  },
  ref
) {
  const ctx = React.useContext(ShortcutContext);
  const isMac = ctx?.isMac ?? isMacPlatform();
  const paletteSpec: ShortcutSpec = { key: 'k', mod: true };
  const keyText = formatShortcut(paletteSpec, isMac).join(isMac ? '' : '+');
  const resolvedAriaLabel = ariaLabel ?? `${placeholder} (${keyText})`;

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (!event.defaultPrevented && ctx) {
      ctx.openPalette();
    }
  };

  return (
    <button
      ref={ref}
      type={type}
      aria-label={resolvedAriaLabel}
      aria-haspopup="dialog"
      aria-expanded={ctx ? ctx.paletteOpen : undefined}
      aria-keyshortcuts={isMac ? 'Meta+K Control+K' : 'Control+K'}
      className={[
        'inline-flex h-8 shrink-0 items-center rounded-lg border border-slate-200 bg-slate-50/80 text-slate-600 transition-colors duration-150 hover:border-slate-300 hover:bg-white hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 cursor-pointer',
        compact
          ? 'w-8 justify-center'
          : 'w-8 justify-center lg:w-auto lg:min-w-[168px] lg:justify-between lg:gap-2.5 lg:px-2.5',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={handleClick}
      {...rest}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <MagnifyingGlass size={iconSize} className="shrink-0 text-slate-400" aria-hidden="true" />
        {!compact && (
          <span className="hidden truncate text-[12px] font-medium text-slate-500 lg:inline">
            {placeholder}
          </span>
        )}
      </span>
      {!compact && (
        <span className="hidden shrink-0 items-center lg:inline-flex">
          <ShortcutHint spec={paletteSpec} size="xs" hideOnMobile={false} />
        </span>
      )}
    </button>
  );
});

/** `ShortcutsTriggerButton` 组件属性。 */
export interface ShortcutsTriggerButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** 是否在图标旁显示紧凑键帽提示（默认 `false`）。 */
  showKeycap?: boolean;
  /** 可选按钮文字标签。 */
  label?: string;
  /** 图标像素尺寸（默认 `15`）。 */
  iconSize?: number;
  /** 无障碍标签。 */
  ariaLabel?: string;
}

/**
 * 顶栏/工具栏常驻快捷键速查触发按钮（兜底 IDE 侧栏拦截组合键场景）。
 * 位于 `ShortcutProvider` 内时点击自动切换速查弹窗，也可通过 `onClick` 自定义行为。
 */
export const ShortcutsTriggerButton = React.forwardRef<
  HTMLButtonElement,
  ShortcutsTriggerButtonProps
>(function ShortcutsTriggerButton(
  {
    showKeycap = false,
    label,
    iconSize = 15,
    ariaLabel,
    className,
    onClick,
    type = 'button',
    ...rest
  },
  ref
) {
  const ctx = React.useContext(ShortcutContext);
  const isMac = ctx?.isMac ?? isMacPlatform();
  const keycapText = isMac ? '⌘/' : 'Ctrl+/';
  const resolvedAriaLabel = ariaLabel ?? `Keyboard shortcuts (${keycapText} or ?)`;
  const compact = !label && !showKeycap;

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (!event.defaultPrevented && ctx) {
      ctx.toggleHelp();
    }
  };

  return (
    <button
      ref={ref}
      type={type}
      aria-label={resolvedAriaLabel}
      aria-haspopup="dialog"
      aria-expanded={ctx ? ctx.helpOpen : undefined}
      className={[
        'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 cursor-pointer',
        compact ? 'w-8' : 'px-2 text-[12px] font-medium',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={handleClick}
      {...rest}
    >
      <Keyboard size={iconSize} aria-hidden="true" />
      {label && <span className="whitespace-nowrap">{label}</span>}
      {showKeycap && <Keycap size="sm">{keycapText}</Keycap>}
    </button>
  );
});
