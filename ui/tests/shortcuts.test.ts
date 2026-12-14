import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCommandsFromBindings,
  collectActiveBindings,
  filterAndGroupCommands,
  findNextEnabledCommandIndex,
  formatShortcut,
  getShortcutKeysFromBindings,
  isAllShortcutsIgnoredTarget,
  isEditableTarget,
  isImeComposingEvent,
  isMacPlatform,
  isShortcutSpec,
  matchesCommandPaletteShortcut,
  matchesShortcut,
  mergeCommandItems,
  parseShortcutKeys,
  resolveShortcutKeys,
  type CommandItemBase,
  type KeyboardEventLike,
  type ShortcutBinding,
} from '../src/lib/shortcuts.ts';
import { en } from '../src/locales/en.ts';
import { zh } from '../src/locales/zh.ts';

function makeKeyEvent(overrides: Partial<KeyboardEventLike> = {}): KeyboardEventLike {
  return {
    key: '',
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

test('isMacPlatform detects Apple platforms and rejects Linux/Windows', () => {
  assert.equal(isMacPlatform('MacIntel'), true);
  assert.equal(isMacPlatform('macOS'), true);
  assert.equal(isMacPlatform('iPad'), true);
  assert.equal(isMacPlatform('Win32'), false);
  assert.equal(isMacPlatform('Linux x86_64'), false);
});

test('isImeComposingEvent catches isComposing, keyCode 229, and Process key', () => {
  assert.equal(isImeComposingEvent(makeKeyEvent({ key: 'a', isComposing: true })), true);
  assert.equal(isImeComposingEvent(makeKeyEvent({ key: 'a', keyCode: 229 })), true);
  assert.equal(isImeComposingEvent(makeKeyEvent({ key: 'Process' })), true);
  assert.equal(isImeComposingEvent(makeKeyEvent({ key: 'a', keyCode: 65 })), false);
});

test('isEditableTarget protects form inputs, contenteditable, .cm-editor, and data-shortcuts-ignore', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(isEditableTarget({ tagName: 'textarea' }), true);
  assert.equal(isEditableTarget({ tagName: 'SELECT' }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(
    isEditableTarget({
      tagName: 'DIV',
      getAttribute: (name: string) => (name === 'contenteditable' ? '' : null),
    }),
    true
  );
  assert.equal(
    isEditableTarget({
      tagName: 'SPAN',
      closest: (sel: string) => (sel.includes('.cm-editor') ? {} : null),
    }),
    true
  );
  assert.equal(
    isEditableTarget({
      tagName: 'DIV',
      getAttribute: (name: string) => (name === 'data-shortcuts-ignore' ? 'true' : null),
    }),
    true
  );
  assert.equal(
    isEditableTarget({
      tagName: 'DIV',
      getAttribute: (name: string) => (name === 'data-shortcuts-ignore' ? 'false' : null),
    }),
    false
  );
  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false);
  assert.equal(isEditableTarget(null), false);
});

test('isAllShortcutsIgnoredTarget blocks even allowInInput shortcuts', () => {
  const exclusiveTarget = {
    tagName: 'CANVAS',
    getAttribute: (name: string) => (name === 'data-shortcuts-ignore' ? 'all' : null),
  };
  assert.equal(isAllShortcutsIgnoredTarget(exclusiveTarget), true);
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: '/', metaKey: true, code: 'Slash', target: exclusiveTarget }),
      { key: '/', anyMod: true, allowInInput: true, code: 'Slash' },
      { isMac: true }
    ),
    false
  );
});

test('matchesShortcut handles mod, anyMod, shift, alt, and input guards', () => {
  // macOS Cmd+Enter vs Win/Linux Ctrl+Enter
  assert.equal(
    matchesShortcut(makeKeyEvent({ key: 'Enter', metaKey: true }), { key: 'Enter', mod: true }, { isMac: true }),
    true
  );
  assert.equal(
    matchesShortcut(makeKeyEvent({ key: 'Enter', ctrlKey: true }), { key: 'Enter', mod: true }, { isMac: true }),
    false
  );
  assert.equal(
    matchesShortcut(makeKeyEvent({ key: 'Enter', ctrlKey: true }), { key: 'Enter', mod: true }, { isMac: false }),
    true
  );

  // anyMod accepts either Meta or Ctrl on macOS (IDE side panel fallback)
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: '/', ctrlKey: true, code: 'Slash' }),
      { key: '/', anyMod: true, allowInInput: true, code: 'Slash' },
      { isMac: true }
    ),
    true
  );
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: '/', metaKey: true, code: 'Slash' }),
      { key: '/', anyMod: true, allowInInput: true, code: 'Slash' },
      { isMac: true }
    ),
    true
  );

  // Single-key blocked inside input unless allowInInput is true
  const inputTarget = { tagName: 'INPUT' };
  assert.equal(
    matchesShortcut(makeKeyEvent({ key: 'i', target: inputTarget }), { key: 'i' }, { isMac: true }),
    false
  );
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: 'Escape', target: inputTarget }),
      { key: 'Escape', allowInInput: true },
      { isMac: true }
    ),
    true
  );

  // Disabled spec never matches
  assert.equal(
    matchesShortcut(makeKeyEvent({ key: 'b' }), { key: 'b', enabled: false }, { isMac: true }),
    false
  );
});

test('matchesShortcut handles CJK IME guard, fullwidth punctuation, and macOS Option fallbacks', () => {
  // IME composing blocked
  assert.equal(
    matchesShortcut(makeKeyEvent({ key: 'b', isComposing: true }), { key: 'b' }, { isMac: true }),
    false
  );

  // Chinese fullwidth 、 and ？ plus Shift+Slash fallback
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: '、', metaKey: true, code: 'Slash' }),
      { key: '/', anyMod: true, allowInInput: true, code: 'Slash' },
      { isMac: true }
    ),
    true
  );
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: '？', shiftKey: true, code: 'Slash' }),
      { key: '?' },
      { isMac: true }
    ),
    true
  );
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: '?', shiftKey: true, code: 'Slash' }),
      { key: '?' },
      { isMac: true }
    ),
    true
  );

  // macOS Option+letter/digit/bracket physical key fallback
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: 'ˆ', altKey: true, code: 'KeyI' }),
      { key: 'i', alt: true },
      { isMac: true }
    ),
    true
  );
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: '¡', altKey: true, code: 'Digit1' }),
      { key: '1', alt: true },
      { isMac: true }
    ),
    true
  );
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: '“', altKey: true, code: 'BracketLeft' }),
      { key: '[', alt: true },
      { isMac: true }
    ),
    true
  );

  // Mod+letter physical code fallback under non-ASCII layout
  assert.equal(
    matchesShortcut(
      makeKeyEvent({ key: 'к', metaKey: true, code: 'KeyK' }),
      { key: 'k', mod: true },
      { isMac: true }
    ),
    true
  );
});

test('formatShortcut and parseShortcutKeys produce platform-aware keycaps', () => {
  assert.deepEqual(formatShortcut({ key: '/', mod: true }, true), ['⌘', '/']);
  assert.deepEqual(formatShortcut({ key: '/', mod: true }, false), ['Ctrl', '/']);
  assert.deepEqual(formatShortcut({ key: 'Enter', mod: true }, true), ['⌘', '↵']);
  assert.deepEqual(formatShortcut({ key: 'Escape' }, true), ['Esc']);
  assert.deepEqual(formatShortcut({ key: 'i', alt: true, shift: true }, false), ['Alt', 'Shift', 'I']);

  assert.deepEqual(parseShortcutKeys('⌘+/'), ['⌘', '/']);
  assert.deepEqual(parseShortcutKeys('Cmd++'), ['Cmd', '+']);
  assert.deepEqual(parseShortcutKeys('Cmd + +'), ['Cmd', '+']);
  assert.deepEqual(parseShortcutKeys('+'), ['+']);
  assert.deepEqual(parseShortcutKeys(['⌘', 'Scroll']), ['⌘', 'Scroll']);
});

test('3A command palette keybinding: Mod+K in/out of input + macOS non-input Ctrl+K fallback', () => {
  const inputTarget = { tagName: 'INPUT' };
  const textareaTarget = { tagName: 'TEXTAREA' };
  const cmTarget = {
    tagName: 'DIV',
    closest: (sel: string) => (sel.includes('.cm-editor') ? {} : null),
  };
  const ignoredTarget = {
    tagName: 'DIV',
    getAttribute: (name: string) => (name === 'data-shortcuts-ignore' ? 'all' : null),
  };

  // macOS: Cmd+K works both outside and inside inputs
  assert.equal(
    matchesCommandPaletteShortcut(makeKeyEvent({ key: 'k', metaKey: true, code: 'KeyK' }), {
      isMac: true,
    }),
    true
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', metaKey: true, code: 'KeyK', target: inputTarget }),
      { isMac: true }
    ),
    true
  );

  // macOS: Ctrl+K works outside inputs, blocked inside inputs / CodeMirror
  assert.equal(
    matchesCommandPaletteShortcut(makeKeyEvent({ key: 'k', ctrlKey: true, code: 'KeyK' }), {
      isMac: true,
    }),
    true
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', ctrlKey: true, code: 'KeyK', target: inputTarget }),
      { isMac: true }
    ),
    false
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', ctrlKey: true, code: 'KeyK', target: textareaTarget }),
      { isMac: true }
    ),
    false
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', ctrlKey: true, code: 'KeyK', target: cmTarget }),
      { isMac: true }
    ),
    false
  );

  // Win/Linux: Ctrl+K works outside and inside inputs; Meta+K is rejected
  assert.equal(
    matchesCommandPaletteShortcut(makeKeyEvent({ key: 'k', ctrlKey: true, code: 'KeyK' }), {
      isMac: false,
    }),
    true
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', ctrlKey: true, code: 'KeyK', target: inputTarget }),
      { isMac: false }
    ),
    true
  );
  assert.equal(
    matchesCommandPaletteShortcut(makeKeyEvent({ key: 'k', metaKey: true, code: 'KeyK' }), {
      isMac: false,
    }),
    false
  );

  // Extra modifiers rejected
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', metaKey: true, ctrlKey: true, code: 'KeyK' }),
      { isMac: true }
    ),
    false
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', metaKey: true, shiftKey: true, code: 'KeyK' }),
      { isMac: true }
    ),
    false
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', ctrlKey: true, altKey: true, code: 'KeyK' }),
      { isMac: true }
    ),
    false
  );

  // Non-ASCII physical KeyK fallback works, IME composing & data-shortcuts-ignore="all" block it
  assert.equal(
    matchesCommandPaletteShortcut(makeKeyEvent({ key: 'л', ctrlKey: true, code: 'KeyK' }), {
      isMac: true,
    }),
    true
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', metaKey: true, code: 'KeyK', isComposing: true }),
      { isMac: true }
    ),
    false
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', metaKey: true, code: 'KeyK', target: ignoredTarget }),
      { isMac: true }
    ),
    false
  );
  assert.equal(
    matchesCommandPaletteShortcut(
      makeKeyEvent({ key: 'k', ctrlKey: true, code: 'KeyK', target: ignoredTarget }),
      { isMac: true }
    ),
    false
  );
});

test('1A single-source lookup: collectActiveBindings, getShortcutKeysFromBindings, and state transitions', () => {
  let modalOpen = false;
  const scopeA = {
    order: 1,
    getBindings: (): readonly ShortcutBinding[] => [
      { id: 'arch.toggleSidebar', key: 'b', enabled: !modalOpen, handler: () => {} },
      { id: 'arch.refreshWorkspace', key: 'r', priority: 10, enabled: true, handler: () => {} },
      {
        id: 'arch.canvasZoom',
        key: 'Scroll',
        docOnly: true,
        displayKeys: ['⌘', 'Scroll'],
        enabled: true,
      },
    ],
  };
  const scopeB = {
    order: 2,
    getBindings: (): readonly ShortcutBinding[] => [
      // Lower priority does not override scopeA's priority 10 binding
      { id: 'arch.refreshWorkspace', key: 'F5', priority: 0, enabled: true, handler: () => {} },
      // Equal priority & later order overrides scopeA
      { id: 'arch.toggleSidebar', key: 'b', mod: true, enabled: !modalOpen, handler: () => {} },
    ],
  };

  let active = collectActiveBindings([scopeA, scopeB]);
  assert.deepEqual(getShortcutKeysFromBindings(active, 'arch.toggleSidebar', true), ['⌘', 'B']);
  assert.deepEqual(getShortcutKeysFromBindings(active, 'arch.toggleSidebar', false), ['Ctrl', 'B']);
  assert.deepEqual(getShortcutKeysFromBindings(active, 'arch.refreshWorkspace', true), ['R']);
  assert.deepEqual(getShortcutKeysFromBindings(active, 'arch.canvasZoom', true), ['⌘', 'Scroll']);
  assert.equal(getShortcutKeysFromBindings(active, 'arch.unknown', true), null);

  // State transition: modal opens -> enabled flips false -> keycaps hide (return null)
  modalOpen = true;
  active = collectActiveBindings([scopeA, scopeB]);
  assert.equal(getShortcutKeysFromBindings(active, 'arch.toggleSidebar', true), null);

  // State transition: modal closes -> enabled flips true again
  modalOpen = false;
  active = collectActiveBindings([scopeA, scopeB]);
  assert.deepEqual(getShortcutKeysFromBindings(active, 'arch.toggleSidebar', true), ['⌘', 'B']);
});

test('isShortcutSpec and resolveShortcutKeys handle specs, disabled specs, strings, and arrays', () => {
  assert.equal(isShortcutSpec({ key: 'k', mod: true }), true);
  assert.equal(isShortcutSpec(['⌘', 'K']), false);
  assert.equal(isShortcutSpec('⌘+K'), false);
  assert.equal(isShortcutSpec(null), false);

  assert.deepEqual(resolveShortcutKeys({ key: '/', mod: true }, true), ['⌘', '/']);
  assert.deepEqual(resolveShortcutKeys({ key: '/', mod: true }, false), ['Ctrl', '/']);
  assert.deepEqual(resolveShortcutKeys({ key: 'b', enabled: false }, true), []);
  assert.deepEqual(resolveShortcutKeys('Ctrl+K', false), ['Ctrl', 'K']);
  assert.deepEqual(resolveShortcutKeys(['⌘', 'K'], true), ['⌘', 'K']);
  assert.deepEqual(resolveShortcutKeys(undefined, true), []);
});

test('2A command palette engine: auto-conversion from active bindings and merging with explicit items', () => {
  const executed: string[] = [];
  const bindings: ShortcutBinding[] = [
    {
      id: 'arch.toggleSidebar',
      key: 'b',
      group: 'Panels',
      label: 'Toggle view outline',
      enabled: true,
      handler: () => executed.push('sidebar-binding'),
    },
    {
      id: 'arch.clearSelection',
      key: 'Escape',
      group: 'Navigation',
      label: 'Clear selection',
      enabled: true,
      handler: () => executed.push('clear-selection'),
    },
    {
      id: 'arch.disabledAction',
      key: 'x',
      group: 'Panels',
      label: 'Disabled action',
      enabled: false,
      handler: () => executed.push('disabled'),
    },
    {
      id: 'arch.docOnly',
      key: 'Scroll',
      group: 'Navigation',
      label: 'Zoom canvas',
      docOnly: true,
      enabled: true,
    },
  ];

  const autoItems = buildCommandsFromBindings(bindings, {
    isMac: true,
    defaultGroup: 'General',
    includeHelpItem: true,
    helpGroupTitle: 'General',
    helpItemLabel: 'Toggle shortcuts help',
    onOpenHelp: () => executed.push('open-help'),
  });

  // Excludes disabled and docOnly bindings; includes executable bindings + help item
  assert.deepEqual(
    autoItems.map((item) => item.id),
    ['arch.toggleSidebar', 'arch.clearSelection', '__arch_help_modal__']
  );

  // Triggering auto-converted command invokes original binding handler & help callback
  autoItems[1].onSelect();
  autoItems[2].onSelect();
  assert.deepEqual(executed, ['clear-selection', 'open-help']);

  // Merging explicit domain commands overrides duplicates by id or shortcutId
  const explicit: CommandItemBase[] = [
    {
      id: 'custom.sidebar',
      label: 'Toggle Sidebar (Rich)',
      group: 'Panels',
      shortcutId: 'arch.toggleSidebar',
      onSelect: () => executed.push('sidebar-explicit'),
    },
  ];
  const merged = mergeCommandItems(explicit, autoItems);
  assert.deepEqual(
    merged.map((item) => item.id),
    ['custom.sidebar', 'arch.clearSelection', '__arch_help_modal__']
  );
  merged[0].onSelect();
  assert.deepEqual(executed, ['clear-selection', 'open-help', 'sidebar-explicit']);
});

test('2A command palette filtering, grouping, bilingual search, and loop keyboard navigation', () => {
  const items: CommandItemBase[] = [
    {
      id: 'diagram:graph:core',
      group: 'Views & Diagrams',
      label: 'Core Architecture',
      description: 'Architecture Graph · core',
      keywords: ['graph', '架构', 'core'],
      onSelect: () => {},
    },
    {
      id: 'preset:high_scale',
      group: 'Decision Presets',
      label: 'High Scale',
      description: 'cache=redis, mq=kafka',
      keywords: ['preset', '预设', 'kafka'],
      onSelect: () => {},
    },
    {
      id: 'arch.toggleTheme',
      group: 'Appearance',
      label: 'Switch to dark theme',
      keywords: ['theme', '暗色', '深色'],
      disabled: true,
      onSelect: () => {},
    },
    {
      id: 'arch.hiddenItem',
      group: 'Appearance',
      label: 'Hidden command',
      hidden: true,
      onSelect: () => {},
    },
  ];

  // Empty query preserves group order and strips hidden items
  const allGroups = filterAndGroupCommands(items, '', 'General');
  assert.deepEqual(
    allGroups.map((g) => g.title),
    ['Views & Diagrams', 'Decision Presets', 'Appearance']
  );
  assert.equal(allGroups.flatMap((g) => g.items).some((i) => i.id === 'arch.hiddenItem'), false);

  // Multi-token bilingual search matches keywords & descriptions
  const kafkaGroups = filterAndGroupCommands(items, '预设 kafka', 'General');
  assert.equal(kafkaGroups.length, 1);
  assert.equal(kafkaGroups[0].items[0].id, 'preset:high_scale');

  const zhGraphGroups = filterAndGroupCommands(items, '架构', 'General');
  assert.equal(zhGraphGroups.length, 1);
  assert.equal(zhGraphGroups[0].items[0].id, 'diagram:graph:core');

  // Unmatched query returns empty list
  assert.deepEqual(filterAndGroupCommands(items, 'nonexistent-xyz', 'General'), []);

  // Loop keyboard navigation skips disabled items and wraps cleanly in both directions
  const navList = [
    { disabled: false }, // 0
    { disabled: true },  // 1
    { disabled: false }, // 2
    { disabled: true },  // 3
  ];
  assert.equal(findNextEnabledCommandIndex(navList, -1, 1), 0);
  assert.equal(findNextEnabledCommandIndex(navList, -1, -1), 2);
  assert.equal(findNextEnabledCommandIndex(navList, 0, 1), 2);
  assert.equal(findNextEnabledCommandIndex(navList, 2, 1), 0);
  assert.equal(findNextEnabledCommandIndex(navList, 0, -1), 2);
  assert.equal(findNextEnabledCommandIndex(navList, 2, -1), 0);
  assert.equal(findNextEnabledCommandIndex([{ disabled: true }, { disabled: true }], 0, 1), -1);
  assert.equal(findNextEnabledCommandIndex([], 0, 1), -1);
});

test('locales/en.ts and locales/zh.ts have strictly symmetric message keys', () => {
  const enKeys = Object.keys(en).sort();
  const zhKeys = Object.keys(zh).sort();
  assert.deepEqual(zhKeys, enKeys);
  for (const key of enKeys) {
    assert.ok(en[key as keyof typeof en].trim().length > 0, `Empty en value for ${key}`);
    assert.ok(zh[key as keyof typeof zh].trim().length > 0, `Empty zh value for ${key}`);
  }
});
