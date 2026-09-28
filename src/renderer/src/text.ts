import app from '../../../locales/en-US/app.json';
import { createT } from '../../shared/i18n.ts';

/** The window's one lookup. Every word on screen comes through here. */
export const t = createT(app);
