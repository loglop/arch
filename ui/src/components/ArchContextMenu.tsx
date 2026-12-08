/**
 * 统一右键上下文菜单原语（基于 `@base-ui/react/context-menu`）。
 * 兼容桌面 WebView、HTTP Server 与无服务浏览器 WASM 三端，自动避让可编辑区与已拖选正文。
 */
import React from 'react';
import { ContextMenu } from '@base-ui/react/context-menu';

export type ArchContextMenuEntry =
  | {
      kind: 'item';
      id: string;
      label: string;
      icon?: React.ReactNode;
      disabled?: boolean;
      danger?: boolean;
      onSelect: () => void;
    }
  | {
      kind: 'separator';
      id: string;
    }
  | {
      kind: 'label';
      id: string;
      text: string;
    };

interface ArchContextMenuProps {
  items: ArchContextMenuEntry[];
  children: React.ReactElement;
  disabled?: boolean;
}

function isEditableOrSelectedText(ev: React.MouseEvent): boolean {
  const target = ev.target as HTMLElement | null;
  if (
    target &&
    (target.isContentEditable ||
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.closest('input, textarea, [contenteditable="true"]'))
  ) {
    return true;
  }
  const sel = window.getSelection?.()?.toString().trim();
  return Boolean(sel && sel.length > 0);
}

/** 为任意单个子元素挂载右键菜单，右键命中输入框或已选中文本时自动放行原生行为。 */
export function ArchContextMenu({ items, children, disabled = false }: ArchContextMenuProps) {
  const [open, setOpen] = React.useState(false);
  const skipNextOpenRef = React.useRef(false);

  if (disabled || items.length === 0) {
    return children;
  }

  return (
    <ContextMenu.Root
      open={open}
      onOpenChange={(next) => {
        if (next && skipNextOpenRef.current) {
          skipNextOpenRef.current = false;
          return;
        }
        setOpen(next);
      }}
    >
      <ContextMenu.Trigger
        render={children}
        onContextMenu={(ev) => {
          skipNextOpenRef.current = isEditableOrSelectedText(ev);
        }}
      />
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50">
          <ContextMenu.Popup
            onPointerDown={(ev) => ev.stopPropagation()}
            onClick={(ev) => ev.stopPropagation()}
            className="nodrag nopan min-w-[196px] max-w-[280px] rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg outline-none"
          >
            {items.map((entry) => {
              if (entry.kind === 'separator') {
                return (
                  <ContextMenu.Separator
                    key={entry.id}
                    className="my-1 h-px bg-slate-100"
                  />
                );
              }
              if (entry.kind === 'label') {
                return (
                  <div
                    key={entry.id}
                    className="truncate px-2.5 py-1 text-[11px] font-medium text-slate-400 select-none"
                  >
                    {entry.text}
                  </div>
                );
              }
              return (
                <ContextMenu.Item
                  key={entry.id}
                  disabled={entry.disabled}
                  onClick={() => {
                    if (!entry.disabled) entry.onSelect();
                  }}
                  className={[
                    'flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium transition-colors duration-100 outline-none select-none',
                    entry.disabled
                      ? 'text-slate-300 cursor-not-allowed'
                      : entry.danger
                        ? 'text-rose-700 data-[highlighted]:bg-rose-50 cursor-pointer'
                        : 'text-slate-700 data-[highlighted]:bg-slate-100 data-[highlighted]:text-slate-950 cursor-pointer',
                  ].join(' ')}
                >
                  {entry.icon && (
                    <span
                      className={[
                        'inline-flex shrink-0 items-center justify-center',
                        entry.disabled
                          ? 'text-slate-300'
                          : entry.danger
                            ? 'text-rose-600'
                            : 'text-slate-400',
                      ].join(' ')}
                    >
                      {entry.icon}
                    </span>
                  )}
                  <span className="truncate">{entry.label}</span>
                </ContextMenu.Item>
              );
            })}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
