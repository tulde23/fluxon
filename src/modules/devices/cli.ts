/**
 * `orb dev devices | boot <id> | shot <id> [file]`. Node-only, run with type stripping:
 * no enums, no parameter properties, no JSON imports (see src/cli.ts).
 */
import { writeFileSync } from 'node:fs';

import type Common from '../../../locales/en-US/common.json';
import type Devices from '../../../locales/en-US/devices.json';
import type { CliCommand } from '../../shared/module.ts';
import { loadT } from '../../shared/nodeText.ts';
import { bootById, listAll, screenshotById } from './service.ts';

const t = loadT<typeof Devices>('devices');
const common = loadT<typeof Common>('common');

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

    return 0;
  },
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

export const devicesCli: readonly CliCommand[] = [list, boot, shot];
