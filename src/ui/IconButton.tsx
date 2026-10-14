import './icon-button.css';

/**
 * Every action in the window is a picture with its words as the tooltip and the
 * accessible name (2026-10-14). It began on the Builds page's Code bar (2026-10-08),
 * where three labelled buttons did not fit beside the two machines; the rest of the
 * window followed so an action looks the same wherever it is.
 *
 * The words are still the label, never left out: a screen reader reads `aria-label`,
 * and the tooltip is the same text, so nobody has to guess what a shape means. The
 * hint, when there is one, follows the name in the tooltip only — it is why, not what.
 *
 * `tone` keeps what colour said before: `primary` is the action a panel exists for,
 * `danger` cannot be undone. Without one it is an ordinary action.
 */
export function IconButton({
  label,
  hint,
  path,
  tone,
  pressed,
  expanded,
  spinning = false,
  disabled,
  type = 'button',
  onClick,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly path: string;
  readonly tone?: 'primary' | 'danger';
  readonly pressed?: boolean;
  readonly expanded?: boolean;
  readonly spinning?: boolean;
  readonly disabled?: boolean;
  readonly type?: 'button' | 'submit';
  readonly onClick?: () => void;
}) {
  const classes = ['icon-button', tone, pressed ? 'pressed' : undefined].filter(Boolean).join(' ');

  return (
    <button
      type={type}
      className={classes}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      title={hint ? `${label}: ${hint}` : label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg
        className={spinning ? 'icon-spin' : undefined}
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={path} />
      </svg>
    </button>
  );
}
