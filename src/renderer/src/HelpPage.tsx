import { useEffect } from 'react';

import helpText from '../../../locales/en-US/help.json';
import type { ModuleId } from '../../shared/module.ts';
import { createT } from '../../shared/i18n.ts';
import { Glyphs } from '../../ui/glyphs.ts';
import { IconButton } from '../../ui/IconButton.tsx';
import { Views } from './modules.ts';
import '../../modules/settings/settings.css';
import './help.css';

const t = createT(helpText);

/**
 * Help, a page of the tab like Settings (2026-12-01): topics down the left, the chosen one on
 * the right. Its words are locales/en-US/help.json, kept short on purpose: README.md is the
 * full guide for GitHub, and help.test.ts fails when a tab, a Devices tool or a tab key is
 * added without a line here.
 */
export const HelpTopics = ['overview', 'projects', 'builds', 'devices', 'tests', 'stores', 'doctor', 'github', 'settings', 'projectFile', 'cli', 'shortcuts'] as const;

export type HelpTopic = (typeof HelpTopics)[number];

const GroupOf: Record<HelpTopic, keyof typeof helpText.groups> = {
  overview: 'start',
  projects: 'start',
  builds: 'tabs',
  devices: 'tabs',
  tests: 'tabs',
  stores: 'tabs',
  doctor: 'tabs',
  github: 'tabs',
  settings: 'tabs',
  projectFile: 'more',
  cli: 'more',
  shortcuts: 'more',
};

/** The topics that are a tab, which Help can take you to. */
const TabOf: Partial<Record<HelpTopic, ModuleId>> = { builds: 'builds', devices: 'devices', tests: 'tests', stores: 'stores', github: 'github' };

const Mac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

function Glyph({ path, size = 14 }: { readonly path: string; readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

/** A circle with a question mark: Help, on its tab and in its head. */
export const HelpGlyph = 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01';

const TopicIcons: Record<HelpTopic, string> = {
  overview: HelpGlyph,
  projects: Glyphs.folder,
  builds: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z',
  devices: 'M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2',
  tests: 'M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3M7.5 14h9',
  stores: 'M4 9h16l-1 11H5zM8 9V7a4 4 0 0 1 8 0v2',
  doctor: 'M22 12h-4l-3 9L9 3l-3 9H2',
  github: Glyphs.branch,
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12h2M3 12h2M12 3v2M12 19v2M17 7l1.4-1.4M5.6 18.4 7 17M17 17l1.4 1.4M5.6 5.6 7 7',
  projectFile: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4',
  cli: 'M4 17l6-6-6-6M12 19h8',
  shortcuts: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10',
};

export function HelpPage({
  topic,
  onTopic,
  onClose,
  onGo,
  hasProject,
}: {
  readonly topic: HelpTopic | null;
  readonly onTopic: (topic: HelpTopic) => void;
  readonly onClose: () => void;
  /** Leaves Help for a tab; only offered when the tab's project has its tabs. */
  readonly onGo: (id: ModuleId) => void;
  readonly hasProject: boolean;
}) {
  const open = topic !== null;

  // Esc goes back to the screen Help was opened from, as Settings' does.
  useEffect(() => {
    if (!open) {
      return;
    }

    const back = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onClose();
      }
    };

    window.addEventListener('keydown', back);

    return () => window.removeEventListener('keydown', back);
  }, [open, onClose]);

  const tab = topic ? TabOf[topic] : undefined;

  return (
    <section className="settings-page help-page" aria-label={t('title')} hidden={!open}>
      {topic && (
        <div className="settings-frame">
          <nav className="settings-nav" aria-label={t('nav')}>
            <div className="settings-nav-title">{t('title')}</div>
            {HelpTopics.map((id, index) => (
              <div key={id} className="settings-nav-entry">
                {index === 0 || GroupOf[id] !== GroupOf[HelpTopics[index - 1] ?? id] ? <div className="settings-nav-group">{t(`groups.${GroupOf[id]}`)}</div> : null}
                <button
                  type="button"
                  className={id === topic ? 'settings-nav-item active' : 'settings-nav-item'}
                  aria-current={id === topic ? 'page' : undefined}
                  onClick={() => onTopic(id)}
                >
                  <Glyph path={TopicIcons[id]} />
                  <span>{t(`topics.${id}.title`)}</span>
                </button>
              </div>
            ))}
            <a className="help-readme" href="https://github.com/tulde23/fluxon#readme" target="_blank" rel="noreferrer">
              {t('readme')}
            </a>
          </nav>

          <div className="settings-content">
            <header className="settings-content-head help-head">
              <span className="settings-content-icon">
                <Glyph path={TopicIcons[topic]} size={22} />
              </span>
              <div className="grow">
                <h2>{t(`topics.${topic}.title`)}</h2>
                <p className="muted small">{t(`topics.${topic}.lead`)}</p>
              </div>
              <IconButton label={t('close')} path={Glyphs.close} onClick={onClose} />
            </header>

            <div className="settings-body help-body">
              {topic === 'shortcuts' ? <Shortcuts /> : topic === 'tests' ? <TestsHelp /> : <Points topic={topic} />}
              {topic === 'overview' ? (
                <a className="help-link" href="https://github.com/tulde23/keylo" target="_blank" rel="noreferrer">
                  {t('keyloLink')}
                </a>
              ) : null}
              {tab && hasProject ? (
                <div>
                  <button type="button" className="help-go" onClick={() => onGo(tab)}>
                    {t('goTo', { tab: Views[tab].title })}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** The Tests topic (artboard 4): where flows come from, running, results, captures, the terminal. */
function TestsHelp() {
  const tests = helpText.topics.tests;
  const marks = { passed: '✓', failed: '✗', flaky: '~', notRun: '–' } as const;

  return (
    <div className="help-tests">
      <section>
        <h3>{tests.source.title}</h3>
        <p>{tests.source.text}</p>
        <pre className="help-code">{tests.source.example}</pre>
      </section>
      <section>
        <h3>{tests.running.title}</h3>
        <ul>
          {Object.values(tests.running.items).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>
      <section>
        <h3>{tests.results.title}</h3>
        <div className="help-legend">
          {(Object.keys(marks) as (keyof typeof marks)[]).map((mark) => (
            <span key={mark}>
              <span className={`help-mark ${mark}`}>{marks[mark]}</span> {tests.results.legend[mark]}
            </span>
          ))}
        </div>
        <p>{tests.results.text}</p>
      </section>
      <section>
        <h3>{tests.captures.title}</h3>
        <ul>
          {Object.values(tests.captures.items).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>
      <section>
        <h3>{tests.terminal.title}</h3>
        <pre className="help-code">{tests.terminal.commands}</pre>
        <p>{tests.terminal.text}</p>
      </section>
      <section className="help-callout">
        <Glyph path={Glyphs.check} size={18} />
        <div>
          <strong>{tests.needs.title}</strong>
          <p>{tests.needs.text}</p>
        </div>
      </section>
      <p className="muted small">{tests.keys}</p>
    </div>
  );
}

function Points({ topic }: { readonly topic: Exclude<HelpTopic, 'shortcuts' | 'tests'> }) {
  const points = Object.keys(helpText.topics[topic].points);

  return (
    <dl className="help-points">
      {points.map((point) => (
        <div key={point} className="help-point">
          {/* Typed keys can't name a point they don't know; help.json is the list. */}
          <dt>{t(`topics.${topic}.points.${point}.term` as never)}</dt>
          <dd>{t(`topics.${topic}.points.${point}.text` as never)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Shortcuts() {
  const mod = Mac ? '⌘' : 'Ctrl';

  return (
    <table className="help-keys">
      <tbody>
        {Object.keys(helpText.topics.shortcuts.keys).map((id) => (
          <tr key={id}>
            <td>
              <kbd>{t(`topics.shortcuts.keys.${id}.keys` as never, { mod })}</kbd>
            </td>
            <td>{t(`topics.shortcuts.keys.${id}.text` as never, { mod })}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
