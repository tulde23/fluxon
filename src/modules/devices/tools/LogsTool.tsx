import { useEffect, useMemo, useRef, useState } from 'react';

import { Glyphs } from '../../../ui/glyphs.ts';
import { IconButton } from '../../../ui/IconButton.tsx';
import { message } from '../../../ui/module.ts';
import { common } from '../../../ui/text.ts';
import { Gate, t, type ToolProps } from './shared.tsx';

/** The newest lines kept; older ones scroll off, as a terminal's would. */
const MaxLines = 5000;

/**
 * Error and fault lines, in either format: logcat's `E/Tag(` and `F/`, and `log
 * stream --style compact`'s type column (`E`, `F`, `Fa`).
 */
const level = (line: string) =>
  /\s[EF]\/|\s(E|F|Fa)\s/.test(line) ? 'error' : /\sW\/|\sW\s/.test(line) ? 'warn' : '';

export function LogsTool({ device, caps }: ToolProps) {
  const [lines, setLines] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState('');
  const [ended, setEnded] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const offLines = window.orb.devices.onLogLines((batch) => {
      if (batch.deviceId === device.id) {
        setLines((current) => [...current, ...batch.lines].slice(-MaxLines));
      }
    });
    const offEnd = window.orb.devices.onLogEnd((end) => {
      if (end.deviceId === device.id) {
        setRunning(false);
        setEnded(end.error ? common('error', { error: end.error }) : t('logs.ended'));
      }
    });

    return () => {
      offLines();
      offEnd();
    };
  }, [device.id]);

  // A stream belongs to one device: choosing another stops it.
  useEffect(
    () => () => {
      void window.orb.devices.logsStop();
    },
    [device.id],
  );

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();

    return needle ? lines.filter((line) => line.toLowerCase().includes(needle)) : lines;
  }, [lines, filter]);

  useEffect(() => {
    if (follow) {
      bottom.current?.scrollIntoView({ block: 'end' });
    }
  }, [shown, follow]);

  const start = async () => {
    setEnded(null);
    setLines([]);

    try {
      await window.orb.devices.logsStart(device.id);
      setRunning(true);
    } catch (error) {
      setEnded(common('error', { error: message(error) }));
    }
  };

  const stop = async () => {
    await window.orb.devices.logsStop();
    setRunning(false);
  };

  return (
    <div className="tool logs">
      <Gate device={device} caps={caps} need="logs">
        <div className="row">
          {running ? (
            <IconButton label={t('logs.stop')} path={Glyphs.stop} onClick={() => void stop()} />
          ) : (
            <IconButton tone="primary" label={t('logs.start')} path={Glyphs.run} onClick={() => void start()} />
          )}
          <IconButton label={t('logs.clear')} path={Glyphs.erase} onClick={() => setLines([])} />
          <label className="toggle">
            <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
            {t('logs.follow')}
          </label>
        </div>
        <input className="field" placeholder={t('logs.filter')} value={filter} onChange={(event) => setFilter(event.target.value)} />
        <p className="muted small">{t('logs.count', { shown: shown.length, total: lines.length })}</p>
        <div className="log-lines">
          {shown.length === 0 && !running && <p className="muted small">{t('logs.empty')}</p>}
          {shown.map((line, index) => (
            <div key={index} className={`log-line ${level(line)}`}>
              {line}
            </div>
          ))}
          <div ref={bottom} />
        </div>
        {ended && <p className="muted small">{ended}</p>}
      </Gate>
    </div>
  );
}
