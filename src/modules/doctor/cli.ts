/** `fluxon doctor`. Exits 1 when anything is missing, so a script can gate on it. */
import type Common from '../../../locales/en-US/common.json';
import type Doctor from '../../../locales/en-US/doctor.json';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';
import type { Check, CheckId } from './api.ts';
import { installTool, runDoctor } from './service.ts';

const t = loadT<typeof Doctor>('doctor');
const common = loadT<typeof Common>('common');

/** A check's name, with the version when the project pins its Flutter. */
const labelOf = (check: Check): string =>
  check.pinned && (check.id === 'flutter' || check.id === 'macFlutter') ? t(`checks.${check.id}.labelPinned`, { version: check.pinned }) : t(`checks.${check.id}.label`);

/**
 * What to do about a check that isn't OK; a pinned Flutter says which version, and a
 * project with no Mac checkout (a warning with no path) is told to set one.
 */
const hintOf = (check: Check): string =>
  check.pinned && (check.id === 'flutter' || check.id === 'macFlutter')
    ? t(`checks.${check.id}.hintPinned`, { version: check.pinned })
    : check.id === 'macRepo' && check.value === undefined
      ? t('checks.macRepo.hintNotSet')
      : t(`checks.${check.id}.hint`);

const doctor: CliCommand = {
  name: 'doctor',
  usage: 'doctor',
  async run(_args, json) {
    const checks = await runDoctor();

    if (json) {
      console.log(JSON.stringify(checks, null, 2));

      return 0;
    }

    let heading = '';

    for (const check of checks) {
      if (check.machine !== heading) {
        heading = check.machine;
        console.log(t('cli.machineHeading', { machine: common(`machines.${check.machine}`) }));
      }

      console.log(
        t('cli.checkLine', {
          status: t(`status.${check.status}`).padEnd(10),
          label: labelOf(check),
          value: check.value ? `  ${check.value}` : '',
        }),
      );

      if (check.status !== 'ok') {
        console.log(t('cli.hintLine', { hint: hintOf(check) }));
      }
    }

    return checks.some((check) => check.status === 'missing') ? 1 : 0;
  },
};

const Installable: readonly CheckId[] = ['git', 'node', 'gh', 'flutter', 'maestro', 'adb', 'emulator', 'keylo', 'xcode', 'macFlutter', 'macPods', 'macAdb', 'macJava', 'macAndroidSdk', 'macMaestro'];

/**
 * `fluxon install-tool <check>` (2026-12-02): what Doctor's Install does, in a terminal. Not
 * offered over MCP: installing software is a person's decision, never an agent's.
 */
const installToolCommand: CliCommand = {
  name: 'install-tool',
  usage: t('install.cliUsage', { checks: Installable.join(', ') }),
  async run(args) {
    const id = Installable.find((each) => each === args[0]);

    if (!id || args.length !== 1) {
      return 2;
    }

    const name = t(`checks.${id}.label`);
    let page: string | undefined;
    const result = await installTool(
      id,
      (line) => console.log(line.startsWith('> ') ? t('install.cliRunning', { command: line.slice(2) }) : line),
      (url) => {
        page = url;
      },
    );

    if (result.kind === 'page') {
      console.log(t('install.cliPage', { name, url: page ?? '' }));

      return 0;
    }

    if (result.kind === 'none') {
      console.log(t('install.cliNone', { name }));

      return 1;
    }

    console.log(result.code === 0 ? t('install.cliDone', { name }) : t('install.cliFailed', { code: result.code }));

    return result.code === 0 ? 0 : 1;
  },
};

export const doctorCli: readonly CliCommand[] = [doctor, installToolCommand];
