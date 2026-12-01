import { useEffect, useMemo, useState } from 'react';

import projectText from '../../../locales/en-US/project.json';
import shellText from '../../../locales/en-US/shell.json';
import type { SetupFound, SetupKeys, SetupMac, SetupPlan, SetupPreview, WindowProject } from '../../modules/settings/api.ts';
import type { DetectedApp } from '../../project/detect.ts';
import { createT } from '../../shared/i18n.ts';
import './setup.css';

const t = createT(shellText);
const tp = createT(projectText);

const Steps = ['apps', 'mac', 'keys', 'versions', 'devices', 'review'] as const;

type Step = (typeof Steps)[number];

const NamePattern = /^[a-z][a-z0-9-]{0,39}$/;

const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The one Keylo key named for this project, when there is exactly one: `brume/android-signing`. */
const guess = (choices: readonly string[], slug: string): string | undefined => {
  const own = choices.filter((choice) => choice.startsWith(`${slug}/`));

  return own.length === 1 ? own[0] : undefined;
};

/** A problem of the file's, in the words `fluxon project` uses. */
const problemText = (code: string, values: Readonly<Record<string, string | number>>): string => {
  try {
    return (tp as (key: string, values?: Record<string, string | number>) => string)(`problems.${code}`, { ...values });
  } catch {
    return code;
  }
};

/**
 * The setup steps a tab shows for a folder with no fluxon.yaml (2026-12-01): `fluxon init`
 * on screen, in five steps, each filling in more of the file. The apps are found as `init`
 * finds them, the Mac is asked about the iOS ones, Keylo's keys can be named, the version's
 * place chosen, and the file is shown as it will be written, with what `fluxon project`
 * would say of it. Nothing is written until the last step; then the tab opens the project.
 */
export function SetupSteps({ project }: { readonly project: WindowProject }) {
  const [found, setFound] = useState<SetupFound | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('apps');
  const [apps, setApps] = useState<readonly DetectedApp[]>([]);
  const [included, setIncluded] = useState<Readonly<Record<string, boolean>>>({});
  const [name, setName] = useState(project.name);
  const [macRepo, setMacRepo] = useState('');
  const [mac, setMac] = useState<SetupMac | 'asking' | null>(null);
  const [keys, setKeys] = useState<SetupKeys | null>(null);
  const [marketing, setMarketing] = useState<string>('');
  const [numbers, setNumbers] = useState<'store' | 'file'>('store');

  // fluxon.yaml's devices: block. Rows are kept as typed; the plan takes the filled ones.
  const [links, setLinks] = useState<readonly { name: string; url: string }[]>([]);
  const [pushes, setPushes] = useState<readonly { name: string; file: string }[]>([]);
  const [typing, setTyping] = useState('');
  const [wear, setWear] = useState<{ phone: string; watch: string }>({ phone: '', watch: '' });
  const [preview, setPreview] = useState<SetupPreview | null>(null);
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);

  useEffect(() => {
    window.fluxon.settings.setupDetect().then(
      (result) => {
        setFound(result);
        setApps(result.apps);
        setName(result.name);
        setIncluded(Object.fromEntries(result.apps.map((app) => [app.key, true])));
        setMacRepo(result.macRepo ?? '');
        setMarketing(result.apps.find((app) => app.version)?.version ?? '');
        setWear({ phone: result.wear.phone ?? '', watch: result.wear.watch ?? '' });
      },
      (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)),
    );
    void window.fluxon.settings.setupKeys().then(setKeys).catch(() => setKeys({ keylo: false, signing: [], play: [], appStore: [] }));
  }, []);

  const chosen = useMemo(() => apps.filter((app) => included[app.key] !== false), [apps, included]);
  const devices = useMemo(
    () => ({
      links: links.filter((link) => link.name.trim() && link.url.trim()),
      pushes: pushes.filter((push) => push.name.trim() && push.file.trim()),
      typing: typing
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
      wear: { ...(wear.phone.trim() ? { phone: wear.phone.trim() } : {}), ...(wear.watch.trim() ? { watch: wear.watch.trim() } : {}) },
    }),
    [links, pushes, typing, wear],
  );
  const plan: SetupPlan = useMemo(() => ({ name, apps: chosen, ...(marketing ? { marketing } : {}), numbers, devices }), [name, chosen, marketing, numbers, devices]);

  // The first time Keylo's keys are known, the ones named for this project are chosen for it.
  const [guessed, setGuessed] = useState(false);

  useEffect(() => {
    if (guessed || !keys?.keylo || apps.length === 0) {
      return;
    }

    const slug = slugOf(name);
    const signing = guess(keys.signing, slug);
    const play = guess(keys.play, slug);
    const appStore = guess(keys.appStore, slug);

    setApps((list) =>
      list.map((app) => ({
        ...app,
        ...(app.android ? { android: { ...app.android, ...(signing ? { signingKeylo: signing } : {}), ...(play ? { playKeylo: play } : {}) } } : {}),
        ...(app.ios ? { ios: { ...app.ios, ...(appStore ? { appStoreKeylo: appStore } : {}) } } : {}),
      })),
    );
    setGuessed(true);
  }, [keys, apps.length, guessed, name]);

  useEffect(() => {
    if (step !== 'review') {
      return;
    }

    setPreview(null);
    void window.fluxon.settings.setupPreview(plan).then(setPreview, (reason: unknown) => setWriteError(reason instanceof Error ? reason.message : String(reason)));
  }, [step, plan]);

  const change = (key: string, update: (app: DetectedApp) => DetectedApp) => setApps((list) => list.map((app) => (app.key === key ? update(app) : app)));

  const keysOk = chosen.length > 0 && chosen.every((app) => NamePattern.test(app.key)) && new Set(chosen.map((app) => app.key)).size === chosen.length;
  const hasIos = chosen.some((app) => app.ios);
  const at = Steps.indexOf(step);

  const askMac = async () => {
    setMac('asking');

    try {
      const answer = await window.fluxon.settings.setupMac(chosen, macRepo.trim() || undefined);

      setMac(answer);

      if (answer.ok) {
        const byKey = new Map(answer.apps.map((app) => [app.key, app]));

        setApps((list) => list.map((app) => byKey.get(app.key) ?? app));
      }
    } catch (reason) {
      setMac({ ok: false, reason: reason instanceof Error ? reason.message : String(reason) });
    }
  };

  const write = async () => {
    setWriting(true);
    setWriteError(null);

    try {
      const result = await window.fluxon.settings.setupWrite(plan);

      // Written, the tab reloads onto the project; with errors, it says what they are.
      setPreview(result);
    } catch (reason) {
      setWriteError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setWriting(false);
    }
  };

  if (error) {
    return (
      <div className="setup">
        <p className="setup-problem" role="alert">
          {t('setup.readFailed', { error })}
        </p>
      </div>
    );
  }

  if (!found) {
    return (
      <div className="setup">
        <p className="setup-muted">{t('setup.reading')}</p>
      </div>
    );
  }

  const field = (label: string, value: string, onChange: (value: string) => void, hint?: string, invalid = false) => (
    <label className="setup-field">
      <span>{label}</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} aria-invalid={invalid || undefined} className={invalid ? 'invalid' : undefined} spellCheck={false} />
      {hint ? <span className="setup-hint">{hint}</span> : null}
    </label>
  );

  const keySelect = (label: string, choices: readonly string[], value: string | undefined, onChange: (value: string | undefined) => void) => (
    <label className="setup-field">
      <span>{label}</span>
      <select value={value ?? ''} onChange={(event) => onChange(event.target.value || undefined)} disabled={choices.length === 0}>
        <option value="">{choices.length === 0 ? t('setup.keys.none') : t('setup.keys.later')}</option>
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            keylo:{choice}
          </option>
        ))}
      </select>
    </label>
  );

  const body = () => {
    switch (step) {
      case 'apps':
        if (apps.length === 0) {
          return <p className="setup-problem">{t('setup.apps.none', { folder: found.folder })}</p>;
        }

        return (
          <>
            <header className="setup-head">
              <h2>{t('setup.apps.title', { count: apps.length })}</h2>
              <p>{t('setup.apps.lead')}</p>
            </header>
            {apps.map((app) => {
              const on = included[app.key] !== false;
              const clash = chosen.filter((other) => other.key === app.key).length > 1;

              return (
                <section key={app.root} className={on ? 'setup-card' : 'setup-card off'}>
                  <div className="setup-card-head">
                    <input
                      type="checkbox"
                      checked={on}
                      aria-label={t('setup.apps.include', { name: app.key })}
                      onChange={(event) => setIncluded((state) => ({ ...state, [app.key]: event.target.checked }))}
                    />
                    <span className="setup-app">{app.key}</span>
                    <span className="setup-tag">{tp(`framework.${app.framework}`)}</span>
                    <span className="setup-root">{app.root}</span>
                    <span className="setup-fill" />
                    {app.android ? <span className="setup-tag android">Android</span> : null}
                    {app.ios ? <span className="setup-tag ios">iOS</span> : null}
                  </div>
                  {on ? (
                    <div className="setup-grid">
                      {field(
                        t('setup.apps.key'),
                        app.key,
                        (value) => {
                          const next = value.toLowerCase();

                          setIncluded((state) => ({ ...state, [next]: true }));
                          change(app.key, (each) => ({ ...each, key: next }));
                        },
                        undefined,
                        !NamePattern.test(app.key) || clash,
                      )}
                      {app.android ? field(t('setup.apps.androidId'), app.android.id ?? '', (value) => change(app.key, (each) => ({ ...each, android: { ...each.android, id: value.trim() } }))) : null}
                      {app.android
                        ? field(
                            t('setup.apps.versionCodeBase'),
                            app.android.versionCodeBase ? String(app.android.versionCodeBase) : '',
                            (value) => {
                              const number = Number(value.replace(/[^0-9]/g, ''));
                              const { versionCodeBase: _dropped, ...rest } = app.android ?? {};

                              change(app.key, (each) => ({ ...each, android: number > 0 ? { ...rest, versionCodeBase: number } : rest }));
                            },
                            t('setup.apps.versionCodeBaseHint'),
                          )
                        : null}
                      {app.ios ? field(t('setup.apps.scheme'), app.ios.scheme ?? '', (value) => change(app.key, (each) => ({ ...each, ios: { ...each.ios, scheme: value.trim() } }))) : null}
                      {app.ios ? field(t('setup.apps.bundleId'), app.ios.id ?? '', (value) => change(app.key, (each) => ({ ...each, ios: { ...each.ios, id: value.trim() } }))) : null}
                      {app.ios ? (
                        <label className="setup-field">
                          <span>{t('setup.apps.team')}</span>
                          <select value={app.ios.team ?? ''} onChange={(event) => change(app.key, (each) => ({ ...each, ios: { ...each.ios, ...(event.target.value ? { team: event.target.value } : { team: undefined }) } }))}>
                            <option value="">{t('setup.apps.noTeam')}</option>
                            {[...new Set([...(app.ios.team ? [app.ios.team] : []), ...(app.ios.teams ?? []), ...(mac && mac !== 'asking' && mac.ok ? mac.teams : [])])].map((team) => (
                              <option key={team} value={team}>
                                {team}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              );
            })}
            {!keysOk ? <p className="setup-problem">{chosen.length === 0 ? t('setup.apps.needOne') : t('setup.apps.badKey')}</p> : null}
          </>
        );

      case 'mac':
        return (
          <>
            <header className="setup-head">
              <h2>{t('setup.mac.title')}</h2>
              <p>{hasIos ? t('setup.mac.lead') : t('setup.mac.noIos')}</p>
            </header>
            {hasIos ? (
              <section className="setup-card">
                <div className="setup-grid one">{field(t('setup.mac.repo'), macRepo, setMacRepo, t('setup.mac.repoHint'))}</div>
                <div className="setup-row">
                  <button type="button" className="setup-button" disabled={mac === 'asking'} onClick={() => void askMac()}>
                    {mac === 'asking' ? t('setup.mac.asking') : t('setup.mac.ask', { host: found.macHost })}
                  </button>
                </div>
                {mac && mac !== 'asking' ? (
                  mac.ok ? (
                    <p className="setup-good" role="status">
                      {t('setup.mac.found', { teams: mac.teams.length, keys: mac.appStoreKeys })}
                      {mac.checkout ? '' : ` ${t('setup.mac.noCheckout')}`}
                    </p>
                  ) : (
                    <p className="setup-problem" role="alert">
                      {t('setup.mac.failed', { reason: mac.reason })}
                    </p>
                  )
                ) : null}
              </section>
            ) : null}
          </>
        );

      case 'keys':
        return (
          <>
            <header className="setup-head">
              <h2>{t('setup.keys.title')}</h2>
              <p>{keys?.keylo === false ? t('setup.keys.noKeylo') : t('setup.keys.lead')}</p>
            </header>
            {keys?.keylo
              ? chosen.map((app) => (
                  <section key={app.key} className="setup-card">
                    <div className="setup-card-head">
                      <span className="setup-app">{app.key}</span>
                    </div>
                    <div className="setup-grid">
                      {app.android
                        ? keySelect(t('setup.keys.signing'), keys.signing, app.android.signingKeylo, (value) =>
                            change(app.key, (each) => ({ ...each, android: { ...each.android, signingKeylo: value } })),
                          )
                        : null}
                      {app.android
                        ? keySelect(t('setup.keys.play'), keys.play, app.android.playKeylo, (value) => change(app.key, (each) => ({ ...each, android: { ...each.android, playKeylo: value } })))
                        : null}
                      {app.ios
                        ? keySelect(t('setup.keys.appStore'), keys.appStore, app.ios.appStoreKeylo, (value) => change(app.key, (each) => ({ ...each, ios: { ...each.ios, appStoreKeylo: value } })))
                        : null}
                    </div>
                  </section>
                ))
              : null}
          </>
        );

      case 'versions': {
        const places = [...new Set(chosen.map((app) => app.version).filter((place): place is string => place !== undefined))];

        return (
          <>
            <header className="setup-head">
              <h2>{t('setup.versions.title')}</h2>
            </header>
            <fieldset className="setup-card setup-choices">
              <legend>{t('setup.versions.marketing')}</legend>
              {places.map((place) => (
                <label key={place} className="setup-choice">
                  <input type="radio" name="marketing" checked={marketing === place} onChange={() => setMarketing(place)} />
                  <code>{place}</code>
                </label>
              ))}
              <label className="setup-choice">
                <input type="radio" name="marketing" checked={marketing === ''} onChange={() => setMarketing('')} />
                <span>{t('setup.versions.noMarketing')}</span>
              </label>
              <p className="setup-hint">{t('setup.versions.marketingHint')}</p>
            </fieldset>
            <fieldset className="setup-card setup-choices">
              <legend>{t('setup.versions.numbers')}</legend>
              <label className="setup-choice">
                <input type="radio" name="numbers" checked={numbers === 'store'} onChange={() => setNumbers('store')} />
                <span>
                  {t('setup.versions.store')}
                  <span className="setup-hint">{t('setup.versions.storeHint')}</span>
                </span>
              </label>
              <label className="setup-choice">
                <input type="radio" name="numbers" checked={numbers === 'file'} onChange={() => setNumbers('file')} />
                <span>
                  {t('setup.versions.file')}
                  <span className="setup-hint">{t('setup.versions.fileHint')}</span>
                </span>
              </label>
            </fieldset>
          </>
        );
      }

      case 'devices': {
        const row = <T extends Record<string, string>>(list: readonly T[], set: (next: readonly T[]) => void, index: number, key: keyof T & string, value: string) =>
          set(list.map((each, at) => (at === index ? { ...each, [key]: value } : each)));
        const hasAndroid = chosen.some((app) => app.android);

        return (
          <>
            <header className="setup-head">
              <h2>{t('setup.devices.title')}</h2>
              <p>{t('setup.devices.lead')}</p>
            </header>

            <section className="setup-card">
              <div className="setup-card-head">
                <span className="setup-app">{t('setup.devices.links')}</span>
              </div>
              <p className="setup-hint">{t('setup.devices.linksHint')}</p>
              {links.map((link, index) => (
                <div key={index} className="setup-pair">
                  <input aria-label={t('setup.devices.name')} placeholder={t('setup.devices.linkName')} value={link.name} onChange={(event) => row(links, setLinks, index, 'name', event.target.value)} />
                  <input aria-label={t('setup.devices.url')} placeholder={t('setup.devices.linkUrl')} value={link.url} spellCheck={false} onChange={(event) => row(links, setLinks, index, 'url', event.target.value)} />
                  <button type="button" className="setup-remove" aria-label={t('setup.devices.remove')} onClick={() => setLinks(links.filter((_, at) => at !== index))}>
                    ×
                  </button>
                </div>
              ))}
              <div className="setup-row">
                <button type="button" className="setup-button" onClick={() => setLinks([...links, { name: '', url: '' }])}>
                  {t('setup.devices.addLink')}
                </button>
              </div>
            </section>

            <section className="setup-card">
              <div className="setup-card-head">
                <span className="setup-app">{t('setup.devices.pushes')}</span>
              </div>
              <p className="setup-hint">{t('setup.devices.pushesHint')}</p>
              {pushes.map((push, index) => (
                <div key={index} className="setup-pair">
                  <input aria-label={t('setup.devices.name')} placeholder={t('setup.devices.pushName')} value={push.name} onChange={(event) => row(pushes, setPushes, index, 'name', event.target.value)} />
                  <input aria-label={t('setup.devices.file')} placeholder={t('setup.devices.pushFile')} value={push.file} spellCheck={false} onChange={(event) => row(pushes, setPushes, index, 'file', event.target.value)} />
                  <button type="button" className="setup-remove" aria-label={t('setup.devices.remove')} onClick={() => setPushes(pushes.filter((_, at) => at !== index))}>
                    ×
                  </button>
                </div>
              ))}
              <div className="setup-row">
                <button type="button" className="setup-button" onClick={() => setPushes([...pushes, { name: '', file: '' }])}>
                  {t('setup.devices.addPush')}
                </button>
              </div>
            </section>

            <section className="setup-card">
              <label className="setup-field">
                <span className="setup-app">{t('setup.devices.typing')}</span>
                <span className="setup-hint">{t('setup.devices.typingHint')}</span>
                <textarea rows={4} value={typing} spellCheck={false} onChange={(event) => setTyping(event.target.value)} />
              </label>
            </section>

            {hasAndroid ? (
              <section className="setup-card">
                <div className="setup-card-head">
                  <span className="setup-app">{t('setup.devices.wear')}</span>
                </div>
                <p className="setup-hint">{found.wear.phone || found.wear.watch ? t('setup.devices.wearFound') : t('setup.devices.wearHint')}</p>
                <div className="setup-grid">
                  {field(t('setup.devices.wearPhone'), wear.phone, (value) => setWear({ ...wear, phone: value.trim() }))}
                  {field(t('setup.devices.wearWatch'), wear.watch, (value) => setWear({ ...wear, watch: value.trim() }))}
                </div>
              </section>
            ) : null}
          </>
        );
      }

      case 'review': {
        const errors = preview?.problems.filter((problem) => problem.severity === 'error') ?? [];
        const warnings = preview?.problems.filter((problem) => problem.severity === 'warning') ?? [];

        return (
          <div className="setup-review">
            <section className="setup-file">
              <header className="setup-head row">
                <h2>{t('setup.review.title')}</h2>
                {preview ? <span className={errors.length > 0 ? 'setup-bad' : 'setup-good'}>{errors.length > 0 ? t('setup.review.errors') : t('setup.review.clean')}</span> : null}
              </header>
              <pre className="setup-yaml">{preview?.text ?? ''}</pre>
            </section>
            <aside className="setup-side">
              {[...errors, ...warnings].length > 0 ? (
                <ul className="setup-problems">
                  {[...errors, ...warnings].map((problem, index) => (
                    <li key={index} className={problem.severity}>
                      <span className="setup-line">{t('setup.review.line', { line: problem.line })}</span> {problemText(problem.code, problem.values)}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="setup-hint">{t('setup.review.where', { file: `${found.folder}\\fluxon.yaml` })}</p>
              {writeError ? (
                <p className="setup-problem" role="alert">
                  {t('setup.review.writeFailed', { error: writeError })}
                </p>
              ) : null}
              <button type="button" className="setup-button primary" disabled={!preview || errors.length > 0 || writing} onClick={() => void write()}>
                {writing ? t('setup.review.writing') : t('setup.review.write', { name })}
              </button>
            </aside>
          </div>
        );
      }
    }
  };

  return (
    <div className="setup">
      <nav className="setup-steps" aria-label={t('setup.stepsLabel')}>
        <p className="setup-folder">{found.folder}</p>
        <h1>{t('setup.title', { name })}</h1>
        <ol>
          {Steps.map((each, index) => (
            <li key={each}>
              <button type="button" className={each === step ? 'setup-step current' : 'setup-step'} aria-current={each === step ? 'step' : undefined} disabled={!keysOk && index > 0} onClick={() => setStep(each)}>
                <span className={index < at ? 'setup-num done' : each === step ? 'setup-num current' : 'setup-num'}>{index < at ? '✓' : index + 1}</span>
                {t(`setup.steps.${each}`)}
              </button>
            </li>
          ))}
        </ol>
        <p className="setup-hint">{t('setup.lead')}</p>
      </nav>
      <main className="setup-main">
        {body()}
        {step !== 'review' ? (
          <div className="setup-actions">
            {at > 0 ? (
              <button type="button" className="setup-button" onClick={() => setStep(Steps[at - 1] as Step)}>
                {t('setup.back')}
              </button>
            ) : null}
            <button type="button" className="setup-button primary" disabled={!keysOk} onClick={() => setStep(Steps[at + 1] as Step)}>
              {t('setup.next')}: {t(`setup.steps.${Steps[at + 1] as Step}`)}
            </button>
          </div>
        ) : (
          <div className="setup-actions">
            <button type="button" className="setup-button" onClick={() => setStep('devices')}>
              {t('setup.back')}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
