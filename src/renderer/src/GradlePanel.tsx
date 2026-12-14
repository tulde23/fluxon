import { useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import type { GradleDaemon } from '../../modules/builds/api.ts';
import type { SystemSample } from '../../modules/settings/api.ts';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import './gradle.css';

const t = createT(shellText);

/** How often the drawer reads the daemons while it is open (StatusBar.tsx). */
export const GradleOpenRefreshMs = 2_000;

const GiB = 1024 ** 3;

const size = (mb: number) => (mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);
const percent = (value: number) => `${value < 10 ? value.toFixed(1) : Math.round(value)}%`;

const duration = (seconds: number) => {
  const minutes = Math.floor(seconds / 60);

  if (minutes < 1) {
    return `${seconds} s`;
  }

  if (minutes < 60) {
    return `${minutes} min`;
  }

  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

const nameOf = (daemon: GradleDaemon) =>
  daemon.kind === 'kotlin' ? t('gradle.kotlin') : daemon.version ? t('gradle.gradleVersion', { version: daemon.version }) : t('gradle.gradle');

/**
 * The Gradle and Kotlin daemons on this PC (2026-12-14 redesign, artboard "Fluxon: Gradle
 * daemons panel"): how many, their CPU and memory against the whole PC, then a row each with
 * a minute of CPU, its memory, whether it works or idles, and Stop. Stop idle and Stop all
 * below. While a build runs here, a daemon it may be using is locked (daemonStats.ts), and
 * main refuses it too.
 */
export function GradlePanel({
  daemons,
  building,
  system,
  onChanged,
}: {
  readonly daemons: readonly GradleDaemon[];
  readonly building: boolean;
  readonly system: readonly SystemSample[];
  readonly onChanged: () => void;
}) {
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const stop = async (pids: readonly number[]) => {
    setWorking(true);
    setNote(null);

    try {
      const stopped = await window.fluxon.builds.stopGradle(pids);

      setNote(stopped === 1 ? t('gradle.stopped.one') : t('gradle.stopped.other', { count: stopped }));
    } catch (error) {
      setNote(message(error));
    } finally {
      setWorking(false);
      onChanged();
    }
  };

  const now = system.at(-1);
  const heldMb = daemons.reduce((total, daemon) => total + daemon.memoryMb, 0);
  const heldBytes = heldMb * 1024 * 1024;
  const cpu = daemons.reduce((total, daemon) => total + (daemon.cpuPercent ?? 0), 0);
  const free = daemons.filter((daemon) => !daemon.locked);
  const idle = free.filter((daemon) => !daemon.busy);
  const share = (bytes: number) => (now ? `${Math.min(100, (bytes / now.memoryTotal) * 100).toFixed(1)}%` : '0%');

  return (
    <div className="gradle-panel">
      <p className="muted small">{t('gradle.lead')}</p>

      <div className="gradle-tiles">
        <div className="gradle-tile">
          <span>{t('gradle.tiles.running')}</span>
          <strong>{daemons.length}</strong>
          <span>
            {t('gradle.tiles.runningSub', {
              gradle: daemons.filter((daemon) => daemon.kind === 'gradle').length,
              kotlin: daemons.filter((daemon) => daemon.kind === 'kotlin').length,
            })}
          </span>
        </div>
        <div className="gradle-tile">
          <span>{t('gradle.tiles.cpu')}</span>
          <strong className="cpu">{percent(cpu)}</strong>
          <span>{t('gradle.tiles.cpuSub', { cores: now?.cores.length ?? '?' })}</span>
        </div>
        <div className="gradle-tile">
          <span>{t('gradle.tiles.memory')}</span>
          <strong className="memory">{size(heldMb)}</strong>
          <span>{now ? t('gradle.tiles.memorySub', { share: share(heldBytes), total: `${Math.round(now.memoryTotal / GiB)} GB` }) : ''}</span>
        </div>
      </div>

      {now ? (
        <div className="gradle-memory">
          <div className="gradle-memory-head">
            <span>{t('gradle.memoryBar.title')}</span>
            <span>{t('gradle.memoryBar.detail', { used: `${(now.memoryUsed / GiB).toFixed(1)} GB`, daemons: size(heldMb) })}</span>
          </div>
          <div className="gradle-memory-bar" role="img" aria-label={t('gradle.memoryBar.detail', { used: `${(now.memoryUsed / GiB).toFixed(1)} GB`, daemons: size(heldMb) })}>
            <span className="other" style={{ width: share(Math.max(0, now.memoryUsed - heldBytes)) }} />
            <span className="daemons" style={{ width: share(heldBytes) }} />
          </div>
          <div className="gradle-legend">
            <span>
              <i className="other" />
              {t('gradle.memoryBar.other')}
            </span>
            <span>
              <i className="daemons" />
              {t('gradle.memoryBar.daemons')}
            </span>
          </div>
        </div>
      ) : null}

      {building ? (
        <p className="gradle-building" role="status">
          {t('gradle.building')}
        </p>
      ) : null}

      {daemons.length === 0 ? (
        <p className="gradle-none">{t('gradle.none')}</p>
      ) : (
        <div className="gradle-table-box">
          <table className="gradle-table">
            <thead>
              <tr>
                <th scope="col">{t('gradle.columns.daemon')}</th>
                <th scope="col">{t('gradle.columns.cpu')}</th>
                <th scope="col">{t('gradle.columns.memory')}</th>
                <th scope="col">{t('gradle.columns.state')}</th>
                <th scope="col" className="end">
                  <span className="visually-hidden">{t('gradle.columns.stop')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {daemons.map((daemon) => (
                <DaemonRow key={daemon.pid} daemon={daemon} disabled={working} onStop={() => void stop([daemon.pid])} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {note ? (
        <p className="small" role="status">
          {note}
        </p>
      ) : null}

      <div className="gradle-foot">
        <span className="muted small">{t('gradle.updates')}</span>
        <div className="drawer-actions">
          <IconButton label={t('gradle.stopIdle', { count: idle.length })} path={Glyphs.stop} disabled={working || idle.length === 0} onClick={() => void stop(idle.map((daemon) => daemon.pid))} />
          <IconButton
            tone="primary"
            label={building ? t('gradle.stopAllFree') : t('gradle.stopAll')}
            path={Glyphs.stopAll}
            disabled={working || free.length === 0}
            onClick={() => void stop(free.map((daemon) => daemon.pid))}
          />
        </div>
      </div>
    </div>
  );
}

function DaemonRow({ daemon, disabled, onStop }: { readonly daemon: GradleDaemon; readonly disabled: boolean; readonly onStop: () => void }) {
  const name = nameOf(daemon);
  const started = daemon.startedAt ? new Date(daemon.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '?';
  const cpu = daemon.cpuPercent === null ? '–' : percent(daemon.cpuPercent);
  const state = daemon.busy ? t('gradle.state.working') : daemon.idleSeconds === null || daemon.cpuPercent === null ? t('gradle.state.new') : t('gradle.state.idle');
  const stateSub = daemon.locked
    ? t('gradle.state.inUse')
    : daemon.idleSeconds !== null && daemon.cpuPercent !== null
      ? t(daemon.idleAtLeast ? 'gradle.state.idleAtLeast' : 'gradle.state.idleFor', { time: duration(daemon.idleSeconds) })
      : '';

  return (
    <tr>
      <th scope="row">
        <div className="gradle-who">
          <span className={`gradle-icon ${daemon.kind}`} aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d={daemon.kind === 'kotlin' ? 'M4 4h16L4 20h16M4 4v16' : 'M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10'} />
            </svg>
          </span>
          <span>
            <strong>{name}</strong>
            <span className="gradle-meta">{t('gradle.meta', { pid: daemon.pid, time: started, threads: daemon.threads ?? '?' })}</span>
          </span>
        </div>
      </th>
      <td>
        <div className="gradle-cpu">
          <Spark values={daemon.history} label={t('gradle.cpuLabel', { cpu })} />
          <strong>{cpu}</strong>
        </div>
      </td>
      <td>
        <strong className="gradle-num">{size(daemon.memoryMb)}</strong>
        <span className="gradle-mem-bar">
          <span style={{ width: `${Math.min(100, (daemon.memoryMb / 2048) * 100)}%` }} />
        </span>
      </td>
      <td>
        <span className={daemon.busy ? 'gradle-state busy' : 'gradle-state'}>
          <i aria-hidden="true" />
          {state}
        </span>
        {stateSub ? <span className="gradle-meta">{stateSub}</span> : null}
      </td>
      <td className="end">
        <button
          type="button"
          className="gradle-stop"
          disabled={disabled || daemon.locked}
          onClick={onStop}
          aria-label={daemon.locked ? t('gradle.lockedOne', { name }) : t('gradle.stopOne', { name, pid: daemon.pid })}
          data-tip={daemon.locked ? t('gradle.lockedOne', { name }) : undefined}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <rect x="5" y="5" width="14" height="14" rx="2" />
          </svg>
          {t('gradle.stop')}
        </button>
      </td>
    </tr>
  );
}

/** A minute of CPU, scaled to its own peak (at least 5% of the PC) so an idle one stays flat. */
function Spark({ values, label }: { readonly values: readonly number[]; readonly label: string }) {
  const W = 96;
  const H = 28;
  const top = Math.max(5, ...values);
  const points = values.map((value, index) => `${((index / Math.max(1, values.length - 1)) * W).toFixed(1)},${(H - 2 - (value / top) * (H - 4)).toFixed(1)}`);
  const line = points.length > 1 ? `M${points.join(' L')}` : '';

  return (
    <svg className="gradle-spark" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {line ? <path className="area" d={`${line} L${W},${H} L0,${H} Z`} /> : null}
      {line ? <path className="line" d={line} /> : <path className="line" d={`M0,${H - 2} L${W},${H - 2}`} opacity="0.3" />}
    </svg>
  );
}
