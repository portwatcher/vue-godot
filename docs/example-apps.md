# Serious Example App Criteria

The SDK quality gate keeps two checked-in example apps that show Vue Godot
handling realistic product work, not only isolated component fixtures. These
criteria define what those apps must keep proving as the public surface changes.

## Design Scope

These are SDK reference examples, not branded product demos. Their visual style
can be simple and implementation-focused as long as they clearly exercise the
required Vue Godot capabilities, build reliably, and document what each workflow
proves.

## Native App Demo

The native app style demo should be checked in at `apps/native-app-demo` and
registered in the fixture app coverage. It must demonstrate:

- multi-screen routing with back/forward behavior
- form input, validation states, disabled or read-only states, and submission
- network loading, failure, retry, and reachability/offline states
- persistent storage under `user://` or the browser storage polyfills
- at least one camera or geolocation capability through the browser/device
  adapter layer
- permission query/request-denied flows and missing-plugin/export-error states
- safe area and keyboard-aware layout behavior on mobile-oriented screens
- a local build command and Godot smoke path documented in the app README

## Game UI Demo

The game UI demo should be checked in at `apps/game-ui-demo` and registered in
the fixture app coverage. It must demonstrate:

- a Godot scene with Vue-rendered HUD or menu UI
- controller, keyboard, and touch-oriented navigation paths
- animation or transition behavior that maps cleanly to Godot runtime behavior
- audio, video, and image assets loaded from the checked-in app
- pause, settings, and inventory or loadout workflows
- focus restoration when moving between overlays, menus, and gameplay UI
- a local build command and Godot smoke path documented in the app README

## Verification

Before changing the serious demo coverage:

- add both apps to the example list of the root README
- keep each app's package scripts compatible with the fixture app build contract
- include both apps in `test/fixture-apps.test.mjs`
- run `npm run check:serious-examples`, which is also part of `npm run check`
- run `npm run build --workspace=<app>` for each app
- run `npm run check`
- run the Godot smoke path for each app when Godot is available
- update package READMEs or compatibility docs if the demos expose new public
  API behavior

## Android Demo

`apps/android-demo` is the reference app of `@vue-godot/android`: a sign-in that
survives the end of the process, Keystore storage, live insets and the back gesture.
A `vgdemo://run/<screen>/<action>` link does what a button does, and
`npm run proof:android` uses that to check an exported APK. Its sign-in page is a
local test page. See the [Android guide](platforms/android.md#android-layer). Its Update
screen replaces the scripts of the app with a signed pack; see [In-app updates](in-app-updates.md).

## Desktop Companion Demo

`apps/desktop-companion-demo` is the reference app of `@vue-godot/desktop` and
its test bed. It has no service code and no network access. It demonstrates:

- an ordinary main window and a transparent, borderless, always-on-top
  companion window with an animated 3D character (a code-built skeleton)
- click passthrough outside the character (skeleton or world-bounds outline)
  plus `v-hit-area` Controls, drag, and a still click
- a text field in the companion window that takes the keyboard only while it
  is used, IME included, and hands the focus back
- a tray menu where every system change is visible and reversible (all Spaces,
  Dock icon, launch at login, push-to-talk hotkey) and a clean quit
- browser sign-in against a local test redirect, Keychain round trip,
  microphone permission, frame cap and idle mode
- `npm run smoke` (headless), `npm run proof:macos` (real windows) and
  `npm run export:macos` (exported, signed app)

## 3D Screen Demo

`apps/screen-3d-demo` is a room with two [screens in the 3D world](screen-3d.md): a
terminal of `@vue-godot/html` components and a curved television with a web page of
`@vue-godot/dom`. It demonstrates:

- a button, a text field, a list that scrolls and a select on each screen, and a
  dialog on the television, with one state for both screens and the lamp
- keys that belong to a screen while the player types, and to the game otherwise
- a free mouse, and the first person with a captured mouse
- `npm run smoke` (both screens with real input events, no window) and
  `npm run bench` (the time of a frame with 0, 1, 4 and 9 screens)

The smoke run of all demos has no add-on of `@vue-godot/css`: there the television
stays empty.

## Planets Demo

`apps/planets-demo` is the app in the picture at the top of the root README. It demonstrates:

- one component for Windows, macOS, Android and iOS: a phone gets one column, a window gets two,
  with a media query in a style sheet
- a 3D scene of Godot nodes in a Vue template, behind an interface of `@vue-godot/html`
- `v-model` on a slider, lists, computed values, and a dark and a light look
- a tour with real input events, which `npm run smoke:godot` checks, and which the script of the
  picture records on each system
