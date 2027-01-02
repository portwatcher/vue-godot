# @vue-godot/dom

A DOM subset for Vue Godot. The templates of a web app and its small DOM code run on the
native CSS engine of [`@vue-godot/css`](../css/README.md), with the stock `vue` package.

> **Prototype.** The [design document](../../docs/dom.md) has the decisions, the table of DOM members and the known gaps.

## Installation

```bash
npm install @vue-godot/dom vue
```

An app also needs the native add-on of [`@vue-godot/css`](../css/README.md#installation). To build the package in this
repository:

```bash
npm install
npm run build --workspace=packages/device
npm run build --workspace=packages/browser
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
document.attach(host, environment) // a `SurfaceHost` of @vue-godot/css/host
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
| `document.setEnvironment(environment)` | Size, pixel ratio, theme, motion, pointer: updates the engine, `matchMedia` and `resize`. Call it at each change, with the density read anew |
| `new Document()` | A document for a further window. A node that is inserted there moves with its listeners, its text, its pictures and its observers |
| `document.defaultView` | `window` of the document: `innerWidth`, `matchMedia`, `resize` and the other members that depend on it. The rest is `globalThis` |
| `createWindowApp(document, Root, props?)` from `@vue-godot/dom/vue` | `createApp` for a further window: `<Teleport to="body">` and `useWindow()` belong to that window |
| `useWindow()` from `@vue-godot/dom/vue` | In `setup`: `defaultView` of the window that shows the component. In the first window `globalThis` |
| `document.setVisibility(state)` | `visibilityState` and `visibilitychange`. Call it when the app goes to the background and comes back. A hidden page has no focus, so `window` gets `blur` and `focus` too |
| `document.hasFocus()` | Whether the user works in the window of this document. `window` gets `blur` and `focus` when that changes, [as in Chrome](../../docs/dom.md#the-focus-of-the-window) |
| `document.onNavigate` | Receives a press on `<a href>` that no listener prevented, and `window.open`: `{ href, target, download }` |
| `document.handleBack()`, `document.canHandleBack` | The Back button of Android: closes the topmost dialog or list. False when nothing is open |
| `document.platform` | What the platform provides: `loadImage`, `loadAudio`, `loadVideo`, `canPlayVideo`, `playStream`, `pickFiles`, `pickDate`, `pickColor` |
| `document.validationMessage` | `(reason, control) => string \| null`: own or translated texts for form validation |
| `document.menuText` | `(command) => string \| null`: words for `cut`, `copy`, `paste` and `selectAll` in the context menu of text that can be edited and of selected text |
| `getSelection()`, `document.createRange()` | The selected text of the page: ends, text, boxes, and a script can select. See [With a mouse](#with-a-mouse) |
| `contenteditable` | Text that the user edits, enough for editors such as Tiptap: [what works](../../docs/dom.md#editable-elements) |
| `Element`, `HTMLDialogElement`, `PointerEvent`, … | The classes that `installDom` makes global |
| `<godot-view>` | An element that shows its `control`, a Godot `Control` |
| `createImageLoader(options?)` from `@vue-godot/dom/godot` | `platform.loadImage`: worker decoding, sizes, memory and disk cache, also for signed addresses (`identify`) |
| `createAudioLoader(parent, options?)` from `@vue-godot/dom/godot` | `platform.loadAudio`: MP3, Ogg Vorbis and WAV for `Audio` and `<audio>` |
| `createVideoLoader(parent, options?)` from `@vue-godot/dom/godot` | `platform.loadVideo` and `platform.canPlayVideo`: [files and HLS for `<video>`](#video-files-and-hls) |
| `createFilePicker(pickFiles, options?)` from `@vue-godot/dom/godot` | `platform.pickFiles` for `<input type="file">`: asks with `accept` and `multiple` of the field and reads the files |
| `createStreamPlayer(options?)` from `@vue-godot/dom/godot` | `platform.playStream`: a `MediaStream` in `srcObject` of [`<video>` and `<audio>`](#video-of-a-call) |
| `keepCookies(store)`, `createCookieFile(path?)` from `@vue-godot/dom/godot` | Cookies with an end stay for the next start |
| `PageScreen3D` from `@vue-godot/dom/godot` | A page [on a mesh in the 3D world](#a-page-in-the-3d-world), with its own document |
| `SceneView` from `@vue-godot/dom/godot` | A 3D scene for a `<godot-view>`. It renders only while it is on the screen. `AudioStreamPlayer3D` is heard from its camera |
| `vaporCompiler(compiler, options?)` from `@vue-godot/dom/vapor` | Experimental and paused, do not build on it: compiles an app to [Vapor](#vapor) |
| `FakeHost` from `@vue-godot/dom/testing` | An `ElementHost` without an engine for unit tests: tree, focus, text, selection, top layer, events |

### Pictures, sounds, files and Back

```ts
import { pickFiles } from '@vue-godot/device/files'
import { openExternalUrl } from '@vue-godot/device/system'
import { createAudioLoader, createFilePicker, createImageLoader } from '@vue-godot/dom/godot'

document.platform = {
  loadImage: createImageLoader({ resolve: (url) => (url.startsWith('/') ? `res://public${url}` : url) }),
  loadAudio: createAudioLoader(node), // the players become children of this node
  pickFiles: createFilePicker(pickFiles, { maxBytes: 20_000_000 }), // needs a `files` adapter, see below
}
document.onNavigate = ({ href }) => {
  if (/^(https?|mailto):/i.test(href)) openExternalUrl(href)
}
```

Check the address in `onNavigate`, as above. It can come from the content of a page, and `OS.shell_open()`, which `openExternalUrl()` calls, also opens `file:` addresses and paths of programs.

Without `loadImage` pictures stay empty, without `loadAudio` `play()` rejects, without `pickFiles` a file field does nothing. Without `pickColor` the DOM shows a palette.

`pickFiles()` of `@vue-godot/device` opens the dialog of the system once `installDesktop()` of [`@vue-godot/desktop`](../desktop/README.md#files) or `installAndroid()` of [`@vue-godot/android`](../android/README.md) ran. `platform.pickFiles` can also be a function of your own: `async (input) => files`, with `File` objects, or null when the user picked nothing. A field gets `change`, or `cancel` when nothing was picked or the picker failed. The content of a picked file is in the memory, so set `maxBytes`.

A `MediaStream` without `playStream` gives a warning in the console and an `error` event, and `play()` rejects.

In the handler of the Back button, ask the document first:

```ts
if (!document.handleBack()) router.back()
```

### Video files and HLS

```ts
import { canPlayVideo, openVideo } from '@vue-godot/device/video'
import { createVideoLoader } from '@vue-godot/dom/godot'

document.platform = { ...document.platform, ...createVideoLoader(node, { openVideo, canPlayVideo }) }
```

```vue
<video class="w-full" src="https://example.com/clip/index.m3u8" poster="/clip.jpg" autoplay muted loop></video>
```

- **On a phone** the decoder of the system plays MP4, HLS and what else it knows, into a texture of the engine. It needs
  [`@vue-godot/android`](../android/README.md#video) with its setting `services/video`, or [`@vue-godot/ios`](../ios/README.md#video), and the
  Compatibility renderer.
- **On a computer**, and for `.ogv` everywhere, Godot plays Ogg Theora. The processor does that, so it is for short clips and tests.
  `canPlayType()` says what goes, and another source gives an `error` event with code 4.
- The element has the members of browsers: `readyState`, `buffered`, `seekable`, `seeking`, `requestVideoFrameCallback()`,
  `getVideoPlaybackQuality()` and the events in their order. Players that are written for the web, such as Plyr, run on it. There is no
  Media Source, so hls.js says that it is not supported, and the page gives the address of the playlist to `src`.
- A video has a decoder only while its element is in the page. An element that comes back opens the video again at the same place.
- The poster shows until the first picture that plays, or the first seek.
- `controls` shows nothing and there are no subtitles. With Ogg Theora `getVideoPlaybackQuality()` counts the frames of Godot, not
  the pictures of the file.

### Video of a call

`<video>` and `<audio>` play a `MediaStream`, for example one of [`@vue-godot/webrtc`](../webrtc/README.md):

```ts
import { createStreamPlayer } from '@vue-godot/dom/godot'

document.platform = { ...document.platform, playStream: createStreamPlayer({ bus: 'Calls' }) }

const stream = ref<MediaStream | null>(null)
pc.ontrack = ({ streams }) => (stream.value = streams[0])
```

```vue
<video class="w-full" autoplay :srcObject="stream"></video>
```

- The engine has the texture, so a new picture costs the page nothing, also with `application/run/low_processor_mode`.
- The sender changes the size of the pictures with the bandwidth. The box gets the new proportions, and `resize` tells it. Give
  `<video>` a width and a height, or the `aspect-ratio`, when the page must not move.
- An element that moves to another window goes on there, picture and sound. The sound belongs to no window: `createStreamPlayer()`
  puts its nodes below the root of the scene tree. It stops when the element leaves the page, or when its window closes
  (`document.detach()`).
- `requestVideoFrameCallback()` runs for each new picture.

Without `loadVideo` a `src` gives a warning and an error. `controls` shows nothing. A track with
`enabled = false` leaves the box empty, where browsers show black. At the end of the stream come `pause` and `ended`, as the
standard says; Chrome sends neither.

### With a mouse

Where `hover` of the environment is true, the DOM does what a desktop browser does itself:

- **`title`** shows its text below a mouse that rests. Class: `vg-tooltip`.
- **The right button in a text field** opens Cut, Copy, Paste and Select all. Classes: `vg-menu`, `vg-menu-item`. A page with its own menu
  calls `preventDefault()` on `contextmenu`. The user can undo Cut and Paste. The entries need `navigator.clipboard` of
  `@vue-godot/browser`. Without `menuText` they are English:

```ts
const words = { cut: 'Ausschneiden', copy: 'Kopieren', paste: 'Einfügen', selectAll: 'Alles auswählen' }
document.menuText = (command) => words[command]
```

An open list of a `<select>`, a palette and this menu close when the window loses the keyboard, for example to another app. The value
stays, and the page gets no event. A `<dialog>` stays open. What `document.platform` opens, such as a date picker, is for the app to close.

`getSelection()`, `selectstart`, `selectionchange` and `copy` work as in a browser for the text of the page that the mouse selects. Cmd+C,
Ctrl+C or the right button copies it. A page that moves things with the mouse sets `user-select: none` on them, or prevents
`pointerdown`: [these pages change](../../docs/dom.md#pages-that-change-with-the-selection-of-text). To copy something else than the text:

```ts
document.addEventListener('copy', (event) => {
  event.clipboardData.setData('text/plain', toMarkdown(getSelection()))
  event.preventDefault()
})
```

### Cookies

`document.cookie` is in memory. To keep the cookies that have `Max-Age` or `Expires` for the next start, as a browser does, call this
once, before the app reads a cookie:

```ts
import { keepCookies } from '@vue-godot/dom'
import { createCookieFile } from '@vue-godot/dom/godot'

keepCookies(createCookieFile()) // user://cookies.json
```

- All documents of the app have the same cookies. `localStorage.clear()` does not remove them.
- `Max-Age` counts before `Expires`. `Max-Age=0`, or an `Expires` in the past, removes the cookie.
- `Path`, `Domain`, `Secure` and `SameSite` have no effect. A write with `HttpOnly` is ignored, as in a browser. `fetch` sends no cookies.
- The file is not encrypted: do not put a sign-in or another secret into a cookie.
- The changes of one frame are one write. A broken file is the same as no file.

### A 3D scene

```ts
import { SceneView } from '@vue-godot/dom/godot'

const view = new SceneView(scene) // a Node3D with a camera
onMounted(() => view.attach(element.value))
onBeforeUnmount(() => view.dispose())
```

```vue
<godot-view ref="element" class="h-64 w-full"></godot-view>
```

Set `isCustomElement: (tag) => tag === 'godot-view'` in the options of the Vue compiler. Pointer events arrive at the element.
The scene and its `_process` stop while the element is outside the screen or the app is in the background.

### A page in the 3D world

The other way round: the page is in the scene, for example on a television in a room. The mouse, touches, the wheel and the
keys work on it.

```ts
import { PageScreen3D } from '@vue-godot/dom/godot'
import { createWindowApp } from '@vue-godot/dom/vue'

const television = new PageScreen3D({ resolution: [1280, 720], width: 1.6, prepare: loadStyles })
const app = createWindowApp(television.document, Television)
app.mount(television.document.body)
room.add_child(television.node)
```

| Option | Default | Description |
|---|---|---|
| `prepare(host)` | required | Gives the `SurfaceHost` its fonts and tables |
| `document` | a new one | Its `platform` is that of the global document |
| `dark`, `reducedMotion`, `hover` | `false`, `false`, `true` | For the media queries of the page |
| the others | | Those of [`Screen3D`](../browser/README.md#screens-in-the-3d-world): `resolution`, `width`, `pixelRatio`, `target`, `mesh`, `transparent`, `keyboard`, `onKeyboard(active)`, … |

| Member | Description |
|---|---|
| `document`, `host`, `node`, `screen` | The page, its engine, the `MeshInstance3D`, and the `Screen3D` |
| `configure(changes)` | Another size, density, look or theme. The page gets its `resize` and the changes of `matchMedia` |
| `releaseKeyboard()` | The keys go back to the game, and open lists close |
| `toWorld(x, y)` | The place of a point of the page in the world |
| `dispose()` | Frees the mesh and the engine. Unmount the app before |

[The guide](../../docs/screen-3d.md) has the rules for pointers, keys and when the picture is drawn. A page on a
screen needs version 0.0.14 or later of the engine add-on.

### Several windows

The windows of an app share one script. Each one has its own `Document`, on its own `SurfaceHost`:

```ts
import { Document } from '@vue-godot/dom'
import { createWindowApp } from '@vue-godot/dom/vue'

const second = new Document()
second.platform = document.platform
second.attach(host, environment) // the `SurfaceHost` in the other Godot `Window`

const app = createWindowApp(second, Panel)
app.use(pinia) // the store of the first window
app.mount(second.body)
```

To close the window: `app.unmount()`, `second.detach()`, `host.dispose()`.

`innerWidth`, `matchMedia`, `addEventListener` and `document` without anything before them mean the **first** window, in every component. A
component that can be in another window asks for its own one:

```ts
import { useWindow } from '@vue-godot/dom/vue'

const view = useWindow() // in `setup`, before the first `await`
onMounted(() => view.addEventListener('resize', () => (columns.value = view.innerWidth > 600 ? 2 : 1)))
```

Outside `setup`, start from an element: `element.ownerDocument.defaultView`. Nodes move between documents as in a browser, so
`<Teleport :to="second.body">` in a component of the first window works too. The [design document](../../docs/dom.md#several-windows) has the details.

### HTML text

`innerHTML`, `v-html` and hoisted static content go through a small parser. No script ever runs: `<script>`,
`<style>`, `<iframe>`, `<object>`, `<embed>`, `<base>`, `<link>` and `<meta>` are left out with their content, and so
is every `on…` attribute. The parser does not repair broken markup, and it is no sanitizer for a browser.

A `<template>` element keeps all of them, because Vue finds the nodes of a compiled template by their position. They do nothing there either.

### Vapor

`vaporCompiler` from `@vue-godot/dom/vapor` compiles an app to Vapor, the mode of Vue 3.6 without a virtual DOM. It is **experimental and
paused**: off by default, with two known problems that stay, and nothing is promised to work. The release candidates of Vue 3.6 still change the
compiled format, and most component libraries have no Vapor version. We look at it again when Vue 3.6 is stable and the common
component libraries have one. The [design document](../../docs/dom.md#vapor) has the problems and the measurements.

## Tests and tools

| Command | Description |
|---|---|
| `npm test` | Unit tests on `FakeHost`. After each step the tree of the engine must equal the document |
| `npm run test:vue -- <vuejs/core checkout>` | The unit tests of `@vue/runtime-dom` on this DOM. `--package runtime-vapor` takes those of Vapor, `--jsdom` runs them on jsdom, `--verbose` shows the reasons, `--shard 1/3` runs a part, `--out` writes the full report |
| `npm run test:nuxt -- <folder with nuxt>` | A small Nuxt app with `<NuxtLink>` on this DOM, with the client bundle that `nuxt build` makes. `--godot` runs it on the engine with real taps |
| `npm run test:slice` | Two Vue pages in Chrome and on the engine with real taps, drags and keys: HTML, every box, events and focus after each step. Then checks on the engine alone. `-- --vapor` compiles both pages to Vapor components |
| `npm run bench` | Cost of the renderers in `godot-js-runtime` |
| `npm run bench:vapor` | The same pages with the virtual DOM of Vue 3.5 and 3.6, with Vapor, and mixed: time, heap and bundle. `-- --engine` adds the steps of the engine, `--starts`, `--rounds`, `--pages` and `--variants` choose the amount |
| `npm run test:windows` | Two Godot windows with a document each, without a display: real input into both, dialogs, focus, lists that close when the other window gets the keyboard, a press during which it goes there, sizes, nodes that move, and a window that closes |
| `npm run test:screens` | Pages on 3D screens, without a display: a real mouse, fingers and keys, lists, sizes, and when a picture is drawn. `-- --pictures` draws with the three renderers of Godot and looks at the pixels, without a window on a Mac |
| `npm run test:desktop` | One page with a real mouse and real keys, without a display: lists beside their control, their keys and places, also in a dialog, and scrolling by a script. A part of it also runs in Chrome (or `CHROME_BIN`) and has to give the same answers. `-- --draw` also takes pictures, without a window on a Mac |
| `npm run test:gestures` | How far a page goes with the wheel, one finger and two fingers, in an app on an Android emulator with `adb root`. `-- --install` builds the app first, and `--drags` leaves the gestures of Godot off |
| `npm run test:cookies` | Starts Godot again and again: the cookies with an end must be there, also after a write that was cut off and with a broken file |
| `npm run test:phone` | One app that mounts 1,002 elements, scrolls a virtual list, types, counts the frames from a key to the update of Vue, opens a dialog and plays whole sounds from `http:`, `data:` and `blob:`, with the time of each part. `-- --export` makes the APK, `-- --run` runs it on the device in `ANDROID_SERIAL` |
| `npm run by-hand` | Two windows and a tray icon for checks with a real mouse and real keys on macOS or Windows: wheel, IME, file dialog, a small transparent window, the scale of the display. What arrives goes to `.artifacts/by-hand/log.jsonl`, with pictures of both windows. `-- --check` only looks whether both pages are there, then quits. Also needs the native build of `packages/desktop` |

`test:slice`, `test:windows`, `test:screens`, `test:desktop`, `test:gestures`, `test:cookies`, `by-hand`, `bench` and `bench:vapor` need `GODOT_BIN`, `GODOT_JS_RUNTIME` (an unpacked `addons/godot_js_runtime` of a release) and
the native build of `packages/css`. `test:slice` also needs Google Chrome. The package needs the build of `packages/browser`, and that one of `packages/device`. All but `by-hand` run on macOS only for now.
The APK also needs the Android build of `packages/css`, the Android export templates of Godot and a debug keystore. Its options come from a file that `--run` writes
(`--tests`, `--rounds`, `--frames`), so a second run needs no other package.

## Requirements

- Vue 3.5
- `godot-js-runtime` 0.4.0 or later, with `new Callable(object, name)`, and Godot 4.8 or later

## License

MIT
