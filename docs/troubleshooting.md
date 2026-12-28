# Troubleshooting

Use this guide when a Vue Godot app builds but fails in the editor, works in
the editor but fails after export, or behaves differently from a browser Vue
app.

## First Checks

Run these from the app or repository you are debugging:

```bash
npm run build
npm run check:exports
```

For the monorepo, run:

```bash
npm run check
```

If a failure only appears in Godot, set `GODOT_BIN` and run the relevant smoke
script from the repository root:

```bash
GODOT_BIN=/path/to/godot npm run smoke:godot
GODOT_BIN=/path/to/godot npm run smoke:generated-godot
GODOT_BIN=/path/to/godot npm run smoke:editor-reload
GODOT_BIN="$(npm run -s setup:godot -- --print-bin)" npm run smoke:godot
```

`GODOT_BIN` can point to the executable or to a directory containing a
`godot*` executable, including macOS `.app/Contents/MacOS` layouts. The
`setup:godot` helper downloads a checksum-pinned official editor and prints the
executable path so the same editor can be reused across smoke commands. Project
JavaScript is provided by the separately installed godot-js-runtime add-on under
`addons/godot_js_runtime`.

## Godot Console Logs

There is no browser developer console in the Godot runtime. Read logs from:

- the Godot editor Output panel when playing from the editor
- the terminal that launched Godot
- headless smoke command output
- exported app logs for the target platform

`console.log`, `console.warn`, and `console.error` from Vue code and the
packages appear in those Godot/host logs. Prefix app-level logs with a stable
tag so they are easy to separate from Godot engine output:

```ts
console.log('[my-app] loaded settings screen')
console.warn('[my-app] location adapter unavailable')
```

Renderer and package warnings are intentionally actionable. Search for prefixes
such as `[vue-godot]`, `[vue-godot/html]`, and export setting warnings before
chasing lower-level Godot errors.

## Source Maps

Generated Vite templates build a CommonJS `dist/app.js` bundle with `godot`
external and `minify: false`. Vite build source maps are not enabled by default.
For local debugging, add `sourcemap: true` to the existing `build` object in
`vue/vite.config.ts`:

```ts
export default defineConfig({
  build: {
    // Keep the existing lib, rollupOptions, target, and minify settings.
    sourcemap: true,
  },
})
```

In generated Vite apps, TypeScript is type-checked by Vite/Vue tooling and the
template `tsconfig.json` uses `noEmit`, so TypeScript `sourceMap` options do
not control the shipped bundle. Enable Vite build source maps when you need
bundle-to-source mapping.

Keep source maps out of production exports if exposing source code or path
layout is not acceptable for your app. If the runtime still reports bundle line
numbers, inspect `dist/app.js` and `dist/app.js.map` together.

## Runtime Warnings

Common warning families:

| Prefix or source                          | Meaning                                                                             | Action                                                                                                    |
| ----------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `[vue-godot]` unsupported node class      | Vue tried to instantiate a Godot class that `ClassDB` could not create.             | Check the tag name, Godot version, generated typings, and whether the class exists in the target runtime. |
| `[vue-godot]` prop warning                | Godot rejected a prop read/write or a removed prop could not be reset.              | Verify the Godot property name, value type, and whether the target node supports the property.            |
| `[vue-godot]` signal warning              | A Vue event prop could not connect to a Godot signal.                               | Check the signal name and whether the target node exposes that signal in the current Godot version.       |
| `[vue-godot/html]` unsupported style prop | The HTML package ignored a CSS property outside the documented Godot-backed subset. | Replace it with a supported style prop or a Godot-native layout/component pattern.                        |
| Export setting warning                    | The generated export checker detected API usage without matching platform setup.    | Update `export_presets.cfg`, plist keys, entitlements, or adapter/plugin configuration before release.    |
| Device capability error                   | An adapter-backed API is unsupported, denied, missing a plugin, or misconfigured.   | Check `getStatus()`, permissions, plugin loading, and platform export settings.                           |

Warnings are not noise during migration. They usually identify the exact place
where a browser assumption or Godot binding mismatch needs a decision.

## Common JavaScript Runtime Failure Modes

### Godot Tries To Import Vue Source

Symptoms include missing-module errors for files under `vue/`, `vite.config.ts`,
or generated type files.

Expected setup:

- `vue/`, `gen/`, and `typings/` include `.gdignore` markers where generated by
  the CLI.
- Godot loads `dist/app.js`, not TypeScript or Vue source files.
- Vite chunks are emitted under stable `dist/chunks/*.js` paths.

Run `npm run build`, confirm `dist/app.js` exists, and restore missing
`.gdignore` files if a hand-edited project lost them.

### `ReferenceError: exports is not defined` From `app.js`

godot-js-runtime evaluated a CommonJS bundle as an ES module: a `.js` file counts as
CommonJS only when it starts with `/*! godot-js-runtime:format=commonjs */`
(or `/*! godotjs:format=commonjs */`, written before the rename). Vite 7 and
later drop `build.rollupOptions.output.banner` comments from library builds,
so configs that set only `banner: commonJsBundleBanner` lose the marker after
a Vite upgrade. Add the plugin, which writes the banner after all other
transforms (`vue-godot doctor` reports a config without it):

```ts
import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'

export default defineConfig({
  plugins: [commonJsBundleFormat(), vue(/* ... */)],
  // ...
})
```

The plugin needs `@vue-godot/runtime-tscn` 0.0.3 or later.

### Godot Cannot Load A Chunk

Generated configs keep secondary chunk names stable with:

```ts
chunkFileNames: 'chunks/[name].js'
```

If an exported app cannot load a chunk, confirm `dist/chunks/*.js` is included
in exported resources and that `npm run build` ran before the export.

### `This is the development build of the app`

`npm run dev` was the last command that wrote `dist/app.js`. An exported app cannot
run that script: run `npm run build`, then export. While you develop, start the app
from the project folder. See [hot update](./hot-update.md).

### `Cannot find module "godot"` Outside Godot

The `godot` module is provided by godot-js-runtime and is externalized by the
Vite config. Do not execute `dist/app.js` directly with Node. Use unit tests for
package code and run the app through official Godot with the addon installed.

### HTML Tags Do Not Resolve As Components

Godot is not a browser, so generated HTML-mode Vite configs must set:

```ts
isNativeTag: () => false
```

For `@vue-godot/html` apps, `isCustomElement` must also exclude HTML component
names from the uppercase custom-element rule. If lowercase or PascalCase HTML
components render incorrectly, compare your config with
`apps/html-demo/vue/vite.config.ts` and ensure `htmlPlugin` is registered in
`main.ts`.

### My Own Component Renders As An Empty Node (`Cannot get class 'SignInView'`)

The generated Vite config treats every capitalized tag as a Godot class, before
Vue looks for a component. A PascalCase tag for one of your own single-file
components (`<SignInView>`) therefore reaches `ClassDB`: Godot prints
`Cannot get class 'SignInView'`, the renderer warns
`Unsupported Godot node class "SignInView"` and inserts an empty `Node`. Use
kebab-case for your own components in templates (`<sign-in-view></sign-in-view>`)
or `<component :is="SignInView"></component>`; see
[naming your own components](runtime.md#naming-your-own-components).

### Volar Or TypeScript Does Not Know Godot Tags

Install godot-js-runtime by extracting its release ZIP at the project root, then
generate declarations from the selected stock-Godot API:

```bash
npm run gen:types
```

Regenerate after Godot or runtime upgrades. For HTML-mode apps, ensure
`vueCompilerOptions.plugins` includes `@vue-godot/html/volar-plugin`.

### A Method Of A GDExtension Class Is `undefined`

godot-js-runtime reflects classes of other GDExtensions (and engine API newer than
the pinned 4.8) at run time. If `character.configure` is `undefined`:

- Update godot-js-runtime: releases before run-time reflection only reached such
  members through `obj.call('configure', ...)`.
- Check that the GDExtension is in `.godot/extension_list.cfg` (open the
  project once in the editor, or run `godot --headless --import`).
- A GDExtension added while the editor runs is exported from `godot` after the
  JavaScript runtime restarts (reload the scene or restart the editor).
- For editor types, run `vue-godot gen-types --godot <Godot executable>`
  (or set `GODOT_BIN`); the packaged declarations do not know project
  GDExtensions.

### "godot-js-runtime did not start: the project also contains addons/godotjs"

`addons/godotjs` is godot-js-runtime under its earlier name GodotJS (0.0.x).
Godot loads every add-on in the project, so both would register the JavaScript
script language; godot-js-runtime does not start while the old folder exists.
Run `npx vue-godot integrate --migrate-runtime` (it migrates the settings and
deletes `addons/godotjs`), then restart Godot. See
[From GodotJS 0.0.x](../packages/godot-js-runtime/README.md#from-godotjs-00x).

### `StreamPeerTCP.Status` Is `undefined`, Or Godot Crashes On A Singleton

GodotJS 0.0.2 has two defects. They are fixed on `develop`; no further
release is published under the name GodotJS, and the first release under
the new name godot-js-runtime contains the fix:

- On Godot 4.5 and later, class enums that Godot moved to a new base class
  are `undefined` (`StreamPeerTCP.Status`, the `EditorFileDialog` enums).
- Reading a member that a singleton does not have, as the first lookup on
  that singleton, can crash Godot (signal 11).

Until that release, use a build from `develop`. On 0.0.2, read such values
from ClassDB:
`ClassDB.class_get_integer_constant('StreamPeerTCP', 'STATUS_CONNECTED')`
(`2`).

### `TypeError: Godot property ... expected BaseMaterial3D,ShaderMaterial`

GodotJS 0.0.1 refused every value for properties whose Godot type is an
inspector class list (`GeometryInstance3D.material_override`,
`ParticleProcessMaterial.orbit_velocity_curve`, `Sky.sky_material`, ...) and
Godot arrays for typed-array properties (`Font.fallbacks`). Later releases
check such properties against the setter's class (`Material`). On 0.0.1, call
the setter method instead: `mesh.set_material_override(material)`.

### `TypeError: ... requires a Godot Object receiver`

A Godot object was wrapped in a Proxy. godot-js-runtime marks its wrappers raw for
Vue, so `ref()` and `reactive()` keep them unchanged; a Proxy from another
library (or from an older GodotJS release) still breaks native calls. Pass
the raw object (`toRaw(value)`) or upgrade godot-js-runtime.

### Browser APIs Are Missing

Call `installBrowserAPIs()` before creating routers, stores, or components that
read browser-like globals:

```ts
import { installBrowserAPIs } from '@vue-godot/browser'

installBrowserAPIs()
```

Plugin-backed globals such as `navigator.geolocation`,
`navigator.mediaDevices`, and `Notification` appear only when matching
`@vue-godot/device` adapters are registered before installation. Use
[compatibility.md](./compatibility.md) to check whether an API is supported,
partial, plugin-backed, or skipped.

### Permissions Work In Editor But Fail After Export

Editor checks do not prove mobile or sandboxed desktop permissions are correct.
Run `npm run check:exports`, then test the exported app on the target platform.
Adapters should distinguish `permission-denied`, `missing-plugin`,
`export-misconfiguration`, and `unsupported-platform` so app UI can show the
right fallback.

### CSS Is Ignored

`@vue-godot/html` supports a documented Godot-backed style subset as inline
objects, CSS declaration strings, arrays, structured theme defaults, and
explicit `createHtmlStyleSheet()` registration or global CSS imports through
`@vue-godot/html/vite`. Unsupported inline style props warn once per
component/property pair; unsupported stylesheet selectors, at-rules, media
features, variables, and properties warn with `[vue-godot/html/css]` during
Vite builds and runtime style resolution. Check
[packages/html/README.md](../packages/html/README.md) for the supported style
and media-query subset before copying browser CSS into a Godot UI. Run
`npx vue-godot doctor --migration` to get a source-level report of unsupported
selectors, properties, at-rules, and DOM assumptions.

### Camera, Microphone, Geolocation, Notifications, Or Share Fail

These capabilities are platform- and plugin-dependent. First check whether the
adapter is registered and what `getStatus()` returns. Then check the relevant
platform guide:

- [Android](./platforms/android.md)
- [iOS and Apple platforms](./platforms/ios.md)
- [Desktop](./platforms/desktop.md)

The browser package does not fake these APIs without a real backend.

### Godot 4.8 Crashes After The First Headless Import

On Godot 4.8 an editor run (`--headless --import`, or opening the project)
can crash with signal 11 when it quits after the first import that discovers
a GDExtension (godot-js-runtime, `vuegodot_desktop`, other add-ons); macOS then shows a
crash report. The second import is clean. To avoid it, list the extensions in
`.godot/extension_list.cfg` before the first import, one `res://…gdextension`
path per line (`apps/desktop-companion-demo/scripts/prepare-addons.mjs` does).

### The Editor Crashes While It Imports Files (godot-js-runtime 0.4.0 And Older)

`malloc` reports a pointer that was not allocated or a damaged free block, on a
`WorkerThread`, during an import of many files. Godot (4.8, and its `master` in
December 2026) keeps a list of the objects that a reloadable GDExtension
touched, and changes it on all import threads without a lock. Versions up to
0.4.0 are marked as reloadable. Set this line in
`addons/godot_js_runtime/godot_js_runtime.gdextension`, or update the add-on:

```ini
reloadable = false
```

The same applies to every other GDExtension that registers a resource saver or
works with resources on import threads.

### "Extension Class … Appears To Be Already Registered"

Godot found a second `.gdextension` for the same library, usually inside a
`node_modules/` folder in the project. Keep the add-on only under `addons/`,
keep `node_modules/.gdignore` (`vue-godot doctor` checks it), and remove the
extra path from `.godot/extension_list.cfg`. Vue Godot packages on npm carry no
`.gdextension` and no Godot `.uid` files (a repository test checks the
tarballs).

### Desktop Components Render As Plain Nodes

`<DesktopWindow>` or `<TrayIcon>` appearing as empty Godot `Node`s means the
Vite config treats them as Godot classes. Keep `DESKTOP_COMPONENT_TAGS` from
`@vue-godot/desktop/tags` out of `isCustomElement` (`vue-godot doctor` reports
this) and register `desktopPlugin` from `@vue-godot/desktop/vue`.

### A Background Desktop App Runs At 1–2 fps (macOS)

First look for a slow synchronous call on the main thread: sample the running
app (`sample <pid> 3`) and read the main thread's stack. The exported desktop
demo ran at 1 fps, also headless, because it read the launch-at-login status
every 200 ms and each `SMAppService` status request took 100–300 ms (the
system daemon checks the app's code); JavaScript jobs then also hit the runtime's
execution limit (`InternalError: interrupted`, see below). The add-on now caches
that status and refreshes it on a background queue (30 fps, 0.3–0.7 ms per
status read), so `getLaunchAtLoginStatus()` is cheap; apply the same rule to
your own native calls.

App Nap can also throttle exported apps that are not in front.
`createPowerPolicy()` from `@vue-godot/desktop` opts out while a window is
visible. Godot also draws nothing to windows that are completely covered, so
the frame rate drops while no window of the app is visible.

### A Desktop Window Does Not Show Over A Full-Screen App (macOS)

Check the window's options and the app's policy: `allSpaces`, a `focus` of
`'on-demand'` or `'never'`, and `vue_godot_desktop/macos/nonactivating_windows`
not set to `false`. Accessory mode is the known way for a window to float over
another app's full-screen Space. A window that Godot made while the app had
the regular policy (after a hide and show, for example) lands on a desktop
Space, because macOS decides when a window is first ordered in. `DesktopWindow`
therefore switches a regular, inactive app to the accessory policy for a
moment before Godot makes such a window (unless
`vue_godot_desktop/macos/full_screen_accessory_switch=false`); if the window
still lands off the active Space, the add-on retries and, last, lets Godot make
a new native window under that policy. `nativeDesktop.getWindowSpacePlacement(handle)`
says how far it got; a `DesktopWindow` logs one warning
(`kept the all-Spaces window ... off the active Space`) when it failed. Show
the window while the app has the accessory policy where you can. If the
user is moved to a desktop Space at launch, see "The App Moves The User Off A
Full-Screen Space At Launch". The read-only proof checks it with any app in
full screen on the visible Space and sends no input:
`npm run proof:macos --workspace=desktop-companion-demo -- --fullscreen-space`.

### The App Moves The User Off A Full-Screen Space At Launch (macOS)

The app was activated: macOS shows the Space of its ordinary windows. Set
`vue_godot_desktop/macos/launch_in_background=true` (and
`activation_policy="accessory"` with `LSUIElement` for a companion), and do
not call `activateApp()` or `setAccessoryMode(false)` from start code.
`nativeDesktop.launchInfo()` tells what happened: `becameActiveAtLaunch`,
`yieldedAtLaunch`, and `unbundledActivationSkipped` (Godot's activation for an
app started without Launch Services, for example from a terminal, which the
add-on skips during the launch).

### A Transparent Window Gets A Title Bar Or A Shadow After Hide And Show (macOS)

Godot makes a new native window at each show of a window other than the main
one, from the flags it read back from the old one, and it reads "borderless"
as `styleMask == NSWindowStyleMaskBorderless`. Code that changes the reported
style mask of a Godot window (for example to add
`NSWindowStyleMaskNonactivatingPanel`) makes the next show create a titled
window; a transparent titled window gets a shadow and a background alpha of
0.004. `@vue-godot/desktop` leaves the style mask alone;
`nativeDesktop.getWindowAppearance(handle)` shows the native flags.

### `JavaScript Promise job drain failed: InternalError: interrupted`

godot-js-runtime stops JavaScript that runs longer than
`godot_js_runtime/runtime/execution_timeout_milliseconds` (5000 ms by default
in a project). The time counts from the start of one run (a callback, or all
Promise jobs that run after it together) and includes the time spent inside native
calls. A synchronous native call that waits, for a system prompt, a daemon or
the network, ends the run with this error, and an `await` that was running in
it does not continue: a sign-in restore, for example, never finishes.

Make such calls asynchronous: the native side works on another thread and
answers with a signal. `@vue-godot/desktop` does this for the Keychain (a
Keychain "allow access" prompt can stay open for as long as the user leaves
it) and for the launch-at-login status. Raising the setting only moves the
limit.

## Reproducible Bug Reports

When filing or debugging a failure, capture:

- `git rev-parse --short HEAD`
- Node and npm versions
- official Godot version and godot-js-runtime manifest version/commit
- target platform and export preset
- the exact command that failed
- full Godot console or headless smoke output
- whether `npm run build`, `npm run check:exports`, and `npm run check` pass
- adapter `getStatus()` output for plugin-backed capabilities

Small repro projects should include `project.godot`, `vue/`, `package.json`,
`export_presets.cfg` if export behavior matters, and enough `dist/` output to
show the failure path.
