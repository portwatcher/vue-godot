# @vue-godot/runtime-tscn

This package is part of the [Vue Godot](../../README.md) project.

It provides a Vue renderer for Godot nodes: Vue components make and change nodes in the scene tree of the running app. It does not read or write `.tscn` files.

See the repository [compatibility checklist](../../docs/compatibility.md) for current renderer support status, platform caveats, and known limits. See [runtime renderer support](../../docs/runtime.md) for supported Vue features and unsupported browser/DOM assumptions.

The renderer runs inside official Godot through the godot-js-runtime GDExtension.
Install godot-js-runtime by extracting its GitHub release ZIP into the Godot project so
that `addons/godot_js_runtime/godot_js_runtime.gdextension` exists. godot-js-runtime is not an npm
dependency.

## Features

- Render Vue components into Godot scene nodes, including node classes of
  other GDExtensions (`<AcmeCharacter>`).
- Manipulate Godot node properties using Vue's reactivity system.
- Hold Godot nodes in plain `ref()`, `reactive()` and template refs: godot-js-runtime
  marks its wrappers raw, so they never become reactive proxies.
- Disconnect Vue-owned signal callables across an entire rendered subtree
  before its Godot nodes are queued for deletion.
- Hide empty Vue text nodes (`createText('')`, used by Vue 3 as Fragment
  start/end anchors for slots, `v-if` templates, and `v-for`) so they do not add
  layout separation or consume cells inside Godot containers (`HFlowContainer`,
  `GridContainer`, `HBoxContainer`, `VBoxContainer`). Updating a text node to
  non-empty text via `setText` makes it visible again.
- Export the `commonJsBundleFormat()` Vite plugin (and the
  `commonJsBundleBanner` it writes) from `@vue-godot/runtime-tscn/bundle-format`
  for Vite/Rollup CommonJS bundles loaded by godot-js-runtime, without loading the
  Godot-backed renderer in Node.

## CommonJS Bundles For godot-js-runtime

godot-js-runtime reads a `.js` file as CommonJS only when it starts with
`/*! godot-js-runtime:format=commonjs */` (after an optional `"use strict";`).
Otherwise it evaluates the file as an ES module, and a CommonJS bundle fails
with `ReferenceError: exports is not defined`. Bundles built before the rename
of GodotJS to godot-js-runtime carry `/*! godotjs:format=commonjs */`;
godot-js-runtime accepts that spelling as well, for good. Add the plugin to the
Vite config of the app:

```ts
import { commonJsBundleFormat } from '@vue-godot/runtime-tscn/bundle-format'

export default defineConfig({
  plugins: [commonJsBundleFormat(), vue()],
  build: { lib: { formats: ['cjs'], fileName: () => 'app.js' /* ... */ } },
})
```

The plugin puts the banner on the first line of every CommonJS chunk after
all other output transforms and shifts source maps by that line. It is
needed from Vite 7 on: Vite 7 library builds drop
`rollupOptions.output.banner` comments (its default
`esbuild.legalComments` is `'none'`). Tests build with Vite 6 and Vite 7.
If another plugin removes the banner afterwards, the build fails with an
explanation instead of producing a bundle that godot-js-runtime cannot load.

| Export                           | Purpose                                                            |
| -------------------------------- | ------------------------------------------------------------------ |
| `commonJsBundleFormat()`         | Vite/Rollup plugin; marks every `cjs` output chunk for godot-js-runtime.    |
| `commonJsBundleBanner`           | The banner text that builds write.                                 |
| `legacyCommonJsBundleBanner`     | The spelling from before the rename; still accepted.               |
| `hasCommonJsBundleBanner(code)`  | True when godot-js-runtime reads `code` as CommonJS (same rule as godot-js-runtime). |
| `withCommonJsBundleBanner(code)` | Adds the banner on its own first line unless it is present.        |

## Precompiled Bytecode

godot-js-runtime can start a bundle without parsing its source. Add the plugin
after `commonJsBundleFormat()`; it writes `app.js.qbc` next to `app.js`, and
the same for every other chunk:

```ts
import { precompiledBytecode } from '@vue-godot/runtime-tscn/bytecode'

export default defineConfig({
  plugins: [commonJsBundleFormat(), precompiledBytecode(), vue()],
})
```

- The build runs the Godot editor headless with the add-on of the project. Set
  `GODOT_BIN` or the option `godot`. Without it the build warns and the app
  compiles its source as before. Watch mode writes no bytecode.
- ES module output (`formats: ['es']`) gets bytecode too and does not need
  `commonJsBundleFormat()`. Choose it for a large app that loads its pages with
  `import()`: each page stays in its own file and takes no memory until the app
  opens it. In one CommonJS bundle, the whole app is in memory from the start.
- Add `*.qbc` to the export filter for non-resource files, next to the filter
  for the `.js` files. The plugin warns about presets that lack it.
- Keep the `.js` files in the export. The runtime uses the source when the
  bytecode was made with another engine version or for another source, and it
  prints a warning.
- One bytecode file is valid on every platform.
- The runtime reads the whole source at the start to compare it with the
  bytecode. For a large bundle that takes longer than to load the bytecode.
  `precompiledBytecode({ source: 'omit' })` leaves a short text in each `.js`
  file, so the app starts sooner, needs less memory and is smaller. Such a
  bundle runs only with the godot-js-runtime version that made the bytecode.
  With another version the start fails with an error that says so. Use it for
  the build that you export, not during development.

| Export                       | Purpose                                                       |
| ---------------------------- | ------------------------------------------------------------- |
| `precompiledBytecode()`      | Vite/Rollup plugin; options `godot`, `project` and `source`.  |
| `compileBytecode(files, …)`  | The same for files that another tool has written.             |
| `bytecodeSuffix`             | `.qbc`                                                        |

## Runtime Diagnostics

The renderer emits `[vue-godot]` warnings for unsupported or rejected host operations:

- Unsupported Vue tags / Godot node classes include the tag name and explain the fallback to a generic `Node`.
- Prop update failures include the prop name and whether Godot rejected reading or writing the value.
- Signal connection failures include the Godot signal name, target node, and original Vue event prop.

Unmount and keyed-removal cleanup walks the removed Godot subtree, disconnects
every callable created for Vue event props, and then queues the nodes for
deletion. This keeps callback roots and object wrappers at their pre-mount
baseline across repeated editor reloads and app remounts.

## Parts Of A Property

A prop name with a colon sets one part of a property: `custom_minimum_size:y`
sets the height and keeps the width. The renderer uses Godot's `set_indexed()`
for such a name, because `Object.set()` ignores it without an error. In a
template, bind it through an object: `v-bind="{ 'custom_minimum_size:y': 56 }"`.

## The Text Of A Field

Each new `text` moves the caret of a `LineEdit` or `TextEdit` to the start and
ends its selection. A `LineEdit` also loses its undo history. So the renderer
writes `text` only when it is news for the field:

- not when it is the text that the field reported last with `@text_changed`.
  The field may have more letters by then, because an update of the app comes
  later;
- not when the field has that text already;
- during a composition of the keyboard, or while the field has letters that it
  has not reported yet, only later, and not at all when the field reports a
  text before.

A field with the focus keeps its caret and scroll position when it gets a text.

## Prop Removal / Unset Semantics

When Vue removes a non-event prop (`next == null` / `undefined`), the renderer treats this as a request to reset the Godot property instead of writing `null`/`undefined` directly.

- On the first non-null assignment for a property, the renderer caches the current value via `get(...)` (when available).
- When that prop is later removed, the renderer restores the cached value via `set(...)`.
- If no cached value is available, the renderer warns and leaves the current value unchanged.
- The `text` of a `LineEdit` or `TextEdit` becomes empty.

Limitations:

- Some Godot properties require type-specific reset values or custom reset APIs. The generic fallback cannot infer those automatically.
- If a property is mutated outside the Vue renderer after the initial cache capture, the cached "default" may no longer represent the desired reset value.
- Cached values are stored as-is; mutable objects/resources may need app-level handling if deep reset semantics are required.

## Installation

```
npm install @vue-godot/runtime-tscn
```

Install godot-js-runtime in the Godot project before mounting the renderer.

`createApp` works as in Vue. Mount the app into a node, here the one with this script:

```ts
import { createApp } from '@vue-godot/runtime-tscn'
import { VBoxContainer } from 'godot'
import App from './App.vue'

export default class Root extends VBoxContainer {
  private app: ReturnType<typeof createApp> | null = null

  _ready() {
    this.app = createApp(App)
    this.app.mount(this)
  }

  _exit_tree() {
    this.app?.unmount()
    this.app = null
  }
}
```
