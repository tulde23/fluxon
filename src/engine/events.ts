/**
 * The bus application events travel on, in whichever process publishes them.
 *
 * No Electron here: the services that publish (a build finishing, settings saved) run
 * in the CLI too, where nothing subscribes and publishing costs a function call. In the
 * app, the main process subscribes once and sends every event to every window
 * (src/main/index.ts). A subscriber that throws is skipped, never the publisher.
 */
import type { AppEvent, AppEventName, AppEvents } from '../shared/events.ts';

type Listener = (event: AppEvent) => void;

const listeners = new Set<Listener>();

export function publish<K extends AppEventName>(name: K, payload: AppEvents[K]): void {
  const event = { name, payload, at: new Date().toISOString() } as AppEvent;

  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch {
      // One bad subscriber never stops the others or the work that published.
    }
  }
}

/** Every event, from now on. Returns the unsubscribe. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/** One event's payloads, from now on. */
export function on<K extends AppEventName>(name: K, listener: (payload: AppEvents[K]) => void): () => void {
  return subscribe((event) => {
    if (event.name === name) {
      listener(event.payload as AppEvents[K]);
    }
  });
}
