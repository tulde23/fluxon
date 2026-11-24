import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { on, publish, subscribe } from '../src/engine/events.ts';
import { useSettingsFile } from '../src/engine/settings.ts';
import { changedKeys, look, settled } from '../src/modules/settings/watch.ts';
import { eventsBridge } from '../src/preload/bridges.ts';
import { type AppEvent, AppEventChannel } from '../src/shared/events.ts';
import type { Transport } from '../src/shared/module.ts';

describe('the bus', () => {
  it('delivers each event to every subscriber, by name', () => {
    const all: string[] = [];
    const changed: unknown[] = [];
    const offAll = subscribe((event) => all.push(event.name));
    const offOne = on('settings.changed', (payload) => changed.push(payload));

    publish('devices.changed', { running: 1, total: 3 });
    publish('settings.changed', { keys: ['macHost'], outside: true });
    offAll();
    offOne();
    publish('settings.changed', { keys: ['repo'], outside: false });

    expect(all).toEqual(['devices.changed', 'settings.changed']);
    expect(changed).toEqual([{ keys: ['macHost'], outside: true }]);
  });

  it('keeps going past a subscriber that throws', () => {
    const heard: string[] = [];
    const offBad = subscribe(() => {
      throw new Error('bad subscriber');
    });
    const offGood = subscribe((event) => heard.push(event.name));

    expect(() => publish('devices.changed', { running: 0, total: 0 })).not.toThrow();
    expect(heard).toEqual(['devices.changed']);
    offBad();
    offGood();
  });
});

describe('the window bridge', () => {
  function fakeTransport() {
    const listeners = new Set<(payload: unknown) => void>();
    let subscriptions = 0;
    const transport: Transport = {
      invoke: async () => undefined,
      on: (channel, listener) => {
        expect(channel).toBe(AppEventChannel);
        subscriptions++;
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
    };
    const send = (event: unknown) => listeners.forEach((listener) => listener(event));

    return { transport, send, listening: () => listeners.size, subscriptions: () => subscriptions };
  }

  const event = (name: AppEvent['name'], payload: unknown): AppEvent => ({ name, payload, at: '2026-11-24T00:00:00Z' }) as AppEvent;

  it('holds one listener however many subscribe, and lets go when the last leaves', () => {
    const fake = fakeTransport();
    const bridge = eventsBridge(fake.transport);
    const jobs: unknown[] = [];
    const settings: unknown[] = [];
    const offJobs = bridge.on('job.changed', (job) => jobs.push(job));
    const offSettings = bridge.on('settings.changed', (payload) => settings.push(payload));

    fake.send(event('job.changed', { id: 'a' }));
    fake.send(event('settings.changed', { keys: ['repo'], outside: true }));
    fake.send({ name: 'not.an.event', payload: 1 });
    fake.send(null);

    expect(jobs).toEqual([{ id: 'a' }]);
    expect(settings).toEqual([{ keys: ['repo'], outside: true }]);
    expect(fake.subscriptions()).toBe(1);

    offJobs();
    expect(fake.listening()).toBe(1);
    offSettings();
    expect(fake.listening()).toBe(0);
  });
});

describe('the settings watcher', () => {
  let dir: string;
  let file: string;
  let heard: { keys: readonly string[]; outside: boolean }[];
  let off: () => void;

  /** Writes the file and moves its time on, as a later save would. */
  let tick = 0;
  const write = (values: Record<string, string>) => {
    writeFileSync(file, JSON.stringify(values));
    tick += 10;
    utimesSync(file, new Date(1_800_000_000_000 + tick * 1000), new Date(1_800_000_000_000 + tick * 1000));
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fluxon-watch-'));
    file = join(dir, 'settings.json');
    useSettingsFile(file);
    heard = [];
    off = on('settings.changed', (payload) => heard.push(payload));
  });

  afterEach(() => {
    off();
    useSettingsFile(undefined);
    rmSync(dir, { recursive: true, force: true });
  });

  it('names the keys that moved outside the window, once', () => {
    write({ macHost: 'mac' });
    settled();
    write({ macHost: 'studio', macRepo: '~/src/orbit' });
    look();
    look();

    expect(heard).toEqual([{ keys: ['macHost', 'macRepo'], outside: true }]);
  });

  it('stays quiet about a window\'s own save, and a touch that changes nothing', () => {
    write({ macHost: 'mac' });
    settled();
    write({ macHost: 'studio' });
    settled();
    look();
    write({ macHost: 'studio' });
    look();

    expect(heard).toEqual([]);
  });

  it('compares values, not files', () => {
    expect(changedKeys({ repo: 'a' }, { repo: 'a', androidSdk: 'b' })).toEqual(['androidSdk']);
    expect(changedKeys({ repo: 'a' }, {})).toEqual(['repo']);
  });
});
