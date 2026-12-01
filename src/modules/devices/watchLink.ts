/**
 * Which phone a watch is paired to and which watches a phone has, with each one found
 * in the device list when adb reaches it too.
 *
 * Written on 2026-10-14. The watch's six minutes of GPS at 05:23 ran on the phone it
 * was connected to, and nothing on either screen says which phone that is, or whether
 * the app on the two ends can hear each other: that morning the phone's Orbit came from
 * Play and the watch's was sideloaded, signed with different keys, so the DataLayer
 * between them carried nothing.
 */
import { adbShell } from '../../engine/android.ts';
import { shellQuote, text } from '../../engine/exec.ts';
import { parseLocationUsers } from '../../engine/fusedLocation.ts';
import { parseLocalNodeId, parseWearLink } from '../../engine/wearLink.ts';
import { projectApps } from './projectApps.ts';
import type { Device } from '../../shared/types.ts';
import { capabilities, type WatchLink } from './api.ts';
import { listAll } from './service.ts';

/** Play services' Wear service, whose dump holds the route map and every app's capabilities. */
const WearableService = 'com.google.android.gms/.wearable.service.WearableService';

/** Play services' location service, which says what a watch is asking its phone for. */
const FusedLocationService = 'com.google.android.gms/com.google.android.location.internal.GoogleLocationManagerService';

/**
 * Node ids already read, by hardware serial. A node id lasts as long as the pairing,
 * so asking every other device again on each look would cost a dump per device for
 * the same answer. Forgotten with the process.
 */
const nodeIds = new Map<string, string>();

const shell = async (device: Device, line: string) => {
  const result = await adbShell(device.machine, device.address ?? '', line);

  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || text(result).trim() || 'dumpsys failed');
  }

  return text(result);
};

/** A device's own Wear node id, from the one line that names it. */
async function nodeIdOf(device: Device): Promise<string | undefined> {
  const key = device.hardwareSerial ?? device.id;
  const known = nodeIds.get(key);

  if (known) {
    return known;
  }

  try {
    const found = parseLocalNodeId(await shell(device, `dumpsys activity service ${shellQuote(WearableService)} | grep -m 1 localNode:`));

    if (found) {
      nodeIds.set(key, found);
    }

    return found;
  } catch {
    // A device that cannot answer is simply not matched.
    return undefined;
  }
}

/**
 * The device's pairing, with each peer's device id when it is in the list as well,
 * and, on a phone, what each watch is asking it for now.
 *
 * Only a parsed answer leaves: the dumps hold Bluetooth addresses, signing digests and
 * the last positions, and none of it is returned.
 */
export async function watchLink(device: Device): Promise<WatchLink> {
  const link = parseWearLink(await shell(device, `dumpsys activity service ${shellQuote(WearableService)}`), projectApps().extras.wear);

  if (link.local) {
    nodeIds.set(device.hardwareSerial ?? device.id, link.local.id);
  }

  // A watch asks its phone, never the other way round, so only a phone is asked.
  const asking = new Map(
    device.formFactor === 'watch'
      ? []
      : parseLocationUsers(await shell(device, `dumpsys activity service ${shellQuote(FusedLocationService)}`)).wearNodes.flatMap(
          (node) => (node.request ? [[node.id, node.request] as const] : []),
        ),
  );

  const others = (await listAll()).devices.filter(
    (other) => other.id !== device.id && other.platform === 'android' && capabilities(other).watchLink,
  );
  const here = new Map<string, string>();

  for (const other of others) {
    const id = await nodeIdOf(other);

    if (id) {
      here.set(id, other.id);
    }
  }

  return {
    local: link.local,
    peers: link.peers.map((peer) => ({ ...peer, deviceId: here.get(peer.id), asking: asking.get(peer.id) })),
  };
}
