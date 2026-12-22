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
| Hot reload edit to rebuilt `dist/app.js` | <= 1s starter, <= 3s serious app                                        | app-owned budget                                 | Keep stable chunk names to avoid Godot editor dependency churn.                                                                                          |
| Large list rendering                     | 60 fps target while scrolling                                           | no sustained frame over 33ms                     | Use `<VirtualList>` for large fixed-height lists.                                                                                                        |
| Asset loading for first screen           | critical local assets <= 250ms after mount                              | remote assets async and non-blocking             | Import or preload critical `res://` resources where possible.                                                                                            |
| Repeated mount/unmount                   | 200 cycles <= 1s with no stale rendered children or unfreed descendants | no unbounded memory growth in exported builds    | `npm run bench:performance` enforces the deterministic cleanup budget; app teams should add heap snapshots when hardware-specific memory growth matters. |
| Fetch/WebSocket responsiveness           | app-owned timeout budget                                                | app-owned timeout budget                         | Use abort/timeouts and avoid blocking first render on non-critical network calls.                                                                        |

The official-Godot host gate currently enforces a 250ms first Vue mount, a
500ms runtime/context initialization, a 2s first module evaluation, a 10s cold
process launch to the first rendered frame, and ten serious-demo remount cycles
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
```

Set `GODOT_BIN=/path/to/godot` when the executable is not discoverable. These
smokes catch stale children, missing module imports, unstable chunk paths, and
editor reload behavior. Runtime stress tests and the performance benchmark suite
also cover repeated mount/unmount and keyed navigation stale-node release. They
do not replace release-candidate heap snapshots for apps with hardware-specific
memory budgets.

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
the real GDExtension and serious demo; exported desktop/mobile measurements are
added by the platform release gates because their numbers depend on the target
runner or device.

### GDExtension classes

`npm run bench:extension-classes --workspace=packages/godot-js-runtime --
--godot <Godot> [--godot <Godot>] [--baseline-addon <addons/godot_js_runtime>]`
measures generated-class and reflected-class calls, property reads, object
creation, first use of a class, and runtime start, optionally against another
godot-js-runtime build. It needs the fixture GDExtensions (`build:native -- --fixtures`).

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
