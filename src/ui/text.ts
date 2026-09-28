import commonText from '../../locales/en-US/common.json';
import { createT } from '../shared/i18n.ts';

/**
 * The vocabulary every module's screen shares: machine names, device kinds and states.
 * A view reads its own area through its own `t`, and these through `common`.
 */
export const common = createT(commonText);
