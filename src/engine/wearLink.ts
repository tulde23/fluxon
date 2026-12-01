/**
 * Which phone a watch is paired to, and which watches a phone has, read from Play
 * services' Wear service (`dumpsys activity service …wearable.service.WearableService`).
 *
 * Added on 2026-10-14, after "whose GPS ran at 05:23" turned out to be the watch's
 * request carried out on the phone it was connected to. That link is invisible from
 * either device's own screen, and so is whether the app on each end can hear the other.
 *
 * Pure and Node-free, like `fusedLocation.ts` beside it, so the window, the CLI and
 * tests share it.
 *
 * NEVER AN ADDRESS OR A KEY. The dump names each connection by its Bluetooth address
 * (`Name=24:95:…`, `Address=XX:XX:…`), and keys each app by its signing certificate's
 * digest (`App <app.stayorbit, 24bf…>`). Neither is read into anything returned: a
 * connection is a node id and whether it is up, and two digests are compared here and
 * only the answer leaves, "same key" or not.
 */

/**
 * The Wear capabilities a project's phone and watch apps declare (their wear.xml), by
 * which the app is known on a node: the project's fluxon.yaml `devices.wear` (2026-12-01;
 * they were Orbit's, `orbit_phone_app` and `orbit_watch_app`, by constant). Without them
 * a node's app isn't known, and only the pairing itself is read.
 */
export interface AppCapabilities {
  readonly phone?: string;
  readonly watch?: string;
}

export type AppRole = 'phone' | 'watch';

/** A Wear node: this device, or one it can reach. */
export interface LinkNode {
  /** Play services' node id, eight hex digits. Stable for a pairing, never an address. */
  readonly id: string;
  readonly name: string;
  readonly isWatch: boolean;

  /** Which of the project's apps the node has, from the capability it declares; absent for none. */
  readonly app?: AppRole;
}

export interface LinkPeer extends LinkNode {
  /** One for a direct link, two or more through another node. */
  readonly hops?: number;

  /** Play services' own word for reachable now, over Bluetooth or Wi-Fi. */
  readonly nearby: boolean;

  /** A direct connection to it is up at this moment. */
  readonly connected: boolean;

  /**
   * Whether the app on this node is signed with the same key as the app here. The
   * DataLayer delivers only between apps sharing an applicationId *and* a signature, and
   * fails silently otherwise. Absent when either end has no app known.
   */
  readonly appSameKey?: boolean;
}

export interface WearLink {
  /** This device as Wear knows it; absent if the dump has no route map. */
  readonly local?: LinkNode;

  /** Every other node, phones and watches, except Google's cloud relay. */
  readonly peers: readonly LinkPeer[];
}

/** The cloud relay Wear routes through when nothing is nearby. Not a device. */
const Cloud = 'cloud';

const NodeId = /^[0-9a-f]{4,16}$/i;

/** `NodeInfo{Pixel 10 Pro, id=9ad33c0c, isWatch=false, isLeaf=false, hops=0, …}`, or the same without a name. */
function parseNodeInfo(line: string): { id: string; name?: string; isWatch: boolean; hops?: number } | undefined {
  const body = /NodeInfo\{(.*)\}/.exec(line)?.[1];
  const id = body ? /(?:^|,\s*)id=([^,\s}]+)/.exec(body)?.[1] : undefined;

  if (!body || !id) {
    return undefined;
  }

  const first = body.split(',')[0]?.trim() ?? '';
  const hops = /hops=(\d+)/.exec(body)?.[1];

  return {
    id,
    name: first.startsWith('id=') ? undefined : first,
    isWatch: /isWatch=true/.test(body),
    hops: hops === undefined ? undefined : Number(hops),
  };
}

/**
 * Reads the route map, the reachable-nodes table, the connection configurations and
 * the capability list. Anything absent is left out rather than guessed: an unpaired
 * phone has a local node and no peers, and that is an answer.
 */
export function parseWearLink(dump: string, capabilities: AppCapabilities = {}): WearLink {
  const lines = dump.split(/\r?\n/);
  const names = new Map<string, string>();
  const watches = new Map<string, boolean>();
  const hops = new Map<string, number>();
  const nearby = new Map<string, boolean>();
  const connected = new Map<string, boolean>();
  const apps = new Map<string, { role: AppRole; key: string }>();

  let local: { id: string; name: string } | undefined;
  let inTable = false;
  let inCapabilities = false;
  let appKey: string | undefined;
  let node: string | undefined;

  for (const line of lines) {
    const localMatch = /localNode: NodeInternal\{id='([^']+)', name='([^']*)'\}/.exec(line);

    if (localMatch?.[1] && !local) {
      local = { id: localMatch[1], name: localMatch[2] ?? '' };
    }

    const info = line.includes('NodeInfo{') ? parseNodeInfo(line) : undefined;

    if (info) {
      watches.set(info.id, info.isWatch);

      if (info.name) {
        names.set(info.id, info.name);
      }

      if (info.hops !== undefined) {
        hops.set(info.id, info.hops);
      }
    }

    if (/^\s*Reachable Nodes:/.test(line)) {
      inTable = true;
      continue;
    }

    if (inTable) {
      // `Google Pixel Watch 2 :   e2b4da6b :    1 :     true :     true`, and a header
      // row of the same shape naming the columns. A blank line ends it.
      const cells = line.split(' : ').map((cell) => cell.trim());

      if (cells.length !== 5) {
        inTable = false;
      } else if (NodeId.test(cells[1] ?? '') || cells[1] === Cloud) {
        const [name, id = '', hop, isNearby, isWatch] = cells;

        names.set(id, name ?? '');
        hops.set(id, Number(hop));
        nearby.set(id, isNearby === 'true');
        watches.set(id, isWatch === 'true');
      }
    }

    // Only the two fields that matter are read; `Name=` and `Address=` are Bluetooth
    // addresses and are deliberately never matched.
    if (line.includes('ConnectionConfiguration[')) {
      const id = /\bNodeId=([^,\s\]]+)/.exec(line)?.[1];

      if (id && id !== 'null') {
        connected.set(id, connected.get(id) === true || /\bIsConnected=true\b/.test(line));
      }
    }

    if (/^\s*Capabilities:\s*$/.test(line)) {
      inCapabilities = true;
      continue;
    }

    if (inCapabilities) {
      // The package can print as `<hidden#…>` on a watch, which is why the capability
      // names the app rather than the package does. The digest after the comma is the
      // signing key's, kept only to be compared.
      const app = /^\s*App <.*, ([0-9a-f]+)>:\s*$/i.exec(line);
      const nodeLine = /^\s*Node ([0-9a-f]+) "([^"]*)" \((?:local|\d+ hops), isWatch: (true|false)\):/i.exec(line);
      const capability = /^\s*\+ (\S+)\s*$/.exec(line)?.[1];

      if (app) {
        appKey = app[1];
        node = undefined;
      } else if (nodeLine?.[1]) {
        node = nodeLine[1];
        names.set(node, names.get(node) || (nodeLine[2] ?? ''));
        watches.set(node, nodeLine[3] === 'true');
      } else if (capability && node && appKey) {
        const role = (['phone', 'watch'] as const).find((key) => capabilities[key] === capability);

        if (role) {
          apps.set(node, { role, key: appKey });
        }
      } else if (/^\s*#{5,}/.test(line)) {
        inCapabilities = false;
      }
    }
  }

  const localApp = local ? apps.get(local.id) : undefined;
  const ids = new Set([...names.keys(), ...watches.keys(), ...connected.keys()]);

  const peers: LinkPeer[] = [...ids]
    .filter((id) => id !== Cloud && id !== local?.id)
    .map((id) => {
      const theirs = apps.get(id);

      return {
        id,
        name: names.get(id) ?? '',
        isWatch: watches.get(id) ?? false,
        app: theirs?.role,
        hops: hops.get(id),
        nearby: nearby.get(id) ?? false,
        connected: connected.get(id) ?? false,
        appSameKey: theirs && localApp ? theirs.key === localApp.key : undefined,
      };
    });

  return {
    local: local
      ? {
          id: local.id,
          name: local.name,
          isWatch: watches.get(local.id) ?? false,
          app: localApp?.role,
        }
      : undefined,
    peers,
  };
}

/** `localNode: NodeInternal{id='…'}` alone, for asking a device its node id cheaply. */
export function parseLocalNodeId(dump: string): string | undefined {
  return /localNode: NodeInternal\{id='([^']+)'/.exec(dump)?.[1];
}
