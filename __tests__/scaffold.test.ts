import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import createText from '../locales/en-US/create.json';
import projectText from '../locales/en-US/project.json';
import { newArgs } from '../src/modules/settings/newCli.ts';
import { createProject, plain } from '../src/project/createProject.ts';
import { CreateSteps, failureText, problemText } from '../src/project/createWords.ts';
import { detectApps, initText } from '../src/project/detect.ts';
import { parseProject } from '../src/project/project.ts';
import {
  checkRequest,
  copyTemplate,
  folderNameOf,
  generatorStep,
  githubArgs,
  type NewProjectRequest,
  type RequestProblem,
  ScaffoldKinds,
  suggestedId,
  templatesFolder,
  templateTokens,
  typeNameOf,
  withAndroidAppName,
  withExpoIds,
  withFlutterGradleId,
  withFlutterLabel,
  withFlutterXcodeId,
  withJsonFields,
  withLockName,
  withPlistDisplayName,
} from '../src/project/scaffold.ts';
import { createT } from '../src/shared/i18n.ts';

const t = createT(createText);
const tp = createT(projectText);

let scratch = '';

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'fluxon-scaffold-'));
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const request = (overrides: Partial<NewProjectRequest> = {}): NewProjectRequest => ({
  kind: 'android',
  displayName: 'Field Notes',
  name: 'field-notes',
  id: 'com.example.fieldnotes',
  parent: scratch,
  ...overrides,
});

const codes = (raw: unknown, exists: (path: string) => boolean = (path) => path === scratch): string[] => {
  const checked = checkRequest(raw, exists);

  return 'problems' in checked ? checked.problems.map((problem) => problem.code) : [];
};

/** Every file under a folder, relative, with forward slashes. */
function filesIn(dir: string, at = ''): string[] {
  return readdirSync(join(dir, at)).flatMap((name) => {
    const relative = at ? `${at}/${name}` : name;

    return statSync(join(dir, relative)).isDirectory() ? filesIn(dir, relative) : [relative];
  });
}

describe('a new project request', () => {
  it('takes a complete one', () => {
    expect(codes(request())).toEqual([]);
    expect(codes({ ...request(), github: { owner: 'octo-org', account: 'octocat', visibility: 'public' } })).toEqual([]);
  });

  it('names every field that is wrong, not only the first', () => {
    expect(codes({ kind: 'cordova', displayName: '', name: 'Field Notes', id: 'fieldnotes', parent: 'relative' })).toEqual(['kind', 'displayName', 'name', 'id', 'parent']);
  });

  it('refuses an id Kotlin or Java reserves, and a part that starts with a digit', () => {
    const checked = checkRequest(request({ id: 'com.example.object' }), (path) => path === scratch);

    expect('problems' in checked && checked.problems).toEqual([{ code: 'idKeyword', word: 'object' }]);
    expect(codes(request({ id: 'com.1example.app' }))).toEqual(['id']);
    expect(codes(request({ id: 'com.example.field_notes' }))).toEqual(['id']);
  });

  it('never makes a project in a folder that is there', () => {
    expect(codes(request(), () => true)).toEqual(['exists']);
  });

  it("refuses a name Flutter can't take", () => {
    expect(codes(request({ kind: 'flutter', name: 'test' }))).toEqual(['flutterName']);
    expect(codes(request({ kind: 'android', name: 'test' }))).toEqual([]);
  });

  it('checks the GitHub owner and account', () => {
    expect(codes({ ...request(), github: { owner: 'not a name', account: '', visibility: 'private' } })).toEqual(['owner', 'account']);
  });

  it('words every problem', () => {
    const problems: readonly RequestProblem[] = [
      ...(['kind', 'displayName', 'name', 'id', 'parent', 'owner', 'account'] as const).map((code) => ({ code })),
      { code: 'idKeyword', word: 'in' },
      { code: 'exists', folder: 'D:\\x' },
      { code: 'flutterName', name: 'test' },
    ];

    for (const problem of problems) {
      expect(problemText(t, problem)).not.toContain('{{');
    }
  });
});

describe('names', () => {
  it('suggests a folder, a type name and an id from the app name', () => {
    expect(folderNameOf('Field Notes')).toBe('field-notes');
    expect(folderNameOf("Bob's Café 2")).toBe('bob-s-cafe-2');
    expect(folderNameOf('2048 Puzzle')).toBe('puzzle');
    expect(typeNameOf('Field Notes')).toBe('FieldNotes');
    expect(typeNameOf("bob's café")).toBe('BobSCafe');
    expect(typeNameOf('2048')).toBe('App2048');
    expect(suggestedId('field-notes')).toBe('com.example.fieldnotes');
  });

  it('cleans a spinner and colours out of a line', () => {
    expect(plain('- Locating\r\\ Locating\r✔ Downloaded')).toBe('✔ Downloaded');
    expect(plain('\u001b[32m✔ Done\u001b[39m')).toBe('✔ Done');
  });
});

describe('generators', () => {
  it('runs each framework’s own, in the parent folder, through a shell', () => {
    expect(generatorStep(request({ kind: 'expo' }))).toMatchObject({ command: 'npx', args: ['--yes', 'create-expo-app@latest', 'field-notes', '--template', 'blank-typescript', '--yes'], cwd: scratch, shell: true });
    expect(generatorStep(request({ kind: 'react-native' }))?.args).toEqual([
      '--yes', '@react-native-community/cli@latest', 'init', 'FieldNotes', '--directory', 'field-notes', '--package-name', 'com.example.fieldnotes', '--skip-git-init', '--install-pods', 'false',
    ]);
    // A space quoted for the shell; the org is the id without its last part.
    expect(generatorStep(request({ kind: 'flutter' }))?.args).toEqual([
      'create', '--org', 'com.example', '--project-name', 'field_notes', '--platforms', 'android,ios', '--description', '"Field Notes"', 'field-notes',
    ]);
    expect(generatorStep(request({ kind: 'android' }))).toBeUndefined();
    expect(generatorStep(request({ kind: 'ios' }))).toBeUndefined();
  });

  it("creates the GitHub repository from the new folder and pushes", () => {
    expect(githubArgs({ ...request(), github: { owner: 'octocat', account: 'octocat', visibility: 'private' } }, 'D:\\x\\field-notes')).toEqual([
      'repo', 'create', 'octocat/field-notes', '--private', '--source', 'D:\\x\\field-notes', '--remote', 'origin', '--push', '--description', 'Field Notes',
    ]);
  });
});

describe('the templates', () => {
  for (const kind of ['android', 'ios'] as const) {
    it(`fill every name in ${kind}'s, and fluxon.yaml reads the app it makes`, () => {
      const target = join(scratch, `template-${kind}`);
      const asked = request({ kind, displayName: "Bob's Notes" });

      copyTemplate(join(templatesFolder(), kind), target, templateTokens(asked));

      const files = filesIn(target);

      expect(files).toContain('.gitignore');

      for (const file of files) {
        expect(file).not.toMatch(/__[A-Z_]+__/);

        if (!file.endsWith('.jar')) {
          expect(readFileSync(join(target, file), 'utf8'), file).not.toMatch(/__[A-Z_]+__/);
        }
      }

      const apps = detectApps(target);

      expect(apps).toHaveLength(1);
      expect(apps[0]?.framework).toBe(kind);

      if (kind === 'android') {
        expect(apps[0]?.android?.id).toBe('com.example.fieldnotes');
        expect(files).toContain('app/src/main/java/com/example/fieldnotes/MainActivity.kt');
        expect(readFileSync(join(target, 'app/src/main/res/values/strings.xml'), 'utf8')).toContain("Bob\\'s Notes");
        expect(readFileSync(join(target, 'gradle/wrapper/gradle-wrapper.jar'))).toEqual(readFileSync(join(templatesFolder(), 'android/gradle/wrapper/gradle-wrapper.jar')));
      } else {
        expect(apps[0]?.ios).toMatchObject({ scheme: 'BobSNotes', id: 'com.example.fieldnotes' });
        expect(files).toContain('BobSNotes.xcodeproj/xcshareddata/xcschemes/BobSNotes.xcscheme');
        expect(readFileSync(join(target, 'BobSNotes.xcodeproj/project.pbxproj'), 'utf8')).toContain('INFOPLIST_KEY_CFBundleDisplayName = "Bob\'s Notes";');
      }

      const read = parseProject(initText('field-notes', apps, tp), target);

      expect(read.problems.filter((problem) => problem.severity === 'error')).toEqual([]);
    });
  }

  it('never copies into a folder that is there', () => {
    expect(() => copyTemplate(join(templatesFolder(), 'android'), scratch, templateTokens(request()))).toThrow();
  });

  it('are packaged with the app', () => {
    expect(readFileSync(join(__dirname, '..', 'electron-builder.yml'), 'utf8')).toMatch(/- from: templates\s+to: templates/);
  });
});

describe("a generator's names and ids", () => {
  it('sets an Expo app’s names and ids, keeping what else it holds', () => {
    const json = JSON.parse(withExpoIds(JSON.stringify({ expo: { name: 'field-notes', android: { adaptiveIcon: {} } } }), request()));

    expect(json.expo).toEqual({ name: 'Field Notes', slug: 'field-notes', android: { adaptiveIcon: {}, package: 'com.example.fieldnotes' }, ios: { bundleIdentifier: 'com.example.fieldnotes' } });
  });

  it("sets Flutter's ids on Android and iOS, its tests' too", () => {
    expect(withFlutterGradleId('        applicationId = "com.example.field_notes"\n', 'com.acme.notes')).toBe('        applicationId = "com.acme.notes"\n');
    expect(withFlutterGradleId("        applicationId 'com.example.field_notes'\n", 'com.acme.notes')).toBe("        applicationId 'com.acme.notes'\n");

    const pbxproj = 'PRODUCT_BUNDLE_IDENTIFIER = com.example.fieldNotes;\nPRODUCT_BUNDLE_IDENTIFIER = com.example.fieldNotes.RunnerTests;\n';

    expect(withFlutterXcodeId(pbxproj, 'com.acme.notes')).toBe('PRODUCT_BUNDLE_IDENTIFIER = com.acme.notes;\nPRODUCT_BUNDLE_IDENTIFIER = com.acme.notes.RunnerTests;\n');
  });

  it('sets the name under the icon', () => {
    expect(withFlutterLabel('<application\n        android:label="field_notes"\n        android:name="${applicationName}">', 'Field & Notes')).toContain('android:label="Field &amp; Notes"');
    expect(withPlistDisplayName('<key>CFBundleDisplayName</key>\n\t<string>Field Notes</string>', "Bob's")).toContain("<string>Bob's</string>");
    expect(withAndroidAppName('<resources>\n    <string name="app_name">FieldNotes</string>\n</resources>', "Bob's")).toContain('<string name="app_name">Bob\\\'s</string>');
  });

  it("names a React Native app's package and lock after the folder", () => {
    expect(JSON.parse(withJsonFields('{"name":"com.example.x","version":"0.0.1"}', { name: 'field-notes' }))).toEqual({ name: 'field-notes', version: '0.0.1' });
    expect(JSON.parse(withLockName('{"name":"com.example.x","packages":{"":{"name":"com.example.x","version":"0.0.1"}}}', 'field-notes'))).toEqual({
      name: 'field-notes',
      packages: { '': { name: 'field-notes', version: '0.0.1' } },
    });
  });
});

describe('making one', () => {
  it('makes a native Android app with its fluxon.yaml, in one commit on main, with the wrapper executable', async () => {
    Object.assign(process.env, { GIT_AUTHOR_NAME: 'Fluxon Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Fluxon Test', GIT_COMMITTER_EMAIL: 'test@example.com' });

    const steps: string[] = [];
    const result = await createProject(request({ name: 'made-here' }), { project: tp, create: t }, (event) => {
      if (event.type === 'step') {
        steps.push(event.step);
      }
    });
    const folder = join(scratch, 'made-here');

    expect(result).toEqual({ ok: true, folder });
    expect(steps).toEqual(['tools', 'generate', 'ids', 'projectFile', 'git']);
    expect(readFileSync(join(folder, 'fluxon.yaml'), 'utf8')).toContain('framework: android');
    expect(existsSync(join(folder, '.gitattributes'))).toBe(true);

    const { execFileSync } = await import('node:child_process');
    const git = (...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim();

    expect(git('branch', '--show-current')).toBe('main');
    expect(git('log', '--format=%s')).toBe('Create Field Notes with Fluxon');
    expect(git('status', '--porcelain')).toBe('');
    expect(git('ls-files', '-s', 'gradlew')).toMatch(/^100755 /);
  }, 60_000);

  it('answers a bad request with its problems, and makes nothing', async () => {
    const result = await createProject({ ...request(), name: 'Bad Name' }, { project: tp, create: t }, () => undefined);

    expect(result).toEqual({ ok: false, problems: [{ code: 'name' }] });
  });

  it('words every step and every way it stops', () => {
    for (const step of CreateSteps) {
      expect(t(`steps.${step}`).length).toBeGreaterThan(0);
    }

    for (const failure of [
      { code: 'missingTool', tool: 'flutter', kind: 'flutter' },
      { code: 'generator', tool: 'flutter create', exitCode: 1, folder: 'x' },
      { code: 'notFound', folder: 'x' },
      { code: 'projectFile', problem: 'x' },
      { code: 'git', exitCode: 128, folder: 'x' },
      { code: 'noToken', account: 'octocat' },
      { code: 'github', repo: 'a/b', exitCode: 1, folder: 'x' },
      { code: 'other', message: 'x' },
    ] as const) {
      expect(failureText(t, failure)).not.toContain('{{');
    }

    for (const kind of ScaffoldKinds) {
      expect(t(`kinds.${kind}.label`).length).toBeGreaterThan(0);
    }
  });
});

describe('fluxon new', () => {
  it('reads the kind, the name and options in any order', () => {
    expect(newArgs(['flutter', 'Field Notes', '--public', '--github', 'octo-org', '--id', 'com.acme.notes', '--in', 'D:\\apps'])).toEqual({
      kind: 'flutter',
      displayName: 'Field Notes',
      visibility: 'public',
      owner: 'octo-org',
      id: 'com.acme.notes',
      parent: 'D:\\apps',
    });
    expect(newArgs(['cordova', 'X'])).toBeUndefined();
    expect(newArgs(['expo'])).toBeUndefined();
    expect(newArgs(['expo', 'X', '--account', 'octocat'])).toBeUndefined();
    expect(newArgs(['expo', 'X', '--id'])).toBeUndefined();
  });
});
