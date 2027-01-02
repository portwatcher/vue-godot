# DOM Subset

Status: **prototype**, package `@vue-godot/dom` (on npm). It lets the compiled templates of a web app
(`createElementVNode('div', …)`) and its small DOM code run on the [CSS engine](css-engine.md).

## Decision: the stock `@vue/runtime-dom`

There were two ways: run Vue's own `@vue/runtime-dom` on a DOM subset, or write a renderer that knows our
classes. The benchmark has both on the same DOM. List with 1,002 elements and 573 texts, JavaScript only, Apple M3 Pro,
Godot 4.8, release build of `godot-js-runtime` 0.2.0 (QuickJS), Vue 3.5 in production mode, median of 25 rounds:

| Step, ms | Vue without a host | DOM without Vue | Own renderer | `@vue/runtime-dom` |
|---|---|---|---|---|
| Mount | 4.14 | 6.00 | 9.76 | 10.00 |
| Mount, for each element | 4.1 µs | 6.0 µs | 9.8 µs | 10.0 µs |
| One class changes | 3.17 | – | 3.04 | 3.06 |
| 50 texts change | 3.18 | – | 3.09 | 3.04 |
| Reverse the keyed list | 3.30 | – | 3.24 | 3.18 |
| Unmount | 0.48 | 0.29 | 0.72 | 0.73 |
| Heap for each element | 867 B | 590 B | 1,371 B | 1,362 B |

So the own renderer saves about 2 % of a mount and nothing that matters in the other steps. We use `@vue/runtime-dom`: `v-model`,
`v-show`, modifiers, `Transition`, `TransitionGroup`, scoped styles and every library that imports `vue` work without an alias
or a copy. The updates are almost only Vue's own comparison of the 143 rows.

On the engine (runtime 0.3.0), the same mount is 5.6 ms JavaScript, 1.1 ms native call, 7.2 ms layout and 1.9 ms paint
(medians). The mount sends 73 KB. An unmount takes 0.7 ms in JavaScript and 1.8 ms in the native call.
A click through capture and bubble takes 30 µs, a `pointermove` 9 µs.

### Where the time of a mount goes

Before the present format of `ChangeBatch`: bytecode instructions of QuickJS for the same mount, counted in a patched build of the same QuickJS version, outside Godot and with a host that
only encodes. A sampling profile hides most of the encoder, because QuickJS can only be sampled at calls and loops.

| Part | Mount | A frame of a virtual list that replaces rows |
|---|---|---|
| `ChangeBatch` of `packages/css` | 43 % | 15 % |
| Vue | 33 % | 73 % |
| This DOM | 23 % | 12 % |

Writing the texts byte by byte was 19 % of the mount alone. The engine now takes numbers from an array and all texts in one string. With
runtime 0.3.0 that brought the mount in the phone test from 7.9 to 5.7 ms of JavaScript, and the native call from 0.5 to 1.0 ms.

`npm run test:phone` measures mount, scrolling, typing, the way of a key to Vue and a dialog in one app. In a frame of the scroll test the script takes 0.5 ms on a MacBook.

`node scripts/scroll.mjs` drags and throws a list of 200 cards and writes the time of each part of a frame. With `--export` it makes an
APK and the same page for a browser, and `scripts/scroll-device.sh` runs both on a device and takes the times at which the display
showed each picture, on request also for the same lists in React Native. `scripts/scroll-sum.mjs` makes the tables.
`scripts/scroll-compare.mjs` compares two versions, see [Two versions on Android](./performance.md#two-versions-on-android).
`godot-js-runtime` runs [promise jobs](../packages/godot-js-runtime/README.md#promise-jobs) before the frame is drawn since 0.4.0. So Vue answers
an event of the engine in the same frame. The test `delay` shows it: it sends keys through the input queue of Godot and counts the pictures drawn
between the event and the update of Vue: 0 is an update in the same frame. With 0.3.0 it was 1 for each key.

On a phone with Android 11 and 90 Hz, fingers of the system dragged and threw that list with the Compatibility renderer: 1,129 pictures,
a median of 11.1 ms from one to the next, and none dropped.

## Architecture

```text
vue (stock)  ->  document, elements, events      packages/dom, JavaScript
                   | Bridge: ids, ChangeBatch, HostEvent
                 ElementHost                     contract of packages/css
```

- **The engine only knows nodes that are in the document.** Vue builds a tree detached. When it is inserted, one walk writes
  it to the batch. A template, a clone or a tree that nobody inserts costs no native call.
- **One function makes a node, not its class.** The constructor of `HTMLElement` runs those of the four classes above it, for each node of a
  mount. The function sets the same fields on an object with the same prototype, so `instanceof`, `constructor` and `new Text(document, …)` stay as they are.
  A class with fields of its own, such as `HTMLInputElement`, still makes its elements itself. A test compares both ways for each tag.
- **`removeChild` destroys the nodes in the engine**, and a later insert writes them again. So nothing leaks, and no finalizer
  is needed. A number of a destroyed node comes back only in a microtask, because the engine can still have events for it in its queue. As in a browser, scroll position and running transitions are lost. A move keeps the node, and a move into a
  detached parent keeps it too (`detach`): `<KeepAlive>` does that.
- **Several writes to `style` become one operation**, in a microtask or before the next read.
- **A read applies all writes before it.** `getBoundingClientRect()` after a change is exact, and costs a layout.
- **Events**: the engine is asked for a type once, at the root, when the first listener is added. The DOM runs capture, target
  and bubble, then the default action, and returns `prevented`. `mouse…`, `…enter`, `…leave`, `dblclick`, `auxclick`, `focus`,
  `blur`, `submit`, `invalid`, `cancel`, `close`, `toggle` and `lostpointercapture` are made here.
- **`scroll` after a script scrolled** (`scrollTop =`, `scrollTo`, `scrollBy`, `scrollIntoView`, `focus`) comes at the end of the turn: before
  the next picture, so a list that only has the rows in view is never drawn empty, and before the callbacks of `requestAnimationFrame`, as in
  browsers. One event for each box and frame: when a listener scrolls again, also after a promise, the next event comes with the next frame. The engine sends
  the events of wheel, finger, keys and smooth scrolling itself, before the picture and after the callbacks of the frame. For these the
  DOM makes no timer and no promise, because they come in each frame of a scroll: `queueTask` of the host, a deferred call of Godot, ends
  the time in which a listener counts as the one that scrolls. A timer of the same frame is later, so its scroll gets an event before the picture.
- **`:hover` and `:active`** in `matches`, `closest` and `querySelector` mean the element below the mouse and the one that a button or a
  finger holds down, with their parents and the control of their label. They change before the listeners run, as in browsers, and also when the content
  moves below a mouse that rests. A finger
  has no `:hover`. On a touch screen the DOM starts to follow the finger when a script asks for the first time, so the answer is right from the next press on.
- **Buttons of the mouse**: `click` is for the main one, `auxclick` for all others. `detail` of `mousedown`, `mouseup` and `auxclick` counts the
  presses in a row. A disabled control gets only `pointerdown`, `pointerup`, `contextmenu` and `auxclick`.
- **Composition** (Pinyin, Kana): `isComposing` is true on keys and `input` meanwhile, and Enter has no default action. The engine
  sends the result as typed text after `compositionend`, whose `data` is therefore empty. When script writes the value or the page
  leaves, the DOM sends the `compositionend` that `v-model` waits for.
- **`<select>`** has one text in the engine, the label of the chosen option. The options stay in JavaScript.
- **The list of a `<select>` and the palette of a color field** depend on `Environment.hover`. With a mouse they open below the control, or above it
  when there is more space, with the font and the colors of the control, and the page behind does not get darker. On a touch screen they are a sheet in the middle.
  Classes for the app: `vg-picker` with `vg-picker-group` and `vg-picker-option`, or `vg-color` and `vg-color-value`. The message of a validation has `vg-validation`.
  A list stays inside the window of its document, so a small window gets a list that scrolls. A new size of the window closes it.
  When something scrolls below it, it goes with its control. In a modal dialog it opens above the dialog, may be larger, and closes first.
- **When the window loses the keyboard**, for example to another app, the list of a `<select>`, the palette of a color field, the context menu and
  the text of a `title` close, as in Chrome. The value stays as it was, and a `<dialog>` and the message below a control stay. The page gets the events of
  [the focus of the window](#the-focus-of-the-window). The host listens to the signals of the Godot `Window`, so this needs no other package. A window that never takes the keyboard (`focus: 'never'` in `@vue-godot/desktop`) cannot lose it: there a press
  beside the list closes it. What `document.platform` opens belongs to the app.
- **Keys of a `<select>`** are those of Chrome on Windows and Linux, on every system. Closed: arrows, Home, End, the Page keys and the first letters change the value;
  Space, Enter, F4 and Alt with an arrow open the list. Open: the same keys and the mouse move a mark, Enter, Space, Tab or a click take it, and Escape,
  Alt with an arrow or a click beside the list change nothing. Chrome on macOS opens the list of the system instead.
- **A window that takes the keyboard only on demand** (`focus: 'on-demand'` in `@vue-godot/desktop`) learns from the page when the user works with the
  keys: while a text field has the focus, while the list of a `<select>` is open, and while the focus is on an element with `role="listbox"`, `option`,
  `textbox`, `searchbox` or `spinbutton`. A button, a link, a check box and a slider are done with the mouse and leave the keyboard to the other app.
  Who came with the keys keeps them, for example with Tab from a field to its button. A click elsewhere gives them back when the button is up,
  and so does Escape when there is nothing to close. When the window loses the keyboard while a list is open, the page is done with the keys too.
- **`title`**: where `Environment.hover` is true, the text comes below the mouse when it rests for half a second. A press, a key, the wheel or
  ten seconds hide it. A `title` that changes meanwhile shows the new text the next time. Class for the app: `vg-tooltip`.
- **The context menu of a text field** has Cut, Copy, Paste and Select all. It opens where `Environment.hover` is true, with the right button, the menu
  key or Shift+F10, when no listener prevents `contextmenu`: a page that has its own menu calls `preventDefault()` as in a browser. A press in a
  selection keeps it. The field keeps the focus, and until the menu closes the keys belong to the menu: arrows, Home, End, Enter, Space, Escape. A
  press beside it only closes it. Cut and Paste are edits of the engine, as typing is: `beforeinput` and `input` (`deleteByCut`,
  `insertFromPaste`), `change` when the focus leaves, `maxlength`, and each is one step to undo. The text goes through `navigator.clipboard`
  of `@vue-godot/browser`; without it, and where there is nothing to do, an entry is grey. A password cannot be cut or copied. Other
  words: `document.menuText`. Classes: `vg-menu`, `vg-menu-item`. On a touch screen it opens when a finger rests on the field.
- **Text of the page** that the mouse selects is in the engine, with [its rules](./css-engine.md#selected-text-of-the-page-works), and `getSelection()` asks for
  it. The events are those of Chrome: `selectstart` bubbles from the text below the mouse, or from the element where there is none.
  `selectionchange` goes to the document and does not bubble, and that of a text field goes to the field. `copy` goes to the element with the start of the text. When a listener prevents it, the `text/plain` that it gave to
  `clipboardData.setData()` goes to `navigator.clipboard`. Other formats are lost, because the clipboard of Godot has only text. The context menu on selected text has
  one entry, Copy, which sends the same event. A drag in the text of a `<label>` does not press its control.
- **What the page does not see** — the list of a `<select>`, the palette of a color field, a validation message, a `title`, a context menu — is a small
  tree outside the document. The engine gets it as a part of `<html>` in the top layer. Queries and `activeElement` do not show it.
- **The DOM has no Godot code.** What needs the platform comes through `document.platform`: pictures, file, date and
  color pickers. `@vue-godot/dom/godot` has the loaders for pictures and sounds, the streams of a call, the file dialogs, the
  file for cookies, the 3D view and a page on a mesh.
- **Classes have their names** (`[object HTMLDivElement]`). Vue decides by this text: without it, `ref()` would keep a
  proxy of the element and not the element.
- `window` is `globalThis`. Events that `@vue-godot/browser` sends to `window` (`popstate`, `storage`, `online`) are passed on.

### Files

| Path | Content |
|---|---|
| `src/tree.ts` | `Node`, `Text`, `Comment`, `DocumentFragment`, `Element`, `HTMLElement`, `SVGElement` |
| `src/elements.ts` | Elements with behaviour: form controls, `<dialog>`, `<details>`, `<label>`, `<a>`, `<template>` |
| `src/overlay.ts`, `src/pickers.ts`, `src/rows.ts`, `src/validation.ts` | What is outside the document: select list, palette, validation message; `rows.ts` has the keys of a list |
| `src/tooltip.ts` | The text of a `title` below the mouse |
| `src/selection.ts`, `src/copy.ts` | `Selection` and `Range`, which ask the engine; the `copy` event and the menu of selected text |
| `src/menu.ts` | The context menu |
| `src/resources.ts` | `<link>` and `<script>` |
| `src/image.ts`, `src/audio.ts`, `src/video.ts`, `src/view.ts` | `<img>`, `<audio>`, `<video>` and `<godot-view>` |
| `src/observers.ts`, `src/mutations.ts` | `ResizeObserver`, `IntersectionObserver`, `MutationObserver` |
| `src/platform.ts`, `src/godot` | What the platform provides, and its Godot part: loaders for pictures and sounds, `SceneView`, and `PageScreen3D` for a page in the 3D world |
| `src/events.ts` | Event classes and the dispatch |
| `src/bridge.ts` | The only file that talks to `ElementHost` |
| `src/document.ts`, `src/window.ts`, `src/media.ts` | `document`, `matchMedia`, `getComputedStyle`, environment |
| `src/style.ts`, `src/lists.ts`, `src/selectors.ts`, `src/html.ts` | `style`, `classList` and `dataset`, selectors, HTML text |
| `src/cookies.ts` | `document.cookie` and `keepCookies` |
| `src/globals.ts`, `src/install.ts` | `installDom` |
| `src/vue.ts` | `createWindowApp`, `useWindow`. The only file that imports Vue |
| `src/vapor.ts` | `vaporCompiler`, for the build |
| `src/testing.ts` | `FakeHost` |
| `bench` | The compared renderers, the two slice pages and the checks on the engine |

## Several windows

A desktop app has more than one window, and they share one script: one `globalThis`, one copy of Vue, one store. In a browser each
window has its own globals, so the web gives no complete answer. The rule here: **a node always knows its window, and a
global name means the first window.**

```ts
import { Document } from '@vue-godot/dom'
import { createWindowApp } from '@vue-godot/dom/vue'

const second = new Document()
second.platform = document.platform
second.attach(host, environment) // a `SurfaceHost` of its own, in a Godot `Window`
const app = createWindowApp(second, Panel) // like `createApp`
app.use(pinia) // the store of the first window
app.mount(second.body)
```

1. **Nodes move between documents, as in the DOM standard.** An insert into the tree of another document adopts the node with
   everything below it: `ownerDocument`, the event types that its listeners need, its pictures and its observers. A node that the
   first engine knows is destroyed there first. `document.adoptNode()` does the same alone, and `importNode()` with a copy. So content of plain `createApp()` or
   `<Teleport :to="second.body">` works as well.
2. **Each document has a window.** `second.defaultView` is an object whose prototype is `globalThis`. Its own members are the ones that
   depend on the document: `document`, `window`, `self`, `innerWidth`, `innerHeight`, `devicePixelRatio`, `scrollX`, `scrollY`,
   `matchMedia`, `getComputedStyle`, `scrollTo`, `scrollBy`, `getSelection`, `open`, `Image`, `Audio` and the event methods. Classes are the same in all windows, so
   `instanceof` holds. For the first document it stays `globalThis`. `getComputedStyle(element)` and `event.pageX` follow the element.
3. **One Vue renderer for each window.** `createWindowApp` calls `createRenderer` with Vue's own `nodeOps` and `patchProp`, and with the `create…`
   and `querySelector` of the given document. Vue reads `document` once when it loads, so this is the only way to reach
   `<Teleport to="body">` without a change in the component. In a component of the app, `useWindow()` returns the `defaultView` of its document.
4. **A plain global name is the first window.** `window.addEventListener`, `document.activeElement` or `innerWidth` in a component of a second
   window reads the first one. Such a component starts from an element, `element.ownerDocument.defaultView`, which is the same code in a
   browser, or takes `const view = useWindow()` in `setup`.

   Names that follow the running code were designed and left out. Vue and JavaScript do not tell for whom a `watch` callback or the code
   after an `await` runs, so these would still read the first window.

**Cost for one window.** An insert compares two references.

**Not part of this:** `location`, `history`, storage and cookies are the ones of the app: a cookie that one window writes is there in all
of them, and `keepCookies()` is one call for the app. A router in a second window needs `createMemoryHistory()`. The app closes a window
itself: `app.unmount()`, `second.detach()`, `host.dispose()`. `window.open()` still goes to `document.onNavigate`. Each `SurfaceHost`
loads its tables and fonts again. `hasFocus()` answers for the window of its own document.

**Tests.** `packages/dom/test/windows.test.mjs`: two documents on two `FakeHost`s, components of both, nodes that move from one to the
other, and no id left behind. `npm run test:windows`: a Godot `Window` with its own `SurfaceHost`, real input events in both windows, and
the boxes of the same component in both. It runs without a display, where Godot draws the second window inside the first one.

## DOM members

**In** means built. "Contract" marks members that were tested with `FakeHost` only, because no test on the
engine uses them.

| Area | In | Later | Out |
|---|---|---|---|
| Tree | `append`, `prepend`, `before`, `after`, `replaceWith`, `insertBefore`, `appendChild`, `removeChild`, `replaceChild`, `replaceChildren`, `remove`, `cloneNode`, `contains`, `isConnected`, `getRootNode`, `compareDocumentPosition`, `insertAdjacentElement`, `insertAdjacentHTML`, `children` and siblings, fragments, `<template>` | | Live collections (`childNodes` and `children` are snapshots), shadow DOM, custom elements, `TreeWalker` |
| Text | `textContent`, `innerText`, `innerHTML`, `outerHTML` (read) | | Repair of broken HTML, `document.write` |
| Selection | `getSelection()` with its ends, `type`, `toString`, `getRangeAt`, `addRange`, `removeAllRanges`, `setBaseAndExtent`, `selectAllChildren`, `collapse`, `extend`, `modify`, `deleteFromDocument`, `containsNode`; `createRange()` with `setStart`, `setEnd`, `selectNode`, `selectNodeContents`, `collapse`, `cloneRange`, `toString`, `getClientRects`, `getBoundingClientRect`, `compareBoundaryPoints`, `insertNode`, `deleteContents`, `extractContents`, `cloneContents`; `caretRangeFromPoint`, `caretPositionFromPoint` | `::selection`; outside of editable elements Shift and an arrow, and a finger | |
| Attributes | `get`/`set`/`has`/`remove`/`toggleAttribute`, `…NS`, `id`, `className`, `classList`, `dataset`, `style`, `hidden`, `title` with its text below the mouse, `lang`, `dir`, `tabIndex`, `contentEditable`, `isContentEditable` | `inert` | Code in `on…` attributes, `Attr` nodes |
| Queries | `querySelector(All)`, `matches`, `closest`, `getElementById`, `getElementsBy…`, `elementFromPoint` (contract); all combinators, attributes, `:not`, `:is`, `:where`, `:has`, `:nth-child`, form states, `:hover`, `:active` | `:nth-of-type`, `:has(> x)` | Pseudo elements |
| Measure | `getBoundingClientRect`, `scrollTop`, `offset…`, `client…`, `getComputedStyle`; `getClientRects` of an element (contract) | | |
| Scroll | `scrollIntoView`, `scrollTop =`, `scrollTo`, `scrollBy`, `window.scrollTo`; `document.scrollingElement`, which an app can set: then `window.scrollY`, `window.scrollTo` and the `scroll` of the window are about that box | | |
| Events | All event classes of the contract, capture, `once`, `passive`, `signal`, `on…` properties, `CustomEvent`, `click()`, `document.createEvent`; `copy`, `cut` and `paste` in editable elements | `cut` and `paste` in a text field, `DragEvent`, touch events | |
| Pointer | Pointer and mouse events, enter and leave, capture, `auxclick`, `contextmenu` | More than one primary pointer | |
| Focus | `focus`, `blur`, `activeElement`, focus events | `autofocus` outside a dialog | |
| `<dialog>` | `showModal`, `show`, `close`, `requestClose`, `returnValue`, `cancel`, `close`, dialogs in dialogs, a press on the backdrop, Back, `method="dialog"` | Popover attributes | |
| Forms | `<form>`: `submit`, `requestSubmit`, `reset`, `elements`, Enter; `<label for>`; `<button type>`; validation with `validity`, `invalid`, `setCustomValidity`, `validationMessage`, the message on the screen and `:invalid`; `FormData(form)`, from `@vue-godot/browser` | `:user-invalid` in the engine | Submit to a server by the page |
| Controls | `value`, `checked`, `indeterminate`, `selectionStart`, `setSelectionRange`, `select()`; checkbox, radio, number, range and color (the engine draws them and moves the thumb), select with its list; the context menu of a text field; file and date through `document.platform` | A date picker of our own | |
| `<img>` | `src`, `srcset`, `sizes`, `loading`, `currentSrc`, `complete`, `naturalWidth`, `decode()`, `load`, `error`, `new Image()` | | `<picture>`, animated pictures |
| `<a>` | `href` and its parts, `target`, `download`, `#fragment`; everything else goes to `document.onNavigate`, `window.open` too | | |
| `<link>`, `<script>` | A `<link>` to styles or a chunk gets `load`, because the build has put both into the app; Vite waits for it before it shows an async component. `relList.supports()`. A `<script src>` never runs, and gets `error` | | Running code from an address |
| `<audio>`, `Audio` | `play`, `pause`, `load`, `currentTime`, `duration`, `ended`, `volume`, `muted`, `playbackRate`, `loop`, `autoplay`, `preload`, `<source>`, `srcObject`, `canPlayType`, `error`, events | | Built-in controls, Media Source, Web Audio |
| `<video>` | A file or HLS in `src`, or a `MediaStream` in `srcObject`: the same members, `buffered`, `seekable`, `seeking`, `videoWidth`, `videoHeight`, `resize`, `poster`, `requestVideoFrameCallback`, `getVideoPlaybackQuality`, `playsInline` | | Built-in controls, subtitles, Media Source |
| 3D | `<godot-view>` with `control` | | `<canvas>` contexts |
| Observers | `ResizeObserver`, `IntersectionObserver`, `MutationObserver` | | |
| Classes for `instanceof` | Those of the elements in this table, `HTMLDivElement`, `HTMLSpanElement`, `HTMLParagraphElement`, the lists and `HTMLHeadingElement`; `ShadowRoot`, which nothing is an instance of | | The classes of other elements |
| Document | `title`, `URL`, `baseURI`, `location`, `cookie` (memory; `keepCookies(createCookieFile())` keeps those with `Max-Age` or `Expires` for the next start), `visibilityState`, `hidden`, `hasFocus()`, `head`, `body`, `defaultView`, `adoptNode`, `importNode`, `matchMedia`, `innerWidth`, `devicePixelRatio` | `execCommand('copy')` | Frames, `document.open` |

### The focus of the window

A page can stop a game loop, save a draft or ask again for its data when the user leaves and comes back. The events and their order are
those that Chrome 159 sends on macOS, and `document.hasFocus()` has its new value inside the listeners too:

| The window | Events |
|---|---|
| loses the keyboard | `change` on a text field that the user changed, `blur` and `focusout` on the element with the focus, then `blur` on `window` |
| gets it back | `focus` on `window`, then `focus` and `focusin` on the element |

`document.activeElement` stays all the time. While the window is away, `element.focus()` of a script sends no event: the element that has
the focus in the end hears of it when the window is back. A page that starts in a window without the keyboard gets no `blur` for that.
A loss that ends in the same frame sends nothing, because opening a list can bring the app and its window to the front.

- **A window that takes the keyboard only on demand, or never** (`focus: 'on-demand'` and `'never'` in `@vue-godot/desktop`) would have no
  focus most of the time although the user works in it. So a press or a key also gives the page its focus. It ends when the window loses the
  keyboard, when another window of the app gets it, or with a press in another window like that. Godot does not tell such a window that the
  user went on to another app, so there `hasFocus()` can stay `true`. The end of the typing is a loss of the keyboard: the page gets
  `blur`, and has the focus again with the next press.
- **An app in the background** has no focus. On Android and iOS the engine can stop before it tells that the window lost the keyboard, so
  `document.setVisibility('hidden')` sends the events of the loss itself, before `visibilitychange`. With `'visible'` they come after it.
  Nothing comes twice when the window reports the same.
- **Two windows of one app.** A press in the window behind can reach its page before Godot says which window has the keyboard. The page that
  gets the focus then hears of it before the other one hears of its loss. In Chrome the loss comes first.

### Pages that change with the selection of text

With a mouse only, but for the last row, and as in Chrome. What a finger does stays as it was.

| Page | What happens now | What to do against it |
|---|---|---|
| It moves something with the mouse itself: a splitter, a list to sort, a board, a map, a slider made of `<div>`s. Also with `setPointerCapture()` or `touch-action: none` | The drag selects the text that it passes | `user-select: none` on what starts the drag, or `preventDefault()` on `pointerdown`, `mousedown` or `selectstart` |
| A double click opens or renames something | It also selects the word, a third one the paragraph | `user-select: none` |
| It prevents `pointerdown` | A press no longer gives the focus to a field or a button, and does not move an `<input type="range">` | Do not prevent it there |
| It uses the right button | On selected text the menu with Copy opens. On macOS the press selects the word below it first, so the menu opens on all text, also of a button | `preventDefault()` on `contextmenu`, as for a text field |
| It has its own Cmd+A, Ctrl+A, Cmd+C or Ctrl+C | The key also selects the page, or copies what is selected | `preventDefault()` on `keydown` |
| Its text has no `cursor` of its own | The mouse is an I-beam on it | `cursor: default`. `user-select: none` does it too |
| A `<label>` with text | A drag in the text does not press the control. A click does | |
| It looks for `getSelection`, `createRange`, `Range` or `ClipboardEvent` | It finds them, and goes the way of a browser | |

A drag selects nothing when it starts on a link, a button, a control, a picture, a `<canvas>`, a `<godot-view>`, `draggable="true"` or
`user-select: none`. An app without text to select sets `user-select: none` on `<html>`, and `user-select: text` where the user may copy.

### Editable elements

An element with `contenteditable` can be edited, with keys, a mouse, a finger, a screen keyboard and an input method. That is enough for
editors that are written for a browser: Tiptap 2, with ProseMirror, runs without changes.

- Each edit sends `beforeinput`, changes the document and sends `input`, both with the `inputType` of a browser: `insertText`,
  `insertParagraph`, `insertLineBreak`, `insertCompositionText`, `insertFromPaste`, `deleteByCut`, and `delete…` for a letter, a word and
  a line in both directions. A listener that prevents `beforeinput`, `keydown` or `keypress` does the work itself.
- Enter makes another block of the kind that the caret is in, and Shift+Enter a `<br>`. Backspace at the start of a block joins it to the
  one before. An empty block gets a `<br>` that holds it open.
- Arrows, Home and End move the caret, with Shift they select. Words and lines go with Alt and Cmd on Apple systems, and with Ctrl elsewhere.
- `copy`, `cut` and `paste` have `clipboardData`. The clipboard of Godot has only text. The `text/html` that was last copied in this app
  comes back with a paste as long as the clipboard has the text that went with it, so bold text stays bold between two editors.
- The context menu has Cut, Copy, Paste and Select all. It opens with the right button, and when a finger rests on the text.
- A link in an editable element does not open.
- `MutationObserver`, `document.getSelection()` and `selectionchange` tell an editor about each change.

What a browser has and this has not:

- **Undo.** Ctrl+Z does nothing by itself. Editors bring their own, as ProseMirror does.
- **`document.execCommand()`**, so there is no bold with Ctrl+B unless the editor does it.
- **Styles that an editor adds with a `<style>` at run time.** Import the stylesheet at build time. For ProseMirror these are
  `prosemirror-view/style/prosemirror.css` and `prosemirror-gapcursor/style/gapcursor.css`.
- A drag of selected text to another place, and pictures from the clipboard.

### Parts that the engine draws

The thumb of a slider, the color of a color field, the bar of a `<progress>` and the button of a file field. The engine also
moves the thumb, with a pointer and with the keys, and tells the value like that of a text field. The name of a chosen file
does not reach the engine, so the file field does not show it.

### Back

`document.handleBack()` closes the topmost entry: a list of ours, or a modal dialog, which gets `cancel` and then `close`. It returns
false when there is nothing to close. Then the app goes back in its router or leaves. `document.canHandleBack` tells it before the
gesture ends, for the preview of Android. A `cancel` with `preventDefault()` keeps the dialog open, and the answer is still true.

### Pictures

`<img>` asks for its picture once for all attributes that change together. The loader learns the size of the element on the screen, and
gives a picture that is at most twice as large in each direction. `loading="lazy"` waits until the element is 800 pixels from the screen.
`naturalWidth` and the layout always have the size of the original.
`image.mainColor` is the `[red, green, blue]` of most of the picture, for text that has to be readable on the picture. Browsers do not have it, and here is no
`<canvas>` to read pixels with. It is null for an icon of the app and for a picture that has not loaded.
Clear pixels beside a shape get the color of the shape first, because Godot would mix their black into the edge of an icon.

The loader gives the renderer about 1 MiB of new textures in a frame, so pictures that are ready together do not stop a scroll.
An element holds its picture only while it is in the document. One that comes back asks the cache again, without a second `load` event.
`new Image()` therefore fills the cache, but does not keep the picture for ever. After an error the same `src` can be set again.
A picture that failed, or has no `src`, shows its `alt` text. Chrome also draws an icon of 16 pixels, the engine does not.

`createImageLoader()` of `@vue-godot/dom/godot` downloads with `fetch`, decodes and shrinks on a worker thread, keeps decoded
pictures in memory (64 MiB that nobody shows) and files on the disk as long as `Cache-Control: max-age` allows, or `defaultMaxAge`
seconds without a `max-age`. An address with a signature is a new one in each answer of a server, so nothing of it would come from
the caches: `identify: (url) => url.split('?')[0]` gives the picture one name for all its addresses. A PNG of 1536 x 2048
takes 85 ms on a MacBook from `src` to `load`, and the longest frame meanwhile is 2.5 ms. A picture that shows in several sizes
is decoded for each: drawn much smaller than it is, it has jagged edges. When only the network has the file, a small place uses the large
picture and no second download starts. An imported picture of Godot always has its full size. `@vue-godot/html` has its own
loader; that one decodes on the main thread and does not know the size on the screen.

### Sounds

`<audio>` never appears on the page. A sound is loaded as a whole, so `readyState` goes from 0 to 4 at once and `duration` is exact.
`play()` rejects as in browsers: `AbortError` after `pause()` or another source, `NotSupportedError` when there is nothing to play. There is
no rule that a sound needs a tap first. An element that played in the page stops when it leaves the page; `new Audio()` plays on.

Only a sound that runs has an `AudioStreamPlayer` in the scene, so a page can forget its `Audio` without a call.
`createAudioLoader(parent)` of `@vue-godot/dom/godot` plays MP3, Ogg Vorbis and WAV, told by the first bytes and not by the name.
Godot has no decoder for AAC and Opus. `playbackRate` changes the pitch too. `loop` starts again with a small gap.

### Videos

`<video>` gives the address in `src` to `document.platform.loadVideo`. `createVideoLoader()` of `@vue-godot/dom/godot` hands it to the
decoder of the phone, Media3 on Android and `AVPlayer` on iOS. The picture goes to the engine without a copy by the processor: the system
writes it into an external texture, and a small viewport draws that into the texture of the element, once for each new picture. This works
with OpenGL only, so with the Compatibility renderer.

`readyState` goes up and down with the network, as in browsers. The element keeps its length, its place and its size when it leaves the page,
and gives its decoder back: a phone has only a few. So a list may keep many `<video>` elements, but only those in the page load.

### Streams

`<video>` and `<audio>` give the `MediaStream` in `srcObject` to `document.platform.playStream`. The engine gets the texture and the size
once, and again only when the size changes: a new picture is new content of the same texture. A stream is open while the element is in
the engine or plays, and closed otherwise, because the page can forget the element without a word. An element that comes back opens it
again without new events, and keeps the size of its last picture until then.

The players of the sound are below the root of the scene tree. So nothing opens again when an element moves to another window, and the
old one can close. The other way round, the element has to stop the sound itself when its own window closes.

### `v-html`

`innerHTML` leaves out every element that loads or runs something, and every `on…` attribute. There is no code path that turns text
into a script. Links in the HTML go to `document.onNavigate`, where the app decides. This is the whole proposal: no second
sanitizer in the runtime, and no switch for "trusted" HTML.

A `<template>` element keeps every element and attribute. Vue puts hoisted static content and all templates of Vapor through one,
and counts their nodes. The elements that are left out elsewhere do nothing here: a `<style>` has no effect, and an `<iframe>` is an empty box.

## Vapor

**Experimental and paused: nothing here is promised to work.** Vapor is the compile mode of Vue 3.6 without a virtual DOM, and
[`vaporCompiler`](../packages/dom/README.md#vapor) compiles an app to it. The code and its tests stay in the package, off by default, and get
no further work. Apps use the virtual DOM of Vue 3.5.

The release candidates of Vue 3.6 still change the compiled format. 3.6.0-rc.21 reads the props of a component in another form than rc.20, so a
package that was compiled before gets them wrong there: the pages in the Vapor `<RouterView>` of Vue Router 5.7.7, for example. And most component and icon
libraries have no Vapor version, while a page that mixes both modes in each row becomes slower. Look at it again when Vue 3.6 is stable
and the common component libraries have Vapor versions.

`vaporCompiler` has two known problems, and they are not fixed during the pause:

- It takes a name in a template as given when the script has that word anywhere: in a comment, in a string, or as `app.$t`. So a component with `$t()`
  in its template becomes a Vapor component, and fails when it runs.
- It compiles a component that gives its slot to a child as a function. When the child has a virtual DOM, the mount ends with an error.

What follows is the evaluation with 3.6.0-rc.20. A template becomes HTML text that is cloned, and one effect for each binding.
`runtime-vapor` works on `document` directly, so it runs on this DOM without a renderer of ours. Nothing was measured on a phone.

### What it costs and saves

`npm run bench:vapor`: the same templates, `godot-js-runtime` 0.4.0, release library, production mode of Vue.
7 starts of 15 rounds. Each start is a new process, the variants take turns, and a cell has the median of the starts, with the lowest and the highest.
Other programs were running on the MacBook (system load 7 to 11 on 12 cores), so compare the columns and not the single numbers.

| JavaScript, ms | VDOM 3.5 | VDOM 3.6 | Vapor | Vapor with `vaporInteropPlugin` |
|---|---|---|---|---|
| **1,002 elements in one template** | | | | |
| Mount | 5.65 (5.33–6.05) | 5.81 (5.31–6.39), +3 % | 3.78 (3.55–4.01), −33 % | 3.74 (3.59–4.62), −34 % |
| One class | 2.34 (2.13–2.50) | 2.35 (2.14–2.46), +1 % | 0.023 (0.015–0.030), −99 % | 0.030 (0.023–0.073), −99 % |
| 50 texts | 2.28 (2.07–2.41) | 2.27 (2.07–2.46), −0 % | 0.26 (0.23–0.30), −88 % | 0.26 (0.24–0.40), −88 % |
| Reverse | 2.43 (2.25–2.64) | 2.54 (2.24–2.69), +5 % | 0.28 (0.26–0.30), −88 % | 0.28 (0.27–0.33), −88 % |
| Unmount | 0.75 (0.67–0.82) | 0.76 (0.67–0.80), +2 % | 0.60 (0.56–0.66), −20 % | 0.65 (0.60–0.83), −13 % |
| **The same page, 3 components in each row** | | | | |
| Mount | 26.3 (24.3–35.8) | 26.7 (24.1–33.1), +2 % | 18.4 (17.7–33.0), −30 % | 20.3 (18.2–25.9), −23 % |
| One class | 0.85 (0.78–1.21) | 0.91 (0.79–1.11), +7 % | 0.70 (0.62–0.80), −18 % | 0.76 (0.64–0.89), −11 % |
| 50 texts | 3.68 (3.39–4.54) | 3.72 (3.43–4.59), +1 % | 1.00 (0.87–1.33), −73 % | 1.09 (0.89–1.27), −70 % |
| Reverse | 1.03 (0.94–1.21) | 1.10 (0.96–1.30), +7 % | 0.37 (0.32–0.52), −64 % | 0.37 (0.32–0.49), −64 % |
| Unmount | 2.19 (1.89–3.17) | 2.29 (1.91–2.90), +4 % | 1.76 (1.56–1.97), −20 % | 2.41 (1.75–2.84), +10 % |
| **A virtual list** | | | | |
| Mount | 0.78 (0.71–0.86) | 0.75 (0.71–0.81), −4 % | 0.60 (0.53–0.65), −23 % | 0.65 (0.58–0.81), −17 % |
| Frame, 1 row | 0.33 (0.30–0.37) | 0.32 (0.30–0.39), −2 % | 0.15 (0.14–0.16), −54 % | 0.16 (0.15–0.21), −51 % |
| Frame, 4 rows | 0.46 (0.44–0.57) | 0.46 (0.45–0.59), +0 % | 0.28 (0.26–0.31), −40 % | 0.29 (0.27–0.37), −37 % |
| Heap of the first page, KB | 1,302 | 1,301 (−0 %) | 927 (−29 %) | 934 (−28 %) |
| Heap of the second page, KB | 5,009 | 4,684 (−6 %) | 2,794 (−44 %) | 2,971 (−41 %) |
| Heap at the start, KB | 9,021 | 9,012 | 9,142 | 10,232 |
| Bundle, minified KB (gzip) | 175 (61) | 180 (63) | 199 (69) | 300 (108) |

- The mount takes a quarter to a third less JavaScript. More than half of what is left is this DOM, which clones the rows and writes them to the batch. Vapor does not change that part.
- An update costs what changes, not what the page has. Most of them take a half to a hundredth of the time.
- Two gain less. "One class" on the second page gives a new `chosen` to each of the 143 rows, so 143 effects run. In "4 rows" the building of the rows counts as well.
- Vue 3.6 with the virtual DOM is as fast as 3.5.

The engine does the same work for both, so a frame becomes shorter by its script only (5 starts, system load 7 to 13):

| ms | JavaScript, VDOM 3.5 | JavaScript, Vapor | Native call, layout and paint, VDOM 3.5 | The same, Vapor |
|---|---|---|---|---|
| Mount, first page | 5.79 (5.68–6.05) | 4.00 (3.69–6.64), −31 % | 13.9 (12.9–14.3) | 13.3 (12.1–23.2) |
| Mount, second page | 25.9 (25.2–67.1) | 18.4 (17.2–56.2), −29 % | 13.7 (12.7–25.2) | 13.3 (12.2–27.8) |
| One class, first page | 2.40 (2.36–2.58) | 0.047 (0.033–0.056), −98 % | 0.33 (0.29–0.35) | 0.25 (0.20–0.32) |
| 50 texts, first page | 2.31 (2.23–2.44) | 0.32 (0.31–0.37), −86 % | 0.98 (0.87–1.16) | 0.75 (0.66–1.27) |
| Reverse, first page | 2.64 (2.46–3.20) | 0.31 (0.28–0.37), −88 % | 2.43 (2.40–2.69) | 2.31 (2.04–3.82) |
| A frame of the virtual list, 1 row | 0.31 (0.31–0.43) | 0.15 (0.15–0.28), −50 % | 0.29 (0.29–0.44) | 0.30 (0.28–0.42) |

### Where the modes meet

An app that has a VDOM component anywhere, such as `<RouterView>`, needs `vaporInteropPlugin`. It adds 101 KB to the bundle (39 KB with gzip) and 1.1 MB to
the heap at the start. After that it matters how often the mode changes, not that it changes:

| 143 rows of 3 components, ms | All VDOM 3.5 | All Vapor | Vapor page and rows, 2 VDOM components in each row | VDOM page, Vapor rows |
|---|---|---|---|---|
| Mount | 26.3 (24.3–35.8) | 20.3 (18.2–25.9), −23 % | 43.2 (36.7–94.3), +64 % | 21.2 (18.8–26.3), −20 % |
| One class | 0.85 (0.78–1.21) | 0.76 (0.64–0.89), −11 % | 0.89 (0.67–2.22), +5 % | 1.04 (0.83–1.45), +22 % |
| 50 texts | 3.68 (3.39–4.54) | 1.09 (0.89–1.27), −70 % | 3.62 (2.93–7.63), −2 % | 2.24 (1.79–3.05), −39 % |
| Reverse | 1.03 (0.94–1.21) | 0.37 (0.32–0.49), −64 % | 0.44 (0.33–0.58), −57 % | 1.30 (1.11–1.64), +26 % |
| Heap of the page, KB | 5,009 | 2,971 | 8,484 | 3,113 |

"All Vapor" here is a Vapor page in an app made with `createApp`, so a VDOM frame around a Vapor page costs the plugin and little else. A VDOM component in every
row of a long list costs more than Vapor saves: exclude the whole list, or give the row Vapor components.
An icon library and `<RouterLink>` count as such components. In a trial with 24 rows of one link and two icons, the mount took 48 % more time than with the virtual DOM of
3.5, and 21 % less when the link and the icons were Vapor too. So look at the rows of an app before the switch.

### What was tested

- `npm run test:slice -- --vapor`: both pages compiled to Vapor, in Chrome and on the engine. HTML, focus, scroll and values are equal in all 52 snapshots,
  2,376 of 2,376 boxes are within 1 px, and the events differ only in the ways of the table [below](#known-differences-to-chrome).
- `test/vapor.test.mjs`: one app in five builds: the virtual DOM of 3.5, all Vapor in `createApp` and in `createVaporApp`, VDOM children in Vapor pages, Vapor children in VDOM pages. It has
  Vue Router with `<RouterLink>`, `<RouterView>` and `custom`, `<KeepAlive>`, `<Transition>`, `<TransitionGroup>`, `<Teleport>`, `<Suspense>` and async components, `v-model` on
  every control and on a component, template refs, scoped styles, slots, fallthrough attributes and event modifiers. After each of 40 steps the document is the same.
  One difference comes from Vue and is the same in jsdom: `onActivated` does not run at the first mount when a `<KeepAlive>` in a Vapor component gets its child from `<RouterView>`.
- The unit tests of `@vue/runtime-vapor`, without its end-to-end and garbage collection tests: 5,224 of 5,283 pass here. `customElement.spec.ts` with 107 more does not load without `customElements`. All of them pass on jsdom.

| The 59 others | Reason |
|---|---|
| 12 with `customElements` or a shadow root, 7 with MathML | Out |
| 9 with `onclick` as a text | Out: text is never run as code |
| 9 that continue HTML of a server | They need live lists of nodes, `style[0]` or the repair of broken HTML. There is no server HTML here |
| 5 with `FormData(form)`, 5 with properties of `<video>`, 8 with `defaultChecked`, `valueAsNumber` or `ariaLabel` | Members that this DOM does not have |
| 2 with `0` and `border` in `style` | As in the tests of `runtime-dom` |
| 2 with the `error` event of the window and the name `[object HTMLLIElement]` | Members that this DOM does not have |

### What Vapor does not have

These are limits of Vue, not of this DOM. `vaporCompiler` finds the first group and leaves the component with the virtual DOM:

- Components without `<script setup>`, `getCurrentInstance()`, custom directives with the interface of today, `@vue:mounted` on elements, and
  `app.config.globalProperties` in templates (`$route`, `$t`). The compiler of Vue accepts such a template, and it fails when it runs.
- A ref to a component has no `$el`, `$props` or `$refs`. `v-memo` is ignored.
- `getCurrentInstance()` is null in the composables of a Vapor component too, and no compiler of single files can see that. `tryOnMounted()` of VueUse then runs
  its function at once. Vue Router's `<RouterLink>` and `<RouterView>` are VDOM components, and they work through the plugin.

### Templates of Godot nodes

`@vue-godot/runtime-tscn` cannot use Vapor. Its renderer comes from `createRenderer` of `@vue/runtime-core`, and `runtime-vapor` has nothing like it: its node
operations are functions of the module that call `document.createElement`, `document.createTextNode` and `template.innerHTML`, and the rest of the runtime reads
`parentNode`, `nextSibling` and `instanceof Element` from the nodes in more than 200 places. The compiler is no obstacle: with `isCustomElement` a `<Label>` becomes `createCustomElement('Label', …)`.

Two ways would work, and neither is worth it now. A copy of `runtime-vapor` with other node operations has to follow each release of 11,700 lines that still change
every week. Or a `document` whose elements own Godot nodes, as this package does for the engine: one more JavaScript object for each node, and properties that take a
`Vector2` or a `Resource` instead of text. Look at it again when Vue gives Vapor an interface for renderers.

## Tests

- `npm test`: unit tests on `FakeHost`. One makes 6,000 random changes, one 60 random orders of a keyed list. The tree in
  the engine must equal the document, every operation must name a known node, and no id may stay behind. `test/pages.test.mjs` changes the page 50 times and
  asks the garbage collector for the old elements; it also has teleported dialogs, removal during an event and composition.
- `npm run test:vue`: the unit tests of `@vue/runtime-dom` 3.5.48. All of them pass on jsdom (302 of 302).

| Tests | This DOM |
|---|---|
| All files but custom elements | 207 of 218 |
| `customElement.spec.ts` | 0 of 84, there are no custom elements |

| The 11 others | Reason |
|---|---|
| 6 tests with `customElements` or a shadow root | Out |
| An error in a listener as an `error` event of the window | It goes to `console.error` |
| `onclick` as a text | Out: text is never run as code |
| `0` becomes `0px`, `border` fills `border-bottom` | `style` keeps what was written. The engine reads it by the rules of CSS |
| `display` is `block` by default | Needs the cascade, so the engine, not `FakeHost` |

- `npm run test:slice`: two pages go through the same steps in Chrome and on the engine. Both get real input: taps, a drag, typed text,
  Tab, Enter, Escape and arrow keys, and another window size. The first page has `v-if`, `v-show`, `v-model`, a keyed `<TransitionGroup>`,
  `Teleport`, refs, a form and a modal dialog. The second one has `Transition`, `KeepAlive`, dialogs in dialogs, range, number, radio and
  validation, pointer capture, both observers, `matchMedia` and pictures from a local server.

| 52 snapshots | Result |
|---|---|
| HTML; focus, page scroll, values, text selection | Equal in all |
| Boxes within 1 px | 2,376 of 2,376 |
| Events | Equal in all, but for the differences below. In 22 snapshots without any difference |
| Requests for pictures (`srcset`, `lazy`) | The same ones |

  Then the engine runs 42 checks alone (`bench/checks.ts`): select list, Back, dragged slider, palette, place of the validation message,
  decoded size and caches of pictures, computed values, a transition and a `<Transition>` that waits for it, 50 page changes with pictures and dialogs, the focus after a dialog, a sound from start to end, and a 3D scene in `<godot-view>` that stops outside the screen, with its sound.

- `npm run test:desktop`: one page with a mouse and a keyboard. `bench/desktop-page.ts` runs in Chrome too, with the input of Playwright, and
  every answer has to be the same: the order of `scroll` and frame callbacks after each way in which a script scrolls, `:hover` and `:active`, a press of the right button
  in a selection, the events of each button, a notch of the wheel, a mouse that rests, and the text that the mouse or a script selects, with its events and boxes. `bench/desktop.ts` runs on the engine alone: the lists of `<select>`,
  the same list and the palette from inside a modal dialog and an entry that a press outside closes, the text of a `title`, the context menu with a clipboard of its
  own, undo after its Cut and Paste, the menu and the `copy` event of selected text, and that the first picture after a jump in a long list has its rows.

- `npm run test:nuxt -- <folder with nuxt>`: the client bundle of a small Nuxt app (`bench/nuxt`) runs unchanged on `FakeHost`,
  and with `--godot` on the engine with real taps. A CommonJS bundle has to define `import.meta.url`, because Vite resolves its chunks against it.
  `<NuxtLink>` with a query and a fragment, a route object, `replace`, `custom` with `navigate()`, an outside link, `target="_blank"`,
  the active class and Back give the values of Chrome with the same build (Nuxt 4.7.1).

### Known differences to Chrome

| Difference | Reason |
|---|---|
| Chrome moves the focus between `mousedown` and `mouseup`, here it moves after `mouseup` | The engine learns the answer to `mousedown` with the end of the tap |
| A tap on plain content of a dialog gives the dialog the focus in Chrome | The engine does not focus a dialog |
| A tap on a range slider makes no mouse events and no focus in Chrome | Here a range is like the other controls |
| `IntersectionObserver` compares with its root only | A scroll container in between does not clip |
| With two windows, Chrome tells the loss of the keyboard first and then the gain. Here a press in the other window can come before both | Godot moves the keyboard after the press |
| Chrome sends `focusout` when the focused element is removed | The contract of the engine leaves it out |
| Chrome sends `beforeinput` for Enter in a field with one line | Left out by the engine |
| Chrome sends `scrollend` together with the `scroll` of a script, here it comes one frame later | The engine sends it, with its own frame |
| When the user scrolls, Chrome runs `requestAnimationFrame` after `scroll`, in the same frame. Here it is the next frame | Godot runs the callbacks at the start of a frame |
| When a callback of `requestAnimationFrame` scrolls, Chrome sends `scroll` in the next frame. Here it comes before the picture of this one | A list that fills itself is never drawn empty |
| When the mouse goes to another element, Chrome sends the pointer events of both elements and then the mouse events. Here one element comes after the other | The engine sends one event for each element |
| In a text field Copy sends no `copy` event, Paste no `paste`, Cut no `cut` | The engine does these itself |
| While a text field has the focus, `getSelection()` is empty. In Chrome it has a caret beside the field | The engine has one selection, and the field has it |
| `getRangeAt(0)` is a new `Range` each time, and does not change with the document or the selection | A script that keeps it calls `addRange()` or `setBaseAndExtent()` |
| A drag that starts in selected text selects anew, with a `selectstart` when the mouse moves. Chrome drags the text | There is no `DragEvent` |
| `close` of a dialog and `toggle` need `setTimeout` | `@vue-godot/browser` has to be installed before the DOM |

The end-to-end tests of `Transition` in vuejs/core need a real browser and did not run. A unit test covers one leave transition.
