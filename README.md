# Vue Godot

Write native apps and Godot game UI using Vue.js.

> Its JavaScript runtime, godot-js-runtime (released until 0.0.2 under the
> name GodotJS), is based on [GodotJS](https://github.com/godotjs/GodotJS) by
> huliangjie and the GodotJS contributors. It is a modified, independent
> variant maintained here, not the GodotJS project. See
> [Install godot-js-runtime in any Godot project](#install-godot-js-runtime-in-any-godot-project)
> for the credits.

```vue
<template>
  <HBoxContainer>
    <Button text="Add one" @pressed="increment"></Button>
    <Label :text="`Count: ${count}`"></Label>
  </HBoxContainer>
</template>

<script setup lang="ts">
import { ref } from 'vue'

const count = ref(0)

const increment = () => {
  count.value += 1
}
</script>
```

![Vue Godot demo](./intro-medias/demo.gif)

Vue Godot renders Vue Single File Components into Godot's native scene tree.
Use Godot nodes directly or use HTML-like components backed by Godot controls.

## Start a project

Create a native app:

```bash
npx vue-godot create app my-app
```

Create game UI:

```bash
npx vue-godot create game-ui my-hud
```

Both profiles scaffold the same Vue + Godot foundation: `app` starts with
application-oriented UI that demonstrates storage, network state, and native
capability adapters, while `game-ui` starts with a HUD-oriented screen of
health, actions, and session controls. Choose either as a starting point—the
difference is the starter content, not a runtime limitation.

Install godot-js-runtime, then install the Vue packages and start the build:

1. Download `godot-js-runtime-v<version>.zip` from the latest
   [godot-js-runtime GitHub release](https://github.com/portwatcher/vue-godot/releases).
2. Extract it at the project root. The result must include
   `addons/godot_js_runtime/godot_js_runtime.gdextension`.
3. Run:

```bash
cd my-app # or my-hud
npm install
npm run dev
```

Open `project.godot` in an
[official Godot editor](https://godotengine.org/download/) and press **F5**.
While `npm run dev` runs, each saved `.vue` file shows in the running app, and its
state stays when Vue can keep it: see [hot update](./docs/hot-update.md).
Run `npm run build` before you export. godot-js-runtime is a native add-on, not an npm
package; Vue Godot never downloads, upgrades, or removes it.

The `app` profile includes HTML-like components, browser APIs, and native
capability adapters. Add only the starters you need:

```bash
npx vue-godot create app my-app --router --storage --network --device-api
```

For a minimal project using Godot nodes directly, run:

```bash
npx vue-godot create my-game
```

Add `--html` to include components such as `<Div>`, `<Img>`, `<Button>`, and
`<Input>`.

### Add Vue to an existing Godot project

```bash
cd my-existing-godot-project
npx vue-godot integrate --html
npm install
npm run gen:types
npm run dev
```

## Write Vue components

Godot node classes work as Vue component tags:

```vue
<template>
  <HBoxContainer>
    <Button text="Add one" @pressed="increment"></Button>
    <Label :text="`Count: ${count}`"></Label>
  </HBoxContainer>
</template>

<script setup lang="ts">
import { ref } from 'vue'

const count = ref(0)

const increment = () => {
  count.value += 1
}
</script>
```

With `--html`, familiar HTML-like components render to Godot nodes too:

```vue
<Div :style="{ flexDirection: 'row', gap: 12 }">
  <Span>Count: {{ count }}</Span>
  <Button @click="increment">Add one</Button>
</Div>
```

Both styles can be used in the same template.

## Install godot-js-runtime in any Godot project

godot-js-runtime is the standalone JavaScript GDExtension for unmodified official Godot.
It is a Godot product in its own right; Vue Godot is a separate, optional npm
framework that runs on it.

> **Origin and credits.** godot-js-runtime (released until 0.0.2 under the
> name GodotJS) is based on [GodotJS](https://github.com/godotjs/GodotJS), the
> TypeScript and JavaScript support for Godot 4 by huliangjie and the
> [GodotJS contributors](https://github.com/godotjs/GodotJS/graphs/contributors),
> published under the MIT licence. Vue Godot ran on GodotJS builds until August
> 2026; this runtime keeps GodotJS conventions: the `godot` module that scripts
> import Godot classes from, default-exported script classes, and a
> compatibility subset of the `godot-jsb` module. It is a modified, independent
> variant maintained in this repository: a GDExtension for unmodified Godot
> built on QuickJS-ng and godot-cpp. It is not the GodotJS project and is not
> endorsed by it, and its 0.0.x versions are not GodotJS versions. Thank you to
> the GodotJS authors and contributors. The GodotJS licence ships in
> `addons/godot_js_runtime/licenses/GodotJS-MIT.txt`; see
> [third-party notices](./packages/godot-js-runtime/THIRD_PARTY_NOTICES.md).

Download the universal `godot-js-runtime-v*.zip` from
[GitHub Releases](https://github.com/portwatcher/vue-godot/releases) and extract
it at the project root:

```text
your-project/
├── addons/
│   └── godot_js_runtime/
│       ├── godot_js_runtime.gdextension
│       ├── bin/                 # all supported platform libraries
│       └── typings/             # standalone TypeScript declarations
└── project.godot
```

Projects that use GodotJS 0.0.x (`addons/godotjs`) extract the new ZIP and
run `npx vue-godot integrate --migrate-runtime`; see
[From GodotJS 0.0.x](./packages/godot-js-runtime/README.md#from-godotjs-00x).

Commit the complete `addons/godot_js_runtime` directory. Do not install godot-js-runtime with
npm, and do not copy only the current desktop library: the same add-on bundle
contains debug and release binaries for macOS, Windows, Linux, Android, iOS,
and Web. Standalone TypeScript projects include
`addons/godot_js_runtime/typings/index.d.ts`; Vue projects run `npm run gen:types` for
project declarations.

Vue Godot follows the latest stable Godot minor release, currently 4.8; older
versions are not supported. A daily workflow discovers
official checksummed editor and export-template assets, runs stock-engine smoke
tests plus the complete six-platform debug/release export matrix, and publishes
a versioned universal GDExtension ZIP only when every gate passes. See the
[godot-js-runtime developer guide](./packages/godot-js-runtime/README.md) for native
builds, exports, and platform constraints.

## Packages

| Package                                                        | Purpose                                                     |
| -------------------------------------------------------------- | ----------------------------------------------------------- |
| [GodotJS](./packages/godot-js-runtime/README.md)               | Native GDExtension for JavaScript in official Godot         |
| [`@vue-godot/runtime-tscn`](./packages/runtime-tscn/README.md) | Render Vue components into the Godot scene tree             |
| [`@vue-godot/html`](./packages/html/README.md)                 | Use HTML-like components backed by Godot nodes              |
| [`@vue-godot/css`](./packages/css/README.md)                   | Style Godot apps with a native CSS engine (prototype)       |
| [`@vue-godot/dom`](./packages/dom/README.md)                   | Run Vue web templates on the native CSS engine (prototype)  |
| [`@vue-godot/browser`](./packages/browser/README.md)           | Use browser-like APIs such as `fetch`, `URL`, and `history` |
| [`@vue-godot/webrtc`](./packages/webrtc/README.md)             | WebRTC with `RTCPeerConnection`, on macOS and Android       |
| [`@vue-godot/intl`](./packages/intl/README.md)                 | Format numbers, dates, and lists with `Intl`                |
| [`@vue-godot/device`](./packages/device/README.md)             | Register typed native capability adapters                   |
| [`@vue-godot/desktop`](./packages/desktop/README.md)           | Desktop windows, click passthrough, tray, browser sign-in   |
| [`@vue-godot/android`](./packages/android/README.md)           | Android sign-in pages, links, secure storage, insets, back  |
| [`@vue-godot/ios`](./packages/ios/README.md)                   | The same services on iOS                                    |
| [`@vue-godot/updater`](./packages/updater/README.md)           | Update an installed app with signed packs                   |
| [`@vue-godot/cli`](./packages/cli/README.md)                   | Create projects, integrate Vue, and generate types          |
| [`vue-godot`](./packages/vue-godot/README.md)                  | Run the CLI with `npx vue-godot`                            |

## Examples

- [`apps/godot-js-runtime-demo`](./apps/godot-js-runtime-demo) — standalone TypeScript on
  official Godot, with no Vue dependency
- [`apps/native-app-demo`](./apps/native-app-demo) — routing, storage, network,
  permissions, and device APIs
- [`apps/game-ui-demo`](./apps/game-ui-demo) — HUD, input, media, settings, and
  inventory
- [`apps/html-demo`](./apps/html-demo) — HTML-like components and browser APIs
- [`apps/screen-3d-demo`](./apps/screen-3d-demo) — a room with two screens to click
  and type on: one of Godot nodes, one with a web page

Smaller examples cover Vue events, `v-model`, template refs, lifecycle hooks,
and node ordering under [`apps`](./apps). See the
[example app criteria](./docs/example-apps.md) for maintained coverage.

## Requirements

- Node.js 20 or newer
- Official Godot 4.8 or newer
- godot-js-runtime extracted under `addons/godot_js_runtime`

## Documentation

- [Compatibility](./docs/compatibility.md) and
  [runtime behavior](./docs/runtime.md)
- [Permissions and exports](./docs/permissions.md) and
  [native plugins](./docs/plugins.md)
- [Routing](./docs/routing.md) and [migration](./docs/migration.md)
- [Screens in the 3D world](./docs/screen-3d.md)
- Platform guides for [desktop](./docs/platforms/desktop.md),
  [Android](./docs/platforms/android.md), and [iOS](./docs/platforms/ios.md)
- [Troubleshooting](./docs/troubleshooting.md)
- [Roadmap](./docs/roadmap.md)

## Development

```bash
npm install
npm run build
npm run test
npm run check
```

`npm run check` runs the full local quality gate. Godot smoke tests can use a
specific executable with `GODOT_BIN=/path/to/godot npm run smoke:godot`.

## License

MIT
