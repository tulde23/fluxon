import { type ReactNode, useCallback, useEffect, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import { shortCommit, type CodeState, type GradleDaemon, type Job } from '../../modules/builds/api.ts';
import type { UpdateState, WindowProject } from '../../modules/settings/api.ts';
import type { SettingsSection } from '../../modules/settings/view.tsx';
import type { DeviceList } from '../../shared/types.ts';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { message } from '../../ui/module.ts';
import testsText from '../../../locales/en-US/tests.json';
import { batchCounts, batchesOf } from '../../modules/tests/model.ts';
import { openModule } from '../../ui/navigate.ts';
import { CheckoutPanel } from './BranchBar.tsx';
import { Drawer } from './Drawer.tsx';
import { SystemItem, SystemPanel, useSystemMonitor } from './SystemMonitor.tsx';

const t = createT(shellText);
const testsT = createT(testsText);

/** How often the machines, the code, the devices and Gradle are read again. Builds push their own. */
const RefreshMs = 30_000;

type Panel = 'builds' | 'gradle' | 'checkout' | 'system' | null;

/**
 * A thin bar along the bottom saying how things stand, whichever module is open
 * (2026-10-08): whether this PC and the Mac answer, whether they hold the same code,
 * how many devices are running, whether Metro is up, how many Gradle daemons sit
 * idle, and what is building.
 *
 * Three of its items open a panel from the right for a closer look: the tab's checkout,
 * with Pull and Switch (2026-12-01); the builds of this session; and the Gradle daemons,
 * with a way to stop chosen ones. Everything else is
 * done on its own tab. It reads the calls those tabs make, and it never stops the
 * window opening: a call that fails shows as unknown.
 *
 * The code comparison is the one that earned it. "Would the Mac build what this PC
 * has?" was answered only on Builds, and wrongly for a while (two lengths of the same
 * short commit id, #365); here it is in view while choosing what to run.
 */
/** How long after a tab opens its status bar asks Doctor, behind the first paint and the device list. */
const DoctorFirstMs = 8_000;

export function StatusBar({
  project,
  onOpenBuilds,
  onOpenSettings,
}: {
  readonly project: WindowProject | null;
  readonly onOpenBuilds: () => void;
  readonly onOpenSettings: (section?: SettingsSection) => void;
}) {
  const [devices, setDevices] = useState<DeviceList | null>(null);
  const [code, setCode] = useState<readonly CodeState[] | null>(null);
  const [metro, setMetro] = useState<boolean | null>(null);
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  const [daemons, setDaemons] = useState<readonly GradleDaemon[] | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const system = useSystemMonitor();
  const [update, setUpdate] = useState<UpdateState | null>(null);

  // Doctor lives in Settings now (2026-12-11), so the bar says when it found something to fix:
  // its own check a little after the tab opens, then every run, from any tab, of this project.
  const [doctorFailing, setDoctorFailing] = useState(0);

  useEffect(() => {
    if (!project || project.setup) {
      return;
    }

    const off = window.fluxon.events.on('doctor.checked', ({ root, failing }) => {
      if (root.toLowerCase() === project.root.toLowerCase()) {
        setDoctorFailing(failing);
      }
    });
    const first = setTimeout(() => void window.fluxon.doctor.run().catch(() => undefined), DoctorFirstMs);

    return () => {
      off();
      clearTimeout(first);
    };
  }, [project?.root, project?.setup]); // eslint-disable-line react-hooks/exhaustive-deps
  const [version, setVersion] = useState<string | null>(null);
  const [tests, setTests] = useState<{ passed: number; failed: number; flaky: number } | null>(null);

  // The project's newest test run, across its devices (the Tests tab's batch): re-read when a test job ends.
  useEffect(() => {
    const read = () =>
      void window.fluxon.tests
        .history()
        .then((runs) => {
          const newest = batchesOf(runs.filter((run) => run.status !== 'running'))[0];

          setTests(newest && newest.runs.some((run) => run.cases.length > 0) ? batchCounts(newest) : null);
        })
        .catch(() => undefined);

    read();

    return window.fluxon.events.on('job.changed', (job) => {
      if (job.run?.kind === 'test' && job.status !== 'running') {
        read();
      }
    });
  }, []);

  // A newer Fluxon on GitHub (settings/update.ts): main looks on its own and says so.
  useEffect(() => {
    void window.fluxon.settings.version().then(setVersion).catch(() => undefined);
    void window.fluxon.settings.checkUpdate().then(setUpdate).catch(() => undefined);

    return window.fluxon.events.on('update.checked', setUpdate);
  }, []);

  const readDaemons = useCallback(() => {
    void window.fluxon.builds.gradleDaemons().then(setDaemons).catch(() => setDaemons(null));
  }, []);

  useEffect(() => {
    let live = true;

    const refresh = () => {
      void window.fluxon.devices.list().then((list) => live && setDevices(list)).catch(() => undefined);
      void window.fluxon.builds.code().then((states) => live && setCode(states)).catch(() => undefined);
      void window.fluxon.devices.metroStatus().then((status) => live && setMetro(status.running)).catch(() => undefined);
      readDaemons();
    };

    refresh();
    const timer = setInterval(refresh, RefreshMs);

    void window.fluxon.builds.jobs().then((all) => live && setJobs(all)).catch(() => undefined);

    // A job reports every change of its own, so this follows builds without polling,
    // and a finished build is when Gradle's daemons are worth counting again.
    const off = window.fluxon.events.on('job.changed', (job) => {
      setJobs((previous) => [...previous.filter((other) => other.id !== job.id), job]);

      if (job.status !== 'running') {
        readDaemons();
      }
    });

    // Another window or a terminal changed something this bar shows: look now, not at the next tick.
    const offDevices = window.fluxon.events.on('devices.changed', () => {
      void window.fluxon.devices.list().then((list) => live && setDevices(list)).catch(() => undefined);
    });
    const offSettings = window.fluxon.events.on('settings.changed', ({ keys }) => {
      if (keys.some((key) => key === 'repo' || key === 'macHost' || key === 'macRepo')) {
        refresh();
      }
    });

    return () => {
      live = false;
      clearInterval(timer);
      off();
      offDevices();
      offSettings();
    };
  }, [readDaemons]);

  const machine = (id: 'local' | 'mac') => devices?.machines.find((m) => m.id === id);
  const running = devices?.devices.filter((device) => device.state === 'running').length ?? null;

  const local = code?.find((state) => state.machine === 'local');
  const mac = code?.find((state) => state.machine === 'mac');
  const sameCode = local?.commit && mac?.commit
    ? local.commit === mac.commit && local.branch === mac.branch
    : null;

  const newestFirst = [...jobs].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  const active = newestFirst.filter((job) => job.status === 'running');
  const last = newestFirst[0];

  return (
    <>
      <footer className="statusbar" role="status">
        <Item tone={tone(machine('local')?.reachable)}>{t('status.pc')}</Item>
        <Item tone={tone(machine('mac')?.reachable)} title={machine('mac')?.error}>{t('status.mac')}</Item>

        {local?.commit ? (
          <Item tone={sameCode === false ? 'warn' : 'plain'} title={project ? t('status.checkoutHint') : undefined} onClick={project ? () => setPanel('checkout') : undefined}>
            {/* The branch glyph says this one opens the checkout: without it nobody found the panel. */}
            <svg className="status-glyph" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="4" cy="4" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="4" cy="12" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="12" cy="6" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M4 6v4M12 8c0 2-3 2-6.5 3" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            {sameCode === false
              ? t('status.codeDiffers', { pc: shortCommit(local.commit), mac: shortCommit(mac?.commit) })
              : t('status.code', { branch: local.branch ?? '?', commit: shortCommit(local.commit) })}
          </Item>
        ) : null}

        {running === null ? null : (
          <Item tone="plain">{running === 1 ? t('status.devices.one') : t('status.devices.other', { count: running })}</Item>
        )}

        {metro === null ? null : <Item tone={metro ? 'ok' : 'plain'}>{metro ? t('status.metroOn') : t('status.metroOff')}</Item>}

        {daemons && daemons.length > 0 ? (
          <Item tone="plain" onClick={() => setPanel('gradle')}>
            {daemons.length === 1 ? t('status.gradle.one') : t('status.gradle.other', { count: daemons.length })}
          </Item>
        ) : null}

        {tests ? (
          <Item tone={tests.failed > 0 ? 'danger' : tests.flaky > 0 ? 'warn' : 'ok'} title={testsT('status.lastRunHint')} onClick={() => openModule({ id: 'tests' })}>
            {testsT('status.lastRun', tests)}
          </Item>
        ) : null}

        <span className="statusbar-spacer" />

        <SystemItem samples={system} onOpen={() => setPanel('system')} />

        {doctorFailing > 0 ? (
          <Item tone="warn" title={t('status.doctorHint')} onClick={() => onOpenSettings('doctor')}>
            {doctorFailing === 1 ? t('status.doctor.one') : t('status.doctor.other', { count: doctorFailing })}
          </Item>
        ) : null}

        {version ? (
          <Item tone="plain" title={t('status.versionHint')} onClick={onOpenSettings}>
            {t('status.version', { version })}
          </Item>
        ) : null}

        {update?.available && update.latest ? (
          <Item tone="ok" title={t('status.updateHint')} onClick={onOpenSettings}>
            {t('status.update', { version: update.latest })}
          </Item>
        ) : null}

        <Item
          tone={active.length > 0 ? 'busy' : !last ? 'plain' : last.status === 'succeeded' ? 'ok' : last.status === 'failed' ? 'danger' : 'plain'}
          onClick={() => setPanel('builds')}
        >
          {active.length === 1
            ? t('status.building.one', { command: active[0]?.command ?? '' })
            : active.length > 1
              ? t('status.building.other', { count: active.length })
              : !last
                ? t('status.idle')
                : last.status === 'failed'
                  ? t('status.last.failed')
                  : last.status === 'cancelled'
                    ? t('status.last.cancelled')
                    : t('status.last.succeeded')}
        </Item>
      </footer>

      {project ? (
        <Drawer open={panel === 'checkout'} title={t('status.checkoutTitle')} onClose={() => setPanel(null)}>
          <CheckoutPanel project={project} />
        </Drawer>
      ) : null}

      <Drawer open={panel === 'builds'} title={t('builds.title')} onClose={() => setPanel(null)}>
        <BuildList
          jobs={newestFirst}
          onOpen={() => {
            setPanel(null);
            onOpenBuilds();
          }}
        />
      </Drawer>

      <Drawer open={panel === 'system'} title={t('system.title')} onClose={() => setPanel(null)}>
        <SystemPanel samples={system} />
      </Drawer>

      <Drawer open={panel === 'gradle'} title={t('gradle.title')} onClose={() => setPanel(null)}>
        <GradlePanel daemons={daemons ?? []} building={active.length > 0} onChanged={readDaemons} />
      </Drawer>
    </>
  );
}

/** Every build this session, newest first. A row opens the Builds tab, where its console is. */
function BuildList({ jobs, onOpen }: { readonly jobs: readonly Job[]; readonly onOpen: () => void }) {
  if (jobs.length === 0) {
    return <p className="muted">{t('builds.none')}</p>;
  }

  return (
    <ul className="drawer-list">
      {jobs.map((job) => (
        <li key={job.id}>
          <button className="drawer-row" onClick={onOpen}>
            <span className={`status-item ${jobTone(job)}`}>
              <span className="status-dot" aria-hidden="true" />
              {job.status === 'running'
                ? t('builds.status.running')
                : job.status === 'succeeded'
                  ? t('builds.status.succeeded')
                  : job.status === 'failed'
                    ? t('builds.status.failed')
                    : t('builds.status.cancelled')}
            </span>
            <code className="drawer-command">{job.command}</code>
            <span className="muted small">
              {t('builds.when', {
                machine: job.machine === 'mac' ? t('status.mac') : t('status.pc'),
                time: new Date(job.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              })}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * The Gradle and Kotlin daemons on this PC, each with a box, and a way to stop the
 * chosen ones or all of them. Refused, and said, while a build on this PC is running:
 * stopping a daemon a build is using kills the build halfway.
 */
function GradlePanel({
  daemons,
  building,
  onChanged,
}: {
  readonly daemons: readonly GradleDaemon[];
  readonly building: boolean;
  readonly onChanged: () => void;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const stop = async (pids: readonly number[]) => {
    setWorking(true);
    setNote(null);

    try {
      const stopped = await window.fluxon.builds.stopGradle(pids);

      setNote(stopped === 1 ? t('gradle.stopped.one') : t('gradle.stopped.other', { count: stopped }));
      setChosen(new Set());
    } catch (error) {
      setNote(message(error));
    } finally {
      setWorking(false);
      onChanged();
    }
  };

  const toggle = (pid: number) =>
    setChosen((previous) => {
      const next = new Set(previous);

      if (next.has(pid)) {
        next.delete(pid);
      } else {
        next.add(pid);
      }

      return next;
    });

  return (
    <div className="gradle-panel">
      <p className="muted small">{t('gradle.lead')}</p>

      {daemons.length === 0 ? (
        <p className="muted">{t('gradle.none')}</p>
      ) : (
        <ul className="drawer-list">
          {daemons.map((daemon) => (
            <li key={daemon.pid}>
              <label className="drawer-row checkable">
                <input type="checkbox" checked={chosen.has(daemon.pid)} onChange={() => toggle(daemon.pid)} />
                <span>
                  <strong>
                    {daemon.kind === 'kotlin'
                      ? t('gradle.kotlin')
                      : daemon.version
                        ? t('gradle.gradleVersion', { version: daemon.version })
                        : t('gradle.gradle')}
                  </strong>
                  <span className="muted small">
                    {' '}
                    {t('gradle.detail', {
                      pid: daemon.pid,
                      memory: daemon.memoryMb,
                      threads: daemon.threads ?? '?',
                      time: daemon.startedAt
                        ? new Date(daemon.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                        : '?',
                    })}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}

      {building ? <p className="warn small">{t('gradle.building')}</p> : null}
      {note ? <p className="small">{note}</p> : null}

      <div className="drawer-actions">
        <IconButton
          label={t('gradle.stopChosen', { count: chosen.size })}
          path={Glyphs.stop}
          disabled={working || building || chosen.size === 0}
          onClick={() => void stop([...chosen])}
        />
        <IconButton
          tone="primary"
          label={t('gradle.stopAll')}
          path={Glyphs.stopAll}
          disabled={working || building || daemons.length === 0}
          onClick={() => void stop(daemons.map((daemon) => daemon.pid))}
        />
      </div>
    </div>
  );
}

type Tone = 'ok' | 'warn' | 'danger' | 'busy' | 'plain' | 'unknown';

const tone = (reachable: boolean | undefined): Tone => (reachable === undefined ? 'unknown' : reachable ? 'ok' : 'danger');

const jobTone = (job: Job): Tone =>
  job.status === 'running' ? 'busy' : job.status === 'succeeded' ? 'ok' : job.status === 'failed' ? 'danger' : 'plain';

function Item({
  tone: kind,
  title,
  onClick,
  children,
}: {
  readonly tone: Tone;
  readonly title?: string;
  readonly onClick?: () => void;
  readonly children: ReactNode;
}) {
  const content = (
    <>
      {kind === 'plain' ? null : <span className="status-dot" aria-hidden="true" />}
      {children}
    </>
  );

  return onClick ? (
    <button className={`status-item clickable ${kind}`} data-tip={title} onClick={onClick}>
      {content}
    </button>
  ) : (
    <span className={`status-item ${kind}`} data-tip={title}>
      {content}
    </span>
  );
}
