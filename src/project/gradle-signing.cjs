#!/usr/bin/env node
/**
 * Runs Gradle with the upload key handed to Android's Gradle plugin, without the key or
 * its passwords ever being a command-line argument (src/project/androidBuild.ts).
 *
 * It is started by `keylo run`, which puts the keystore in a private temp file and the
 * alias and passwords in this process's environment, as FLUXON_KEYSTORE,
 * FLUXON_KEY_ALIAS, FLUXON_STORE_PASSWORD and FLUXON_KEY_PASSWORD. They become the
 * `android.injected.signing.*` properties Android Studio signs with, passed the way
 * Gradle reads a project property from the environment (`ORG_GRADLE_PROJECT_<name>`), so
 * they override whatever signing the project's own Gradle files set up. Then Gradle runs,
 * this process exits with its code, and Keylo removes the temp file.
 *
 * Plain CommonJS with no dependencies: it runs under whichever Node `keylo run` finds.
 */
const { spawn } = require('node:child_process');

const Injected = {
  FLUXON_KEYSTORE: 'android.injected.signing.store.file',
  FLUXON_STORE_PASSWORD: 'android.injected.signing.store.password',
  FLUXON_KEY_ALIAS: 'android.injected.signing.key.alias',
  FLUXON_KEY_PASSWORD: 'android.injected.signing.key.password',
};

const [command, ...args] = process.argv.slice(2);

if (!command) {
  console.error('gradle-signing: no command to run');
  process.exit(2);
}

const env = { ...process.env };

for (const [from, property] of Object.entries(Injected)) {
  if (env[from]) {
    env[`ORG_GRADLE_PROJECT_${property}`] = env[from];
    delete env[from];
  }
}

// A .bat runs only through the shell on Windows; the command and its arguments are
// Fluxon's own (gradlew.bat and task names), never a value from the key.
const child = spawn(command, args, { stdio: 'inherit', env, shell: process.platform === 'win32' && /\.(bat|cmd)$/i.test(command) });

child.on('error', (error) => {
  console.error(`gradle-signing: ${error.message}`);
  process.exit(1);
});
child.on('close', (code) => process.exit(code ?? 1));
