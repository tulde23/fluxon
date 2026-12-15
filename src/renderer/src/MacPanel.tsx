import shellText from '../../../locales/en-US/shell.json';
import type { MacProcess, MacSample } from '../../modules/settings/api.ts';
import { createT } from '../../shared/i18n.ts';
import { AreaChart, MacKept } from './SystemMonitor.tsx';
import './gradle.css';
import './macPanel.css';

const t = createT(shellText);

const GiB = 1024 ** 3;
const percent = (share: number) => `${Math.round(share * 100)}%`;
const gigabytes = (bytes: number) => `${(bytes / GiB).toFixed(1)} GB`;
const size = (bytes: number) => (bytes >= GiB ? gigabytes(bytes) : `${Math.round(bytes / 1024 ** 2)} MB`);
const processCpu = (value: number) => `${value < 10 ? value.toFixed(1) : Math.round(value)}%`;

/**
 * The Mac's CPU and memory (2026-12-15), laid out as the Gradle daemons drawer is: tiles for CPU,
 * memory and what's busiest, the memory bar, five minutes of each as a chart, then the busiest
 * processes a row each. Read over ssh every five seconds while the window is shown
 * (`useMacMonitor`); nothing on the Mac is changed from here.
 */
export function MacPanel({ samples }: { readonly samples: readonly MacSample[] }) {
  const now = samples.at(-1);

  if (!now) {
    return <p className="muted">{t('macSystem.waiting')}</p>;
  }

  const memory = now.memoryUsed / now.memoryTotal;
  const busiest = now.processes[0];
  const share = (bytes: number) => `${Math.min(100, (bytes / now.memoryTotal) * 100).toFixed(1)}%`;

  return (
    <div className="gradle-panel mac-panel">
      <p className="muted small">{t('macSystem.lead')}</p>

      <div className="gradle-tiles">
        <div className="gradle-tile">
          <span>{t('macSystem.tiles.cpu')}</span>
          <strong className="cpu">{percent(now.cpu)}</strong>
          <span>{t('macSystem.tiles.cpuSub', { cores: now.cores })}</span>
        </div>
        <div className="gradle-tile">
          <span>{t('macSystem.tiles.memory')}</span>
          <strong className="memory">{gigabytes(now.memoryUsed)}</strong>
          <span>{t('macSystem.tiles.memorySub', { share: percent(memory), total: `${Math.round(now.memoryTotal / GiB)} GB` })}</span>
        </div>
        <div className="gradle-tile">
          <span>{t('macSystem.tiles.busiest')}</span>
          <strong className="mac-busiest" data-tip={busiest?.name}>
            {busiest ? busiest.name : '–'}
          </strong>
          <span>{busiest ? t('macSystem.tiles.busiestSub', { cpu: processCpu(busiest.cpuPercent) }) : ''}</span>
        </div>
      </div>

      <div className="gradle-memory">
        <div className="gradle-memory-head">
          <span>{t('macSystem.memoryBar.title')}</span>
          <span>{t('macSystem.memoryBar.detail', { used: gigabytes(now.memoryUsed), free: gigabytes(Math.max(0, now.memoryTotal - now.memoryUsed)) })}</span>
        </div>
        <div className="gradle-memory-bar" role="img" aria-label={t('macSystem.memoryBar.detail', { used: gigabytes(now.memoryUsed), free: gigabytes(Math.max(0, now.memoryTotal - now.memoryUsed)) })}>
          <span className="daemons" style={{ width: share(now.memoryUsed) }} />
        </div>
      </div>

      <AreaChart title={t('macSystem.tiles.cpu')} samples={samples} value={(sample) => sample.cpu} tone="cpu" kept={MacKept} />
      <AreaChart
        title={t('macSystem.tiles.memory')}
        samples={samples}
        value={(sample) => sample.memoryUsed / sample.memoryTotal}
        tone="memory"
        detail={(sample) => gigabytes(sample.memoryUsed)}
        kept={MacKept}
      />

      <div className="gradle-table-box">
        <table className="gradle-table">
          <thead>
            <tr>
              <th scope="col">{t('macSystem.columns.process')}</th>
              <th scope="col">{t('macSystem.columns.cpu')}</th>
              <th scope="col">{t('macSystem.columns.memory')}</th>
            </tr>
          </thead>
          <tbody>
            {now.processes.map((process) => (
              <ProcessRow key={process.pid} process={process} cores={now.cores} memoryTotal={now.memoryTotal} />
            ))}
          </tbody>
        </table>
      </div>

      <p className="muted small">{t('macSystem.note')}</p>
    </div>
  );
}

/** A process: its name and pid, its CPU (of one core, as macOS counts it) and memory, each with a bar. */
function ProcessRow({ process, cores, memoryTotal }: { readonly process: MacProcess; readonly cores: number; readonly memoryTotal: number }) {
  return (
    <tr>
      <td>
        <div className="gradle-who">
          <div>
            <strong className="mac-process" data-tip={process.name}>
              {process.name}
            </strong>
            <span className="gradle-meta">{t('macSystem.pid', { pid: process.pid })}</span>
          </div>
        </div>
      </td>
      <td>
        <div className="gradle-cpu">
          <span className="gradle-num">{processCpu(process.cpuPercent)}</span>
          <span className="gradle-mem-bar mac-bar" aria-hidden="true">
            <span className="cpu" style={{ width: `${Math.min(100, process.cpuPercent / cores)}%` }} />
          </span>
        </div>
      </td>
      <td>
        <div className="gradle-cpu">
          <span className="gradle-num">{size(process.memoryBytes)}</span>
          <span className="gradle-mem-bar mac-bar" aria-hidden="true">
            <span style={{ width: `${Math.min(100, (process.memoryBytes / memoryTotal) * 100)}%` }} />
          </span>
        </div>
      </td>
    </tr>
  );
}
