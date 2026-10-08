/**
 * What a module gives the window: a title, an icon (both on its tab) and a screen.
 * Renderer-only; the other halves of a module are in src/shared/module.ts.
 */
import type { ComponentType, ReactNode } from 'react';


export interface ModuleView {
  /** Already translated, from the module's own locale file. */
  readonly title: string;

  /** A 20px outline icon in `currentColor`, so it takes the item's colour. */
  readonly icon: ReactNode;
  readonly View: ComponentType;
}

/**
 * The text of an error, as a person should read it. Electron wraps every error thrown
 * in the main process as "Error invoking remote method 'devices:app': Error: …", which
 * names a channel nobody needs to see, so that wrapper is removed here, once, for every
 * screen.
 */
export const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
