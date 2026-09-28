/** `orb dev doctor`. Exits 1 when anything is missing, so a script can gate on it. */
import type Common from '../../../locales/en-US/common.json';
import type Doctor from '../../../locales/en-US/doctor.json';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';
import { runDoctor } from './service.ts';

const t = loadT<typeof Doctor>('doctor');
const common = loadT<typeof Common>('common');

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
          status: t(`status.${check.status}`).padEnd(7),
          label: t(`checks.${check.id}.label`),
          value: check.value ? `  ${check.value}` : '',
        }),
      );

      if (check.status !== 'ok') {
        console.log(t('cli.hintLine', { hint: t(`checks.${check.id}.hint`) }));
      }
    }

    return checks.some((check) => check.status === 'missing') ? 1 : 0;
  },
};

export const doctorCli: readonly CliCommand[] = [doctor];
