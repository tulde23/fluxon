/**
 * Settings → Keys' Test (2026-12-01): uses a key the way a build does, and says each
 * step's outcome, never the key. Run under `keylo run --file`, so the values reach only
 * this process as files Keylo writes and deletes; Fluxon's window never holds them.
 *
 *   keylo run --file FLUXON_KS=<name>/keystore --file FLUXON_ALIAS=<name>/alias \
 *     --file FLUXON_STOREPASS=<name>/storePassword [--file FLUXON_KEYPASS=<name>/keyPassword] \
 *     -- node key-check.cjs signing
 *   keylo run --file FLUXON_PLAY_KEY=<name> -- node key-check.cjs play --package <id> [--package <id>]
 *
 * Each step is one JSON line on stdout: {"step":"keystore","ok":true,"detail":"…"}. A
 * detail is a date, an account's address, a package or a service's own refusal, never a
 * value, a password or a fingerprint. The words are keysService.ts's, from the locale.
 *
 * Signing is keytool's: the store password opens the keystore (`-list`), the alias is in
 * it (`-list -v`, whose "until:" date is the certificate's end), and the key password
 * opens the key (`-certreq`, which needs the private key; its request goes to a temporary
 * file, deleted). Play is the upload's own path: Google's token for the service account,
 * then an edit opened and deleted for each app, never committed.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { accessToken, call, describe, keytool, playKey, Api } = require('./play-release.cjs');

const say = (step, ok, detail) => console.log(JSON.stringify(detail === undefined ? { step, ok } : { step, ok, detail }));

/** keytool's answer: whether it worked, and its last line when it didn't (never a value). */
function keytoolRun(args) {
  try {
    return { ok: true, out: execFileSync(keytool(), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { ok: false, missing: true, out: '' };
    }

    const text = `${error.stdout || ''}\n${error.stderr || ''}`.trim().split(/\r?\n/).filter(Boolean);

    return { ok: false, out: (text.at(-1) || '').replace(/^keytool error:\s*/i, '') };
  }
}

function signing() {
  const ks = process.env.FLUXON_KS;
  const aliasFile = process.env.FLUXON_ALIAS;
  const store = process.env.FLUXON_STOREPASS;
  const keyPass = process.env.FLUXON_KEYPASS || store;

  if (![ks, aliasFile, store].every((file) => file && fs.existsSync(file))) {
    say('read', false);

    return 1;
  }

  say('read', true);
  const alias = fs.readFileSync(aliasFile, 'utf8').trim();
  const opened = keytoolRun(['-list', '-keystore', ks, '-storepass:file', store]);

  if (opened.missing) {
    say('keytool', false);

    return 1;
  }

  say('keystore', opened.ok, opened.ok ? undefined : opened.out);

  if (!opened.ok) {
    return 1;
  }

  const listed = keytoolRun(['-list', '-v', '-keystore', ks, '-storepass:file', store, '-alias', alias]);
  const until = /until:\s*(.+)$/im.exec(listed.out);

  say('alias', listed.ok, listed.ok ? (until ? until[1].trim() : '') : alias);

  if (!listed.ok) {
    return 1;
  }

  // keytool ignores a separate key password for PKCS12 (tried 2026-12-01: a wrong one
  // passed), and such a key opens with the store password, so the two must be the same.
  if (/keystore type:\s*pkcs12/i.test(`${opened.out}\n${listed.out}`)) {
    const same = fs.readFileSync(keyPass).equals(fs.readFileSync(store));

    say('keyPasswordMatch', same);

    return same ? 0 : 1;
  }

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'fluxon-keycheck-'));

  try {
    const request = keytoolRun(['-certreq', '-keystore', ks, '-storepass:file', store, '-alias', alias, '-keypass:file', keyPass, '-file', path.join(scratch, 'request.csr')]);

    say('keyPassword', request.ok, request.ok ? undefined : request.out);

    return request.ok ? 0 : 1;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function play(packages) {
  let key;

  try {
    key = playKey();
  } catch (error) {
    say('read', false, error.message);

    return 1;
  }

  if (!key) {
    say('read', false);

    return 1;
  }

  say('read', true);
  say('serviceAccount', true, key.client_email);

  let token;

  try {
    token = await accessToken(key);
    say('token', true);
  } catch (error) {
    say('token', false, describe(error));

    return 1;
  }

  let code = 0;

  for (const pkg of packages) {
    const app = `${Api}/applications/${encodeURIComponent(pkg)}`;

    try {
      const edit = await call(token, `${app}/edits`, { method: 'POST', json: {} });

      await call(token, `${app}/edits/${edit.id}`, { method: 'DELETE' }).catch(() => {});
      say('playApp', true, pkg);
    } catch (error) {
      say('playApp', false, `${pkg}: ${describe(error)}`);
      code = 1;
    }
  }

  return code;
}

if (require.main === module) {
  const [command, ...rest] = process.argv.slice(2);
  const packages = rest.flatMap((arg, index) => (rest[index - 1] === '--package' ? [arg] : []));
  const chosen = command === 'signing' ? () => signing() : command === 'play' ? () => play(packages) : undefined;

  if (!chosen) {
    console.error('key-check.cjs signing | play --package <id>');
    process.exit(2);
  }

  Promise.resolve()
    .then(chosen)
    .then(
      (code) => process.exit(code),
      (error) => {
        say('read', false, error.message);
        process.exit(1);
      },
    );
}
