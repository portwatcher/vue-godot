# @vue-godot/desktop

Desktop layer for Vue Godot apps: OS windows from Vue (transparent, borderless,
always on top, sized in points, remembered position, drag, real hide), click
passthrough outside irregular content, tray menus, browser sign-in through a
loopback redirect, and the first-party native add-on `vuegodot_desktop`
(macOS: all Spaces, accessory mode, non-activating windows, keyboard focus
hand-back, launch at login, global hotkeys, Keychain, microphone permission).

macOS is complete. Windows and Linux use what stock Godot provides and report
the rest as a typed `unsupported-platform` status (see the
[platform table](../../docs/platforms/desktop.md#capabilities-per-platform)).

## Installation

```bash
npm install @vue-godot/desktop @vue-godot/browser @vue-godot/device
npx vue-godot integrate --desktop   # Vite tags, main.ts, project settings
```

The macOS features need the native add-on in `addons/vuegodot_desktop/`
(build it with `npm run build:native --workspace=packages/desktop` in this
repository, or take it from a `desktop-native-v*` release once one is
published). Without it these features report `missing-plugin`; everything
else works.

The npm package carries **no** `.gdextension` file: in a stand-alone app
`node_modules/` sits inside the Godot project, and a second descriptor there
would make Godot load the native library twice ("Attempt to register extension
class 'VueGodotDesktop', which appears to be already registered"). The add-on
exists only in `addons/vuegodot_desktop/`. Keep `node_modules/.gdignore`
(`vue-godot integrate` writes it, `vue-godot doctor` warns when it is missing)
so that Godot does not scan JavaScript packages at all.

Project settings (`integrate --desktop` writes the first two):

| Setting | Value | Why |
| --- | --- | --- |
| `display/window/per_pixel_transparency/allowed` | `true` | Transparent windows |
| `display/window/subwindows/embed_subwindows` | `false` | `<DesktopWindow>` and `openDesktopWindow()` open real OS windows |
| `vue_godot_desktop/macos/launch_in_background` | `false` | `true`: hand the activation back to the app in front at launch |
| `vue_godot_desktop/macos/activation_policy` | `"regular"` | `"accessory"`: no Dock icon from the start |
| `vue_godot_desktop/macos/nonactivating_windows` | `true` | `false`: no non-public AppKit call; required for Mac App Store builds (see below) |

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
| `installDesktop(options?)` | function | Registers every desktop feature with `@vue-godot/device` (`isSupported('tray')`…), the Keychain as the `secure-storage` adapter (`secureStorageService`, `secureStorageTimeoutMs`) and the microphone permission adapter; ends a background launch. Idempotent. |
| `getDesktopFeatureStatus(feature)` / `getDesktopFeatureStatuses()` | function | `DeviceCapabilityStatus` per feature: `supported`, `unsupported-platform`, `missing-plugin`, `export-misconfiguration`. |
| `openDesktopWindow(options)` / `getMainDesktopWindow(options)` / `attachDesktopWindow(node, options)` | function | `DesktopWindow` controller: `show({ activate })`, `hide()`, `getFrame()`/`setFrame()` in points, `setFlags()`, `startDrag()`, `keyboard`, `onVisibilityChange()`, `handle`, `dispose()`. |
| `<DesktopWindow>` | component | Props: `main`, `v-model:visible`, `title`, `size`, `position`, `margin`, `transparent`, `borderless`, `always-on-top`, `resizable`, `focus`, `all-spaces`, `content-scale`, `remember`, `pause-when-hidden`, `drag`, `drag-threshold`, `hit-shapes`, `hit-region-hz`, `when-empty`. Events: `close-request`, `click`, `keyboard-change`, `ready`. |
| `enableWindowDrag(window, options)` | function | Press and drag on non-interactive areas; a still press is a click. |
| `createHitRegion(window, options)` / `useHitRegion()` / `v-hit-area` | function, composable, directive | Click passthrough outside the union of hit shapes. |
| `createTrayIcon(options)` / `useTrayIcon()` / `<TrayIcon>` + `<TrayMenuItem>`, `<TrayMenuCheckbox>`, `<TrayMenuSeparator>`, `<TraySubmenu>` | function, composable, components | Status-bar icon with a native menu (items, check items, submenus, separators, accelerators); rebuilt only when the menu changed, never while it is open. |
| `createPowerPolicy(options)` / `usePowerPolicy()` | function, composable | Frame cap while visible, idle frame rate and no rendering while every window is hidden, App Nap opt-out while active (macOS). |
| `startLoopbackRedirectReceiver(options)` | function | RFC 8252 loopback receiver on `127.0.0.1` with a system-chosen port. |
| `runLoopbackAuthorization(options)` | function | PKCE + state + receiver + system browser + state check + app to the front. |
| `createPkcePair()`, `createPkceChallenge()`, `createOAuthState()` | function | RFC 7636 S256 helpers on `@vue-godot/browser` crypto. |
| `setAccessoryMode()`, `isAccessoryMode()`, `activateApp()`, `yieldAppFocus()`, `onAppActivationChange()` | function | App-level focus and Dock icon (macOS add-on). |
| `getLaunchAtLoginStatus()`, `setLaunchAtLogin()`, `onLaunchAtLoginStatusChange()` | function | macOS `SMAppService` (exported, signed app; the status is cached, see below); Linux XDG autostart; Windows unsupported. |
| `registerGlobalHotkey(accelerator, { onPress, onRelease })` / `useGlobalHotkey()` | function, composable | System-wide hotkey with press and release (push-to-talk), no extra macOS permission; needs Cmd or Ctrl. |
| `getMicrophonePermission()`, `requestMicrophonePermission()` | function | `AVCaptureDevice` status and request; also through `navigator.permissions` / `queryPermission({ name: 'microphone' })`. |
| `createKeychainSecureStorageAdapter(service, { timeoutMs })` | function | The asynchronous `SecureStorageAdapter` that `installDesktop()` registers: the Keychain call runs off the main thread, so a Keychain prompt never blocks the app (see [Secure storage](#secure-storage-keychain)). |
| `SecureStorageError`, `isSecureStorageError()`, `keychainFailureReason(status)`, `DEFAULT_KEYCHAIN_TIMEOUT_MS` | class, function, constant | A failed Keychain request: `reason` (`denied`, `cancelled`, `interaction-not-allowed`, `timeout`, `failed`), `operation` (`read`, `write`, `delete`) and the macOS `status`. |
| `getDeviceName()` / `getDeviceNameInfo()` | function | Human-readable name of this computer (for example to label a sign-in session): macOS computer name (add-on), Windows `COMPUTERNAME`, Linux `/etc/hostname` or `HOSTNAME`; otherwise `DeviceCapabilityError` (`missing-plugin` / `unsupported-platform`). `getDesktopFeatureStatus('device-name')` reports it. |
| `nativeDesktop` | object | Typed access to the add-on (used by everything above). It calls the direct members of the `VueGodotDesktop` singleton that godot-js-runtime 0.1.0+ exports from `godot`; with GodotJS 0.0.1 (the runtime's earlier name) the add-on counts as missing and one warning names the required version. |
| `DESKTOP_COMPONENT_TAGS` (`@vue-godot/desktop/tags`) | constant | Lower-case component tags for Vite configs, loadable in Node. |

## Windows in points

Sizes and positions are points relative to the usable area of a screen (no
menu bar, Dock or task bar). The package converts them to Godot's window
coordinates: on macOS every coordinate is points × the largest screen scale;
on Windows and X11 each screen has its own factor (DPI / 96), on Wayland the
screen scale. With `contentScale: 'points'` (default) the window's
`content_scale_factor` follows the screen, so Controls are laid out in points
too. `remember` stores the screen and frame in
`user://vue-godot-desktop/windows.json` and restores them on the same screen,
on the same monitor at another index, or clamped on the primary screen.

## Hiding, Spaces and full-screen apps (macOS)

- `hide()` really hides: the main window with `orderOut:` through the add-on
  (Godot cannot hide a borderless main window), other windows with `Window.hide()`.
- `allSpaces` sets `CanJoinAllSpaces | FullScreenAuxiliary | Stationary |
  IgnoresCycle` and applies it again after Godot changes the window.
- Over another app's full-screen Space: macOS lets a window of a regular app
  (one with a Dock icon) float there only when it is a non-activating panel.
  Godot creates every window as an `NSWindow` subclass, never an `NSPanel`, so
  for a window with `focus: 'on-demand'` or `'never'` the add-on makes it
  report the non-activating panel style (`NSWindowStyleMaskNonactivatingPanel`
  from `-styleMask`, for that window only) in addition to keeping clicks from
  activating the app. An accessory-mode app's windows may float there anyway.
  A `focus: 'normal'` window with `allSpaces` in a regular app stays off other
  apps' full-screen Spaces. The read-only proof `--fullscreen-space` (see
  Tests) checks this on a real full-screen Space.
- The add-on orders an all-Spaces window in again whenever that decides where
  it shows: when it joins all Spaces (after the non-activating style is set),
  after an activation-policy change, after `activateApp()` ends a background
  launch, and after every Space change in which it did not come along (the user
  switched Spaces, or macOS switched because an app was activated or handed
  the activation back). Godot orders a window that takes no focus relative to
  the main window, which puts it on the main window's Space first.
- `nativeDesktop.isWindowOnActiveSpace(handle)` reports
  `NSWindow.isOnActiveSpace`.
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
  launch from doing that (the add-on hands the launch activation back at once).

## Keyboard input in a window that must not take the focus

`focus: 'on-demand'` gives the window `WINDOW_FLAG_NO_FOCUS` and makes it
non-activating (the add-on calls `-[NSWindow _setPreventsActivation:]`, which
is what `NSPanel`'s non-activating style does). A click on it does not
activate the app, a drag does not either. When a `LineEdit`, `TextEdit` or a
Control with the meta `vue_godot_keyboard_input = true` gets the GUI focus
(the user clicked it), the window becomes key and the app active (input
methods need an active app); the `LineEdit` enters editing. Return submits
and releases the field, Escape or a click elsewhere in the window dismisses
it; then the window gives up the keyboard and the app that was in front gets
the focus back. If the user clicks into another app meanwhile, that app keeps
the focus. `win.keyboard.begin()` / `end({ restoreFocus })` do the same by
hand.

### Non-activating windows use a non-public AppKit call

To keep a click on the window from activating the app, the add-on calls
`-[NSWindow _setPreventsActivation:]`. This is **not public API**: it is what
`NSPanel`'s non-activating style uses internally, and Godot's windows are not
panels. For the same windows it also adds a `-styleMask` override to the
window's class that reports `NSWindowStyleMaskNonactivatingPanel` for those
windows only (public API, used outside `NSPanel`; the class of the window
object is not changed, because AppKit observes windows with KVO). The add-on calls it only when `NSWindow` responds to the selector, and
only while `vue_godot_desktop/macos/nonactivating_windows` is `true` (the
default). `getDesktopFeatureStatus('nonactivating-window')` reports whether it
is in effect.

When the setting is `false`, or a macOS version no longer has the method, a
regular app's window no longer floats over another app's full-screen Space,
and a click or a drag on a `focus: 'never'` / `'on-demand'` window activates the app:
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
changed. With no shape on screen `whenEmpty: 'pass-all'` sets
`WINDOW_FLAG_MOUSE_PASSTHROUGH`. On macOS Godot applies passthrough once per
frame, so the frame cap decides how fast the edge follows the cursor.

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

## Tray menus

```ts
const tray = createTrayIcon({
  icon: 'res://tray.svg',
  tooltip: 'My app',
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

On macOS a click on the icon opens the menu (`onClick` is not called when a
menu is set); on Windows the right button opens it and the other buttons call
`onClick`. Linux has no status indicator in Godot: `createTrayIcon` throws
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

A failed request rejects with `SecureStorageError`:

| `reason` | When |
|---|---|
| `denied` | The user chose Deny in the prompt (`errSecAuthFailed`, -25293). |
| `cancelled` | The user cancelled a Keychain dialog, for example the unlock dialog (`errSecUserCanceled`, -128). |
| `interaction-not-allowed` | macOS had to ask but could not show a prompt, for example while the screen is locked (`errSecInteractionNotAllowed`, -25308). |
| `timeout` | No answer within `timeoutMs` (`installDesktop({ secureStorageTimeoutMs })`, default 60 000; 0 waits without limit). The Keychain call itself cannot be stopped: it still finishes, and a write may still be stored. |
| `failed` | Any other status: `status` holds the `OSStatus`, the message says what macOS reports. |

A missing add-on or an editor process rejects with the usual
`DeviceCapabilityError` for `secure-storage`. The status-to-reason mapping
follows Apple's documented codes; the prompt itself was not clicked in a test.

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
- App Nap can throttle a background app; `createPowerPolicy` opts out while
  a window is visible and allows it again while idle. (A 1 fps exported demo
  turned out to be the launch-at-login status polling, see above.)
- No focus at launch: `vue_godot_desktop/macos/launch_in_background=true`.
  Godot activates the app when its main window first shows; the add-on gives
  the activation back to the app in front immediately (the proof checks that
  the front app is unchanged after launch). The app's policy is
  "prohibited" until the launch finishes; `isAccessoryMode()` meanwhile
  reports the configured policy, and switching to the policy the app already
  has succeeds.

## Requirements

- Godot 4.4+ (tested with official 4.8-stable), godot-js-runtime 0.1.0+ (it
  exports GDExtension singletons from `godot`), `@vue/runtime-core` 3.3+.
- macOS 12+ for the add-on (launch at login: 13+). The add-on is built from
  `native/` with the same godot-cpp commit as godot-js-runtime.

## Tests

```bash
npm test --workspace=packages/desktop          # unit tests with a fake engine
npm run build:native --workspace=packages/desktop
npm run smoke:native --workspace=packages/desktop   # stock Godot, headless
npm run smoke --workspace=desktop-companion-demo     # godot-js-runtime + add-on + Vue app, headless
npm run proof:macos --workspace=desktop-companion-demo   # real windows (moves the mouse)
npm run proof:macos --workspace=desktop-companion-demo -- --fullscreen-space   # read-only, another app in full screen
npm run export:macos --workspace=desktop-companion-demo  # exported, thinned, signed app
```

CI: `desktop-native.yml` builds the add-on and runs `smoke:native` (stock
Godot, no JavaScript runtime); `desktop-demo-smoke.yml` builds the JavaScript
runtime and the add-on from the tree and runs the demo's headless smoke, so a
runtime change that breaks the desktop layer fails there. The demo smoke fails
on any JavaScript error in the Godot log, also one thrown inside a Godot
callback or an interrupted Promise job. `VGD_SMOKE_SKIP_KEYCHAIN=1` skips the
Keychain round trip on runners without an unlocked login keychain.

`smoke:native` also compiles `native/src/macos/panel_style.mm` with a small
AppKit program and checks the non-activating panel style on windows that are
never ordered in (`scripts/check-panel-style.mjs`).

`smoke:native` runs the Keychain round trip through the asynchronous calls
with `VUEGODOT_DESKTOP_TEST_KEYCHAIN_DELAY_MS=400`: the add-on holds each
request that long on its queue (standing in for an open prompt), and the
smoke checks that the call returned at once and that the main loop kept
running meanwhile. The variable is for tests only; it delays every Keychain
request of the process that has it set.

## License

MIT
