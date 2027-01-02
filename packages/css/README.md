# @vue-godot/css

A CSS engine for Vue Godot. CSS is compiled at build time to a rule table. A native
Godot add-on does the cascade, the layout and the paint.

> **Prototype.** The [design document](../../docs/css-engine.md) has the architecture, the element interface and the known gaps.

## Installation

```bash
npm install @vue-godot/css
```

The npm package has the compiler and the JavaScript host. At run time an app also needs the native add-on
`vuegodot_css`. Unpack `vuegodot-css-v0.0.19.zip` of the GitHub release
[`vuegodot_css-v0.0.19`](https://github.com/portwatcher/vue-godot/releases/tag/vuegodot_css-v0.0.19) (Android arm64
and x86_64, iOS device and simulator, Linux x86_64, macOS universal, web, Windows x64) into `addons/` and check it against `SHA256SUMS`. To build both in this repository:

```bash
npm install
npm run build --workspace=packages/css
npm run build:native --workspace=packages/css
```

The native build needs Rust and Python 3. On a Mac with the Xcode command line tools it builds for macOS and Android, on Linux
x86_64 with GCC for Linux and Android. On Windows x64 it needs Visual Studio 2022 with the x64 C++ tools and the Windows SDK, and builds for Windows. The
library has the C++ runtime inside.

For Android, install the NDK of `packages/godot-js-runtime/native/deps.lock.json` in the Android SDK (or set `ANDROID_NDK_ROOT`;
a local build also accepts 27.1.12297006) and the Rust targets, then build each architecture:

```bash
rustup target add --toolchain 1.94.0 aarch64-linux-android x86_64-linux-android
npm run build:native --workspace=packages/css -- --platform android --arch arm64
npm run build:native --workspace=packages/css -- --platform android --arch x86_64
```

An app that you export in debug mode also needs the libraries of `--target template_debug`. So does the editor. `--target all` builds both.

Turn on the project setting `internationalization/locale/include_text_server_data`. Without it, exported apps cannot wrap Chinese,
Japanese and other text without spaces.

### Linux and web

Releases have the libraries for Linux x86_64 and for the web since 0.0.19.

- **Linux** needs glibc 2.35 or later, as Ubuntu 22.04 has. Fonts come from fontconfig through Godot.
- **The web** needs an export with `variant/extensions_support` and `variant/thread_support`, as the JavaScript runtime does. A browser
  gives Godot no system fonts. So add a font for each script that the app shows, also for Chinese, Japanese and Korean, or
  their letters are missing.

To build the web libraries, on Linux x86_64 with Docker:

```bash
rustup target add --toolchain 1.94.0 wasm32-unknown-emscripten
rustup component add --toolchain 1.94.0 rust-src
node scripts/with-emscripten.mjs npm run build:native --workspace=packages/css -- --platform web --target all
```

`npm run parity --workspace=packages/css -- login-card --web --picture` draws a page as a web export in Chrome and compares it with Chrome's own.

### iOS

Releases have the libraries for iOS since 0.0.18. To build them yourself on a Mac with Xcode, for the device and the simulator of this Mac:

```bash
rustup target add --toolchain 1.94.0 aarch64-apple-ios aarch64-apple-ios-sim
npm run build:native --workspace=packages/css -- --platform ios --target all
```

`--simulator arm64,x86_64` builds both simulators and also needs the target `x86_64-apple-ios`. Without these two files an export
for iOS stops, because `vuegodot_css.gdextension` names them.

iOS 18 and later have Chinese letters in a format of Apple only, which Godot cannot read. The engine then asks Core Text for the
outlines and writes a TrueType font of them into the caches of the app. This takes about a second for each weight, once. The font
stays on the device of the user.

## With Vite

`vueGodotCss()` compiles all CSS of the app, after Tailwind, Sass and the scoped styles of Vue. The tables are inside the script, so an
export needs no more files.

```ts
// vite.config.ts
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { vueGodotCss } from '@vue-godot/css/vite'

export default defineConfig({
  plugins: [tailwindcss(), vue(), vueGodotCss()], // after vue()
})
```

```ts
import { SurfaceHost } from '@vue-godot/css/host'
import loadStyles from 'virtual:vue-godot-css'
import './app.css'

const host = new SurfaceHost()
loadStyles(host)
```

| Module | Its function loads into a `SurfaceHost` |
|---|---|
| `virtual:vue-godot-css` | The look of plain HTML elements, then the CSS that the app imports, in the order of a browser |
| `./page.css?table` | The look of plain HTML elements, then this file. For a [screen in the 3D world](../../docs/screen-3d.md) with styles of its own |

- A CSS import with `?inline`, `?raw` or `?url` is no part of the page, as in Vite.
- `/// <reference types="@vue-godot/css/client" />` in a file such as `env.d.ts` gives TypeScript both modules.
- The terminal names the selectors and properties that the engine leaves out, each once.
- During `npm run dev` new styles show on the open page: see [hot update](../../docs/hot-update.md). This needs version 0.0.17 of the add-on.
  Tables that you load with `host.loadTable()` beside these are gone after the first change.

## Quick start without Vite

At build time, compile the final CSS, after Tailwind and Vue's scoped styles:

```ts
import { compileCss } from '@vue-godot/css/compiler'

const { table, warnings } = compileCss(css, { filename: 'app.css' })
```

At run time, make a `SurfaceHost`, add its control to the scene and write the tree into its batch:

```ts
import { SurfaceHost } from '@vue-godot/css/host'

const host = new SurfaceHost()
host.addFont('Inter', fontBytes)
parent.add_child(host.control)
host.loadTable(userAgentTable, 'user-agent')
host.loadTable(appTable)
host.setEnvironment({
  width: 412, height: 915, pixelRatio: 2.625, dark: false, reducedMotion: false, hover: false,
  safeArea: [24, 0, 16, 0],
})
host.onEvent = (event) => ({ prevented: false })

host.batch.createElement(1, 'button')
host.batch.setAttribute(1, 'class', 'btn btn-primary')
host.batch.addText(2, 'Save', 1)
host.batch.setRoot(1)
host.listen(1, 'click', true)
```

Call `setEnvironment()` again when the size, the theme or the density of the screen changes. The host does not ask for them:
read `DisplayServer.screen_get_dpi()` anew each time, because Android can change it while the app runs, and divide the pixels of
the window by the new ratio.

The engine gets the batch at the next read, or in a microtask. The user-agent table is `src/ua.css`, compiled like any other file.

## Provided APIs

| Entry | Export | Description |
|---|---|---|
| `@vue-godot/css` | `ChangeBatch` | Collects tree changes. `take()` returns their `numbers` and `texts`. One for each document |
| | `STATE_BITS` | Bits for `ChangeBatch.setState`, such as `hover` and `disabled` |
| | `ElementHost` and related types | The element interface for renderers. The design document says which parts work |
| `@vue-godot/css/host` | `SurfaceHost` | `ElementHost` over `CssSurface`, with `control` (the Godot node), `goBack()` (Android), `getCaretRect()`, `setScrollbars('overlay' \| 'none')` (for a mouse) and `setEdgeEffect('stretch' \| 'bounce' \| 'none')`. Runs only in Godot |
| `@vue-godot/css/vite` | `vueGodotCss()` | [The plugin](#with-vite) for Vite 6 or later. Runs only in Node.js |
| `@vue-godot/css/client` | types only | `virtual:vue-godot-css` and `*.css?table` for TypeScript |
| `@vue-godot/css/compiler` | `compileCss(source, options?)` | Compiles final CSS. Returns `table` (bytes), `stats` and `warnings`. Runs only in Node.js |

### `CssSurface`

The Godot class of the add-on, a `Control`.

| Method | Description |
|---|---|
| `warm_fonts(languages)` | Reads the system fonts for East Asian languages ahead, in other threads: `"zh-Hans,ja"`. They stay in memory. Of a font collection (`.ttc`, `.otc`) the engine reads only the faces that share the letters of the wanted one: 14 of the 75 MB of PingFang on macOS for each weight that is used. Some Macs, such as new ones with macOS 15 or 26, have a PingFang that Godot cannot open. The engine then reads the font that stands in for it. All faces of the font of Android share their letters, 32 MB in all. The engine does not copy such a file on Android: the array that Godot gets has the pages of the file, which the system reads when a letter needs them. On Android the engine reads `/system/etc/fonts.xml` itself, because the first question to Godot takes 0.2 s on a phone. For Japanese it also loads the rules of `line-break: strict` |
| `add_font(family, data, unicode_range)` | Adds a font file. A variable font covers every weight. `unicode_range` is the CSS descriptor and can be empty; the files of one family then share the text |
| `add_font_file(family, path, unicode_range)` | The same for a path such as `res://fonts/serif.ttf`. The engine reads the file when the first text needs it, so a font of 20 MB for Chinese costs nothing until then. If an Android package has a TrueType or OpenType file without compression, the engine also makes no copy of it: the system reads the pages of the package that the letters need. `@vue-godot/android` stores `.ttf` and `.otf` files in this way. WOFF2 files are smaller, but take memory for the whole font |
| `load_table(table, user_agent)` | Loads a compiled table: one user-agent table and one for the app. Its rules come after those of the tables before it |
| `clear_tables()` | Forgets every table, and the elements get their styles from the ones that you load next. Scroll positions, typed text and the focus stay. For the [hot update](../../docs/hot-update.md) of a page. Since 0.0.17 |
| `set_environment(viewport, dark, reduced_motion, hover)` | Values for media queries and viewport units |
| `set_scrollbars(shows)` | Scroll bars for a mouse. On by default; `SurfaceHost.setScrollbars('none')` turns them off |
| `set_edge_effect(effect)` | What content does when a finger or a throw goes past its end: 0 nothing, 1 stretches, 2 springs back. 1 on Android, 2 on iOS and 0 elsewhere by default |
| `set_screen(pixel_ratio, safe_area)` | Physical pixels for each CSS pixel, and `env(safe-area-inset-*)`: top, right, bottom, left |
| `apply(numbers, texts)` | Applies a change batch: the two parts of `ChangeBatch.take()`. Returns the number of operations, or -1 |
| `restyle()`, `update_layout()`, `paint()` | The steps of a frame. `update_layout()` includes `restyle()` |
| `glide()` | For the middle of a script that takes long: a finger on a list, a throw, a smooth scroll and a transition of a transform or an opacity go on, and the picture shows. Returns at once in the first 15 ms after its first call in a frame and after a picture, or when a change of the script is not painted yet. The events wait. `SurfaceHost` gives it to the JavaScript runtime, see [Motion during a script](../../docs/css-engine.md#motion-during-a-script-works). Does nothing in a browser |
| `get_element_rect(id)` | The border box in the viewport. The size is -1 when there is no box |
| `get_line_rects(id)` | x, y, width and height of each line of inline content |
| `get_metrics(id)` | Client, scroll and offset sizes, and the scroll position |
| `hit_test(position)` | The element at a point |
| `covers(position)` | Whether the document takes a press there. `false` where it has no element, or only ones with `pointer-events: none`: the press is for what is behind the surface |
| `get_caret_rect()` | The caret of the text control that has the focus, in the viewport. The size is -1 without one |
| `get_window_transform()` | From the surface to the pixels of its native window, as `DisplayServer.window_set_ime_position()` counts them. `get_screen_transform()` also has the place of the window on the screen when the project does not embed its windows |
| `get_computed_value(id, property, pseudo)` | The resolved value as text. `pseudo` is 0 for the element, 1 for `::before`, 2 for `::after` |
| `get_accessibility_tree()` | What a screen reader is told, in the order of the reading: a dictionary for each item with `id`, `parent`, `role`, `name`, `flags`, `rect` and more. See [screen readers](../../docs/css-engine.md#screen-readers) |
| `set_texture(id, texture)` | Shows a `Texture2D` in the content box, with `object-fit` and rounded corners. `null` takes it away |
| `set_control(id, control)` | Keeps a `Control` on the content box. `null`, removing the element or freeing the surface only takes it out of the tree: the caller frees it |
| `set_event_listener(callable)` | Gets each event as JSON. Returns whether the default action is prevented |
| `listen(id, type, on)`, `set_pointer_capture(id, pointer, on)` | Which events the caller wants |
| `focus_element(id, focus_visible, prevent_scroll)`, `blur_element()`, `get_focused_element()` | Focus |
| `scroll_element_to(id, position, behavior)`, `scroll_element_into_view(id, block, inline_axis, smooth)` | Scrolling by script. The first one returns whether the content is at another place now |
| `show_top_layer(id, kind)`, `hide_top_layer(id)`, `go_back()` | Modal dialogs and popovers. `go_back()` is the Back button |
| `get_text_state(id)`, `set_text_value(id, value)`, `set_text_selection(id, start, end)` | Value and selection of a text control |
| `edit_text(id, input_type, text)` | Cut or paste over the selection (`deleteByCut`, `insertFromPaste`), with the events and the limits of an edit by the user, and with undo. It does not touch the clipboard |
| `get_selection()`, `set_selection(anchor, anchor_offset, focus, focus_offset)` | Both ends of the text of the page that is selected, as in the DOM: a node, and UTF-16 units in a text or child nodes in an element. Empty without one; 0 for the nodes takes it away |
| `get_caret_at(node, offset)`, `get_place_at(at)`, `step_text(node, offset, step, forward, goal)` | For editable text: the caret at such a place (a negative width when it does not show), the place at a point, and the place that a key moves to. The steps are 0 letter, 1 word, 2 line, 3 end of the line, 4 end of the text. `goal` is the x that lines keep, or `NAN` |
| `get_selected_text()` | The selected text as it goes to the clipboard |
| `get_text_rects(start, start_offset, end, end_offset)` | x, y, width and height of each line of the text between two such places |
| `picture_changed` | A signal, at most once in a frame and before Godot draws: the picture of the document is another one. A `SubViewport` that shows the surface has to draw only then, or after the `draw` signal, which tells about blurred backgrounds. A new frame of a video texture and what a control of `set_control()` draws do not count. Godot draws a frame after each one, also in its low processor mode |
| `get_used_fonts()` | Which fonts the texts of the page have, for tests: `text`, `family`, `weight` and `thicker` for each piece with one font. `family` is empty for letters that no font has. `thicker` says that the engine makes a font bold that has no bold file. A text of several elements can come once for each |
| `take_stats()`, `get_heap_bytes()` | Counters for the benchmark. `texts` is the number of shaped texts, `idle_text_bytes` the memory of those that no element shows, at most 4 MiB. `waiting` is about how much of a page that went away is not freed yet. `late` tells whether parts of a long page that do not show are not drawn yet |

## Tests and tools

| Command | Description |
|---|---|
| `npm test` | Compiler, Vite plugin, batch and font collection tests. The last ones need a C++ compiler. On a Mac it also draws every letter of the font that the engine writes for iOS, and compares it with the font of the system |
| `npm run test:core` | Rust tests of the core, without Godot. `random.rs` changes documents at random: nothing may panic or go on for ever, every box has a place, and the result is that of a new document. `VGCSS_RANDOM_SECONDS=300` makes it longer, `VGCSS_RANDOM_SEED` starts at another document |
| `npm run build:fixtures` | Compiles the tables that the Rust tests load: a small one, and one with Tailwind and daisyUI |
| `npm run parity` | Compares every box with headless Chrome. `--picture` also compares the pixels. `--viewport 1000x700`, `--ratio 2.625`, `--html` with `--css`, `--font family=file`. `--min 95` makes it a test that fails below 95 %, `--shipped` loads the add-on as an app does |
| `npm run fonts` | Checks the reader of font collections with the fonts of this computer: the names, every table, and with `--letters PingFang` every letter in Godot |
| `npm run chinese` | Checks that each Chinese text has one font and one weight, with and without a `lang`, and that all letters of a bold one are bold. Also checks that every letter has a glyph, in Japanese, Korean, symbols and emoji too, and that Godot prints no error about a font. On a Mac it also draws a page that names fonts which macOS would have to download. Prints the fonts of headless Chrome next to a text that fails, with `-- --all` next to each |
| `npm run smoke` | Sends real input events to a page and checks events, focus, text and scrolling, a window that loses the keyboard during a press, line ends, the boxes of legends, a change of the density, the cache of shaped texts, and that the first picture of a long page is complete |
| `npm run selection` | Selects text with the mouse at random places in headless Chrome and in the engine, and compares the ends, the copied text and the boxes, on a page with many kinds of boxes and one with hard texts. `-- --page letters --count 400 --seed 1` |
| `npm run scrollbars` | Shows, drags and presses the scroll bars of many kinds of boxes in headless Chrome and in the engine, and compares the pictures and the scroll positions. Needs a Mac, because Chrome has bars over the content only there. `--seed 1`, `--count 60`, `--ratio 2` |
| `npm run blur` | Checks in every frame that a picture with `filter: blur()` never shows sharp; prints what it costs |
| `npm run bench` | Compile, first mount, single changes, memory. `--count` gives the instructions of a mount instead, on a Mac |
| `npm run reuse` | What it costs to give a cell of a long list another item, and to mount a page again. `-- --count` also counts instructions, on a Mac only |
| `npm run bench:android` | The same in one exported release APK with all pages. `--export-only` writes it. `--device <serial>` runs it, `--installed` without a new install, `--show 5` only shows a page. The app reads its options from `/sdcard/Android/data/org.vuegodot.cssbench/files/options.json`: `pages`, `rounds`, `show`, and `dir` for pages outside the package |
| `npm run coverage -- <final.css>` | Counts selectors, properties and functions with their status |

On a Mac these scripts show no window, no icon in the Dock, and do not come to the front: `scripts/windowless.mjs` runs an
editor build of Godot in the mode of the game view, from a copy of the app in `~/Library/Caches/vue-godot`.

`parity`, `chinese`, `smoke`, `selection`, `scrollbars`, `blur`, `reuse` and `bench` need `GODOT_BIN`, an installed Google Chrome (or another build of it in `CHROME_BIN`) and the native build. `fonts` needs only `GODOT_BIN`. `parity`, `chinese`, `smoke`, `selection` and `bench` run on macOS and Windows; on Windows Godot opens a window for `--picture`. `bench:android` also needs the
Android build, the Android export templates of Godot and a keystore in the `GODOT_ANDROID_KEYSTORE_RELEASE_*` variables.

## Third-party software

The native add-on contains Rust crates, the Rust standard library and godot-cpp. Their licenses are in
`THIRD_PARTY_NOTICES.md` and `licenses/` of the add-on, also in the release archive. After a change of `Cargo.lock` or of the
Rust version, update them: take `licenses/rust-standard-library.html` from `share/doc/rust/COPYRIGHT-library.html` of the toolchain.

## Requirements

- Node.js 20 or later
- Godot 4.8 or later
- For the native build: Rust and the tools of godot-cpp

## License

MIT
