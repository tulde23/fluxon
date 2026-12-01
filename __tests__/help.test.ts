import { describe, expect, it } from 'vitest';

import devices from '../locales/en-US/devices.json';
import help from '../locales/en-US/help.json';
import { shortcutFor, type TabShortcut } from '../src/main/tabsModel.ts';
import { ModuleIds } from '../src/shared/module.ts';

/*
 * Help (locales/en-US/help.json, HelpPage.tsx) is short and written by hand; README.md is
 * the full guide. These hold Help to what the window has, so a new tab, Devices tool or tab
 * key can't ship without a line in Help.
 */
describe('help', () => {
  it('describes every tab, on hover and as a topic', () => {
    for (const id of ModuleIds) {
      expect(help.tabs[id].length).toBeGreaterThan(0);
      expect(Object.keys(help.topics)).toContain(id);
    }
  });

  it('names every Devices tool', () => {
    const points = Object.keys(help.topics.devices.points);

    for (const tool of Object.keys(devices.tabs)) {
      expect(points).toContain(tool);
    }
  });

  it('lists every tab key', () => {
    const kinds = new Set<TabShortcut['kind']>();
    const keys = ['t', 'w', 'Tab', 'PageDown', 'PageUp', ...'123456789'];

    for (const key of keys) {
      for (const shift of [false, true]) {
        const shortcut = shortcutFor({ type: 'keyDown', key, control: true, meta: false, shift, alt: false }, false);

        if (shortcut) {
          kinds.add(shortcut.kind);
        }
      }
    }

    // Each kind, by the row in help.json that tells it ('go' and 'last' share one).
    const row: Record<TabShortcut['kind'], keyof typeof help.topics.shortcuts.keys> = {
      new: 'new',
      close: 'close',
      reopen: 'reopen',
      next: 'next',
      previous: 'previous',
      go: 'number',
      last: 'number',
    };

    for (const kind of kinds) {
      expect(help.topics.shortcuts.keys[row[kind]].text.length).toBeGreaterThan(0);
    }
  });
});
