import { Fragment, useEffect, useMemo, useRef, useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { message } from '../../../ui/module.ts';
import { common } from '../../../ui/text.ts';
import type { LogSource } from '../api.ts';
import { colourise, type Level, type LogEntry, parseLogLine, severity, topTags } from '../logLine.ts';
import type { NumberedEntry } from '../logStory.ts';
import { LogSummary } from './LogSummary.tsx';
import { Gate, t, type ToolProps } from './shared.tsx';

/** The newest lines kept; older ones scroll off, as a terminal's would. */
const MaxLines = 5000;

/** How many tags get a chip: the busiest, which is where the noise and the signal are. */
const TagChips = 8;

/** The level floors offered, as a segmented control: everything, then narrower. */
const Floors = ['V', 'I', 'W', 'E'] as const satisfies readonly Level[];

/** Summary or the lines, per viewer (2026-12-11), as the build console keeps its own. */
const ViewKey = 'fluxon.devices.logView';
type LogView = 'summary' | 'log';

const savedView = (): LogView => (localStorage.getItem(ViewKey) === 'summary' ? 'summary' : 'log');

/**
 * Orbit's log, live (2026-10-14 rebuild).
 *
 * Each line is read into time, level, tag and message (`logLine.ts`), the message
 * coloured by what it says, so a failure stands out of a page of heartbeats. Filters
 * narrow by level, by tag and by text, and a divider marks each time Orbit's process
 * id changes: a crash, `am crash`, a memory kill or an update, which is exactly what
 * somebody reading this is usually looking for. The stream starts with the tab, from
 * Orbit alone or the whole device; Copy and Save take what is shown.
 */
export function LogsTool({ device, caps }: ToolProps) {
  const [entries, setEntries] = useState<NumberedEntry[]>([]);
  const [view, setView] = useState<LogView>(savedView);
  const [jumped, setJumped] = useState<number | null>(null);
  const counter = useRef(0);
  const [running, setRunning] = useState(false);
  const [source, setSource] = useState<LogSource>('app');
  const [follow, setFollow] = useState(true);
  const [floor, setFloor] = useState<Level>('V');
  const [tags, setTags] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const offLines = window.fluxon.devices.onLogLines((batch) => {
      if (batch.deviceId === device.id) {
        setEntries((current) => [...current, ...batch.lines.map((line) => ({ ...parseLogLine(line), seq: (counter.current += 1) }))].slice(-MaxLines));
      }
    });
    const offEnd = window.fluxon.devices.onLogEnd((end) => {
      if (end.deviceId === device.id) {
        setRunning(false);
        setNote(end.error ? common('error', { error: end.error }) : t('logs.ended'));
      }
    });

    return () => {
      offLines();
      offEnd();
    };
  }, [device.id]);

  const start = async (from: LogSource) => {
    setNote(null);
    setEntries([]);

    try {
      await window.fluxon.devices.logsStart(device.id, from);
      setRunning(true);
    } catch (error) {
      setRunning(false);
      setNote(common('error', { error: message(error) }));
    }
  };

  const stop = async () => {
    await window.fluxon.devices.logsStop();
    setRunning(false);
  };

  // Starts with the tab, and a stream belongs to one device: choosing another stops it.
  useEffect(() => {
    if (caps.logs) {
      void start(source);
    }

    return () => {
      void window.fluxon.devices.logsStop();
    };
  }, [device.id, caps.logs]); // eslint-disable-line react-hooks/exhaustive-deps

  const chooseSource = (from: LogSource) => {
    setSource(from);
    setTags(new Set());
    void start(from);
  };

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const least = severity(floor);

    return entries.filter(
      (entry) =>
        (entry.level === null ? least === 0 : severity(entry.level) >= least) &&
        (tags.size === 0 || tags.has(entry.tag)) &&
        (!needle || entry.raw.toLowerCase().includes(needle)),
    );
  }, [entries, floor, tags, filter]);

  const chips = useMemo(() => topTags(entries, TagChips), [entries]);

  useEffect(() => {
    if (follow && box.current) {
      box.current.scrollTop = box.current.scrollHeight;
    }
  }, [shown, follow]);

  // Scrolling up to read stops following; back at the bottom, it follows again.
  const onScroll = () => {
    const at = box.current;

    if (at) {
      setFollow(at.scrollHeight - at.scrollTop - at.clientHeight < 24);
    }
  };

  const chooseView = (next: LogView) => {
    setView(next);
    localStorage.setItem(ViewKey, next);
  };

  /** Show in log: every filter off, the line scrolled to and lit. */
  const showLine = (seq: number) => {
    setFloor('V');
    setTags(new Set());
    setFilter('');
    setFollow(false);
    chooseView('log');
    setJumped(seq);
  };

  const showTag = (tag: string) => {
    setTags(new Set([tag]));
    chooseView('log');
  };

  useEffect(() => {
    if (jumped !== null && view === 'log') {
      box.current?.querySelector(`[data-seq="${jumped}"]`)?.scrollIntoView({ block: 'center' });

      const timer = setTimeout(() => setJumped(null), 2400);

      return () => clearTimeout(timer);
    }

    return undefined;
  }, [jumped, view]);

  const toggleTag = (tag: string) =>
    setTags((current) => {
      const next = new Set(current);

      if (!next.delete(tag)) {
        next.add(tag);
      }

      return next;
    });

  const text = () => shown.map((entry) => entry.raw).join('\n');

  const copy = async () => {
    await navigator.clipboard.writeText(text());
    setNote(t('logs.copied', { count: shown.length }));
  };

  const save = async () => {
    try {
      const { file } = await window.fluxon.devices.logsSave(device.id, text());

      setNote(t('logs.saved', { file }));
    } catch (error) {
      setNote(common('error', { error: message(error) }));
    }
  };

  // Restarts are the app's own: across the whole device every app has its own pid.
  const marksRestarts = source === 'app';
  let lastPid: number | undefined;

  return (
    <div className="tool logs">
      <Gate device={device} caps={caps} need="logs">
        {/*
          A's one row (2026-12-11): Live, whose lines, the filter, then the quiet actions as icons
          and Log or Summary. Level and the tags sit under it, for the lines alone.
        */}
        <div className="logs-bar">
          <button
            type="button"
            className={running ? 'log-pill live on' : 'log-pill live'}
            aria-pressed={running}
            data-tip={running ? t('logs.pause') : t('logs.resume')}
            data-tip-hint={running ? t('logs.pauseHint') : t('logs.resumeHint')}
            onClick={() => void (running ? stop() : start(source))}
          >
            {running ? <span className="live-dot" aria-hidden="true" /> : null}
            {t('logs.resume')}
          </button>
          {(['app', 'device'] as const).map((from) => (
            <button
              key={from}
              type="button"
              className={source === from ? 'log-pill on' : 'log-pill'}
              aria-pressed={source === from}
              data-tip={t(`logs.sources.${from}`)}
              data-tip-hint={t(`logs.sourceHints.${from}`)}
              onClick={() => source !== from && chooseSource(from)}
            >
              {t(`logs.sources.${from}`)}
            </button>
          ))}
          <input className="field grow logs-filter" aria-label={t('logs.filter')} placeholder={t('logs.filter')} value={filter} disabled={view === 'summary'} onChange={(event) => setFilter(event.target.value)} />
          <div className="logs-icons" role="toolbar" aria-label={t('logs.title')}>
            <IconButton label={t('logs.clear')} path={Glyphs.erase} onClick={() => setEntries([])} />
            <IconButton label={t('logs.follow')} hint={t('logs.followHint')} pressed={follow} path={Glyphs.follow} onClick={() => setFollow(!follow)} />
            <IconButton label={t('logs.copy')} path={Glyphs.copy} disabled={shown.length === 0} onClick={() => void copy()} />
            <IconButton label={t('logs.save')} hint={t('logs.saveHint')} path={Glyphs.save} disabled={shown.length === 0} onClick={() => void save()} />
          </div>
          <div className="segmented log-view-switch" role="radiogroup" aria-label={t('logs.view')}>
            {(['log', 'summary'] as const).map((each) => (
              <button key={each} type="button" role="radio" aria-checked={view === each} className={view === each ? 'active' : undefined} onClick={() => chooseView(each)}>
                {t(`logs.views.${each}`)}
              </button>
            ))}
          </div>
        </div>

        {view === 'summary' ? (
          <div className="log-summary-host">
            <LogSummary entries={entries} ownApp={marksRestarts} onShowLine={showLine} onShowTag={showTag} />
          </div>
        ) : null}

        <div className="logs-sub" hidden={view === 'summary'}>
          <div className="segmented small" role="radiogroup" aria-label={t('logs.level')}>
            {Floors.map((level) => (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={floor === level}
                className={floor === level ? 'active' : undefined}
                onClick={() => setFloor(level)}
              >
                {t(`logs.floors.${level}`)}
              </button>
            ))}
          </div>
          <span className="muted small">{t('logs.count', { shown: shown.length, total: entries.length })}</span>
        </div>

        {view === 'log' && chips.length > 0 && (
          <div className="tag-chips" role="group" aria-label={t('logs.tags')}>
            {chips.map(({ tag, count }) => (
              <button
                key={tag}
                type="button"
                className={tags.has(tag) ? 'tag-chip active' : 'tag-chip'}
                aria-pressed={tags.has(tag)}
                onClick={() => toggleTag(tag)}
              >
                {tag}
                <span className="tag-count">{count}</span>
              </button>
            ))}
            {tags.size > 0 && (
              <button type="button" className="link small" onClick={() => setTags(new Set())}>
                {t('logs.allTags')}
              </button>
            )}
          </div>
        )}

        <div className="log-lines" ref={box} onScroll={onScroll} hidden={view === 'summary'}>
          {shown.length === 0 && <p className="muted small">{running ? t('logs.waiting') : t('logs.empty')}</p>}
          {shown.map((entry, index) => {
            const restarted = marksRestarts && entry.pid !== undefined && lastPid !== undefined && entry.pid !== lastPid;
            const before = lastPid;

            if (entry.pid !== undefined) {
              lastPid = entry.pid;
            }

            return (
              <Fragment key={index}>
                {restarted && (
                  <div className="log-restart" role="separator">
                    {t('logs.restarted', { from: before ?? '', to: entry.pid ?? '', at: entry.time })}
                  </div>
                )}
                <Line entry={entry} lit={entry.seq === jumped} />
              </Fragment>
            );
          })}
        </div>
        {note && <p className="muted small">{note}</p>}
      </Gate>
    </div>
  );
}

function Line({ entry, lit }: { entry: LogEntry & { seq?: number }; lit?: boolean }) {
  if (entry.level === null) {
    return (
      <div className={`${entry.meta ? 'log-row meta' : 'log-row plain'}${lit ? ' jumped' : ''}`} data-seq={entry.seq}>
        {entry.raw}
      </div>
    );
  }

  return (
    <div className={`log-row level-${entry.level}${lit ? ' jumped' : ''}`} data-seq={entry.seq}>
      <span className="log-time">{entry.time}</span>
      <span className={`log-level level-${entry.level}`}>{entry.level}</span>
      <span className="log-tag" data-tip={entry.tag}>
        {entry.tag}
      </span>
      <span className="log-message">
        {colourise(entry.message).map((run, index) =>
          run.kind === 'text' ? run.text : (
            <span key={index} className={`run-${run.kind}`}>
              {run.text}
            </span>
          ),
        )}
      </span>
    </div>
  );
}
