/**
 * One tab's screen asking for another (2026-12-10): Devices' "Run this device's tests" opens
 * Tests with that device chosen, and its recent captures open the library. A page event, so
 * modules stay unaware of each other and of App, which listens and switches the module tab.
 */
import type { ModuleId } from '../shared/module.ts';

export const OpenModuleEvent = 'fluxon:open-module';

export interface OpenModule {
  readonly id: ModuleId;

  /** For the module that opens: a device to choose, a view to show. */
  readonly device?: string;
  readonly view?: string;

  /** Devices: a tool to open on that device (a failed test run's "Open the device's log"). */
  readonly tool?: string;
}

export function openModule(request: OpenModule): void {
  window.dispatchEvent(new CustomEvent<OpenModule>(OpenModuleEvent, { detail: request }));
}

/** Calls `listener` whenever a screen asks for a module; returns the unsubscribe. */
export function onOpenModule(listener: (request: OpenModule) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<OpenModule>).detail);

  window.addEventListener(OpenModuleEvent, handler);

  return () => window.removeEventListener(OpenModuleEvent, handler);
}

/**
 * A screen asking for the checkout panel with its branch picker open (2026-12-11): Builds'
 * Switch branch, beside the branch it builds. The status bar owns the panel and listens.
 */
export const OpenCheckoutEvent = 'fluxon:open-checkout';

export function openCheckout(): void {
  window.dispatchEvent(new CustomEvent(OpenCheckoutEvent));
}

/** Calls `listener` whenever a screen asks for the checkout's branch picker; returns the unsubscribe. */
export function onOpenCheckout(listener: () => void): () => void {
  window.addEventListener(OpenCheckoutEvent, listener);

  return () => window.removeEventListener(OpenCheckoutEvent, listener);
}
