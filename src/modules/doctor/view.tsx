import { useCallback, useEffect, useState } from 'react';
import { FluxSpinner } from '../../ui/FluxSpinner.tsx';

import doctorText from '../../../locales/en-US/doctor.json';
import { createT } from '../../shared/i18n.ts';
import type { MachineId } from '../../shared/types.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { message, type ModuleView } from '../../ui/module.ts';
import { common } from '../../ui/text.ts';
import type { Check, CheckId, CheckStatus } from './api.ts';
import './doctor.css';

const t = createT(doctorText);

/** A check's name, with the version when the project pins its Flutter. */
const labelOf = (check: Check): string =>
  check.pinned && (check.id === 'flutter' || check.id === 'macFlutter') ? t(`checks.${check.id}.labelPinned`, { version: check.pinned }) : t(`checks.${check.id}.label`);

/**
 * What to do about a check that isn't OK; a pinned Flutter says which version, and a
 * project with no Mac checkout (a warning with no path) is told to set one.
 */
const hintOf = (check: Check): string =>
  check.pinned && (check.id === 'flutter' || check.id === 'macFlutter')
    ? t(`checks.${check.id}.hintPinned`, { version: check.pinned })
    : check.id === 'macRepo' && check.value === undefined
      ? t('checks.macRepo.hintNotSet')
      : t(`checks.${check.id}.hint`);

const Machines: readonly MachineId[] = ['local', 'mac'];

/*
 * Stroke paths on a 24-unit grid. The status of a check is said by its icon and its
 * colour together, never by colour alone.
 */
const StatusGlyph: Record<CheckStatus, string> = {
  ok: 'M20 6 9 17l-5-5',
  warn: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  missing: 'M18 6 6 18M6 6l12 12',
  // A dash: not here, and not needed by this project.
  optional: 'M6 12h12',
};

const MachineGlyph: Record<MachineId, string> = {
  // A desktop: this PC.
  local: 'M3 4h18v12H3zM8 20h8M12 16v4',
  // A laptop: the MacBook.
  mac: 'M4 5h16v10H4zM2 19h20',
};

const Refresh = 'M21 12a9 9 0 1 1-2.64-6.36M21 4v5h-5';

function Glyph({ path, size = 16, className }: { readonly path: string; readonly size?: number; readonly className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

/**
 * What each machine has, and what it lacks (2026-10-08 layout): a summary across the
 * top, the two machines side by side, and per check a status icon, its name and the
 * fact it found, with the way to fix it beneath when it is not OK. It was a single
 * column of badges and prose that read as a log rather than as an answer.
 */
function Doctor() {
  const [checks, setChecks] = useState<readonly Check[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<CheckId | null>(null);
  const [output, setOutput] = useState<Partial<Record<CheckId, readonly string[]>>>({});
  const [outcome, setOutcome] = useState<Partial<Record<CheckId, string>>>({});

  useEffect(
    () =>
      window.fluxon.doctor.onInstallOutput(({ id, line }) => {
        if (line.trim() !== '') {
          setOutput((before) => ({ ...before, [id]: [...(before[id] ?? []), line].slice(-6) }));
        }
      }),
    [],
  );

  const run = useCallback(async () => {
    setRunning(true);
    setError(null);

    try {
      setChecks(await window.fluxon.doctor.run());
    } catch (caught) {
      setError(message(caught));
    } finally {
      setRunning(false);
    }
  }, []);

  useEffect(() => {
    void run();
  }, [run]);

  // A command asks first, naming exactly what runs; a page just opens in the browser.
  const install = async (check: Check) => {
    const name = labelOf(check);
    const confirm =
      check.install?.kind === 'run' && check.install.licenses
        ? 'install.confirmLicenses'
        : check.install?.kind === 'run' && check.install.fvm
          ? check.machine === 'mac'
            ? 'install.confirmFvmMac'
            : 'install.confirmFvm'
          : check.machine === 'mac'
            ? 'install.confirmMac'
            : 'install.confirm';

    if (check.install?.kind === 'run' && !(await askConfirm(t(confirm, { name, command: check.install.line }), { danger: false }))) {
      return;
    }

    setInstalling(check.id);
    setOutput((before) => ({ ...before, [check.id]: [] }));
    setOutcome((before) => ({ ...before, [check.id]: '' }));

    try {
      const result = await window.fluxon.doctor.install(check.id);

      if (result.kind === 'run') {
        setOutcome((before) => ({ ...before, [check.id]: result.code === 0 ? t(check.install?.kind === 'run' && check.install.licenses ? 'install.licensed' : 'install.done', { name }) : t('install.failed', { name, code: result.code }) }));
        await run();
      }
    } catch (caught) {
      setOutcome((before) => ({ ...before, [check.id]: message(caught) }));
    } finally {
      setInstalling(null);
    }
  };

  // A tool this project doesn't need is shown, never counted as something to fix.
  const failing = checks?.filter((check) => check.status !== 'ok' && check.status !== 'optional').length ?? 0;

  return (
    <div className="doctor">
      <header className={`doctor-summary ${checks === null ? 'pending' : failing === 0 ? 'ok' : 'warn'}`}>
        {running ? <FluxSpinner size={22} /> : <Glyph size={22} path={checks === null ? Refresh : failing === 0 ? StatusGlyph.ok : StatusGlyph.warn} />}
        <div className="grow">
          <strong>
            {checks === null
              ? t('running')
              : failing === 0
                ? t('summary.allGood')
                : failing === 1
                  ? t('summary.one')
                  : t('summary.other', { count: failing })}
          </strong>
          <div className="muted small">{t('intro')}</div>
        </div>
        <button className="doctor-rerun" onClick={() => void run()} disabled={running} aria-label={t('run')} data-tip={t('run')}>
          {running ? <FluxSpinner size={16} /> : <Glyph path={Refresh} />}
        </button>
      </header>

      {error && <p className="problem">{common('error', { error })}</p>}

      <div className="doctor-machines">
        {Machines.map((machine) => {
          const mine = checks?.filter((check) => check.machine === machine) ?? [];

          return (
            <section key={machine} className="doctor-machine">
              <h2>
                <Glyph path={MachineGlyph[machine]} size={18} />
                {common(`machines.${machine}`)}
              </h2>
              {mine.map((check) => (
                <div key={check.id} className={`doctor-check ${check.status}`}>
                  <span className={`doctor-status ${check.status}`} data-tip={t(`status.${check.status}`)}>
                    <Glyph path={StatusGlyph[check.status]} size={14} />
                  </span>
                  <span className="name">{labelOf(check)}</span>
                  {check.value && <code className="value" data-tip={check.value}>{check.value}</code>}
                  {check.status !== 'ok' && <p className="fix">{hintOf(check)}</p>}
                  {check.install ? (
                    <div className="doctor-install">
                      <button
                        type="button"
                        className="doctor-install-button"
                        disabled={installing !== null}
                        data-tip={check.install.kind === 'run' ? check.install.line : check.install.url}
                        data-tip-hint={t(
                          check.install.kind === 'run'
                            ? check.install.licenses
                              ? 'install.hintLicenses'
                              : check.install.fvm
                              ? check.machine === 'mac'
                                ? 'install.hintFvmMac'
                                : 'install.hintFvm'
                              : check.machine === 'mac'
                                ? 'install.hintMac'
                                : 'install.hint'
                            : 'install.pageHint',
                        )}
                        onClick={() => void install(check)}
                      >
                        {installing === check.id ? <FluxSpinner size={14} /> : null}
                        {t(installing === check.id ? 'install.running' : check.install.kind === 'run' ? (check.install.licenses ? 'install.licenses' : 'install.run') : 'install.page')}
                      </button>
                      {outcome[check.id] ? <span className="doctor-install-outcome" role="status">{outcome[check.id]}</span> : null}
                    </div>
                  ) : outcome[check.id] ? (
                    <div className="doctor-install">
                      <span className="doctor-install-outcome" role="status">{outcome[check.id]}</span>
                    </div>
                  ) : null}
                  {(output[check.id]?.length ?? 0) > 0 && (installing === check.id || outcome[check.id]) ? <pre className="doctor-install-log">{output[check.id]?.join('\n')}</pre> : null}
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** A clipboard with a tick: what is installed, checked off. */
const Icon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="4" width="14" height="17" rx="2" />
    <path d="M9 4V3h6v1" />
    <path d="m9 13 2 2 4-4" />
  </svg>
);

export const doctorView: ModuleView = {
  title: t('title'),
  icon: Icon,
  View: Doctor,
};
