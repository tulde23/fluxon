/**
 * The engine without the window: `orb dev devices | doctor | boot <id> | shot <id>`.
 *
 * Run by Node directly (`--experimental-strip-types`), so nothing here or below it
 * may use TypeScript that needs compiling rather than erasing: no enums, no parameter
 * properties, no JSON imports (the locale is read from disk instead). `--json` prints
 * the engine's own data, which is what a script or an agent wants rather than columns.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type App from '../locales/en-US/app.json';
import { bootById, listAll, screenshotById } from './engine/devices.ts';
import { runDoctor } from './engine/doctor.ts';
import { createT } from './shared/i18n.ts';

const t = createT(
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'locales', 'en-US', 'app.json'), 'utf8')) as typeof App,
);

async function main(argv: string[]): Promise<number> {
  const json = argv.includes('--json');
  const [command, target, out] = argv.filter((arg) => arg !== '--json');

  switch (command) {
    case 'devices': {
      const list = await listAll();

      if (json) {
        console.log(JSON.stringify(list, null, 2));

        return 0;
      }

      for (const machine of list.machines) {
        console.log(t('cli.machineHeading', { machine: t(`machines.${machine.id}`) }));

        if (!machine.reachable) {
          console.log(`  ${t('machine.unreachable', { error: machine.error ?? '' })}`);
          continue;
        }

        if (machine.error) {
          console.log(`  ${t('machine.adbError', { error: machine.error })}`);
        }

        const devices = list.devices.filter((device) => device.machine === machine.id);

        if (devices.length === 0) {
          console.log(`  ${t('machine.empty')}`);
        }

        for (const device of devices) {
          console.log(
            t('cli.deviceLine', {
              kind: t(`kind.${device.kind}`).toUpperCase().padEnd(9),
              state: t(`state.${device.state}`).padEnd(12),
              name: device.os ? `${device.name} (${device.os})` : device.name,
              id: device.id,
            }),
          );
        }
      }

      return 0;
    }

    case 'doctor': {
      const checks = await runDoctor();

      if (json) {
        console.log(JSON.stringify(checks, null, 2));

        return 0;
      }

      let heading = '';

      for (const check of checks) {
        if (check.machine !== heading) {
          heading = check.machine;
          console.log(t('cli.machineHeading', { machine: t(`machines.${check.machine}`) }));
        }

        console.log(
          t('cli.checkLine', {
            status: t(`doctor.status.${check.status}`).padEnd(7),
            label: t(`doctor.checks.${check.id}.label`),
            value: check.value ? `  ${check.value}` : '',
          }),
        );

        if (check.status !== 'ok') {
          console.log(t('cli.hintLine', { hint: t(`doctor.checks.${check.id}.hint`) }));
        }
      }

      return checks.some((check) => check.status === 'missing') ? 1 : 0;
    }

    case 'boot': {
      if (!target) {
        break;
      }

      if (!json) {
        console.log(t('cli.booting', { id: target }));
      }

      const result = await bootById(target);

      console.log(json ? JSON.stringify(result) : t('cli.booted', { address: result.address }));

      return 0;
    }

    case 'shot': {
      if (!target) {
        break;
      }

      const file = out ?? `screenshot-${Date.now()}.png`;

      writeFileSync(file, await screenshotById(target));
      console.log(json ? JSON.stringify({ file }) : t('cli.saved', { file }));

      return 0;
    }
  }

  console.error(t('cli.usage'));

  return 2;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(t('error', { error: error instanceof Error ? error.message : String(error) }));
    process.exit(1);
  },
);
