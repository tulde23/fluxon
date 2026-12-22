
[![Downloads](https://img.shields.io/github/downloads/tulde23/fluxon/total?style=for-the-badge&logo=github&color=007ec6)](https://github.com/tulde23/fluxon/releases)



<p align="center">
  <img src="assets/icon.png" width="96" alt="">
</p>

<h1 align="center">Fluxon</h1>

<p align="center">Your emulators, simulators, devices, builds and store releases, across every machine.</p>

![The Fluxon splash: field lines converging on the mark](docs/splash.png)

Fluxon is a desktop app and a command line for mobile developers who work across more than one machine. It puts the Android emulators and phones on your PC, and the iOS simulators and the iPhones and iPads paired with your Mac, in one list. From there you can boot them, look at their screens, install builds, read their logs, and run builds on whichever machine has the toolchain. Then you can release them: promote a build on Google Play, submit one to App Review, and follow its downloads, crashes and reviews.

> **Fluxon needs [Keylo](https://github.com/tulde23/keylo)** (2.4.32 or later) for your signing keys, store keys and the Mac's keychain password. Fluxon stores none of them itself: `fluxon.yaml` names each key, and Keylo keeps it in a vault that syncs between your PC and your Mac. Install Keylo first. Doctor tells you when it's missing, and Settings → Keys shows which keys Keylo still needs.

![Fluxon's Builds tab: three projects in tabs, and a debug build of Trailhead streaming into the console](docs/media/builds.png)

<sub>The screenshots and animations use made-up projects: Trailhead (native Kotlin and SwiftUI), Pocketbook (Expo) and Larder (Flutter).</sub>

## What it does

The window has a tab per module, and every module has the same commands in the CLI.

| Tab | What it's for |
|---|---|
| **Builds** | The project's builds from its `fluxon.yaml`: an Android card per app (Debug APK, Release APK, App Bundle) and an iOS card (Simulator Debug and Release, TestFlight), built by Fluxon itself and signed with the keys the file names, plus the project's `recipes`. Each Android card can **build on** This PC, the Mac, or Auto (the Mac when this PC is busy); a Mac build's APK or bundle is copied back here, so it installs on this PC's emulators and phones. Each build is a lane with its newest line, and the chosen one's output streams into a console with "problems only" filtering; jobs run side by side unless they build in the same place. **History** keeps every build across restarts, with Build again and Upload again (and Clear history, for builds older than a day, a week, two weeks, a month, or all of the project's), and **Outputs** lists the APKs on this PC, with Delete on each and Clear outputs by age (never while a build runs). Orbit also keeps `orb`'s recipes for now. TestFlight unlocks the Mac's keychain in the same ssh session, with the password from Keylo (`mac/keychain`) or asked for, written to stdin and never stored. |
| **Devices** | Every emulator, phone, simulator and Wear OS watch down the left, addressed by id, never by name. An iPhone or iPad paired with the Mac is listed too, with the App tools for now (install, launch, stop, uninstall and the installed version). Boot and wait, take a screenshot, tap and type on an Android screen, and record video; the device's recent captures sit under its screen. Seven tools beside it, in two groups. The app: **App** (install, launch, stop, clear, uninstall, crash), **Logs** (Android logcat or iOS `log stream`, in colored columns), **Diagnostics** (exit reasons, who is using GPS, which phone a watch is paired to, crash reports). Around it: **Location** (a single position or a trip along real roads), **Links**, **Conditions** (airplane mode, battery, dark mode, Doze, log buffers), **Push** (simulators). |
| **Tests** | The app's Maestro flows down the side and the devices across, each cell a flow's last result there. Narrow by tag or search, tick flows and devices, and run them on every device at once, optionally installing the newest build, clearing data, retrying a failure once and recording the screen. A run opens to its report, its recording beside its steps (save a frame, or make a captioned walkthrough video or step-by-step page), its screenshots and its log. **History** keeps every run, the terminal's too, and names the flaky flows; **Captures** holds every screenshot, recording and walkthrough. |
| **Stores** | What the App Store and Google Play hold for each of the project's apps: the live version and its rollout, what's in review, and what testers have, beside the newest screenshot from Devices. It asks the stores only when you press something, with the keys `fluxon.yaml` names. From there you can promote a Play build and change its rollout, submit a TestFlight build to App Review, and release or cancel it, with What's New drafted from your commits. Each is confirmed first. **Health** has downloads, crashes, freezes and reviews, which you can reply to. |
| **Doctor** (in Settings) | Fluxon's own, not a project's, so it's a section of Settings, and the status bar says **Doctor: N to fix** when it finds something. Checks each machine: adb, the emulator and its virtual devices, Keylo, git, Node.js, gh, Flutter and Maestro on this PC, plus ssh, Xcode, the simulators, the Android SDK, the project's checkout, Flutter, CocoaPods, and Java and the Android SDK for Android builds on the Mac. It says how to install what's missing, and **Install** does it when it can: winget on this PC (git, Node.js, gh; each installer opens its own window), Homebrew on the Mac (Flutter, CocoaPods, the Android platform tools), always after asking and showing the command. The Android SDK, Keylo, Flutter on Windows and Xcode get **Download page** instead. `fluxon install-tool <check>` does the same in a terminal. Flutter and CocoaPods count as missing only when the open project uses them; otherwise they show as not needed. When the project pins its Flutter with FVM, Doctor checks that version, and Install runs `fvm install` for it. Each run reads PATH from Windows again, so a tool installed while Fluxon was open is found without restarting it. |
| **GitHub** | The repository's Actions runs (filter, select, delete in bulk) and open pull requests (checks, mergeability, merge). |
| **Settings** | **This project**: its checkout on the Mac and its GitHub account. **Keys**: each signing and store key `fluxon.yaml` uses and whether Keylo has it, with a way to add one or move it in. **App**: the Android SDK, the Mac's ssh host, and the GitHub account a project uses when it doesn't set its own. It also checks for Fluxon updates and installs them. |

**Help** at the right of the bar (or F1) says what each tab does and lists the keys; hovering a tab gives its one line.

A status bar along the bottom shows whether each machine answers, whether both are on the same commit, how many devices are running, Metro, and what is building. Its Gradle daemons count opens a drawer with each daemon's CPU over the last minute, its memory, whether it's working or idle, and Stop; while a build runs, the daemons it may be using can't be stopped.

### A look around

**Devices.** The emulators on this PC and the simulators on the Mac in one list. Boot one, and its screen shows beside the tools. Here, Conditions switches the phone between light and dark, drops its battery to 15% and turns on airplane mode.

![Devices: a Pixel emulator's live screen switching between light and dark, with a low-battery notification and airplane mode](docs/media/devices.gif)

![The device list: Android emulators on this PC and iOS and watchOS simulators on the MacBook](docs/media/devices-picker.png)

**Stores.** Each app's releases on the App Store and Google Play, with buttons for what each one allows. A rejection is named at the top, and Apple's message can be kept with the build.

![Stores: Trailhead's App Store and Google Play cards, with a rollout under way, a rejected version and a build ready to promote](docs/media/stores.png)

**Settings → Project file.** `fluxon.yaml` in an editor that checks it as you type, beside what Fluxon read from it. It saves only when there are no errors.

![Settings, Project file: Trailhead's fluxon.yaml with line numbers, and a summary of its apps, version, recipes and devices](docs/media/project-file.png)

**Settings → Keys.** Each key the project file names, and whether Keylo has every part. A missing one can be added from here.

![Settings, Keys: Trailhead's Android signing, Play and App Store Connect keys, each missing from Keylo, with Add to Keylo](docs/media/keys.png)

**Doctor** (Settings → Doctor). What each machine has, and what it's missing.

![Doctor: adb, the emulator, virtual devices and Keylo on this PC; ssh, Xcode and simulators on the MacBook, with two things to fix](docs/media/doctor.png)

### A tab per project

Each project opens in a tab, as a browser opens a page in one. A project is a repository with a `fluxon.yaml`. The tab strip is the window's title bar.

![A debug build streams in Trailhead's tab; switching to Pocketbook, Trailhead's tab shows a turning ring, then a green halo when the build succeeds](docs/media/tabs-and-builds.gif)

- **Each tab says what its project is doing:**
  - a turning ring while one of its builds runs;
  - a green or red halo when a build ended while you were in another tab (until you open it);
  - its branch, in amber when it isn't the default one.
- **Tab controls:** **+** (Ctrl+T) opens a New tab: Open folder, New project, the recent projects and the pinned ones. A recent project can be pinned, which moves it to Pinned and keeps it on the list however long since it was opened, or removed from the list; its folder is never touched. A project that already has a tab is shown, never opened twice. Middle-click or Ctrl+W closes a tab; one with a build running asks first, and the build carries on either way. Tabs drag to reorder.
- **Shortcuts:** Ctrl+Tab and Ctrl+Shift+Tab move between tabs, Ctrl+1 to 8 jumps to one, Ctrl+9 to the last, and Ctrl+Shift+T reopens the last closed. A Mac uses ⌘ instead of Ctrl.
- **The tabs come back** after a restart or an update.
- **Each tab's branch** shows at the left of its project bar, with what there is to push or pull, in amber when it isn't the default branch or has uncommitted changes. Beside it:
  - **Pull** fast-forwards it, never merging or rebasing.
  - **Switch to main** asks first. It then fetches, switches the checkout to the repository's default branch and brings it up to date. The branch you leave keeps its commits. It's refused, saying why, when there are uncommitted changes, when a build is running in that checkout, or when git won't switch (for example, `main` is checked out in another worktree).
  - **Switch branch** (also the This PC chip on the Builds code strip, as a dropdown) fetches and lists every branch: this PC's first, newest first, then origin's that have no branch here yet, with a filter. Picking one asks first and switches under the same rules as Switch to main; a branch only on origin becomes a local branch tracking it.
- **From a terminal**, `fluxon open [folder]` opens a project in a tab, or shows its tab.
- **What each tab owns:** its project's builds, its checkout here and on the Mac, and its GitHub account.
- **What every tab shares,** since it belongs to no one project (the strip's far end shows the builds running):
  - **Devices:** a phone or simulator shows in every tab.
  - **Machines:** this PC, the Mac, and any Linux box.
  - **The build queue:** two builds never run in one checkout, while different projects build side by side, on the Mac too. Each Mac job keeps its files in `/tmp/fluxon/<project>/<job>/` there, and `/tmp/ios.log` still points at the newest TestFlight run.
  - **Keylo and updates.**
- **One process:** launching Fluxon again opens a window in the app that's running.

Fluxon shows that it's working with its own progress indicator: the splash's field in miniature, with particles streaming along the mark's lines through the coral point.
## Install

### Keylo first

Install [Keylo](https://github.com/tulde23/keylo) (2.4.32 or later) before Fluxon. Release builds, store uploads and TestFlight read their keys from it, and [Keys in Keylo](#keys-in-keylo) explains how to move a project's keys in. Debug builds and everything on the Devices tab work without it.

### The app

Download the newest `fluxon-setup-<version>.exe` from [Releases](https://github.com/tulde23/fluxon/releases) and run it.

- It installs Fluxon for you alone, so there's no administrator prompt, and you can choose the folder.
- It adds Fluxon to the Start menu and the desktop.
- Windows' **Settings → Apps** uninstalls it. Your settings and project list are kept.
- The installer isn't signed, so Windows SmartScreen asks once: choose "More info", then "Run anyway".

If you'd rather not install anything, `fluxon-<version>.exe` from the same release is the app as a single portable file, kept wherever you like.

**Updates:** Fluxon checks for a new release when it starts and every six hours. **Settings → About → Update and restart** then:

1. closes Fluxon;
2. runs the new installer in the background, or swaps in the new portable .exe;
3. reopens every project you had open.

If Keylo started Fluxon (`keylo launch`, or Keylo's Apps list), the new version starts through Keylo too, so builds keep reading keys without asking each time. Keylo asks once to approve the new version. If you decline, or Keylo can't be found, Fluxon starts on its own as before.

If Fluxon is on Keylo's Apps page but you opened it another way, such as from its own folder, the status bar says **Started without Keylo**. Click it to restart Fluxon through Keylo with the same projects open. Keylo asks you to approve once. If you decline, Fluxon opens on its own again.

A portable copy from before the installer (0.1.8 or older) updates to the new portable .exe. To switch to the installed app, download the installer once.

### The command line and the MCP server

Like Keylo, one install gives you three ways in:

- **`fluxon <command>`**, the command line (see [The command line](#the-command-line)).
- **`fluxon mcp`**, Fluxon's commands as an MCP server for Claude Code and other agents (see [Claude Code](#claude-code-mcp-server)).
- **`fluxon ui [folder]`**, which opens the window, on a project or on the ones it had open.

The installer puts `fluxon` on your user PATH, so it works in any terminal opened after the install. It runs on the app's own copy of Node, so you need no Node install and no checkout. Uninstalling takes it off the PATH again. The portable `.exe` leaves your PATH alone.

On a Mac, link the command out of the app once:

```bash
ln -s /Applications/Fluxon.app/Contents/Resources/bin/fluxon /usr/local/bin/fluxon
```

To run the command line from a checkout of this repository instead:

```bash
git clone github-personal:tulde23/fluxon.git
cd fluxon
npm ci
npm link          # puts `fluxon` on your PATH
```

From a checkout you need Node 22.6 or newer, for its type stripping. To work on Fluxon itself, `npm run dev` runs the window from the checkout with hot reload (see [Development](#development)).

## Machines

Fluxon works with two machines today:

- **This PC** runs the window and Android: the SDK's `adb` and emulator, and Gradle builds, unless an Android build is sent to the Mac.
- **The Mac** handles iOS: `xcrun simctl`, Xcode and TestFlight. Fluxon reaches it with `ssh mac` in batch mode, so set up an ssh host alias with key authentication. Fluxon stores no credentials of its own. Every value that reaches a command line on the Mac is checked and quoted.

## The command line

```
fluxon <command> [--json]
```

`--json` prints the engine's own data instead of columns, which is what a script or an agent wants.

**A command works on the project you run it in**: the folder holding `fluxon.yaml`, in the current folder or above it (as git finds its top), or the one `--project <folder>` names. Its Mac checkout and GitHub account are that project's own, from Settings → This project (or `fluxon settings project set macRepo <path>` in its folder), as in its tab; a project with no Mac checkout set never borrows another's, and there is no app-wide one or default, so a step that needs one stops and says how to set it. Run outside any project, a command uses the repository in Settings, the last project opened, with that project's own Mac checkout, and says so.

| Command | What it does |
|---|---|
| `devices` | List every device on both machines |
| `boot <id>` / `shutdown <id>` | Start, or turn off, an emulator or simulator |
| `wipe <id>` | Erase an emulator or simulator back to factory state, then boot it |
| `shot <id> [file.png]` | Take a screenshot |
| `builds <id>` / `install <id>` | List the builds that fit a device, or install the newest |
| `app <id> <launch\|stop\|clear\|uninstall\|crash\|info>` | Control the app on a device |
| `logs <id> [device]` | Stream the app's log, or the whole device's |
| `geo <id> <lat,lon> [<lat,lon> <m/s>]` | Set a position, or drive a route |
| `link <id> <url>` | Open a link on a device |
| `push <id> <payload.json>` | Send a push notification to a simulator |
| `record <id> [folder]` | Record the screen |
| `capture <id> [folder]` | Save logs and system dumps to a dated folder |
| `test <id> [app] [--flow <file>]` | Run the app's Maestro flows on a device, and say which passed |
| `exits <id>` | Why the app last died |
| `location-users <id> [all]` | Who asked for location, and when GPS ran |
| `logbuf <id> [size\|reset]` | How much log the device keeps, until it restarts |
| `watch-link <id>` | Which phone a watch is paired to, or a phone's watches |
| `wifi [scan \| pair … \| connect …]` | Connect a Wear OS watch over Wi-Fi |
| `code` / `match-mac` | Which commit each machine holds, and putting the Mac on this branch |
| `set-version <x.y.z>` | Raise the app's version on main, in every place `fluxon.yaml`'s apps write it, then move both machines onto it |
| `doctor` | Check both machines |
| `install-tool <check>` | Install what Doctor found missing (winget here, Homebrew on the Mac), or print its download page |
| `stores [app]` | What's live, in review and in testing on the App Store and Google Play |
| `runs [page]` / `prs` | GitHub Actions runs and open pull requests |
| `settings [set <key> <value> \| unset <key>]` | Show or change an app setting (not `macRepo`, which is per project) |
| `settings project [set <key> <value> \| unset <key>]` | Set or clear what this folder's project sets for itself: `macRepo`, `githubAccount` |
| `build [app] android <debug\|release\|bundle> [--clean]` | Build an app's Android side as its `fluxon.yaml` describes it |
| `build [app] ios <simulator\|simulator-release\|testflight> [--bump] [--upload] [--push]` | Build an app's iOS side on the Mac, or send it to TestFlight |
| `project [folder]` | Check the project's `fluxon.yaml` and show what it describes |
| `keys [folder]` | Where each signing and store key is kept, and whether Keylo has it |
| `keys import [folder] [--dry-run] [--overwrite]` | Move the project's keys into Keylo |
| `open [folder]` | Open a project in a Fluxon tab, or show its tab |
| `init [folder] [--mac-repo <path>] [--no-mac]` | Write a first `fluxon.yaml` from the apps found, asking the Mac about the iOS side |
| `new <expo\|react-native\|flutter\|android\|ios> <app name> [--name <folder>] [--id <id>] [--in <folder>] [--github <owner> [--account <login>] [--public]]` | Make a new app with its `fluxon.yaml` and first commit, and optionally its GitHub repository |

Device ids look like `local:serial:emulator-5554`, `local:avd:Pixel_10_Pro` or `mac:sim:<udid>`.

`fluxon --version` prints the version; `fluxon ui [folder]` and `fluxon mcp` are below and above.

### Claude Code (MCP server)

`fluxon mcp` serves Fluxon's commands over MCP, one tool per command: `fluxon_devices`, `fluxon_shot`, `fluxon_build` and so on. Each takes the command's own arguments, as on the command line. Register it once:

```bash
fluxon mcp --add-to-claude
```

That runs `claude mcp add fluxon --scope user …` with the exact command for this copy of Fluxon. Then run `/mcp` in Claude Code, or restart it.

- **Each call runs its command in a fresh process** in the project Fluxon has open, and answers with what it printed. A build can take an hour; anything else is ended after three minutes (five for `boot`, `doctor` and `capture`, ten for `install`).
- **What it leaves out:** `settings` and `keys` (where secrets are kept is never an agent's to change), `init` and `open`, and `logs` and `record`, which stream until stopped.
- **Claude Code asks before each call** as usual. Tools that only read say so, and those that can lose something (`app` clear or uninstall, `set-version`, `build` with `--upload` or `--push`) are marked destructive.

## The project file

A project describes itself to Fluxon in a `fluxon.yaml` at the top of its repository: its apps, where each one lives, its store ids, and where its signing and store keys are kept. Fluxon owns the build steps, so a project lists what it is rather than scripting how to build it.

```yaml
fluxon: 1
name: Orbit
icon: client/assets/icon.png       # optional: the picture on the project's tab; without it, the app's own icon

apps:
  client:
    framework: expo                # expo, react-native, flutter, android or ios
    root: client
    android:
      id: app.stayorbit
      signing:
        keystore: file:~/keys/orbit-upload.jks
        alias: upload
        storePassword: keylo:orbit/upload-password
      play: { key: keylo:orbit/play, track: internal }
    ios:
      scheme: Orbit
      id: app.stayorbit
      team: ABCDE12345
      appStore: { key: env:ASC_KEY_PATH, keyId: env:ASC_KEY_ID, issuer: env:ASC_ISSUER_ID }
      hooks:
        beforeBuild: node scripts/watch-prebuild.mjs
  wear:
    framework: android
    root: watch/wear
    android:
      id: app.stayorbit
      versionCodeBase: 100000      # this app's version codes start here
    tests: .maestro                # optional: Maestro flows, relative to the app's root
    screenshots: store-art/screenshots  # optional: where the flows' screenshots are saved
    biometrics: match              # optional: Face ID and Touch ID pass during tests on an iOS simulator

versions:
  marketing: client/app.json#expo.version
  numbers: store                   # the next build number is one more than the store's highest

recipes:
  seed: node scripts/seed-demo.mjs

devices:                           # optional: what the Devices tab offers beyond any app
  links:
    Invite: "orbit://join/ABC123"
  pushes:
    Check-in: tools/pushes/check-in.json
  typing:
    - dana@orbit.test
  wear: { phone: orbit_phone_app, watch: orbit_watch_app }
```

- **Paths** are relative to `fluxon.yaml` and stay inside the repository. An Expo, React Native or Flutter app's native folders default to `android` and `ios` under its root.
- **Flutter apps** keep their version and build number in `pubspec.yaml` (`version: 1.2.3+45`), so `versions: { marketing: pubspec.yaml }`, and the `+45` is the number Fluxon raises for both stores. Before Gradle or Xcode, each build runs Flutter's own `flutter build apk|ios --config-only`, which copies that number into what they read, writes the Gradle wrapper a Flutter app doesn't commit, and runs pod install. A Flutter app has no `simulator-release` build: Flutter compiles Release only for devices. The Mac needs Flutter on its PATH, or in `~/development/flutter` or `~/flutter`.
- **A pinned Flutter.** When an app's folder, or a folder above it in the project, has FVM's `.fvmrc` (or FVM 2's `.fvm/fvm_config.json`), its builds use only that Flutter version, on this PC and on the Mac. Fluxon finds the SDK where FVM keeps it (the project's `.fvm` links, `FVM_CACHE_PATH`, `FVM_HOME`, or FVM's default folder) and runs it directly, so `fvm` needn't be on the PATH. When that version isn't installed, the build stops before it starts and says to run `fvm install <version>`. It never falls back to another Flutter, because a newer one changes the project's files as it builds: Gradle properties, `pubspec.lock`, and the Gradle version it accepts.
- **Device tests** are Maestro flows: YAML files that tap, type and check what's on the screen, in the folder an app's `tests:` names. The **Tests** tab runs them on Android devices of this PC's and iOS simulators on the Mac, many at once, all of them, the ticked ones or those with a tag (a flow's `tags:` line), against whatever build is installed or the newest one it installs first. On a simulator, Fluxon copies the flows to the Mac, runs Maestro there over ssh, and brings the report and screenshots back, so everything below works the same; Doctor checks for Maestro and Java on the Mac when an iOS app has tests. Maestro can't answer a Face ID or Touch ID prompt, so an app that unlocks with one sets `biometrics: match`: while its tests run on a simulator, every such prompt succeeds. `fluxon test <id> [--flow <file>]... [--tag <tag>]... [--retry] [--video[=failed]]` does the same in a terminal. The tab lists each flow with its purpose (the first paragraph of the comment at its top), its tags, its YAML and its last result on each device, and opens one in your editor. A run's log streams while it runs, then Maestro's report is laid out flow by flow and step by step, with a failed step's error, Maestro's explanation and the screenshot taken then. **Retry a failed flow once** runs a failure again, and a pass then marks it flaky. **Record the screen** keeps a video on failure or always; it plays beside the run's steps on one timeline, a frame saves as a screenshot, and **Make a walkthrough** turns a stretch of it into a captioned video (MP4 or WebM, made in the window) or a step-by-step HTML page. Each run writes `run.json` into its folder, so **History** (and `fluxon tests [flaky]`) keeps every run across restarts and names the flows that are flaky. Recordings nobody kept go after 14 days. A run is a job like a build, so the Builds tab lists it too. Maestro's JUnit report and its screenshots are kept in Fluxon's own folder (`tests/` beside `settings.json`), never the repository. Maestro is one runner for every kind of app Fluxon builds (Expo, React Native, Flutter, native), because it drives the app through its screen. Doctor checks that it's installed; it needs Java 17 or later.
- **Screenshots from a flow.** A flow that walks through the app and calls `takeScreenshot: 01-list` at each screen makes a set of screenshots, for a store listing or a review. After the run, the run's **Screenshots** view shows them under the names the flow gave them. **Save to** copies them into the folder the app's `screenshots:` names in fluxon.yaml, and **Save to…** into a folder you choose. Each device gets its own folder there (`Pixel_10_Pro/01-list.png`, `iPhone 17 Pro Max/01-list.png`), so a run on a phone and one on a tablet don't overwrite each other, and running again on the same device replaces its last set. In a terminal, `fluxon test <id> --flow store.yaml --save-shots` does the same, and `--save-shots=<folder>` saves somewhere else. Nothing is saved unless you ask.
- **Secrets are never written here.** Each part says where it's kept: `keylo:<name>`, `env:<VARIABLE>`, or `file:` with an absolute path.
  - **Signing** is `keystore`, `alias`, `storePassword` and `keyPassword`, which defaults to the store's.
  - **App Store Connect** is `key` (the .p8), `keyId` and `issuer`.
  - **Keylo:** either one can instead be a single `keylo:<name>` item that holds every part.
  - **Where they're read:** on the machine that runs the step, for example the keystore where Android builds and the .p8 on the Mac.
  - **`env:` lookups:** an `env:` variable is looked up in the environment, then in the app's `.env.local` and `.env` there.
  - **Files:** for a keystore or key file, `env:` names a variable that holds its path.
- **Hooks** (`beforeBuild`, `afterBuild`, `beforeUpload`, `afterUpload`) run a command at that point in a platform's build, for the odd step Fluxon's own don't cover.
  - **Where they run:** hooks run in the app's root folder (its `root:`), on whichever machine runs that step. That folder is there on a fresh checkout, before Expo's prebuild makes `android/` or `ios/`, so a script path is relative to it: `node scripts/build.mjs`, not `node ../scripts/build.mjs`.
  - **Checked:** `fluxon project` warns when a hook is `node <relative path>` and that file isn't there, relative to the app's root.
- **Recipes** are any other commands worth a button. `name: command` runs on this PC. The long form, `{ run, platform, cwd }`, with `platform: ios`, runs wherever Xcode is.
- **The Devices tab works with the project's own apps.** It picks the app by the device: the phone app on a phone, the watch app on a watch, when a project has both on one package. From `fluxon.yaml` it takes:
  - the app's package and bundle ids;
  - its process names (the iOS scheme, and `<scheme>Watch` for a watch app);
  - where its builds land: Gradle's or Flutter's output folders, plus `dist/`.

  From an Expo app's `app.json` it takes the app's name, URL scheme and dev client link. The optional `devices:` block adds the project's own extras:
  - **`links`:** links to open on a device, by name. Each is https or the app's own scheme.
  - **`pushes`:** notifications for an iOS simulator, each a payload file in the repository.
  - **`typing`:** things worth typing into the app, never a password.
  - **`wear`:** the Wear OS capability each app declares in its `wear.xml`, by which the watch link knows the app is on both ends.

`fluxon init` writes a first file by reading the project's `app.json`, `pubspec.yaml`, Gradle files and Xcode projects, and leaves a commented line for anything it can't find.

For an app with an iOS side, it also asks the Mac over ssh, because an Expo app's Xcode project only exists after a prebuild there. It runs one read-only script, and only names come back:
- **The project:** the generated project's scheme and bundle ids.
- **Teams:** the team on each distribution certificate in the keychain.
- **App Store Connect keys:** those in Apple's usual folders.
- **Env files:** the names of the variables set in the app's env files, never their values.

**Settings → Project file** shows the file, what Fluxon read from it, and its problems on their lines, checked as you type. You can change it there: it's saved exactly as typed, comments and all, only when it has no errors, and never over a version that changed on disk since you opened it. Builds and Devices reread it at once.

The Mac's checkout is the one in Settings for the repository in Settings; `--mac-repo <path>` names it for any other. `--no-mac` skips asking. A Mac that doesn't answer leaves those lines as comments. `fluxon project` checks the file. A key it doesn't know is an error that names the key you probably meant, so a misspelled `signing` can't be silently ignored. Every problem comes with its line and column.

### Starting a new project

**New project** on a New tab, or `fluxon new` in a terminal, makes an app from scratch in a folder of its own, ready to build:

| Kind | Made by |
| --- | --- |
| Expo | `create-expo-app` (the TypeScript blank template), with the app's name and ids set in `app.json` |
| React Native | the React Native CLI, with the package name and the name under the icon set on both platforms |
| Flutter | `flutter create` for Android and iOS, with the id set exactly as given on both |
| Android | Fluxon's template: Kotlin and Jetpack Compose, the Gradle wrapper included |
| iOS | Fluxon's template: Swift and SwiftUI, an Xcode project with a shared scheme |

You give the app's name, the folder name (suggested from it), the application id, and the folder to make it in. Fluxon then:

1. Checks the tools it needs: `npx` or `flutter`, `git`, and `gh` for GitHub.
2. Makes the app, then writes its `fluxon.yaml` as `fluxon init` would. The signing, Play and App Store keys are left as commented lines for Settings → Keys.
3. Adds a `.gitattributes`, so a Gradle wrapper keeps its line endings, and makes the first commit on `main`, with the wrapper executable.
4. If you asked, creates the GitHub repository (private unless you choose public) with the gh account you pick, and pushes. That account becomes the project's GitHub account.

The project then opens in the tab. A step that fails stops there and leaves what was made, saying where; Fluxon never deletes it. The generators download their templates and packages, so Expo, React Native and Flutter take a minute or more. iOS builds run on the Mac: clone the project there and set its checkout in Settings → This project.

### Setting up a project

Opening a folder with no `fluxon.yaml` opens the setup steps in its tab: `fluxon init` on screen, writing nothing until the last step.

![A Flutter project from the recent list goes through Apps, The Mac, Keys, Versions, Devices and Review, then fluxon.yaml is written and the project opens on its Builds tab](docs/media/setup.gif)

1. **Apps:** what `init` finds, each with its name, ids, scheme and team to correct, and a box to leave one out.
2. **The Mac:** this project's checkout there, if you give it, is saved for it. Asking the Mac fills in the scheme, the team and the App Store Connect keys, as `init` does.
3. **Keys:** each app's upload key, Play key and App Store Connect key can name one already in Keylo, chosen from the names alone. One named for the project is chosen for you. Anything left for later stays a commented line, for Settings → Keys to add afterwards.
4. **Versions:** where the version is kept, and whether the next build number comes from the store or the file.
5. **Devices:** the `devices:` block. The Wear capabilities are read from the apps' own `wear.xml`; links, notification files and things to type are added by hand. All of it is optional.
6. **Review and write:** the file exactly as it will be written, with what `fluxon project` would say of it. It's written only when it has no errors and never over an existing file. Nothing is committed. The tab then opens the project.

### Building from it

`fluxon build [app] android <debug|release|bundle> [--prebuild] [--bump] [--upload] [--push] [--on local|mac|auto]` builds an app from anywhere in its project, with no build scripts of the project's own:

1. The app's `beforeBuild` hook, if it has one, run in the app's root.
2. For a bundle, its version code (see below).
3. For an Expo app, `expo prebuild` when its `android` folder isn't there yet, with `--prebuild`, or with `--clean`. For a Flutter app, `flutter build apk --config-only` every time, after `flutter clean` with `--clean`.
4. Gradle: `assembleDebug`, `assembleRelease` or `bundleRelease`.
5. For a bundle, a check that it isn't signed with the debug key, then with `--upload`, the upload to the Play track `fluxon.yaml` names.
6. The `afterBuild` hook. Fluxon then names the APK or App Bundle it made.
7. With `--push`, the new version code goes to main as a one-line commit. Without it, a code taken from the store is put back out of the version file when the build ends, whether it worked or not, so the checkout is left as it was and nothing needs pushing: the store gives the next build its number again. With `numbers: store`, the Builds tab leaves Push unticked.

The Builds tab offers the same options on each Android row: open the row to tick them, and it shows the `fluxon build` line it will run.

**Building on the Mac.** `--on mac` builds on the Mac instead, and `--on auto` builds there only when this PC is busy: its processor over 75% busy across a one-second sample, under 4 GB of memory free, or another Android build of Fluxon's running here. Otherwise Auto builds here, and either way the log says where and why. The Builds tab's **Build on** choice on each Android card is the same, remembered per app, and shown when the project has a checkout on the Mac.

- **Only the heavy part moves.** The Mac runs the hooks, Expo's prebuild or Flutter's `--config-only` (with the version the project pins), and Gradle, detached under `script` as an iOS build is, so it keeps going if the window closes. The version code is still decided and written on this PC, and the file's text goes to the Mac with the script. The signer check, the upload and the push run on this PC once the output is back.
- **The Mac builds the commit.** Fluxon moves the Mac's checkout onto this PC's branch (fast-forward only), and its script refuses any other commit. So this PC's changes must be committed and pushed, and the Mac's checkout must be clean. If not, `--on mac` stops with the reason, and Auto builds here. The version file the script writes is put back when it ends.
- **The key.** The upload key goes over ssh's stdin into a folder only your user can read in the job's folder on the Mac. `perl` reads it into Gradle's signing variables and starts Gradle, so it's never an argument, and the folder is deleted however the build ends.
- **The output comes back.** The APK or bundle is copied with `scp` into the same folder a build here writes, so the Devices tab installs it on this PC's emulators and phones. If an APK's native code has no `x86_64` build, Fluxon says this PC's emulators can't install it.
- **The Mac needs** Java (`brew install openjdk@17`, or any JDK `java_home` finds) and the Android SDK (Android Studio's, or `brew install --cask android-commandlinetools`), with its licenses accepted once with `sdkmanager --licenses` in a terminal there. Gradle downloads the platforms it needs after that. Doctor checks both and installs them with Homebrew.

**The version code.** Play refuses a code it has ever been given, and says so only after the upload. So with `versions: { numbers: store }` (the default) and a Play key named, Fluxon asks Play for the highest code it holds for this app before Gradle runs, and sets the app's code one past that when Play has caught up. It never lowers it. Codes are counted from the app's `versionCodeBase` up to the next app's on the same listing, so a Wear app at 100000 is told apart from its phone. `--bump` adds one first. The code is in an Expo app's `app.json` (added to `expo.android` if it isn't there; Expo's default is 1), a Flutter app's `pubspec.yaml` (the `+N` of its version, added if it isn't there), or the module's Gradle file, edited as text so nothing else in the file changes.

**What the Stores tab's keys need.** Reading needs no more than uploading does. Beyond that:

| To do this | The key needs |
|---|---|
| Promote to production or change its rollout | The Play service account's "Release to production" permission for the app |
| Reply to Play reviews | "Reply to reviews" |
| See Play's crashes and freezes | "View app information", and the Google Play Developer Reporting API turned on in the key's Google Cloud project |
| See Play's downloads | "View app information and download bulk reports" for the whole account, and `console` in `fluxon.yaml` (below). The files can be a few days behind |
| Submit to App Review and release | An App Store Connect key with the App Manager or Admin role |
| Turn on Apple's download and crash reports | The Admin role, once. The first reports take a day or two |

Neither store's API gives the reasons for a rejection. The card links to them, and keeps the message with that build if you paste it there.

**The Stores tab's links** open each app's own page. App Store Connect's comes from the store. Google gives no way to look up Play Console's, so open the app there, copy the address and add it as `play: { key: …, console: <address> }`; without it the link opens Play Console's front page.

**Uploading** needs a Google Cloud service account invited to the Play Console with "Release apps to testing tracks", its JSON key named under the app's `android` as `play: { key: keylo:<name>, track: internal }`. The key reaches Fluxon's helper as a file, through `keylo run --file` or the project's own path, and is never printed. An app Play doesn't know yet must be created in the Play Console, with its first bundle uploaded there by hand. Until its first production release, Play takes only draft releases by API, so Fluxon uploads a draft and says to roll it out once in the Console.

A release or bundle is signed with the upload key `fluxon.yaml` names, whatever the project's own Gradle files say, the way Android Studio signs (Android's `android.injected.signing.*` properties). A key in Keylo reaches Gradle through `keylo run`: the keystore as a private temp file that's removed afterwards, the alias and passwords in the environment, never as arguments. With no key named, a release is signed as the project's Gradle files say, which for a fresh Expo app is its debug key; Fluxon says so, since Play refuses it.

### iOS

`fluxon build [app] ios <simulator|simulator-release|testflight> [--prebuild] [--bump] [--upload] [--push]` builds an app's iOS side the same way, on the Mac, in the project's checkout there (set under This project in Settings). Started on a Mac, it builds right there instead. It works for Expo, React Native, Flutter and native Xcode apps, and needs nothing of Fluxon's on the Mac: Xcode, git, perl, CocoaPods, Node for an Expo app and Flutter for a Flutter app.

- **`simulator`** is a Debug build for the Simulator, for use with Metro. **`simulator-release`** is a Release build with the JavaScript bundled in, checked for its bundle. An Expo app prebuilds first with `--prebuild` (ticked by default in the window), or when its `ios` folder isn't there.
- **`testflight`**:
  1. Fluxon asks App Store Connect, from this PC and with the key `fluxon.yaml` names, whether the version can still take builds. If it can't, it stops before anything runs, because Apple would refuse the upload after the whole archive.
  2. With `versions: { numbers: store }`, it also asks for the highest build number App Store Connect holds across every version. It sets the app's number one past that (`--bump` adds one first), never lower. The number goes in `app.json`'s `expo.ios.buildNumber` for Expo, the `+N` of `pubspec.yaml`'s version for Flutter, or the Xcode project's `CURRENT_PROJECT_VERSION` (and the target's `Info.plist`, when that holds its own). It's edited as text and committed.
  3. An Expo app prebuilds, cleanly when the marketing version moved; a Flutter app runs `flutter build ios --config-only`. Pods install with a UTF-8 locale.
  4. Xcode archives it, signing automatically with the App Store Connect key.
  5. The archive is read back: the phone app, its watch app and every extension must carry the version and build that were meant.
  6. It's exported as `<app>-<version>-<build>.ipa`, and with `--upload` sent to App Store Connect for TestFlight.
  7. With `--push`, the new number goes to main: the build's own commit when the Mac is on main with nothing else ahead, otherwise one commit on the latest main. The Mac's main is then moved onto origin's so its next pull doesn't diverge.
- **On the Mac** a build runs detached under `script`, so it keeps going if the window or the ssh session closes. Its whole log is `/tmp/fluxon/<project>/<job>/ios.log` (and `/tmp/ios.log`). Cancel ends it there.
- **Signing** a TestFlight build needs the Mac's keychain unlocked in the same ssh session. The login password comes from Keylo (`mac/keychain`) or the window asks for it, and it goes to the session's stdin only. The App Store Connect key goes over stdin too, into a private file in the job's folder on the Mac that the build deletes when it ends.
- **One Windows Hello prompt per build.** Fluxon reads everything a build needs from Keylo in one go: the App Store Connect key, its id and issuer, and the keychain password. One Keylo call reads all four, so Windows Hello asks once. With a Keylo too old for that, Fluxon reads them one at a time, as before; update Keylo to get the single prompt.

The Builds tab's iOS tab offers each app's three builds, with the same options. TestFlight starts with the build number, the upload and the push ticked when the app has an App Store Connect key.

### Keys in Keylo

[Keylo](https://github.com/tulde23/keylo) (2.4.32 or later) keeps secrets in a vault that syncs between your machines through a folder they already share, so a key saved on the PC is on the Mac and a Linux box too. `fluxon keys import` moves a project's keys into it:

1. **Finds each key** where the project keeps it today:
   - whatever `fluxon.yaml` refers to;
   - Android's upload key in Gradle's own `~/.gradle/gradle.properties`;
   - a Play key named by a variable such as `PLAY_SERVICE_ACCOUNT_JSON`;
   - the iOS side, read on the Mac over ssh.
2. **Saves every part under the project's name,** such as `orbit/android-signing/keystore` and `orbit/app-store/issuer`. Keylo files each in the folder its name gives, `orbit/android-signing` here.
3. **Reads each value back** through `keylo run --file`, as a build will, and compares it with the original by SHA-256, so no value is ever shown.
4. **Only then points `fluxon.yaml` at Keylo:** `signing: keylo:orbit/android-signing`.

The originals stay where they were until you delete them. `--dry-run` shows what would move and from where. `fluxon keys` checks every reference by name alone, so it never asks for an identity check. A key is found by its name, whichever folder Keylo shows it in. Fluxon finds a new enough Keylo even when an older one is earlier on your PATH; `FLUXON_KEYLO=<path>` names the one to use. When Keylo started Fluxon, the Keylo that started it comes next.

**Settings → Keys** shows the same in the window: each key `fluxon.yaml` uses, the apps sharing it, and whether Keylo has every part. **Stored in** says where each key is: a Keylo folder of parts (`orbit/app-store`: key, keyId, issuer) or one Keylo secret (`orbit/play`). **Test** uses a key in Keylo the way a build would, without building: it opens the keystore, asks Google and App Store Connect whether the key still works for each app, or unlocks the Mac's keychain, and says each step without showing a value. A key Keylo lacks can be added there, which is the way in once Keylo is newly installed: choose its file (keystore, Play `.json`, `.p8`), which Keylo reads itself, and type the rest, which goes to Keylo on stdin and is never shown. A key `fluxon.yaml` doesn't name yet is saved under the project's name and the file is pointed at it. A key kept in an env file or a file has **Move into Keylo**, which is the import above. A part Keylo already has is never replaced; change it in Keylo. A project with iOS also lists the **Mac keychain password** (`mac/keychain`), which TestFlight builds unlock the Mac's keychain with: without it they ask in a dialog each time. Doctor says whether Keylo is installed.

## Settings

The window and the CLI share one settings file, so a change in either takes effect at the other's next command:

| Platform | File |
|---|---|
| Windows | `%APPDATA%\fluxon\settings.json` |
| macOS | `~/Library/Application Support/fluxon/settings.json` |
| Linux | `$XDG_CONFIG_HOME/fluxon/settings.json`, or `~/.config/fluxon/settings.json` |

| Key | What it is | Also read from |
|---|---|---|
| `repo` | The project's checkout on this PC | |
| `androidSdk` | The Android SDK folder | `ANDROID_HOME`, `ANDROID_SDK_ROOT` |
| `macHost` | The Mac's ssh host alias (default `mac`) | `FLUXON_MAC_HOST` |
| `githubAccount` | The `gh` account to act as | `FLUXON_GITHUB_ACCOUNT` |

An environment variable wins over a saved value, and a saved value wins over the default. A value that isn't usable, such as a folder that isn't the repository or a host name that isn't safe for ssh, is skipped, and Settings says why. If you used Orb Studio, your settings are copied across the first time Fluxon runs.

**Per project.** In a window, its project's own values come first: its folder is the repository, its GitHub account, when it sets one in Settings → This project, beats the app's, and its checkout on the Mac (`macRepo`) is only ever its own: there is no app-wide one and no default. They're kept in `projects.json` beside the settings file, one record per project, never in `fluxon.yaml`, since they differ from one developer to the next. The first time a window opens, the repository the settings file named becomes the first project, with its Mac checkout and GitHub account. A settings file from before the Mac checkout was per project had an app-wide `macRepo` (or relied on its default, `~/development/orbit`); the first time this version reads the projects, that checkout is written into the record of the repository the settings file names, unless the record already has its own, and `macRepo` is taken out of the settings file. It happens once. The CLI does the same for the project it runs in (see *The command line*); outside any project it uses the settings file's repository, with that project's own record.

## Development

Fluxon's parts talk through **application events**, as Keylo's do. Whoever changes something publishes a named event, and every window hears it, whether the change came from that window, another one, a terminal running `fluxon`, or a build that finished on its own. A setting changed with `fluxon settings set` shows in an open window within two seconds. The events are listed in `src/shared/events.ts`; components subscribe with `useAppEvent`.

```bash
npm run dev         # the window, with hot reload
npm run typecheck
npm test            # vitest
npm run build       # electron-vite: main, preload and renderer
npm run package     # dist/fluxon-setup-<version>.exe and dist/fluxon-<version>.exe
npm run icons       # assets/icon.png from assets/icon.svg
```

```
src/
  engine/       adb, simctl, ssh, gh and settings: Node built-ins only
  modules/<id>/ one folder per tab: api.ts, service.ts, main.ts, view.tsx, cli.ts
  main/         the Electron main process and its module registry
  preload/      the bridge the window gets as window.fluxon, and nothing else
  renderer/     the React shell: top bar, status bar, splash
  ui/           shared components: icon buttons, popovers, confirms, pickers
  trip/         the trip model the Location tool plays into devices
locales/en-US/  every word a person reads, one file per module
assets/         the mark, the icon and its source
```

To add a module, create its folder and add its id to `ModuleIds` in `src/shared/module.ts`. Then register it in the four registries: main, preload, renderer and the CLI. They're separate bundles, so a missed registration fails the typecheck.

The engine sticks to TypeScript that Node can run by stripping types, with no build step: no enums, no parameter properties, no JSON imports. That's why the CLI runs straight from source.

`CLAUDE.md` holds the rules and the incidents behind them. Read it before changing anything you don't understand. The obvious simplification is usually the bug it describes.

### Releases

Every change merged to `main` is built on GitHub's Windows runner and published as `fluxon-v<major>.<minor>.<run number>` (`.github/workflows/release.yml`), with the installer and the portable .exe attached. The newest five are kept. To start a new minor version, raise major.minor in `package.json`. Pull requests are typechecked and tested on Linux (`check.yml`).

## Roadmap

- **A tab per project.** In (see [A tab per project](#a-tab-per-project)), with setup steps that write a first `fluxon.yaml` (see [Setting up a project](#setting-up-a-project)).
- **Any project, through `fluxon.yaml`.** The file and its checks are in (see [The project file](#the-project-file)), and so is Android's build (see [Building from it](#building-from-it)). The Builds tab runs it too. Next: the signing check and Play uploads, then iOS (prebuild, pods, archive, export, TestFlight), then store-aware build numbers, then the Builds tab. Orbit becomes the first project rather than the only one, and its `orb` build commands retire.
- **Any machines.** A list of machines, each local or reached over ssh, on Windows, macOS or Linux, with what each one can build. That replaces the fixed pairing of this PC and the Mac.
- **Passwords from Keylo.** The Mac's keychain password for signing comes from [Keylo](https://github.com/tulde23/keylo) behind a Windows Hello prompt, with the dialog as the fallback.
- **An MCP server.** `fluxon mcp` lets agents list devices, take screenshots, read logs and run recipes. Anything that leaves the machine, such as a store upload or a merge, still needs your approval.

## Brand

The mark is three field lines pinched through one point, where the fluxon sits: the many devices and machines, meeting in one place. It's cyan on deep teal with a coral point. The source is `assets/mark.svg`, and `assets/icon.svg` is the same mark on its tile. The progress indicator (`src/ui/FluxSpinner.tsx`) is the same mark with the splash's particles streaming through it.
