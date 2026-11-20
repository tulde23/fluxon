/**
 * Orb Studio updating itself from its GitHub releases (2026-11-20). Main process only.
 *
 * `.github/workflows/orb-studio.yml` publishes every build of this folder that reaches
 * main as a release tagged `orb-studio-v<version>` with the portable .exe attached. This
 * asks `gh` for the newest one, and to update, downloads it and puts it where the running
 * .exe is, under the same name, so a pinned taskbar icon or a shortcut still opens it.
 *
 * WHY gh AND NOT electron-updater
 *   The repository is private, so any download needs a token, and electron-updater would
 *   have to hold one. `gh` already holds the owner's (see `ghEnv`), as the Builds and
 *   GitHub tabs use it, so nothing new is stored. electron-updater also does not update
 *   a portable .exe at all.
 *
 * HOW A RUNNING .exe IS REPLACED
 *   Windows will not overwrite a running program but will rename one. So the running
 *   file becomes `<name>.old`, the new one is copied in under the old name, started, and
 *   this one quits. The next start deletes the `.old`, retrying while the previous
 *   process finishes exiting. If the copy fails the rename is undone, so a failed update
 *   leaves the old .exe where it was.
 *
 * Only a packaged portable build updates: `PORTABLE_EXECUTABLE_FILE` is set by the
 * portable launcher and nowhere else. `npm run dev` and `orb dev` run from the source,
 * which updates with `git pull`.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { app } from 'electron';

import { run, text } from '../../engine/exec.ts';
import { compareVersions, newestStudioVersion, StudioTagPrefix } from '../../shared/release.ts';
import { ghEnv, repoSlug } from '../builds/service.ts';
import type { UpdateState } from './api.ts';
import { saveValue, snapshot } from './service.ts';

/** How often a running window asks again. Releases come with merges, a few a day at most. */
export const UpdateCheckMs = 6 * 60 * 60 * 1000;

const exe = (): string | undefined => process.env['PORTABLE_EXECUTABLE_FILE'] || undefined;

let last: UpdateState | null = null;

/** What was last found, without asking GitHub again. */
export function lastUpdateState(): UpdateState | null {
  return last;
}

/** Asks GitHub for the newest Orb Studio release and compares it with this one. Never throws. */
export async function checkForUpdate(): Promise<UpdateState> {
  const current = app.getVersion();
  const canApply = exe() !== undefined;

  try {
    const repo = await repoSlug();
    const listed = await run('gh', ['release', 'list', '-R', repo, '--limit', '100', '--json', 'tagName,isDraft'], {
      timeoutMs: 30_000,
      env: await ghEnv(),
    });

    if (listed.code !== 0) {
      throw new Error(listed.stderr.trim() || 'gh could not list the releases.');
    }

    const tags = (JSON.parse(text(listed)) as { tagName: string; isDraft: boolean }[])
      .filter((release) => !release.isDraft)
      .map((release) => release.tagName);
    const latest = newestStudioVersion(tags);

    last = { current, latest, available: latest !== null && compareVersions(latest, current) > 0, canApply };
  } catch (error) {
    last = { current, latest: null, available: false, canApply, problem: error instanceof Error ? error.message : String(error) };
  }

  return last;
}

/**
 * Downloads the newest release, swaps it in for the running .exe and starts it. Quits
 * this one on success; throws, leaving everything as it was, on failure.
 */
export async function applyUpdate(): Promise<void> {
  const target = exe();

  if (!target) {
    throw new Error('Only the packaged Orb Studio updates itself. This one runs from the source: git pull instead.');
  }

  const state = await checkForUpdate();

  if (!state.available || !state.latest) {
    throw new Error(state.problem ?? 'No newer release.');
  }

  const repo = await repoSlug();
  const folder = mkdtempSync(join(tmpdir(), 'orb-studio-update-'));
  const downloaded = await run(
    'gh',
    ['release', 'download', `${StudioTagPrefix}${state.latest}`, '-R', repo, '-p', '*.exe', '-D', folder],
    { timeoutMs: 10 * 60_000, env: await ghEnv() },
  );
  const file = readdirSync(folder).find((name) => name.toLowerCase().endsWith('.exe'));

  if (downloaded.code !== 0 || !file) {
    rmSync(folder, { recursive: true, force: true });
    throw new Error(downloaded.stderr.trim() || 'The release has no .exe attached.');
  }

  keepRepository();

  const old = `${target}.old`;

  rmSync(old, { force: true });
  renameSync(target, old);

  try {
    copyFileSync(join(folder, file), target);
  } catch (error) {
    renameSync(old, target);
    throw error;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }

  spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
  app.quit();
}

/**
 * Saves the repository folder in use when it is only the default. A release is built on
 * GitHub's runner, so the folder baked into it (`builtFrom`) is the runner's, not this
 * PC's: without a saved value, the updated window would start not knowing where the
 * repository is.
 */
function keepRepository(): void {
  const repo = snapshot().settings.find((state) => state.key === 'repo');

  if (repo?.source === 'default' && repo.value) {
    saveValue('repo', repo.value);
  }
}

/**
 * Deletes the `.old` an update left beside this .exe. The previous process may still be
 * exiting, so it tries for a minute and then leaves it for the next start.
 */
export function removeReplacedExe(): void {
  const target = exe();

  if (!target) {
    return;
  }

  const old = `${target}.old`;
  let tries = 0;

  const attempt = () => {
    if (!existsSync(old)) {
      return;
    }

    try {
      rmSync(old, { force: true });
    } catch {
      tries += 1;

      if (tries < 30) {
        setTimeout(attempt, 2000);
      }
    }
  };

  attempt();
}
