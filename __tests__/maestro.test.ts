import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runStep } from '../src/project/androidBuild.ts';
import { describeFlow, describeFlows, deviceFolder, flowsIn, inRun, MaestroEnv, maestroCommand, planTests, readJunit, readRunReport, runTestSteps, saveScreenshots, stepLabel, testLines, withRetry } from '../src/project/maestro.ts';
import { parseProject, type Project } from '../src/project/project.ts';

let dir: string;

function put(path: string, text = ''): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

beforeEach(() => {
  // A space in the folder, as a Windows home folder has: every path must arrive whole.
  dir = mkdtempSync(join(tmpdir(), 'fluxon maestro-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const yaml = (...lines: string[]) => `${lines.join('\n')}\n`;

function project(...appLines: string[]): Project {
  const read = parseProject(yaml('fluxon: 1', 'name: Ink', 'apps:', ...appLines), dir);

  expect(read.problems.filter((problem) => problem.severity === 'error')).toEqual([]);

  return read.project as Project;
}

const Phone = ['  phone:', '    framework: expo', '    root: client', '    android: { id: app.ink }', '    tests: .maestro'];

describe('an app’s tests in fluxon.yaml', () => {
  it('is a folder relative to the app’s root, kept relative to the project', () => {
    put('client/.maestro/login.yaml');

    expect(project(...Phone).apps[0]?.tests).toBe('client/.maestro');
  });

  it('refuses a folder outside the project, and warns about one that isn’t there', () => {
    const outside = parseProject(yaml('fluxon: 1', 'name: Ink', 'apps:', ...Phone.slice(0, 4), '    tests: ../elsewhere'), dir);
    const missing = parseProject(yaml('fluxon: 1', 'name: Ink', 'apps:', ...Phone), dir);

    expect(outside.problems.map((problem) => problem.code)).toContain('badPath');
    expect(missing.problems.map((problem) => [problem.code, problem.severity])).toContainEqual(['pathNotFound', 'warning']);
  });

  it('names where screenshots are saved, relative to the app’s root, which needn’t be there yet', () => {
    put('client/.maestro/login.yaml');

    const read = parseProject(yaml('fluxon: 1', 'name: Ink', 'apps:', ...Phone, '    screenshots: store-art/shots'), dir);
    const outside = parseProject(yaml('fluxon: 1', 'name: Ink', 'apps:', ...Phone, '    screenshots: ../elsewhere'), dir);

    expect(read.problems).toEqual([]);
    expect(read.project?.apps[0]?.screenshots).toBe('client/store-art/shots');
    expect(outside.problems.map((problem) => problem.code)).toContain('badPath');
  });
});

describe('the flows in a folder', () => {
  it('are its own .yaml files, as Maestro runs a folder: not config.yaml, not a subfolder’s', () => {
    put('client/.maestro/login.yaml');
    put('client/.maestro/map.yml');
    put('client/.maestro/config.yaml');
    put('client/.maestro/helpers/sign-in.yaml');
    put('client/.maestro/notes.md');

    expect(flowsIn(join(dir, 'client/.maestro'))).toEqual(['login.yaml', 'map.yml']);
    expect(flowsIn(join(dir, 'nowhere'))).toEqual([]);
  });
});

describe('what a flow says about itself', () => {
  const Flow = [
    '# Settings opens and lists the account',
    '# and the permissions.',
    '#',
    '# A note for whoever edits it, not shown as what it is for.',
    'appId: app.ink',
    'name: "Settings lists the account"',
    'tags: [smoke]',
    '---',
    '- launchApp',
    '- extendedWaitUntil:',
    '    visible: "Settings"',
    '    timeout: 30000',
    '- tapOn: "Settings"',
    '- assertVisible: "Account"',
  ].join('\n');

  it('takes its name, app, the first paragraph of its top comment, and a line per step', () => {
    expect(describeFlow('settings.yaml', Flow)).toEqual({
      file: 'settings.yaml',
      name: 'Settings lists the account',
      description: 'Settings opens and lists the account and the permissions.',
      appId: 'app.ink',
      tags: ['smoke'],
      steps: ['launchApp', 'extendedWaitUntil', 'tapOn: "Settings"', 'assertVisible: "Account"'],
      text: Flow,
    });
  });

  it('reads its tags as a list under the key too, and leaves out any a run could not name', () => {
    const listed = describeFlow('trip.yaml', ['appId: app.ink', 'tags:', '  - smoke', '  - "trips"', '  - not ok;', 'name: Trip', '---', '- launchApp'].join('\n'));

    expect(listed.tags).toEqual(['smoke', 'trips']);
    expect(listed.name).toBe('Trip');
  });

  it('is named by its file when it has no name, and is all steps when it has no ---', () => {
    expect(describeFlow('login.yml', '- launchApp\r\n- tapOn: Sign in\r\n')).toEqual({ file: 'login.yml', name: 'login', tags: [], steps: ['launchApp', 'tapOn: Sign in'], text: '- launchApp\r\n- tapOn: Sign in\r\n' });
  });

  it('reads every flow in a folder', () => {
    put('client/.maestro/a.yaml', 'appId: app.ink\n---\n- launchApp\n');
    put('client/.maestro/config.yaml', 'flows: ["*"]\n');

    expect(describeFlows(join(dir, 'client/.maestro')).map((flow) => [flow.file, flow.appId, flow.steps.length])).toEqual([['a.yaml', 'app.ink', 1]]);
  });
});

describe('planning a run', () => {
  it('runs the only app with tests on the device, every path quoted, with analytics never asked about', () => {
    put('client/.maestro/login.yaml');

    const plan = planTests(project(...Phone), dir, { serial: 'emulator-5554' }, { maestro: 'maestro', folder: join(dir, 'out') });

    if ('problem' in plan) {
      throw new Error(plan.problem);
    }

    expect(plan.app.key).toBe('phone');
    expect(plan.flows).toEqual(['login.yaml']);
    expect(plan.steps[0]!.args.slice(0, 3)).toEqual(['--device', 'emulator-5554', 'test']);
    expect(plan.steps[0]!.args[3]).toBe(`"${join(dir, 'client', '.maestro')}"`);
    expect(plan.steps[0]!.args).toContain('junit');
    expect(plan.steps[0]!.args).toContain(`"${join(dir, 'out', 'report.xml')}"`);
    expect(plan.steps[0]!.env).toEqual(MaestroEnv);
    expect(plan.command).toBe('maestro --device emulator-5554 test client/.maestro');
  });

  it('runs one flow when it is one of the folder’s', () => {
    put('client/.maestro/login.yaml');
    put('client/.maestro/map.yaml');

    const plan = planTests(project(...Phone), dir, { serial: 'emulator-5554', flow: 'map.yaml' }, { maestro: 'maestro', folder: join(dir, 'out') });

    expect('problem' in plan ? plan.problem : plan.flows).toEqual(['map.yaml']);
    expect('problem' in plan ? '' : plan.command).toBe('maestro --device emulator-5554 test client/.maestro/map.yaml');
  });

  it('runs several flows, in the folder’s order, and only those with a tag when asked', () => {
    put('client/.maestro/login.yaml');
    put('client/.maestro/map.yaml');
    put('client/.maestro/trip.yaml');

    const plan = planTests(project(...Phone), dir, { serial: 'emulator-5554', flows: ['trip.yaml', 'login.yaml'], tags: ['smoke'] }, { maestro: 'maestro', folder: join(dir, 'out') });

    if ('problem' in plan) {
      throw new Error(plan.problem);
    }

    expect(plan.flows).toEqual(['login.yaml', 'trip.yaml']);
    expect(plan.command).toBe('maestro --device emulator-5554 test client/.maestro/login.yaml client/.maestro/trip.yaml --include-tags=smoke');
    expect(plan.recording).toBeUndefined();
    expect(planTests(project(...Phone), dir, { serial: 'emulator-5554', tags: ['a;b'] }, { maestro: 'maestro' })).toEqual({ problem: 'testsBadTag', tag: 'a;b' });
    expect(planTests(project(...Phone), dir, { serial: 'emulator-5554', flows: ['nope.yaml'] }, { maestro: 'maestro' })).toEqual({ problem: 'testsBadFlow', flow: 'nope.yaml' });
  });

  it('records into the run’s own folder when asked, keeping it on a failure or always', () => {
    put('client/.maestro/login.yaml');

    const plan = planTests(project(...Phone), dir, { serial: 'emulator-5554', record: 'failed' }, { maestro: 'maestro', folder: join(dir, 'out') });

    expect('problem' in plan ? undefined : plan.recording).toEqual({ folder: join(dir, 'out', 'recording'), keep: 'failed' });
  });

  it('runs on an iOS simulator through the Mac: the flows go there, the run’s files come back whatever happens', () => {
    put('client/.maestro/login.yaml');
    put('client/.maestro/my flow.yaml');

    const both = project(...Phone.slice(0, 4), '    ios: { scheme: Ink, id: app.ink, team: ABCDE12345 }', '    tests: .maestro');
    const udid = 'ED45A48B-341E-43E3-ACBA-D263035E5DFB';
    const out = join(dir, 'tests', '2026-12-08T12-00-00-000-phone');
    const plan = planTests(both, dir, { serial: udid, platform: 'ios', flow: 'my flow.yaml' }, { maestro: 'maestro', folder: out, host: 'mac' });

    if ('problem' in plan) {
      throw new Error(plan.problem);
    }

    const remote = '/tmp/fluxon-tests/2026-12-08T12-00-00-000-phone';

    // Made first, so a recording written there before the copy back can't push the report down.
    expect(plan.prepare).toBe(out);
    expect(plan.steps.map((step) => [step.command, step.always === true])).toEqual([
      ['ssh', false],
      ['scp', false],
      ['ssh', false],
      ['scp', true],
      ['ssh', true],
    ]);
    expect(plan.steps[1]?.args.slice(-2)).toEqual([join(dir, 'client', '.maestro'), `mac:${remote}/flows`]);
    expect(plan.steps[2]?.args.at(-1)).toContain(`'--device' '${udid}' 'test' '${remote}/flows/my flow.yaml'`);
    expect(plan.steps[2]?.args.at(-1)).toContain('MAESTRO_CLI_NO_ANALYTICS=1');
    // A driver an earlier run left on this simulator is stopped first, and only on this one.
    expect(plan.steps[2]?.args.at(-1)).toContain(`pkill -f 'maestro-driver-ios-config.xctestrun -destination id=${udid}';`);
    expect(plan.steps[3]?.args.slice(-2)).toEqual([`mac:${remote}/out/*`, out]);
    expect(plan.steps[4]?.args.at(-1)).toBe(`rm -rf '${remote}'`);
  });

  it('makes Face ID and Touch ID succeed on the simulator only when the app asks, for as long as the run lasts', () => {
    put('client/.maestro/login.yaml');

    const udid = 'ED45A48B-341E-43E3-ACBA-D263035E5DFB';
    const app = (...extra: string[]) => project(...Phone.slice(0, 4), '    ios: { scheme: Ink, id: app.ink, team: ABCDE12345 }', '    tests: .maestro', ...extra);
    const line = (from: Project) => {
      const plan = planTests(from, dir, { serial: udid, platform: 'ios' }, { maestro: 'maestro', host: 'mac' });

      return 'problem' in plan ? '' : (plan.steps[2]?.args.at(-1) ?? '');
    };

    expect(line(app())).not.toContain('BiometricKit');
    expect(line(app('    biometrics: match'))).toContain(`xcrun simctl spawn '${udid}' notifyutil -p com.apple.BiometricKit_Sim.pearl.match`);
    expect(line(app('    biometrics: match'))).toContain('while kill -0 $S');
    expect(line(app('    biometrics: match')).indexOf('pkill')).toBeLessThan(line(app('    biometrics: match')).indexOf('BiometricKit'));

    const wrong = parseProject(yaml('fluxon: 1', 'name: Ink', 'apps:', ...Phone, '    biometrics: always'), dir);

    expect(wrong.problems.map((problem) => problem.code)).toContain('badBiometrics');
  });

  it('refuses a simulator for an app with no iOS side', () => {
    put('client/.maestro/login.yaml');

    expect(planTests(project(...Phone), dir, { serial: 'ED45A48B-341E-43E3-ACBA-D263035E5DFB', platform: 'ios' }, { maestro: 'maestro', host: 'mac' })).toEqual({ problem: 'testsNoIos', app: 'phone' });
  });

  it('after a failure runs only the steps that must, and keeps the first failure’s code', async () => {
    const ran: string[] = [];
    const step = (label: string, always?: boolean) => ({ label, command: label, args: [], cwd: dir, ...(always ? { always } : {}) });
    const codes: Record<string, number> = { maestro: 1, back: 2 };
    const code = await runTestSteps([step('upload'), step('maestro'), step('skipped'), step('back', true), step('clean', true)], async (found) => {
      ran.push(found.label);

      return codes[found.label] ?? 0;
    });

    expect(ran).toEqual(['upload', 'maestro', 'back', 'clean']);
    expect(code).toBe(1);
    expect(await runTestSteps([step('a'), step('b', true)], async () => 0, () => true)).toBe(0);
  });

  it('says what stands in the way, before anything runs', () => {
    put('client/.maestro/login.yaml');

    const phone = project(...Phone);
    const plan = (request: Parameters<typeof planTests>[2], from: Project = phone) => {
      const found = planTests(from, dir, request, { maestro: 'maestro', folder: join(dir, 'out') });

      return 'problem' in found ? found : 'planned';
    };

    expect(plan({ serial: 'emulator-5554; rm -rf ~' })).toEqual({ problem: 'testsBadDevice' });
    expect(plan({ serial: 'emulator-5554', app: 'watch' })).toEqual({ problem: 'testsUnknownApp', app: 'watch' });
    expect(plan({ serial: 'emulator-5554', flow: '../../secret.yaml' })).toEqual({ problem: 'testsBadFlow', flow: '../../secret.yaml' });
    expect(plan({ serial: 'emulator-5554', flow: 'login.yaml' })).toBe('planned');

    const untested = project(...Phone.slice(0, 4));

    expect(plan({ serial: 'emulator-5554' }, untested)).toEqual({ problem: 'testsNoApp' });
    expect(plan({ serial: 'emulator-5554', app: 'phone' }, untested)).toEqual({ problem: 'testsNone', app: 'phone' });

    rmSync(join(dir, 'client/.maestro/login.yaml'));
    expect(plan({ serial: 'emulator-5554' })).toEqual({ problem: 'testsNoFlows', folder: 'client/.maestro' });

    rmSync(join(dir, 'client/.maestro'), { recursive: true });
    expect(plan({ serial: 'emulator-5554' })).toEqual({ problem: 'testsMissing', folder: 'client/.maestro' });
  });
});

const Report = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="Test Suite" device="emulator-5554" tests="3" failures="2" time="21.5">
    <testcase id="login" name="login" classname="login" time="5.2" status="SUCCESS"/>
    <testcase id="map" name="map" classname="map" time="12.0" status="ERROR">
      <failure message="Element not found: Text matching regex: Your loop &amp; places">Maestro could not find it
at line 4</failure>
    </testcase>
    <testcase id="places" name="places" classname="places" status="ERROR"><error>Assertion is false: &quot;Home&quot; is visible
more</error></testcase>
  </testsuite>
</testsuites>`;

describe("reading Maestro's report", () => {
  it('gives each flow, failed when it holds a failure or an error, with the first line of why', () => {
    expect(readJunit(Report)).toEqual([
      { name: 'login', ok: true, seconds: 5.2 },
      { name: 'map', ok: false, message: 'Element not found: Text matching regex: Your loop & places', seconds: 12 },
      { name: 'places', ok: false, message: 'Assertion is false: "Home" is visible' },
    ]);
    expect(readJunit('not a report')).toEqual([]);
  });

  it('folds a retry in: passed the second time is passed and flaky, failed twice keeps the retry’s reason', () => {
    const first = [
      { name: 'a', ok: true, seconds: 1 },
      { name: 'b', ok: false, message: 'first' },
      { name: 'c', ok: false, message: 'first' },
    ];
    const retry = [
      { name: 'b', ok: true, seconds: 2 },
      { name: 'c', ok: false, message: 'second' },
    ];

    expect(withRetry(first, retry)).toEqual([
      { name: 'a', ok: true, seconds: 1 },
      { name: 'b', ok: true, seconds: 2, flaky: true },
      { name: 'c', ok: false, message: 'second' },
    ]);
    expect(testLines({ folder: 'x', cases: [{ name: 'b', ok: true, flaky: true }] })[0]).toBe('fluxon: passed on retry b');
  });

  it('ends the log with each flow, the count and where the screenshots are', () => {
    expect(testLines({ folder: 'C:\\out', cases: readJunit(Report) })).toEqual([
      'fluxon: passed login (5.2 s)',
      'fluxon: FAILED map (12.0 s): Element not found: Text matching regex: Your loop & places',
      'fluxon: FAILED places: Assertion is false: "Home" is visible',
      'fluxon: 1 of 3 flows passed',
      'fluxon: report and screenshots in C:\\out',
    ]);
  });
});

describe("a run's report", () => {
  // As Maestro 2.13 wrote a real run (2026-12-03): report.xml, then <stamp>/<flow name>/.
  const command = (body: Record<string, unknown>, metadata: Record<string, unknown>) => ({ command: body, metadata: { sequenceNumber: 0, depth: 0, ...metadata } });
  const Commands = [
    command({ defineVariablesCommand: { env: { MAESTRO_FILENAME: 'zz-fail' } } }, { status: 'COMPLETED', duration: 3 }),
    command({ applyConfigurationCommand: { config: { appId: 'app.ink', name: 'A deliberate failure' } } }, { status: 'COMPLETED', duration: 0 }),
    command({ launchAppCommand: { appId: 'app.ink' } }, { status: 'COMPLETED', duration: 2867, timestamp: 1764750078000 }),
    command({ tapOnElementCommand: { selector: { textRegex: 'Settings' } } }, { status: 'COMPLETED', duration: 410 }),
    command(
      { assertConditionCommand: { condition: { visible: { textRegex: 'Nothing called this' } } } },
      {
        status: 'FAILED',
        duration: 18467,
        error: { message: 'Assertion is false: "Nothing called this" is visible', debugMessage: 'Possible causes:\n- the selector' },
        artifacts: [{ type: 'SCREENSHOT', path: 'screenshots/step-004-assertCondition.png' }],
      },
    ),
  ];
  const Xml = `<testsuites><testsuite name="Test Suite" device="Pixel_10_Pro" tests="1" failures="1" time="23.8" timestamp="2026-12-03T08:21:18">
<testcase id="A deliberate failure" name="A deliberate failure" file=".maestro\\zz-fail.yaml" time="23.8" status="ERROR"><failure>Assertion is false: "Nothing called this" is visible</failure></testcase>
</testsuite></testsuites>`;

  it('lays out each flow: its steps as a flow writes them, a failure’s error, explanation and screenshot, and its logs', () => {
    put('run/report.xml', Xml);
    put('run/2026-12-03_082118/A deliberate failure/commands.json', JSON.stringify(Commands));
    put('run/2026-12-03_082118/A deliberate failure/logs/maestro.log', 'log');

    const report = readRunReport(join(dir, 'run'));
    const prefix = '2026-12-03_082118/A deliberate failure';

    expect(report).toEqual({
      device: 'Pixel_10_Pro',
      startedAt: '2026-12-03T08:21:18',
      seconds: 23.8,
      flows: [
        {
          name: 'A deliberate failure',
          ok: false,
          message: 'Assertion is false: "Nothing called this" is visible',
          seconds: 23.8,
          folder: prefix,
          maestroLog: `${prefix}/logs/maestro.log`,
          screenshots: [],
          steps: [
            { label: 'launchApp', status: 'passed', depth: 0, ms: 2867, at: 1764750078000 },
            { label: 'tapOn: "Settings"', status: 'passed', depth: 0, ms: 410 },
            {
              label: 'assertVisible: "Nothing called this"',
              status: 'failed',
              depth: 0,
              ms: 18467,
              error: 'Assertion is false: "Nothing called this" is visible',
              detail: 'Possible causes:\n- the selector',
              screenshot: `${prefix}/screenshots/step-004-assertCondition.png`,
            },
          ],
        },
      ],
    });
  });

  it('finds a flow’s folder by its file when its name differs, and keeps a flow with none', () => {
    put('run/report.xml', Xml.replace(/A deliberate failure/g, 'Renamed since'));
    put('run/2026-12-03_082118/A deliberate failure/commands.json', JSON.stringify(Commands));

    expect(readRunReport(join(dir, 'run'))?.flows[0]?.steps).toHaveLength(3);

    rmSync(join(dir, 'run/2026-12-03_082118'), { recursive: true });
    expect(readRunReport(join(dir, 'run'))?.flows[0]?.steps).toEqual([]);
    expect(readRunReport(join(dir, 'nowhere'))).toBeUndefined();
  });

  // As Maestro 2.13 laid out takeScreenshot (2026-12-08): <flow>/takeScreenshot/<name>.png, a TAKE_SCREENSHOT artifact.
  const Taking = [
    command({ applyConfigurationCommand: { config: { appId: 'app.ink', name: 'Store screenshots' } } }, { status: 'COMPLETED', duration: 0 }),
    command({ launchAppCommand: { appId: 'app.ink' } }, { status: 'COMPLETED', duration: 2000 }),
    command({ takeScreenshotCommand: { path: '01-list', optional: false } }, { status: 'COMPLETED', duration: 500, artifacts: [{ type: 'TAKE_SCREENSHOT', path: 'takeScreenshot/01-list.png' }] }),
    command({ takeScreenshotCommand: { path: 'store/02-detail', optional: false } }, { status: 'COMPLETED', duration: 400, artifacts: [{ type: 'TAKE_SCREENSHOT', path: 'takeScreenshot/store/02-detail.png' }] }),
    command({ takeScreenshotCommand: { path: 'gone', optional: false } }, { status: 'COMPLETED', duration: 400, artifacts: [{ type: 'TAKE_SCREENSHOT', path: 'takeScreenshot/gone.png' }] }),
  ];
  const TakingXml = `<testsuites><testsuite name="Test Suite" device="Pixel_10_Pro" tests="1" failures="0" time="5" timestamp="2026-12-08T07:41:03">
<testcase id="Store screenshots" name="Store screenshots" file=".maestro\store.yaml" time="5" status="SUCCESS"/>
</testsuite></testsuites>`;
  const flowFolder = 'run/2026-12-08_074103/Store screenshots';

  function takenRun(): void {
    put('run/report.xml', TakingXml);
    put(`${flowFolder}/commands.json`, JSON.stringify(Taking));
    put(`${flowFolder}/takeScreenshot/01-list.png`, 'list');
    put(`${flowFolder}/takeScreenshot/store/02-detail.png`, 'detail');
  }

  it('lists the screenshots a flow took, by the names it gave them, leaving out one that isn’t there', () => {
    takenRun();

    const flow = readRunReport(join(dir, 'run'))?.flows[0];
    const prefix = '2026-12-08_074103/Store screenshots';

    expect(flow?.steps.map((step) => step.label)).toEqual(['launchApp', 'takeScreenshot: "01-list"', 'takeScreenshot: "store/02-detail"', 'takeScreenshot: "gone"']);
    expect(flow?.steps[1]?.taken).toBe(`${prefix}/takeScreenshot/01-list.png`);
    expect(flow?.screenshots).toEqual([
      { name: '01-list', path: `${prefix}/takeScreenshot/01-list.png` },
      { name: 'store/02-detail', path: `${prefix}/takeScreenshot/store/02-detail.png` },
    ]);
  });

  it('saves them in a folder for the device, keeping a name’s folders, and replaces the last run’s', () => {
    takenRun();

    const run = join(dir, 'run');
    const report = readRunReport(run);

    expect(report).toBeDefined();

    put('saved/Pixel_10_Pro/01-list.png', 'old');

    const written = saveScreenshots(run, report!, join(dir, 'saved'));

    expect(written).toEqual([join(dir, 'saved', 'Pixel_10_Pro', '01-list.png'), join(dir, 'saved', 'Pixel_10_Pro', 'store', '02-detail.png')]);
    expect(readFileSync(written[0]!, 'utf8')).toBe('list');
    expect(readFileSync(written[1]!, 'utf8')).toBe('detail');
  });

  it('never writes outside the folder it was given', () => {
    takenRun();

    const run = join(dir, 'run');
    const report = readRunReport(run)!;
    const sneaky = { ...report, flows: report.flows.map((flow) => ({ ...flow, screenshots: [{ name: '../../escaped', path: flow.screenshots[0]!.path }] })) };

    expect(saveScreenshots(run, sneaky, join(dir, 'saved'))).toEqual([]);
    expect(existsSync(join(dir, 'escaped.png'))).toBe(false);
  });

  it('makes a folder name of any device name', () => {
    expect(deviceFolder('Pixel_10_Pro')).toBe('Pixel_10_Pro');
    expect(deviceFolder('192.168.1.20:5555')).toBe('192.168.1.20_5555');
    expect(deviceFolder('../..')).toBe('_');
    expect(deviceFolder(undefined)).toBe('device');
    expect(deviceFolder('iPhone 17 Pro Max - iOS 26.5 - ED45A48B-341E-43E3-ACBA-D263035E5DFB')).toBe('iPhone 17 Pro Max');
    expect(deviceFolder('iPad Pro 13-inch (M5) - iPadOS 26.5 - 511DA801-6876-4662-B16A-37AD052C02FC')).toBe('iPad Pro 13-inch _M5_');
  });

  it('words a command as a flow would write it', () => {
    expect(stepLabel({ assertConditionCommand: { condition: { notVisible: { textRegex: 'Error' } } } })).toBe('assertNotVisible: "Error"');
    expect(stepLabel({ inputTextCommand: { text: 'dana@orbit.test' } })).toBe('inputText: "dana@orbit.test"');
    expect(stepLabel({ extendedWaitUntilCommand: { visible: { textRegex: 'Map' } } })).toBe('extendedWaitUntil: "Map"');
    expect(stepLabel({ backPressCommand: {} })).toBe('back');
  });

  it('names only files inside the run’s folder', () => {
    expect(inRun(join(dir, 'run'), 'a/b.png')).toBe(join(dir, 'run', 'a', 'b.png'));
    expect(inRun(join(dir, 'run'), '../secret.txt')).toBeUndefined();
    expect(inRun(join(dir, 'run'), 'C:\\Windows\\win.ini')).toBeUndefined();
    expect(inRun(join(dir, 'run'), '/etc/passwd')).toBeUndefined();
  });
});

describe('finding Maestro', () => {
  it('prefers its installer’s folder, then the PATH', () => {
    const exe = process.platform === 'win32' ? 'maestro.bat' : 'maestro';

    expect(maestroCommand({}, dir, process.platform)).toBe('maestro');
    put(`.maestro/bin/${exe}`);
    expect(maestroCommand({}, dir, process.platform)).toBe(join(dir, '.maestro', 'bin', exe));
  });
});

describe('a run, for real', () => {
  it('hands Maestro the device, the flows and the report path whole, through a shell, and reads what it wrote', async () => {
    put('client/.maestro/login.yaml');

    // A stand-in for Maestro: it writes a report naming the device and flows it was given.
    put(
      'bin/fake.cjs',
      [
        "const fs = require('fs');",
        'const args = process.argv.slice(2);',
        "const at = (flag) => args[args.indexOf(flag) + 1];",
        "fs.writeFileSync(at('--output'), `<testsuites><testsuite><testcase name=\"${at('--device')}|${require('path').basename(args[args.indexOf('test') + 1])}|${process.env.MAESTRO_CLI_NO_ANALYTICS}\" time=\"1\"/></testsuite></testsuites>`);",
        "console.log('Running on ' + at('--device'));",
      ].join('\n'),
    );

    const maestro = process.platform === 'win32' ? join(dir, 'bin', 'maestro.bat') : join(dir, 'bin', 'maestro');

    if (process.platform === 'win32') {
      put('bin/maestro.bat', '@node "%~dp0fake.cjs" %*\r\n');
    } else {
      put('bin/maestro', '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n');
      chmodSync(maestro, 0o755);
    }

    const out = join(dir, 'test results');
    const plan = planTests(project(...Phone), dir, { serial: 'emulator-5554' }, { maestro, folder: out });

    if ('problem' in plan) {
      throw new Error(plan.problem);
    }

    mkdirSync(out, { recursive: true });

    const lines: string[] = [];
    const code = await runStep(plan.steps[0]!, (line) => lines.push(line));

    expect(code).toBe(0);
    expect(lines).toContain('Running on emulator-5554');
    expect(readJunit(readFileSync(plan.report, 'utf8'))).toEqual([{ name: 'emulator-5554|.maestro|1', ok: true, seconds: 1 }]);
  });
});
