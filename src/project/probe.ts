/**
 * What `fluxon init` asks the Mac: the parts of a project only it can see.
 *
 * An Expo app's Xcode project exists only after a prebuild, which runs on the Mac, so
 * the real scheme, the bundle ids and the team (`DEVELOPMENT_TEAM`) are there. So are
 * the signing certificates, whose names carry the team, and the App Store Connect keys,
 * whose file names carry the key id.
 *
 * One ssh call (BatchMode, as everywhere) runs a read-only script and prints tagged
 * lines of names only. **Nothing secret crosses**: the certificates are filtered on the
 * Mac down to the team id in their name, so their hashes never leave it; a key file is
 * listed by name, never opened; and an env file gives up its variables' names, never
 * their values. The parser accepts only lines of the expected shapes, so anything else
 * a shell profile prints is dropped rather than written into `fluxon.yaml`.
 */
import { isSafeMacPath } from '../shared/settings.ts';
import { runShellOn, shellQuote } from '../engine/exec.ts';

export interface MacApp {
  /** The generated project's workspace, which is the scheme Expo makes. */
  readonly scheme?: string;
  readonly bundleIds: readonly string[];
  readonly teams: readonly string[];

  /** Variables set in the app's `.env.local` or `.env`, by file: names only. */
  readonly envNames: Readonly<Record<string, readonly string[]>>;
}

export interface MacFindings {
  /** Whether the project's checkout was found on the Mac. */
  readonly checkout: boolean;

  /** By app root, for the apps whose checkout parts were looked at. */
  readonly apps: Readonly<Record<string, MacApp>>;

  /** The teams of the distribution certificates in the Mac's keychain. */
  readonly distributionTeams: readonly string[];

  /** App Store Connect keys where Apple's tools look for them, as `~/` paths. */
  readonly appStoreKeys: readonly { readonly id: string; readonly path: string }[];
}

export type MacProbe = { readonly ok: true; readonly findings: MacFindings } | { readonly ok: false; readonly reason: string };

/** Where altool and xcodebuild look for `AuthKey_<id>.p8`, under the home folder. */
const KeyFolders = ['.appstoreconnect/private_keys', 'private_keys', '.private_keys'];

const EnvFiles = ['.env.local', '.env'];

const RootPattern = /^[A-Za-z0-9._/-]+$/;
const TeamPattern = /^[A-Z0-9]{10}$/;
const BundlePattern = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const SchemePattern = /^[A-Za-z0-9 ._-]{1,80}$/;
const EnvNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KeyIdPattern = /^[A-Z0-9]{6,20}$/;

/**
 * The script, for a checkout and the app roots in it. `repo` is unquoted so `~`
 * expands, and is only ever a path `isSafeMacPath` accepts; the roots are quoted.
 */
export function macProbeScript(repo: string | undefined, roots: readonly string[]): string {
  const tag = (prefix: string) => `awk -v p=${shellQuote(prefix)} '{print p $0}'`;
  const lines = [
    // Distribution certificates only: a development certificate's parentheses hold the
    // person, not the team. Cut down to the team on the Mac, so no hash crosses.
    `security find-identity -v -p codesigning 2>/dev/null | grep -E '"(Apple|iPhone) Distribution:' | grep -oE '[(][A-Z0-9]{10}[)]"$' | tr -d '()"' | sort -u | ${tag('distribution|')};`,
    `for d in ${KeyFolders.map(shellQuote).join(' ')}; do for f in "$HOME/$d"/AuthKey_*.p8; do [ -f "$f" ] && echo "key|~/$d/$(basename "$f")"; done; done;`,
  ];

  if (repo !== undefined && isSafeMacPath(repo)) {
    const apps = roots.filter((root) => RootPattern.test(root) && !root.split('/').includes('..'));

    lines.push(
      `R=${repo};`,
      'if [ -d "$R" ]; then echo checkout;',
      `for a in ${apps.map(shellQuote).join(' ') || "''"}; do [ -n "$a" ] || continue; i="$R/$a/ios";`,
      `for w in "$i"/*.xcworkspace; do [ -d "$w" ] && echo "scheme|$a|$(basename "$w" .xcworkspace)"; done;`,
      `for p in "$i"/*.xcodeproj/project.pbxproj; do [ -f "$p" ] || continue;`,
      `grep -oE 'DEVELOPMENT_TEAM = "?[A-Z0-9]{10}"?;' "$p" | grep -oE '[A-Z0-9]{10}' | sort -u | awk -v p="team|$a|" '{print p $0}';`,
      `grep -oE 'PRODUCT_BUNDLE_IDENTIFIER = "?[A-Za-z0-9.-]+"?;' "$p" | sed -E 's/.*= "?([A-Za-z0-9.-]+)"?;/\\1/' | sort -u | awk -v p="bundle|$a|" '{print p $0}';`,
      'done;',
      `for e in ${EnvFiles.map(shellQuote).join(' ')}; do f="$R/$a/$e"; [ -f "$f" ] || continue;`,
      `grep -oE '^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=' "$f" | sed -E 's/^[[:space:]]*(export[[:space:]]+)?//; s/[[:space:]]*=$//' | awk -v p="env|$a|$e|" '{print p $0}';`,
      'done; done; fi;',
    );
  }

  lines.push('true');

  // Under sh, whatever the login shell is: zsh, the Mac's default, stops the whole line
  // at a glob that matches nothing (a Mac with no App Store Connect keys).
  return `/bin/sh -c ${shellQuote(lines.join(' '))}`;
}

/** The script's output, keeping only lines of the shapes it prints. */
export function parseMacProbe(output: string): MacFindings {
  const apps = new Map<string, { scheme?: string; bundleIds: Set<string>; teams: Set<string>; envNames: Map<string, Set<string>> }>();
  const app = (root: string) => {
    let found = apps.get(root);

    if (!found) {
      found = { bundleIds: new Set(), teams: new Set(), envNames: new Map() };
      apps.set(root, found);
    }

    return found;
  };
  const teams = new Set<string>();
  const keys = new Map<string, string>();
  let checkout = false;

  for (const line of output.split(/\r?\n/)) {
    const [tag, a = '', b = '', c = ''] = line.trim().split('|');

    if (tag === 'checkout' && a === '') {
      checkout = true;
    } else if (tag === 'distribution' && TeamPattern.test(a)) {
      teams.add(a);
    } else if (tag === 'key') {
      const id = /^~\/[A-Za-z0-9._/]+\/AuthKey_([A-Z0-9]+)\.p8$/.exec(a)?.[1];

      if (id && KeyIdPattern.test(id)) {
        keys.set(a, id);
      }
    } else if (!RootPattern.test(a) || a.split('/').includes('..')) {
      continue;
    } else if (tag === 'scheme' && SchemePattern.test(b)) {
      app(a).scheme = b;
    } else if (tag === 'team' && TeamPattern.test(b)) {
      app(a).teams.add(b);
    } else if (tag === 'bundle' && BundlePattern.test(b)) {
      app(a).bundleIds.add(b);
    } else if (tag === 'env' && EnvFiles.includes(b) && EnvNamePattern.test(c)) {
      const names = app(a).envNames.get(b) ?? new Set<string>();

      app(a).envNames.set(b, names.add(c));
    }
  }

  return {
    checkout,
    apps: Object.fromEntries(
      [...apps].map(([root, found]) => [
        root,
        {
          ...(found.scheme ? { scheme: found.scheme } : {}),
          bundleIds: [...found.bundleIds].sort(),
          teams: [...found.teams].sort(),
          envNames: Object.fromEntries([...found.envNames].map(([file, names]) => [file, [...names].sort()])),
        },
      ]),
    ),
    distributionTeams: [...teams].sort(),
    appStoreKeys: [...keys].map(([path, id]) => ({ id, path })).sort((x, y) => x.path.localeCompare(y.path)),
  };
}

/** Asks the Mac at `host`. A Mac that doesn't answer is a reason, never a throw. */
export async function probeMac(host: string, repo: string | undefined, roots: readonly string[]): Promise<MacProbe> {
  const result = await runShellOn(host, macProbeScript(repo, roots), { timeoutMs: 30_000 });

  if (result.code !== 0) {
    const reason = result.stderr.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? `ssh exited with ${result.code}`;

    return { ok: false, reason };
  }

  return { ok: true, findings: parseMacProbe(result.stdout.toString('utf8')) };
}
