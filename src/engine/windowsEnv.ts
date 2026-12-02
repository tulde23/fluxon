/**
 * Windows' environment as a new process would get it (2026-12-02). A Windows program
 * reads its environment once, when it starts, so a tool installed while Fluxon runs (by
 * winget, by hand, by FVM) stays invisible to it until a restart. Doctor runs, installs
 * and project builds read the registry again first, so what was installed meanwhile is
 * found: PATH, and the FVM variables that say where a pinned Flutter is (flutterSdk.ts).
 */
import { run, text } from './exec.ts';

const MachineKey = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
const UserKey = 'HKCU\\Environment';

/** One value from `reg query` output, or undefined when the value isn't there. */
export function registryValue(output: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  return new RegExp(`^\\s*${escaped}\\s+REG_(?:EXPAND_)?SZ\\s+(.*)$`, 'im').exec(output)?.[1]?.trim();
}

/** `%NAME%` replaced from `env`, ignoring case as Windows does; unknown names are left as they are. */
export function expandWindows(value: string, env: Readonly<Record<string, string | undefined>>): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => env[name] ?? env[Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase()) ?? ''] ?? whole);
}

/**
 * Windows' PATH as a new process would get it: the machine's then the user's, from
 * `reg query` output, with `%VARIABLES%` expanded.
 */
export function pathFromRegistry(machine: string, user: string, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const parts = [registryValue(machine, 'Path'), registryValue(user, 'Path')].filter((part): part is string => Boolean(part)).map((part) => expandWindows(part, env));

  return parts.length > 0 ? parts.join(';') : undefined;
}

/** The variables read again besides PATH: the user's setting wins over the machine's. */
const Refreshed = ['FVM_CACHE_PATH', 'FVM_HOME'] as const;

/** Reads PATH and the FVM variables from the registry into this process. Does nothing off Windows. */
export async function refreshWindowsEnv(): Promise<void> {
  if (process.platform !== 'win32') {
    return;
  }

  const [machine, user] = await Promise.all([run('reg', ['query', MachineKey], { timeoutMs: 10_000 }), run('reg', ['query', UserKey], { timeoutMs: 10_000 })]);
  const path = pathFromRegistry(text(machine), text(user), process.env);

  if (path) {
    process.env['PATH'] = path;
  }

  for (const name of Refreshed) {
    const value = registryValue(text(user), name) ?? registryValue(text(machine), name);

    if (value) {
      process.env[name] = expandWindows(value, process.env);
    }
  }
}
