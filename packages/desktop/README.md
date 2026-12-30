# @vue-godot/desktop

Desktop layer for Vue Godot apps: OS windows from Vue (transparent, borderless,
always on top, sized in points, remembered position, drag, real hide), click
passthrough outside irregular content, tray menus, browser sign-in through a
loopback redirect, and the first-party native add-on `vuegodot_desktop`
(macOS: all Spaces, accessory mode, non-activating windows, keyboard focus
hand-back, launch at login, global hotkeys, Keychain, microphone permission;
Windows x64: see [Windows](#windows); Linux x86_64: see [Linux](#linux)).

macOS is complete. Windows has the add-on's services that a companion app needs.
Linux has hotkeys, the microphone, the state of the screen and a real hide. Each platform reports the rest as a typed `unsupported-platform` status (see the
[platform table](../../docs/platforms/desktop.md#capabilities-per-platform)).

## Installation

```bash
npm install @vue-godot/desktop @vue-godot/browser @vue-godot/device
npx vue-godot integrate --desktop   # Vite tags, main.ts, project settings
```

The native features need the add-on in `addons/vuegodot_desktop/`.
Download `vuegodot-desktop-v0.0.9.zip` from the
[`vuegodot_desktop-v0.0.9`](https://github.com/portwatcher/vue-godot/releases/tag/vuegodot_desktop-v0.0.9)
GitHub release (check it against the release's `SHA256SUMS`) and unpack it
into `addons/`, or build it with `npm run build:native --workspace=packages/desktop`
in this repository. Without it these features report `missing-plugin`;
everything else works.

| `@vue-godot/desktop` | Native add-on |
| --- | --- |
| 0.0.8 | `vuegodot_desktop-v0.0.7` (its `get_version()` says 0.0.8, the version of the package that it was built from) |
| 0.0.9 to 0.0.12 | `vuegodot_desktop-v0.0.9` (its `get_version()` says 0.0.12; the first with a library for Linux) or `vuegodot_desktop-v0.0.8` (its `get_version()` says 0.0.9; the first with the list of microphones, and on macOS with input before the next frame and file dialogs that end with a hidden main window) |

With an older add-on `@vue-godot/desktop` reports the features that add-on
lacks (for example `microphone-list` and `input-before-frame`) as not available
and keeps working without them.

The npm package carries **no** `.gdextension` file: in a stand-alone app
`node_modules/` sits inside the Godot project, and a second descriptor there
would make Godot load the native library twice ("Attempt to register extension
class 'VueGodotDesktop', which appears to be already registered"). The add-on
exists only in `addons/vuegodot_desktop/`. Keep `node_modules/.gdignore`
(`vue-godot integrate` writes it, `vue-godot doctor` warns when it is missing)
so that Godot does not scan JavaScript packages at all.

Project settings (`integrate --desktop` writes the first four, and keeps a value
that the project has for the third and the fourth):

| Setting | Value | Why |
| --- | --- | --- |
| `display/window/per_pixel_transparency/allowed` | `true` | Transparent windows |
| `display/window/subwindows/embed_subwindows` | `false` | `<DesktopWindow>` and `openDesktopWindow()` open real OS windows |
| `vue_godot_desktop/macos/launch_in_background` | `false` | `true`: hand the activation back to the app in front at launch |
| `vue_godot_desktop/macos/activation_policy` | `"regular"` | `"accessory"`: no Dock icon from the start |
| `vue_godot_desktop/macos/nonactivating_windows` | `true` | `false`: no non-public AppKit call; required for Mac App Store builds (see below) |
| `vue_godot_desktop/macos/full_screen_accessory_switch` | `true` | `false`: a regular app does not switch to the accessory policy for a moment to place an all-Spaces window on another app's full-screen Space (see below) |
| `vue_godot_desktop/macos/input_before_frame` | `true` | `false`: Godot looks for input in its own way, and a key can wait one frame longer (see "Input before the frame") |
| `vue_godot_desktop/macos/input_ends_pause` | `true` | `false`: input waits for the end of Godot's pause between two frames (see "Input ends the pause between two frames") |

`vue-godot doctor` checks these, the Vite tags, the add-on, the Windows
renderer for transparency and the macOS export keys.

## Quick start

```ts
// vue/src/main.ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { installDesktop } from '@vue-godot/desktop'
import { desktopPlugin } from '@vue-godot/desktop/vue'
import { createApp } from '@vue-godot/runtime-tscn'

installBrowserAPIs()
installDesktop({ secureStorageService: 'com.example.myapp' })
createApp(App).use(desktopPlugin).mount(this)
```

```vue
<template>
  <DesktopWindow
    v-model:visible="petVisible"
    :size="{ width: 300, height: 420 }"
    position="bottom-right"
    transparent borderless always-on-top all-spaces
    focus="on-demand" remember="pet" pause-when-hidden drag
    :hit-shapes="characterShapes"
    @click="toggleBubble"
  >
    <Node3D ref="stage"></Node3D>
    <LineEdit v-hit-area="4" placeholder_text="Say something…"></LineEdit>
  </DesktopWindow>

  <TrayIcon icon="res://tray.svg" tooltip="My companion">
    <TrayMenuItem :label="petVisible ? 'Hide' : 'Show'" @select="petVisible = !petVisible"></TrayMenuItem>
    <TrayMenuCheckbox label="Talk by itself" v-model:checked="idleTalk"></TrayMenuCheckbox>
    <TrayMenuSeparator></TrayMenuSeparator>
    <TrayMenuItem label="Quit" accelerator="CmdOrCtrl+Q" @select="quit"></TrayMenuItem>
  </TrayIcon>
</template>
```

The Vite config must keep the desktop components out of `isCustomElement`:

```ts
import { DESKTOP_COMPONENT_TAGS } from '@vue-godot/desktop/tags'
const desktopTags: readonly string[] = DESKTOP_COMPONENT_TAGS
// isCustomElement: (tag) => tag[0] === tag[0].toUpperCase() && !desktopTags.includes(tag.toLowerCase())
```

## Provided APIs

| API | Kind | Notes |
| --- | --- | --- |
| `installDesktop(options?)` | function | Registers every desktop feature with `@vue-godot/device` (`isSupported('tray')`…), the Keychain (or, with `secureStorageBackend: 'file'`, a file: `secureStorageFile`) as the `secure-storage` adapter (`secureStorageService`, `secureStorageTimeoutMs`, `secureStorageAllowPrompt`), the microphone permission adapter, the microphone for `@vue-godot/device` and `getUserMedia({ audio })`, and the [file dialogs](#files) (`files`); ends a background launch. `secureStorage`, `microphonePermission`, `microphoneCapture` and `files` set to `false` leave that part out. Returns `{ nativeVersion, statuses(), uninstall() }`. Idempotent. |
| `getDesktopFeatureStatus(feature)` / `getDesktopFeatureStatuses()` | function | `DeviceCapabilityStatus` per feature: `supported`, `unsupported-platform`, `missing-plugin`, `export-misconfiguration`. `DESKTOP_FEATURES` lists the names. |
| `currentDesktopPlatform()` / `isExportedApp()` | function | `macos`, `windows`, `linux` or `other`; `true` in an exported app, `false` in a run from the editor. |
| `openDesktopWindow(options)` / `getMainDesktopWindow(options)` / `attachDesktopWindow(node, options)` | function | `DesktopWindow` controller: `show({ activate })`, `hide()`, `getFrame()`/`setFrame()` in points, `resize(size, { anchor, keepOnScreen })` (see "Wheel and resize around an anchor"), `setFlags()`, `startDrag()`, `keyboard`, `onVisibilityChange()`, `onNativeWindow()` (each new OS window, with its handle), `handle`, `dispose()`. |
| `useDesktopWindow()` | composable | The controller of the `<DesktopWindow>` around the component, as a ref; `null` before it is ready. `useDesktopWindowContext()` gives the whole context. |
| `listScreens()` | function | The screens with their usable area and scale, for `clampFrame()` and `resolveFrame()`. |
| `setDefaultWindowStateStore(store)` / `createFileWindowStateStore(path?)` / `createMemoryWindowStateStore()` | function | Where `remember` keeps the frames (`WindowStateStore`: `load`, `save`, `remove`). Default: a file at `DEFAULT_WINDOW_STATE_PATH`. |
| `readDesktopSettings()` / `desktopSettingIssues(settings, needs)` | function | The project settings that transparent and separate windows need, and what is wrong with them. |
| `<DesktopWindow>` | component | Props: `main`, `v-model:visible`, `title`, `size`, `position`, `margin`, `transparent`, `borderless`, `always-on-top`, `resizable`, `focus`, `all-spaces`, `content-scale`, `remember`, `pause-when-hidden`, `drag`, `drag-threshold`, `hit-shapes`, `hit-region-hz`, `when-empty`. Events: `close-request`, `click`, `wheel` (`DesktopWheelEvent`, inside the hit region), `keyboard-change`, `ready`. |
| `onWindowWheel(window, handler, { contains, endAfterMs, ignoreMomentum })` | function | Mouse wheel, two-finger scrolling and pinch as one `DesktopWheelEvent` (`steps`, `source`, `phase`, `momentum`, `position`, `delta`, `inverted`, `modifiers`); with the add-on (feature `wheel-phases`) with the system's phases. |
| `anchorFraction(anchor)` / `anchoredFrame(frame, size, anchor)` | function | The geometry of `resize()`: an anchor (`bottom`, `top-left`… or `{ x, y }` fractions) and the frame that keeps it in place. |
| `clampFrame(frame, screen, insets?)` / `resolveFrame(screens, size, position?, margin?, insets?)` / `restoreFrame(saved, screens, insets?)` / `windowInsets(content, decorated, scale, displayServerName)` | function | The geometry of a window that has to be on a screen. `insets` (`DesktopWindowInsets`, in points) is the room for its title bar and borders, see [Windows in points](#windows-in-points). Without it a window has none (`NO_WINDOW_INSETS`). |
| `enableWindowDrag(window, options)` | function | Press and drag on non-interactive areas; a still press is a click. The drag starts past `thresholdPt` (3 pt); the distance moved until then is applied too, so the pressed point stays under the mouse, also when one motion event carries the whole move. A Control with the meta `NO_DRAG_META` set to `true` never starts a drag. |
| `createHitRegion(window, options)` / `useHitRegion()` / `v-hit-area` | function, composable, directive | Click passthrough outside the union of hit shapes. |
| `createTrayIcon(options)` / `isTraySupported()` / `useTrayIcon()` / `<TrayIcon>` + `<TrayMenuItem>`, `<TrayMenuCheckbox>`, `<TrayMenuSeparator>`, `<TraySubmenu>` | function, composable, components | Status-bar icon with a native menu (items, check items, submenus, separators, accelerators); rebuilt only when the menu changed, never while it is open. Supports `template?: boolean` / `:template` / `setTemplate()` for macOS template images (feature `tray-template-icon`). |
| `createPowerPolicy(options)` / `usePowerPolicy()` | function, composable | Frame cap while visible (supports per-window `addWindow(win, { activeFps })` where `0` = display refresh rate and the highest visible rate wins; minimized OS windows count as not visible on macOS, Windows, and X11 — Linux Wayland `xdg-shell` does not report OS minimization), idle frame rate and no rendering while every window is hidden or minimized, App Nap opt-out while active (macOS). Event-driven on macOS via `window-minimize-events`; polling fallback elsewhere. Goes idle `idleDelayMs` (default 1000) after the last window hides or minimizes; leaves idle at once. |
| `holdAwake()` | function | Keeps every power policy out of idle until the returned release function is called (the tray uses it while its menu is open and while a menu change is pending). |
| `startLoopbackRedirectReceiver(options)` | function | RFC 8252 loopback receiver on `127.0.0.1` with a system-chosen port. `wait()` rejects with a `LoopbackRedirectError` (`code`: `timeout`, `aborted`, `closed`; `listen-failed` comes from the start). |
| `runLoopbackAuthorization(options)` | function | PKCE + state + receiver + system browser + state check + app to the front. |
| `createPkcePair()`, `createPkceChallenge()`, `createOAuthState()` | function | RFC 7636 S256 helpers on `@vue-godot/browser` crypto. |
| `setAccessoryMode()`, `isAccessoryMode()`, `activateApp()`, `isAppActive()`, `yieldAppFocus()`, `onAppActivationChange()` | function | App-level focus and Dock icon (macOS add-on). |
| `getLaunchAtLoginStatus()`, `setLaunchAtLogin()`, `onLaunchAtLoginStatusChange()` | function | macOS `SMAppService` (exported, signed app; the status is cached, see below); Linux XDG autostart; Windows the user's Run key (exported app; options `appId`, `executable`). |
| `registerGlobalHotkey(accelerator, { onPress, onRelease })` / `useGlobalHotkey(accelerator, handlers, enabled?, { onError })` | function, composable | System-wide hotkey with press and release (push-to-talk), no extra macOS permission; macOS needs Cmd or Ctrl. A combination macOS would not deliver throws `GlobalHotkeyError` with a `reason` (see "Global hotkeys"). `unregisterAllGlobalHotkeys()` takes all of them away. |
| `isDesktopInputReady()` / `whenDesktopInputReady()` | function | Mouse and wheel input reaches the app's windows (no background launch, or it has ended); wait for it before showing a window that takes input (see "Launch without taking the focus"). |
| `finishBackgroundLaunch()` / `getLaunchInfo()` | function | Ends a background launch by hand (`installDesktop()` does it after the first frames); what happened during the launch. `null` without the add-on. |
| `startMicrophoneCapture(options)` | function | Microphone capture between start and `stop()`, in blocks of `blockMs` (20) as a PackedVector2Array with the sample rate and level; never shows a prompt and never opens the device without the permission (`not-determined`, `not-granted`); keeps at most `maxQueueMs` (1000) of blocks while the app does not read and counts the dropped ones; the device opens off the main thread, the promise settles with the add-on's answer or `timeout` (`startTimeoutMs`, 10 000), a newer start supersedes one still opening (see "Microphone capture"). macOS, Windows and Linux with the add-on (feature `microphone-capture`). |
| `MicrophoneCaptureError` / `isMicrophoneCaptureError()` / `readMicrophoneBlock()` | class, guard, function | `reason`: `not-determined`, `not-granted`, `no-device`, `device-lost`, `unsupported-format`, `start-failed`, `superseded`, `timeout`, `unsupported`. |
| `getScreenCapturePermission()` / `requestScreenCapturePermission()` | function | Screen Recording permission: read without a prompt; the system prompt only on request (see "Screen capture"). |
| `pickScreenCaptureSource(window)` | function | Windows: opens the system's picker over `window` and resolves with the permission state when the user has selected or cancelled. macOS: the same as `requestScreenCapturePermission()`. |
| `isPointerPressedOutsideApp()` | function | Windows: a mouse button is down over another program (to close an own popup); `false` elsewhere. |
| `captureScreen(options)` / `watchScreen(options)` / `releaseScreenCapture()` | function | A small picture (default JPEG in 640 x 360) of the display a window is on, without the app's own windows, with a brightness grid to skip unchanged screens; `watchScreen` takes one every `periodMs` until `stop()`. macOS 14+ and Windows with the add-on (feature `screen-capture`). |
| `ScreenCaptureError` / `isScreenCaptureError()` | class, guard | `reason`: `not-granted`, `screen-unavailable`, `unsupported`, `no-display`, `capture-failed`, `timeout`. |
| `getScreenState()` / `onScreenStateChange(handler)` | function | `locked`, `screensaver`, `displaysAsleep`, `sessionActive`, `systemSleeping`, `visible`; kept by system notifications, never polled on macOS (add-on, feature `screen-state`; Windows: see below). |
| `checkGlobalHotkey(accelerator)` | function | `{ available: true }` or `{ available: false, reason, message }` without registering: the Cmd-or-Ctrl rule and the enabled macOS keyboard shortcuts. |
| `GlobalHotkeyError` / `isGlobalHotkeyError()` | class, guard | A refused hotkey: a `DeviceCapabilityError` (`unsupported-platform`, `global-hotkey`) with `reason` (`needs-cmd-or-ctrl`, `unknown-key`, `system-shortcut`, `in-use`, `failed`), `accelerator` and `status` (OSStatus). |
| `getMicrophonePermission()`, `requestMicrophonePermission()` | function | `AVCaptureDevice` status and request; also through `navigator.permissions` / `queryPermission({ name: 'microphone' })`. `createMicrophonePermissionAdapter(previous)` is the `PermissionAdapter` that `installDesktop()` registers. |
| `createKeychainSecureStorageAdapter(service, { timeoutMs, allowPrompt })` | function | The asynchronous `SecureStorageAdapter` that `installDesktop()` registers: the Keychain call runs off the main thread, so a Keychain prompt never blocks the app; `allowPrompt: false` fails a request that would prompt with `interaction-required` (see [Secure storage](#secure-storage-keychain)). |
| `createFileSecureStorageAdapter(service, { directory, widePermissions, fileSystem })` | function | A `SecureStorageAdapter` on a file in the user data directory (modes 0700/0600, checked at every request; atomic replace; never calls the Keychain); not encrypted, readable by the user's other programs (see [Secure storage in a file](#secure-storage-in-a-file)). |
| `createDesktopFilesAdapter({ openTitle, saveTitle })` | function | The `FilesAdapter` that `installDesktop()` registers: the file dialogs of the system for `pickFiles()` and `saveFile()` of `@vue-godot/device/files` (see [Files](#files)). No add-on. |
| `createGodotSecureFileSystem()`, `secureStorageFileName(service)`, `parseSecureStorageFile(text)`, `SECURE_DIRECTORY_MODE`, `SECURE_FILE_MODE`, `DEFAULT_SECURE_STORAGE_DIRECTORY_NAME` | function / constant | The parts of the file backend: Godot's file operations, the file name of a service, the parser (a damaged file is `{}`), the modes and the directory name. |
| `readKeychainWithoutPrompt(service, key)` | function | One read that never shows the Keychain prompt: `found` (with the value), `not-found` or `interaction-required`. macOS with the add-on (feature `keychain-interaction-control`). |
| `SecureStorageError`, `isSecureStorageError()`, `keychainFailureReason(status)`, `DEFAULT_KEYCHAIN_TIMEOUT_MS` | class, function, constant | A failed request of the secure storage: `reason` (`denied`, `cancelled`, `interaction-required`, `interaction-not-allowed`, `timeout`, `insecure-permissions`, `failed`), `operation` (`read`, `write`, `delete`) and the macOS `status`. |
| `getDeviceName()` / `getDeviceNameInfo()` | function | Human-readable name of this computer (for example to label a sign-in session): macOS computer name (add-on), Windows `COMPUTERNAME`, Linux `/etc/hostname` or `HOSTNAME`; otherwise `DeviceCapabilityError` (`missing-plugin` / `unsupported-platform`). `getDesktopFeatureStatus('device-name')` reports it. |
| `nativeDesktop` | object | Typed access to the add-on (used by everything above). It calls the direct members of the `VueGodotDesktop` singleton that godot-js-runtime exports from `godot`. |
| `DESKTOP_COMPONENT_TAGS` (`@vue-godot/desktop/tags`) | constant | Lower-case component tags for Vite configs, loadable in Node. |

## Windows

The Windows x64 build of the add-on (`native/src/windows/`) gives the same API
as macOS for these features. It needs Windows 10 version 2004 or newer.

| Feature | Behavior |
| --- | --- |
| `real-hide` | `hide()` of the main window removes it from the screen and the taskbar; `show({ activate: true })` restores it. |
| Hit regions (`click-region`) | Godot's passthrough polygon (`SetWindowRgn`) also cuts the picture. With the add-on the picture stays complete: the add-on compares the mouse with the polygon every 16 ms and lets the window below take the input outside it. |
| `global-hotkey` | `RegisterHotKey`. Windows reports only the press; the add-on looks for the release every 20 ms while the hotkey is held. A hotkey does not need Ctrl. |
| `launch-at-login` | A value of the user's Run key. `appId` is its name (default: the project name) and `executable` the program to start (default: this program), for an app that a launcher starts. If the name has another command, the status is `unsupported` and the add-on does not change it. |
| `microphone-permission` | Windows has no prompt for desktop programs. The status is `denied` when the system's switch is off, else `granted`. An app that wants the user's consent must ask for it. |
| `microphone-capture` | Wave input, 16 kHz mono. `voiceProcessing` has no effect. |
| `microphone-list` | The active capture endpoints of the Core Audio API, for `navigator.mediaDevices.enumerateDevices()`. |
| `screen-state` | The display power and the suspend are events. The lock screen and the screensaver are compared once per second after the first read. |
| `screen-capture` | Windows.Graphics.Capture. `pickScreenCaptureSource(window)` opens the system's picker; the selection is the permission until `releaseScreenCapture()` or `ScreenWatch.stop()`. The app's own windows are left out. A minimized window gives `capture-failed`. |

`npm run smoke:windows --workspace=packages/desktop -- --window` checks the
add-on on Windows (CI: `windows-2022`). It moves the mouse. The picker, a real
capture and a real microphone need a person and are not in this check.

## Linux

The Linux x86_64 build of the add-on (`native/src/linux/`) is in releases since 0.0.9. It needs glibc 2.35 or later, as Ubuntu 22.04
has. It opens the libraries of the system at run time: where one is missing, only its features are not there.

| Feature | Needs | Behavior |
| --- | --- | --- |
| `real-hide` | X server | `hide()` of the main window takes it from the screen and the task bar; `show()` brings it back to its place. |
| `global-hotkey` | X server | `XGrabKey`, with press and release, whatever Caps Lock and Num Lock are. A hotkey does not need Ctrl. `in-use` when another program has it. Ctrl+Alt+F1 to F12 are `system-shortcut`: the X server takes them. |
| `microphone-capture`, `microphone-list` | `libpulse` with PulseAudio or PipeWire | 16 kHz mono. `voiceProcessing` has no effect. The standard source, unless it is the sound of the loudspeakers: then `no-device`. |
| `microphone-permission` | `libpulse` | Linux has no permission for it, so the status is `granted`. An app that wants the user's consent must ask for it. |
| `screen-state` | `libdbus-1` with logind or a screensaver service, or an X server with DPMS | Compared once per second after the first read. |

Launch at login, the device name, file dialogs and click passthrough need no add-on. On Wayland there are no global hotkeys, and `hide()`
minimizes the main window. Screen capture, a tray icon and a keyring are not there on Linux: use `secureStorageBackend: 'file'`.

`dbus-run-session -- xvfb-run -a npm run smoke:linux --workspace=packages/desktop -- --window --sound` checks the add-on with real
keys and a virtual microphone (see `.github/workflows/desktop-native.yml`). To build it, install `libx11-dev`, `libxext-dev`,
`libpulse-dev`, `libdbus-1-dev` and `pkg-config`.

## Windows in points

Sizes and positions are points relative to the usable area of a screen (no
menu bar, Dock or task bar). The package converts them to Godot's window
coordinates: on macOS every coordinate is points × the largest screen scale;
on Windows and X11 each screen has its own factor (DPI / 96), on Wayland the
screen scale. With `contentScale: 'points'` (default) the window's
`content_scale_factor` follows the screen, so Controls are laid out in points
too.

A size and a position are those of the content, without title bar and borders.
`size`, `position`, `remember`, `setFrame()` and `resize()` keep the whole
window in the usable area: a window that is too tall gets shorter, and its
title bar stays on the screen. Godot says how high the title bar is only while
there is an OS window, so `show()` corrects a window that was hidden or
minimized until then. A window that fits stays where it is. On Windows only
the title bar counts: the strips beside and below a window that Windows adds to
its rectangle are invisible, and lie outside the screen when it touches the edge.

`remember` stores the screen and frame in
`user://vue-godot-desktop/windows.json` and restores them on the same screen,
on the same monitor at another index, or clamped on the primary screen.
Together with `size`:

- A window that the user can resize gets the size that it had last. `size` is
  its first size. While it is maximized or full screen nothing is stored, so
  the next start uses the frame from before.
- A `borderless` window, or one with `resizable: false`, always gets `size`. The
  app decides it, as for a desktop pet, and only the place is remembered.

## Hiding, Spaces and full-screen apps (macOS)

- `hide()` really hides: the main window with `orderOut:` through the add-on
  (Godot cannot hide a borderless main window), other windows with `Window.hide()`.
  A [file dialog](#files) of the window counts as cancelled then.
- `allSpaces` sets `CanJoinAllSpaces | FullScreenAuxiliary | Stationary |
  IgnoresCycle` and applies it again after Godot changes the window.
- Over another app's full-screen Space, the read-only proof (macOS 26, Godot
  4.8, see Tests) showed: a window ordered in while the app had the accessory
  policy shows there, and stays after a switch to the regular policy. A window
  that Godot made while the app had the regular policy (Godot makes a new
  native window at every show of a window other than the main one) landed on
  a desktop Space; the all-Spaces behaviour and ordering it in again did not
  move it, nor did three more order-ins under the accessory policy. A new
  native window that Godot made under the accessory policy joined the
  full-screen Space and stayed there after the switch back to regular: macOS
  decides when a window is first ordered in. For a regular app (one with a Dock icon) macOS is known to
  allow it for non-activating panels (`NSPanel`); Godot creates every window
  as an `NSWindow` subclass. The add-on makes a `focus: 'on-demand'` or
  `'never'` window non-activating (see below) and leaves its style mask alone:
  Godot reads "borderless" as `styleMask == NSWindowStyleMaskBorderless`, and
  a window that reported the panel style bit came back from its next show
  with a title bar and a shadow.
- So `DesktopWindow` lets Godot make an all-Spaces window under the
  accessory policy: before `show()` makes one (the window was hidden; and
  before a new native window, see step 3) while the app has the regular policy
  and is not active, the add-on switches to the accessory policy
  (`nativeDesktop.prepareAllSpacesShow()`), and switches back once the window
  is on the active Space. `show()` on a window that is already visible makes no
  native window and does not switch. A native window that Godot made before
  `DesktopWindow` could switch (a `Window` node that was already visible when
  it was attached, or one shown with `Window.show()` directly) gets the
  placement steps below.
- The add-on also places every shown all-Spaces window that is not on
  the active Space (windows already there, and windows with an open dialog,
  which would be lost, are left alone), when a window joins
  all Spaces (at every show), after an activation-policy change (also at the
  end of a background launch and when `activateApp()` ends it) and after every
  Space change:
  1. It orders the window in again 0.15 s, 0.5 s and 1.5 s after that (a
     policy change reaches the window server late) and stops once the window
     is on the active Space.
  2. While the app has the regular policy and is not active, and one of those
     windows can get a new native window (step 3), it switches to the
     accessory policy for the time of the placement and back to regular when
     it ends. The Dock icon is gone meanwhile (a full-screen Space shows no
     Dock). `getActivationPolicy()` and `isAccessoryMode()` report the regular
     policy meanwhile; `setAccessoryMode(true)` keeps the accessory policy.
     The app becoming active (a click on one of its windows, keyboard input,
     `activateApp()`) switches back at once, and the placement does not switch
     again, also when macOS refuses the activation.
     `vue_godot_desktop/macos/full_screen_accessory_switch=false` turns the
     switch off.
  3. If such a window is still off the active Space 2.5 s after the request
     while the app has (or switched to) the accessory policy, the add-on asks
     for a new native window: `DesktopWindow` hides and shows its `Window` node
     and Godot orders the new window in under that policy, as at the launch.
     At most once in 10 s. Only windows that `DesktopWindow` marks
     (`nativeDesktop.setWindowRecreatable()`, every window but the main one)
     get this step. No `onVisibilityChange` or `update:visible` event reaches
     the app, but `Window.visibility_changed` fires false and true for a
     listener connected to the node itself.
  4. Otherwise the placement failed (at once for a window that cannot get a
     new native window, such as the main window), and `DesktopWindow` logs one
     warning.
  In the read-only proof before the switch at show existed, step 3 placed a
  regular app's new window, about 2.5 s after the show; steps 1 and 2 did
  not. Steps 1 and 2 still serve windows that a policy change or a Space
  change left behind.
- `nativeDesktop.getWindowSpacePlacement(handle)` reports the placement:
  `status` (`idle`, `pending`, `placed` after at least one retry, `recreate`,
  `failed`; a window hidden during a placement reads `idle`), `attempts`
  (order-ins in this placement, which runs from a request until it is placed
  or fails; requests meanwhile continue it), `accessorySwitch`, `allSpaces`,
  `onActiveSpace` and `switchActive`; `null` without a native window. The add-on also emits
  `window_space_placement(handle, result)`, which `DesktopWindow` handles.
- `nativeDesktop.isWindowOnActiveSpace(handle)` reports
  `NSWindow.isOnActiveSpace`; `isWindowNonactivating(handle)` whether the
  add-on made the window non-activating; `getWindowNumber(handle)` the
  `NSWindow.windowNumber`, which is `kCGWindowNumber` in the window list
  (Godot makes a new native window, with a new number, at every show of a
  window other than the main one).
- `nativeDesktop.getWindowAppearance(handle)` reports what makes a window
  see-through without a screen capture: `opaque` (`NSWindow.isOpaque`),
  `backgroundAlpha`, `hasShadow`, `alphaValue` and `layerOpaque` (the content
  layer); `null` without a native window. Together with the viewport's
  `transparent_bg` and the alpha of Godot's own viewport image it shows that
  the background is transparent; how the desktop composites it is only seen on
  screen.
- Activating a regular app (for example after sign-in) makes macOS switch to
  the Space of its ordinary windows, as for any app; the all-Spaces window
  comes along. `vue_godot_desktop/macos/launch_in_background=true` keeps the
  launch from doing that (see Launch without taking the focus below).

## Keyboard input in a window that must not take the focus

`focus: 'on-demand'` gives the window `WINDOW_FLAG_NO_FOCUS` and makes it
non-activating (the add-on calls `-[NSWindow _setPreventsActivation:]`, which
is what `NSPanel`'s non-activating style does). A click on it does not
activate the app, a drag does not either. When an editable `LineEdit` gets the
GUI focus in a `focus: 'on-demand'` window on macOS with the add-on (feature
`nonactivating-input-panel`), the add-on opens a native non-activating `NSPanel`
(`NSWindowStyleMaskNonactivatingPanel`, public AppKit API; `NSSecureTextField`
when `LineEdit.secret` is `true`, blocking copy/cut) positioned over the field.
The panel becomes the key window and receives typing, CJK input methods (with
marked text preserved across Return/Escape and `max_length`), and clipboard
shortcuts (`Cmd+C/V/X/A/Z`) without activating `NSApp`: the frontmost app stays
active and macOS never switches Spaces on open, submit (Return), Escape, or
close. Edits emit `text_changed` (so `v-model` stays in sync) and Return emits
`text_submitted`. Non-editable fields (`editable = false`) do not open the
panel, and normal (`focus: 'normal'`) windows keep the standard Godot path. For
`TextEdit`, custom controls with meta `vue_godot_keyboard_input = true`, or
platforms without `nonactivating-input-panel`, the fallback path activates the
window while editing and restores focus only when this app was previously
inactive and the previous app has a visible window on the active Space (avoiding
Space switches). Each active keyboard session has one kind (`panel` or `fallback`):
moving focus between fields of the same kind (`LineEdit -> LineEdit` on the panel,
or `TextEdit -> TextEdit` on the fallback) stays in the active session, while moving
focus from one kind to the other ends the active session completely through its
normal end path, releases focus from the new field, and starts nothing (the user's
next click on a field starts a new session by the normal begin path). Hidden or minimized `on-demand` windows refuse both panel and fallback keyboard input and
release focus from the field.
`win.keyboard.begin()` / `end({ restoreFocus })` do the same by hand.

A page of `@vue-godot/dom` is one control for Godot. It takes the keyboard (the fallback path) while a text field in it has the
focus or the list of a `<select>` is open, and gives it back after a click elsewhere, after a click in the list, or with Escape when
there is nothing to close. When the window loses the keyboard to another window, the page closes its list, and the app that had the
keyboard before does not come back: the window that the user chose keeps it. Buttons, links, check boxes and sliders of the page never take it. For the page itself, `document.hasFocus()` is also true after a
press in a window without the keyboard, see [the focus of the window](../../docs/dom.md#the-focus-of-the-window). A custom control can do the same: set the
meta `KEYBOARD_INPUT_META` and emit the signal `KEYBOARD_INPUT_SIGNAL` (made with `add_user_signal()`) at each change. Escape then
goes to the control, which ends the input itself.

The fallback path gives the keyboard back only when no mouse button is down: another app that comes to the front during a press can take
the press away, and then the click is lost. So a press on a button beside the field is a click, and the other app has its keyboard back
one frame after the release. This also holds for a click beside a `TextEdit`. A release that the app never hears of does not keep the
keyboard: the controller asks the system whether a button is down. Escape, `end()`, a window that hides and an app that the user leaves do
not wait.

Known limit: focus release after a cross-kind move or a refused begin is deferred to the
next `process_frame` so Godot finishes focus-enter before releasing the field. A second
click on the same field in the same event batch before `process_frame` (for example a fast
double-click during a low-FPS idle period) does not start a new session until focus is
released on that frame and needs another click on a later frame; a manual
`win.keyboard.begin()` in that same frame before `process_frame` likewise does not keep
the queued field focused.

### Non-activating windows use a non-public AppKit call

To keep a click on the window from activating the app, the add-on calls
`-[NSWindow _setPreventsActivation:]`. This is **not public API**: it is what
`NSPanel`'s non-activating style uses internally, and Godot's windows are not
panels. The add-on calls it only when `NSWindow` responds to the selector, and
only while `vue_godot_desktop/macos/nonactivating_windows` is `true` (the
default). `getDesktopFeatureStatus('nonactivating-window')` reports whether it
is in effect.

When the setting is `false`, or a macOS version no longer has the method, a
click or a drag on a `focus: 'never'` / `'on-demand'` window activates the app:
the app the user was working in loses the focus, the menu bar switches to this
app (a regular app also comes forward in the Dock), and macOS may move to the
Space of the app's ordinary windows. Keyboard input on demand keeps working and
still hands the focus back when the text field is dismissed.

**A Mac App Store build must set `vue_godot_desktop/macos/nonactivating_windows=false`**:
App Review rejects apps that call non-public API.

## Click passthrough

Godot accepts one polygon per window (`Window.mouse_passthrough_polygon`); the
whole region outside it lets clicks through to the app below. A hit region
builds that polygon from shapes:

| Shape | Input | Use |
| --- | --- | --- |
| `control` / `v-hit-area` | a Control | Buttons, text fields, speech bubbles |
| `rect`, `polygon` | viewport rectangle, window-pixel polygon | Anything else |
| `aabb` | `Camera3D` + world-space `AABB` (or a function returning it) | Coarse outline of any 3D content |
| `skeleton` | `Camera3D` + `Skeleton3D` (+ bones, radius per bone in metres) | Animated skinned characters |
| `meshes` | `Camera3D` + `GeometryInstance3D[]` | Rigid meshes (a skinned mesh's AABB is its rest pose) |
| `alpha` | a viewport | Exact silhouette by GPU read-back; 5–11 ms per read-back, default 2 Hz |

Overlapping pieces are united (Godot's `Geometry2D.merge_polygons` on native
arrays); separate pieces are joined by zero-width bridges, which keeps the
even-odd test of macOS, Windows (`CreatePolygonRgn`, `ALTERNATE`) and X11
correct. The region recomputes at `hz` (default 15), skips the union when no
shape moved more than `tolerancePx`, and pushes the polygon only when it
changed. With godot-js-runtime 0.2.0 or newer it converts polygons to and from
packed arrays in one copy each (`PackedVector2Array.fromTypedArray`,
`toFloat32Array`); with 0.1.0 it takes the per-point path, with the same
region. With no shape on screen `whenEmpty: 'pass-all'` sets
`WINDOW_FLAG_MOUSE_PASSTHROUGH`. On macOS Godot applies passthrough once per
frame, so the frame cap decides how fast the edge follows the cursor: a click
less than a frame after the pointer moved lands as the previous frame decided
(proved: 29 ms after a move from the body into a gap of the outline, the click
reached the window; 338 ms after, it passed through). Automation should wait
two frames between moving the pointer and pressing.

A shape whose node is freed or outside the scene tree (a skeleton, camera,
mesh, Control or viewport of a model that is being replaced, before the next
update removes the shape) is empty for that update; its global transform is
not read, so Godot raises no `!is_inside_tree()` error.

**Skeleton or AABB for an animated skinned character.** Use `skeleton` with
the 15–20 main bones (hips, spine, chest, neck, head, upper and lower arms,
hands, thighs, shins, feet) and a radius per bone that covers the body around
it: the outline follows the pose, so clicks between an arm and the body or
around the legs reach the app below. Use `aabb` (world-space bounds) when a
box is precise enough or the model has no skeleton. Cost per update in
GodotJS 0.0.1 (QuickJS) on an M3 Pro, measured by the demo:

| Shape | Per update | At 15 Hz |
| --- | --- | --- |
| `aabb` | 0.18 ms | 0.3 % of one core |
| `skeleton`, 14 bones | 0.5 ms (headless) – 2.9 ms (in the running demo, with Controls) | ≈ 1–4 % |
| `skeleton`, 50 bones | 1.5 ms (headless) – 2.3 ms (running demo) | ≈ 2–3.5 % |

`region.stats` reports `lastCostUs`, `maxCostUs`, `totalCostUs` and the cost
by stage (`stagesUs`).

## Wheel and resize around an anchor

A desktop pet that grows and shrinks with the mouse wheel while the pointer is
on it:

```vue
<DesktopWindow :hit-shapes="shapes" @wheel="onWheel" ...></DesktopWindow>
```

```ts
function onWheel(event: DesktopWheelEvent) {
  if (event.momentum || event.phase === 'end') return
  const height = clamp(petHeight * 1.05 ** event.steps, minHeight, maxHeight)
  petWindow.resize({ width: height / 2, height }, { anchor: 'bottom' }) // the feet stay
}
```

What arrives, macOS, Godot 4.8 (`godot_content_view.mm`), for a window that is
not key and an app that is not active:

| Device | Godot event | With the add-on (`wheel-phases`) |
| --- | --- | --- |
| Mouse wheel | `InputEventMouseButton` `WHEEL_UP`/`WHEEL_DOWN` (and left/right), `factor` in lines (accelerated: a fast turn gives several lines per event), a release after each | `scroll`, `precise: false`, `dy` in lines, phase `none` |
| Trackpad, Magic Mouse | `InputEventPanGesture`, `delta` = minus the scrolling delta in points, delivered twice as the same object (the package counts it once; so with a pinch); the momentum after the fingers lift comes the same way, without a flag | `scroll`, `precise: true`, `dy` in points, `phase` began/changed/ended, then `momentum` began/changed/ended; `inverted` = natural scrolling |
| Pinch | `InputEventMagnifyGesture`, `factor` = 1 + magnification | `magnify`, `magnification`, `phase` |

macOS sends a scroll event to the window under the pointer whether or not the
app is active. Outside the hit region the window ignores the mouse (Godot
applies the passthrough polygon once per main-loop iteration), so the event
goes to the window below, as clicks do; inside it, the window gets it.

`DesktopWheelEvent` gives one meaning to all three:

- `steps`: positive for scrolling up and for a pinch that opens. One line of a
  wheel (one notch when turned slowly), 32 points of two-finger scrolling
  (`TRACKPAD_POINTS_PER_STEP`, the same 32 Godot uses), or a pinch by 10 %
  (`PINCH_FACTOR_PER_STEP`) is one step. With natural scrolling on
  (`inverted: true`) macOS has already reversed the direction.
- `phase`: `start`, `change`, `end`. With the add-on a trackpad or pinch
  gesture ends with the system's own end (the fingers lift), and the momentum
  that follows is a gesture of its own with `momentum: true`
  (`ignoreMomentum` drops it). A wheel, and everything without the add-on,
  ends after `endAfterMs` (150) without events; then `end` has `steps` 0.
- Only events inside `contains` (the `<DesktopWindow>` hit region) are
  delivered; one outside ends an open gesture.

`DesktopWindow.resize(size, { anchor, keepOnScreen })` keeps the anchor point
in place (`'bottom'`: the bottom centre, a pet's feet; or `{ x, y }` as
fractions of the window from its top-left) and moves the result into the
screen's usable area unless `keepOnScreen: false`. With the add-on (feature
`anchored-resize`, macOS) size and position change in one `NSWindow` frame
change and Godot's window delegate updates the Window node at once; elsewhere
the size changes first, then the position. The add-on counts only the content
of the window there, and not its title bar. A screen proof (`proof-wheel.mjs`)
showed one call keeping the bottom and the centre in place, and Godot's node
with the new size one frame later; whether the transparent content shows one
stretched frame in between cannot be seen without a picture.

A screen proof with real wheel input (`proof-wheel.mjs`, app not active):
wheel lines and a phased pixel gesture inside a pet window's hit region reach
the pet (Godot's events and the add-on's, with began / changed / ended), and
lines outside it reach the window below.

## Tray menus

```ts
const tray = createTrayIcon({
  icon: 'res://tray.svg',
  tooltip: 'My app',
  template: true, // macOS tints the alpha channel for light and dark menu bars (feature `tray-template-icon`)
  menu: [
    { label: 'Show', onSelect: show },
    { type: 'checkbox', label: 'On all Spaces', checked: true, onChange: setAllSpaces },
    { type: 'separator' },
    { type: 'submenu', label: 'More', items: [{ label: 'About', onSelect: about }] },
    { label: 'Quit', accelerator: 'CmdOrCtrl+Q', onSelect: quit },
  ],
})
tray.setMenu(nextMenu) // rebuilt only if the structure changed; after the menu closes if it is open
```

On macOS (`template: true`, feature `tray-template-icon`), the native add-on copies and marks the status item's `NSImage` as a template image so AppKit tints its alpha channel for light and dark menu bars, and assigns the logical point size (`>= 36 px` bitmaps are treated as `@2x` Retina, e.g. `36×36 px → 18×18 pt`, `44×44 px → 22×22 pt`, while `23–35 px` bitmaps clamp proportionally to the menu-bar thickness without halving). Calling `setIcon()` preserves the current `template` flag, and `setTemplate(false)` or `setIcon(icon, { template: false })` restores the original full-color non-template look and scaling. On Windows and Linux `template` is ignored; apps that want a contrast-safe icon on non-macOS taskbars can pass a platform-specific icon through the reactive `:icon` prop or `setIcon()` when `!nativeDesktop.hasFeature('tray-template-icon')`.

On macOS a click on the icon opens the menu (`onClick` is not called when a
menu is set); on Windows the right button opens it and the other buttons call
`onClick`.

A menu change can wait for a frame: `setMenu()` on an open menu rebuilds it
on the next frame after it closes, and `<TrayIcon>` applies changes on the
next tick (godot-js-runtime runs Promise jobs soon after each call from
Godot, or at the end of the frame). So that a label changed by a menu action
("Hide" → "Show") is current when the menu opens again, the tray keeps the
power policy out of idle (`holdAwake()`):

- from the moment the menu opens until one second after it closes. The hold
  starts in the native menu's open callback, so it acts however the menu
  opens: a click, Accessibility (VoiceOver, test harnesses) or the keyboard.
  On macOS a click on an icon with a menu never reaches `onClick`.
- while a menu change is pending;
- for one second after a click that calls `onClick` or a menu action.

The power policy goes idle only one second after the last window hides.
Without that, the next frame came at the idle frame rate (2 fps in the demo)
or later under App Nap. Linux has no status indicator in Godot: `createTrayIcon` throws
`unsupported-platform`, `<TrayIcon>` logs a warning and emits `unsupported`.

## Browser sign-in (RFC 8252)

```ts
const result = await runLoopbackAuthorization({
  buildAuthorizeUrl: ({ port, state, codeChallenge, codeChallengeMethod }) =>
    `https://example.com/auth/native?port=${port}&state=${state}&code_challenge=${codeChallenge}&code_challenge_method=${codeChallengeMethod}`,
  response: () => ({ title: 'Signed in', message: 'You can close this tab.' }),
})
// exchange result.code + result.codeVerifier with your server
```

The receiver listens on `127.0.0.1` at a port the system chooses, accepts only
`GET` on the exact path (default `/callback`) with `Host: 127.0.0.1:<port>`
(DNS-rebinding defence), answers 404/405/400 to anything else and keeps
waiting, reads at most 8 KB per request, answers the accepted request with a
small `no-store` page (or a 302), then stops listening. `state` is compared
before anything else; an `error` redirect rejects with `OAuthRedirectError`.
After the redirect the app comes to the front (`activateApp()`: macOS 14+
refuses some self-activations from the background; an exported app then asks
Launch Services, as a Dock click does).

## Secure storage (Keychain)

`installDesktop()` registers the macOS Keychain (generic passwords in the
login keychain; service = `secureStorageService`, account = key) as the
`@vue-godot/device` secure-storage adapter, so `getSecureItem()`,
`setSecureItem()` and `removeSecureItem()` use it.

Every request is asynchronous. A Keychain call can wait for the user: macOS
asks "allow access?" when a build with another code signature reads an item
(each new ad hoc build asks once per item), and the call waits for as long as
the prompt is open. The add-on therefore runs each request on its own serial
queue and answers with the `keychain_result` signal on a later main-loop
iteration. Neither the main thread (rendering, input) nor the JavaScript job
that asked waits; the app can show its UI, and a "waiting for Keychain
access" state if it likes, while the Promise is pending. Requests run one at
a time in the order they are made, so a read after a write sees the write,
and a request queued behind an open prompt waits for it.

```ts
import { getSecureItem } from '@vue-godot/device'
import { isSecureStorageError } from '@vue-godot/desktop'

try {
  const token = await getSecureItem('session')
} catch (error) {
  if (isSecureStorageError(error) && error.reason === 'denied') {
    // the user chose Deny: sign in again
  }
}
```

**When the prompt may show is the app's choice** (feature
`keychain-interaction-control`). Every request runs first without
interaction. When macOS answers that it would have to ask the user
(`errSecInteractionNotAllowed`), the add-on runs the request again with the
prompt allowed, or, without a prompt, answers `interaction-required` and shows
nothing. Read without a prompt at start, and ask again after a user action:

```ts
import { readKeychainWithoutPrompt, createKeychainSecureStorageAdapter } from '@vue-godot/desktop'

const quiet = await readKeychainWithoutPrompt('com.example.app', 'session')
if (quiet.state === 'found') useSession(quiet.value)
else if (quiet.state === 'interaction-required') {
  // show "Unlock saved sign-in"; on the user's click:
  const value = await createKeychainSecureStorageAdapter('com.example.app').getItem('session')
}
```

`createKeychainSecureStorageAdapter(service, { allowPrompt: false })` (or
`installDesktop({ secureStorageAllowPrompt: false })` for the device API)
rejects such a request with reason `interaction-required` instead; the
default (`allowPrompt: true`) lets the prompt show. With an add-on that lacks
`keychain-interaction-control` a no-prompt request is refused (a
`DeviceCapabilityError`) and never prompts. An accessory app does not get the
front back after the prompt (see "System prompts and accessory apps").

A failed request rejects with `SecureStorageError`:

| `reason` | When |
|---|---|
| `denied` | The user chose Deny in the prompt (`errSecAuthFailed`, -25293). |
| `insecure-permissions` | File backend: the directory or the file is open to other users and was not narrowed (`widePermissions: 'refuse'`, or the change failed). Nothing was read or written. |
| `interaction-required` | The request ran without a prompt (`allowPrompt: false`) and macOS would have had to ask the user (`errSecInteractionNotAllowed`, -25308). Nothing was shown, read or written. |
| `cancelled` | The user cancelled a Keychain dialog, for example the unlock dialog (`errSecUserCanceled`, -128). |
| `interaction-not-allowed` | macOS had to ask but could not show a prompt, for example while the screen is locked (`errSecInteractionNotAllowed`, -25308). |
| `timeout` | No answer within `timeoutMs` (`installDesktop({ secureStorageTimeoutMs })`, default 60 000; 0 waits without limit). The Keychain call itself cannot be stopped: it still finishes, and a write may still be stored. |
| `failed` | Any other status: `status` holds the `OSStatus`, the message says what macOS reports. |

A missing add-on or an editor process rejects with the usual
`DeviceCapabilityError` for `secure-storage`. The status-to-reason mapping
follows Apple's documented codes; the prompt itself was not clicked in a test.

## Secure storage in a file

An app that does not want the Keychain (no "allow access" prompt can ever
come) keeps its items in a file instead. Keychain stays the library's
default; the app chooses the file:

```ts
installDesktop({ secureStorageBackend: 'file' }) // the device API's getSecureItem() & co. use the file
// or directly:
const storage = createFileSecureStorageAdapter('com.example.app', { widePermissions: 'repair' })
```

**What protects the data, and what does not:**

- The file is **not encrypted**. It is a JSON file in the app's user data
  directory (`<user data dir>/vue-godot-secure-storage/<service>.json`, or
  `directory`).
- On macOS and Linux the directory has mode 0700 and the file 0600, so
  **other users** of the machine cannot read it. **Every program that runs as
  the same user can**, and so can anyone with the user's disk or backups
  (Time Machine copies it like any file).
- The modes are set when the directory and the file are made, and checked at
  every read and write. If they are wider, `widePermissions: 'repair'` (the
  default) narrows them again; `'refuse'` fails the request with reason
  `insecure-permissions` and changes nothing. A mode that cannot be narrowed
  fails the request too. The owner of the file is not checked.
- On Windows Godot reports no Unix modes: the user profile's access list is
  the protection (other users cannot read a profile's AppData by default).
- The Keychain is never called, and old Keychain items are not read or moved
  (reading one is exactly the prompt this avoids). An app that used the
  Keychain before signs the user in again.

So the file suits data that only matters to this user on this machine, where
another program of the same user reading it is acceptable (for example a
session token that the server can revoke). Use the Keychain for data that
must stay out of reach of the user's other programs.

**Behaviour:**

- A write goes to `<file>.tmp` in the same directory, which gets mode 0600
  before any data is written, and then replaces the file by a rename. On macOS
  and Linux the rename is atomic: a crash leaves the old or the new file. On
  Windows Godot's rename may remove the old file first.
- Removing the last item removes the file.
- A damaged file (not JSON, or another shape) reads as "not found" and never
  throws; the next write replaces it.
- Errors (`SecureStorageError`, reason `insecure-permissions` or `failed`)
  name the operation and the path, never a value.
- One process at a time: two instances of the app writing at once can lose
  one's write.
- `fileSystem` replaces Godot's FileAccess/DirAccess (tests, other runtimes).

## Files

`installDesktop()` registers the file dialogs of the system for
`@vue-godot/device/files`. They come from Godot, so they need no add-on. An
adapter that the app registered before stays; `files: false` leaves them out.

```ts
import { pickFiles, readFileBytes, saveFile } from '@vue-godot/device/files'

const [picture] = await pickFiles({ accept: 'image/*,.pdf', maxBytes: 20_000_000 }) // [] when the user cancels
if (picture) upload(picture.name, picture.type, readFileBytes(picture.path))

await saveFile({ name: 'card.png', data: bytes })            // into the downloads folder
await saveFile({ name: 'card.png', data: bytes, ask: true }) // where the user chooses; `saved` is false on cancel
```

For `<input type="file">` of a page see
[`createFilePicker`](../dom/README.md#pictures-sounds-files-and-back).

- **`path` is the file of the user**, not a copy as on Android. Copy it when the
  app wants to keep it, and never move or change it.
- `accept` takes endings, MIME types and `image/*` as in HTML. The dialog shows
  the files that match. With a type that the package does not know it shows all
  files. A file that does not match fails with `wrong-type`.
- `saveFile()` without `ask` never replaces a file: the next one is
  `card (1).png`. The first time, macOS asks the user whether the app may use
  the downloads folder.
- The dialog belongs to the window with the focus, on macOS as a sheet. When no
  window of the app has it, for example after a click on a window with
  `focus: 'never'`, the dialog stands alone. With the add-on, the app then comes
  to the front for it and gives the focus back afterwards (macOS).
- When the window of the dialog closes or hides first, macOS gives no answer and
  does not show the dialog again. It then counts as cancelled, so the next dialog
  can open. For the main window the add-on cancels it, and the window stays
  hidden. This is also so for a dialog that the app opened with
  `DisplayServer.file_dialog_show()` itself. On Windows and Linux the dialog
  stays open without its window, and its answer still counts.
- Dialogs open one after the other. The next one starts in the folder of the
  last one.
- On Windows and Linux the titles are `Open` and `Save as`. Change them with
  `files: { openTitle, saveTitle }`.
- Linux needs a desktop portal; without one `isSupported('files')` is false. So
  it is in the game view of the editor.

## macOS add-on and signing notes

- Launch at login uses `SMAppService.mainAppService` (macOS 13+) and works only
  in an exported app; System Settings shows the bundle's name. An ad-hoc
  signed app can register; distribute with a Developer ID.
- Asking `SMAppService` for the status is a synchronous request to a system
  daemon that checks the app's code: 100–300 ms for the 75 MB demo (2–6 ms
  for a tiny bundle). The add-on therefore caches it and fetches it on a
  background queue at start, when the app becomes active, after
  `setLaunchAtLogin()`, and at most every 5 s when it is read, so
  `getLaunchAtLoginStatus()` is cheap enough for a template or a status
  poll. It can be up to 5 s behind a change made in System Settings while the
  app stays active; `onLaunchAtLoginStatusChange(handler)` reports every
  change it sees. (Before this, a demo that read the status every 200 ms ran
  at 1 fps as an exported app.)
- Keychain items belong to the code signature that created them. After an
  ad-hoc re-sign macOS asks once before another build reads them; in editor
  runs the items belong to Godot.app. A Developer ID signature keeps the same
  designated requirement across builds, so a signed update does not ask
  again. The request is asynchronous either way (see Secure storage).
- Microphone: set the export option `privacy/microphone_usage_description`
  and, with the hardened runtime, `codesign/entitlements/audio_input`. Without
  the usage string `requestMicrophonePermission()` rejects with
  `export-misconfiguration` instead of letting macOS end the process.
- Hotkeys use Carbon `RegisterEventHotKey`: no Accessibility or Input
  Monitoring permission. macOS 15+ refuses hotkeys with only Option/Shift.
  See "Global hotkeys" for combinations that macOS itself uses.
  To test one with synthetic events, send each modifier key down on its own
  (a `flagsChanged` event), then the key, then the modifiers up. A key event
  that only carries modifier flags leaves those modifiers set for the login
  session, and Godot on macOS turns a later click with Control into a right
  click.
- App Nap can throttle a background app; `createPowerPolicy` opts out while
  a window is visible and allows it again while idle. (A 1 fps exported demo
  turned out to be the launch-at-login status polling, see above.)
- No focus at launch: `vue_godot_desktop/macos/launch_in_background=true`,
  see [Launch without taking the focus](#launch-without-taking-the-focus-macos).

## Screen capture (macOS 14+)

For an app that looks at the screen now and then (a vision model, seconds
apart), not for recording video:

```ts
import { getScreenCapturePermission, requestScreenCapturePermission, watchScreen } from '@vue-godot/desktop'

if (getScreenCapturePermission().state !== 'granted') {
  // At the moment the feature is turned on, not at start.
  requestScreenCapturePermission()
}
const watch = watchScreen({
  window: petWindow, // the display the pet is on
  periodMs: 5000,
  onPicture: (picture) => sendToModel(picture.data), // JPEG bytes, 640 x 360 box
  onError: (error) => console.warn(error),
})
// later
watch.stop()
```

How it works (add-on, feature `screen-capture`):

- One picture per call with ScreenCaptureKit's `SCScreenshotManager`; no
  stream runs between pictures. The filter is the display minus this app
  (`excludingApplications`, so windows that Godot makes later are left out
  too; cached content that does not list the app yet is fetched again): the
  pet and the app's other windows are not in the picture. The window server scales to the requested size (default: the
  largest size in 640 x 360 with the display's aspect ratio, 557 x 360 for a
  1728 x 1117 display); no full-size picture is made. No cursor, no audio.
- `getScreenCapturePermission()` reads `CGPreflightScreenCaptureAccess()`:
  no prompt. `captureScreen()` without the permission fails with
  `not-granted` and does not touch ScreenCaptureKit (which would show the
  system prompt itself). Only `requestScreenCapturePermission()` shows the
  prompt (`CGRequestScreenCaptureAccess()`; macOS shows it once per app, after
  that the user turns it on in System Settings › Privacy & Security ›
  Screen & System Audio Recording). Call it after a user action: an
  accessory app does not get the front back after the prompt (see "System
  prompts and accessory apps").
  `restartMayBeNeeded` is true when this run asked and the permission is
  still not seen: macOS may apply a newly granted permission to a running app
  only after a restart.
- The completion and all processing run on the add-on's capture queue: a
  16 x 9 brightness grid (`luma`, exact cell means), the change against
  `previous` (mean absolute difference, 0–255), and the JPEG (ImageIO,
  `quality` 0.7) unless the change is below `skipIfUnchangedBelow`. The main
  thread only receives the result. On synthetic 640 x 360 pictures (M3 Pro,
  `smoke:native`): grid 2–3 ms, JPEG 0.8 ms, about 53 KB.
- `watchScreen` takes the next picture `periodMs` after the previous one
  ended, never two at once; a picture that changed by less than 2 against the
  last *delivered* picture is neither encoded nor delivered, so a slow change
  (a progress bar, a scrolling log) is delivered once it adds up. An
  exception thrown by `onPicture` goes to `onError` and the watch goes on. `stop()` cancels the timer, drops a picture in
  progress and releases the cached ScreenCaptureKit content
  (`releaseScreenCapture()`). Pictures never hold the app awake: with the
  power policy idle (2 fps) a result arrives up to one idle frame late.
- A display change (`NSApplicationDidChangeScreenParametersNotification`)
  drops the cached content; a display that is gone fails with `no-display`.
  The display is resolved at every picture: when the pet moves to another
  display, the next picture comes from that display, and a brightness grid
  from the previous display is not compared (`luma.display`).
- No picture while the screen shows nothing: `captureScreen()` fails with
  `screen-unavailable` when the screen is locked, the screensaver runs, the
  displays sleep, another user's session is on the console or the system goes
  to sleep. `watchScreen` then waits for the `screen-state` event, with no
  timer, and takes the next picture when the screen is back.
- Between two pictures nothing records: the add-on runs no `SCStream` and
  keeps no capture session, only the list of displays and apps
  (`SCShareableContent`, released by `stop()`).

Measured on an M3 Pro, macOS 26, 1728 x 1117 display, 2026-12-17
(`measure-screen-capture.mjs --windowed`, the app's own window at 5 fps):

| | Per picture | Our process CPU | WindowServer CPU |
| --- | --- | --- | --- |
| No pictures | — | 0.36 % | 3.2 % |
| One every 5 s | capture 61–81 ms, processing 1–3 ms, JPEG 15.7 KB (557 x 360) | 0.20 % | 11.5 % |
| One every 15 s | same | 0.13 % | 5.6 % |
| 64 x 36 pictures, every 5 s | capture 76 ms, 1.1 KB | 0.20 % | 12.8 % |

- The cost is in WindowServer: about 0.35–0.5 s of CPU per picture, whatever
  its size. Skipping an unchanged picture saves only the encoding (about
  1 ms), and a small picture is no cheaper probe. At one picture every 20 s
  that is about 2 % of one core. A continuous `SCStream` was not used: it
  would keep the recording indicator on.
- Memory stays flat between pictures. Without a window of its own the app is
  missing from the shareable content and the add-on fetches it before every
  picture (+300 ms).
- The recording indicator: Control Center's log shows the screen recording as
  *active* for about 10–50 ms per picture and then as *recent* for about 20 s.
  With a period of 20 s or less the recent state never ends between pictures.
  Its attribution is the app that is responsible for the process.

Not checked on a screen yet: whether macOS 26 applies a newly granted
permission without a restart. Windows: see [Windows](#windows). Linux: see [Linux](#linux).

### Screen state

```ts
import { getScreenState, onScreenStateChange } from '@vue-godot/desktop'

if (getScreenState().visible) takePicture()
const stop = onScreenStateChange((state) => (state.visible ? resume() : pause()))
```

The add-on reads the state once (`CGSessionCopyCurrentDictionary` for the
lock and the console session, `CGDisplayIsAsleep` for the main display, a
running screensaver engine) and then follows system notifications:
`com.apple.screenIsLocked` / `screenIsUnlocked` and
`com.apple.screensaver.didstart` / `didstop` (distributed), and NSWorkspace's
screens did sleep / wake, session did resign / become active, will sleep /
did wake. Nothing polls, so the state never keeps an idle app awake. Without
the add-on `supported` is false and `visible` true.

## Microphone capture (macOS)

With `audio/driver/enable_input=true` Godot 4.8 builds its CoreAudio input at
engine start and macOS shows the microphone prompt then (seen 22 s after a
launch, before sign-in). Godot reads that setting only at start. So keep it
off and capture through the add-on between an explicit start and stop:

```ts
import { startMicrophoneCapture } from '@vue-godot/desktop'

const capture = await startMicrophoneCapture({
  blockMs: 20, // 960 frames at 48 kHz
  onBlock: (block) => sdk.push_voice_audio(block.frames, block.sampleRate),
  onError: (error) => console.warn(error.reason),
  onDeviceChange: (device) => console.log(device.name),
})
// later
capture.stop() // the device is released and the microphone indicator goes off
```

- **Permission:** the start never shows a prompt. It reads the state
  (`getMicrophonePermission()`) and rejects with `not-determined` when the
  permission was never asked and with `not-granted` when it was refused; the
  add-on never opens the device then (it checks again itself). Call
  `requestMicrophonePermission()` after a user action (an accessory app does
  not get the front back after the prompt, see "System prompts and accessory
  apps"), then start.
- **Blocks:** the input tap takes the bus's own format, so AVAudioEngine is
  asked for no conversion and cannot refuse one (any channel count, also
  more than two). The add-on reads float, 16-bit and 32-bit integer samples,
  one buffer per channel or interleaved, converts integers itself in small
  chunks (no allocation), mixes all channels to mono, cuts blocks of
  `blockMs` and measures RMS and peak (on a fake source: 1.7 ms of CPU per
  second of audio). Any other sample format ends the capture with
  `unsupported-format`; a late unreadable buffer of a device that was already
  replaced changes nothing.
  `block.frames` is a Godot `PackedVector2Array` with the mono sample in x
  and y, made once in the add-on: pass it on as it is (an SDK's
  `push_voice_audio(frames, mix_rate)` takes stereo frames).
  `block.samples()` copies the mono samples into a `Float32Array` when you
  need them (point by point where the runtime has no one-copy read). No
  resampling: `sampleRate` is the device's.
- **Threads and queue:** the tap thread only puts each block into a ring of
  preallocated blocks (no allocation, no Godot call, only the ring's own
  short lock). One `microphone_capture_ready` signal wakes the app, which
  then reads everything that is ready in one go. Each session has its own
  wake-up, and a late one of an ended session is not sent. So the capture never has
  more than one entry in Godot's message queue, even while the main loop does
  not run (a tray menu is open). The ring keeps `maxQueueMs` of audio
  (default 1000, at least two blocks, at most 10 000). When it is full the
  oldest block is dropped: `block.droppedBefore` says how many blocks were
  dropped right before a block, `capture.droppedBlocks` gives the total.
- **Device:** the default input device at start; when the default changes
  (or AVAudioEngine reports a configuration change) the capture goes on with
  the new one and `onDeviceChange` says so. Each device has its own ring, and
  the change comes between them: no block of the old device after
  `onDeviceChange`, none of the new one before it. A change notification of an
  engine that is no longer current (an earlier session) changes nothing.
  When no device is left the capture stops with `device-lost` and the add-on
  releases everything, its device listener too. An NSException from
  AVAudioEngine while it sets up (a device that goes away meanwhile) is a
  `start-failed`, never an abort.
- **Power:** while the capture runs the add-on holds an App Nap activity
  (`NSActivityUserInitiatedAllowingIdleSystemSleep`; the system may still
  sleep when idle), and the power policy stays out of idle (`holdAwake`), so
  blocks keep their pace in the background.
- **Headless:** engine work and restarts run on the add-on's own queue, so
  device changes, the permission result and the wake-up also work without
  a display server.
- **Start and stop do not block:** the device opens and closes on the
  add-on's own queue; the main thread never waits for AVAudioEngine. The
  promise settles with the add-on's answer (`microphone_capture_started`),
  or with `timeout` after `startTimeoutMs` (default 10 000). The device is
  then closed if it ever opens. `stop()` returns at once and the device closes
  right after. A stop during a start ends with the device closed.
  `microphone_capture_state()` reports `starting` meanwhile, and a stopped
  capture at once (no device values).
- One capture at a time: a new start stops the running one, whose `onError`
  gets `superseded`; a start still waiting for its answer rejects with
  `superseded` and its device is closed. The microphone of
  `navigator.mediaDevices.getUserMedia({ audio: true })` is the same capture:
  its track ends when the app calls `startMicrophoneCapture()`, and the other
  way around.
- **The list of the microphones** is `navigator.mediaDevices.enumerateDevices()`
  (add-on 0.0.8 or newer, feature `microphone-list`). It opens no device,
  asks for no permission, and has names only after the permission. The first
  entry is the default input device, which is the only one that the capture
  opens. `deviceId` is a hash of the system's own id, the same after a restart.
  On a Mac the first call in a process that has not used CoreAudio took 45 to
  73 ms, later ones less than 1 ms. There is no `devicechange`: see
  [the limits](../browser/README.md#listing-the-devices).

**Start delay.** From the start to the first block took 1.09 s the first
time in a process and 0.35–0.46 s after that on a MacBook Pro (see below).
Almost all of it is AVAudioEngine opening the device: with a test source
that opens at once, the add-on's own path from the call to the first
20 ms block takes about 14 ms. A "prepared" state that would shorten this
without an open device was not added, because it could not be shown to work
without the microphone indicator. Creating the engine and its input node in
advance, or calling `prepare`, may already touch the device. Whether that
shows the indicator, and how much it saves, needs a real test. For
push-to-talk in an app that has voice states (a host session), keep the
capture running during those states instead (the indicator stays on while
it runs).

`voiceProcessing: true` turns on Apple's voice processing on the input
(`setVoiceProcessingEnabled`: echo cancellation, noise suppression, automatic
gain). **Experimental: its format is not verified, and it is off by
default.** On a MacBook Pro the bus had 9 channels (see below); whether the
add-on's mean of all channels is the right mono signal is not checked.
Not checked with sound either:

- macOS cancels the echo of what plays through the **same** voice-processing
  unit. Godot plays a pet's voice through its own CoreAudio output, so the
  pet's own voice is most likely not cancelled; that would need the playback
  to go through the add-on's engine.
- macOS lowers ("ducks") other audio while voice processing runs, the pet's
  voice included (macOS 14+ can lower it less); the input becomes mono at a
  fixed rate; processing adds about 10–20 ms; a Bluetooth headset may switch
  to its call profile, and every playback then sounds worse.

Checked without a device: the ring and its order across a device change
(also under ThreadSanitizer), and in a headless Godot the whole native path
with the add-on's test source (`smoke:native`, see Tests).

Checked with a real microphone (2026-12-17, macOS 26, MacBook Pro
Microphone, `proof-microphone.mjs`):

| What | Measured |
|---|---|
| Format | 48 kHz, 1 channel; blocks of 960 frames, mono (x = y) |
| Start to the first block | 1.09 s the first time in the process, 0.35–0.46 s after that |
| `microphone_capture_start` on the main thread | 0.98 s the first time, 0.25–0.35 s after that, before the start became asynchronous. Since then the call takes under 0.1 ms with an open of 400 ms (test source); not yet measured with the real device |
| 30 s | 1490 blocks, 0 dropped; the audio clock against the wall clock within about 10 ms |
| Levels (quiet room) | RMS mean 0.0045, peak at most 0.23; the first blocks after a start can be silent (RMS 0) |
| A 2 s stall of the main thread, 1 s queue | 50 blocks dropped, reported on the next block (`droppedBefore` 50), then no further drops |
| `stop()` to the device released | 6–142 ms until CoreAudio reports no input for the process. The call took 40–260 ms on the main thread before it became asynchronous |
| Stop and start 5 times | all started, all released |
| App Nap activity | held while running, gone after `stop()` |
| `voiceProcessing: true` (experimental) | starts; the bus is 48 kHz with **9 channels**, which the add-on mixes to mono (RMS mean 0.0016); 490 blocks in 10 s, 0 dropped; the format is not verified |

Not checked with a real microphone: a device change, a Bluetooth profile
switch, the engine's teardown when its device goes away, integer formats
from a real driver, and echo cancellation with sound.

## Global hotkeys (macOS)

`RegisterEventHotKey` answers `noErr` for a combination that an enabled macOS
keyboard shortcut uses, and the system then takes the key before any app: the
hotkey never fires and nothing reports it. Checked on macOS 26: Control+Space,
Control+Shift+Space, Control+Option+Space and Command+Space all registered
with `noErr`, also with `kEventHotKeyExclusive`, while Control+Space
("Select the previous input source", on by default once two input sources
are enabled) and Control+Option+Space were enabled system shortcuts.

So the add-on reads the system shortcuts first (`CopySymbolicHotKeys`:
the shortcuts of System Settings › Keyboard › Keyboard Shortcuts and their
defaults, with their enabled state) and refuses a combination that an enabled
one uses:

```ts
import { checkGlobalHotkey, isGlobalHotkeyError, registerGlobalHotkey } from '@vue-godot/desktop'

const check = checkGlobalHotkey('Ctrl+Space')
// { available: false, reason: 'system-shortcut', message: 'Global hotkey "Ctrl+Space" is a macOS keyboard shortcut …' }

try {
  registerGlobalHotkey('Ctrl+Shift+Space', { onPress, onRelease })
} catch (error) {
  if (isGlobalHotkeyError(error)) showHotkeyProblem(error.reason, error.message)
}
```

| `reason` | Meaning |
| --- | --- |
| `needs-cmd-or-ctrl` | Only Option and/or Shift: macOS 15+ refuses it |
| `unknown-key` | The add-on has no key code for the key |
| `system-shortcut` | An enabled macOS keyboard shortcut uses it; turn that shortcut off or pick another combination |
| `in-use` | Carbon refused it as registered already (`eventHotKeyExistsErr`) |
| `failed` | Any other OSStatus (`status`) |

The input-source shortcuts (Control+Space and Control+Option+Space, or what
the user set for them) count only while two or more keyboard input sources
are enabled: with one, System Settings greys them out (not checked on a Mac
with one input source whether macOS still takes the key then).

What the add-on cannot see: another app that registered the same combination
with Carbon (both registrations succeed), and a key that an input method or
another app takes through an event tap. A shortcut the user turns on later
takes the key from then on; `checkGlobalHotkey()` tells at the time it is
called.

## Input before the frame (macOS)

Godot sleeps between two frames. A key that arrives in this time waits for the
next frame. On macOS it sometimes waits for one more: the run loop of the app
serves its own wake-up first, and the frame starts before anything has looked
at the queue of the window server.

With the add-on, all waiting events come before the frame (feature
`input-before-frame`). Nothing to call, on by default.

- The order of the events stays the same, and each comes once.
- No event comes early while a frame runs or while the app starts, so
  JavaScript is not called in the middle of a call. This is also true for code
  that runs the run loop itself, and while a menu is open.
- Open menus, dialogs of the system and the drag of a window edge take their
  own events, as before.
- At rest it does almost nothing: it looks for events only in the ten frames
  after macOS counted new input. An event that is not in this count, such as
  one that another program sends to this app alone, takes the usual way.
- `vue_godot_desktop/macos/input_before_frame=false` turns it off, and the part
  below with it.

### Input ends the pause between two frames

After a frame Godot pauses: 6.9 ms in the low processor mode, or as long as
`max_fps` says (16.7 ms for 60). A key that comes right after a frame waits for
all of it. With the add-on it starts the next frame at once (feature
`input-ends-pause`). Nothing to call, on by default.

- Keys, mouse buttons and the first turn of a wheel or a trackpad do this.
  Moves of the mouse and the rest of a scroll wait for the next frame, or they
  would start one all the time.
- The number of frames each second stays that of Godot, also with more keys
  than frames: a frame that starts early is not one more.
- It runs until 10 seconds after the last event of the app. An app at rest does
  what it did without the add-on, and the first key after a longer rest waits
  for the end of the pause.
- Open menus, dialogs of the system and the drag of a window edge have the
  pause of Godot, and so does a film (`--write-movie`, `--fixed-fps`).
- `Engine.max_fps` and the settings of the low processor mode are only read,
  never changed.
- `vue_godot_desktop/macos/input_ends_pause=false` turns it off.

## Launch without taking the focus (macOS)

During a background launch the app has the prohibited policy (an app that
may not be activated and is not meant to have windows). Do not rely on mouse
or wheel input before the launch has ended: a screen proof that sent wheel
input in that phase recorded no delivery (its records were incomplete), and
after `finish_launch()` every event arrived. `installDesktop()` ends the launch
after the first frames; before you show a window that takes input (a pet),
wait for it:

```ts
import { whenDesktopInputReady } from '@vue-godot/desktop'

await whenDesktopInputReady() // at once without a background launch
showPet()
```

`isDesktopInputReady()` answers synchronously. The wait ends on the add-on's
`launch_finished` signal.

An app that activates moves the user to the Space of its ordinary windows:
from another app's full-screen Space, to a desktop Space. With
`vue_godot_desktop/macos/launch_in_background=true`:

- The app's policy is "prohibited" from the add-on's start until the launch
  finishes, so Godot's activation when its main window first shows, and the
  activation Launch Services asks for when the Dock or Finder opens the app,
  are refused. `finishLaunch()` (called by `installDesktop`, or after 5 s)
  sets the configured policy without activating; an activation that gets
  through during the launch is handed back to the app that was in front.
  `isAccessoryMode()` meanwhile reports the configured policy, and switching
  to the policy the app already has succeeds.
- Started without Launch Services (from a terminal, or by a process that runs
  the executable inside the bundle itself, as a test harness does), Godot runs
  a workaround that makes the process a foreground application
  (`TransformProcessType`) and activates it, past the prohibited policy. The
  add-on skips that workaround during the launch; `launchInfo()` reports
  `unbundledActivationGuarded` and `unbundledActivationSkipped`. Started from
  the Dock, Finder, a login item or `open`, Godot does not run it.
- `launchInfo().becameActiveAtLaunch` and `yieldedAtLaunch` say whether an
  activation got through and was handed back.

What stays with the app (the add-on cannot set it):

- Export option `application/additional_plist_content` with
  `<key>LSUIElement</key><true/>` for an app that starts in accessory mode:
  no Dock icon and no menu bar during the launch. Do not use
  `LSBackgroundOnly`: such an app can never be active, so keyboard input on
  demand cannot work.
- Project settings `vue_godot_desktop/macos/launch_in_background=true` and
  `vue_godot_desktop/macos/activation_policy="accessory"`.
- The app's own start code: calling `activateApp()` or `setAccessoryMode(false)`
  with an ordinary window open, or showing a `focus: 'normal'` window with
  `show({ activate: true })`, activates the app and moves the user to that
  window's Space. A new ordinary window opened while the user is on another
  app's full-screen Space is placed on a desktop Space.
- An all-Spaces window (a desktop pet) that `DesktopWindow` shows while the
  app has the regular policy and is not active is made under a short switch
  to the accessory policy (the Dock icon is gone for that moment). An app
  that shows the Window node itself, or turns the switch off, gets the
  placement steps above (up to about 4 s).
- System prompts and accessory apps: see the next section.
- The first start of a newly exported or newly installed app can take several
  seconds longer than later starts: macOS checks the new bundle and compiles
  Godot's Metal shaders (in the proof, 7.3 s for a fresh copy of the demo,
  then 1–2 s).

### System prompts and accessory apps (macOS)

**An accessory app (no Dock icon) does not get the front back after a system
prompt.** When a prompt closes (the Keychain "allow access" prompt, the
microphone or Screen Recording permission prompt), macOS makes the most
recent app that became front **as a regular app** the front app. If that app
is in full screen on its own Space, macOS switches to that Space: the user who
added a pet from the app's window lands in the browser's full-screen Space.

The unified log (macOS 26) shows it in launchservicesd's `SETFRONT` lines. An
app that becomes front as an accessory app is recorded `foreground=0`;
SecurityAgent took the front; when it closed, WindowServer made the most
recent `foreground=1` app (the browser) the front app. A screen proof
(2026-12-17, no input, an LSUIElement window standing in for SecurityAgent)
found no way around it from inside the app:

- Taking the regular policy after the prompt appeared (add-on 0.0.3), or
  before the prompt while the app was already front (4 runs), did not help:
  macOS writes no new front record for a policy change.
- Neither `activateIgnoringOtherApps`, `SetFrontProcess` nor a deactivate
  followed by an activate writes one for an app that is already front.
- An app that became front while it had the regular policy got the front back.

The add-on therefore does not switch the policy around prompts. The method
is to **show a prompt only after a user action**, when the user expects it
and looks at the app, never at start or from a background task:

- Keychain: read without a prompt (`readKeychainWithoutPrompt()`, or
  `allowPrompt: false`) and run the request with the prompt allowed after a
  click (see "Secure storage").
- Microphone: `getMicrophonePermission()` reads the state without a prompt;
  only `requestMicrophonePermission()` shows one. `startMicrophoneCapture()`
  never asks.
- Screen Recording: `getScreenCapturePermission()` reads without a prompt;
  only `requestScreenCapturePermission()` shows one. `captureScreen()` and
  `watchScreen()` never ask.

What stays with the app:

- A prompt the app causes outside the add-on (Godot opening the microphone
  when `audio/driver/enable_input` is on, another library's Keychain call) is
  not covered. Keep `enable_input` off and use `startMicrophoneCapture()`.
- An app whose ordinary window is open should use the regular policy
  (`setAccessoryMode(false)`): macOS then hands it the front after any prompt,
  and the window is in the Dock and in Command-Tab like any app's.
- A Keychain item written by one ad hoc signed build makes macOS ask once per
  item in every newer ad hoc build (`securityd`: "code requirement check
  failed"). A Developer ID signed app with a stable designated requirement is
  not asked again after an update.

## Requirements

- Godot 4.8+, godot-js-runtime 0.1.0+ (it
  exports GDExtension singletons from `godot`), `@vue/runtime-core` 3.3+.
- macOS 12+ for the add-on (launch at login: 13+; screen capture: 14+). The add-on is built from
  `native/` with the same godot-cpp commit as godot-js-runtime.

## Tests

```bash
npm test --workspace=packages/desktop          # unit tests with a fake engine
npm run build:native --workspace=packages/desktop
npm run smoke:native --workspace=packages/desktop   # stock Godot, headless
npm run smoke:title-bar --workspace=packages/desktop   # window frames in godot-js-runtime, headless; -- --window with real windows
npm run smoke --workspace=desktop-companion-demo     # godot-js-runtime + add-on + Vue app, headless
npm run proof:macos --workspace=desktop-companion-demo   # real windows (moves the mouse)
npm run proof:macos --workspace=desktop-companion-demo -- --fullscreen-space   # read-only, another app in full screen
npm run proof:macos --workspace=desktop-companion-demo -- --fullscreen-space --app <Exported.app> --launch-services
npm run export:macos --workspace=desktop-companion-demo  # exported, thinned, signed app
VGD_CAPTURE_MEASURE=1 node packages/desktop/scripts/measure-screen-capture.mjs  # reads the real screen: time, CPU, memory per picture
node packages/desktop/scripts/proof-microphone.mjs --slot  # opens the real microphone for about a minute
```

`proof-microphone.mjs` launches a test Godot app through Launch Services
(Godot.app asks, with its usage string and audio-input entitlement; the audio
output is the Dummy driver, so nothing plays). If the permission is
undecided it asks once and waits up to 2 minutes for the user's answer.
Then it runs 30 s of capture, a 2 s main-thread stall, five stop/start cycles
and 10 s with voice processing. The app reports only counts, times and
levels; no sample is written anywhere. `scripts/proof/audio-watch.swift`
reads from CoreAudio, without opening a device, whether the process runs
input and whether the default input device runs for any process. That times
each stop to the device's release and shows at the end that nothing records.

The file-backed secure storage is unit-tested on a real temporary directory
(Node's `fs` as its `fileSystem`): the modes at creation, a widened
directory and file narrowed again or refused, a mode that cannot be
narrowed, a failed replace that keeps the old file, removal, damaged files
read as "not found", no Unix modes on Windows, and `installDesktop` with
the file backend calling no Keychain method. The demo's headless smoke runs
it on Godot's own FileAccess (`file-secure-storage`: modes 700/600, a file
widened to 644 narrowed to 600 at the next read, no temporary file left).

`GODOT_BIN=... node packages/desktop/scripts/check-early-input-godot.mjs`
checks the input before the frame in the official Godot, with both settings
on, with one and with none: keys, also in the pause between two frames, the
number of frames, windows that close or go away in their own callback, a new
size, the loops of a drag and of a dialog, composed text, code that runs the
run loop, and the start and the end of the app. It needs a screen and shows
two pixels in its corner. It takes no focus.

`measure-screen-capture.mjs` takes pictures of the real screen through the
add-on (5 s and 15 s periods, then the unchanged path with format `none`) in
a headless Godot, keeps them in memory only and prints numbers: capture and
processing time, JPEG size, Godot's CPU and memory and WindowServer's CPU
against an idle baseline. It never asks for the permission and runs only with
`VGD_CAPTURE_MEASURE=1`.

CI: `desktop-native.yml` builds the add-on and runs `smoke:native` (stock
Godot, no JavaScript runtime), and `smoke:title-bar` with real windows on macOS
and Windows in the newest released runtime; `desktop-demo-smoke.yml` builds the
JavaScript runtime and the add-on from the tree and runs the demo's headless
smoke, so a runtime change that breaks the desktop layer fails there. The demo
smoke fails on any JavaScript error in the Godot log, also one thrown inside a Godot
callback or an interrupted Promise job. `VGD_SMOKE_SKIP_KEYCHAIN=1` skips the
Keychain round trip on runners without an unlocked login keychain.

`smoke:native` also compiles `native/src/macos/godot_appkit.mm` with a small
AppKit program (`scripts/check-godot-appkit.mjs`), with windows that are never
ordered in: a non-activating borderless window still has
`styleMask == NSWindowStyleMaskBorderless`, no shadow and background alpha 0,
and the launch guard skips a stand-in for Godot's unbundled-start activation
only while the launch runs. A window that hides cancels its file dialog (a
stand-in), and stays hidden when Godot answers and wants to bring it to the
front; other windows and activations of the app still come through. It also compiles `native/src/macos/space_placement.mm`
with a check program (`scripts/check-space-placement.mjs`) that runs the
placement steps on fake windows with a virtual clock, for a window server that
decides at each order-in and for one that keeps a window where it was made:
retries, the accessory switch and its end, the switch before a window is made
(placed at once when the window server sees the policy in time, a new native
window when it does not, no switch while the app is active, a switch that
never sees a window ends), a new native window (reported deferred, as the
add-on emits it), the 10 s limit, a newer request replacing a running one, the
app setting its own policy or activating meanwhile (also an activation that
macOS refuses: no second switch), the main window (no switch, failed at once,
the 10 s limit left for the others), the status of a window hidden during a
placement or placed after a "recreate", and a timer from before an uninstall.
It also compiles `native/src/macos/early_input.mm`
(`scripts/check-early-input.mjs`) with a stand-in for Godot's loop on the real
run loop and event queue: an event right before a frame comes before it
(without the add-on's part, all 60 wait for one more), a frame at rest costs
no more than without it, 600 events of another thread come once and in order,
a frame that runs the run loop gets none, also while a menu or a dialog is
open, and neither does the start of the app, menus and dialogs keep theirs and
frames go on meanwhile, a window that closes with an event for it on its way,
an event that fails, and switching it off inside an event. All of this again
with a pause that input ends, and for the pause: which input ends it, the
number of frames and the longest time without one (at rest, with moves of the
mouse, a wheel, more keys than frames, a picture that moves), keys that come
in the middle of a frame, an app that gets no events, and other work of the
main thread.
It also compiles
`native/src/macos/audio_blocks.mm` (`scripts/check-audio-blocks.mjs`) with a
fake microphone: stereo buffers of uneven lengths become continuous mono
blocks of 20 ms with their RMS and peak. The smoke checks that the capture
start refuses without the permission and opens no device.
`scripts/check-mic-stream.mjs` compiles `native/src/macos/mic_stream.mm`
twice, optimized and with `-fsanitize=thread`. It checks that the producer
allocates nothing per block (a counting `operator new`; as a control, the
old per-block copy counts 150 for 150 blocks), drop-oldest with its count,
that a closed stream takes no block and reports no bad format, the order
around a device change, interleaved, 16- and 32-bit integer and six-channel
input (the integer path in chunks, without allocation), and 60 device
changes while producers and a reader run: the reader must get all 59
changes in order and end with an empty chain.
`smoke:native` also runs the capture end to end in a headless Godot with
`VUEGODOT_DESKTOP_TEST_MICROPHONE_FAKE=1` (tests only): the start option
`test_fake` puts a generated source on its own thread in place of the
device, through the same ring, wake-up and restart code; no device is
opened.

The script reads as an app does, on each `microphone_capture_ready`.
`node scripts/smoke-native.mjs --capture-only` runs only this part.

- `burst`: 600 ms of audio at once into a 100 ms queue that is not read:
  exactly the newest 5 blocks, 25 dropped and reported on the first block,
  one wake-up (exact counts: the source stops; a source at real-time pace
  made the counts depend on the machine's speed).
- `latewake`, then `steady`: a stopped session's late wake-up does not reach
  the app, and the next session wakes it after every read.
- `change`: 48 kHz float with 4 channels, then 16 kHz 16-bit interleaved
  stereo, then no device. The smoke gets the blocks (level checked for both),
  `device-changed`, the blocks, `device-lost`. Afterwards no listener and no
  App Nap activity is left.
- `restale`: a late change notification of the replaced device (same
  session) does not restart the new one.
- `lateformat`: an unreadable late buffer of the replaced device does not
  end the new one.
- `badformat`: unreadable buffers end the capture with
  `unsupported-format`.
- `stale`: a late change notification of a stopped session does not restart
  the next one.
- Asynchronous start (`test_open_delay_ms` 400: an engine slow to open).
  The start and stop calls return in under 50 ms. A stop during the open
  gives the answer `stopped`, no block, and no source left. A second start
  during a start gives one capture (one source, the second session). After
  every stop the state reports the stopped capture at once.

These guards were each removed and the smoke then failed: a synchronous
start; no check after the open; no check before or after the open together
with no stop of the previous start (then two sources ran); a state that
reports the device after a stop.

Each of these guards was removed once and the smoke then failed: the
session check of the wake-up, the wake-up's reset at a read, the engine
identity check of a change notification, and the stream identity check of a
bad-format report.

And it compiles
`native/src/macos/capture_image.mm` (`scripts/check-capture-image.mjs`) on
synthetic pictures: the output size, the brightness grid, the change measure
(0 for the same picture, a clear change for a moved window), JPEG and PNG
encoding, with their cost. No picture of the screen is taken; the status of
the Screen Recording permission is read without a prompt.

The read-only full-screen proof records the front app and whether the Dock's
window is on screen (it is not on a full-screen Space) before and after the
launch, every change until the demo is ready, and at each check; it checks
that the launch kept the full-screen Space, and after the start, the regular
policy, hide/show and the accessory policy that the pet is on that Space and
see-through (not opaque, background alpha < 0.01, no shadow, borderless,
`transparent_bg`, viewport border strip alpha < 0.01). After each step it
records the pet's Space over time (window number, window list, `isOnActiveSpace`,
the add-on's placement, the app's policy as other apps see it, the front app),
for 3 s after the switch back to the accessory policy. It finds the pet in the
window list by its window number. A full-screen app may draw its Space with
several full-width windows (Chrome does); the check adds up their height. `--launch-services activate|background`
starts the exported app (or the editor binary) through Launch Services as
the Dock (activate) or a login item (background) does; without it the harness
runs the executable itself.

`smoke:native` also checks that the add-on frameworks' `Info.plist` carries the
package version, and `export:macos` of the demo checks the same for both
bundled frameworks (`vuegodot_desktop` and `godot_js_runtime`); the SConstructs
rewrite the plist when the version changes, also in an incremental build.

`smoke:native` runs the Keychain round trip through the asynchronous calls
with `VUEGODOT_DESKTOP_TEST_KEYCHAIN_DELAY_MS=400`: the add-on holds each
request that long on its queue (standing in for an open prompt), and the
smoke checks that the call returned at once and that the main loop kept
running meanwhile. The variable is for tests only; it delays every Keychain
request of the process that has it set. With
`VUEGODOT_DESKTOP_TEST_KEYCHAIN_INTERACTION=<service>` the add-on answers each
request on that service without interaction as macOS does for an item whose
access list does not name the app (`errSecInteractionNotAllowed`), without
running it: the smoke checks that a request without a prompt reports
`interaction_required` and that one with the prompt allowed runs again.

## License

MIT
