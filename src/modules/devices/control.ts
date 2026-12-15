/**
 * Driving a device: open a link, change a condition, tap and type, send a push.
 * Every value reaching a device shell is quoted for it (see `adbShell`).
 */
import { adbShell, runAdb } from '../../engine/android.ts';
import { runOn, shellQuote, text } from '../../engine/exec.ts';
import { type AppLinkState, defaultLogBufferBytes, parseAppLinks, parseLogBuffers, parseOldestEpoch, parseRotation } from '../../engine/parse.ts';
import { simulatorTurn } from '../../engine/ios.ts';
import type { Device } from '../../shared/types.ts';
import { type Condition, type Key, type LogBuffers, type Orientation, suggestedLogBufferSize } from './api.ts';
import { appOn } from './projectApps.ts';

type Result = { code: number; stdout: Buffer; stderr: string };

const check = (what: string, result: Result) => {
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || text(result).trim() || `${what} failed`);
  }

  return result;
};

const shell = (device: Device, line: string) => adbShell(device.machine, device.address ?? '', line);
const simctl = (args: string[], input?: string) => runOn('mac', 'xcrun', ['simctl', ...args], { input });

/**
 * Opens a link as if tapped elsewhere. Without `inApp`, Android decides who handles it,
 * which is the point when testing whether the app-link claim verified (#180): a verified
 * claim opens the app, an unverified one the browser. With it, the tab's app gets it.
 */
export async function openLink(device: Device, url: string, inApp: boolean): Promise<void> {
  if (device.platform === 'android') {
    const target = inApp ? ` ${shellQuote(appOn(device).id)}` : '';
    const result = check('Open', await shell(device, `am start -W -a android.intent.action.VIEW -d ${shellQuote(url)}${target}`));

    if (/Error:/.test(text(result))) {
      throw new Error(text(result).trim());
    }

    return;
  }

  check('Open', await simctl(['openurl', device.address ?? '', url]));
}

/**
 * Android's verdict on the app's app-link claims, after `--re-verify` when asked: the
 * verifier then fetches `assetlinks.json` again, which takes a few seconds, so the
 * answer is read after a short wait rather than straight away.
 */
export async function appLinks(device: Device, recheck: boolean): Promise<AppLinkState[]> {
  if (recheck) {
    check('Verify', await shell(device, `pm verify-app-links --re-verify ${shellQuote(appOn(device).id)}`));
    await new Promise((resolve) => setTimeout(resolve, ReverifyWaitMs));
  }

  return parseAppLinks(text(check('App links', await shell(device, `pm get-app-links ${shellQuote(appOn(device).id)}`))));
}

/** How long Android's verifier is given to fetch and judge the file again. */
const ReverifyWaitMs = 6_000;

/** Three properties, one per line, in the order `defaultLogBufferBytes` takes them. */
async function logDefaultBytes(device: Device): Promise<number> {
  const result = check('getprop', await shell(device, 'getprop persist.logd.size; getprop ro.logd.size; getprop ro.config.low_ram'));
  const [persist = '', ro = '', lowRam = ''] = text(result).split(/\r?\n/);

  return defaultLogBufferBytes({ persist, ro, lowRam });
}

/**
 * The buffers as logd reports them. Read back, unlike the other conditions, because
 * logd is the authority on its own sizes and says so in one line each.
 */
export async function readLogBuffers(device: Device): Promise<LogBuffers> {
  const result = check('logcat -g', await shell(device, 'logcat -g'));

  // `head` on the device, so three lines cross adb rather than the whole buffer.
  const oldest = await shell(device, 'logcat -d -b main -v epoch | head -n 3');

  return {
    buffers: parseLogBuffers(text(result)),
    oldestMainMs: parseOldestEpoch(text(oldest)),
    defaultBytes: await logDefaultBytes(device),
    suggested: suggestedLogBufferSize(device),
  };
}

/**
 * `logcat -G`, which sets main, system, crash and kernel together (events and radio
 * keep their own). It lasts until the device restarts: logd is started afresh from its
 * properties, and setting those to make it stick would need root.
 */
async function setLogBuffers(device: Device, condition: Condition): Promise<void> {
  const size = condition.kind === 'logBuffers' ? condition.size : `${Math.ceil((await logDefaultBytes(device)) / 1024)}K`;

  check('logcat -G', await shell(device, `logcat -G ${shellQuote(size)}`));
}

export async function setCondition(device: Device, condition: Condition): Promise<void> {
  if (device.platform === 'android') {
    if (condition.kind === 'logBuffers' || condition.kind === 'logBuffersReset') {
      return setLogBuffers(device, condition);
    }

    const line = {
      airplane: () => `cmd connectivity airplane-mode ${condition.kind === 'airplane' && condition.on ? 'enable' : 'disable'}`,

      // Unplugged first: a plugged-in battery reports charging whatever level is set.
      battery: () => `dumpsys battery unplug && dumpsys battery set level ${condition.kind === 'battery' ? condition.level : 100}`,
      batteryReset: () => 'dumpsys battery reset',
      dark: () => `cmd uimode night ${condition.kind === 'dark' && condition.on ? 'yes' : 'no'}`,

      // Doze needs the battery unplugged too, and undoing it restores both.
      doze: () =>
        condition.kind === 'doze' && condition.on
          ? 'dumpsys battery unplug && dumpsys deviceidle force-idle'
          : 'dumpsys deviceidle unforce && dumpsys battery reset',
    }[condition.kind]();

    check(condition.kind, await shell(device, line));

    return;
  }

  const udid = device.address ?? '';

  switch (condition.kind) {
    case 'dark':
      check('Appearance', await simctl(['ui', udid, 'appearance', condition.on ? 'dark' : 'light']));
      break;
    case 'battery':
      check('Battery', await simctl(['status_bar', udid, 'override', '--batteryState', 'discharging', '--batteryLevel', String(condition.level)]));
      break;
    case 'batteryReset':
      check('Battery', await simctl(['status_bar', udid, 'clear']));
      break;
    default:
      throw new Error(`${condition.kind} is Android only`);
  }
}

const KeyCodes: Record<Exclude<Key, 'rotate'>, number> = { back: 4, home: 3, recents: 187, enter: 66, delete: 67 };

/**
 * Which way the screen is turned now (2026-12-15), asked every few seconds by the window so a
 * device turned by hand, or from the emulator's or Simulator's own window, redraws.
 * `rotation` is quarter turns from its natural way up; `turn` is how far the window must turn
 * the screenshot clockwise to show it as it looks. Android's screenshot comes already turned
 * (`turn` 0), read with one grep on the device, never the whole dump across adb. A simulator's
 * never turns, so it is Simulator's saved window rotation, read whole and parsed here: no udid
 * reaches the Mac's shell.
 */
export async function orientation(device: Device): Promise<Orientation | null> {
  if (device.platform === 'ios') {
    const turn = await simulatorTurn(device.address ?? '');

    return { rotation: turn, turn };
  }

  const result = await shell(
    device,
    "dumpsys input | grep -m 2 -E 'SurfaceOrientation|Viewport.*orientation=' || dumpsys window displays | grep -m 2 -E 'mCurrentRotation|mRotation='",
  );
  const rotation = parseRotation(text(result));

  return rotation === undefined ? null : { rotation, turn: 0 };
}

export async function tap(device: Device, x: number, y: number): Promise<void> {
  check('Tap', await shell(device, `input tap ${x} ${y}`));
}

/** A drag, as `input swipe`; the points are checked numbers (validate.ts `point`). */
export async function swipe(device: Device, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  check('Swipe', await shell(device, `input swipe ${from.x} ${from.y} ${to.x} ${to.y} 250`));
}

/** `input text` reads `%s` as a space and stops at a literal one. */
export async function type(device: Device, value: string): Promise<void> {
  check('Type', await shell(device, `input text ${shellQuote(value.replace(/ /g, '%s'))}`));
}

export async function key(device: Device, name: Key): Promise<void> {
  if (name === 'rotate') {
    // The emulator console turns the screen a quarter; main allows it only for an emulator.
    check('Rotate', await runAdb(device.machine, device.address ?? '', ['emu', 'rotate'], { timeoutMs: 10_000 }));

    return;
  }

  check('Key', await shell(device, `input keyevent ${KeyCodes[name]}`));
}

/**
 * A push, delivered to the simulator directly (`simctl push`), bypassing APNs. It tests
 * how the app presents a notification and where tapping it goes, not delivery, which
 * only a real device against the real service can.
 */
export async function push(device: Device, payload: string): Promise<void> {
  check('Push', await simctl(['push', device.address ?? '', appOn(device).id, '-'], payload));
}
