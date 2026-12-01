/**
 * What a window's tabs do, without Electron (2026-12-01): which key does what, which tab
 * is shown when one closes, a move, and the tabs kept for the next start. windows.ts does
 * the rest with real views; this is what the tests hold.
 */

/** What a key press asks of the strip. */
export type TabShortcut =
  | { readonly kind: 'new' }
  | { readonly kind: 'close' }
  | { readonly kind: 'reopen' }
  | { readonly kind: 'next' }
  | { readonly kind: 'previous' }
  | { readonly kind: 'go'; readonly index: number }
  | { readonly kind: 'last' };

/** The parts of Electron's `before-input-event` input that matter here. */
export interface KeyInput {
  readonly type: string;
  readonly key: string;
  readonly control: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
}

/**
 * A browser's tab keys: Ctrl (⌘ on a Mac) with T, W, Shift+T, Tab and Shift+Tab, Page Down
 * and Page Up, and 1 to 8 for a tab, 9 for the last. Nothing with Alt, so AltGr's characters
 * still type; nothing else is taken from the page.
 */
export function shortcutFor(input: KeyInput, mac: boolean): TabShortcut | undefined {
  const command = mac ? input.meta : input.control;

  if (input.type !== 'keyDown' || !command || input.alt) {
    return undefined;
  }

  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;

  if (key === 't') {
    return input.shift ? { kind: 'reopen' } : { kind: 'new' };
  }

  if (key === 'w' && !input.shift) {
    return { kind: 'close' };
  }

  if (key === 'Tab') {
    return input.shift ? { kind: 'previous' } : { kind: 'next' };
  }

  if (key === 'PageDown' && !input.shift) {
    return { kind: 'next' };
  }

  if (key === 'PageUp' && !input.shift) {
    return { kind: 'previous' };
  }

  if (/^[1-8]$/.test(key) && !input.shift) {
    return { kind: 'go', index: Number(key) - 1 };
  }

  if (key === '9' && !input.shift) {
    return { kind: 'last' };
  }

  return undefined;
}

/** The tab a shortcut moves to, as an index into `count` tabs from `current`; undefined for none. */
export function targetIndex(shortcut: TabShortcut, current: number, count: number): number | undefined {
  if (count === 0) {
    return undefined;
  }

  switch (shortcut.kind) {
    case 'next':
      return (current + 1) % count;
    case 'previous':
      return (current - 1 + count) % count;
    case 'go':
      return shortcut.index < count ? shortcut.index : undefined;
    case 'last':
      return count - 1;
    default:
      return undefined;
  }
}

/**
 * The tab shown after `closing` closes: the one that was showing, if that wasn't it; else
 * the one to its right, or to its left at the end, as a browser does.
 */
export function afterClose(ids: readonly number[], closing: number, active: number): number | undefined {
  const rest = ids.filter((id) => id !== closing);

  if (rest.length === 0) {
    return undefined;
  }

  if (active !== closing && rest.includes(active)) {
    return active;
  }

  const at = ids.indexOf(closing);

  return rest[Math.min(at, rest.length - 1)];
}

/** The list with the item at `from` moved to `to`, clamped to the list. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];

  if (from < 0 || from >= out.length) {
    return out;
  }

  const [item] = out.splice(from, 1);
  const place = Math.max(0, Math.min(to, out.length));

  out.splice(place, 0, item as T);

  return out;
}

/** The tabs a window had, for the next start: the folders in order, and the one showing. */
export interface Session {
  readonly tabs: readonly string[];
  readonly active: number;
}

/** A saved session, or undefined for anything that isn't one. Never throws. */
export function parseSession(text: string): Session | undefined {
  try {
    const value = JSON.parse(text) as { tabs?: unknown; active?: unknown };
    const tabs = Array.isArray(value.tabs) ? value.tabs.filter((tab): tab is string => typeof tab === 'string' && tab.length > 0 && tab.length < 1024).slice(0, 40) : [];
    const active = typeof value.active === 'number' && Number.isInteger(value.active) && value.active >= 0 && value.active < tabs.length ? value.active : 0;

    return tabs.length > 0 ? { tabs, active } : undefined;
  } catch {
    return undefined;
  }
}

/** The closed tabs a window remembers for Ctrl+Shift+T, newest last. */
export const ReopenDepth = 10;
