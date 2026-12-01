/**
 * The window a page is in, for a dialog to belong to (2026-12-01). A project is a tab now,
 * a `WebContentsView` inside a `BaseWindow` (windows.ts), and `BrowserWindow.fromWebContents`
 * knows no such page, so a dialog asked for from a tab finds its window here.
 */
import { BaseWindow, type WebContents, WebContentsView } from 'electron';

export const ownerOf = (contents: WebContents): BaseWindow | undefined =>
  BaseWindow.getAllWindows().find((window) => window.contentView.children.some((view) => view instanceof WebContentsView && view.webContents === contents));
