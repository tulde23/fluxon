/**
 * The devices module's commands: the list, boot and screenshot, and every device tool.
 * Node-only, run with type stripping: no enums, no parameter properties, no JSON
 * imports (see src/cli.ts).
 */
import { projectApps } from './projectApps.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type Project from '../../../locales/en-US/project.json';
import { problemValues, runStep } from '../../project/androidBuild.ts';
import { describeFlows, deviceFolder, maestroCommand, planTests, readJunit, readRunReport, type RecordWhen, runTestSteps, saveScreenshots, type TestCase, testLines, type TestsPlan, withRetry } from '../../project/maestro.ts';
import { dropRecording, startRunRecording } from '../../engine/runRecorder.ts';
import { shortCommit, writeRunRecord } from '../builds/service.ts';
import { ProjectFileName, readProject } from '../../project/project.ts';
import { currentProject } from '../../engine/projectScope.ts';

import type Common from '../../../locales/en-US/common.json';
import type Devices from '../../../locales/en-US/devices.json';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';
import type { Device } from '../../shared/types.ts';
import { type AppAction, type Capabilities, capabilities, type LogBufferSize, LogBufferSizes } from './api.ts';
import { clientLabel, type LocationEvent, whoseClient } from '../../engine/fusedLocation.ts';
import { appAction, appInfo, diagnostics, install, listBuilds, locationUsers } from './app.ts';
import { eventWords, requestWords, shortStamp, spanWords } from './locationWords.ts';
import { startRecording, stopRecording } from './capture.ts';
import { openLink, push, readLogBuffers, setCondition } from './control.ts';
import { dumpDevice } from './dump.ts';
import { noBuildWords } from './fit.ts';
import { setLocation, startRoute } from './location.ts';
import { startLogs } from './logs.ts';
import { watchLink } from './watchLink.ts';
import { connect, discover, discoveryAvailable, pair } from '../../engine/android.ts';
import { bootById, listAll, resolveDevice, screenshotById, shutdownById, wipeById } from './service.ts';
import { link, parseCoordinate, pushPayload } from './validate.ts';

const baseT = loadT<typeof Devices>('devices');

/** The project's Android app in a terminal: its package, for whose a location request is. */
const cliAppId = (): string | undefined => projectApps().apps.find((app) => app.android)?.android?.id;

/** The words, with `{{app}}` as the project's first app, "the app" when it has none. */
const t: typeof baseT = (key, values) => baseT(key, { app: projectApps().apps[0]?.name ?? baseT('theApp'), ...values });
const common = loadT<typeof Common>('common');
const projectWords = loadT<typeof Project>('project');

/** A missing argument, which the CLI answers with its usage (exit code 2). */
const Usage = Symbol('usage');

async function device(id: string | undefined, need: keyof Capabilities): Promise<Device> {
  if (!id) {
    throw Usage;
  }

  const found = await resolveDevice(id);

  if (!capabilities(found)[need]) {
    throw new Error(`${found.name} cannot do that (${need})`);
  }

  return found;
}

const guarded = async (work: () => Promise<number>): Promise<number> => {
  try {
    return await work();
  } catch (error) {
    if (error === Usage) {
      return 2;
    }

    throw error;
  }
};

const list: CliCommand = {
  name: 'devices',
  usage: 'devices',
  async run(_args, json) {
    const result = await listAll();

    if (json) {
      console.log(JSON.stringify(result, null, 2));

      return 0;
    }

    for (const machine of result.machines) {
      const name = common(`machines.${machine.id}`);

      console.log(t('cli.machineHeading', { machine: name }));

      if (!machine.reachable) {
        console.log(t('cli.machineLine', { text: t('machine.unreachable', { machine: name, error: machine.error ?? '' }) }));
        continue;
      }

      if (machine.error) {
        console.log(t('cli.machineLine', { text: t('machine.adbError', { machine: name, error: machine.error }) }));
      }

      const devices = result.devices.filter((device) => device.machine === machine.id);

      if (devices.length === 0) {
        console.log(t('cli.empty'));
      }

      for (const device of devices) {
        console.log(
          t('cli.deviceLine', {
            kind: common(`kind.${device.kind}`).toUpperCase().padEnd(9),
            state: common(`state.${device.state}`).padEnd(12),
            name: device.os ? `${device.name} (${device.os})` : device.name,
            id: device.id,
          }),
        );
      }
    }

    return 0;
  },
};

const boot: CliCommand = {
  name: 'boot',
  usage: 'boot <id>',
  async run([id], json) {
    if (!id) {
      return 2;
    }

    if (!json) {
      console.log(t('cli.booting', { id }));
    }

    const result = await bootById(id);

    console.log(json ? JSON.stringify(result) : t('cli.booted', { address: result.address }));

    if (!json && result.ready === false) {
      console.log(t('cli.bootedNotReady'));
    }

    return 0;
  },
};

const shutdownCommand: CliCommand = {
  name: 'shutdown',
  usage: 'shutdown <id>                    turn off an emulator or simulator',
  run: ([id]) =>
    guarded(async () => {
      await shutdownById((await device(id, 'shutdown')).id);
      console.log(t('cli.done'));

      return 0;
    }),
};

const wipeCommand: CliCommand = {
  name: 'wipe',
  usage: 'wipe <id>                        erase an emulator or simulator back to factory state, then boot it',
  run: ([id], json) =>
    guarded(async () => {
      const found = await device(id, 'wipe');

      if (!json) {
        console.log(t('cli.wiping', { name: found.name }));
      }

      const result = await wipeById(found.id);

      console.log(json ? JSON.stringify(result) : t('cli.booted', { address: result.address }));

      if (!json && result.ready === false) {
        console.log(t('cli.bootedNotReady'));
      }

      return 0;
    }),
};

const shot: CliCommand = {
  name: 'shot',
  usage: 'shot <id> [file.png]',
  async run([id, out], json) {
    if (!id) {
      return 2;
    }

    const file = out ?? `screenshot-${Date.now()}.png`;

    writeFileSync(file, await screenshotById(id));
    console.log(json ? JSON.stringify({ file }) : t('cli.saved', { file }));

    return 0;
  },
};

const builds: CliCommand = {
  name: 'builds',
  usage: 'builds <id>',
  run: ([id], json) =>
    guarded(async () => {
      const target = await device(id, 'running');
      const found = await listBuilds(target);

      if (json) {
        console.log(JSON.stringify(found, null, 2));
      } else if (found.length === 0) {
        console.log(noBuildWords(t, target));
      } else {
        found.forEach((build) => console.log(t('cli.buildLine', { modified: build.modified.slice(0, 16), file: build.file })));
      }

      return 0;
    }),
};

const installCommand: CliCommand = {
  name: 'install',
  usage: 'install <id>                     the newest standalone build that fits',
  run: ([id]) =>
    guarded(async () => {
      const target = await device(id, 'install');
      const found = await listBuilds(target);

      // A build that needs Metro is for a dev session with a server running; picked
      // unasked it installs something that opens to a red screen. Standalone first.
      const newest = found.find((build) => !build.needsMetro) ?? found[0];

      if (!newest) {
        console.log(noBuildWords(t, target));

        return 1;
      }

      console.log(t('cli.installing', { file: newest.file }));
      // A tenth at a time: the console's bar, in lines a terminal keeps.
      let tenth = -1;
      let since = 0;

      await install(target, newest.id, (step) => {
        if (step.kind === 'sending') {
          const now = Math.floor((step.sent / Math.max(1, step.total)) * 10);

          since ||= Date.now();

          if (now !== tenth) {
            const kbPerSecond = step.sent / Math.max(1, Date.now() - since);

            tenth = now;
            console.log(t('app.sent', { sent: (step.sent / 1e6).toFixed(1), total: (step.total / 1e6).toFixed(1), rate: `${Math.round(kbPerSecond)} KB` }));
          }
        } else {
          console.log(step.kind === 'output' ? step.line : t(`app.steps.${step.kind}`));
        }
      });
      console.log(t('cli.done'));

      return 0;
    }),
};

const Actions: readonly AppAction[] = ['launch', 'stop', 'clear', 'uninstall', 'crash'];

const appCommand: CliCommand = {
  name: 'app',
  usage: 'app <id> <launch|stop|clear|uninstall|crash|info>',
  run: ([id, action], json) =>
    guarded(async () => {
      if (action === 'info') {
        const info = await appInfo(await device(id, 'info'));

        if (json) {
          console.log(JSON.stringify(info));
        } else {
          console.log(
            info
              ? t('cli.appLine', {
                  version: info.version ?? '?',
                  build: info.build ?? '?',
                  source: t(`app.sources.${info.source ?? 'unknown'}`, { installer: info.installer ?? '' }),
                })
              : t('cli.notInstalled'),
          );
        }

        return 0;
      }

      const chosen = Actions.find((candidate) => candidate === action);

      if (!chosen) {
        throw Usage;
      }

      await appAction(await device(id, chosen === 'stop' ? 'launch' : chosen), chosen);
      console.log(t('cli.done'));

      return 0;
    }),
};

const exits: CliCommand = {
  name: 'exits',
  usage: 'exits <id>                       why the app last died',
  run: ([id], json) =>
    guarded(async () => {
      const found = await diagnostics(await device(id, 'running'));

      if (json) {
        console.log(JSON.stringify(found, null, 2));

        return 0;
      }

      for (const exit of found.exits ?? []) {
        const detail = [exit.subreason, exit.rss && `rss ${exit.rss}`, exit.description].filter(Boolean);

        console.log(t('cli.exitLine', { timestamp: exit.timestamp, reason: exit.reason, detail: detail.map((part) => `  ${part}`).join('') }));
      }

      if (found.exits?.length === 0) {
        console.log(t('cli.noExits'));
      }

      found.crashes?.forEach((crash) => console.log(t('cli.crashLine', { name: `${crash.file}  ${crash.summary.what ?? ''}` })));

      if (found.crashes?.length === 0) {
        console.log(t('cli.noCrashes'));
      }

      return 0;
    }),
};

/** Bytes in logd's units, as the window shows them. */
const size = (bytes: number) =>
  bytes >= 1024 ** 2
    ? t('conditions.logBuffers.mib', { amount: +(bytes / 1024 ** 2).toFixed(1) })
    : t('conditions.logBuffers.kib', { amount: Math.round(bytes / 1024) });

const logbuf: CliCommand = {
  name: 'logbuf',
  usage: `logbuf <id> [${LogBufferSizes.join('|')}|reset]  how much log it keeps, until restart`,
  run: ([id, value], json) =>
    guarded(async () => {
      const target = await device(id, 'logBuffers');

      if (value === 'reset') {
        await setCondition(target, { kind: 'logBuffersReset' });
      } else if (value !== undefined) {
        if (!(LogBufferSizes as readonly string[]).includes(value)) {
          throw Usage;
        }

        await setCondition(target, { kind: 'logBuffers', size: value as LogBufferSize });
      }

      const found = await readLogBuffers(target);

      if (json) {
        console.log(JSON.stringify(found, null, 2));

        return 0;
      }

      found.buffers.forEach((buffer) =>
        console.log(t('conditions.logBuffers.cliLine', { name: buffer.name, size: size(buffer.sizeBytes), used: size(buffer.consumedBytes) })),
      );
      if (found.oldestMainMs !== undefined) {
        console.log(t('conditions.logBuffers.oldest', { time: new Date(found.oldestMainMs).toLocaleString() }));
      }

      console.log(t('conditions.logBuffers.cliDefault', { size: size(found.defaultBytes) }));

      return 0;
    }),
};

const linkCommand: CliCommand = {
  name: 'link',
  usage: 'link <id> <url> [--app]',
  run: ([id, url, force]) =>
    guarded(async () => {
      if (!url) {
        throw Usage;
      }

      await openLink(await device(id, 'links'), link(url), force === '--app');
      console.log(t('cli.done'));

      return 0;
    }),
};

const geo: CliCommand = {
  name: 'geo',
  usage: 'geo <id> <lat,lon> [<lat,lon> <m/s>]  a fix, or a route',
  run: ([id, from, to, speed]) =>
    guarded(async () => {
      const start = parseCoordinate(from ?? '');
      const end = to ? parseCoordinate(to) : undefined;

      if (!start || (to && !end)) {
        console.error(t('cli.badCoordinate'));

        return 2;
      }

      const target = await device(id, 'location');

      if (!end) {
        await setLocation(target, start);
      } else {
        await new Promise<void>((resolve, reject) => {
          startRoute(target, start, end, Number(speed ?? 1.4), (progress) => progress.done && resolve()).catch(reject);
        });
      }

      console.log(t('cli.done'));

      return 0;
    }),
};

const pushCommand: CliCommand = {
  name: 'push',
  usage: 'push <id> <payload.json>',
  run: ([id, file]) =>
    guarded(async () => {
      if (!file) {
        throw Usage;
      }

      await push(await device(id, 'push'), pushPayload(readFileSync(file, 'utf8')));
      console.log(t('cli.done'));

      return 0;
    }),
};

const logs: CliCommand = {
  name: 'logs',
  usage: 'logs <id> [device]',
  run: ([id, scope]) =>
    guarded(async () => {
      if (scope !== undefined && scope !== 'device') {
        throw Usage;
      }

      const target = await device(id, 'running');

      console.error(t('cli.streaming'));

      return new Promise<number>((resolve, reject) => {
        startLogs(target, {
          lines: (_from, lines) => lines.forEach((line) => console.log(line)),
          end: (_from, error) => {
            if (error) {
              console.error(common('error', { error }));
            }

            resolve(error ? 1 : 0);
          },
        }, scope === 'device' ? 'device' : 'app').catch(reject);
      });
    }),
};

const record: CliCommand = {
  name: 'record',
  usage: 'record <id> [folder]',
  run: ([id, folder]) =>
    guarded(async () => {
      const target = await device(id, 'record');

      await startRecording(target);
      console.error(t('cli.recording'));
      await new Promise((resolve) => process.stdin.once('data', resolve));
      process.stdin.pause();
      console.log(t('cli.saved', { file: await stopRecording(folder ?? process.cwd(), target) }));

      return 0;
    }),
};

/*
 * The same capture as Diagnostics → Capture. Into the current folder unless one is
 * named; what it saves holds coordinates and stays on this PC.
 */
const capture: CliCommand = {
  name: 'capture',
  usage: 'capture <id> [folder]            save logs and dumps to a dated folder',
  run: ([id, folder], json) =>
    guarded(async () => {
      const result = await dumpDevice(folder ?? process.cwd(), await device(id, 'dump'));

      if (json) {
        console.log(JSON.stringify(result, null, 2));

        return result.failed.length === 0 ? 0 : 1;
      }

      console.log(t('cli.captured', { folder: result.folder }));
      result.failed.forEach((part) => console.log(t('cli.captureFailedLine', { part })));

      return result.failed.length === 0 ? 0 : 1;
    }),
};

const wifi: CliCommand = {
  name: 'wifi',
  usage: 'wifi [scan | pair <ip:port> <code> | connect <ip:port>]  a watch over Wi-Fi',
  run: ([action = 'scan', address, code], json) =>
    guarded(async () => {
      if (action === 'scan') {
        if (!(await discoveryAvailable())) {
          console.error(t('wireless.unavailable'));

          return 1;
        }

        const found = await discover();

        if (json) {
          console.log(JSON.stringify(found, null, 2));
        } else {
          found.forEach((service) => console.log(t('cli.serviceLine', { serial: service.serial ?? service.name, kind: service.kind, address: service.address })));
        }

        if (!json && found.length === 0) {
          console.log(t('wireless.none'));
        }

        return 0;
      }

      if (action === 'pair' && address && code) {
        await pair(address, code);
        console.log(t('wireless.paired'));

        return 0;
      }

      if (action === 'connect' && address) {
        await connect(address);
        console.log(t('wireless.connected', { address }));

        return 0;
      }

      throw Usage;
    }),
};

/**
 * Who has been asking for location, and when GPS ran for them. Orbit's and a watch's
 * requests are marked, because those are what this is for; another app's appear only
 * when it asked for high accuracy, unless `all` is given.
 */
const locationUsersCommand: CliCommand = {
  name: 'location-users',
  usage: 'location-users <id> [all]        who asked for location, and when GPS ran',
  run: ([id, scope], json) =>
    guarded(async () => {
      const found = await locationUsers(await device(id, 'locationUsers'));

      if (json) {
        console.log(JSON.stringify(found, null, 2));

        return 0;
      }

      const heading = (title: string) => console.log(t('cli.locationHeading', { title }));
      const line = (text: string) => console.log(t('cli.locationLine', { text }));
      const whose = (event: Pick<LocationEvent, 'client' | 'request'>) => {
        const owner = event.client ? whoseClient(event.client, event.request, cliAppId()) : 'other';

        return owner === 'other' ? '' : `[${t(`locationUsers.whose.${owner}`)}] `;
      };
      const since = found.since;

      heading(t('locationUsers.title'));
      line(t('locationUsers.since', { since: since ? shortStamp(since) : '', now: found.now ? shortStamp(found.now) : '' }));

      heading(t('locationUsers.nowTitle'));

      if (found.source) {
        line(t('locationUsers.engine', { request: requestWords(t, found.source) }));
      }

      for (const entry of found.active.filter((active) => active.request.priority !== 'passive')) {
        const inactive = entry.inactive ? ` (${t('locationUsers.inactive')})` : '';

        line(`${whose(entry)}${clientLabel(entry.client)}  ${requestWords(t, entry.request, entry.client.packageName)}${inactive}`);
      }

      heading(t('locationUsers.gpsTitle'));

      if (found.gps.length === 0) {
        line(t('locationUsers.noGps'));
      }

      const handedOver = found.events.filter((event) => event.kind === 'delegated').length;

      if (handedOver > 0) {
        line(t('locationUsers.delegatedGps', { count: handedOver }));
      }

      for (const span of found.gps) {
        const apps = [...new Set(span.clients.map(clientLabel))].join(', ');

        line(spanWords(t, span, since, found.now));
        line(apps ? t('locationUsers.gpsFor', { apps }) : t('locationUsers.gpsForNobody'));
      }

      heading(t('locationUsers.highTitle'));

      if (found.highAccuracy.length === 0) {
        line(t('locationUsers.noHigh'));
      }

      for (const span of found.highAccuracy) {
        line(`${whose(span)}${clientLabel(span.client)}  ${spanWords(t, span, since, found.now)}`);
      }

      if (found.wearNodes.length > 0) {
        heading(t('locationUsers.watchesTitle'));

        for (const node of found.wearNodes) {
          const asking = node.request
            ? t('locationUsers.nodeAsking', { request: requestWords(t, node.request) })
            : t('locationUsers.nodeIdle');

          line(`${t('locationUsers.node', { name: node.name, id: node.id })}  ${asking}${node.nearby ? '' : ` (${t('locationUsers.notNearby')})`}`);
        }
      }

      heading(t('locationUsers.timelineTitle'));

      const all = scope === 'all';
      const listed = found.events.filter(
        (event) => all || !event.client || whoseClient(event.client, event.request, cliAppId()) !== 'other' || event.request?.priority === 'high',
      );

      for (const event of listed) {
        console.log(
          t('cli.locationEvent', {
            at: shortStamp(event.at),
            who: event.client ? `${whose(event)}${clientLabel(event.client)}  ` : '',
            what: eventWords(t, event),
          }),
        );
      }

      if (!all) {
        console.log(t('cli.locationAll'));
      }

      return 0;
    }),
};

/**
 * Which phone a watch is paired to over Wear, or which watches a phone has, each found
 * in the device list when adb reaches it too. Never a Bluetooth address or a key.
 */
const watchLinkCommand: CliCommand = {
  name: 'watch-link',
  usage: 'watch-link <id>                  which phone a watch is paired to, or which watches a phone has',
  run: ([id], json) =>
    guarded(async () => {
      const found = await watchLink(await device(id, 'watchLink'));

      if (json) {
        console.log(JSON.stringify(found, null, 2));

        return 0;
      }

      const heading = (title: string) => console.log(t('cli.locationHeading', { title }));
      const line = (text: string) => console.log(t('cli.locationLine', { text }));
      const local = found.local;
      const peers = found.peers.filter((peer) => peer.isWatch !== local?.isWatch);

      heading(t('watchLink.title'));
      line(
        local
          ? t(local.isWatch ? 'watchLink.thisWatch' : 'watchLink.thisPhone', { name: local.name, id: local.id }) +
              (local.app ? '' : ` · ${t('watchLink.appMissingHere')}`)
          : t('watchLink.unknown'),
      );

      if (peers.length === 0) {
        line(t('watchLink.none'));
      }

      for (const peer of peers) {
        const state = [
          t(`watchLink.kind.${peer.isWatch ? 'watch' : 'phone'}`),
          peer.connected ? t('watchLink.connected') : t('watchLink.notConnected'),
          ...(peer.nearby ? [] : [t('watchLink.notNearby')]),
          ...(peer.deviceId ? [`${t('watchLink.here')} (${peer.deviceId})`] : []),
        ].join(', ');

        heading(t('watchLink.peer', { name: peer.name, id: peer.id }));
        line(state);

        if (local?.app) {
          line(peer.app ? (peer.appSameKey === false ? t('watchLink.differentKeys') : t('watchLink.appHere')) : t('watchLink.appMissingThere', { name: peer.name }));
        }

        if (peer.isWatch && !local?.isWatch) {
          line(peer.asking ? t('watchLink.asking', { request: requestWords(t, peer.asking) }) : t('watchLink.notAsking'));
        }
      }

      return 0;
    }),
};

/*
 * The Tests tool's run (project/maestro.ts) in a terminal: the device by its id, the app
 * when more than one has tests, one flow with --flow. Maestro's output streams as it runs,
 * then each flow's result; the exit code is Maestro's, so a failed flow fails the command.
 * --save-shots copies the screenshots the flows took (takeScreenshot) into the app's
 * screenshots: folder, and --save-shots=<folder> into that one, a folder per device in it.
 */
const testCommand: CliCommand = {
  name: 'test',
  usage: 'test <id> [app] [--flow <file>]... [--tag <tag>]... [--retry] [--video[=failed]] [--save-shots[=<folder>]]  run the app\'s Maestro flows (fluxon.yaml tests:) on a device',
  run: (input) =>
    guarded(async () => {
      const saveAt = input.findIndex((arg) => arg === '--save-shots' || arg.startsWith('--save-shots='));
      const saveArg = saveAt === -1 ? undefined : input[saveAt];
      const saveTo = saveArg?.startsWith('--save-shots=') ? saveArg.slice('--save-shots='.length) : undefined;
      const videoArg = input.find((arg) => arg === '--video' || arg.startsWith('--video='));
      const record: RecordWhen = videoArg === undefined ? 'off' : videoArg === '--video=failed' ? 'failed' : videoArg === '--video' || videoArg === '--video=all' ? 'all' : 'off';
      const retry = input.includes('--retry');

      if (videoArg !== undefined && record === 'off') {
        throw Usage;
      }

      // --flow and --tag may each come more than once; what's left is the device and the app.
      const flows: string[] = [];
      const tags: string[] = [];
      const words: string[] = [];
      const rest0 = input.filter((arg, index) => index !== saveAt && arg !== videoArg && arg !== '--retry');

      for (let index = 0; index < rest0.length; index += 1) {
        const arg = rest0[index]!;

        if (arg === '--flow' || arg === '--tag') {
          const value = rest0[index + 1];

          if (!value || value.startsWith('--')) {
            throw Usage;
          }

          (arg === '--flow' ? flows : tags).push(value);
          index += 1;
        } else {
          words.push(arg);
        }
      }

      const [id, app, ...rest] = words;

      if (!id || rest.length > 0 || saveTo === '') {
        throw Usage;
      }

      const target = await device(id, 'logs');
      // The command's project (src/cliScope.ts): this folder's, or --project's.
      const root = currentProject()?.root;
      const file = root ? join(root, ProjectFileName) : undefined;
      const project = file ? readProject(file).project : undefined;

      if (!file || !project) {
        throw new Error(file ? `${file} has problems: fluxon project lists them` : `There is no fluxon.yaml in ${process.cwd()} or above it`);
      }

      // An Android device of this PC's, or an iOS simulator on the Mac, where Maestro runs over ssh.
      const ios = target.platform === 'ios' && target.machine === 'mac' && target.kind === 'simulator';

      if (!target.address || !(ios || (target.platform === 'android' && target.machine === 'local'))) {
        throw new Error(t('tests.whereTestsRun'));
      }

      const maestro = maestroCommand(process.env, homedir(), process.platform);
      const request = {
        ...(app ? { app } : {}),
        serial: target.address,
        ...(flows.length > 0 ? { flows } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        ...(ios ? { platform: 'ios' as const } : {}),
        ...(record !== 'off' ? { record } : {}),
      };
      const plan = planTests(
        project,
        dirname(file),
        request,
        { maestro },
      );

      if ('problem' in plan) {
        throw new Error(projectWords(`build.${plan.problem}`, problemValues(plan)));
      }

      // Where screenshots go is settled before the run, so a run isn't spent to learn there's nowhere.
      const shotsInto =
        saveAt === -1 ? undefined : saveTo !== undefined ? resolve(saveTo) : plan.app.screenshots !== undefined ? join(dirname(file), plan.app.screenshots) : undefined;

      if (saveAt !== -1 && shotsInto === undefined) {
        throw new Error(t('cli.testShotsNoFolder', { app: plan.app.key }));
      }

      mkdirSync(plan.prepare, { recursive: true });
      console.error(t('cli.testStarting', { target: plan.command.split(' test ')[1] ?? plan.command, name: target.name }));

      const startedAt = new Date().toISOString();
      const commit = await shortCommit(dirname(file));
      const steps = (current: TestsPlan) =>
        runTestSteps(current.steps, (step) => {
          console.error(`fluxon: ${step.label}`);

          return runStep(step, (line) => console.log(line));
        });
      const readCases = (current: TestsPlan): TestCase[] | undefined => {
        try {
          return readJunit(readFileSync(current.report, 'utf8'));
        } catch {
          return undefined;
        }
      };

      // The screen while it runs, when asked: kept on a failure or always (engine/runRecorder.ts).
      const recorder = plan.recording
        ? await startRunRecording({ machine: target.machine, platform: target.platform, serial: target.address }, plan.recording.folder).catch((error: Error) => {
            console.error(`fluxon: not recording: ${error.message}`);

            return undefined;
          })
        : undefined;
      let code = await steps(plan);
      const recorded = recorder ? await recorder.stop().catch(() => undefined) : undefined;
      let cases = readCases(plan);

      // Each failed flow once more: one that passes then is flaky, and the run passes.
      if (cases && retry && cases.some((found) => !found.ok)) {
        const files = Object.fromEntries(describeFlows(join(dirname(file), plan.app.tests ?? '')).map((flow) => [flow.name, flow.file]));
        const failed = cases.filter((found) => !found.ok).flatMap((found) => (files[found.name] ? [files[found.name]!] : []));
        const again = failed.length > 0 ? planTests(project, dirname(file), { ...request, flows: failed, record: undefined }, { maestro, folder: `${plan.folder}-retry` }) : undefined;

        if (again && !('problem' in again)) {
          console.error(`fluxon: retrying ${failed.length === 1 ? 'the failed flow' : `the ${failed.length} failed flows`} once`);
          mkdirSync(again.prepare, { recursive: true });
          await steps(again);

          const retried = readCases(again);

          if (retried) {
            cases = withRetry(cases, retried);
            code = cases.every((found) => found.ok) ? 0 : code;
          }
        }
      }

      const keep = recorded !== undefined && (record === 'all' || (cases?.some((found) => !found.ok || found.flaky) ?? true));

      if (recorded && !keep && plan.recording) {
        dropRecording(plan.recording.folder);
      }

      // The Tests tab's history reads this, so a terminal's run is there beside the window's.
      writeRunRecord(
        plan.folder,
        {
          id: `cli-${startedAt}`,
          project: dirname(file),
          app: plan.app.key,
          serial: target.address,
          platform: ios ? 'ios' : 'android',
          deviceName: target.name,
          ...(flows.length > 0 ? { flows } : {}),
          ...(tags.length > 0 ? { tags } : {}),
          ...(commit ? { commit } : {}),
          from: 'cli',
          status: code === 0 ? 'succeeded' : 'failed',
          startedAt,
          endedAt: new Date().toISOString(),
          cases: cases ?? [],
          recording: keep,
        },
        (line) => console.error(line),
      );

      if (cases === undefined) {
        console.error(t('cli.testNoReport'));

        return code === 0 ? 1 : code;
      }

      for (const line of testLines({ folder: plan.folder, cases })) {
        console.log(line);
      }

      if (keep && plan.recording) {
        console.log(`fluxon: recording kept in ${plan.recording.folder}`);
      }

      const run = shotsInto !== undefined ? readRunReport(plan.folder) : undefined;

      if (shotsInto !== undefined && run) {
        const written = saveScreenshots(plan.folder, run, shotsInto);

        console.log(written.length > 0 ? t('cli.testShotsSaved', { count: written.length, folder: join(shotsInto, deviceFolder(run.device)) }) : t('cli.testNoShots'));
      }

      return code;
    }),
};

export const devicesCli: readonly CliCommand[] = [
  list,
  boot,
  shutdownCommand,
  wipeCommand,
  shot,
  builds,
  installCommand,
  appCommand,
  exits,
  locationUsersCommand,
  logbuf,
  watchLinkCommand,
  linkCommand,
  geo,
  pushCommand,
  logs,
  record,
  capture,
  wifi,
  testCommand,
];
