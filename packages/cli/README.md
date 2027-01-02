# @vue-godot/cli

CLI tool for vue-godot projects — scaffolds new projects, integrates Vue into existing Godot projects, generates type declarations, and audits local setup.

See the repository [compatibility checklist](../../docs/compatibility.md) for current template, runtime, browser API, and component support status.

## Installation

```bash
npm install -D @vue-godot/cli
```

Or run directly with `npx`:

```bash
npx vue-godot <command> [options]
```

The unscoped [`vue-godot`](../vue-godot/README.md) npm package is a thin
`npx` alias for this package. Use `@vue-godot/cli` directly when importing CLI
helpers from scripts.

## Exported Modules

| Module               | Description                                      |
| -------------------- | ------------------------------------------------ |
| `@vue-godot/cli`     | Importable helpers such as `runDoctor()`         |
| `@vue-godot/cli/cli` | Executable CLI entry used by the `vue-godot` bin |

## Commands

### `create`

Create a new Godot project with vue-godot set up and ready to go.

```bash
vue-godot create [profile] [name] [options]
```

| Argument  | Description                                           |
| --------- | ----------------------------------------------------- |
| `profile` | Optional profile: `app` or `game-ui`                  |
| `name`    | Project name (used as dir name). Prompted if omitted. |

| Option         | Description                                                    |
| -------------- | -------------------------------------------------------------- |
| `-f`           | Force overwrite if directory already exists                    |
| `--profile`    | Project profile: `app` or `game-ui`                            |
| `--html`       | Enable `@vue-godot/html` — HTML-like components on Godot nodes |
| `--device`     | Add `@vue-godot/device` for native/device adapter APIs         |
| `--router`     | Add a Vue Router starter module and route screens              |
| `--storage`    | Add a Web Storage helper module                                |
| `--network`    | Add a network reachability helper module                       |
| `--device-api` | Add a native/device adapter status helper module               |

When `--html` is set, the scaffolded project includes:

- `@vue-godot/html` as a dependency
- `@vue-godot/browser` as a dependency and `installBrowserAPIs()` in `main.ts`
- `@vue-godot/device` as a dependency for adapter-backed browser/device APIs
- Vite compiler config with `isNativeTag: () => false` so lowercase HTML tags like `<div>`, `<img>`, and `<a>` resolve as components
- Vite CSS collection through `@vue-godot/html/vite` plus an imported `vue/src/app.css` starter stylesheet
- `htmlPlugin` registered in `main.ts` for global component availability
- an HTML-like starter `App.vue`
- `_exit_tree()` cleanup that calls `app.unmount()` for editor reload safety
- Volar plugin in `tsconfig.json` (`vueCompilerOptions.plugins`) so the IDE resolves lowercase tags as `@vue-godot/html` components with full type-checking and hover info
- Vite output with stable secondary chunk paths under `dist/chunks/` so Godot editor reloads do not chase content-hash filenames

When `--device` is set without `--html`, the scaffolded project includes
`@vue-godot/device` for direct native/device adapter APIs, but it does not add
browser globals or HTML components.

Profiles are shortcuts for common starter shapes:

- `vue-godot create app my-app` creates an app-oriented HTML starter with
  browser APIs and `@vue-godot/device` included for native adapter registration.
- `vue-godot create game-ui my-game-ui` creates a game UI starter with
  HTML-like HUD controls. Add `--device-api` when the starter should include
  direct native/device adapter helper code.

Starter feature flags imply HTML/browser scaffold mode and can be combined with
profiles:

- `--router` adds `vue-router`, `vue/src/app/router.ts`, route screens, and
  `app.use(router)` in `main.ts`.
- `--storage` adds a typed Web Storage helper module backed by the installed
  browser polyfills.
- `--network` adds a network reachability helper using
  `checkNetworkReachability()`.
- `--device-api` adds a native adapter status helper using
  `@vue-godot/device` capability detection.

**Example:**

```bash
npx vue-godot create my-game --html
npx vue-godot create app my-native-app
npx vue-godot create game-ui my-hud
npx vue-godot create app my-routed-app --router --storage --network --device-api
cd my-game
npm run dev
```

`create` runs the initial `npm install`, generates declarations, and builds the
first bundle. Install godot-js-runtime separately by extracting its universal release
ZIP at the project root. Keep `npm run dev` running while editing `vue/src`: the running
app follows each save. See [`dev`](#dev).

The generated `project.godot` sets `application/run/low_processor_mode=true`:
Godot then draws only when something changed. See
[Draw Only What Changed](../../docs/performance.md#draw-only-what-changed) for
the few apps that should turn it off.

`input_devices/buffering/agile_event_flushing=true` lets a finger scroll a page on
Android while a script works. See
[Motion during a script](../../docs/css-engine.md#motion-during-a-script-works).

It also selects the Compatibility renderer, which takes about a third of the memory
of Forward+. Compatibility has no compute shaders, no HDR or MSAA for 2D, and none
of the large 3D effects, such as volumetric fog, global illumination in real time,
screen-space reflections and depth of field. For these, choose another renderer in
the upper right corner of the Godot editor, or in `project.godot`. See
[The Renderer](../../docs/performance.md#the-renderer) for all differences and the
settings. `create` writes this once; projects that exist keep their renderer.

The generated `node_modules/`, `vue/`, `gen/`, and `typings/` directories
include `.gdignore` files so Godot imports the built `dist/app.js` output
without scanning npm packages, Vite/TypeScript
source files, or generated declaration scaffolds as project resources.

Generated projects provide this type-generation command:

| Command             | Purpose                                         |
| ------------------- | ----------------------------------------------- |
| `npm run gen:types` | Regenerate Godot and Vue component declarations |

The CLI never installs, updates, or removes godot-js-runtime. `vue-godot doctor`
checks that `addons/godot_js_runtime/godot_js_runtime.gdextension` and its mapped libraries are
present and reports the manual GitHub-release installation step when missing.

Generated projects also include `docs/production.md` and
`scripts/check-export-settings.mjs`. Run `npm run check:exports` before release
exports; it scans selected Vue/TypeScript APIs and warns when matching Android
permissions or iOS plist keys are not present in `export_presets.cfg`. It fails while
`dist/app.js` comes from `npm run dev`.
The generated export check delegates to `vue-godot doctor --exports-only`, so
the same rules are available directly from the CLI.

### `integrate`

Scaffold a `vue/` folder with Vite + Vue configuration for an existing Godot project.

```bash
vue-godot integrate [dir] [options]
```

| Argument | Description                        |
| -------- | ---------------------------------- |
| `dir`    | Target directory (defaults to `.`) |

| Option         | Description                                                    |
| -------------- | -------------------------------------------------------------- |
| `-f`           | Force overwrite if `vue/` already exists                       |
| `--html`       | Enable `@vue-godot/html` — HTML-like components on Godot nodes |
| `--device`     | Add `@vue-godot/device` for native/device adapter APIs         |
| `--router`     | Add a Vue Router starter module and route screens              |
| `--storage`    | Add a Web Storage helper module                                |
| `--network`    | Add a network reachability helper module                       |
| `--device-api` | Add a native/device adapter status helper module               |
| `--desktop`    | Add `@vue-godot/desktop` and its project settings              |
| `--android`    | Add `@vue-godot/android`, its settings and export options      |
| `--webrtc`     | Add `@vue-godot/webrtc` and make `RTCPeerConnection` global     |
| `--migrate-runtime` | Only [move a GodotJS 0.0.x project](../godot-js-runtime/README.md#from-godotjs-00x) to godot-js-runtime. Installs nothing |
| `--yes`        | With `--migrate-runtime`: delete `addons/godotjs` without asking |

This command:

1. Copies a Vue + Vite template into `<dir>/vue/`
2. Creates or updates `package.json` with the necessary scripts and dependencies
3. Resolves `node_modules` paths for the generated `tsconfig.json`
4. Adds the same HTML/browser setup as `create --html` when `--html` is provided
5. Adds `@vue-godot/device` when `--device` is provided, including when combined with `--html`
6. Adds starter feature modules when `--router`, `--storage`, `--network`, or `--device-api` are provided
7. Adds production export guidance and an export-setting check script
8. With `--desktop`: adds `@vue-godot/desktop` (and `@vue-godot/browser`,
   `@vue-godot/device`), keeps the desktop component tags out of
   `isCustomElement` in `vue/vite.config.ts`, calls `installDesktop()` and
   `app.use(desktopPlugin)` in `vue/src/main.ts`, and writes
   `display/window/per_pixel_transparency/allowed=true`,
   `display/window/subwindows/embed_subwindows=false` and the default
   `[vue_godot_desktop]` options into `project.godot` (existing
   `vue_godot_desktop` values are kept). The native add-on
   `addons/vuegodot_desktop/` is copied by hand, like the godot-js-runtime add-on.
9. With `--android`: adds `@vue-godot/android` and `@vue-godot/device`, calls
   `installAndroid()` in `vue/src/main.ts`, enables the add-on and sets
   `application/config/quit_on_go_back=false`,
   `display/window/frame_pacing/android/swappy_mode=0` and
   `rendering/textures/vram_compression/import_etc2_astc=true` in `project.godot`, and writes the
   Gradle, edge-to-edge and compression options into the Android presets of
   `export_presets.cfg` (it adds a preset when there is none). The native
   add-on `addons/vuegodot_android/` is copied by hand.
10. With `--webrtc`: adds `@vue-godot/webrtc` and `@vue-godot/browser`, and
    makes their classes global in `vue/src/main.ts`. The native add-on
    `addons/vuegodot_webrtc/` is copied by hand.

The copied `vue/` template and `node_modules/`, `gen/`, and `typings/` ignore
markers keep Godot's asset scan focused on generated `dist/` output rather
than installed extension copies, Vue source/config files, or generated
declaration scaffolds. The Vite config also keeps secondary JavaScript chunk
names stable under `dist/chunks/`, which avoids stale Godot editor resource
dependencies during watch rebuilds.

**Example:**

```bash
cd my-existing-godot-project
npx vue-godot integrate
npm install
# Extract godot-js-runtime-v<version>.zip here
npm run dev
```

Scripts that `package.json` already has stay as they are. To give an older project the hot update, set its
`dev` script to `vue-godot dev`.

### `dev`

Build the app for development and follow the source files. The running app shows each saved change. The state of a
component stays when only its template or a style is new. When a change cannot go into the running app, such as one in
`main.ts`, the page opens again without a restart.

```bash
vue-godot dev [--config vue/vite.config.ts]
```

It uses the Vite of the project (6 or later) and opens no port: the app reads the files in `dist/dev/`. Run
`npm run build` before you export. [Hot update during development](../../docs/hot-update.md) tells what stays, what opens the page again, how
an older project gets it, and what is not supported yet.

### `gen-types`

Generate TypeScript declarations for the `godot` module, then generate Vue
`GlobalComponents` augmentation. This gives Volar autocomplete and type
checking for Godot node tags such as `<Button>` and `<Label>`, and for the
node classes of the project's GDExtensions such as `<AcmeCharacter>`.
Generated props include settable Godot instance properties and exclude
methods and signals; each Godot signal is a typed Vue event (`@pressed`,
`@conversation-created` → `onPressed`, `onConversationCreated`). The command
also refreshes the Vue SFC shim without introducing permissive `any` types.

With a Godot executable (`--godot` or `GODOT_BIN`), Godot dumps its API
inside the project (`--headless --path <project> --dump-extension-api`;
it runs `--import` first when `.godot/extension_list.cfg` is missing). The
declarations then include the classes of every GDExtension the project loads
and the running engine's newer classes and members, which the godot-js-runtime runtime
reflects at run time. Variant built-ins, utility functions and global enums
always come from the runtime's pinned surface
(`templates/runtime-surface.json`), so the declarations never promise members
that the runtime lacks. `typings/manifest.json` lists the GDExtension classes
in `extensionClasses`. Without a Godot executable, the pinned Godot 4.8
declarations are copied and project GDExtension classes are not declared.

```bash
vue-godot gen-types [options]
```

| Option       | Default                                   | Description                                                     |
| ------------ | ----------------------------------------- | --------------------------------------------------------------- |
| `--typings`  | generated `./typings`                     | Use an existing declarations directory and skip runtime typegen |
| `--godot`    | `GODOT_BIN` or pinned API                 | Official Godot executable; dumps the API inside the project     |
| `--out`      | `<typings>/godot.vue-components.gen.d.ts` | Output file path for the generated `.d.ts`                      |
| `--ancestor` | `Control` + GDExtension nodes             | Base class — only descendants are included                      |
| `--vue-src`  | `./vue/src`                               | Vue source dir — generates an `env.d.ts` shim here              |

**Example:**

```bash
cd apps/v-model
npx vue-godot gen-types
```

`--typings` and `--godot` are mutually exclusive. Re-run after changing the
Godot version or a GDExtension. Without `--ancestor`, the components are the
`Control` descendants plus every `Node`-derived class of a project
GDExtension. In projects using `@vue-godot/html`, names supplied by that
component package are omitted from native `GlobalComponents` generation so
Volar sees one unambiguous component definition.

### `doctor`

Check the Node.js version (20 or newer), local project setup, package specs and
installed versions, the manually installed godot-js-runtime add-on, stock-Godot
declarations, Vite/Volar configuration (including the `commonJsBundleFormat()` plugin, an
error on Vite 7 and later), export settings, migration risks, and
plugin-backed API hints.

```bash
vue-godot doctor [dir] [options]
```

| Argument | Description                        |
| -------- | ---------------------------------- |
| `dir`    | Target directory (defaults to `.`) |

| Option           | Description                                                                |
| ---------------- | -------------------------------------------------------------------------- |
| `--exports-only` | Only what matters for an export: permission warnings, a `dist/app.js` from `vue-godot dev` (error), and the desktop, Android and WebRTC checks below |
| `--migration`    | Scan CSS/Vue source for web-to-Godot migration risks                       |

For the device APIs that the source uses, `doctor` warns about:

- **Android permissions** that no export preset has. A service of `@vue-godot/android`
  that is on, such as `vue_godot_android/services/camera`, adds its permission itself.
- **iOS texts**: every iOS preset needs `privacy/camera_usage_description` for the camera
  and `privacy/microphone_usage_description` for the microphone. The plist keys in
  `application/additional_plist_content` count too.
- **Adapters** that nothing registers: neither `registerDeviceCapability()`, nor
  `installAndroid()` and `installIos()` (camera, microphone, notifications), nor
  `installDesktop()` (microphone). `getUserMedia()` with `video` always needs an adapter
  of your own.

For projects that depend on `@vue-godot/desktop`, `doctor` also checks:
transparency and separate-window project settings against the features the
source uses (error), the `vuegodot_desktop` add-on (warning), the Vite tags of
`<DesktopWindow>`/`<TrayIcon>` (error), the Windows renderer for transparent
windows (warning), and the macOS export keys for the microphone usage text,
the `audio_input` entitlement and `LSUIElement` for accessory launches
(warning).

For projects that depend on `@vue-godot/android`, `doctor` also checks: the
`vuegodot_android` add-on and that it is enabled, the Android build template,
the export options the add-on needs, links that the source uses but no setting
opens, link settings that are not valid, services that the source uses but the
project leaves off (errors), services that are on without a use, frame pacing that
can lock the app to 30 fps, native library compression, `quit_on_go_back` and the Java version of `JAVA_HOME` (warnings).

For projects that depend on `@vue-godot/webrtc`, `doctor` also checks that the
`vuegodot_webrtc` add-on is there with all its libraries (error), and names
export presets for platforms where it has none (warning).

`doctor` exits with a non-zero status only for errors. Missing export presets,
missing `node_modules`, and adapter-backed API setup are warnings because they
depend on the local release workflow or target devices.

`vue-godot doctor --migration` adds a static migration report. It scans CSS for
unsupported selectors, properties, and at-rules; scans Vue/TypeScript source for
DOM assumptions such as `document.querySelector`, `HTMLElement`, and
`getComputedStyle()`; and suggests `@vue-godot/html` component replacements for
browser tags. The report groups findings into `small-change`, `medium`, and
`rewrite` tiers so candidate Vue apps can be triaged before deeper porting work.

## Development (monorepo)

From the repository root:

```bash
npm install
npm run build        # builds all packages via Turborepo
npx vue-godot        # runs the locally-built CLI binary
```

## License

MIT
