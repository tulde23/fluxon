/**
 * Subscribes a component to one application event for as long as it is mounted, as
 * Keylo's components `listen` (src/shared/events.ts says what there is).
 *
 * The handler may be a fresh closure every render: the latest one is called, and the
 * subscription itself is made once per event name.
 */
import { useEffect, useRef } from 'react';

import type { AppEventName, AppEvents } from '../shared/events.ts';

export function useAppEvent<K extends AppEventName>(name: K, handler: (payload: AppEvents[K]) => void): void {
  const latest = useRef(handler);

  latest.current = handler;

  useEffect(() => window.fluxon.events.on(name, (payload) => latest.current(payload)), [name]);
}
