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

![The same app on Windows, macOS, Android and iOS: planets in 3D, tabs, a slider, a button, and a dark and a light look](./intro-medias/demo.gif)

One [`App.vue`](./apps/planets-demo/vue/src/App.vue) runs on Windows, macOS, Android and
iOS. The interface is made of HTML-like components, and the planets are Godot 3D nodes in a
Vue template.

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

## Compared with other frameworks

Vue Godot is for apps where the interface and a Godot scene belong together: games, 3D
characters, 3D viewers, screens inside a 3D world. For an ordinary app without 3D,
Electron, Tauri, Capacitor and React Native are the mature choices.

| Framework                                                  | You write the interface in                                      | Who draws it                                   | Platforms                                                                                         | 3D                       | Screen readers                    |
| ---------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------ | --------------------------------- |
| **Vue Godot**                                              | Vue, with Godot nodes or with web templates and CSS (prototype) | Godot, or our CSS engine inside Godot          | macOS, Windows, Linux, Android, iOS, web. Web templates: macOS, Windows, Linux, Android, iOS, web | Godot, in the same scene | Only for Godot nodes, set by hand |
| [Electron](https://www.electronjs.org/docs/latest/)        | Any web framework                                               | Its own Chromium                               | macOS, Windows, Linux                                                                             | WebGL, WebGPU            | Yes                               |
| [Tauri](https://v2.tauri.app/start/)                       | Any web framework                                               | The web view of the system                     | macOS, Windows, Linux, iOS, Android                                                               | WebGL                    | Through the web view              |
| [Capacitor](https://capacitorjs.com/docs), also with Ionic | Any web framework                                               | The web view of the system                     | iOS, Android, web                                                                                 | WebGL                    | Through the web view              |
| [React Native](https://reactnative.dev), also with Expo    | React                                                           | The native views of the system                 | iOS, Android; macOS, Windows, web and TV from other projects                                      | Libraries: WebGL, WebGPU | Yes                               |
| [MyGo](https://github.com/egoist/mygo)                     | Any web framework, or Go                                        | The web view of the system, or MyGo on the GPU | macOS, Windows, Linux, iOS, Android; web for its own UI                                           | WebGL in a web page      | Yes                               |
| [GPUI](https://github.com/zed-industries/gpui)             | Rust                                                            | GPUI on the GPU                                | macOS, Windows, Linux, FreeBSD, web; iOS is experimental                                          | –                        | Yes                               |
| [NSH](https://github.com/longbridge/nsh)                   | Its own TSX, or Rust                                            | The native views of the system                 | iOS, Android, macOS, Windows, Linux, web, terminal                                                | –                        | Yes                               |
| [PocketJS](https://github.com/pocket-nexus/pocketjs)       | Solid, or others with an adapter                                | Its Rust core                                  | macOS, browsers, iOS, PSP, PS Vita and other small devices                                        | Over its own 3D scenes   | –                                 |

From the documentation of each project on 2026-12-28, React Native on 2026-12-29; `–` means that
we found nothing about it there. Vue Godot has no builds for game consoles, and nobody has tested it on one.

### Benchmarks

We maintain Vue Godot and measured this ourselves. The page is a list of 143 rows with 7
elements each. **Lower is better**, and the best number of a row is bold.

On a MacBook with an M3 Pro, 2026-12-28. Vue Godot and the two browser engines run the same Vue
page. NSH and PocketJS cannot, so the page was written again for each. The versions are Vue Godot 0.0.14,
NSH 0.11.0 and PocketJS 0.18.0:

|                                 | Vue Godot | Chromium | WebKit | NSH      | PocketJS, Solid | PocketJS, Vue |
| ------------------------------- | --------- | -------- | ------ | -------- | --------------- | ------------- |
| Build the page and remove it ¹  | 80.0      | **65.1** | 138    | 269      | 127             | 430           |
| Change one class ¹              | 38.4      | 9.89     | 10.3   | **2.03** | 21.3            | 24.7          |
| Change 50 texts ¹               | 47.7      | 30.9     | 58.1   | **10.1** | 41.9            | 49.3          |
| Switch between light and dark ¹ | **52.1**  | 166      | 209    | 116      | 85.9            | 248           |
| Reverse the list ¹              | 52.0      | 121      | 250    | 142      | **46.7**        | 49.6          |
| At rest, for each second ¹      | 13.3      | 9.77     | 5.95   | **0.11** | 171             | 170           |
| Memory after the first page, MB | 354       | 348      | 197    | **35.3** | 237             | 249           |
| Memory at rest, MB ²            | 175       | 142      | 79.0   | **45.8** | 58.0            | 74.4          |
| Size of the app, MB             | 79.1      | –        | –      | 28.2     | **10.9**        | 11.1          |

¹ Million processor instructions, which hardly depend on what else the computer does.
² NSH and PocketJS had done all steps before, the others only started.

- Electron brings Chromium. Tauri and the web pages of MyGo use WebKit on a Mac. We did not
  measure these frameworks themselves, nor GPUI. React Native is only measured on the phone below.
- Vue Godot is good at large changes and bad at small ones: Vue compares the whole list to change
  one class. From a key to its picture that takes 4.8 ms, and 2.2 ms in Chromium.
- At rest and for its memory, Vue Godot draws only when something changes, as new projects do. The
  changes were measured without this mode.

On a phone with Android 11, an Adreno 650 and a 90 Hz display, 2026-12-28. Capacitor uses the web view of
the phone, here Chromium 75 from 2019, so the steps are compared with Chrome 159 instead. React Native is
0.89.1 as a release build, with the same list written again in React:

|                                        | Vue Godot | React Native ¹ | Web       | Which web     |
| -------------------------------------- | --------- | -------------- | --------- | ------------- |
| Build the list, ms                     | 34.7      | 153            | **24.7**  | Chrome 159    |
| Change one class, ms                   | 9.22      | 11.2           | **2.38**  | Chrome 159    |
| Change 50 texts, ms                    | 10.2      | 24.0           | 10.1      | Chrome 159    |
| Switch between light and dark, ms      | **10.5**  | 120            | 32.5      | Chrome 159    |
| Reverse the list, ms                   | **14.2**  | 65.7           | 26.1      | Chrome 159    |
| First start after the installation, ms | 1227      | 496            | **379**   | Capacitor 9.2 |
| Later starts, ms                       | 594       | 491            | **374**   | Capacitor 9.2 |
| Dropped frames while scrolling         | 0 of 3390 | 0 of 3141      | 3 of 3287 | Capacitor 9.2 |
| Memory at rest, MB ²                   | 217       | **103**        | 170       | Capacitor 9.2 |
| Size of the APK, MB                    | 40.2      | 18.4           | **1.3**   | Capacitor 9.2 |

¹ Measured on 2026-12-29 in turns with Vue Godot, whose steps were faster that day than in this table. All 143
rows exist on every side; the `FlatList` of React Native would build only those near the screen.
² Vue Godot and React Native had only started, Capacitor had done all steps before.

[How we measured, with all ranges and what is not equal](./docs/performance.md#compared-with-other-frameworks).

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
| [godot-js-runtime](./packages/godot-js-runtime/README.md)      | Native GDExtension for JavaScript in official Godot         |
| [`@vue-godot/runtime-tscn`](./packages/runtime-tscn/README.md) | Render Vue components into the Godot scene tree             |
| [`@vue-godot/html`](./packages/html/README.md)                 | Use HTML-like components backed by Godot nodes              |
| [`@vue-godot/css`](./packages/css/README.md)                   | Style Godot apps with a native CSS engine (prototype)       |
| [`@vue-godot/dom`](./packages/dom/README.md)                   | Run Vue web templates on the native CSS engine (prototype)  |
| [`@vue-godot/ui`](./packages/ui/README.md)                     | Native first base components: page stack, tabs, lists       |
| [`@vue-godot/browser`](./packages/browser/README.md)           | Use browser-like APIs such as `fetch`, `URL`, and `history` |
| [`@vue-godot/webrtc`](./packages/webrtc/README.md)             | WebRTC with `RTCPeerConnection`                             |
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
- [`apps/planets-demo`](./apps/planets-demo) — the app in the picture above: one
  component for phones and desktop windows, with a 3D scene behind it
- [`apps/screen-3d-demo`](./apps/screen-3d-demo) — a room with two screens to click
  and type on: one of Godot nodes, one with a web page
- [`apps/desktop-companion-demo`](./apps/desktop-companion-demo) — a transparent
  desktop window with a 3D character, tray menu, and browser sign-in
- [`apps/android-demo`](./apps/android-demo) — every service of
  `@vue-godot/android`, and in-app updates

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
- [Hot update during development](./docs/hot-update.md) and
  [in-app updates](./docs/in-app-updates.md)
- [CSS engine](./docs/css-engine.md) and [DOM subset](./docs/dom.md) for web templates
- [Permissions and exports](./docs/permissions.md) and
  [native plugins](./docs/plugins.md)
- [Routing](./docs/routing.md) and [migration](./docs/migration.md)
- [Screens in the 3D world](./docs/screen-3d.md)
- Platform guides for [desktop](./docs/platforms/desktop.md),
  [Android](./docs/platforms/android.md), and [iOS](./docs/platforms/ios.md)
- [Performance](./docs/performance.md) and
  [troubleshooting](./docs/troubleshooting.md)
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

[MIT](./LICENSE). Third-party code, data and fonts keep their own licenses, in the files next to them.
