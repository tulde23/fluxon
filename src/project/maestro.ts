/**
 * Device tests with Maestro (2026-12-03): an app's `tests:` folder in fluxon.yaml holds
 * Maestro flows, YAML files that drive the app through its screen, and Fluxon runs them
 * on a device it already knows, then reads Maestro's JUnit report into a pass or fail for
 * each flow.
 *
 * WHY MAESTRO
 *   It drives the app from outside, through the accessibility tree, so one runner covers
 *   every kind of app Fluxon builds (Expo, React Native, Flutter, native), on an Android
 *   emulator or phone and on an iOS simulator. Detox, Flutter's integration_test and
 *   Espresso each cover one framework.
 *
 * WHAT RUNS
 *   `maestro --device <serial> test <flows> --format junit --output <report>
 *   --test-output-dir <folder>`, with the report and the screenshots of a failure kept in
 *   Fluxon's own folder (`testsFolder`), never the repository. Maestro asks about
 *   analytics on its first run, which nothing here can answer, so `MaestroEnv` turns the
 *   question off. On Windows Maestro is a batch file, which only a shell runs, so the step
 *   runs in one, each argument quoted.
 *
 * SCREENSHOTS (2026-12-08)
 *   A flow's `takeScreenshot: <name>` lands in the run's folder too, as Maestro 2.13 lays it
 *   out: `<stamp>/<flow>/takeScreenshot/<name>.png`, named in commands.json as a
 *   TAKE_SCREENSHOT artifact. The report lists them per flow, and `saveScreenshots` copies
 *   them into the project when asked (the app's `screenshots:` folder, or one chosen), a
 *   folder per device, so a flow that walks through the app makes its store screenshots.
 *
 * Runs under the CLI's type stripping, like the rest of project/: Node built-ins only,
 * erasable TypeScript only.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';

import { MacPath, macHost, SshOptions, shellQuote } from '../engine/exec.ts';
import { settingsFile } from '../engine/settings.ts';
import type { BuildStep } from './androidBuild.ts';
import { MacAndroidTools } from './macAndroid.ts';
import type { App, Project } from './project.ts';

/** Maestro's first run asks whether to send analytics; a job can't answer, so it isn't asked. */
export const MaestroEnv: Readonly<Record<string, string>> = { MAESTRO_CLI_NO_ANALYTICS: '1', MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true' };

/** An adb serial: `emulator-5554`, a phone's serial, or a wireless `ip:port`. Nothing a shell reads. */
export const SerialPattern = /^[A-Za-z0-9._:-]{1,64}$/;

/** A flow's file name in the tests folder: no folders, no shell characters. */
const FlowPattern = /^[A-Za-z0-9 ._-]{1,120}\.ya?ml$/;

/**
 * Where Maestro is: its installer's folder (`~/.maestro/bin`, or `MAESTRO_HOME`), then
 * whatever the PATH finds. The installer doesn't always reach the PATH of a running Fluxon.
 */
export function maestroCommand(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): string {
  const exe = platform === 'win32' ? 'maestro.bat' : 'maestro';
  const folders = [env['MAESTRO_HOME'] ? join(env['MAESTRO_HOME'], 'bin') : undefined, join(home, '.maestro', 'bin'), join(home, '.maestro', 'maestro', 'bin')];

  for (const folder of folders) {
    if (folder && existsSync(join(folder, exe))) {
      return join(folder, exe);
    }
  }

  return 'maestro';
}

/** The flows in a tests folder, as Maestro runs a folder: its own .yaml files, not its subfolders', and never its config.yaml. */
export function flowsIn(folder: string): string[] {
  try {
    return readdirSync(folder)
      .filter((name) => FlowPattern.test(name) && !/^config\.ya?ml$/i.test(name) && statSync(join(folder, name)).isFile())
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** A flow as the Tests tool shows it: what it's called, what it's for, and what it does. */
export interface FlowSummary {
  readonly file: string;

  /** Its \`name:\`, which is also what Maestro's report calls it; else the file's name without .yaml. */
  readonly name: string;

  /** The comment lines at its top, joined: what the flow is for, in its author's words. */
  readonly description?: string;
  readonly appId?: string;

  /** Its \`tags:\`, as Maestro reads them for \`--include-tags\`: a list under the key, or \`[a, b]\` on its line. */
  readonly tags: readonly string[];

  /** Its top-level steps, one line each: \`launchApp\`, \`tapOn: "Settings"\`, \`extendedWaitUntil\`. */
  readonly steps: readonly string[];

  /** The whole file, for reading in the tool. */
  readonly text: string;
}

/** The longest flow file the tool reads whole; anything longer is cut, with the steps still counted. */
const FlowTextLimit = 32 * 1024;

const unquote = (value: string): string => value.trim().replace(/^(["'])(.*)\1$/, '$2');

/**
 * What a flow file says about itself, read as lines (as Maestro's own format is laid out):
 * the config before \`---\` (its leading comments, \`name\`, \`appId\`), then a step per
 * top-level \`- \`. A file with no \`---\` is steps only.
 */
export function describeFlow(file: string, text: string): FlowSummary {
  const lines = text.split(/\r?\n/);
  const split = lines.findIndex((line) => /^---\s*$/.test(line));
  const header = split === -1 ? [] : lines.slice(0, split);
  const body = split === -1 ? lines : lines.slice(split + 1);
  const comments: string[] = [];

  // The first paragraph of the comment at the top: a bare `#` ends it, so notes for whoever
  // edits the flow can follow without being shown as what it's for.
  for (const line of header) {
    const comment = /^\s*#\s?(.*)$/.exec(line);

    if (!comment || (comment[1] ?? '').trim() === '') {
      break;
    }

    comments.push(comment[1] ?? '');
  }

  const field = (key: string) => {
    const found = header.map((line) => new RegExp(`^${key}:\\s*(.+?)\\s*$`).exec(line)?.[1]).find((value) => value !== undefined);

    return found === undefined ? undefined : unquote(found);
  };
  const steps = body.flatMap((line) => {
    const step = /^-\s+(.*?)\s*$/.exec(line)?.[1];

    // `- extendedWaitUntil:` with its settings on the lines under it reads as its command.
    return step ? [(step.endsWith(':') ? step.slice(0, -1) : step).slice(0, 100)] : [];
  });
  const description = comments.join(' ').replace(/\s+/g, ' ').trim();
  const tags = readTags(header);
  const name = field('name');
  const appId = field('appId');

  return {
    file,
    name: name ?? file.replace(/\.ya?ml$/i, ''),
    ...(description ? { description } : {}),
    ...(appId ? { appId } : {}),
    tags,
    steps,
    text: text.length > FlowTextLimit ? `${text.slice(0, FlowTextLimit)}\n…` : text,
  };
}

/** A tag as a run may name it: what Maestro's --include-tags takes, and nothing a shell reads. */
export const TagPattern = /^[A-Za-z0-9._-]{1,40}$/;

/** A flow config's \`tags:\`, inline (\`tags: [smoke, slow]\`) or as a list under it; anything not a plain tag is left out. */
function readTags(header: readonly string[]): string[] {
  const at = header.findIndex((line) => /^tags:/.test(line));

  if (at === -1) {
    return [];
  }

  const inline = /^tags:\s*\[(.*)\]\s*$/.exec(header[at] ?? '')?.[1];
  const raw = inline !== undefined
    ? inline.split(',')
    : header.slice(at + 1).filter((_line, index, rest) => rest.slice(0, index + 1).every((line) => /^\s+-\s+/.test(line))).map((line) => line.replace(/^\s+-\s+/, ''));

  return [...new Set(raw.map(unquote).filter((tag) => TagPattern.test(tag)))];
}

/** Each flow in a tests folder, described; a file that can't be read is left out. */
export function describeFlows(folder: string): FlowSummary[] {
  return flowsIn(folder).flatMap((file) => {
    try {
      return [describeFlow(file, readFileSync(join(folder, file), 'utf8'))];
    } catch {
      return [];
    }
  });
}

/** Where a run keeps its report and screenshots: Fluxon's own folder, by time and app. */
export function testsFolder(app: string, at: Date = new Date()): string {
  const stamp = at.toISOString().replace(/[:.]/g, '-').replace(/Z$/, '');

  return join(dirname(settingsFile()), 'tests', `${stamp}-${app}`);
}

export type TestsProblem =
  | { readonly problem: 'testsNoApp' }
  | { readonly problem: 'testsUnknownApp'; readonly app: string }
  | { readonly problem: 'testsNone'; readonly app: string }
  | { readonly problem: 'testsMissing'; readonly folder: string }
  | { readonly problem: 'testsNoFlows'; readonly folder: string }
  | { readonly problem: 'testsBadFlow'; readonly flow: string }
  | { readonly problem: 'testsBadTag'; readonly tag: string }
  | { readonly problem: 'testsBadDevice' }
  | { readonly problem: 'testsNoIos'; readonly app: string };

/** A step of a test run; one marked `always` runs even after one before it failed (fetching a run's files, cleaning up). */
export type TestsRunStep = BuildStep & { readonly always?: boolean };

export interface TestsPlan {
  readonly app: App;

  /** The tests folder, or the one flow in it, as Maestro is given it. */
  readonly target: string;
  readonly flows: readonly string[];
  readonly folder: string;
  readonly report: string;

  /** The folder to make before the steps run: the run's own, or for a run on the Mac its parent, since the copy back makes the run's. */
  readonly prepare: string;
  readonly steps: readonly TestsRunStep[];

  /** The command as the log's header shows it: never holds anything but paths and the serial. */
  readonly command: string;

  /** Where the device's recording goes when one is asked for: the run's own folder. */
  readonly recording?: { readonly folder: string; readonly keep: RecordWhen };
}

/** When a run keeps its video (2026-12-10): never, only when a flow failed, or always. */
export const RecordWhens = ['off', 'failed', 'all'] as const;
export type RecordWhen = (typeof RecordWhens)[number];

/** What a run is asked for: the app, the device, and which of its flows (all, some by file, or by tag). */
export interface TestsRequest {
  readonly app?: string;
  readonly serial: string;

  /** One flow, as the Devices tool and \`fluxon test --flow\` name it. */
  readonly flow?: string;

  /** Several flows, by file; the whole folder when absent. */
  readonly flows?: readonly string[];

  /** Only the flows with one of these tags (Maestro's --include-tags). */
  readonly tags?: readonly string[];
  readonly platform?: 'android' | 'ios';
  readonly record?: RecordWhen;

  /** Face ID and Touch ID pass on a simulator for this run; the app's `biometrics:` when absent. */
  readonly biometrics?: boolean;
}

/** A shell argument: quoted when it holds a space. Paths and serials here never hold a quote. */
const quoted = (value: string): string => (/\s/.test(value) ? `"${value}"` : value);

/**
 * What runs Maestro on the Mac, in a non-interactive ssh session that reads no profile:
 * Java found as an Android build on the Mac finds it (`MacAndroidTools`: JAVA_HOME, else
 * java_home, else Homebrew's openjdk, which isn't linked where macOS looks) and put first
 * on the PATH, since Maestro needs Java 17 or later; the analytics question off; and
 * Maestro from its installer's folder when it's there. `$M` is Maestro after it.
 */
export const MacMaestro =
  `${MacPath} ${MacAndroidTools} [ -n "$JAVA_HOME" ] && export PATH="$JAVA_HOME/bin:$PATH"; `
  + `${Object.entries(MaestroEnv).map(([key, value]) => `export ${key}=${value};`).join(' ')} `
  + 'M="$HOME/.maestro/bin/maestro"; [ -x "$M" ] || M=maestro;';

/**
 * Works out a test run before anything starts: which app (the one named, else the only one
 * with tests), its folder, the flow when one is named, and the steps. `dir` is the folder
 * holding fluxon.yaml.
 *
 * On an Android device of this PC's, one step: Maestro here. On an iOS simulator, which
 * only the Mac can drive (2026-12-08), the run happens there: the tests folder is copied to
 * a folder of the run's own in the Mac's /tmp (this PC's flows, as they are now, not the
 * Mac's checkout), Maestro runs on the simulator, and its folder comes back here to the
 * run's folder, whatever the result, before the Mac's copy is removed. So the report,
 * screenshots and saving are the same either way.
 */
export function planTests(
  project: Project,
  dir: string,
  request: TestsRequest,
  tools: { readonly maestro: string; readonly folder?: string; readonly host?: string } = { maestro: 'maestro' },
): TestsPlan | TestsProblem {
  if (!SerialPattern.test(request.serial)) {
    return { problem: 'testsBadDevice' };
  }

  const withTests = project.apps.filter((app) => app.tests !== undefined);
  const app = request.app ? project.apps.find((candidate) => candidate.key === request.app) : withTests.length === 1 ? withTests[0] : undefined;

  if (!app) {
    return request.app ? { problem: 'testsUnknownApp', app: request.app } : { problem: 'testsNoApp' };
  }

  if (app.tests === undefined) {
    return { problem: 'testsNone', app: app.key };
  }

  const testsDir = join(dir, app.tests);

  if (!existsSync(testsDir)) {
    return { problem: 'testsMissing', folder: app.tests };
  }

  const flows = flowsIn(testsDir);

  if (flows.length === 0) {
    return { problem: 'testsNoFlows', folder: app.tests };
  }

  const chosen = [...(request.flow !== undefined ? [request.flow] : []), ...(request.flows ?? [])];
  const unknown = chosen.find((flow) => !flows.includes(flow));

  if (unknown !== undefined) {
    return { problem: 'testsBadFlow', flow: unknown };
  }

  const badTag = (request.tags ?? []).find((tag) => !TagPattern.test(tag));

  if (badTag !== undefined) {
    return { problem: 'testsBadTag', tag: badTag };
  }

  if (request.platform === 'ios' && !app.ios) {
    return { problem: 'testsNoIos', app: app.key };
  }

  // Every flow the folder has, unless some are named: each named one, once, in the folder's order.
  const picked = chosen.length === 0 ? [] : flows.filter((flow) => chosen.includes(flow));
  const targets = picked.length === 0 ? [testsDir] : picked.map((flow) => join(testsDir, flow));
  const target = targets[0] ?? testsDir;
  const tagArgs = (request.tags ?? []).length > 0 ? [`--include-tags=${(request.tags ?? []).join(',')}`] : [];
  const folder = tools.folder ?? testsFolder(app.key);
  const report = join(folder, 'report.xml');
  const command = ['maestro', '--device', request.serial, 'test', ...targets.map((each) => inside(dir, each)), ...tagArgs].join(' ');
  const record = request.record ?? 'off';
  const base = {
    app,
    target,
    flows: picked.length === 0 ? flows : picked,
    folder,
    report,
    command,
    ...(record === 'off' ? {} : { recording: { folder: join(folder, 'recording'), keep: record } }),
  };

  if (request.platform === 'ios') {
    const host = tools.host ?? macHost();
    // The run's folder's name is a time and an app key: nothing a shell or scp reads specially.
    const remote = `/tmp/fluxon-tests/${folder.split(/[\\/]/).pop() ?? 'run'}`;
    const remoteTargets = picked.length === 0 ? [`${remote}/flows`] : picked.map((flow) => `${remote}/flows/${flow}`);
    const ssh = (label: string, line: string, always?: boolean): TestsRunStep => ({ label, command: 'ssh', args: [...SshOptions, host, line], cwd: dir, ...(always ? { always } : {}) });
    // A driver an earlier run left on this simulator (its xcodebuild outlives an ssh session
    // that ended early) fights the new one, and Maestro then finds the device "unreachable".
    // One run per device at a time (the job's workspace), so any driver on it is stale.
    const run = [
      MacMaestro,
      `pkill -f ${shellQuote(`maestro-driver-ios-config.xctestrun -destination id=${request.serial}`)};`,
      // After pkill: a subshell carries this whole line, pattern included, and pkill spares
      // only its own ancestors, so a loop started before it would be stopped by it.
      ...((request.biometrics ?? app.biometrics === 'match') ? [matchBiometrics(request.serial)] : []),
      `cd ${shellQuote(remote)} &&`,
      '"$M"',
      ...['--device', request.serial, 'test', ...remoteTargets, ...tagArgs, '--format', 'junit', '--output', `${remote}/out/report.xml`, '--test-output-dir', `${remote}/out`].map(shellQuote),
    ].join(' ');

    // The run's folder is made first and what's *in* the Mac's out/ is copied into it (2026-12-11).
    // Copying out/ itself relied on scp creating the folder; a recording made it first, and the
    // report landed one folder down (out/report.xml), where nothing looked. The * is expanded on
    // the Mac (scp's SFTP mode globs remote paths); the folder's name is checked above.
    return {
      ...base,
      prepare: folder,
      steps: [
        ssh('prepare the Mac', `rm -rf ${shellQuote(remote)} && mkdir -p ${shellQuote(remote)}`),
        { label: 'copy the flows to the Mac', command: 'scp', args: ['-q', '-r', ...SshOptions, testsDir, `${host}:${remote}/flows`], cwd: dir },
        ssh('maestro', run),
        { label: "copy the run's files back", command: 'scp', args: ['-q', '-r', ...SshOptions, `${host}:${remote}/out/*`, folder], cwd: dir, always: true },
        ssh('clean up the Mac', `rm -rf ${shellQuote(remote)}`, true),
      ],
    };
  }

  const args = ['--device', request.serial, 'test', ...targets, ...tagArgs, '--format', 'junit', '--output', report, '--test-output-dir', folder];

  return {
    ...base,
    prepare: folder,
    steps: [{ label: 'maestro', command: tools.maestro, args: args.map(quoted), cwd: dirname(testsDir), shell: true, env: MaestroEnv }],
  };
}

/**
 * The shell that makes a simulator's Face ID and Touch ID prompts succeed while the run lasts
 * (fluxon.yaml `biometrics: match`, 2026-12-08): it enrolls them, then a loop beside Maestro
 * presents a matching face and finger once a second, which iOS ignores while nothing is asking.
 * The loop ends with the session's shell, whichever way it ends. `udid` is checked (SerialPattern).
 */
export function matchBiometrics(udid: string): string {
  const notify = (args: string) => `xcrun simctl spawn ${shellQuote(udid)} notifyutil ${args}`;

  return [
    `${notify('-s com.apple.BiometricKit.enrollmentChanged 1')} >/dev/null 2>&1; ${notify('-p com.apple.BiometricKit.enrollmentChanged')} >/dev/null 2>&1;`,
    `S=$$; ( while kill -0 $S 2>/dev/null; do ${notify('-p com.apple.BiometricKit_Sim.pearl.match')}; ${notify('-p com.apple.BiometricKit_Sim.fingerTouch.match')}; sleep 1; done ) >/dev/null 2>&1 &`,
  ].join(' ');
}

/**
 * Runs a plan's steps in order, as a job and the CLI both do: after a step fails the rest
 * are skipped except those marked `always`, and the first failure's code is the run's.
 * `stopped` ends it between steps, `always` steps too.
 */
export async function runTestSteps(steps: readonly TestsRunStep[], run: (step: TestsRunStep) => Promise<number>, stopped: () => boolean = () => false): Promise<number> {
  let code = 0;

  for (const step of steps) {
    if (stopped()) {
      break;
    }

    if (code !== 0 && !step.always) {
      continue;
    }

    const found = await run(step);

    code = code === 0 ? found : code;
  }

  return code;
}

/** A path inside the project as fluxon.yaml would write it. */
function inside(dir: string, path: string): string {
  const found = relative(dir, path);

  return found && !found.startsWith('..') && !isAbsolute(found) ? normalize(found).split(sep).join('/') : path;
}

/**
 * The lines a test run ends its log with: each flow, then the count and where the report
 * and screenshots are. The log is for reading in a console, so these are plain words.
 */
export function testLines(results: { readonly folder: string; readonly cases: readonly TestCase[] }): string[] {
  const failed = results.cases.filter((found) => !found.ok).length;

  return [
    ...results.cases.map((found) => `fluxon: ${found.ok ? (found.flaky ? 'passed on retry' : 'passed') : 'FAILED'} ${found.name}${found.seconds !== undefined ? ` (${found.seconds.toFixed(1)} s)` : ''}${found.message ? `: ${found.message}` : ''}`),
    `fluxon: ${results.cases.length - failed} of ${results.cases.length} flows passed`,
    `fluxon: report and screenshots in ${results.folder}`,
  ];
}

/** One flow's result, from Maestro's JUnit report. */
export interface TestCase {
  readonly name: string;
  readonly ok: boolean;

  /** Why it failed, as Maestro said it: the step that couldn't be done. */
  readonly message?: string;
  readonly seconds?: number;

  /** Failed, then passed when run again in the same job (a retry): passed, but not to be trusted. */
  readonly flaky?: boolean;
}

/**
 * A run's results with its retry's folded in (2026-12-10): a flow that failed and then passed
 * on the retry is passed and flaky; one that failed both times keeps the retry's word on why.
 */
export function withRetry(first: readonly TestCase[], retry: readonly TestCase[]): TestCase[] {
  return first.map((found) => {
    const again = found.ok ? undefined : retry.find((other) => other.name === found.name);

    if (!again) {
      return found;
    }

    return again.ok ? { ...again, flaky: true } : { ...again, ...(again.message ?? found.message ? { message: again.message ?? found.message } : {}) };
  });
}

const Entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const unescape = (value: string): string =>
  value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) =>
    entity.startsWith('#x') ? String.fromCodePoint(parseInt(entity.slice(2), 16)) : entity.startsWith('#') ? String.fromCodePoint(Number(entity.slice(1))) : (Entities[entity] ?? whole),
  );

const attribute = (attrs: string, name: string): string | undefined => {
  const found = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];

  return found === undefined ? undefined : unescape(found);
};

/** One step of a flow as it ran, from Maestro's commands.json. */
export interface TestStep {
  /** As a flow would write it: `launchApp`, `tapOn: "Settings"`, `assertVisible: "Account"`. */
  readonly label: string;
  readonly status: 'passed' | 'failed' | 'skipped' | 'warned' | 'other';
  readonly ms?: number;

  /** When it started, in milliseconds since 1970 on the clock of the machine Maestro ran on: where it falls in the run's video. */
  readonly at?: number;

  /** How deep in nested flows (runFlow, repeat): 0 for the flow's own steps. */
  readonly depth: number;
  readonly error?: string;

  /** Maestro's longer word on a failure: what may have caused it. */
  readonly detail?: string;

  /** The screenshot Maestro took at this step, relative to the run's folder. */
  readonly screenshot?: string;

  /** The screenshot this step took (`takeScreenshot`), relative to the run's folder. */
  readonly taken?: string;
}

/** A screenshot a flow took: the name it gave it (`01-list`, `store/02-detail`), and where it is in the run's folder. */
export interface TakenShot {
  readonly name: string;
  readonly path: string;
}

/** One flow of a run: its result, from the JUnit report, and its steps and files, from its own folder. */
export interface FlowReport extends TestCase {
  readonly steps: readonly TestStep[];

  /** Its folder of Maestro's files, and the logs in it, relative to the run's folder. */
  readonly folder?: string;
  readonly maestroLog?: string;
  readonly deviceLog?: string;

  /** The screenshots it took, in the order it took them. */
  readonly screenshots: readonly TakenShot[];
}

/** A whole run, as the Tests tool lays it out. */
export interface RunReport {
  readonly device?: string;
  readonly startedAt?: string;
  readonly seconds?: number;
  readonly flows: readonly FlowReport[];
}

/** Commands Maestro runs for itself before a flow's own steps: not the author's, so not shown. */
const OwnCommands = new Set(['defineVariablesCommand', 'applyConfigurationCommand']);

/** Maestro's command names back into the words a flow is written in. */
const Spoken: Record<string, string> = {
  launchAppCommand: 'launchApp',
  tapOnElementCommand: 'tapOn',
  tapOnPointV2Command: 'tapOn',
  inputTextCommand: 'inputText',
  backPressCommand: 'back',
  scrollCommand: 'scroll',
  scrollUntilVisibleCommand: 'scrollUntilVisible',
  swipeCommand: 'swipe',
  eraseTextCommand: 'eraseText',
  hideKeyboardCommand: 'hideKeyboard',
  openLinkCommand: 'openLink',
  stopAppCommand: 'stopApp',
  clearStateCommand: 'clearState',
  takeScreenshotCommand: 'takeScreenshot',
  runFlowCommand: 'runFlow',
  repeatCommand: 'repeat',
  waitForAnimationToEndCommand: 'waitForAnimationToEnd',
};

/** The first of these a command holds, searched a few levels down: what it acts on. */
const Subjects = ['textRegex', 'text', 'idRegex', 'link', 'appId', 'sourceDescription', 'path'];

function subjectOf(value: unknown, depth = 0): string | undefined {
  if (!value || typeof value !== 'object' || depth > 4) {
    return undefined;
  }

  const record = value as Record<string, unknown>;

  for (const key of Subjects) {
    if (typeof record[key] === 'string' && record[key]) {
      return record[key] as string;
    }
  }

  for (const inner of Object.values(record)) {
    const found = subjectOf(inner, depth + 1);

    if (found) {
      return found;
    }
  }

  return undefined;
}

/** A command as a flow would write it. Assertions say what they assert; the rest, their verb and subject. */
export function stepLabel(command: Record<string, unknown>): string {
  const [key, body] = Object.entries(command)[0] ?? ['?', undefined];
  const condition = (body as { condition?: Record<string, unknown> } | undefined)?.condition;
  const verb =
    key === 'assertConditionCommand'
      ? condition?.['notVisible']
        ? 'assertNotVisible'
        : condition?.['visible']
          ? 'assertVisible'
          : 'assertTrue'
      : key === 'waitUntilCommand' || key === 'extendedWaitUntilCommand'
        ? 'extendedWaitUntil'
        : (Spoken[key] ?? key.replace(/Command$/, ''));
  const subject = subjectOf(body);

  return subject && !(verb === 'launchApp' || verb === 'stopApp' || verb === 'clearState') ? `${verb}: "${subject}"` : verb;
}

const StatusOf: Record<string, TestStep['status']> = { COMPLETED: 'passed', FAILED: 'failed', SKIPPED: 'skipped', WARNED: 'warned' };

interface CommandRecord {
  readonly command?: Record<string, unknown>;
  readonly metadata?: {
    readonly status?: string;
    readonly duration?: number;
    readonly timestamp?: number;
    readonly depth?: number;
    readonly error?: { readonly message?: string; readonly debugMessage?: string };
    readonly artifacts?: readonly { readonly type?: string; readonly path?: string }[];
  };
}

/** A flow's steps from its commands.json; `prefix` is its folder, relative to the run's. */
export function readSteps(records: readonly CommandRecord[], prefix: string): TestStep[] {
  return records.flatMap((record) => {
    const key = record.command ? Object.keys(record.command)[0] : undefined;

    if (!record.command || !key || OwnCommands.has(key)) {
      return [];
    }

    const meta = record.metadata ?? {};
    const shot = meta.artifacts?.find((artifact) => artifact.type === 'SCREENSHOT')?.path;
    const taken = meta.artifacts?.find((artifact) => artifact.type === 'TAKE_SCREENSHOT')?.path;

    return [
      {
        label: stepLabel(record.command),
        status: StatusOf[meta.status ?? ''] ?? 'other',
        depth: meta.depth ?? 0,
        ...(typeof meta.duration === 'number' ? { ms: meta.duration } : {}),
        ...(typeof meta.timestamp === 'number' ? { at: meta.timestamp } : {}),
        ...(meta.error?.message ? { error: meta.error.message } : {}),
        ...(meta.error?.debugMessage ? { detail: meta.error.debugMessage } : {}),
        ...(shot ? { screenshot: `${prefix}/${shot}` } : {}),
        ...(taken ? { taken: `${prefix}/${taken}` } : {}),
      },
    ];
  });
}

/** The screenshots a flow's steps took, each named as its flow named it. */
export function takenShots(steps: readonly TestStep[]): TakenShot[] {
  return steps.flatMap((step) => {
    if (!step.taken) {
      return [];
    }

    const name = step.taken.replace(/^.*?\/takeScreenshot\//, '').replace(/\.png$/i, '');

    return [{ name, path: step.taken }];
  });
}

/** Which flow a folder of Maestro's files is: the name its config gave it, else its file's. */
function flowOf(records: readonly CommandRecord[]): { readonly name?: string; readonly file?: string } {
  const config = records.find((record) => record.command?.['applyConfigurationCommand'])?.command?.['applyConfigurationCommand'] as { config?: { name?: unknown } } | undefined;
  const variables = records.find((record) => record.command?.['defineVariablesCommand'])?.command?.['defineVariablesCommand'] as { env?: { MAESTRO_FILENAME?: unknown } } | undefined;

  return {
    ...(typeof config?.config?.name === 'string' ? { name: config.config.name } : {}),
    ...(typeof variables?.env?.MAESTRO_FILENAME === 'string' ? { file: variables.env.MAESTRO_FILENAME } : {}),
  };
}

const subfolders = (folder: string): string[] => {
  try {
    return readdirSync(folder).filter((name) => statSync(join(folder, name)).isDirectory());
  } catch {
    return [];
  }
};

/**
 * A run's report (2026-12-03), from what Maestro left in its folder: report.xml for each
 * flow's result and the suite's device and time, then each flow's own folder
 * (`<stamp>/<flow name>/`, Maestro 2.x) for its steps, the screenshot of a failed step, and
 * its logs. A flow is matched to its folder by the name its config gives it, else its file's
 * name; a flow with no folder keeps its result and no steps. Paths in it are relative to the
 * run's folder, so nothing outside it is ever named.
 */
export function readRunReport(folder: string): RunReport | undefined {
  let xml: string;

  try {
    xml = readFileSync(join(folder, 'report.xml'), 'utf8');
  } catch {
    return undefined;
  }

  const suite = /<testsuite\b([^>]*)>/.exec(xml)?.[1] ?? '';
  const seconds = Number(attribute(suite, 'time'));
  const startedAt = attribute(suite, 'timestamp');
  const device = attribute(suite, 'device');
  const files = [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>)/g)].map((found) => attribute(found[1] ?? '', 'file'));
  const folders = subfolders(folder).flatMap((stamp) =>
    subfolders(join(folder, stamp)).flatMap((flow) => {
      try {
        const records = JSON.parse(readFileSync(join(folder, stamp, flow, 'commands.json'), 'utf8')) as CommandRecord[];

        return Array.isArray(records) ? [{ prefix: `${stamp}/${flow}`, records, ...flowOf(records) }] : [];
      } catch {
        return [];
      }
    }),
  );

  const flows = readJunit(xml).map((found, index): FlowReport => {
    const file = files[index]?.split(/[\\/]/).pop()?.replace(/\.ya?ml$/i, '');
    const own = folders.find((candidate) => candidate.name === found.name) ?? (file ? folders.find((candidate) => candidate.file === file) : undefined);

    if (!own) {
      return { ...found, steps: [], screenshots: [] };
    }

    const has = (path: string) => existsSync(join(folder, own.prefix, path));
    const steps = readSteps(own.records, own.prefix);

    return {
      ...found,
      steps,
      screenshots: takenShots(steps).filter((shot) => existsSync(join(folder, shot.path))),
      folder: own.prefix,
      ...(has('logs/maestro.log') ? { maestroLog: `${own.prefix}/logs/maestro.log` } : {}),
      ...(has('logs/device-logcat.txt') ? { deviceLog: `${own.prefix}/logs/device-logcat.txt` } : {}),
    };
  });

  return {
    ...(device ? { device } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(Number.isFinite(seconds) && attribute(suite, 'time') !== undefined ? { seconds } : {}),
    flows,
  };
}

/**
 * A device's name as a folder: Maestro's name for it (an emulator's AVD, a phone's model),
 * nothing a path could misread. A simulator's comes as `iPhone 17 Pro Max - iOS 26.5 -
 * <UDID>`, and only the model is kept, so the folder stays the same across iOS versions.
 */
export function deviceFolder(device: string | undefined): string {
  const model = (device ?? '').replace(/^(.+?) - (?:iOS|iPadOS|watchOS|tvOS|visionOS) [\d.]+ - [0-9A-Fa-f-]{36}$/, '$1');
  const name = model.replace(/[^A-Za-z0-9 ._-]+/g, '_').replace(/^[ .]+|[ .]+$/g, '');

  return name || 'device';
}

/**
 * Copies a run's screenshots into `destination`, under a folder named for the device
 * (`deviceFolder`), each as `<name>.png`: a second device's never replace the first's,
 * and a run again on the same device replaces its last. A name with folders in it keeps
 * them; one that would leave the destination is skipped. Returns the files written.
 */
export function saveScreenshots(runFolder: string, report: RunReport, destination: string): string[] {
  const into = join(destination, deviceFolder(report.device));
  const written: string[] = [];

  for (const shot of report.flows.flatMap((flow) => flow.screenshots)) {
    const from = inRun(runFolder, shot.path);
    const to = inRun(into, `${shot.name}.png`);

    if (!from || !to || !existsSync(from)) {
      continue;
    }

    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    written.push(to);
  }

  return written;
}

/** A path inside a run's folder, from the report, made whole; undefined when it would leave the folder. */
export function inRun(folder: string, relativePath: string): string | undefined {
  if (!relativePath || isAbsolute(relativePath) || /^[A-Za-z]:/.test(relativePath) || relativePath.split(/[\\/]/).includes('..')) {
    return undefined;
  }

  return join(folder, relativePath);
}

/**
 * The flows in a JUnit report, as Maestro writes it: a `testcase` per flow, failed when it
 * holds a `failure` or an `error`. Read with patterns rather than an XML parser, which
 * the CLI can't import; anything else in the file is ignored.
 */
export function readJunit(xml: string): TestCase[] {
  const cases: TestCase[] = [];

  for (const found of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = found[1] ?? '';
    const body = found[2] ?? '';
    const name = attribute(attrs, 'name') ?? attribute(attrs, 'id') ?? '?';
    const time = Number(attribute(attrs, 'time'));
    const failure = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    const message = failure ? (attribute(failure[2] ?? '', 'message') ?? unescape((failure[3] ?? '').trim())).split(/\r?\n/)[0]?.trim() : undefined;

    cases.push({ name, ok: !failure, ...(message ? { message } : {}), ...(Number.isFinite(time) && attribute(attrs, 'time') !== undefined ? { seconds: time } : {}) });
  }

  return cases;
}
