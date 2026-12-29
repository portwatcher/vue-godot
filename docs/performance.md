# Performance Guide

Vue Godot performance depends on three layers: Vite bundle output, Vue renderer
work, and Godot node/resource behavior. Use this guide to set app-level budgets
and to measure regressions consistently.

These budgets are initial release targets. `npm run bench:performance` keeps the
deterministic Node-side regression budgets and, when `GODOT_BIN` resolves to an
official editor, also launches `apps/html-demo` through the standalone
GDExtension. The live gate records runtime/context startup, first entry-module
evaluation, first Vue mount, repeated real-node mount/unmount, QuickJS memory,
Godot static memory, wrapper roots, and callback roots.

## Target Budgets

| Area                                     | Starter app target                                                      | Serious app target                               | Notes                                                                                                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cold launch to first usable screen       | <= 2s desktop/editor, <= 4s mobile/export                               | app-owned budget, documented per target platform | Measure exported builds, not only editor play mode.                                                                                                      |
| First Vue render after `_ready()`        | <= 250ms desktop, <= 500ms mobile                                       | <= 10% of cold-start budget                      | Time from before `createApp(...).mount()` to first screen-ready mark.                                                                                    |
| From a save to the new picture (`npm run dev`) | <= 1s                                                                  | app-owned budget                                 | See [measured times](#from-a-save-to-the-new-picture).                                                                                                   |
| Large list rendering                     | 60 fps target while scrolling                                           | no sustained frame over 33ms                     | Use `<VirtualList>` for large fixed-height lists.                                                                                                        |
| Asset loading for first screen           | critical local assets <= 250ms after mount                              | remote assets async and non-blocking             | Import or preload critical `res://` resources where possible.                                                                                            |
| Repeated mount/unmount                   | 200 cycles <= 1s with no stale rendered children or unfreed descendants | no unbounded memory growth in exported builds    | `npm run bench:performance` enforces the deterministic cleanup budget; app teams should add heap snapshots when hardware-specific memory growth matters. |
| Fetch/WebSocket responsiveness           | app-owned timeout budget                                                | app-owned timeout budget                         | Use abort/timeouts and avoid blocking first render on non-critical network calls.                                                                        |

The official-Godot host gate currently enforces a 250ms first Vue mount, a
500ms runtime/context initialization, a 2s first module evaluation, a 10s cold
process launch to the first rendered frame, and ten remount cycles of the demo
within 5s. After forced QuickJS collection and final unmount it permits at most
2 MiB above the pre-mount QuickJS baseline and 32 MiB above the pre-mount Godot
static-memory baseline. The existing deterministic 200-cycle/1s cleanup budget
is unchanged.

If an app needs different numbers, commit the app-specific budget in its docs or
README and explain the target hardware.

## Measuring Startup And First Render

Use `@vue-godot/browser` performance marks when browser APIs are installed:

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { createApp } from '@vue-godot/runtime-tscn'
import type { Node } from 'godot'
import Root from './Root.vue'

installBrowserAPIs()

export function mountVue(rootNode: Node) {
  performance.mark('vue-godot:ready:start')
  const app = createApp(Root)
  performance.mark('vue-godot:mount:start')
  app.mount(rootNode)
  performance.mark('vue-godot:mount:end')

  const measure = performance.measure(
    'vue-godot:first-render',
    'vue-godot:mount:start',
    'vue-godot:mount:end',
  )

  console.log(`[perf] first render ${measure.duration.toFixed(1)}ms`)
  return app
}
```

For code that runs before browser APIs install, use `Date.now()` or Godot
timing helpers and convert to the same log format. Always include the target
platform, export mode, and hardware class with recorded numbers.

## Two Versions On Android

How to tell whether a new version of the CSS engine is slower than the last one. The numbers of a device change from run to run, so
a rule has to say how often it is wrong. This one is for a collected version, not for each change.

**1. Instructions on a Mac.** `npm run bench --workspace=packages/css -- login-card layout-mix text-looks lists --count` with the
library of each version. A mount may take at most 2 % more on each of the four pages. More needs an explanation.

**2. The two versions on the device**, in turns: old, new, old, new. Ten runs of `packages/dom/scripts/scroll-device.sh` for each version, as many
of the old one as of the new one each time that the device is started, and 20 first mounts of each page with
`npm run bench:android --workspace=packages/css`.
Runs with other heavy work beside them do not count and go again.
`node packages/dom/scripts/scroll-compare.mjs <old> <new> <folder>...` then deals the labels again, 20,000 times, only within one start
of the device, and counts how often chance alone gives a loss as large as the real one:

| Group                                                                                                    | Slower when p is at most |
| -------------------------------------------------------------------------------------------------------- | ------------------------ |
| The long list: mean of its two medians                                                                   | 0.025                    |
| The 14 other scroll numbers and the pictures that the finger of the system lost, the largest loss of all | 0.015                    |
| The first mount of four pages, the largest loss of all                                                   | 0.01                     |

One group is enough to fail. Native memory and the pictures have rules of their own, without chance.

**Why not simply "the median of the new runs is above the highest old run".** That was the rule before, with four runs each. On 17
numbers it called one of two **equal** versions slower in 84 % of the cases. This one does so in at most 5 %, and in 4.6 % of
the cases in a simulation. Both numbers come from the noise in 26 runs of equal versions on an Android emulator, with the numbers of
one run kept together.

What it sees, with ten runs each: a loss of 5 % in the long list in 90 % of the cases, and one of 10 % in the median of a dragged list
in 72 %. A first mount that takes 25 % longer shows in 81 %, one of 15 % only in 31 %. That is why the instructions are a gate too.

## Android Baseline

`test/fixtures/android-baseline` is a small app that measures an EXPORTED APK:
start, first mount, frame times in lists, QuickJS loops and memory. It writes one
`[baseline] {json}` line for each result. Build it and compare a debug and a
release APK on the one connected device or emulator:

```bash
cd test/fixtures/android-baseline
unzip -o <godot-js-runtime release>.zip
npx vite build
"$GODOT_BIN" --headless --path . --import
"$GODOT_BIN" --headless --path . --export-debug Android build/baseline-debug.apk
"$GODOT_BIN" --headless --path . --export-release Android build/baseline-release.apk
cd ../../..
node scripts/bench-android.mjs \
  debug=test/fixtures/android-baseline/build/baseline-debug.apk \
  release=test/fixtures/android-baseline/build/baseline-release.apk
```

Run `npm run build` once before, export one APK at a time (two exports at the same
time use the same temporary file), and give Godot a release keystore through the
`GODOT_ANDROID_KEYSTORE_RELEASE_*` variables. Numbers from an emulator are not phone
numbers: use them only to compare two builds on the same machine. The fixture also
runs with a desktop Godot, which gives the same loops on the host.

## Draw Only What Changed

Godot draws every frame, whether or not something changed. New projects and most
demo apps therefore turn on the low processor mode of Godot in `project.godot`:

```ini
[application]

run/low_processor_mode=true
```

An older project gets it by adding this line. `_process`, timers, signals and
`requestAnimationFrame` still run in every frame. Only the drawing waits until
the rendering server has a change. CSS animations and transitions, scrolling, the
caret, videos, camera pictures, tweens, particles and shaders with `TIME` are
such changes.

`scripts/test-redraw.mjs` proves it. It runs each of these with and without the
setting, and compares the drawn frames:

```bash
npm run test:redraw
npm run test:redraw -- --renderer forward_plus --fps 120
```

Turn it off, or raise its limit, in these cases:

- **The picture must have more than about 145 frames in a second.** Godot sleeps
  6.9 ms between two frames in this mode. A smaller
  `run/low_processor_mode_sleep_usec` raises the limit. Displays with 60, 90 and
  120 Hz are not affected.
- **A game that draws something new in every frame.** It loses nothing with the
  setting, but it gains nothing either.
- **Something draws past the rendering server.** Examples are a native add-on
  that writes to a texture of the graphics card by itself, and work on the main
  `RenderingDevice`. Godot does not see these changes. Call `queue_redraw()` on
  the node that shows them, or turn the setting off.
- **An iOS app with the Compatibility renderer and without the add-on of
  [`@vue-godot/ios`](../packages/ios/README.md#the-picture-while-nothing-changes).** Its
  screen has no lasting picture while nothing changes. Add
  `run/low_processor_mode.ios=false`, or the add-on.
- **Code waits for `RenderingServer.frame_post_draw`.** Without a change that
  signal does not come. Call `RenderingServer.force_draw()`, or change something
  first.

`OS.low_processor_usage_mode` changes the mode while the app runs, for example for
one screen with a game.

## The Renderer

New projects use the Compatibility renderer of Godot, and so do the demo apps except
the desktop companion, which has Mobile, and `screen-3d-demo`, which has Forward+. Compatibility draws everything that an app
of components, CSS and simple 3D needs, runs on the oldest hardware, and takes the
least memory. An app that shows nothing, at rest on macOS (median of three
processes):

| Renderer      | memory |
| ------------- | ------ |
| Compatibility | 124 MB |
| Mobile        | 336 MB |
| Forward+      | 362 MB |

Choose another renderer when the app uses something that Compatibility does not
have:

- **3D light and fog:** volumetric fog, screen-space reflections and indirect
  light, SDFGI, VoxelGI, contact shadows, soft shadows by the size of the light
  (PCSS), light projector textures, subsurface scattering.
- **3D picture:** depth of field, TAA, FXAA, SMAA, FSR 2, variable rate shading.
  MSAA for 3D works. More than 8 lights on one mesh need a higher limit in the
  project settings.
- **2D:** MSAA for 2D, HDR for 2D, HDR output, debanding, particle trails and
  particle collision with SDFs.
- **Code:** compute shaders, `RenderingDevice`, `CompositorEffect`.
- **Display:** the adaptive and mailbox modes of VSync.

Glow, SSAO, tone mapping, depth and height fog, decals, baked lightmaps, and
shaders with the screen or depth texture work with Compatibility. The
[comparison in the Godot manual](https://docs.godotengine.org/en/stable/tutorials/rendering/renderers.html)
has the complete list, also for Mobile, which lacks a part of these too.

To change it, click the name of the renderer in the upper right corner of the
editor, or edit `project.godot`. These are the settings of a new project:

```ini
[rendering]

renderer/rendering_method="gl_compatibility"
renderer/rendering_method.mobile="gl_compatibility"
```

The names are `gl_compatibility`, `mobile` and `forward_plus`. `config/features`
of `[application]` names the renderer too, as `GL Compatibility`, `Mobile` or
`Forward Plus`. The second line is for phones and tablets: with `forward_plus` in
the first line, give it `mobile` or leave it as it is. Without both lines Godot
takes Forward+ on desktops and Mobile on phones. Existing projects keep what they
have.

### ANGLE On macOS

Compatibility draws with OpenGL. On macOS this can be the OpenGL of the system, the
default of Godot and of new projects, or ANGLE, which is a part of Godot and draws
with Metal:

```ini
[rendering]

gl_compatibility/driver.macos="opengl3_angle"
```

ANGLE is faster once the app has run. But **the very first start of an app on a Mac**
takes several seconds more: macOS compiles all shaders for Metal then. It keeps the
result for this app, so later starts do not wait. That is why ANGLE is not the default
here.

|                                              | OpenGL of macOS       | ANGLE                 |
| -------------------------------------------- | --------------------- | --------------------- |
| the very first start, to the first content   | 1.7 to 2.6 s          | **8.2 to 10.0 s**     |
| its processor time in the Metal compiler     | 0.2 to 0.4 s          | 5.2 to 5.5 s          |
| a later start                                | 514 ms (451 to 1,044) | 392 ms (359 to 4,012) |
| drawing one frame after a change             | 2.1 to 2.9 ms         | 0.4 to 0.6 ms         |
| memory of an app that shows nothing, at rest | 98 MB                 | 88 MB                 |
| memory right after the steps of `list`       | 315 MB                | 293 MB                |
| memory right after the steps of `mixed`      | 317 MB                | **377 MB**            |
| the same, three seconds later                | 300 MB                | 278 MB                |

Measured on an Apple M3 Pro with the pages of
[Compared With A WebView](#compared-with-a-webview): four first starts, each with a new
bundle identifier, ten later starts, four runs of the steps. The Mac was busy during the
first starts, so on a calm one they are probably shorter. The processor time hardly
depends on that. One of the later starts with ANGLE took 4 seconds. macOS wrote to its
store of shaders in that minute, so it probably compiled some again.

Before you choose it:

- **Separate windows lose memory.** Godot does not free the pictures of a native
  window that closes or hides: about 6 MB for 800 × 600 pixels, each time. Keep the
  OpenGL of macOS for an app that opens windows with `embed_subwindows=false`.
- **The game view of the editor** cannot use ANGLE. Godot says so in a warning and
  takes the OpenGL of macOS. An exported app and a separate window use ANGLE.
- **A Mac where ANGLE cannot start** gets the OpenGL of macOS, unless
  `gl_compatibility/fallback_to_native` is off.

The picture is the same: 27 pages of the CSS engine, transparent windows and several
windows differ by at most 3 of 255 levels of a color, and video plays. The templates of
Godot have ANGLE for Apple silicon and for Intel. The part for Intel ran in Rosetta.
There was no test on an Intel Mac.

## Large Lists

Use `<VirtualList>` when a screen can render more rows than are visible.
Current virtualization supports fixed-height vertical rows. Dynamic-height
measurement and horizontal virtualization are not implemented.

Budget checklist for list screens:

- Keep row components small and side-effect free.
- Use stable keys through `keyExtractor`.
- Keep `overscan` low enough to avoid rendering hidden work, high enough to
  avoid visible blanking during fast scrolls.
- Load images asynchronously and cache resolved textures where the app owns
  repeated media.
- Avoid recomputing expensive filters or sort orders inside row render paths.

For small lists, ordinary `<ScrollView>` or Godot containers are simpler and
often faster than over-abstracting.

## Asset Loading

Prefer `res://` or relative project paths for first-screen assets. Those assets
are part of the exported project and do not depend on network conditions.

Use remote, data, blob, or `user://` sources only when they match the product
need:

| Source                   | Use for                                    | Performance note                                                  |
| ------------------------ | ------------------------------------------ | ----------------------------------------------------------------- |
| `res://` / relative path | bundled UI images, icons, local media      | best for first screen and deterministic exports                   |
| `user://`                | user-generated or downloaded content       | validate existence and size before blocking UI                    |
| data URL                 | small inline fixtures or generated content | avoid large payloads because they copy through JS strings/buffers |
| blob URL                 | process-local generated objects            | revoke app-owned object URLs when no longer needed                |
| remote URL               | network content                            | show loading states and use timeouts/retry policy                 |

Do not block first render on non-critical remote assets. Render the shell first,
then stream or swap media as it becomes available.

## Network And Timers

Use `AbortController` for fetch timeouts and cancellation:

```ts
const controller = new AbortController()
const timeout = setTimeout(() => controller.abort(), 5000)

try {
  const response = await fetch(url, { signal: controller.signal })
  return await response.json()
} finally {
  clearTimeout(timeout)
}
```

For animation or frame-coupled UI, prefer `requestAnimationFrame()` over tight
timer loops. In Godot, the polyfill waits for process frames where available.

## Repeated Mount And Editor Reload

Generated apps should unmount Vue in `_exit_tree()` and before editor-style
remounts:

```ts
_exit_tree() {
  this.app?.unmount()
  this.app = null
}
```

Run these smokes when working on renderer lifecycle, generated templates, or
large app shells:

```bash
npm run smoke:godot
npm run smoke:generated-godot
npm run smoke:editor-reload
npm run smoke:hot-update
```

Set `GODOT_BIN=/path/to/godot` when the executable is not discoverable. These
smokes catch stale children, missing module imports, unstable chunk paths, and
editor reload behavior. Runtime stress tests and the performance benchmark suite
also cover repeated mount/unmount and keyed navigation stale-node release. They
do not replace release-candidate heap snapshots for apps with hardware-specific
memory budgets.

## From A Save To The New Picture

`npm run smoke:hot-update` measures the time from the write of a source file until the running app shows the change, in
three small apps at the same time, without a window. Medians and the longest of about 35 saves each, on an Apple silicon Mac
(2026-12-28, Godot 4.8, godot-js-runtime 0.4.1, Vite 6):

| Change | Godot nodes | `@vue-godot/html` | Web page with Tailwind |
| --- | --- | --- | --- |
| `<template>`, state stays | 82 ms (120) | 115 ms (193) | 91 ms (178) |
| `<script>` of a component | 101 ms (113) | 105 ms (182) | 89 ms (179) |
| `main.ts`, the page opens again | 158 ms (167) | 271 ms (396) | 256 ms (358) |

About 45 ms of it is the longest wait until the app looks for a change. The test fails when the median of the first two rows is above one
second. After 100 saves the number of nodes and objects is the same as before, and Godot has 1 to 2 KB more memory in use.
[Hot update](./hot-update.md) tells what stays after a save.

## Automated Benchmarks

Run the benchmark gate directly when changing renderer, browser, html loader, or
template performance-sensitive code:

```bash
npm run bench:performance
```

`npm run check` also runs this benchmark suite. Without an official Godot
executable the live half reports an explicit skip; CI and release preflight set
`GODOT_BIN`, so the official runtime gate is mandatory there. The current gate
covers:

- Startup time: cold import of the runtime renderer package.
- First Vue render: mounting a small app and waiting for Vue to flush.
- Large tree update: keyed update of 1,000 Godot-backed labels.
- Large list scroll: 20,000 fixed-height virtual range calculations.
- Image/video/audio loading: in-memory image texture, audio stream, and video
  stream creation paths.
- Fetch/WebSocket throughput: mocked Godot `HTTPClient` fetches plus
  `WebSocketPeer` sends.
- Repeated mount/unmount: 200 mount/unmount cycles with no stale rendered
  children and no unfreed descendants.
- Editor reload stability: repeated unmount/remount cycles with stale node
  checks.

The Node checks are intentionally deterministic. The official-Godot half uses
the real GDExtension and `apps/html-demo`; exported desktop/mobile measurements are
added by the platform release gates because their numbers depend on the target
runner or device.

### GDExtension classes

`npm run bench:extension-classes --workspace=packages/godot-js-runtime --
--godot <Godot> [--godot <Godot>] [--baseline-addon <addons/godot_js_runtime>]`
measures generated-class and reflected-class calls, property reads, object
creation, first use of a class, and runtime start, optionally against another
godot-js-runtime build. It needs the fixture GDExtensions (`build:native -- --fixtures`).

## Compared With A WebView

The same Vue bundle and the same style sheet run on `@vue-godot/dom` with
`@vue-godot/css`, on Blink and on WebKit. One command builds everything, runs
the engines one after the other and prints the tables:

```bash
GODOT_BIN=<Godot> GODOT_JS_RUNTIME=<addons/godot_js_runtime of a release> \
CHROME_BIN=<Chrome for Testing> node scripts/bench-webview.mjs
```

It needs macOS with Xcode, the macOS export template of Godot, and
`npm run build:native` for the workspaces `packages/css` and `packages/desktop`.
`--quick` is a trial of about a minute, `--report <file>` prints a file again, and `--profile <step>` samples
one step and prints what the CSS engine spends it on. The files are in
`test/fixtures/webview-race`.

- vue-godot is an app that is exported with the release template and the release
  libraries. The scripts are compiled to bytecode, Vue is the production build.
- `godot-vapor`, `blink-vapor` and `webkit-vapor` are the same page compiled to
  Vapor, the mode of Vue 3.6 without a virtual DOM. They are not in the
  comparison by default: set `--engines`. `VAPOR_CHECKOUT` takes
  `@vue-godot/dom` and Vue 3.6 from another checkout.
- Blink is Chrome for Testing without a window. WebKit is a small app around
  `WKWebView`. All have 412 × 915 CSS pixels at a ratio of 2.
- `list` has 143 rows of 7 elements, `mixed` 40 cards of 25 elements with wrapped
  text, a grid, checkboxes and drawings.

### What The Numbers Mean

The page takes the times itself, with the same code everywhere.

| Number                       | From                                                           | To                                                                                                          |
| ---------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| js                           | before the change                                              | Vue has written its changes to the document. In Godot this includes the call that gives them to the engine. |
| layout                       | end of `js`                                                    | `getBoundingClientRect()` returns, so styles and positions are up to date                                   |
| paint                        | browsers: the animation frame callback. Godot: end of `layout` | browsers: the main thread has painted and handed over the frame. Godot: the drawing commands are written.   |
| drawing of Godot             | `frame_pre_draw`                                               | `frame_post_draw`, with the swap of the buffers. Browsers do this work in other processes.                  |
| first content                | the start of the process                                       | the first mount and its frame are done                                                                      |
| instructions, processor time | before a test                                                  | after it, all threads of all processes: for a browser its main, renderer, GPU and network process           |
| key                          | the key event reaches the process                              | the end of that frame on the main thread                                                                    |

The times of the main thread leave out what browsers do elsewhere, and the
drawing of Godot has no counterpart there. Only the instructions and the
processor time of all processes have everything on both sides. The instructions
are the better of the two: they hardly change with the load of the computer.
macOS counts them for each process; Android does not.

Browsers show a picture some time after the main thread is done, and Godot takes
a key only at the start of a frame. Neither is in these numbers.
[From A Key To Its Picture](#from-a-key-to-its-picture) measures the whole way.

A value is the median of a process, and the table has the median of the
processes with the lowest and the highest one. An engine wins only when the
ranges do not touch. `cold` is the first time in a new process, `hot` is after
20 rounds.

daisyUI lays a picture of noise over buttons (`--fx-noise`). WebKit draws it
with a filter for 15 ms in each frame although it cannot be seen. The page turns
it off for all engines.

### Results

2026-12-25, MacBook with an M3 Pro, 36 processes in turns, at least three for each
cell. Other programs were running: the load was 10 to 62, 19 in the middle, on 12
cores. The code is commit 5c259df with `godot-js-runtime` 0.4.0. The columns with
Vapor use `packages/dom` of the branch that adds it.

The two signs behind vue-godot compare it with Blink and with WebKit in the same
mode of Vue: `+` is better, `−` is worse, `=` means that the ranges touch.

Million instructions of all threads and processes for one change, hot, without
what the engine uses at rest:

|                         | vue-godot | Blink | WebKit | vue-godot, Vapor | Blink, Vapor | WebKit, Vapor |
| ----------------------- | --------- | ----- | ------ | ---------------- | ------------ | ------------- |
| list: mount or unmount  | 148 −−    | 65.4  | 138    | 132 −+           | 64.8         | 141           |
| list: one class         | 38.5 −−   | 10.6  | 10.2   | 3.91 ++          | 7.62         | 8.29          |
| list: 50 texts          | 48.1 −+   | 32.5  | 60.8   | 15.7 ++          | 26.9         | 56.6          |
| list: reverse           | 74.5 ++   | 121   | 249    | 39.8 ++          | 121          | 248           |
| list: theme             | 75.8 ++   | 169   | 209    | 75.6 ++          | 164          | 210           |
| list: one key           | 3.12 ++   | 20.1  | 25.8   | < 0.5 ++         | 17.9         | 23.0          |
| mixed: mount or unmount | 147 −−    | 54.1  | 96.9   | 122 −−           | 52.9         | 96.7          |
| mixed: one class        | 19.4 −−   | 14.6  | 13.0   | 0.96 ++          | 13.6         | 11.2          |
| mixed: 50 texts         | 25.7 ++   | 29.4  | 67.6   | 8.65 ++          | 28.7         | 67.2          |
| mixed: reverse          | 64.3 ++   | 98.0  | 167    | 45.6 ++          | 109          | 166           |
| mixed: theme            | 83.5 ++   | 172   | 272    | 83.5 ++          | 183          | 272           |

Milliseconds of the main thread for one change, hot (js, layout and paint). The
drawing of Godot adds 1.96 to 2.09 ms to each frame, and is not in the table:

|                  | vue-godot | Blink | WebKit | vue-godot, Vapor | Blink, Vapor | WebKit, Vapor |
| ---------------- | --------- | ----- | ------ | ---------------- | ------------ | ------------- |
| list: mount      | 20.1 −−   | 6.18  | 15.5   | 18.0 −−          | 6.15         | 15.4          |
| list: unmount    | 3.36 −−   | 0.82  | 1.58   | 3.57 −−          | 0.82         | 1.56          |
| list: one class  | 3.08 −−   | 0.87  | 0.80   | 0.66 ==          | 0.76         | 0.60          |
| list: 50 texts   | 3.78 ==   | 2.64  | 4.14   | 1.68 ++          | 2.13         | 3.84          |
| list: reverse    | 5.71 ++   | 7.09  | 16.8   | 3.26 ++          | 6.85         | 16.8          |
| list: theme      | 4.27 ++   | 6.67  | 8.84   | 4.39 ++          | 6.66         | 8.76          |
| mixed: mount     | 20.3 −−   | 5.19  | 9.04   | 17.2 −−          | 5.28         | 9.14          |
| mixed: unmount   | 2.90 −−   | 0.73  | 1.60   | 3.10 −−          | 0.80         | 1.60          |
| mixed: one class | 2.13 −−   | 0.87  | 0.66   | 0.68 +=          | 0.88         | 0.54          |
| mixed: 50 texts  | 2.51 +=   | 2.89  | 3.02   | 1.41 ++          | 2.86         | 2.90          |
| mixed: reverse   | 5.96 =+   | 5.78  | 10.2   | 4.79 ++          | 6.46         | 10.00         |
| mixed: theme     | 5.09 =+   | 5.49  | 7.96   | 5.32 =+          | 5.81         | 8.04          |

At rest, and the rest:

|                                  | vue-godot | Blink | WebKit | vue-godot, Vapor | Blink, Vapor | WebKit, Vapor |
| -------------------------------- | --------- | ----- | ------ | ---------------- | ------------ | ------------- |
| processor, % of one core         | 9.35 −−   | 0.16  | 0.16   | 8.11 −−          | 0.18         | 0.13          |
| million instructions in a second | 406 −−    | 5.10  | 3.59   | 409 −−           | 6.46         | 3.38          |
| memory at rest, MB               | 317 −−    | 180   | 140    | 292 −−           | 173          | 139           |
| first content, ms                | 929 ==    | 1771  | 761    | 889 ==           | 1011         | 730           |
| key to the end of its frame, ms  | 2.67 −−   | 0.85  | 1.64   | 1.99 −=          | 0.88         | 1.44          |

### From A Key To Its Picture

`--phases latency` measures what somebody waits for: from the key to the moment
when the graphics processor has finished the picture that shows the change. It
runs alone, with 60 frames in a second for all engines, and Godot draws only
when something changed (`low_processor_mode`).

```bash
node scripts/bench-webview.mjs --phases latency --rounds 40
```

| Moment                           | vue-godot                                                                    | Blink                                               | WebKit                                           |
| -------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------ |
| the key goes to the app          | a thread puts it into the event queue of the app, where macOS puts real keys | the start of `EventLatency` in the records of Blink | the host gives it to the view                    |
| the handler runs                 | the page, before the change                                                  | the same                                            | the same                                         |
| the main thread is done          | the buffers are swapped                                                      | the page: the frame is painted and handed over      | the same                                         |
| the picture is ready to be shown | Metal: the end of the last work for this picture                             | the same, in the graphics process                   | WebKit hands the picture over: an earlier moment |

- Keys come 200 ms after the last change and up to one more frame. These parts of
  a frame cover it evenly: Godot takes keys once in a frame, so a key waits there
  for up to a whole one. `--rest 10500` waits 10.5 seconds instead of 200 ms.
- `test/fixtures/webview-race/times.m` is loaded into the app of Godot and into
  the graphics process of Blink, so the end is the same for both. Metal tells it
  on a thread of its own, so no frame waits for it. `--no-records` leaves this and
  the records of Blink out, to see what they cost.
- The graphics process of WebKit belongs to macOS and takes no library. Its
  picture counts as ready when it is handed over, before it is drawn. That is why
  WebKit has a table of its own.
- All times use one clock of macOS. The page compares its clock with it: the error
  is below 0.02 ms.
- One core is kept busy during the whole measurement (`steady.c`), and the report has the
  clock of the processor. With little to do, macOS lowers the clock and moves an app to
  the slow cores and back. On an M3 Pro the same mount then took 6.5 ms in one process of
  Blink and 20 ms in another, 12 to 32 ms in vue-godot and 18 to 40 ms in WebKit. With a
  busy core they differ by about 10 % at most. `--no-steady` measures the computer as it is at rest.
- A run counts only with a frame each 16.7 ms and with a real graphics processor.
  Blink without a window could also draw in software.
- `class` changes the second row. The other tests take the one in the middle, which
  is outside the window: Blink then makes no new picture.
- `--waste 20` lets the handler do nothing for 20 ms: the time to the picture must
  grow by as much. `--square` puts a square on the page that changes its colour
  with each key, and fails when the picture after a key has the old one.
- The app has the add-on of `@vue-godot/desktop`, as a desktop app does. A key then
  starts the next frame at once
  ([Input ends the pause between two frames](../packages/desktop/README.md#input-ends-the-pause-between-two-frames)).
- `godot-free` runs without the limit of 60 frames: 145 in a second. `godot-default` has
  V-Sync too, as a new project does. It needs a lit screen.
- What follows is the same for all engines and is not measured: macOS puts the
  picture on the screen with the next refresh.

#### Results

2026-12-26, MacBook with an M3 Pro, four processes for each cell in turns, 100 keys
in all, a load of 1.3 to 3.9 on 12 cores. The add-on for the desktop is commit
41e91c69, the page, the DOM and the CSS engine are commit 1ba656e7.

Milliseconds from the key to its picture. Each number is the median of the four
medians, with the 95 % of all keys behind it:

|                  | vue-godot, 60 frames | no limit    | Vapor, 60 frames | Vapor, no limit | Blink      | WebKit, to an earlier moment |
| ---------------- | -------------------- | ----------- | ---------------- | --------------- | ---------- | ---------------------------- |
| list: mount      | 11.9 (12.7)          | 11.7 (12.6) | 9.8 (10.6)       | 9.7 (10.6)      | 7.6 (19.9) | 24.8 (29.2)                  |
| list: one class  | 4.8 (5.3)            | 4.9 (5.3)   | 2.8 (3.2)        | 2.7 (3.1)       | 2.2 (2.6)  | 1.9 (2.2)                    |
| list: unmount    | 3.6 (4.0)            | 3.6 (4.1)   | 3.7 (4.0)        | 3.7 (4.1)       | 1.4 (2.0)  | 2.7 (3.2)                    |
| mixed: mount     | 13.7 (14.3)          | 13.6 (14.5) | 10.4 (11.1)      | 10.6 (11.2)     | 7.0 (20.6) | 12.6 (13.5)                  |
| mixed: one class | 4.7 (5.1)            | 4.7 (5.2)   | 3.4 (3.7)        | 3.3 (3.6)       | 2.6 (3.0)  | 2.9 (3.3)                    |
| mixed: unmount   | 3.5 (4.1)            | 3.4 (3.9)   | 3.4 (4.4)        | 3.3 (3.9)       | 1.3 (1.6)  | 2.3 (2.5)                    |

- **Blink is faster than vue-godot in every row**, but some of its pictures come one
  frame later, which the 95 % of a mount shows.
- **WebKit ends at an earlier moment**, before its picture is drawn. Where
  vue-godot has the lower number it is faster, as in the mount of `list`. Where it
  has the higher one, this does not say which is faster.
- Of these times a key waits 0.24 ms for its handler, 4.6 ms at most in 2,400 keys.
  Without the add-on for the desktop it waits for the next frame: 8 to 10 ms
  in the middle with 60 frames.
- The screen was off, so there was no V-Sync. V-Sync did not change these times: on a lit
  screen with it, a computer at rest needed 29.5 to 32.1 ms for the mount of `list`, 13.7
  to 14.5 ms for one class and 11.5 to 12.7 ms for the unmount. With the screen off the
  same app needed 30.0 to 31.1, 13.7 to 14.3 and 11.4 to 12.1 ms.
- These keys come in a row, and the clock of the processor is high. A computer at rest is
  slower in every engine, see [A Computer At Rest](#a-computer-at-rest).

Since then the CSS engine shows the picture without a page before it frees the page.
2026-12-27, 60 frames, three processes with 75 keys for each cell of vue-godot, in turns
with the version before it, a load of 1.3 to 4.1. The other steps did not change:

|                | before     | after      | before, Vapor | after, Vapor | Blink       |
| -------------- | ---------- | ---------- | ------------- | ------------ | ----------- |
| list: unmount  | 3.69 (4.6) | 2.25 (2.8) | 3.64 (4.6)    | 2.24 (2.9)   | 1.38 (1.7)  |
| mixed: unmount | 3.54 (4.3) | 2.10 (2.5) | 3.38 (4.1)    | 2.06 (2.5)   | 1.34 (18.3) |

Of the 2.25 ms, the picture needs 1.05 ms from the first command of Godot: the OpenGL
driver of macOS takes one half, and the graphics processor needs the other half to wake up.

Blink does not have this second half: after the unmount the page is empty, and for a page
without text and pictures Blink gives the graphics processor nothing to do. In an app
something usually stays on the screen. With `--label` a short text stays, and changes with
each key. 2026-12-27, `list`, three processes with 75 keys for each cell, a load of 1.6 to
2.9:

|                       | vue-godot, 60 frames | Vapor, 60 frames | Blink     |
| --------------------- | -------------------- | ---------------- | --------- |
| unmount, a text stays | 2.3 (2.7)            | 2.2 (2.7)        | 1.9 (2.5) |

#### A Computer At Rest

The tables above compare the engines with a high clock. With little else to do, macOS lowers
the clock to about 2 GHz and runs an app on the slow cores for more than half of the time.
This is what somebody has who only uses the app:

```bash
node scripts/bench-webview.mjs --phases latency --no-steady --pages list --rounds 25 --engines godot-free,godot-vapor-free,blink
node scripts/bench-webview.mjs --phases latency --no-steady --pages list --rounds 5 --rest 10500 --engines godot,godot-free,godot-vapor-free,blink
```

2026-12-27, the page `list`, the screen off, three processes for each cell, a load of 2.2
to 3.9, with the faster unmount. The last row of each table is with `--label`, at a load
of 1.2 to 4.3. Milliseconds from the key to its picture, the median of
all keys. Processes of the same engine differ by up to 60 %, so small differences here say
nothing.

Keys in a row, 75 for each cell:

|                       | vue-godot, no limit | Vapor, no limit | Blink |
| --------------------- | ------------------- | --------------- | ----- |
| mount                 | 27.8                | 26.1            | 22.7  |
| one class             | 14.1                | 7.6             | 6.9   |
| unmount               | 6.2                 | 6.9             | 5.8   |
| unmount, a text stays | 8.3                 | 8.6             | 6.6   |

The first key after 10.5 seconds without input, 15 for each cell:

|                       | vue-godot, 60 frames | no limit | Vapor, no limit | Blink |
| --------------------- | -------------------- | -------- | --------------- | ----- |
| mount                 | 45.5                 | 38.2     | 35.9            | 32.2  |
| one class             | 27.8                 | 26.9     | 21.8            | 20.7  |
| unmount               | 26.9                 | 19.5     | 21.2            | 5.8   |
| unmount, a text stays | not measured         | 21.3     | 23.2            | 22.8  |

After such a pause the graphics processor starts the first work of vue-godot 8 to 12 ms after
it gets it, and Godot waits for that. In Blink the picture then comes 10 to 18 ms after the
main thread is done, except for a page without anything on it.

After 10 seconds without input, a key no longer ends the pause of Godot. It then waited 5 to
6 ms for its handler without a limit, 8.4 ms at most in 45 keys with the virtual DOM, and 7
to 10 ms with 60 frames, 20.3 ms at most. In Blink it waited 1.0 ms.

### Where The Instructions Of vue-godot Go

Million instructions of the main thread, hot. They differ by less than 1 %
between processes.

|                        | Vue and the DOM | the call with the changes | styles, layout and text | paint | drawing | all  |
| ---------------------- | --------------- | ------------------------- | ----------------------- | ----- | ------- | ---- |
| list: mount            | 87.1            | 19.5                      | 147                     | 25.1  | 6.30    | 285  |
| list: mount, Vapor     | 55.1            | 19.5                      | 147                     | 25.1  | 6.29    | 253  |
| list: unmount          | 10.4            | 17.3                      | 0.20                    | 0.06  | 1.18    | 29.1 |
| list: unmount, Vapor   | 9.48            | 17.3                      | 0.21                    | 0.06  | 1.18    | 28.2 |
| list: one class        | 35.1            | 0                         | 0.50                    | 2.99  | 6.07    | 44.8 |
| list: one class, Vapor | 0.14            | 0                         | 0.50                    | 2.99  | 6.07    | 9.75 |
| list: 50 texts         | 35.7            | 0.26                      | 6.41                    | 3.93  | 6.01    | 52.3 |
| list: 50 texts, Vapor  | 3.51            | 0.26                      | 6.41                    | 3.93  | 6.01    | 20.1 |
| list: reverse          | 38.0            | 1.29                      | 31.8                    | 3.34  | 6.12    | 80.5 |
| list: theme            | 0.06            | 0                         | 31.5                    | 20.2  | 6.20    | 57.9 |
| mixed: mount           | 104             | 20.2                      | 130                     | 30.6  | 5.21    | 290  |
| mixed: theme           | 0.06            | 0                         | 28.7                    | 28.8  | 5.05    | 62.7 |
| mixed: reverse         | 19.7            | 0.25                      | 27.8                    | 20.7  | 4.92    | 73.4 |

`--profile` splits the column with the styles. The shares are of time, not of
instructions, so they are estimates:

|              | styles | styles of pseudo elements | shaping text | breaking lines | boxes |
| ------------ | ------ | ------------------------- | ------------ | -------------- | ----- |
| list: mount  | 9 %    | 8 %                       | 35 %         | 24 %           | 25 %  |
| mixed: mount | 9 %    | 9 %                       | 39 %         | 25 %           | 18 %  |
| 50 texts     | 0 %    | 0 %                       | 40 %         | 1 %            | 58 %  |
| reverse      | 44 %   | 49 %                      | 0 %          | 0 %            | 7 %   |
| theme        | 50 %   | 50 %                      | 0 %          | 0 %            | 0 %   |

What this says about the steps that lose:

- **One class and 50 texts** are the virtual DOM. Vue compares the whole page to
  find one change, and QuickJS has no compiler for it. With Vapor 99.6 % and 90 %
  of these instructions are gone. Then both steps need fewer instructions than in
  both browsers, also when those use Vapor. In time of the main thread, 50 texts
  win and one class is about even. With the drawing of Godot one class still
  takes longer, because that costs the same for a small change as for a large one.
- **Mount** is text first: 60 % of the layout is shaping and line breaking in the
  text server of Godot. Browsers keep the glyphs of words they have seen; here the
  same word on 143 buttons is shaped 143 times. Then comes the script, and
  then the paint. Boxes far below the window get their drawing commands after the
  picture is out, see [Scroll](css-engine.md#scroll-works).
- **Unmount** was the release of drawings, boxes and paragraphs. The engine now frees
  them in parts after the picture without them is drawn, so a key does not wait for it.
  See [the element interface](css-engine.md#writes-changebatch-works).
- **At rest** Godot draws 60 frames in a second whether or not something changed.
  New projects do not, see [Draw Only What Changed](#draw-only-what-changed). The
  tables show Godot without that setting. `--engines godot,godot-low --phases idle`
  compares the two: 431 million instructions in a second become 25, 9.2 % of a core
  become 1.3 %, and 286 MB become 169 MB (three processes each).
- **A key** costs less work than in the browsers. The time to the end of its
  frame is longer because Godot also draws on the main thread. On macOS about
  0.9 ms of that is a wait: the desktop version of the Compatibility renderer asks
  the graphics driver for the time in every frame. It does not on Android.

Scrolling is not in this comparison.

### Where The Memory Goes

The `list` page at rest, in MB, from `footprint` of macOS. This is a start without
the steps of the test. After all of them it is about 30 MB more. In the same test
Blink has 135 MB and WebKit 82 MB, so vue-godot still needs more than both.

|                                                | draws every frame | draws only what changed |
| ---------------------------------------------- | ----------------- | ----------------------- |
| kept by the graphics driver                    | 122               | 18                      |
| textures and buffers                           | 16                | 9                       |
| pictures of the window                         | 29                | 23                      |
| allocated by Godot, the page and macOS         | 97                | 97                      |
| rest                                           | 22                | 16                      |
| **all**                                        | **286**           | **163**                 |
| for comparison: a Godot app that shows nothing | 245               | 124                     |

The driver takes its 122 MB while it draws, and gives them back some seconds after
the last frame. An app with something that always moves keeps them.

Of the allocated memory, by the code that asked for it (one process):

|                                                                          | MB  |
| ------------------------------------------------------------------------ | --- |
| Godot itself, about half of it for the tables of its classes and methods | 59  |
| JavaScript: the heap, the code and the bindings                          | 15  |
| text and drawing objects of Godot for the CSS engine                     | 14  |
| graphics driver                                                          | 6   |
| macOS                                                                    | 6   |
| CSS engine                                                               | 4   |

Two things are not in this page and can cost more than all of it:

- **The renderer.** The same empty app takes 245 MB with Compatibility, 532 MB
  with Mobile and 529 MB with Forward+, or 124, 336 and 362 MB when it draws only
  what changed (median of three processes, macOS). See [The Renderer](#the-renderer).
- **Chinese text.** On macOS the first Chinese character adds 14 MB, and each other
  weight 14 MB more. The font file of the system has 75 MB for four languages in
  six weights, and the engine reads the weights that a page uses. A page with all
  six needs 85 MB, more than the file, because the weights share small tables. On
  Android the letters of all languages are the same bytes, and the engine reads
  the whole file, 32 MB.

### On Android

```bash
node scripts/bench-webview-android.mjs --build-only
node scripts/bench-webview-android.mjs --serial <id>
```

The first command builds two release APKs: vue-godot, and the smallest app around
the WebView of the system. The second installs both, runs them in turns, prints
the tables and removes both. `--installed` leaves the installation to you.
Android tells the processor time of a process but not its instructions.

**Speed of the steps: no conclusion.** Three rounds in the emulator (Android 16,
arm64, on a Mac with other work) did not agree. The same step of the same engine
took up to five times as long in one round as in another. An emulator would not
tell the speed of a phone in any case: see [On A Phone](#on-a-phone).

Two results hold although the numbers vary. These are ranges, with and without
Vapor, not medians:

|                                                    | vue-godot     | WebView of the system |
| -------------------------------------------------- | ------------- | --------------------- |
| from the start of the process to the first content | 2.3 to 3.4 s  | 0.3 to 0.8 s          |
| memory (PSS) after the first content of `list`     | 158 to 171 MB | 139 to 149 MB         |
| memory after all steps of `mixed`                  | 184 to 209 MB | 232 to 334 MB         |

The starts are the ones of a calm emulator, eight for each side. In the busy rounds
a start of either side took up to 37 s.

About 1.9 s of a start of vue-godot is the emulator: Godot keeps its compiled
shaders for the next start, but the graphics driver of the emulator gives it
nothing to keep. Godot then warns `Failed to load cached shader, recompiling`, and
an app without any page needs the same 1.9 s. The rest is about 0.5 s, as long as
the WebView needs. A phone compiles the shaders at the first start of an
installation: [on a phone](#on-a-phone) that start took 1.2 s, and the later ones 0.6 s.

vue-godot needs a little more memory at first, and less than the WebView after
some work.

## Compared With Other Frameworks

2026-12-28. The tables in the [README](../README.md#compared-with-other-frameworks) come from here. We maintain
vue-godot and measured everything ourselves. Each value is the median of the processes, with the lowest and the
highest one behind it. Lower is better everywhere.

### On A Mac

The page `list` of [the race with a WebView](#compared-with-a-webview), 143 rows of 7 elements, also written for
[NSH](https://nsh.dev) 0.11.0 and [PocketJS](https://github.com/pocket-nexus/pocketjs) 0.18.0. Like vue-godot, both run
their scripts with QuickJS and lay out with Taffy. Neither has a DOM or a cascade, so the Vue page cannot run there.

```bash
GODOT_BIN=<Godot> GODOT_JS_RUNTIME=<addons/godot_js_runtime of a release> \
CHROME_BIN=<Chrome for Testing> node scripts/bench-rivals.mjs
```

[`test/fixtures/rival-bench`](../test/fixtures/rival-bench/README.md) says what has to be there first, where each number
starts and ends, and how the pages differ.

- MacBook with an M3 Pro, macOS 26. Three processes for each cell, in turns, each with 20 warm rounds and then 30 to 40
  changes of each kind. The load was 2 to 16 on 12 cores, from other programs.
- vue-godot is what was published as `v0.0.14`: the npm packages, `vuegodot_css` 0.0.14, `vuegodot_desktop` 0.0.8 and
  godot-js-runtime 0.4.1. It uses Vue 3.5.47 with the virtual DOM. PocketJS was measured with its default, Solid, and with Vue Vapor.
- Newer versions of vue-godot and NSH 0.11.1 are not measured.

Million instructions of all threads and processes for one change, without what the app uses at rest:

|                 | mount and unmount | one class        | theme            | 50 texts         | reverse          |
| --------------- | ----------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| vue-godot       | 80.0 (78.4–80.3)  | 38.4 (38.4–38.4) | 52.1 (52.0–52.4) | 47.7 (47.4–47.8) | 52.0 (52.0–52.0) |
| Blink           | 65.1 (65.1–65.4)  | 9.89 (9.13–27.1) | 166 (165–166)    | 30.9 (30.3–33.5) | 121 (119–122)    |
| WebKit          | 138 (137–138)     | 10.3 (9.86–12.0) | 209 (209–210)    | 58.1 (57.8–58.2) | 250 (249–250)    |
| NSH             | 269 (269–270)     | 2.03 (2.03–2.04) | 116 (116–116)    | 10.1 (10.1–10.2) | 142 (142–142)    |
| PocketJS, Solid | 127 (127–127)     | 21.3 (20.9–21.4) | 85.9 (85.8–86.6) | 41.9 (41.7–42.0) | 46.7 (46.5–46.8) |
| PocketJS, Vue   | 430 (429–430)     | 24.7 (24.7–25.0) | 248 (247–248)    | 49.3 (49.2–50.1) | 49.6 (49.4–49.9) |

Both projects recommend something else for long lists, which makes only the rows near the visible part. It answers
another question, so it has a table of its own:

|                                    | mount and unmount | one class        | theme            | 50 texts         | reverse          |
| ---------------------------------- | ----------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| NSH, `Scroll`                      | 59.5 (59.5–59.5)  | 0.43 (0.43–0.43) | 38.2 (38.0–38.4) | 6.38 (6.38–6.39) | 125 (125–125)    |
| NSH, `List`                        | 92.2 (92.2–92.4)  | 0.59 (0.59–0.60) | 50.4 (50.3–50.4) | 8.99 (8.98–9.03) | 24.9 (24.9–25.0) |
| PocketJS, `VirtualList` with Solid | 17.4 (17.3–17.4)  | 1.25 (1.18–1.29) | 11.4 (11.3–11.6) | 9.33 (9.24–9.55) | 11.6 (11.6–11.8) |

At rest the page is open and nothing changes for 5 seconds:

|                                  | million instructions in a second | memory 500 ms after the first page, MB | memory at rest, MB | app, MB |
| -------------------------------- | -------------------------------- | -------------------------------------- | ------------------ | ------- |
| vue-godot, low processor mode    | 13.3 (13.0–13.6)                 | 354 (350–355)                          | 175 (175–175)      | 79.1    |
| vue-godot, without this mode     | 378 (377–451)                    | 364 (364–364)                          | 292 (292–292)      | 79.1    |
| Blink                            | 9.77 (5.22–25.3)                 | 348 (346–349)                          | 142 (141–144)      | –       |
| WebKit                           | 5.95 (5.51–6.19)                 | 197 (193–199)                          | 79.0 (78.7–79.0)   | –       |
| NSH, after all steps             | 0.11 (0.09–0.12)                 | 35.3 (35.2–35.5)                       | 45.8 (43.8–47.4)   | 28.2    |
| PocketJS, Solid, after all steps | 171 (164–173)                    | 237 (237–243)                          | 58.0 (57.9–58.1)   | 10.9    |
| PocketJS, Vue, after all steps   | 170 (167–172)                    | 249 (248–254)                          | 74.4 (74.0–74.6)   | 11.1    |

What is not equal:

- **Memory depends on what ran before.** vue-godot, Blink and WebKit only started and then rested. After all
  steps Blink has 182 MB, WebKit 113 and vue-godot without the low processor mode 296.
- **The steps of vue-godot ran without the low processor mode**, which new projects have on. In this mode Godot draws only
  when something changes, and the test waits for a frame after each step. The instructions of the steps in this mode are not measured.
- **NSH needs more than its number says.** The window server of macOS puts its layers together, and nobody can count
  that for one app. To a smaller part that is also true for WebKit.
- **The pages are not equal to the pixel.** PocketJS has no ellipsis and no semibold face, for example.
- Electron, Tauri, MyGo and GPUI themselves are not measured, and React Native only [on a phone](#on-a-phone). Blink is the
  engine of Electron, and WebKit is the one of Tauri and of web pages in MyGo on a Mac. What these frameworks add is not in the numbers.

### On A Phone

A phone with Android 11, an Adreno 650 and a display of 1080 × 2340 pixels with 90 Hz. vue-godot is commit b8693627 with
`vuegodot_css` 0.0.16. The other side is the same page in an app of [Capacitor](https://capacitorjs.com) 9.2.1 without
the components of Ionic, and in Chrome 159.

**The web view decides what Capacitor can show.** The one of this phone is Chromium 75 from 2019. There the page stayed white,
because the scripts are too new. Compiled down for Chromium 75 it runs, but spacing and colors were wrong. vue-godot
brings its engine, so it showed the page as it is. A phone with a web view that is up to date is closer to Chrome 159, which got
the same files as vue-godot.

Milliseconds of the main thread for one change, hot, with the drawing of Godot. vue-godot ran in turns with each of
the two, so it has two columns, with three processes for each cell:

|                  | vue-godot        | Chrome 159       | vue-godot        | Capacitor, Chromium 75 |
| ---------------- | ---------------- | ---------------- | ---------------- | ---------------------- |
| list: mount      | 34.7 (34.4–36.9) | 24.7 (24.5–24.8) | 30.1 (29.5–30.2) | 56.2 (56.0–57.8)       |
| list: one class  | 9.22 (9.18–9.27) | 2.38 (2.34–2.43) | 10.5 (10.4–10.6) | 3.10 (3.00–3.20)       |
| list: 50 texts   | 10.2 (10.0–10.3) | 10.1 (10.1–10.1) | 8.78 (8.75–8.86) | 22.2 (22.1–22.6)       |
| list: theme      | 10.5 (10.2–11.8) | 32.5 (32.0–32.6) | 9.38 (9.33–9.69) | 50.5 (50.3–51.3)       |
| list: reverse    | 14.2 (13.9–14.6) | 26.1 (26.1–26.2) | 11.9 (11.6–11.9) | 60.8 (60.6–61.1)       |
| list: unmount    | 5.07 (4.47–5.79) | 2.58 (2.55–2.64) | 3.58 (2.49–3.68) | 6.10 (6.10–6.20)       |
| mixed: mount     | 38.2 (37.6–39.0) | 20.8 (20.1–20.9) | 31.7 (31.2–32.5) | 50.6 (49.8–50.8)       |
| mixed: one class | 9.43 (8.84–10.6) | 2.34 (2.26–2.36) | 8.55 (8.24–9.10) | 2.80 (2.60–2.80)       |
| mixed: 50 texts  | 6.67 (6.66–6.75) | 6.47 (6.23–6.49) | 5.98 (5.97–6.04) | 12.8 (12.7–13.1)       |
| mixed: theme     | 12.6 (12.4–13.1) | 18.9 (18.5–19.2) | 11.4 (10.9–11.9) | 44.4 (44.3–44.5)       |
| mixed: reverse   | 12.9 (12.7–12.9) | 20.0 (20.0–20.1) | 11.2 (11.1–12.0) | 49.9 (49.8–50.4)       |
| mixed: unmount   | 10.8 (10.2–11.3) | 2.10 (2.05–2.11) | 5.57 (3.87–6.01) | 6.00 (6.00–6.00)       |

The rest is about the app, so Chrome has no part in it:

|                                                              | vue-godot        | Capacitor, Chromium 75 |
| ------------------------------------------------------------ | ---------------- | ---------------------- |
| first start after the installation, to the first content, ms | 1227 (1217–1252) | 379 (374–393)          |
| later starts, to the first content, ms                       | 594 (547–1251)   | 374 (356–395)          |
| memory at rest, MB                                           | 217 (216–229)    | 170 (169–176)          |
| processor at rest, % of one core                             | 3.57 (3.37–3.96) | 1.98 (1.78–2.58)       |
| dropped frames, scrolling with a finger                      | 0 of 3390        | 3 of 3287              |
| APK, MB                                                      | 40.2             | 1.3                    |

- vue-godot is at rest in the low processor mode and had only started. Capacitor had done the steps before. Without this
  mode vue-godot needs 269 MB and 21 % of one core.
- The script behind it is `scripts/bench-webview-android.mjs`. Two changes are not in the repository: the app of Capacitor
  in place of the small one, and the page in Chrome.
- One phone is one phone. iPhones and the components of Ionic are not measured.

**React Native**, on the same phone on 2026-12-29: version 0.89.1 with its New Architecture and Hermes, the template of a new
project as a release build, and the same list written again in React. vue-godot is commit e0367d0f with `vuegodot_css` 0.0.18 and ran
in turns with it, three processes each. Milliseconds in which the threads of the script and of the page worked for one change, hot. For
vue-godot that is one thread, with the drawing of Godot:

|                 | vue-godot        | React Native     |
| --------------- | ---------------- | ---------------- |
| list: mount     | 28.2 (28.0–28.5) | 153 (152–154)    |
| list: one class | 8.96 (8.94–9.25) | 11.2 (11.0–11.3) |
| list: 50 texts  | 9.63 (9.62–9.95) | 24.0 (23.8–25.2) |
| list: theme     | 5.95 (5.87–6.13) | 120 (119–121)    |
| list: reverse   | 13.0 (12.9–13.4) | 65.7 (65.6–67.2) |
| list: unmount   | 5.47 (3.84–5.94) | 27.9 (27.3–31.0) |

Processor time of all threads of the app for one change, with the frames between the changes. vue-godot draws all the time here, and
React Native only when something changes:

|                         | vue-godot        | React Native     |
| ----------------------- | ---------------- | ---------------- |
| list: mount and unmount | 31.8 (31.5–32.3) | 144 (144–146)    |
| list: one class         | 22.5 (22.5–22.8) | 23.3 (23.3–24.0) |
| list: 50 texts          | 25.0 (25.0–26.0) | 49.3 (49.0–49.5) |
| list: theme             | 36.0 (35.7–36.7) | 132 (131–132)    |
| list: reverse           | 27.3 (27.0–27.3) | 71.7 (71.3–72.7) |

The app:

|                                                              | vue-godot        | React Native     |
| ------------------------------------------------------------ | ---------------- | ---------------- |
| first start after the installation, to the first content, ms | 1236 (1208–1254) | 496 (494–497)    |
| later starts, to the first content, ms                       | 593 (547–1206)   | 491 (482–506)    |
| memory at rest after a start, MB                             | 225 (224–233)    | 103 (103–107)    |
| memory at rest after all steps, MB                           | 264 (247–265)    | 228 (226–234)    |
| processor at rest, % of one core                             | 3.76 (3.36–3.77) | 4.14 (3.75–4.35) |
| dropped frames, scrolling with a finger                      | 0 of 3392        | 0 of 3141        |
| APK, MB                                                      | 40.2             | 18.4             |

- **All 143 rows exist on both sides.** React Native recommends `FlatList` for long lists, which builds only the rows near the
  screen. The scroll test uses it for two of its three lists, where vue-godot also builds only those rows.
- A row in React is a component with `memo`, so one changed row renders one row. The colors are in a context, because React Native
  has no variables for them, so each row renders again for another theme. In CSS that is one class.
- The text `Open` has an `onPress`. In another run it was a `Pressable` with a text in it: a mount took 157 ms instead of 144, and the
  theme 118 ms instead of 108. The app compiled with `cmd package compile -m speed` was not faster than as the installer leaves it.
- The memory after a start and the processor at rest are those of vue-godot in the low processor mode. The memory after all steps is
  without it.
- The scripts are `scripts/bench-react-native-build.mjs`, `scripts/bench-webview-android.mjs` and
  `packages/dom/scripts/scroll-device.sh`. [What starts and what ends each number](../test/fixtures/rival-bench/react-native/README.md).

## Bundle And Build Hygiene

- Keep `godot` external in Vite output.
- Keep `vue` aliased to `@vue/runtime-core` so the DOM renderer is not bundled.
- Keep generated chunk names stable under `dist/chunks/`.
- Run `npm run build` before export; Godot loads `dist/app.js`.
- Avoid adding broad dependencies for small helpers inside package code.
- Prefer direct Godot resources for heavy runtime assets instead of large
  JavaScript literals.

Use `npm run check` before merging performance-sensitive changes. It builds all
packages and demo apps, runs package tests, and exercises generated project
smoke flows.

When benchmark budgets need to change, update
`scripts/performance-benchmarks.mjs` and explain the target machine or CI
reason in the same change.
