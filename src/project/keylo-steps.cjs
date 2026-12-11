#!/usr/bin/env node
/*
 * Runs a build's steps inside one `keylo run` (2026-12-11), so a build asks Windows Hello once
 * rather than once per step that needs a key (the version code from Play, signing, the upload).
 *
 *   keylo run --file FLUXON_PLAY_KEY=… --env ANDROID_STORE_PASSWORD=… -- node keylo-steps.cjs <steps>
 *
 * <steps> is base64 JSON: [{ label, command, args, cwd, shell?, keep? }], names and paths only. Each step gets this
 * process's environment WITHOUT any of the secrets Keylo put there (`FLUXON_SECRETS`, the
 * variables' names), except those it `keep`s: its own, as it had when it was its own keylo run.
 * Each is announced as `fluxon: <label>`, the line the job's log reads as a step; the first that
 * fails ends the run with its code. Output goes straight through, so Keylo still redacts it.
 * Names and paths only cross the command line: never a value.
 */
'use strict';

const { spawn } = require('node:child_process');

function fail(message) {
  console.error(`fluxon: keylo-steps: ${message}`);
  process.exit(2);
}

let steps;

try {
  steps = JSON.parse(Buffer.from(process.argv[2] || '', 'base64').toString('utf8'));
} catch {
  fail('expected the steps as base64 JSON');
}

if (!Array.isArray(steps) || steps.length === 0) {
  fail('no steps');
}

const secrets = (process.env.FLUXON_SECRETS || '').split(',').filter(Boolean);

function environmentFor(step) {
  const env = { ...process.env };

  for (const name of secrets) {
    if (!(step.keep || []).includes(name)) {
      delete env[name];
    }
  }

  delete env.FLUXON_SECRETS;

  return env;
}

function run(step) {
  return new Promise((resolve) => {
    const options = { cwd: step.cwd, env: environmentFor(step), stdio: 'inherit', windowsHide: true };
    const child = step.shell ? spawn([step.command, ...step.args].join(' '), { ...options, shell: true }) : spawn(step.command, step.args, options);

    child.on('error', (error) => {
      console.error(error.message);
      resolve(-1);
    });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

(async () => {
  for (const step of steps) {
    console.log(`fluxon: ${step.label}`);

    const code = await run(step);

    if (code !== 0) {
      process.exit(code === -1 ? 1 : code);
    }
  }
})();
