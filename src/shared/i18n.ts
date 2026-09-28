import i18next from 'i18next';

/**
 * orb-insights' text, from `locales/en-US/app.json`, through i18next.
 *
 * The same arrangement as the app's and the website's (`client/src/i18n.ts`,
 * `web/lib/i18n.ts`), so all three read alike: i18next's format with {{name}}
 * placeholders, a typed key, and a missing key that throws rather than rendering
 * itself. The window and the CLI share this one file. See "User-facing text" in
 * CLAUDE.md.
 */
export const Locale = 'en-US';

export type KeyOf<T> = T extends string
  ? never
  : {
      [K in keyof T & string]: T[K] extends string ? K : `${K}.${KeyOf<T[K]>}`;
    }[keyof T & string];

export type Values = Record<string, string | number>;

export type Translate<R> = (key: KeyOf<R>, values?: Values) => string;

export function createT<R extends object>(resources: R): Translate<R> {
  const instance = i18next.createInstance();

  void instance.init({
    lng: Locale,
    fallbackLng: false,
    resources: { [Locale]: { translation: resources as Record<string, unknown> } },
    initAsync: false,

    // React escapes what it renders, and a terminal renders nothing.
    interpolation: { escapeValue: false },
  });

  return (key, values) => {
    if (!instance.exists(key)) {
      throw new Error(`No text for "${key}" in locales/${Locale}.`);
    }

    return instance.t(key, values);
  };
}
