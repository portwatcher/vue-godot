# @vue-godot/dom

A DOM subset for Vue Godot. The templates of a web app and its small DOM code run on the
native CSS engine of [`@vue-godot/css`](../css/README.md), with the stock `vue` package.

> **Prototype.** The package is private and not published. The [design document](../../docs/dom.md)
> has the decisions, the table of DOM members and the known gaps.

## Installation

The package is not on npm. In this repository:

```bash
npm install
npm run build --workspace=packages/css
npm run build --workspace=packages/dom
```

## Quick start

Vue reads `document` once, when it is loaded. So the document has to exist before. With
`@vue-godot/browser`, the order is: browser APIs, DOM, Vue.

```ts
// platform.ts: import this file first
import { installBrowserAPIs } from '@vue-godot/browser'
import { installDom } from '@vue-godot/dom'

installBrowserAPIs()
export const document = installDom()
```

```ts
import { document } from './platform'
import { createApp } from 'vue'
import App from './App.vue'

createApp(App).mount(document.body)
document.attach(host, environment) // an `ElementHost` of @vue-godot/css
```

The DOM uses the `setTimeout` of `@vue-godot/browser`, for example for the `close` event of a dialog.

`attach` can come before or after `mount`. Templates compile as for the web: tags stay plain
elements, and `isNativeTag` and `isCustomElement` keep their defaults.

## Provided APIs

| Export | Description |
|---|---|
| `installDom(target?)` | Creates the document and puts `window`, `document` and the DOM classes on `globalThis` |
| `@vue-godot/dom/install` | A module that calls `installDom()` when it is imported. Exports `document` |
| `document.attach(host, environment?)` | Shows the document in an engine surface |
| `document.detach()` | Destroys the nodes in the engine. The document stays usable |
| `document.setEnvironment(environment)` | Size, theme, motion, pointer: updates the engine, `matchMedia` and `resize` |
| `document.setVisibility(state)` | `visibilityState` and `visibilitychange` |
| `document.onNavigate` | Receives a press on `<a href>` that no listener prevented |
| `Element`, `HTMLDialogElement`, `PointerEvent`, … | The classes that `installDom` makes global |
| `FakeHost` from `@vue-godot/dom/testing` | An `ElementHost` without an engine for unit tests: tree, focus, text, top layer, events |

### HTML text

`innerHTML`, `v-html` and hoisted static content go through a small parser. No script ever runs: `<script>`,
`<style>`, `<iframe>`, `<object>`, `<embed>`, `<base>`, `<link>` and `<meta>` are left out with their content, and so
is every `on…` attribute. The parser does not repair broken markup, and it is no sanitizer for a browser.

## Tests and tools

| Command | Description |
|---|---|
| `npm test` | Unit tests on `FakeHost`. After each step the tree of the engine must equal the document |
| `npm run test:vue -- <vuejs/core checkout>` | The unit tests of `@vue/runtime-dom` on this DOM. `--jsdom` runs them on jsdom, `--verbose` shows the reasons |
| `npm run test:slice` | One Vue page in Chrome and on the engine with real taps and keys: HTML, every box, events and focus after each step |
| `npm run bench` | Cost of the renderers in `godot-js-runtime` |

`test:slice` and `bench` need `GODOT_BIN`, `GODOT_JS_RUNTIME` (an unpacked `addons/godot_js_runtime` of a release) and
the native build of `packages/css`. `test:slice` also needs Google Chrome and the builds of `packages/device` and
`packages/browser`. They run on macOS only for now.

## Requirements

- Vue 3.5
- `godot-js-runtime` 0.2.0 or later, Godot 4.4 or later (tested with 4.8)

## License

MIT
