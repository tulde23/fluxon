/**
 * Stroke paths for icon buttons, on a 24-unit grid, drawn at 16 pixels by `IconButton`.
 *
 * One shape per action, shared across modules so the same act looks the same wherever
 * it is offered: Stop is one square whether it stops a log, a route or Metro. Each
 * must still read at 16 pixels, which rules out anything with fine interior detail.
 */
export const Glyphs = {
  // A pushpin, its head closed so a pinned one can be drawn filled (the New tab page).
  pushpin: 'M9 3h6l-1 7 3 3v2H7v-2l3-3-1-7zM12 15v6',
  // A branch: two commits on a line and one leaving it.
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  // Up out of a tray: something on this PC, sent away.
  upload: 'M12 15V3M7 8l5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  // Down into a tray: something put onto the device.
  install: 'M12 3v12M7 10l5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  // An arc with an arrowhead: ask again.
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36M21 4v5h-5',
  // Two sheets, the front one offset; a tick once the output is on the clipboard.
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  copied: 'M20 6 9 17l-5-5',
  // A play triangle: start, launch, run.
  run: 'M7 4l13 8-13 8z',
  // A square: stop whatever is running.
  stop: 'M6 6h12v12H6z',
  // Two squares, one behind the other: stop every one of them.
  stopAll: 'M4 9h11v11H4zM9 4h11v11',
  // A circle broken at the top with a line through the gap: power.
  power: 'M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0',
  // A camera body and lens.
  camera: 'M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  // Two arcs over a dot: the wireless panel.
  wireless: 'M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
  // Two plug halves pulled apart: disconnect.
  unplug: 'M7 17l-4 4M17 7l4-4M9 11l-3 3 4 4 3-3M15 13l3-3-4-4-3 3',
  // Two plug halves pushed together: connect.
  plug: 'M7 17l-4 4M17 7l4-4M8 12l4 4M12 8l4 4M9 11l-3 3 4 4 3-3M15 13l3-3-4-4-3 3',
  // A chain of two links: pair.
  pair: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  // A cross: close a panel, dismiss.
  close: 'M6 6l12 12M18 6 6 18',
  // A folder: choose one.
  folder: 'M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  // A tick in a circle: check that a value works.
  check: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12l3 3 5-6',
  // A floppy disk: save.
  save: 'M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM7 3v6h8V3M7 21v-7h10v7',
  // An arrow curling back: undo to the default.
  reset: 'M3 7v5h5M3.5 12a9 9 0 1 0 2.6-6.4L3 8',
  // A bin: remove for good.
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13M9 7V4h6v3',
  // An eraser: wipe what is shown, or an app's data.
  erase: 'M20 20H8l-5-5 10-10 8 8-6 7M7 10l7 7',
  // A lightning bolt: crash it on purpose.
  crash: 'M13 2 4 14h7l-1 8 9-12h-7z',
  // A box with an arrow out of its corner: open a link.
  open: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  // A map pin: put the device here.
  pin: 'M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  // A route between two points: travel.
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 15V9a3 3 0 0 1 3-3h7M18 9v6a3 3 0 0 1-3 3H8',
  // A paper plane: send.
  send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
  // An arrow pointing left: Android's Back.
  back: 'M19 12H5M11 6l-6 6 6 6',
  // A house: Android's Home.
  home: 'M3 11 12 3l9 8M5 9.5V20h5v-6h4v6h5V9.5',
  // Two stacked cards: Android's recent apps.
  recents: 'M8 8h12v12H8zM4 16V4h12',
  // Four tiles: an app.
  apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  // Lines of text, ragged: a log.
  lines: 'M4 6h16M4 10h12M4 14h16M4 18h9',
  // Three sliders: conditions set on the device.
  sliders: 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4',
  // A bell: a notification.
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  // A pulse line: what the device says about itself.
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  // Angle brackets: the source, as text.
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5',
  // Two arrows passing: swap two things.
  swap: 'M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7',
  // A dot in a ring: record the screen.
  record: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  // An arrow down onto a line: save what is shown to this PC.
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  // An arrow down to a line: keep to the newest, as a log follows.
  follow: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  // Two branches joining into one: merge a pull request.
  merge: 'M6 7.5V21M8.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM20.5 15a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM6 7.5c0 4 3 7.5 9.5 7.5',
  // A dot inside two rings: live, refreshing on its own.
  live: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7M5.6 18.4a9 9 0 0 1 0-12.8M18.4 5.6a9 9 0 0 1 0 12.8',
  // A tag: the app's version.
  version: 'M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9zM7.5 7.5h.01',
  // A plus: make a new one (a flow).
  plus: 'M12 5v14M5 12h14',
  // A beetle with legs: a debug build.
  bug: 'M9 7a3 3 0 0 1 6 0M8 9h8v6a4 4 0 0 1-8 0zM12 11v8M3 13h5M16 13h5M4 8l4 2M20 8l-4 2M4 19l4-3M20 19l-4-3',
  // A box, its lid's edges showing: a release build, packaged.
  box: 'M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  // A watch face between its straps: a watch build.
  watch: 'M8 7h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zM9 7l1-4h4l1 4M9 17l1 4h4l1-4',
  // A framed picture with a hill and a sun: captures (screenshots and recordings).
  gallery: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01',
  // A phone: a tall rounded slab with a speaker slot.
  phone: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2',
  // A tablet: a wider slab with a home dot.
  tablet: 'M5 2h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01',
  // A screen on a stand: a TV.
  tv: 'M3 5h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 21h8M12 17v4',
  // A headset's visor: Apple Vision.
  headset: 'M4 8h16a2 2 0 0 1 2 2v4a3 3 0 0 1-3 3h-3l-2-2h-4l-2 2H5a3 3 0 0 1-3-3v-4a2 2 0 0 1 2-2z',
  // A prompt in a window: a command the project defines.
  terminal: 'M4 4h16v16H4zM8 9l3 3-3 3M13 15h4',
} as const;
