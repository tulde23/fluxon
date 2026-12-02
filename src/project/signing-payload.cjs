#!/usr/bin/env node
/**
 * The upload key for an Android build on the Mac (src/project/macAndroid.ts), as four
 * base64 lines on stdout: the keystore's bytes, the alias, the store password and the key
 * password, in that order. Fluxon reads them from this process's output straight into
 * ssh's stdin, where the Mac writes each into a file only its user can read; nothing is
 * printed to the job's log, and nothing is an argument.
 *
 * It is started as gradle-signing.cjs is: by `keylo run`, which puts the keystore in a
 * private temp file and the rest in the environment, or with this PC's own values in the
 * environment. FLUXON_KEYSTORE is the keystore's path; FLUXON_KEY_ALIAS,
 * FLUXON_STORE_PASSWORD and FLUXON_KEY_PASSWORD are the values.
 *
 * Plain CommonJS with no dependencies: it runs under whichever Node `keylo run` finds.
 */
const { readFileSync } = require('node:fs');

const parts = ['FLUXON_KEYSTORE', 'FLUXON_KEY_ALIAS', 'FLUXON_STORE_PASSWORD', 'FLUXON_KEY_PASSWORD'];
const missing = parts.filter((name) => !process.env[name]);

if (missing.length > 0) {
  console.error(`signing-payload: no ${missing.join(', ')}`);
  process.exit(2);
}

let keystore;

try {
  keystore = readFileSync(process.env.FLUXON_KEYSTORE);
} catch (error) {
  console.error(`signing-payload: the keystore could not be read (${error.code ?? 'error'})`);
  process.exit(1);
}

const lines = [keystore, ...parts.slice(1).map((name) => Buffer.from(process.env[name], 'utf8'))].map((bytes) => bytes.toString('base64'));

process.stdout.write(`${lines.join('\n')}\n`);
