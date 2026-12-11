/**
 * One Windows Hello check per build (2026-12-11). A store bundle that uploads ran `keylo run`
 * up to three times (the version code from Play, Gradle with the signing key, the upload), and a
 * `keylo run` started by Fluxon, which has no terminal, asks for a fresh check each time. Here
 * every step from the first that needs a key to the last becomes one `keylo run` holding all
 * their secrets, and `keylo-steps.cjs` runs the steps inside it in order. Each step sees only
 * its own secrets, as before; the steps between them (prebuild, hooks, the signer check) see
 * none, though the key files Keylo wrote exist for the length of the group, not one step.
 */
import type { BuildStep } from './androidBuild.ts';

/** A secret a `keylo run` hands its command: `--file VAR=name` or `--env VAR=name`. */
interface SecretArg {
  readonly flag: '--file' | '--env';
  readonly variable: string;
  readonly name: string;
}

interface KeyloRun {
  readonly secrets: readonly SecretArg[];
  readonly command: string;
  readonly args: readonly string[];
}

/** A step that is `keylo run <secrets> -- <command>`, read into its parts; undefined for any other. */
export function readKeyloRun(step: BuildStep, keylo: string): KeyloRun | undefined {
  if (step.command !== keylo || step.args[0] !== 'run' || step.shell) {
    return undefined;
  }

  const split = step.args.indexOf('--');

  if (split < 1 || split === step.args.length - 1) {
    return undefined;
  }

  const secrets: SecretArg[] = [];
  const before = step.args.slice(1, split);

  for (let index = 0; index < before.length; index += 2) {
    const flag = before[index];
    const pair = /^([A-Za-z_][A-Za-z0-9_.]*)=(.+)$/.exec(before[index + 1] ?? '');

    if ((flag !== '--file' && flag !== '--env') || !pair) {
      return undefined;
    }

    secrets.push({ flag, variable: pair[1]!, name: pair[2]! });
  }

  return { secrets, command: step.args[split + 1]!, args: step.args.slice(split + 2) };
}

/**
 * The steps a group runs, as `keylo-steps.cjs` reads them: base64 JSON of names and paths only.
 * Never a step's `env`, which can hold a key's local parts: those ride the group's environment.
 */
export function encodeSteps(steps: readonly (BuildStep & { readonly keep?: readonly string[] })[]): string {
  return Buffer.from(
    JSON.stringify(
      steps.map((step) => ({
        label: step.label,
        command: step.command,
        args: step.args,
        cwd: step.cwd,
        ...(step.shell ? { shell: true } : {}),
        ...(step.keep && step.keep.length > 0 ? { keep: step.keep } : {}),
      })),
    ),
  ).toString('base64');
}

/**
 * The steps with every one from the first `keylo run` to the last folded into one `keylo run`
 * of `helper` (keylo-steps.cjs). Unchanged with fewer than two, or when two steps would put
 * different secrets in the same variable.
 */
export function shareKeylo(steps: readonly BuildStep[], keylo: string, helper: string): BuildStep[] {
  const runs = steps.map((step) => readKeyloRun(step, keylo));
  const first = runs.findIndex(Boolean);
  const last = runs.length - 1 - [...runs].reverse().findIndex(Boolean);

  if (first < 0 || runs.filter(Boolean).length < 2) {
    return [...steps];
  }

  const secrets = new Map<string, SecretArg>();

  for (const found of runs) {
    for (const secret of found?.secrets ?? []) {
      const before = secrets.get(secret.variable);

      if (before && (before.name !== secret.name || before.flag !== secret.flag)) {
        return [...steps];
      }

      secrets.set(secret.variable, secret);
    }
  }

  // Each step's own environment (a key's local parts) goes into the group's, kept from the others.
  const env = new Map<string, string>();

  for (const step of steps.slice(first, last + 1)) {
    for (const [name, value] of Object.entries(step.env ?? {})) {
      if ((env.has(name) && env.get(name) !== value) || secrets.has(name)) {
        return [...steps];
      }

      env.set(name, value);
    }
  }

  const inner = steps.slice(first, last + 1).map((step, offset) => {
    const found = runs[first + offset];
    const own = Object.keys(step.env ?? {});

    return found ? { ...step, command: found.command, args: found.args, keep: [...found.secrets.map((secret) => secret.variable), ...own] } : { ...step, keep: own };
  });

  const group: BuildStep = {
    label: 'keys',
    command: keylo,
    args: ['run', ...[...secrets.values()].flatMap((secret) => [secret.flag, `${secret.variable}=${secret.name}`]), '--', 'node', helper, encodeSteps(inner)],
    cwd: steps[first]!.cwd,
    // Which variables are secrets, so the helper can keep each from the steps that aren't theirs.
    env: { ...Object.fromEntries(env), FLUXON_SECRETS: [...secrets.keys(), ...env.keys()].join(',') },
  };

  return [...steps.slice(0, first), group, ...steps.slice(last + 1)];
}
