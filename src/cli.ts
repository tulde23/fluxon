/**
 * fluxon without the window: every module's commands, as `fluxon <command>`.
 *
 * Run by Node directly (`--experimental-strip-types`), so nothing here or below it
 * may use TypeScript that needs compiling rather than erasing: no enums, no parameter
 * properties, no JSON imports (text is read from disk by `loadT`). `--json` prints the
 * engine's own data, which is what a script or an agent wants rather than columns.
 *
 * Three ways in, as Keylo has (2026-11-30): these commands, `fluxon mcp` (the same
 * commands as an MCP server, mcp.ts) and `fluxon ui` (the window). Run from source by
 * bin/fluxon.cjs, or from an installed Fluxon, where `fluxon` on the PATH runs this file's
 * bundle (out/main/cli.js) on the app's own runtime with ELECTRON_RUN_AS_NODE.
 */
import type Cli from '../locales/en-US/cli.json';
import type Common from '../locales/en-US/common.json';
import { buildsCli } from './modules/builds/cli.ts';
import { devicesCli } from './modules/devices/cli.ts';
import { doctorCli } from './modules/doctor/cli.ts';
import { githubCli } from './modules/github/cli.ts';
import { settingsCli } from './modules/settings/cli.ts';
import { storesCli } from './modules/stores/cli.ts';
import { testsCli } from './modules/tests/cli.ts';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { launchApp, ownLaunch } from './engine/appLaunch.ts';
import { projectName } from './engine/projects.ts';
import { inProject } from './engine/projectScope.ts';
import { announceUnscoped } from './engine/repo.ts';
import { projectScopeAt, takeProjectFlag } from './cliScope.ts';
import { ownRunner, serveMcp } from './mcp.ts';
import { type CliCommand, type ModuleId, ModuleIds } from './shared/module.ts';
import { loadT } from './shared/nodeText.ts';

/** Keyed by module, so a module added to `ModuleIds` and not here fails to typecheck. */
const Commands: Record<ModuleId, readonly CliCommand[]> = {
  devices: devicesCli,
  tests: testsCli,
  builds: buildsCli,
  stores: storesCli,
  doctor: doctorCli,
  github: githubCli,
  settings: settingsCli,
};

const t = loadT<typeof Cli>('cli');
const common = loadT<typeof Common>('common');

/** Fluxon's version, from its package.json: one folder up from src/, two from the bundle in out/main. */
function ownVersion(): string {
  const here = typeof __dirname === 'string' && isAbsolute(__dirname) ? __dirname : (import.meta.dirname ?? process.cwd());

  for (const file of [join(here, '..', 'package.json'), join(here, '..', '..', 'package.json')]) {
    try {
      const found = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; version?: string };

      if (found.name === 'fluxon' && found.version) {
        return found.version;
      }
    } catch {
      // Not this one.
    }
  }

  return '0.0.0';
}

/**
 * `fluxon mcp --add-to-claude`: registers this very server with Claude Code, for the
 * user, by `claude mcp add`. The command recorded is how this process was started (the
 * installed app's runtime, or Node on the source), so it works without `fluxon` on PATH.
 */
function addToClaude(): number {
  const runner = ownRunner();
  const env = process.env['ELECTRON_RUN_AS_NODE'] ? ['--env', 'ELECTRON_RUN_AS_NODE=1'] : [];
  const args = ['mcp', 'add', 'fluxon', '--scope', 'user', ...env, '--', runner.exe, ...runner.prefix, 'mcp'];
  const done = spawnSync('claude', args, { stdio: 'inherit', shell: process.platform === 'win32' });

  if (done.status !== 0) {
    console.error(t('claudeFailed', { command: ['claude', ...args].map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)).join(' ') }));

    return 1;
  }

  console.log(t('claudeAdded'));

  return 0;
}

/** `fluxon ui [folder]`: the window, on a project or on the ones it had open. */
function ui(args: readonly string[]): number {
  if (args.length > 1) {
    return usage();
  }

  const launch = ownLaunch();

  if (!launch) {
    console.error(t('noApp'));

    return 1;
  }

  launchApp(launch, args[0] === undefined ? undefined : resolve(args[0]));
  console.log(t('uiOpening'));

  return 0;
}

function usage(): number {
  console.error(t('usage'));
  console.error(t('projectFlag'));
  console.error(t('commandLine', { usage: t('mcpUsage') }));
  console.error(t('commandLine', { usage: t('uiUsage') }));

  for (const command of ModuleIds.flatMap((id) => Commands[id])) {
    console.error(t('commandLine', { usage: command.usage }));
  }

  return 2;
}

async function main(input: readonly string[]): Promise<number> {
  const { args: argv, folder, missing } = takeProjectFlag(input);
  const json = argv.includes('--json');
  const [name, ...args] = argv.filter((arg) => arg !== '--json');

  if (missing) {
    return usage();
  }

  if (name === 'mcp') {
    return args.length === 0 ? serveMcp(ownVersion()) : args.length === 1 && args[0] === '--add-to-claude' ? addToClaude() : usage();
  }

  if (name === 'ui') {
    return ui(args);
  }

  if (name === '--version' || name === 'version') {
    console.log(ownVersion());

    return 0;
  }

  const command = ModuleIds.flatMap((id) => Commands[id]).find((candidate) => candidate.name === name);

  if (!command) {
    return usage();
  }

  // The project is the folder's, or --project's (cliScope.ts), never the last one opened.
  const scope = projectScopeAt(folder ?? process.cwd());

  if (folder !== undefined && !scope) {
    console.error(t('noProjectAt', { folder: resolve(folder) }));

    return 1;
  }

  if (!scope) {
    announceUnscoped((root) => console.error(t('unscoped', { name: projectName(root), root })));
  }

  const code = await inProject(scope, () => command.run(args, json));

  return code === 2 ? usage() : code;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(common('error', { error: error instanceof Error ? error.message : String(error) }));
    process.exit(1);
  },
);
