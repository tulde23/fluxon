/**
 * orb-insights without the window: every module's commands, as `orb dev <command>`.
 *
 * Run by Node directly (`--experimental-strip-types`), so nothing here or below it
 * may use TypeScript that needs compiling rather than erasing: no enums, no parameter
 * properties, no JSON imports (text is read from disk by `loadT`). `--json` prints the
 * engine's own data, which is what a script or an agent wants rather than columns.
 */
import type Cli from '../locales/en-US/cli.json';
import type Common from '../locales/en-US/common.json';
import { buildsCli } from './modules/builds/cli.ts';
import { devicesCli } from './modules/devices/cli.ts';
import { doctorCli } from './modules/doctor/cli.ts';
import { githubCli } from './modules/github/cli.ts';
import { settingsCli } from './modules/settings/cli.ts';
import { type CliCommand, type ModuleId, ModuleIds } from './shared/module.ts';
import { loadT } from './shared/nodeText.ts';

/** Keyed by module, so a module added to `ModuleIds` and not here fails to typecheck. */
const Commands: Record<ModuleId, readonly CliCommand[]> = {
  devices: devicesCli,
  builds: buildsCli,
  doctor: doctorCli,
  github: githubCli,
  settings: settingsCli,
};

const t = loadT<typeof Cli>('cli');
const common = loadT<typeof Common>('common');

function usage(): number {
  console.error(t('usage'));

  for (const command of ModuleIds.flatMap((id) => Commands[id])) {
    console.error(t('commandLine', { usage: command.usage }));
  }

  return 2;
}

async function main(argv: readonly string[]): Promise<number> {
  const json = argv.includes('--json');
  const [name, ...args] = argv.filter((arg) => arg !== '--json');
  const command = ModuleIds.flatMap((id) => Commands[id]).find((candidate) => candidate.name === name);

  if (!command) {
    return usage();
  }

  const code = await command.run(args, json);

  return code === 2 ? usage() : code;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(common('error', { error: error instanceof Error ? error.message : String(error) }));
    process.exit(1);
  },
);
