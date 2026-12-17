import { type ReactNode, useCallback, useEffect, useState } from 'react';

import shellText from '../../../locales/en-US/shell.json';
import { shortCommit, type CodeState, type GradleDaemon, type Job } from '../../modules/builds/api.ts';
import type { KeyloStart, UpdateState, WindowProject } from '../../modules/settings/api.ts';
import type { SettingsSection } from '../../modules/settings/view.tsx';
import type { DeviceList } from '../../shared/types.ts';
import { createT } from '../../shared/i18n.ts';
import testsText from '../../../locales/en-US/tests.json';
import { batchCounts, batchesOf } from '../../modules/tests/model.ts';
import { askConfirm } from '../../ui/Confirm.tsx';
import { openModule } from '../../ui/navigate.ts';
import { CheckoutPanel } from './BranchBar.tsx';
import { Drawer } from './Drawer.tsx';
import { GradleOpenRefreshMs, GradlePanel } from './GradlePanel.tsx';
import { MacPanel } from './MacPanel.tsx';
import { SystemItem, SystemPanel, useMacMonitor, useSystemMonitor } from './SystemMonitor.tsx';

const t = createT(shellText);
const testsT = createT(testsText);

/** How often the machines, the code, the devices and Gradle are read again. Builds push their own. */
const RefreshMs = 30_000;

type Panel = 'builds' | 'gradle' | 'checkout' | 'system' | 'mac' | null;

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
  // The Mac's, over ssh, only while it answers (the device list says whether it does).
  const macSystem = useMacMonitor(Boolean(devices?.machines.find((each) => each.id === 'mac')?.reachable));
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

  // On Keylo's Apps page, but started without it (settings/update.ts `keyloStart`): offer the restart.
  const [keylo, setKeylo] = useState<(KeyloStart & { readonly state?: 'restarting'; readonly error?: string }) | null>(null);

  useEffect(() => {
    void window.fluxon.settings.keyloStart().then(setKeylo).catch(() => undefined);
  }, []);

  const restartThroughKeylo = async (start: KeyloStart, building: boolean) => {
    if (!(await askConfirm(t(building ? 'status.keyloConfirmBusy' : 'status.keyloConfirm'), { danger: building }))) {
      return;
    }

    setKeylo({ app: start.app, state: 'restarting' });

    try {
      await window.fluxon.settings.keyloRestart();
    } catch (caught) {
      setKeylo({ app: start.app, error: caught instanceof Error ? caught.message : String(caught) });
    }
  };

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

  // While the daemons' drawer is open it follows them closely: their CPU is a change between readings.
  useEffect(() => {
    if (panel !== 'gradle') {
      return undefined;
    }

    readDaemons();
    const timer = setInterval(readDaemons, GradleOpenRefreshMs);

    return () => clearInterval(timer);
  }, [panel, readDaemons]);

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
        <SystemItem machine="mac" samples={macSystem} onOpen={() => setPanel('mac')} />

        {doctorFailing > 0 ? (
          <Item tone="warn" title={t('status.doctorHint')} onClick={() => onOpenSettings('doctor')}>
            {doctorFailing === 1 ? t('status.doctor.one') : t('status.doctor.other', { count: doctorFailing })}
          </Item>
        ) : null}

        {keylo?.state === 'restarting' ? (
          <Item tone="busy">{t('status.keyloRestarting')}</Item>
        ) : keylo ? (
          <Item
            tone="warn"
            title={keylo.error ? t('status.keyloFailed', { error: keylo.error }) : t('status.keyloHint')}
            onClick={() => void restartThroughKeylo(keylo, active.length > 0)}
          >
            {t('status.keylo')}
          </Item>
        ) : null}

        {version ? (
          <Item tone="plain" title={t('status.versionHint')} onClick={() => onOpenSettings('about')}>
            {t('status.version', { version })}
          </Item>
        ) : null}

        {update?.available && update.latest ? (
          <Item tone="ok" title={t('status.updateHint')} onClick={() => onOpenSettings('about')}>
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

      <Drawer open={panel === 'mac'} title={t('macSystem.title')} onClose={() => setPanel(null)}>
        <MacPanel samples={macSystem} />
      </Drawer>

      <Drawer open={panel === 'system'} title={t('system.title')} onClose={() => setPanel(null)}>
        <SystemPanel samples={system} />
      </Drawer>

      <Drawer open={panel === 'gradle'} wide title={t('gradle.title')} onClose={() => setPanel(null)}>
        <GradlePanel daemons={daemons ?? []} building={active.some((job) => job.machine === 'local')} system={system} onChanged={readDaemons} />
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
