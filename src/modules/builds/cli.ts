/**
 * `fluxon code`, `fluxon match-mac` and `fluxon set-version`. The builds themselves
 * are already `orb` commands, so the terminal needs only what the window adds: which code
 * each machine holds, moving the Mac to match, and raising the version on both.
 */
import type Builds from '../../../locales/en-US/builds.json';
import type Common from '../../../locales/en-US/common.json';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';
import { build } from './buildCli.ts';
import { allCode, matchMac, setVersion } from './service.ts';
import { shortCommit } from './api.ts';

const t = loadT<typeof Builds>('builds');
const common = loadT<typeof Common>('common');

const code: CliCommand = {
  name: 'code',
  usage: 'code                             which code each machine would build',
  async run(_args, json) {
    const states = await allCode();

    if (json) {
      console.log(JSON.stringify(states, null, 2));

      return 0;
    }

    for (const state of states) {
      const machine = common(`machines.${state.machine}`);

      console.log(
        state.reachable
          ? t('cli.line', {
              machine,
              branch: state.branch ?? '?',
              commit: shortCommit(state.commit),
              dirty: state.dirty ? t('code.dirty', { count: state.dirty }) : t('code.clean'),
              subject: state.subject ?? '',
            })
          : t('cli.unreachable', { machine, error: state.error ?? '' }),
      );
    }

    return 0;
  },
};

const match: CliCommand = {
  name: 'match-mac',
  usage: 'match-mac                        put the Mac on this branch (fast-forward)',
  async run() {
    const state = await matchMac();

    console.log(t('cli.moved', { branch: state.branch ?? '?', commit: shortCommit(state.commit) }));

    return 0;
  },
};

const version: CliCommand = {
  name: 'set-version',
  usage: 'set-version <x.y.z>              raise the app version on main, then move both machines onto it',
  async run(args) {
    const [wanted] = args;

    if (!wanted) {
      console.error(t('cli.versionUsage'));

      return 2;
    }

    const change = await setVersion(wanted);

    for (const line of change.lines) {
      console.log(line);
    }

    return change.ok ? 0 : 1;
  },
};

export const buildsCli: readonly CliCommand[] = [code, match, version, build];
