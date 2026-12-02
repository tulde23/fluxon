/**
 * Makes a new project (2026-12-02), the same for the window and `fluxon new`: the app
 * (scaffold.ts), its names and ids, its fluxon.yaml as `fluxon init` writes one, a git
 * repository with everything in a first commit, and, when asked, its GitHub repository
 * with that commit pushed.
 *
 * Runs on this computer, in a folder that isn't there yet. **Nothing is ever deleted**: a
 * step that fails leaves what was made where it is and says where, since a half-made app
 * may be worth keeping and deleting a folder is never a side effect.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

import type CreateText from '../../locales/en-US/create.json';
import type ProjectText from '../../locales/en-US/project.json';
import { run, text } from '../engine/exec.ts';
import { tokenFor } from '../engine/gh.ts';
import type { Translate } from '../shared/i18n.ts';
import { runStep } from './androidBuild.ts';
import type { CreateEvent, CreateFailure, CreateResult } from './createWords.ts';
import { detectApps, initText } from './detect.ts';
import { parseProject, ProjectFileName } from './project.ts';
import {
  checkRequest,
  copyTemplate,
  generatorStep,
  githubArgs,
  isTemplateKind,
  type NewProjectRequest,
  templatesFolder,
  templateTokens,
  ToolOf,
  typeNameOf,
  withExpoIds,
  withAndroidAppName,
  withJsonFields,
  withLockName,
  withPlistDisplayName,
  withFlutterGradleId,
  withFlutterLabel,
  withFlutterXcodeId,
} from './scaffold.ts';

const windows = process.platform === 'win32';

const GitAttributes = ['* text=auto eol=lf', '*.bat text eol=crlf', '*.cmd text eol=crlf', '*.jar binary', '*.png binary', '*.jpg binary', ''].join('\n');

// No parameter properties: the CLI runs this file under Node's type stripping.
/** A line of a generator's output as a person would last have seen it. */
export const plain = (value: string): string =>
  (value.split('\r').filter((part) => part.trim() !== '').pop() ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

class Stop extends Error {
  readonly failure: CreateFailure;

  constructor(failure: CreateFailure) {
    super(failure.code);
    this.failure = failure;
  }
}

/** A file's text changed by `change`, if the file is there; a generator's layout can move. */
function edit(file: string, change: (text: string) => string): void {
  if (existsSync(file)) {
    writeFileSync(file, change(readFileSync(file, 'utf8')), 'utf8');
  }
}

/** The app's own names and ids, where its generator didn't take them. */
function setIds(request: NewProjectRequest, folder: string): void {
  if (request.kind === 'expo') {
    edit(join(folder, 'app.json'), (appJson) => withExpoIds(appJson, request));
  } else if (request.kind === 'flutter') {
    for (const gradle of ['build.gradle.kts', 'build.gradle']) {
      edit(join(folder, 'android', 'app', gradle), (text) => withFlutterGradleId(text, request.id));
    }

    edit(join(folder, 'ios', 'Runner.xcodeproj', 'project.pbxproj'), (text) => withFlutterXcodeId(text, request.id));
    edit(join(folder, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), (text) => withFlutterLabel(text, request.displayName));
    edit(join(folder, 'ios', 'Runner', 'Info.plist'), (text) => withPlistDisplayName(text, request.displayName));
  } else if (request.kind === 'react-native') {
    edit(join(folder, 'package.json'), (text) => withJsonFields(text, { name: request.name }));
    edit(join(folder, 'package-lock.json'), (text) => withLockName(text, request.name));
    edit(join(folder, 'app.json'), (text) => withJsonFields(text, { displayName: request.displayName }));
    edit(join(folder, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml'), (text) => withAndroidAppName(text, request.displayName));
    edit(join(folder, 'ios', typeNameOf(request.displayName), 'Info.plist'), (text) => withPlistDisplayName(text, request.displayName));
  }
}

export interface CreateWords {
  readonly project: Translate<typeof ProjectText>;
  readonly create: Translate<typeof CreateText>;
}

export async function createProject(raw: unknown, words: CreateWords, say: (event: CreateEvent) => void): Promise<CreateResult> {
  const checked = checkRequest(raw);

  if ('problems' in checked) {
    return { ok: false, problems: checked.problems };
  }

  const request = checked.request;
  const folder = join(request.parent, request.name);
  // A generator's spinner redraws its line with a carriage return, in colour: what's shown is the last drawing, plain.
  const line = (value: string) => say({ type: 'line', text: plain(value) });

  // A program, its output shown, its exit code returned.
  const exec = (command: string, args: readonly string[], cwd: string, env?: Record<string, string>) =>
    runStep({ label: command, command, args, cwd, ...(env ? { env } : {}) }, line);

  try {
    say({ type: 'step', step: 'tools' });

    for (const tool of [ToolOf[request.kind], 'git', ...(request.github ? ['gh'] : [])].filter((tool): tool is string => tool !== undefined)) {
      const found = await runStep({ label: tool, command: tool, args: ['--version'], cwd: request.parent, shell: windows && tool !== 'git' }, () => undefined);

      if (found !== 0) {
        throw new Stop({ code: 'missingTool', tool, kind: request.kind });
      }
    }

    say({ type: 'step', step: 'generate' });

    if (isTemplateKind(request.kind)) {
      for (const file of copyTemplate(join(templatesFolder(), request.kind), folder, templateTokens(request))) {
        line(relative(folder, file));
      }
    } else {
      const step = generatorStep(request);

      if (step) {
        const code = await runStep(step, line);

        if (code !== 0 || !existsSync(folder)) {
          throw new Stop({ code: 'generator', tool: step.label, exitCode: code, folder });
        }
      }
    }

    say({ type: 'step', step: 'ids' });
    setIds(request, folder);

    say({ type: 'step', step: 'projectFile' });

    const apps = detectApps(folder);

    if (apps.length === 0) {
      throw new Stop({ code: 'notFound', folder });
    }

    const projectText = initText(request.name, apps, words.project);
    const read = parseProject(projectText, folder);
    const error = read.problems.find((problem) => problem.severity === 'error');

    if (error) {
      throw new Stop({ code: 'projectFile', problem: `${error.code} (line ${error.line})` });
    }

    writeFileSync(join(folder, ProjectFileName), projectText, { encoding: 'utf8', flag: 'wx' });
    line(ProjectFileName);

    // Line endings kept as they are in the repository on every machine: a Gradle wrapper
    // checked out with CRLF on Windows and copied to the Mac doesn't run.
    if (!existsSync(join(folder, '.gitattributes'))) {
      writeFileSync(join(folder, '.gitattributes'), GitAttributes, { encoding: 'utf8', flag: 'wx' });
    }

    say({ type: 'step', step: 'git' });

    const git = async (...args: string[]) => {
      const code = await exec('git', args, folder);

      if (code !== 0) {
        throw new Stop({ code: 'git', exitCode: code, folder });
      }
    };

    // create-expo-app makes a repository of its own; the React Native CLI is told not to.
    const generated = existsSync(join(folder, '.git'));

    if (!generated) {
      await git('init', '-b', 'main');
    }

    await git('add', '-A');

    // Made on Windows, a Gradle wrapper would be committed without its execute bit, and
    // `./gradlew` on the Mac or a CI runner would be refused.
    const listed = await run('git', ['-C', folder, 'ls-files', '-z'], { timeoutMs: 60_000 });
    const tracked = listed.code === 0 ? text(listed).split('\0') : [];
    const wrappers = tracked.filter((file) => basename(file) === 'gradlew');

    if (wrappers.length > 0) {
      await git('update-index', '--chmod=+x', '--', ...wrappers);
    }

    const staged = await run('git', ['-C', folder, 'diff', '--cached', '--quiet'], { timeoutMs: 60_000 });

    if (staged.code !== 0) {
      await git('commit', '-q', '-m', words.create('commit', { name: request.displayName }));
    }

    // create-expo-app's repository is on git's default branch, which may be master.
    if (generated) {
      await git('branch', '-M', 'main');
    }

    if (!request.github) {
      return { ok: true, folder };
    }

    say({ type: 'step', step: 'github' });

    const token = await tokenFor(request.github.account);

    if (!token) {
      throw new Stop({ code: 'noToken', account: request.github.account });
    }

    const repo = `${request.github.owner}/${request.name}`;
    const code = await exec('gh', githubArgs({ ...request, github: request.github }, folder), folder, { GH_TOKEN: token });

    if (code !== 0) {
      throw new Stop({ code: 'github', repo, exitCode: code, folder });
    }

    return { ok: true, folder, url: `https://github.com/${repo}`, account: request.github.account };
  } catch (error) {
    const failure: CreateFailure = error instanceof Stop ? error.failure : { code: 'other', message: error instanceof Error ? error.message : String(error) };

    return { ok: false, failure, ...(existsSync(folder) ? { folder } : {}) };
  }
}
