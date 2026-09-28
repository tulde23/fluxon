/**
 * What a module gives the window: a title, a sidebar group, an icon and a screen.
 * Renderer-only; the other halves of a module are in src/shared/module.ts.
 */
import type { ComponentType, ReactNode } from 'react';

import type { GroupId } from '../shared/module.ts';

export interface ModuleView {
  /** Already translated, from the module's own locale file. */
  readonly title: string;
  readonly group: GroupId;

  /** A 20px outline icon in `currentColor`, so it takes the item's colour. */
  readonly icon: ReactNode;
  readonly View: ComponentType;
}

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
