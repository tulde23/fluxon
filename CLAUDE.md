# Fluxon: every device and build, on every machine

Fluxon is an Electron window, and the `fluxon` CLI is the same engine in the terminal:
one list of the emulators and phones on this PC and the iOS simulators on the Mac, with
boot-and-wait, screenshots, logs, builds and releases, and a doctor per machine.
`npm run dev`, or `fluxon <command>` (`npm link` once). `README.md` is the overview
for people; this file is the rules and the reasons behind them.

- **It left Orbit on 2026-11-24.** It was Orb Studio, in Orbit's `tools/orb-insights`
  (issue #75 there), and its history came with it. It still manages Orbit, and much
  below names Orbit's own commands and files (`orb`, `client/app.json`, its package
  ids): those are the project, not Fluxon, and the generic work moves them into the
  project's `fluxon.yaml`. Things it used to read from Orbit's folders are copies now:
  the trip model (`src/trip/`, see its README) and the helper scripts, which ship
  with it (`builds/ownScript.ts`).
- **The names** (2026-11-24): Fluxon wherever a person reads it; `fluxon` for the
  package, the CLI, the settings folder (`%APPDATA%luxon\`, `~/Library/Application
  Support/fluxon/`, `$XDG_CONFIG_HOME/fluxon/`), saved files (Downloads/Fluxon) and
  temporary files on devices and the Mac; `app.fluxon.studio` as the Windows app id,
  which a pinned taskbar icon is attached to; `window.fluxon` for the bridge.
  Orb Studio's `orb-insights/settings.json` is copied across the first time Fluxon finds
  no settings of its own (`adoptLegacy`), and the `ORB_INSIGHTS_*` variables are still
  read after the `FLUXON_*` ones.
- **The look is "Field lines"** (2026-11-24): three lines pinched through one coral point,
  the fluxon, on deep teal, with cyan for what a panel is for. Every colour is a token in
  the `:root` block of `src/renderer/src/styles.css`, and no other stylesheet names one;
  text on `--primary` is `--on-primary`, because white cannot be read on cyan. Two
  places cannot read CSS and keep their own copies: the window's background before the
  page draws (`src/main/index.ts`) and the trip map's layers (`TripMap.tsx`), which use a
  deeper cyan because they draw on a light map. The wordmark is Chakra Petch 600,
  bundled (`@fontsource/chakra-petch`), so it needs no network.
  - **The mark is `assets/mark.svg`**, and `assets/icon.svg` is the same on its tile.
    `npm run icons` writes `assets/icon.png` (512 px) from icon.svg with resvg, and
    electron-builder makes the .exe's icon from that PNG; never edit the PNG by hand.
    **No `--` inside an SVG comment**: XML forbids it, and the browser then refuses the
    whole file, which showed as a broken image in the top bar.

- **Everything is a module**, one folder under `src/modules/<id>/`: `api.ts` (its IPC
  channels and bridge, free of Node and React), `service.ts` (the work), `main.ts` (its
  handlers), `view.tsx` (its screen, and the icon and title on its tab), `cli.ts` (its commands),
  and `locales/en-US/<id>.json`. `src/engine/` is the adb/simctl/ssh layer the modules
  share; `common.json` is the vocabulary they share (machines, kinds, states).
  - **Adding one is the folder plus an id in `ModuleIds`** (`src/shared/module.ts`),
    then one line in each of four registries — `src/main/modules.ts`,
    `src/preload/bridges.ts`, `src/renderer/src/modules.ts`, `src/cli.ts`. They are
    separate bundles, so they cannot share one list; each is a `Record<ModuleId, …>`,
    so a missed registration fails the typecheck. `modules.test.ts` checks every
    channel is prefixed `<id>:` and that the preload exposes exactly the modules.
  - **A bar across the top holds a tab per module, icon and name** (`TopBar.tsx`,
    2026-10-08), in `ModuleIds` order: Builds first since 2026-11-24, then Devices, then Tests (2026-12-10); Settings sits at the bar's right end beside Help (2026-12-10), as the app's, not a module's. It replaced a grouped, collapsible sidebar that three modules did not
    need, and that was the first of four columns on Devices. The chosen module is a
    per-viewer convenience in `localStorage`. Every module stays mounted and the others
    are hidden, so leaving Devices mid-boot or mid-refresh loses nothing.
  - **Each tab's branch in its project bar** (`BranchBar.tsx`, `engine/checkout.ts`, 2026-11-25; the switcher's dropdown went 2026-12-01, the tabs took its other job): read
    from local state only (`git status --porcelain=v2 --branch`, no fetch), with Pull
    (builds/pull.ts, fast-forward only), Switch to the default branch (`origin/HEAD`,
    else main/master), and Switch branch (2026-12-11, `ui/BranchPicker.tsx`, `listBranches`): a
    fetch, then this PC's branches and origin's with none here, to any of them under the same
    rules. It drops down from Builds' This PC code chip (`BranchMenu`) and sits in the
    checkout panel; `switchTo` takes only a name it finds as a branch, so a window can't pass an option
    or a commit. No `fluxon switch`: a terminal can't see the window's running builds. **Switch refuses with tracked changes or a build running in that
    checkout, never discards, never merges or resets**; a local default branch with
    commits of its own is left and said so. The handlers act only on a folder on the
    recent list (`recentRoot`), and announce `checkout.changed`, which the code bar hears.
  - **A tab per project** (`src/main/windows.ts`, 2026-12-01; a window per project from
    2026-11-24 until then): one `BaseWindow` holds the strip (a `WebContentsView` of the
    renderer with `?view=strip`, `TabStrip.tsx`, which is the title bar: `titleBarStyle:
    hidden`, Windows' buttons drawn over its right end, `-webkit-app-region` drag with
    no-drag on every control) and **one `WebContentsView` per tab, each a whole page**, so
    everything below is per tab exactly as it was per window, and a hidden tab stays
    loaded. Tab keys are caught in main (`before-input-event`, `tabsModel.ts`); a tab with
    a build running asks before closing and the build goes on; the last tab closing leaves
    a New tab. The first window's tabs are kept in `tabs.json` beside the settings file
    for the next start; an update restarts with a `--project` per tab. Only a run's first
    tab shows the splash (`?splash=1`). Events go to every strip and tab (`allPages`); a
    dialog's owner is `ownerOf` (`main/owner.ts`), since `BrowserWindow.fromWebContents`
    knows no view. **`[hidden]` is `display: none !important`** (styles.css): `.stage`
    and `.tabs` set display and beat the attribute, which left an empty stage taking
    half a New tab. One process (`requestSingleInstanceLock`; a second launch, or `fluxon
    open`, becomes a tab there). **Every module registers on `scopedIpc`**, which runs each
    request in its tab's project scope (`engine/projectScope.ts`, AsyncLocalStorage), so
    `repoRoot()`, `macCheckout()` and the GitHub account answer for that window, through every
    await and child process the request starts; never thread a project through by hand.
    Settings source `project` comes first. Records are `projects.json` beside the
    settings file (`engine/projects.ts`): the Mac checkout and GitHub account each
    developer gives a project, never in `fluxon.yaml`; first run adopts the settings
    file's repository. A project is a folder with `fluxon.yaml` (or Orbit's
    `client/app.json`). Shared by all windows: devices, machines, the build queue, Keylo,
    updates. Jobs carry `project`; Builds shows its own, the status bar all. `conflicts`
    clashes only within one project; **a Mac job lives in `/tmp/fluxon/<project>/<job>/`**
    (pid, log, exit, runner), the still-running check reads that project's pids and the
    old `/tmp/fluxon-build.pid`, with `find`, never a glob (zsh), and `/tmp/ios.log`
    is a link to the newest TestFlight log. Settings has **This project** (saved with
    scope `project`, into the record) and **App** (the settings file); `snapshot` reads
    the app's values `outsideProject` and the project's from its record as it is now.
    `fluxon open` starts the app the way it last recorded starting (`engine/appLaunch.ts`,
    `app.json`). A New tab mounts no module and shows `Welcome` (Recent, and Pinned beside it: a
    `pinned` record in `projects.json`, never trimmed by `recordOpened`, set by `setPinned`). **A folder with no
    fluxon.yaml opens onto the setup steps** (`SetupSteps.tsx`, `main/setup.ts`,
    `project/setupPlan.ts`): `init`'s detection, Mac probe and text, with the person's
    edits and chosen Keylo keys (names only, `keyCandidates`); the plan is checked field
    by field (`cleanPlan`) and written only with no error, never over a file (`wx`). Such
    a tab has no project scope, so no module mounts.
  - **A tab shows its project's picture** (2026-12-11, `project/projectIcon.ts`): fluxon.yaml's
    `icon:` (relative to it, no `..`, a picture: `iconTypes.ts`; `badIcon` otherwise), else the
    first app's own, as its framework keeps it: Expo's `expo.icon`, Android's `ic_launcher` at the
    largest density, iOS's AppIcon set's largest PNG. Never a file outside the project. Main
    (`windows.ts` `projectIcon`) scales PNG, JPEG and ICO to 32 px with `nativeImage` and sends a
    data URL in the tab's view (SVG, WebP and GIF as they are, up to 128 KB), found again when
    fluxon.yaml changes.
  - **New project makes one from scratch** (2026-12-02, `NewProject.tsx` from `Welcome`,
    `main/newProject.ts`, `fluxon new`; both run `project/createProject.ts`). **Expo, React
    Native and Flutter come from their own generators** (`create-expo-app`, the React Native
    CLI, `flutter create`; `scaffold.ts` `generatorStep`), never a copy of their templates,
    which would go stale; **native Android and iOS from `templates/`** (no generator exists
    outside the IDEs), packaged as `extraResources` and found by `templatesFolder`. Tokens
    are `__NAME__`, `__TYPE__`, `__ID__`, `__PACKAGE_PATH__` and `__DISPLAY_*__` (escaped per
    file), and `gitignore` becomes `.gitignore` (a packaged dotfile can go missing). The
    Android template is AGP 9.2.1 on Gradle 9.4.1 (AGP's minimum), compileSdk 37 (Compose
    1.12 needs it), targetSdk 36; the wrapper jar is Gradle's own, checked against its
    published SHA-256. The iOS template is objectVersion 77 (synchronized folders, so a
    new Swift file needs no project edit) with a shared scheme. Both built clean
    (2026-12-02: a debug APK here, a Simulator build on the Mac). **Then the same for every
    kind:** the ids the generator didn't take (Expo's app.json; Flutter's applicationId
    and bundle ids, which `--org` can't give exactly, its tests' as `<id>.RunnerTests`;
    React Native's package, lock and the name under the icon), `fluxon.yaml` from
    `detectApps` + `initText` (no Mac probe: nothing is signed yet), a `.gitattributes`
    (LF, so a wrapper made here runs on the Mac), `git init -b main` unless the generator
    made a repository (create-expo-app does, on git's default branch, so it's renamed to
    main), one commit with every `gradlew` `--chmod=+x`, and `gh repo create --source
    --push` with the chosen account's token, which becomes the project's account. **The
    request is checked field by field** (`checkRequest`): the id's parts are letters and
    digits only and never a Kotlin or Java keyword (it's a Kotlin package too), the folder
    must not exist, and the generator's arguments come only from checked fields (the
    shell is needed for npx and flutter on Windows). **Nothing is deleted on a failure**:
    it stops, says where the half-made project is, and offers to open it. Flutter is the
    one kind not yet run against a real SDK (none on this PC or the Mac).
  - **Doctor is a section of Settings, in its Fluxon group** (2026-12-11): it checks the machines
    every build uses, so it is Fluxon's, not a tab of a project's work. It stays a module (bridge,
    `fluxon doctor`, registries) but `TabModules` leaves it out, and App hands its view to
    `SettingsPage` (`Doctor` prop), since Settings imports no module's view. Every run publishes
    `doctor.checked` (the project's root, how many need fixing), and the status bar, which asks
    once 8 s after a tab opens, shows **Doctor: N to fix**, opening Settings at Doctor. Settings'
    sections keep to 820 px (Doctor 1,120, the project file its whole width).
  - **Doctor checks, and installs only when asked** (2026-12-02, `doctor/service.ts`,
    `doctor/install.ts`): each problem's hint says what to install, and **Install** runs
    **winget here, always `--interactive`** (the installer's own window, never silent: a
    silent installer's environment broadcast stalled with an emulator open) or **Homebrew
    on the Mac** over ssh (`NONINTERACTIVE=1`), after a confirm naming the command; anything
    with no package Fluxon vouches for (the Android SDK, Keylo, Flutter on Windows, Xcode) is
    its download page. **Only the check's id crosses from the page**; main works out the
    command again (`installerFor`). **Every Doctor run, install and project Android build
    first rereads the environment from the registry** (`engine/windowsEnv.ts`
    `refreshWindowsEnv`: PATH, `FVM_CACHE_PATH`, `FVM_HOME`), so a tool installed any way
    while Fluxon is open is found without a restart; Windows hands a process its
    environment once, at start.
    `fluxon install-tool <check>` is the same in a terminal and **never offered over MCP**. Beside the Android tools and Keylo it checks git and Node
    (always needed: builds pull and push, and the helper scripts run under `node`), gh
    (a warning: only the GitHub tab and New project's repository need it), and Flutter
    here, Flutter and CocoaPods on the Mac. **Those three count as missing only when the
    open project needs them** (`needsOf`: a Flutter app; one with iOS for the Mac's
    Flutter; an Expo, React Native or Flutter iOS app for pods), read from its fluxon.yaml
    or `detectApps`; otherwise they're **`optional`** ("Not needed"), shown but never
    counted as something to fix, so a PC with no Flutter app isn't told to install it. The
    Mac's Flutter is looked for where the iOS build script looks (`MacFlutterPath`), and
    Flutter on Windows is a batch file, so it runs through `cmd`.
  - **Android builds can run on the Mac** (2026-12-02, `project/macAndroid.ts`, `builds/service.ts`
    `runAndroidOnMac`): `on: 'mac'` splits the plan. Only the hooks, prebuild or Flutter's
    configuration, and Gradle run there (`macAndroidScript`, detached under `script`, followed by
    `followOnMac`, shared with iOS); the version code, signer check, upload and push stay here,
    and the version file's text rides in the script. **The Mac builds the commit**: `matchMac`
    first (it skips the asking job via `except`), and the script refuses any other HEAD; this
    PC dirty (tracked files) or unpushed refuses `--on mac` and keeps Auto here
    (`macReadyForAndroid`). **The key is four base64 lines on ssh's stdin** from
    `signing-payload.cjs` (run under `keylo run` like gradle-signing.cjs), into `$J/sign`, which
    perl reads into `ORG_GRADLE_PROJECT_android.injected.signing.*` before exec'ing Gradle: never
    an argument, deleted by the trap. The output is copied back with scp into the PC's
    `outputDir` (as `.part`, then renamed). Auto (`placeAndroid`) uses the Mac only when
    `busyReason` says this PC is busy (CPU over 75% in a 1 s sample, under 4 GB free, a floor, never a share, or
    a local Android job). The CLI's `--on` builds the project it runs in, on its own Mac
    checkout. The Mac's Java and SDK are found by
    `MacAndroidTools` (java_home, then Homebrew's keg-only openjdk, which installs without sudo).
  - **A pinned Flutter is the only Flutter** (2026-12-02, `project/flutterSdk.ts`): FVM's
    `.fvmrc` (or FVM 2's `.fvm/fvm_config.json`) in the app's folder or above it, never
    above the project. Android builds run that SDK's `flutter` by path, the Mac's script
    puts `macPinnedFlutter`'s folder first on its PATH (Doctor runs the same snippet), and
    **a pin that isn't installed stops the build** (`flutterNotInstalled`), **never a fallback
    to the PATH's Flutter**: go-mobile, pinned to 3.35.2, built with 3.50.1 got two migrator
    flags in gradle.properties, a re-resolved pubspec.lock, and then a refusal of its Gradle
    8.11.1. Doctor's Flutter checks then look for that version (`Check.pinned`, its label
    and hint say which) and Install runs `fvm install <version>` (Pub's `fvm.bat` when fvm
    isn't on the PATH, through a shell) or opens FVM's page. The version must pass
    `SafeVersion` or it pins nothing, since it reaches a shell script. On Windows, cmd is
    run as `.\flutter.bat` in the SDK's bin folder: Node turns off cmd's current-folder
    search, and a bare `flutter` there ran the PATH's.
  - **A command is its folder's project's** (2026-12-04, `src/cliScope.ts`): `src/cli.ts` runs
    every command `inProject` of the folder holding `fluxon.yaml` at or above the current one
    (`findProjectFile`), or `--project <folder>`'s, scoped from its record as a tab is
    (`scopeOf`). Before, the CLI had no scope, so `repoRoot()` and the Mac checkout were the
    settings file's, the last project opened: run in Keylo's folder, `fluxon install` put
    Orbit's release APK on an emulator. **A project with no Mac checkout has none, never
    another's**: `macCheckout()` is undefined, and a step that needs one throws
    `NoMacCheckout` (`requireMacCheckout`), which says how to set it (Settings → This project,
    or `fluxon settings project set macRepo <path>`). Outside every project a command keeps
    the settings file's repository, and that project's record's Mac checkout, and says which,
    once (`announceUnscoped`). Builds
    offered for a device must carry the project's app id: Gradle's `applicationId` in
    `output-metadata.json`, a simulator `.app`'s `CFBundleIdentifier` (`idBelongs`); `dist/`
    has no metadata and is judged by its path. **`build [app] <platform> <variant>` is read
    by position** (`buildWords`), never by looking for `android` or `ios` among the words:
    Tauri's apps are often called that.
  - **Progress is `FluxSpinner`** (`src/ui/FluxSpinner.tsx`, 2026-11-24): the splash's
    field in miniature, SVG `animateMotion` along the mark's paths so it is right at any
    size, always the splash's cyan (dark on a cyan button), still under reduced motion.
    A busy `IconButton` shows it instead of a spinning icon. A rule that colours a
    container's `> svg` must exclude `.flux-spinner`, as Doctor's summary does.
  - **Application events** (`src/shared/events.ts`, 2026-11-24, Keylo's idea): whoever
    changes something publishes a named event (`publish` in `engine/events.ts`), main
    sends every event to every window on `app:event`, and a component subscribes by name
    (`useAppEvent`, or `window.fluxon.events.on`) without knowing who made the change:
    this window, another, a terminal, a build finishing. Today: `settings.changed` (with
    `outside` when the settings file changed outside every window, watched every 2 s by
    `settings/watch.ts`), `job.changed`, `devices.changed`, `update.checked`. **Events are
    facts; streams stay a module's channels** (build output, log lines, Metro, trip
    progress): never put a stream on the event channel. A new event goes in `AppEvents`
    and `AppEventNames` together; the bridge drops any name it doesn't know, and holds one
    IPC listener however many components subscribe. `engine/events.ts` has no Electron,
    so services the CLI runs can publish; nothing listens there.
  - **CPU and memory on the status bar** (2026-12-11, `SystemMonitor.tsx`, `settings/system.ts`): a
    sparkline and two numbers, amber over 85% CPU or 90% memory, asked every 2 s only while the
    window is shown (`os.cpus()` deltas, Electron's app metrics for Fluxon's own share), five minutes
    kept in the page. It opens a drawer: tiles, a chart each for CPU and memory (one axis, crosshair),
    each core now.
  - **The Gradle daemons drawer** (2026-12-14, `GradlePanel.tsx`, `builds/daemonStats.ts`; artboard
    "Fluxon: Gradle daemons panel"): a wide drawer (`Drawer`'s `wide`) with tiles (how many, CPU
    now, memory held against the PC), the PC's memory bar with the daemons' part, and a table: a
    minute of CPU as a sparkline, memory, Working or Idle (and for how long), and Stop per row;
    Stop idle and Stop all below. CPU is processor time between readings (`$p.CPU` on Windows,
    `ps`'s `time` elsewhere), so main keeps a `DaemonTracker`; the drawer reads every 2 s while
    open, the bar every 30. **While a build runs here**, Fluxon can't see which daemon it holds,
    so only a Gradle daemon of another version than a working one may be stopped (`locked`);
    Kotlin daemons, the working version, and everything before any works stay locked, in the
    window and in `stopGradleDaemonsById`, which used to refuse every stop during a build.
  - **The Mac's CPU and memory beside this PC's** (2026-12-15, `engine/macStats.ts`, `MacPanel.tsx`):
    one ssh call every 5 s, one at a time, only while the window is shown and the device list says
    the Mac answers (a call it doesn't answer waits 30 s). `MacStatsScript` is read-only and takes
    no input: cores, memory and page size, `top -l 2`'s second CPU line, `vm_stat` (used = active,
    wired and compressed, as Activity Monitor counts it) and `ps`; parsed here. Its drawer is the
    Gradle drawer's pieces: tiles, the memory bar, a chart each, the busiest processes by CPU then
    memory (CPU of one core, as macOS counts it). Nothing on the Mac is changed from it. Chromium on
    Windows marks a fully covered window hidden, so both monitors pause behind other windows too.
  - **A status bar along the bottom** (`StatusBar.tsx`) says whether the PC and the Mac
    answer, whether they hold the same commit (compared in full: `--short` differs in
    length between repositories), devices running, Metro, and what is building. Status
    only, from the calls the tabs already make; it never blocks the window opening.
  - **Every action is an icon, with its words as the tooltip** (2026-10-14).
    `src/ui/IconButton.tsx` and the shapes in `src/ui/glyphs.ts`, one per act, so Stop is
    the same square for a log, a route, Metro and a build. The label is still the
    `aria-label`, from the locale files as before; a hint sits under it in the popover
    and is the button's `aria-description`. `tone` keeps what colour said: `primary` for what a panel is for,
    `danger` for what cannot be undone (Uninstall, Cancel). A label that changes with
    state (Booting…, Copied) changes the tooltip. "Keep refreshing" became a Live toggle
    with `aria-pressed`. **Not icons, deliberately:** tabs, list rows (devices,
    recipes), a link inside a sentence ("Show in folder"), and buttons whose words are
    the content, like Push's sample payloads. `showLabel` puts the same words beside
    the shape for an action with room for them; the same words, never others, so the
    text, the tooltip and the accessible name stay one string.
  - **Confirms are the window's own dialog, never `window.confirm`** (2026-10-15,
    `src/ui/Confirm.tsx`, `askConfirm`). On Windows Electron's native confirm leaves the
    page unable to take focus once it closes: after deleting runs the GitHub tab's selects
    would not open and Refresh did nothing, until the window was blurred and refocused.
    A `<dialog>` drawn by the page never takes focus away, so there is nothing to lose.
  - **Tooltips are the window's own popover, never `title`** (2026-10-14,
    `src/ui/Popover.tsx`). An element sets `data-tip` (what it is) and `data-tip-hint`
    (the explanation that used to be a line of small text under it); one layer mounted
    in `App` watches the document, shows after 350 ms on hover or at once on keyboard
    focus, sits above its element unless the top bar is in the way, and hides on
    Escape, a press, a scroll or the window losing focus. It is `aria-hidden`: the
    element carries its own name and description. A `title` left on an element would
    draw the browser's tooltip on top of it, so none remain.
  - **The App tab's Control is one button bar** (`.button-bar`): Launch, Stop, Clear
    data and Kill joined edge to edge, Uninstall alone at the far end so it cannot be
    reached by sliding off its neighbour. Its build list is `BuildPicker`, the device
    picker's shape: a chip for whether the build needs Metro, the time, and the file
    cut to its last two folders (the whole path is the popover).
  - **It lists only builds that can go on the device** (`devices/fit.ts`, 2026-10-14):
    same platform, same form, same machine. An Android build's form is its Gradle
    `output-metadata.json` versionCode where there is one (Wear's start at
    `WearVersionCodeFloor`, 100000), else its name in `dist/` or the project it came out
    of, read from the path *under the repository*; a simulator build's is its SDK folder
    and product, which must agree, and the watch app embedded in `Orbit.app` is not
    offered twice. A device that could not be asked whether it is a watch is judged by
    its names (`wear`/`watch`), never taken as a phone. An empty list says which kind of
    build the device takes and what makes one; a tvOS or visionOS simulator takes none.
  - **The device list refreshes itself every 10 seconds** (`ListRefreshMs`), quietly,
    one at a time and not while the window is hidden, so a phone plugged in or a watch
    dropping off Wi-Fi shows without pressing refresh. Tools get its count as `tick`;
    the App tab re-reads its build list on it, so a build made in a terminal appears.
  - **Install shows its progress** (2026-10-28, `engine/androidInstall.ts`): Android
    installs by the package manager's session commands (`install-create`, write,
    `install-commit`) instead of `adb install`, which said nothing for the five minutes
    a watch build takes over Wi-Fi. The window's console shows each step, a bar with
    MB/s while sending, and the device's own answer; `fluxon install` prints the same
    in tenths. **The write is `adb exec-in`, never `adb shell`**: on Windows `adb shell`
    alters binary stdin and the commit refuses the result as not an APK. `exec-in`
    returns before the device closes the file, so a commit answering `Files still open`
    is asked again. A failed install abandons its session.
  - **The App tab says when a build is signed with another key than the installed
    Orbit** (`engine/apkSigning.ts`), before Install fails with
    `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. Both sides are the first signer's certificate
    from the APK's v3 (else v2) signing block, SHA-256: a local build read directly, the
    installed one through its last ~600 KB over `exec-out tail | head`, never the whole
    APK. **Not `dumpsys package`'s `signatures:[…]`**, which is an identity hash of a
    system-server object and matches nothing computed from a certificate. Measured
    2026-10-14: the Pixel's Play copy is one key, every local debug build (phone and
    watch) the debug keystore's. Only same, different or unknown leaves main.
- **Settings is the last tab** (`modules/settings`, `fluxon settings [set <key> <value> |
  unset <key>]`, 2026-10-13): the repository folder, the Android SDK folder, the Mac's
  ssh host, the Mac's repository path and the GitHub account (2026-10-15, offered from
  the accounts signed in to gh), so a copy running outside the repository can be told
  where things are. One JSON file for the window and the CLI, located with `os`
  rather than Electron (`%APPDATA%\fluxon\settings.json`, `~/Library/Application
  Support/fluxon/` on macOS, `$XDG_CONFIG_HOME` or `~/.config` elsewhere), written
  atomically, and a missing or malformed file is no settings rather than a crash.
  - **Environment, then saved setting, then default**, per value (`resolveSetting` in
    `engine/settings.ts`): `ANDROID_HOME`/`ANDROID_SDK_ROOT` and `FLUXON_MAC_HOST`
    still win, and a saved value they override is shown as not in effect. An unusable
    value from any source (a folder without `client/app.json` or `platform-tools/adb`,
    an unsafe host or path) is passed over and named, never used.
  - **Every reader asks on every call** (`repoRoot()`, `localAdb()`, `macHost()`,
    `macCheckout()`), so a save is in effect at the next command with no restart; the parse
    is cached on the file's size and mtime, and only the walk-up is cached for good.
  - **The Mac checkout is only ever a project's own** (2026-12-04): `macRepo` in its record
    (projects.json), read through `macCheckout()` / `requireMacCheckout()` in
    `engine/projects.ts`; no app-wide value, no default. Settings → App and app-level `fluxon
    settings set|unset` don't offer it (`AppSettingKeys`), and the CLI points at `settings
    project set macRepo`. An old settings file's app-wide `macRepo`, or the default
    `~/development/orbit` it fell back to (`LegacyMacRepo`, its one copy: a test fails if
    `development/orbit` appears anywhere else in `src/`), is moved once into the record of the
    settings file's `repo` when that record names none (`moveAppMacCheckout`, marked by
    `macCheckoutMoved` in projects.json), then dropped from the settings file. It goes into
    remote shell lines *unquoted*, so `~` expands, which is why `isSafeMacPath` refuses
    anything that would need quoting instead of quoting it.
- **The GitHub tab is the repository's Actions runs and open pull requests**
  (`modules/github`, `fluxon runs [page]` and `fluxon prs`, 2026-10-15): runs a page of
  50 at a time with workflow and status filters, ticked (shift-click for a range) and
  deleted in bulk after a confirm naming the count; pull requests with checks and
  mergeability, merged one at a time after a confirm naming the number and title. The
  repository is `owner/repo` off this checkout's `origin` (`github-personal:tulde23/orbit.git`
  here), `DefaultRepo` failing that.
  - **gh runs in main, as the account in Settings → GitHub account**, never gh's active
    one: on this PC that is jtully-svg, which cannot see tulde23/orbit. Unset, the tab uses
    the one signed-in account (`gh auth status --json hosts`) that can see the repository,
    and asks for a choice when there are none or several. The header says "as <login>".
  - **The token is `gh auth token --user <login>`, in memory only**: passed to gh as
    `GH_TOKEN` in its environment, never as an argument, never logged, never sent to the
    window, never written down. The cache holds one account, so switching drops the old
    token; a 401 forgets it. Only the login is saved.
  - **Saving the account in Settings reloads the tab at once** (`settings:changed`), and
    every list answer carries a ticket (`createLatest`), so one asked for as the old
    account and answering late is dropped. `fluxon settings set githubAccount …` is
    another process and is picked up at the tab's next refresh.
  - **Only completed runs can be ticked**: GitHub refuses to delete a queued or running
    one. Main re-reads a PR and judges it (`mergeVerdict`) before merging, merges with
    `merge_method=merge` pinned to the head the window showed, and never deletes the
    branch. `mergeable` is computed lazily by GitHub, so a null is read once more and
    then shown as Checking. Deleting and merging are tested against a fake gh only.
- **`npm run package` makes an installer and a portable `.exe`**
  (`dist/fluxon-setup-<version>.exe`, NSIS, per user, no admin; `dist/fluxon-<version>.exe`;
  `electron-builder.yml`): the window only; the CLI stays source. It needs the
  project's repository on this PC and finds it through Settings. Unsigned, so
  SmartScreen warns on first run, and it runs the code it was built from: rebuild after
  a pull, or let it update itself (below). The helper scripts go in its resources
  (`extraResources`), outside the asar, so node can run them.
- **Released and updated from GitHub** (2026-11-20; from this repository since
  2026-11-24). `.github/workflows/release.yml` builds every change that reaches main and
  publishes `fluxon-v<major>.<minor>.<run number>` in `tulde23/fluxon` with both files,
  newest five kept; notes alone do not release. The patch is stamped in CI, never
  committed; raise major.minor in package.json by hand. **Four jobs, so a failure reruns
  only itself** (2026-11-25): test (Linux), package (Windows, the .exe files as the run's
  artifact), publish (Linux, from the artifact), prune. A failed publish is "Re-run
  failed jobs", never a rebuild. **Publish makes a draft, uploads, then publishes**, each
  call retried four times (GitHub's release API answers passing HTTP 500s), so a
  half-uploaded release is a draft the updater never offers, and a rerun finishes it.
  **The updater reads only `ReleaseRepo`, never the project's repository**
  (`shared/release.ts`), and **the Builds tab's app-tag suggestion skips both
  `fluxon-v` and Orb Studio's old `orb-studio-v` tags** (`isToolTag`), which are still
  in Orbit's repository. The window asks `gh` (the owner's token, as everywhere here)
  15 s after start and every 6 hours; the status bar and Settings say when one is newer,
  and Settings' Update and restart (`settings/update.ts`) downloads the file for this
  kind of copy and hands it to a detached PowerShell step, then quits. **Never replace the
  running .exe from inside it, and never start the new one before this one has exited**
  (2026-11-24): the rename failed with EBUSY, and a new copy that finds the
  single-instance lock still held hands itself to the dying one and exits. **The step is
  started outside Electron's process job** (`settings/outliveApp.ts`: WMI's
  `Win32_Process.Create`, else `cmd /c start`, never `spawn({ detached: true })`, which
  Electron kills on quit; 2026-11-25, 0.1.13 closed and never came back). It waits on
  Fluxon, and on its parent only for a portable copy (an installed copy's is Explorer,
  which never exits). The step waits
  for Fluxon to exit, runs the installer with `/S /D=<its folder>` or copies the portable
  .exe in (retrying while held), and starts it with a `--project` per window that was
  open. Only a packaged copy updates: portable (`PORTABLE_EXECUTABLE_FILE`) or installed
  (`Uninstall Fluxon.exe` beside it); `npm run dev` says to git pull. The status bar always
  shows the window's version (`settings:version`, read at once, never waiting for gh).
  `check.yml` typechecks and tests every pull request on Linux.
- **The code bar's Pull and refresh pulls both machines** (2026-11-20, `builds/pull.ts`):
  fetch, then **fast-forward only**, each machine on its own branch. It never merges or
  rebases. Diverged: says so, with the files a merge would conflict in from
  `git merge-tree --write-tree` (git 2.38+, touches nothing). Behind with uncommitted
  changes the incoming commits also touch: names them and offers Discard and
  fast-forward, which discards **only those files**, and only if they are still exactly
  the ones shown (main recomputes; the window cannot name others). Refused per machine
  while a build uses that checkout. Before this the button only re-read the state.
- **Devices works with the tab's project's apps, never Orbit's by constant** (2026-12-01,
  `modules/devices/deviceApps.ts` pure, `projectApps.ts` reads fluxon.yaml and app.json).
  `appOn(device)` is the app and the id it goes by there: a phone's app on a phone, a watch
  app (a Wear version-code range, or a folder named wear/watch) on a watch, an iPhone app's
  `<id>.watchkitapp` on an Apple Watch. Builds are the APKs in each app's Gradle or Flutter
  output folder and `dist/`; simulator builds `<scheme>.app` / `<scheme>Watch.app`; crash
  reports are listed, then the app's own read (no pattern built from a scheme reaches a
  shell; `SafeName`). Metro's link is the Expo app's `exp+<slug>`. A link may be https or
  any scheme but those that drive the device. **What was Orbit's own is the project's
  `devices:` block** (project.ts `DevicesExtras`): `links`, `pushes` (payload files),
  `typing`, `wear` (its capabilities, which `parseWearLink` takes). The words say
  `{{app}}`, filled with the device's app's name by tools/shared.tsx's `t` (`setAppName`
  from the view; one per page). Orbit's own links, notifications and accounts belong in
  Orbit's fluxon.yaml.
- **Device tests are Maestro flows** (2026-12-03, `project/maestro.ts`; the Tests tab, `modules/tests/`, since 2026-12-10):
  an app's `tests:` folder (relative to its root, like `android.root`) holds them. A run is a
  `fluxon` job, `ProjectRun` kind `test` (`planProjectJob` → `planTests`), so the log,
  Cancel and history are a job's; one per device (`test:<serial>` workspace). The tool shows
  the run's log itself and lays out Maestro's report (`readRunReport`: report.xml, then each
  flow's `<stamp>/<flow>/commands.json`, Maestro 2.x's layout) step by step; screenshots and
  logs reach the window only through `testImage`/`openTestFile`, inside that job's folder
  (`inRun`). A flow's description is the first paragraph of its top comment (`describeFlow`). **A flow is read and edited in the window** (2026-12-11, `FlowViewer.tsx`, the project file's Monaco, plain YAML): main reads and writes only a listed flow (`readFlow`, `saveFlow`), and a save publishes `flows.changed` (Tests and Devices reread) and `checkout.changed`; the viewer says a saved flow is only this checkout's until a commit and a pull request merge it. Open Maestro Studio went: Maestro 2.13 no longer bundles it (it's a desktop app of its own).
  Maestro is a batch file on Windows, so the step runs in a shell with every path quoted
  (`quoted`); `MaestroEnv` turns off its first-run analytics question, which a job can't
  answer. The JUnit report and screenshots go to `testsFolder` (Fluxon's config folder,
  never the repository), `readJunit` reads it, and the job carries `tests` so the tool
  shows each flow; `revealTests` opens only that job's folder. Doctor's `maestro` check is
  needed only when an app has tests, and looks in `~/.maestro/bin` as well as the PATH
  (`maestroCommand`).
  - **The flows table has one Last run column** (2026-12-11, `lastResults`): each device's newest result counted, the worst first, devices named in the popover; a column per device went, since it grew with every running emulator.
  - **The tab is the canvas's boards 1-5 and 7** (2026-12-10, `FlowsPage`, `RunView`,
    `HistoryPage`, `model.ts` pure): flows down the side and devices across; a run panel
    whose devices include off emulators and simulators (booted and waited for first) and
    greyed ones with the reason. **A run is a batch**: every device started together shares
    a `batch` id (request, job, `run.json`; checked `^[A-Za-z0-9-]{1,40}$`), and History,
    the Run view and the status bar's "Tests: last run" count batches; a run without one is
    its own. Per-run overrides ride on the request: `biometrics` (else the app's
    `biometrics:`), `stepShots` (only with `record: 'all'`: Maestro has no per-step
    screenshot, so the player cuts each step's picture from the video). Live lane progress
    is parsed from Maestro's console (`parseProgress`), then corrected from the report.
    Flaky judgement and its explanations are computed from the runs, never stored.
    Compare with last pass is `git log` between two commits checked as hex in main.
  - **iOS simulators run through the Mac** (2026-12-08): Maestro drives a simulator only
    from the Mac it runs on, so `planTests` with `platform: 'ios'` makes five steps: clear a
    folder of the run's own in the Mac's `/tmp/fluxon-tests/`, scp this PC's tests folder
    there (the flows as they are here, not the Mac's checkout), run Maestro over ssh
    (`MacMaestro`: Java found as `MacAndroidTools` finds it, put on the PATH, since
    Homebrew's openjdk isn't linked; analytics off; `~/.maestro/bin` first), then **always**
    scp its folder back to the run's folder and remove the Mac's copy. `always` steps run
    after a failure (a failed flow is the common case), and the first failure's code stays
    the run's (`runTestSteps`, and the same rule in the job loop). The run's folder is made
    first (`prepare`) and the copy back takes what's *in* the Mac's `out/` (`out/*`, globbed on
    the Mac): copying `out/` itself relied on scp creating the folder, and a recording made it
    first, so the report landed in `out/report.xml` and the run read as having none. Doctor's `macMaestro` (and `macJava`
    becoming needed) applies when an app with tests has an iOS side. Maestro's iOS driver
    can lose its simulator ("Device became unreachable") and stay stuck until the simulator
    restarts: that is Maestro, not the run's plumbing. So each run first stops any Maestro
    driver on its simulator (`pkill -f` on the driver's xctestrun and the UDID).
  - **`biometrics: match`** (an app's, 2026-12-08, `matchBiometrics`): Maestro can't answer
    Face ID or Touch ID, so an app that unlocks with them could never be tested past its lock
    screen. The run enrolls the simulator, and a loop beside Maestro posts BiometricKit_Sim's
    face and finger match once a second while the session's shell lives (`kill -0 $S`). It
    starts after the pkill: macOS pkill spares only its ancestors, and the loop's subshell
    carries the pattern in its command line, so it would be stopped by it.
  - **A flow's own screenshots** (2026-12-08): `takeScreenshot: <name>` lands in the run's
    folder as `<stamp>/<flow>/takeScreenshot/<name>.png` (Maestro 2.13, checked on a real
    run), a `TAKE_SCREENSHOT` artifact in commands.json, so `readRunReport` lists them per
    flow (`screenshots`) beside a failure's `SCREENSHOT`. The run's Screenshots view
    shows them; **saving is always asked for** (the tool's Save, or `fluxon test
    --save-shots[=<folder>]`), never done by a run, since it overwrites files in the
    repository. It goes to the app's `screenshots:` (relative to its root, needn't exist
    yet) or a chosen folder, in a folder per device (`deviceFolder`, from report.xml's
    `device`), every path through `inRun` so a name can't leave it.
- **Tests is a tab** (2026-12-10, `modules/tests/`): the flows of an app × the devices that
  can run them, each cell the flow's last result; tags (`tags:` in a flow's header, `TagPattern`,
  run as `--include-tags`) and a search narrow them; one Run starts a job per chosen device (each
  its own `test:<serial>` workspace, so they run side by side), with `flows`, `tags`, `retry`,
  `clearState` (`pm clear`, Android only) and `record` on the `test` ProjectRun, every field
  checked in builds/main.ts. **Retry runs only the failed flows once, into `<folder>-retry`**, and
  `withRetry` makes a pass there `flaky`, never plain passed. **Each run writes `run.json`** into
  its folder (`writeRunRecord`, the CLI's with `from: 'cli'`), and the tab's History and `fluxon
  tests [flaky]` read those, never the in-memory jobs, so they outlast a restart; a flow is flaky
  when it both passed and failed on one commit and device, or passed only on a retry
  (`flakiness`). A run is named by its folder's name only (`RunName`), and main finds the folder.
  Install-first happens in the window (the newest fitting build, `devices.builds`) before the
  job starts.
  - **A run's recording** (`engine/runRecorder.ts`): Android loops `screenrecord` (it stops
    itself at 3 minutes) into numbered parts, each stamped with this PC's clock as it starts,
    with `show_touches` on and restored; iOS runs `simctl io recordVideo` detached on the Mac,
    its start in the Mac's clock (perl's Time::HiRes), stopped with SIGINT. Maestro runs where
    the clock was read, so a step's `at` (commands.json's `timestamp`) minus a part's start is its
    place in the video. Kept on failure or always (`RecordWhen`); a cancelled run drops it.
  - **`fluxon-media:`** (`main/media.ts`, `mediaFile` in engine/captures.ts) is how a page plays
    a video or shows a saved picture: only `.mp4 .webm .png .jpg .gif`, only inside the tests
    folder and Downloads/Fluxon, ranges answered, CORS open so a canvas drawing a frame isn't
    tainted. **Never base64 a video over IPC**, and never serve `.html` through it. The CSP
    allows it for `img-src` and `media-src` only.
  - **Walkthroughs are made in the window** (`ui/RecordingPlayer.tsx`): a canvas draws the video
    and each step's caption and MediaRecorder writes it (MP4 where Chromium can, else WebM), so
    no ffmpeg; it plays the stretch through once, in real time. Long waits cut to a second
    either side (`cutStretches`). The step-by-step page is one HTML file of JPEG frames.
  - **The captures library** (`engine/captures.ts`, `ui/CapturesLibrary.tsx`, the tab's
    Captures view and Devices' recent strip): Devices' screenshots and recordings stay in
    Downloads/Fluxon and are listed in `captures.json` beside the settings; a test recording
    stays in its run's folder and is listed from its run.json. **Deleting is only on asking, and
    only a file inside those folders. A test recording nobody kept goes after `KeepDays` (14) at
    start (`pruneRecordings`); nothing in Downloads ever goes by itself.** A hand recording keeps
    the taps, keys and typing sent through Fluxon as its steps; typing as a length only, since it
    may be a password.
  - **Deleting is asked for, in bulk too** (2026-12-11): History ticks runs (or Clear history by
    age, `ui/AgeMenu.tsx`, shared with Builds) and `deleteRuns` removes each run's whole folder and
    its `-retry`, only this project's and never one whose run.json says running; Captures ticks
    several (`deleteCaptures`, each by `deleteCapture`'s rule) or clears by age, never a kept one.
  - **Every Tests page remembers where it was opened from** (2026-12-11, `Page.back` in
    `tests/view.tsx`), and Back says where it goes. A History row opens its report (the first
    failed device's), each device name its own; a report with a recording opens on it.
  - **One screen asks for another through `ui/navigate.ts`** (a page event App listens to):
    Devices' Tests shortcut opens Tests with that device chosen. Modules never import each
    other's views.
- **Stores is a tab** (2026-12-17, `modules/stores/`, `fluxon stores [app]`; artboard
  "Fluxon Stores tab", board A): a card per app and store. **One `keylo run` of `project/stores-read.cjs`
  reads both stores**, so one identity check and no key in Fluxon's process; `planStores` hands each key
  over once by name. **Never read unasked**: opening the tab shows `stores.json` (beside the settings,
  by project), and only Refresh asks. A store that didn't answer keeps its earlier answer, marked
  (`mergeStores`). **Play's rollout share needs an edit** (opened, read, deleted), which may end an
  upload's edit by the same account, so Refresh is refused while a bundle job runs (`maybeUploading`);
  a terminal's upload isn't seen. **Play's review state is `tracks/<track>/releases`** (no edit). Two
  apps on one listing are told apart by `versionCodeBase`. The picture is the newest Devices screenshot
  of the project on that platform and form. **Links open the app's own page** (`storeSite`): Apple's by
  the id a read gives; Play's from fluxon.yaml's `play.console`, since its address holds a developer
  and an app number no API gives (`playDashboard` keeps only those). Not offered over MCP.
  - **Every change is one confirmed action** (`actions.ts` `StoreAction`, `project/stores-act.cjs`): promote a
    Play build up its tracks, change a rollout, submit a TestFlight build, cancel a review, release, pause a
    phased release, reply to a review. Main checks each field (`parseAction`), then one `keylo run` does it
    **and reads that store again**, so it's one approval, with only that store's key (`narrowed`). **The
    script finds what the action names in the store as it is now, and refuses if it moved on**: the page may
    be old. Play's changes are one edit, deleted on a refusal. A track's content is replaced whole, so one
    that would drop another app's codes is refused (`keepOthers`). Apple's are separate calls: what can be
    refused is checked before the first, and each step done is shown. An open Apple submission holding
    anything but a version is refused, since submitting sends it all. A rejected version goes back in its own
    submission, each item `resolved`. **Never over MCP, and no CLI command**: a person presses it.
    `storesAct.test.ts` runs the script against fake stores; no test reaches a real one.
  - **No store's API gives a rejection's message** (checked in Apple's OpenAPI 4.6.1 and Google's discovery
    document, 2026-12-17). The person pastes it, and `stores.json` keeps it by store, app and build.
  - **Release notes are drafted from git** (`notes.ts`): the app's folder since the commit that set the live
    build's number ("build number to N", "version code to N"), else 30 days; a pull request's "What's new"
    section, else the title. Play takes 500 characters. A first App Store release has no What's New.
  - **Health** (`metrics.ts`, `project/stores-metrics.cjs`) is its own read and approval. Each part is asked
    separately, since each needs its own permission. Google's crash data is the Play Developer Reporting API,
    which must be on in the key's Cloud project; its downloads are CSV files in `pubsite_prod_<developer>`,
    the number from `play.console`. Apple's downloads and crashes need an ongoing analytics request first
    (the page's Turn on reports, an Admin key). **A report's signed address is never sent the token.**
- **Devices is a list, a screen and grouped tools** (2026-12-10): every device down the left
  (`DeviceList.tsx`, the picker went), the screen with the device's recent captures under it,
  and the tools in two named groups (the app; around it). **Its panel leads with what people
  come for** (2026-12-11, asked: boot, install, the log): the screen's actions are one toolbar
  (power, capture, captures, Wipe alone at the end), the tools open on **Install newest &
  launch** and Relaunch (`tools/QuickActions.tsx`, then Logs; power is the toolbar's "● Running" switch, Shut down under the pointer), and the tools are one strip of
  tabs, Logs first. **The log has a Summary** (`logStory.ts`, `tools/LogSummary.tsx`, styles
  shared with the build's in `ui/summary.css`): crashes, restarts, errors and warnings counted
  once by shape, busiest tags, each with Show in log. **A log stream is a tab's own**
  (`logs.ts` by the page's id, sent to that page only): one for the whole app let two projects'
  tabs stop each other's and show the other's filter. **Builds has lanes, History and
  Outputs** (2026-12-10): each job a lane with its newest line, the chosen one's console below;
  finished builds kept in `builds-history.json` beside the settings (`builds/history.ts`, test
  runs left out), with Build again for a fluxon.yaml run and Upload again while the job is still
  held.
- **Help is a page of the tab too** (`HelpPage.tsx`, 2026-12-01): the **Help** tab at the
  bar's far end, or F1, opens it on the topic for what is on screen; Esc, F1 again or any
  module tab leaves it. Topics down the left (what Fluxon does, projects and tabs, each tab,
  fluxon.yaml, the CLI and MCP, keys). Each module tab's tooltip is its one line from
  `help.json` `tabs`. **Help is short and written by hand; README.md is the full guide**, not
  rendered in the window (it is for GitHub: install, source, architecture, relative images).
  `help.test.ts` fails when a module, a Devices tool or a tab key has no line in Help; a
  change to the README's "What it does" means a change to `help.json` as well.
- **Settings is a page of the tab** (`SettingsPage` in settings/view.tsx, 2026-12-01; a
  dialog from 2026-11-20): opened and left by the **Settings** tab right after the modules'
  (icon and word like theirs, underlined while open), by Esc, its close button or any module
  tab; sections down the left (This project, Keys, Android, Mac, GitHub, About), the chosen
  one on the right. What it covers stays mounted (`page-host`, a hidden stage), so leaving
  loses nothing. About holds the version, Check for updates and Update and restart, and the
  settings file. The footer's version and update items open it at About. `settings` stays
  a module for its bridge and registries; `TabModules` leaves it off the module tabs.
- **The splash** (`Splash.tsx`, `splash.css`, redrawn 2026-11-24): faint field lines
  sweep in across the window and converge on the mark; its three lines draw in level and
  the outer two pinch (CSS `d` animation, so the level and curved paths are written with
  the same commands); the coral point snaps in with a flash and a shockwave; then
  particles flow along every line (`offset-path`), in through the point and out. 2.8 s,
  then it lifts away. Every module mounts beneath it, so it delays nothing; a click or key
  skips it; reduced motion gets the still picture and a fade. The window is `show: false`
  until `ready-to-show`, so no blank frame comes first. **To look at it without
  Electron**, serve `out/renderer` to headless Chrome with a stand-in `window.fluxon`
  whose calls never settle, and pause every `document.getAnimations()` at a chosen
  `currentTime`: `--virtual-time-budget` alone does not move them.
- **A screen is shown the way it's turned, portrait or landscape** (2026-12-15, `screenTurn.ts`,
  control.ts `orientation`): the window asks every 3 s while shown, and a change re-takes the
  screenshot; a wider-than-tall picture gets a wide frame with the Android keys in a line under it
  (the "On the screen" box went: its words are the screen's tooltip, and a simulator, which takes
  no input from here, shows nothing there). Android says its rotation (`dumpsys input`, else
  `dumpsys window displays`; `parseRotation` reads every way it has been printed) and its
  screenshot comes already turned. **A simulator's screenshot and recording never turn** (checked:
  an iPad in LandscapeRight still gave 2064 x 2752, sideways), so its turn is Simulator's saved
  window rotation (`defaults read com.apple.iphonesimulator DevicePreferences`,
  `parseSimulatorTurn`, read whole, no udid on the Mac's command line), and the window turns the
  picture on a canvas. **Saved captures are turned as seen**: a screenshot by the window
  (`turnPng`) before it's saved; a simulator's recording, by hand or in a test run, by its MP4's
  display matrix (`engine/mp4Rotate.ts`, no re-encoding; Chromium and QuickTime honour it), at
  the turn it had when recording began. `fluxon screenshot` from a terminal still saves the
  simulator's own picture.
- **A device is addressed by id, never by name** — `local:serial:emulator-5554`,
  `local:avd:Pixel_10_Pro`, `mac:sim:<udid>`, `mac:phone:<CoreDevice identifier>`. The issue exists because a name matched
  a phone. The kind comes from the adb serial (`emulator-NNNN` or not), never the
  model, and a physical device is drawn in the warning colour.
- **Physical iPhones and iPads are listed from the Mac** (2026-12-22, `engine/iosDevice.ts`,
  `parseDevicectlDevices`): `xcrun devicectl list devices --json-output -`, kept when
  `fidelity` is `physical` and the family is iPhone or iPad. Addressed by CoreDevice's
  identifier (a UUID, so `isUdid` holds it), never the hardware UDID or the name a person gave
  it. **`disconnected` is reachable**: devicectl keeps a phone's tunnel open only while it is in
  use and opens one on the next command, so a phone is `offline` only when it has no transport
  or is `unavailable`; Developer Mode off is `unauthorized`. They get the App tools only
  (`capabilities`: install, launch, stop, uninstall, info), through devicectl; stop finds the
  app's own pid by its bundle's executable (`appProcessId`), never an extension's (Orbit's
  location push extension runs from inside the bundle). They take a device build: an
  `-iphoneos` .app, phone only, found beside the simulator builds (`iosTarget`, fit.ts). Their
  screen, logs, crash reports and location need pymobiledevice3 and its root tunnel, which is
  step 2; until then the screen says so rather than failing.
- **Wipe and boot** (2026-12-11, `wipeById` in devices/service.ts, `fluxon wipe <id>`, MCP marked
  destructive): an emulator or simulator back to factory state, then booted, after a confirm naming
  it. A running one is shut down first (the emulator won't wipe an AVD in use; simctl won't erase a
  booted simulator), and an emulator waits to leave adb's list plus a moment for its AVD lock. An
  emulator starts with `-wipe-data -no-snapshot-load` (`emulatorArgs`): the Quick Boot snapshot holds
  the old data, and `-no-snapshot` would stop later boots saving one. A simulator is `simctl erase`.
  Never a physical device, nor a running emulator whose AVD the list doesn't know.
- **Booting a simulator never waits on `simctl bootstatus`** (2026-12-04, `waitForSimulator`
  in `engine/ios.ts`): over ssh it waited past three minutes with no end, while `simctl boot`
  had returned. It polls `simctl list devices -j` for Booted, bounded (`SimulatorBootMs`,
  then an error naming the last state), then looks for SpringBoard in `simctl spawn
  launchctl list` for up to `SimulatorReadyMs`; not seen there is said, not failed.
- **The Mac is `ssh mac`** in BatchMode (`FLUXON_MAC_HOST` or Settings overrides), so the
  tool holds no credential. Every value that reaches a remote command line is
  validated (`isUdid`, `isSafeName`) *and* single-quoted; the window can send a device
  id and nothing else, and the preload exposes four named calls rather than a generic
  `invoke`.
- **`simctl io … screenshot -` does not write to stdout.** It writes a file named `-`
  in the Mac's home directory. The engine uses a temp file and removes it even when
  the capture fails.
- **The engine is Node built-ins only**, so `fluxon` runs its TypeScript with
  `--experimental-strip-types` and no build. Keep it erasable-only: no enums, no
  parameter properties, no JSON imports in anything `src/cli.ts` reaches. The one
  exception is `yaml` (pure JavaScript, no dependencies of its own), for `fluxon.yaml`.
- **The install carries `fluxon`, `fluxon mcp` and `fluxon ui`** (2026-11-30, as Keylo
  does). `src/cli.ts` is also bundled as `out/main/cli.js`; `scripts/bin/fluxon(.cmd)`
  runs it on the app's own runtime with `ELECTRON_RUN_AS_NODE=1`, so code `cli.ts`
  reaches must work both from source and bundled (`__dirname` there, `import.meta.dirname`
  here; `loadT` reads `locales/` two folders up either way). **A window started from the
  CLI drops `ELECTRON_RUN_AS_NODE`** (`windowEnv`), or it starts as Node. The installer
  adds `resources\bin` to the user PATH by **writing HKCU\Environment directly** and
  broadcasting with a timeout (`assets/installer.nsh`), never
  `[Environment]::SetEnvironmentVariable`, whose broadcast hung for good in testing.
- **`fluxon mcp` runs each tool call as a child `fluxon`** (`src/mcp.ts`): stdout is the
  protocol, and a command's console.log would break it; a child also ends cleanly on a
  timeout or a cancel. The protocol is by hand (tools only), no SDK. Settings, keys,
  `init`, `open`, `logs` and `record` are not offered.
- **A project is its `fluxon.yaml`** (`src/project/`, 2026-11-24): its apps, their
  frameworks (`expo`, `react-native`, `android`, `ios`), store ids, signing and store keys,
  where its version is written, plus `hooks` and `recipes` for what Fluxon's own steps
  don't cover. Projects describe themselves and never script their builds: the build
  steps are Fluxon's. **Read strictly**: an unknown key is an error naming the key it
  was probably meant to be, since an ignored misspelled `signing` ships unsigned. Every
  problem has a line and column. **Secrets are references only** (`keylo:`, `env:`,
  `file:` with an absolute path), never read by the loader, and **a refused reference is
  never echoed**: a password pasted where its reference belongs would be printed.
  **Signing and App Store keys have parts** (`keystore`, `alias`, `storePassword`,
  `keyPassword`; `key`, `keyId`, `issuer`), or are one `keylo:` item holding them all.
  A `file:` path is read on the machine running the step; an `env:` variable is looked up
  in the environment, then the app's `.env.local` and `.env` there (Orbit's App Store
  Connect key is `ASC_KEY_PATH` in `client/.env.local` on the Mac); for a key file it
  holds the path. `fluxon init` writes a first one from `app.json`, Gradle and Xcode,
  leaving commented lines for what it cannot find, **and asks the Mac** for the iOS side
  (`src/project/probe.ts`): one read-only script under `/bin/sh` (zsh stops at a glob that
  matches nothing), printing names only. Certificates are cut down to their team on the
  Mac so no hash crosses, key files are listed and never opened, env files give their
  variables' names and never values, and the parser keeps only lines of the expected
  shapes. Machine facts (hosts, SDKs, which machine builds what) are per developer and
  go in Fluxon's settings, never `fluxon.yaml`; Linux probing comes with the machine list;
  **Android builds from `fluxon.yaml`** (`src/project/androidBuild.ts`, `fluxon build
  [app] android <debug|release|bundle> [--clean]`, 2026-11-24): hook, Expo prebuild only
  when `android/` is missing or `--clean`, Gradle, hook. **Hooks run in the app's root
  folder (its `root:`), on whichever machine runs that step** (2026-12-04): Android here,
  Android on the Mac and iOS alike. Never the Gradle folder, which an Expo app lacks until
  its prebuild (the hook failed with `spawn cmd.exe ENOENT`, Node's word for a missing cwd).
  `fluxon project` warns about a `node <relative path>` hook whose script isn't there. **Signing is AGP's injected
  signing** (`android.injected.signing.*`), so the key `fluxon.yaml` names wins over the
  project's own Gradle setup (proven: a throwaway key signed Orbit's Wear APK). It reaches
  Gradle as `ORG_GRADLE_PROJECT_<property>` from `gradle-signing.cjs`, started by `keylo
  run` (`--file` for the keystore, `--env` for the rest) or with local parts in its
  environment: never an argument. A release with no key named signs as the project's
  Gradle says (a fresh Expo app: the debug key), and the build says so.
  **A bundle's release options** (2026-11-25, `AndroidOptions`, `--prebuild --bump
  --upload --push`, ticked per row in the Builds tab): `src/project/play-release.cjs`
  sets the version code before Gradle (Play's highest in the app's `versionCodeBase`
  range plus one when Play has caught up, never lowered; `--bump` adds one; edited as
  text, and an Expo app.json gets one in **`expo.android` exactly**, found by key path,
  since plugin settings can hold an `"android"` too), checks the bundle isn't
  debug-signed (strict before an upload; fingerprints never printed), and uploads,
  ported from orb's `play upload` (draft-app retry, changesNotSentForReview, one retry
  when Play never answered). **The Play key reaches the script as a file** (`keylo run
  --file FLUXON_PLAY_KEY=<name>` or the project's own path); Fluxon never holds it.
  `--push` runs `push-build-number.cjs file <repo> <file> expo|gradle|pubspec`.
  **One Windows Hello check per Android build** (2026-12-11, `project/keyloSteps.ts`): a `keylo run`
  started without a terminal asks afresh each time, and a store bundle ran three (the version
  code from Play, Gradle's signing, the upload). `shareKeylo` folds every step from the first
  keyed one to the last into one `keylo run` of `keylo-steps.cjs`, which runs them in order and
  gives each only its own secrets (`keep`, `FLUXON_SECRETS`). Steps travel as base64 JSON of names
  and paths; a step's `env` (local key parts) rides the group's environment, never an argument.
  A build on the Mac keeps its separate runs (its signing payload goes over ssh in between).
  **One Windows Hello check per iOS build too** (2026-12-16, `keylo.ts` `keyloReadAll`): the App Store
  Connect key's parts and `mac/keychain` were a `keylo get` each, four prompts. Now one
  `keylo get <key> <keyId> <issuer> mac/keychain --json` (Keylo's one-approval multi-read, which prints one
  JSON object keyed by the names as given), read in the main process before the job starts (`keychain.ts`
  `iosSecretsFromKeylo`, handed to `runIosJob` as `secrets`); Settings → Keys' Test reads the same way.
  **stdout is never logged or put in an error** (a non-JSON answer is "Keylo's answer wasn't JSON"), and
  its buffer is zeroed after parsing. Errors carry Keylo's last stderr line (names only). **A Keylo from
  before multi-read** answers "Unknown option --json." / "Unexpected argument": then a `keylo get` each, as
  before; any other failure (declined) asks no more. It's `get`, so command rules apply to Fluxon's own
  program, as before, and inside a Keylo-launched Fluxon it rides the launch key.
  **Started by Keylo, an update restarts through Keylo** (`update.ts` `keyloRestart`, `Swap`'s `-Keylo`/
  `-KeyloApp`): `keylo launch "<KEYLO_APP>" -- --project=…`, with `KEYLO_ACCESS_KEY` and the other
  `KEYLO_*` run variables removed first (Keylo refuses a launch from inside a launched app). Keylo asks to
  approve the changed program once; declined or failed, the step starts Fluxon directly, as before.
  **Started without Keylo though it's on Keylo's Apps page** (2026-12-17, `keyloStart`): the status bar
  says so and offers the restart, which is the same step with `-Mode restart` (replaces nothing). `keylo
  apps --json` is names and paths, so it never asks; matched by program path. A status item, never a dialog at start.
  `KEYLO_EXE` (the launching Keylo) is the second place `findKeylo` looks, after `FLUXON_KEYLO`. **Fluxon's
  helper scripts run under `node`, never `process.execPath`** (in the app that is Fluxon
  itself), found by `ownScript`, and src/project's are packaged too (`extraResources`).
  **iOS builds from fluxon.yaml** (2026-11-30, `src/project/iosBuild.ts`, `fluxon build
  [app] ios <simulator|simulator-release|testflight>`): Expo, React Native and native.
  **App Store Connect is asked on this PC** (`appStore.ts`, `prepareIos`: version open,
  highest build across every version) and the Mac runs **one generated shell script**
  (`iosScript`), detached under `script` as orb's releases are (`runIosJob`, Cancel by
  pid); on a Mac it runs in place. The Mac needs nothing of Fluxon's. **The key reaches
  the Mac over stdin** (base64 line after the keychain password, `detachedLaunch`'s
  `secretFile`) into `$J/asc.p8`, which the script's EXIT trap deletes; never an
  argument, the runner or the log. orb's rules are kept in the script, each a refused
  upload once: number past the store and never lowered, written as text, Expo prebuild
  after it (clean when the version moved), pods under UTF-8, every app and extension in
  the archive checked with PlistBuddy, export with manageAppVersionAndBuildNumber false,
  xcodebuild's own upload. **A quoted `~` never expands**: Mac folders go through
  `macFolder`. **A build changes the Mac's checkout only as the project's own tools do**
  (looked at 2026-12-04): Fluxon writes the build number for TestFlight and commits it,
  and its output under the Xcode folder's `build/fluxon`; `pod install` (when a Podfile's
  lock and `Pods/Manifest.lock` differ) adds the workspace, `Pods/` and `Podfile.lock` and
  edits project.pbxproj, and a project's build phases (Tauri's `xcode-script`) may write
  its Info.plist. A project that commits those, as Expo and React Native do, stays clean.
  The script is tested end to end with stand-ins for Xcode, Expo and
  PlistBuddy against a real bare origin (`iosBuild.test.ts`), push included.
  **Flutter is a framework** (2026-12-01, `flutter.test.ts`): found by a pubspec.yaml whose
  dependencies hold the Flutter SDK, and never descended into (its `macos/Runner.xcodeproj`
  is not an app; a plugin, with no app module or Xcode project, is skipped). **Its number is
  the pubspec's `+N`**, for both stores (kind `pubspec` in play-release.cjs, the push and
  the Mac script), and **`flutter build apk|ios --config-only` runs before every Gradle or
  Xcode step**: it copies the number into local.properties and Generated.xcconfig, which is
  why the number is written first, and makes the Gradle wrapper Flutter doesn't commit.
  Flutter moves Gradle's output to `build/<module>` beside the pubspec. No
  `simulator-release` (Flutter has no Release for the Simulator). The Android configure
  step has run against a real SDK (go-mobile, pinned 3.35.2, 2026-12-02); the iOS side
  hasn't yet.
  **The Builds tab reads `fluxon.yaml`** (`builds/ProjectRecipes.tsx`, 2026-11-24): an
  Android card per app and the project's `recipes`, run as `recipe: 'fluxon'` jobs
  (`planProjectJob`, then `startPlannedJob`: problems come back as codes the main process
  words, before anything runs). `orb`'s recipes show only where `tools/orbit-cli/orb.mjs`
  exists. **Every job lists the places it builds in** (`workspaces`: a Gradle project's
  folder, `mac:<project>`, `recipe:<project>:<name>`), `orbWorkspaces` maps `orb`'s
  `uses` onto the same keys, and two jobs wait only when they share one. A `fluxon`
  recipe on the Mac has no pid file there: Cancel ends its ssh session. **A test copy of
  the app needs `--user-data-dir`**: the single-instance lock otherwise hands it to the
  running Fluxon, which opened a stray window and ran `orb` in InkStat (2026-11-24).
  **Keys live in Keylo 2** (`src/project/keylo.ts`, `keys.ts`, `fluxon keys [import]`),
  whose vault syncs between machines through a shared folder, so a build anywhere reads
  them with `keylo run`. Names are `<project>/<key>/<part>`, and **a key is found by its
  name alone**. Until 2026-12-01 Android keys had to be in the `Android` category and App
  Store Connect in `iOS`; Keylo 2.5's folders made a secret's folder its name's path
  (`orbit/android-signing/keystore` is in `orbit/android-signing`, and `set --category` is
  ignored for a name with a `/`), so that check failed every key and went. Never bring a
  category check back. **Settings → Keys says "Stored in"**: a key of several parts as the
  Keylo folder holding them, one part as a secret. **Test** (a key in Keylo, `testKey`,
  `key-check.cjs`) uses it as a build would and says each step, never a value: keytool opens
  the keystore, finds the alias and opens the key (a PKCS12 key opens with the store
  password, which keytool won't check, so the two must match); Google's token and an edit
  opened and deleted per Play app; App Store Connect finds each bundle id; the Mac keychain
  password unlocks the login keychain over ssh. Signing and Play run under `keylo run
  --file`, so their values reach only that process. Values go to `keylo set` as
  a file Keylo reads or on stdin, never as an argument; the import reads every value back
  through `keylo run --file` and compares SHA-256s before it changes `fluxon.yaml`, and
  leaves the originals. **Settings → Keys** (`keyStatus.ts`, `keysService.ts`) shares
  `fluxon keys`' status code and adds parts a key lacks; it refuses a name Keylo already
  has rather than replacing it, and a typed value goes only to `keylo set`'s stdin. Find Keylo by version (2.4.32 or later: 2.3's `run --file`
  refused a binary value, so a keystore couldn't reach a build), never by PATH alone: an
  update left 1.2.0 earlier on the PATH. A Mac shell script joins its lines with
  newlines: functions defined side by side with spaces don't parse. Over ssh, the Mac's
  Keylo can't open its vault (the login keychain is locked), which the Mac build steps
  must solve before they call `keylo run` there. **Unlocking the login keychain over ssh
  isn't enough** (tested 2026-11-24: unlocked, Keylo still answered "User interaction is
  not allowed"), so Mac steps take their keys from the PC's Keylo over the session's
  stdin, never from the Mac's. **The Mac's keychain password is `mac/keychain` in Keylo**
  (`builds/keychain.ts`): a signing job started without one reads it in
  the main process (never the window) and logs that it came from Keylo; not there, Keylo
  missing or the identity check declined, `start` throws `PasswordNeeded` and the window
  asks as before. A Keylo command on the Mac must get `</dev/null`: `keylo list` read the
  password meant for `security` from the session's stdin and hung; `fluxon project` checks it, finding the file from the
  current folder up to the repository's top as git does. Orbit specifics belong in
  Orbit's `fluxon.yaml`, never in Fluxon's code; `versionCodeBase` is Orbit's Wear
  100000 made into a setting.
- **The project file is edited in Monaco** (2026-12-11, `ui/YamlEditor.tsx`; Tests' flow viewer uses it too, schema-less): monaco-yaml
  with fluxon.yaml's JSON Schema (`project/projectSchema.ts`: completion, hover, a first check), and
  the loader's own problems as markers on their line and column; the loader still decides what is
  saved. **The schema can't import the loader** (the window can't load Node code), so
  `projectSchema.test.ts` holds its closed objects and choices to every key list `project.ts` reads.
  Monaco loads on first opening (its own chunk), YAML only (`monacoYaml.ts`, generated from Monaco's
  `editor.main.js` imports: redo after a Monaco update), with workers inlined (`?worker&inline`,
  blob: URLs the CSP allows, where a worker file beside a file:// page would not start). Both
  packages are devDependencies: Vite bundles them, so the installer needn't carry their sources. The
  renderer's `monaco-editor/esm/vs/` alias exists because monaco-yaml's worker helper imports a path
  Monaco 0.58's export map refuses.
- **No `"type": "module"` in its package.json.** electron-vite then emits CommonJS for
  main and preload, which a sandboxed preload requires.
- Its text is in `locales/en-US/`, one file per module plus
  `common`, `shell` and `cli`, shared by the window and the CLI, per *User-facing text*.
- **Devices has seven tools beside the screen**: App (install from `dist/` or
  DerivedData, launch, stop, clear, uninstall, `am crash`), Logs, Location (a fix or a
  route), Links, Conditions (airplane, battery, dark mode, Doze, log buffers), Push (simulator only)
  and Diagnostics (`exit-info`, or the Mac's crash reports); plus tapping and typing on
  an Android screenshot, and floating Download and Record buttons on it. What a device
  can do is one function, `capabilities` in `devices/api.ts`, which the window uses to
  explain a disabled control and **main checks again on every call**. A location is
  never simulated on a physical device.
  - **Diagnostics → Capture saves everything to one dated folder** (`dump.ts`, `orb dev
    capture <id> [folder]`, 2026-10-14): logcat (`-d -b all`), the buffer sizes,
    `exit-info`, Orbit's services, Doze, `dumpsys location`, Play services' location dump
    (the only record of *which* app asked for GPS), the package and the device's clock,
    plus `manifest.json` naming the build and any part that could not be read. The window
    writes to `Downloads/fluxon/captures/<device>/<local time>/`. Android only. It
    exists because a Pixel's main log held two minutes and a watch's about one, so the
    morning's question was already overwritten by the time anyone asked it. **The files
    hold the device's recent positions**: they stay on this PC and nothing uploads them.
    A part that fails is recorded, never thrown; the CLI exits 1 when any did.
  - **Diagnostics says who is using location on any Android device** (2026-10-14,
    `engine/fusedLocation.ts`, `fluxon location-users <id> [all]`): Play services'
    request log from `dumpsys activity service …GoogleLocationManagerService`, read
    into GPS spans (and who asked for high accuracy during each), high accuracy per
    client, who is asking now, the watches a phone serves, and the request log. It
    exists because "who ran GPS at 05:23" took three hand-read dumps: the phone's
    engine listed Orbit, and the request was the watch's, delegated through
    `wearable_flp_shim`. **The engine's WorkSource is everybody being served, not who
    asked**; the client is. **No position leaves the parser**: the dump holds the
    device's last fixes, so nothing reads those lines and a test fails on any
    coordinate-shaped number in the result. Times are the device's clock with no
    year, `MM-DD HH:MM:SS.mmm`, read beside the dump with `date` so a running span
    has a length. The log holds a few hours on a phone; read it the same morning.
  - **Diagnostics says which phone a watch is paired to, and a phone's watches**
    (2026-10-14, `engine/wearLink.ts`, `devices/watchLink.ts`, `fluxon watch-link
    <id>`), from `dumpsys activity service …wearable.service.WearableService`: each
    node's id, name, whether it is connected and nearby, whether it has Orbit, and,
    on a phone, what each watch is asking it for now. A paired device that adb
    reaches too is named by its device id, matched on Wear node ids (read once per
    device with `grep -m 1 localNode:` and remembered by hardware serial).
    - **Orbit is found by its capability, not its package**: a watch prints other
      apps' packages as `<hidden#…>`, and `orbit_phone_app`/`orbit_watch_app` are
      what pairing uses anyway.
    - **It says when the two Orbits are signed with different keys**, which is the
      DataLayer failing silently (*Both apps must be signed with the same key*, root
      CLAUDE.md). Each app's capability entry carries its signing digest; the two are
      compared in the parser and only the answer leaves. On 2026-10-14 the phone's
      Orbit came from Play and the watch's was sideloaded, and they differed.
    - **No Bluetooth address and no digest leaves the parser**: connections are read
      for `NodeId` and `IsConnected` only, and a test fails on anything address- or
      digest-shaped in the result.
  - **`adb shell` runs its arguments through the device's own `sh`**, so quoting for
    this side protects nothing there. Every device command is one string with each
    value `shellQuote`d (`adbShell`), and on the Mac that string is quoted again for
    the Mac's shell. Proven with `orbit://x;reboot`: the link opened as a string and
    the emulator stayed up.
  - **The Logs tab reads lines into columns** (2026-10-14, `devices/logLine.ts`): time,
    level, tag and message from `logcat -v threadtime` or `log stream --style compact`,
    the message coloured by what it says (`colourise`: numbers and durations, `key=`,
    strings, URLs, `[native]`, failure and success words, cadences). It starts with the
    tab; Orbit only or the whole device (`fluxon logs <id> [device]`); level floor, tag
    chips and text filter; a divider wherever Orbit's pid changes (a crash, a kill, an
    update), only for Orbit's own stream, where one pid is one process; Copy and Save
    (`Downloads/fluxon/logs/`) take what is shown. Scrolling up stops following.
  - **The Location tab plays the admin portal's simulator trips into the device**
    (2026-10-14, `devices/trip.ts`, `tools/LocationTool.tsx`, `tools/TripMap.tsx`).
    `trip.ts` and `geo.ts` are **imported from `admin/src/modules/simulator` through the
    `@orbit-trip` alias** (electron.vite.config.ts, tsconfig `paths`, vitest.config.ts),
    never copied, so both simulators move people the same way. Roads come from FOSSGIS's
    OSRM, fetched by main, so the window's CSP opens only to OpenFreeMap's tiles. Main
    keeps the plan between Plan and Start, so Start runs what was drawn, and fields are
    checked against the portal's own `CruiseOptionsMph` and `WaitOptionsMinutes`. Android
    gets a `geo fix` a second with altitude, satellites and the speed in knots; a
    simulator gets each leg as `simctl location start` waypoints at the cruise, because
    an ssh call a second is slower than the fixes. Leaving the tab stops the trip.
    - **The waypoints go over stdin (`start -`), never as arguments** (2026-10-14). The
      ssh command line from Windows is cut at about 8 KB, some 350 waypoints: a longer
      leg was shortened, or refused by zsh (`unmatched '`), and the failure was
      swallowed, so the simulator sat at the start while the tab counted down. A refused
      fix or leg now rides on the progress (`error`) and shows under the bar, and a
      simulator stage that failed is sent again the next second.
  - **The Links tab says whether Android verified Orbit's app-link claim** (2026-10-14,
    `pm get-app-links`, `parseAppLinks`), with Check again (`pm verify-app-links
    --re-verify`). Found the day it was built: the Pixel's Play copy read `1024`, not
    `verified`, because `assetlinks.json` lists only the debug key, so every Play
    install opens a tapped invite in the browser. Play's app-signing key belongs in
    `ORBIT_APP_LINK_ANDROID_SHA256` too. The tab also opens any screen by its `orbit://`
    route (`Screens`, the expo-router paths with `(tabs)` dropped).
  - **Battery can be set only on an emulator or simulator** (`battery`; `batteryReset`
    is everywhere). On a real phone `dumpsys battery set level` fakes what Orbit reads
    and reports, so a test would send the family a real low-battery alert.
  - **The Push tab is every loop notification in the server's own words**
    (`EventService.Wording`, copied into `push.kinds` with `{{name}}` and `{{place}}`),
    coloured by the tier `UrgencyFor` gives it. Change the server's wording and these
    with it. **Android has no push door**: only Play services may deliver to Orbit's
    messaging service, so `simctl push` has no adb equivalent on an emulator or a phone;
    a real event from another member through FCM is the way.
  - **Diagnostics reads everything at once into cards** (2026-10-14): Orbit's last exit,
    whether GPS is on and what Orbit asks for, the Wear link and its keys; then one part
    at a time below. A simulator's crash reports are read, not listed
    (`engine/ipsReport.ts`): an `.ips` is a one-line JSON header and a JSON body, and the
    summary is what killed it, the build, where an Objective-C exception was thrown and
    the crashed thread's top frames. All simulators share the Mac's `DiagnosticReports`,
    so each report is matched to the device by the simulator id in its `procPath`; a
    report can be saved to `Downloads/fluxon/crashes/`. A React Native fatal reads
    as `RCTExceptionsManager reportFatal` thrown into a SIGSEGV: the JavaScript error
    itself is in the log, not the report. A physical iPhone's crash reports are not read
    yet (pymobiledevice3, step 2 of physical iPhones).
  - **Record and Download sit in the top bar**, not over the screenshot's corner, where
    they covered the device's own buttons.
  - **`logcat -T <n>` counts before `--uid` filters**, so `-T 300 --uid=…` means "Orbit's
    share of the last 300 lines of everything", which for an idle app is nothing, and
    the log opened blank. The stream uses `--uid` with no `-T`. The uid, not the pid,
    because the pid changes on exactly the restarts somebody is watching for.
  - **`simctl io recordVideo` runs until SIGINT, and closing ssh does not deliver one**
    to a process writing nothing to it. It runs detached on the Mac with its pid in
    `/tmp`, is stopped with `kill -INT`, and the file comes back over the same ssh.
    Android's `screenrecord` is stopped with `pkill -INT` for the same reason, and caps
    itself at three minutes. Both were checked for a `moov` atom, which a recording
    killed rather than interrupted lacks.
  - **Log buffers are raised with `logcat -G`, and that lasts until the device restarts**
    (`fluxon logbuf <id> [size|reset]`, 2026-10-14). The defaults hold almost nothing:
    the Pixel 10 Pro's 256 KiB covered about two minutes of its main log and the Pixel
    Watch 2's 64 KiB about one (it is `ro.config.low_ram`, which halves it twice), so a
    log pulled to explain something from that morning was empty of it. Sizes are a
    closed set of presets (`LogBufferSizes`), suggested 16 MiB for a phone and 4 MiB for
    a watch; Reset goes back to logd's own default (`defaultLogBufferBytes`: the
    `persist`/`ro.logd.size` properties, then 64 or 256 KiB). Making it survive a reboot
    would mean setting those properties, which needs root.
    - **Both devices accept up to 256 MiB**, logd's ceiling; 512M is refused with
      `failed to set the … log sizes` and exit 1. One `-G` sets main, system, crash and
      kernel together; events and radio keep their own.
    - **"Consumed" is counted in chunks of a quarter of the buffer**, so it jumps rather
      than grows (the phone read 4 MiB used a minute after going to 16). The panel shows
      when the oldest main line was written instead, which is the answer to "is that
      event still in there": on the watch at 08:32, back to 08:20.
  - **`adb emu geo fix` takes longitude first**, and the emulator records a fix only
    while something holds a location request: on an emulator where Orbit is not
    sharing, `dumpsys location` goes on showing the default position after an `OK`.
- **A Wear watch connects over Wi-Fi from Devices → Connect a watch**: discovery,
  pairing once with the code under "Pair new device", then connecting with the address
  on the Wireless debugging screen (`fluxon wifi scan|pair|connect` in the terminal).
  Verified 2026-09-28 on the Pixel Watch 2: paired, connected, screenshot over Wi-Fi, and
  offered only the watch APKs.
  - **adb on Windows has no mDNS daemon** ("mdns daemon unavailable") until the server
    is started with `ADB_MDNS_OPENSCREEN=1`. fluxon sets it for every adb it
    runs, but it only counts for a server started with it, so the panel offers
    "Restart adb" when another tool started the server first. The restart drops every
    device for a few seconds; USB and emulators come back on their own.
  - **A paired watch is two adb transports**: the `ip:port` it was connected with, and
    the `adb-<serial>-…._adb-tls-connect._tcp` name discovery connects it under
    automatically. The list merges them by `ro.serialno` and keeps the discovery name,
    which survives the port changing; two rows for one wrist is the confusion #75 is
    about.
  - **A physical watch is known by `ro.build.characteristics`**, which contains `watch`
    on Wear OS. Its model and product ("Pixel_Watch_2", "eos") say nothing of the kind.
  - **Shut down** is `adb emu kill` for an emulator and `simctl shutdown` for a
    simulator, and is offered only for what Boot could have started, never a physical
    device.
- **Hot reload on the emulator is Builds → Debug APK, then Devices → Metro.** `orb build
  debug` builds the phone's debug variant for x86_64 only (`expo run:android` builds
  the attached device's ABI and dies on the emulator naming `libreactnative.so`). The
  App tab marks it "needs Metro", sets up `adb reverse tcp:8081 tcp:8081` by serial when
  installing it, and has **one action for it, Run debug build** (2026-10-14): install
  the chosen debug build when the device holds no sideloaded debug build, start
  `expo start --dev-client` when nothing serves 8081 (waiting up to two minutes for
  it), then open `exp+orbit://expo-development-client/?url=http://127.0.0.1:8081`, the
  link that skips the dev client's server picker. Its section appears only with a
  debug build chosen or installed, or Metro already running: Metro beside a Play or
  release build did nothing. Metro runs as its own process rather than a build job and
  stops when fluxon quits; Stop Metro is offered only for one started here.
- **The Builds page is boards 8 and 9** (2026-12-10): a code strip (a chip per machine),
  what to build grouped **by app**, not platform, lanes of current jobs over the console,
  and the chosen recipe's options with one Build button and "Copy as a fluxon command".
  History and outputs is its own page: `builds-history.json` records a summary read from
  Fluxon's own log lines (version, code, where, auto, uploaded, pushed), keeps the newest
  40 builds' logs on disk, and records `fluxon build` from a terminal too. Outputs are
  re-found by main before Show in folder opens one. The earlier layout follows.
- **The Builds page is a compact list beside the console** (2026-10-08): one row per
  recipe with a platform-coloured icon; clicking the row opens its description and
  options, ▶ runs it. Which code each machine holds is the console's top bar, with the
  match, sync and refresh as icon buttons. `Hidden` in `builds/view.tsx` keeps recipes
  in the code and in `orb` but off the page: Sync (the bar's button), the GitHub release,
  Prebuild and Pods (TestFlight regenerates the project when the build number moved).
- **Builds runs `orb` commands and nothing else** (`builds/recipes.ts`): Android on
  this PC, Xcode on the Mac over ssh, output streamed into a console that follows the
  newest line, with "Problems only" using the narrow patterns from *Filter that log
  narrowly* (root `CLAUDE.md`). Jobs run side by side, one console tab each, unless they share a checkout
  (`Workspace` in `recipes.ts`): every phone build regenerates `client/android`, the Wear
  build has `watch/wear` to itself, and every iOS recipe and `orb sync` share the Mac's
  tree, so a blocked Run names the job it waits for. It shows which commit each machine holds,
  because an iOS build builds whatever the Mac has checked out; "Put the Mac on this
  branch" fetches and fast-forwards there, refused when the Mac is dirty or the branch
  is unpushed, and "Sync working tree" is `orb sync mac:~/development/orbit`.
  - **The console has a Summary and the Log** (2026-12-11, `builds/buildStory.ts`,
    `BuildSummary.tsx`; the choice is per viewer in localStorage, Summary first). The Summary is
    why it failed, then its errors (deduplicated, with file and line from clang/swiftc, javac and
    Kotlin's shapes, a compiler's source and caret kept indented, Gradle's "What went wrong" as one,
    a store's refusal), its steps down a timeline with their time and milestones (Fluxon's other
    `fluxon:` lines, the tools' success lines, a Gradle task that FAILED), what it made (`fluxon:
    built`), and warnings folded. Every item has Show in log, which finds the line by its whole-log
    index (chunk seq × 256 + offset, `data-seq` on each chunk). Each chunk is read once, as for
    Problems only. Step times come from when lines arrived in the window (`ConsoleLine.at`), so a
    log loaded whole (History, a window opened mid-build) has times only where known. Gradle can
    stop with only FAILED task lines; then they are the errors. **A step is an instruction**:
    the Mac's script prints steps and narration alike (`say`), so `stepName` refuses narration
    (`built …`, `archived …`, `the upload failed`) and allows up to seven words ("push the build
    number to main" is six; it had never counted as a step).
  - **The console holds a job's lines as a chunked log, never one array**
    (2026-11-24, `builds/consoleLog.ts`). Chunks of 256 lines never change once full,
    each line's tone and problem flag are worked out once on arrival, the view memoises
    each chunk (`ConsoleChunkView`), and `content-visibility: auto` skips drawing the
    ones out of view. Before, every 150 ms batch from any job copied the job's
    20,000-line array and re-rendered and re-coloured every line on screen, as did the
    one-second elapsed tick, and memory climbed with concurrent builds. Main trims its
    copy a thousand lines at a time (`TrimSlack`), not one per line.
  - **TestFlight is signed over ssh by unlocking the keychain in the same session.**
    Measured 2026-09-28: `codesign` over ssh fails with `errSecInternalComponent`, and
    after `security unlock-keychain` in that session it signs and verifies. The
    password is asked for in a dialog when TestFlight's ▶ is pressed
    (`PasswordDialog.tsx`, 2026-10-22; a field in the form was easy to leave empty),
    written once to the ssh session's **stdin**,
    read with a shell builtin and piped into `security`, so it is never in an argument
    list the Mac's process table shows, never in the command echoed back, never
    stored. A test pins that the script reads stdin and never uses `-p`.
  - **While somebody is logged in at the Mac the password is not checked**: the login
    keychain is already open and the unlock only attaches the ssh session to it, so a
    wrong password still succeeds. It matters after a reboot or logout, when the
    keychain really is locked.
  - **TestFlight runs detached, as `script -q /tmp/ios.log orb ios release`**, and the
    console follows that log over a second ssh session. So the release survives the
    window closing or the network dropping, which a job tied to one ssh pipe does not
    (its `orb` dies on the next write), and `/tmp/ios.log` holds the whole run on the
    Mac afterwards. The launch unlocks the keychain and starts the job in the same ssh
    session, so it inherits the unlocked security session; the password is the first
    line of stdin and the runner the rest, written by `cat`, so no argument is quoted
    three shells deep. `script` needs `/bin/sh` with `set -m` to run without a
    terminal (zsh refuses job control there), and writes `^D` and `
` into the log,
    which the console strips.
  - **After an upload, the build number reaches main without leaving the Mac
    diverged** (`builds/push-build-number.cjs`). On main with only the bump ahead,
    the release's own commit is pushed; anywhere else main gets a one-line commit
    on top of origin/main; and a Mac on main whose only extra is that number is
    then moved onto origin's main. A second, separate bump commit on each side is
    what made `git pull` on the Mac stop at "You have divergent branches" (2026-09-28).
    That Mac also held 117 files `orb sync` had copied in untracked, identical to
    main's but for CRLF, which would have blocked the pull next.
  - **The App Bundle recipe does the same for Android's versionCode** (2026-10-01):
    `push-build-number.cjs android <repo>` runs on this PC once the bundle is built.
    The bump used to stay an uncommitted edit to `client/app.json` and blocked the next
    pull whenever main had moved (twice in one day). Afterwards, an uncommitted
    `client/app.json` that is main's file, or exactly this build's own bump (what is
    left when the iOS release pushes first, as on 2026-10-03), is discarded and the
    checkout moved onto origin's main; any other uncommitted change leaves it alone.
    A failure there is reported as the checkout not catching up, never as the number
    not reaching main, and does not fail the build.
  - **Without `--push`, a store number is the build's only** (2026-12-14, `putBack` in
    androidBuild.ts). A fluxon.yaml project with `numbers: store` asks Play every build, so
    the number in the file no longer matters, and pushing it meant a credential that could
    write to a release branch. The plan keeps the version file's text from before the build,
    and `putBackVersion` writes it back however the build ends (`runAndroidBuild`'s finally,
    the job loop, `runAndroidOnMac`'s finally), but only when numbers are all that changed:
    anything else is someone's edit and is left and named. The window unticks Push by
    default for such an app (`variantDefaults`' `storeNumbers`). iOS is unchanged.
  - **Raise the version is the tag button in the code bar** (2026-10-31, `set-version.cjs`,
    `fluxon set-version <x.y.z>`). Apple takes no new builds of a version once it is
    approved, and said so only at upload: build 89 was archived twice at 1.0.1 a week
    after 1.0.1 was approved (90062, 90186). Each chip shows the version that checkout
    would build; the dialog offers the next patch and refuses anything not higher. One
    commit on top of origin/main, pushed, never forced, changing **every place the project
    writes its version** (`src/project/versionFiles.ts`, 2026-12-01, handed to the script as
    `--edits <json>`, on the Mac too): `versions.marketing` first (read as the current
    version, and for each checkout's chip), then each app's own (Expo's app.json,
    package.json and both lock entries; Flutter's pubspec, its `+N` kept; a Gradle
    module's literal `versionName`; every `MARKETING_VERSION`), so nothing is missed the
    way the Wear app's `versionName` was (it sat at 1.0.0 until 1.0.3). Orbit's file gives
    exactly the four places it always had; a project with no fluxon.yaml keeps those. JSON
    is edited by key path, never a same-named key nested elsewhere; then this PC and the Mac follow. Only a checkout on main moves: it
    fast-forwards, or, when its own commits change nothing but build numbers (the
    unpushed 89; a pubspec line counts only when its version name is unchanged), is moved
    with `reset --keep`; an uncommitted file is discarded only
    when it is what main holds. Other work is left alone and named. Refused while any
    build runs. `orb ios release` now asks App Store Connect first and stops before the
    archive for an approved version.
  - **Where main takes changes only by pull request, a version or build number goes in one**
    (2026-12-15, `builds/pullRequest.ts`; Keylo's main requires one, so both failed there). Every
    script that pushes to main (set-version.cjs, push-build-number.cjs, the iOS script's
    `push_main`) tries main first; refused with GitHub's GH006 or GH013 (or "protected branch",
    "repository rule", "pull request"), it pushes the same commit to its own `fluxon/…` branch
    (forced: only ever Fluxon's branch, so a retry replaces it; main is never forced) and prints
    `fluxon: pull-request <branch> :: <title>`. **Main opens the pull request on this PC** from that
    line (`withPullRequests` on a job's lines; `setVersion` on exit code 3), as the repository's
    owner account (`ghEnv`), so no token goes to the Mac and nothing there needs gh; then turns on
    auto-merge where the repository allows it. Any other refusal still fails. `pushMain` is the same
    text in both .cjs scripts (they run alone on the Mac), held together by a test. A raised version
    on a branch moves neither checkout; they follow with Pull once it's merged. A build number on a
    branch must be merged before the next upload.
  - **A bundle that was built and not uploaded gets Upload again** (2026-10-13, after
    `Play refused: fetch failed` twice). When a bundle job's `orb` fails after printing
    `✔   orbit-…-<code>.aab (N MB) in dist/` and the file is still there, the job
    remembers it (`Job.bundle`) and its console offers Upload again: a new job
    (`androidUploadAgain`/`androidWearUploadAgain`, `builds:upload-again`) running
    `orb play upload [watch] --aab <that file>`, then the version-code push the failed
    job skipped, if it had asked for one. The window names only the job, never the file.
    A job whose upload went through and whose push then failed gets nothing: Play would
    refuse the same versionCode.
  - **`orb sync` sends git's copy of the working tree, not Windows' bytes**
    (2026-09-29). It tarred files as they sat on disk, which on Windows is CRLF, so
    every sync left the Mac with every text file "modified" by a carriage return and
    scripts flipped executable by Windows' tar, and `git pull` there stopped. It now
    stages the tree into a throwaway index and sends `git archive` at LF, so the Mac's
    `git status` shows only real edits. Untracked, unignored files still go too.
  - **A Mac job is cancelled on the Mac.** The remote script `exec`s `orb` after writing
    its pid, and Cancel walks the process tree from it, children first, over a second
    ssh; closing the client alone leaves xcodebuild running, and so does killing the
    process group once `script` is involved, since it starts its command in a new
    session on its own pty. Verified:
    `** BUILD INTERRUPTED **` and nothing left behind. A local job is cancelled with
    `taskkill /T` for Gradle's tree. **Do not cancel a phone build during its
    prebuild**: that step deletes and regenerates `client/android` (see *A Gradle daemon
    will break the next build* in `client/CLAUDE.md`).
