/**
 * Keeps every test away from the developer's own Fluxon settings and projects.json.
 *
 * Without this, a test that reads a setting without pointing the store at a file of its
 * own (`useSettingsFile`) read the real one: on a developer's PC that found their projects
 * (and passed), on a clean CI runner it found nothing (and failed). Each test file gets an
 * empty configuration folder of its own instead. macOS keeps settings under the home
 * folder, which a test must not move, so there a test still has to name its own file.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = mkdtempSync(join(tmpdir(), 'fluxon-test-config-'));

process.env['APPDATA'] = base;
process.env['XDG_CONFIG_HOME'] = base;
