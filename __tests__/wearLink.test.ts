import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseLocalNodeId, parseWearLink } from '../src/engine/wearLink.ts';

/** Orbit's capabilities, as its fluxon.yaml names them (`devices.wear`). */
const Caps = { phone: 'orbit_phone_app', watch: 'orbit_watch_app' };

/*
 * Trimmed from the Pixel 10 Pro's and the Pixel Watch 2's Wear dumps on 2026-10-14,
 * the morning the phone's Orbit (from Play) and the watch's (sideloaded) turned out to
 * be signed with different keys. The Bluetooth addresses are replaced with
 * AA:BB:CC:DD:EE:FF and the signing digests with runs of one digit, so a test can prove
 * neither comes out; Orbit's two digests stay different, as they were.
 */
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
const Phone = fixture('wear-phone.txt');
const Watch = fixture('wear-watch.txt');

describe('parseWearLink', () => {
  it('reads a phone and the watch paired to it', () => {
    const link = parseWearLink(Phone, Caps);

    expect(link.local).toEqual({ id: '9ad33c0c', name: 'Pixel 10 Pro', isWatch: false, app: 'phone' });
    expect(link.peers).toEqual([
      {
        id: 'e2b4da6b',
        name: 'Google Pixel Watch 2',
        isWatch: true,
        app: 'watch',
        hops: 1,
        nearby: true,
        connected: true,
        appSameKey: false,
      },
    ]);
  });

  it('reads the watch side, where the package is hidden and the capability still names Orbit', () => {
    const link = parseWearLink(Watch, Caps);

    expect(link.local).toEqual({ id: 'e2b4da6b', name: 'Google Pixel Watch 2', isWatch: true, app: 'watch' });
    expect(link.peers).toHaveLength(1);
    expect(link.peers[0]).toMatchObject({ id: '9ad33c0c', name: 'Pixel 10 Pro', isWatch: false, app: 'phone', connected: true });
    expect(link.peers[0]?.appSameKey).toBe(false);
  });

  it('says the keys match when the digests do', () => {
    const same = Phone.replace(/2{40}/g, '1'.repeat(40));

    expect(parseWearLink(same, Caps).peers[0]?.appSameKey).toBe(true);
  });

  it('leaves out the cloud relay', () => {
    expect(parseWearLink(Watch, Caps).peers.map((peer) => peer.id)).not.toContain('cloud');
  });

  it('counts a node connected when any configuration for it is up, though a stored one is not', () => {
    const down = Phone.replace(/IsConnected=true/g, 'IsConnected=false');

    expect(parseWearLink(Phone, Caps).peers[0]?.connected).toBe(true);
    expect(parseWearLink(down, Caps).peers[0]?.connected).toBe(false);
  });

  it('knows no Orbit on a node without the capability', () => {
    const none = Watch.replace(/\+ orbit_phone_app/, '+ something_else');
    const link = parseWearLink(none, Caps);

    expect(link.peers[0]?.app).toBeUndefined();
    expect(link.peers[0]?.appSameKey).toBeUndefined();
  });

  it('never returns a Bluetooth address or a signing digest', () => {
    for (const dump of [Phone, Watch]) {
      const out = JSON.stringify(parseWearLink(dump, Caps));

      expect(out).not.toMatch(/[0-9A-F]{2}(:[0-9A-F]{2}){2,}/i);
      expect(out).not.toMatch(/[0-9a-f]{40}/);
      expect(out).not.toContain('XX:XX');
    }
  });

  it('answers an empty dump with no node and no peers', () => {
    expect(parseWearLink('', Caps)).toEqual({ local: undefined, peers: [] });
  });
});

describe('parseLocalNodeId', () => {
  it('reads the one line', () => {
    expect(parseLocalNodeId("        localNode: NodeInternal{id='e2b4da6b', name='Google Pixel Watch 2'}")).toBe('e2b4da6b');
    expect(parseLocalNodeId('nothing here')).toBeUndefined();
  });
});
