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
showed each picture. `scripts/scroll-sum.mjs` makes the tables.
`godot-js-runtime` 0.3.0 runs promise jobs once for each frame, after drawing. So Vue answers an event of the engine one frame late.
The test `delay` shows it: it sends keys through the input queue of Godot and counts the pictures drawn between the event and the update of Vue.
With 0.3.0 on a MacBook that is 1 for each key; 0 would be an update in the same frame.

No number comes from a phone yet.

## Architecture

```text
vue (stock)  ->  document, elements, events      packages/dom, JavaScript
                   | Bridge: ids, ChangeBatch, HostEvent
                 ElementHost                     contract of packages/css
```

- **The engine only knows nodes that are in the document.** Vue builds a tree detached. When it is inserted, one walk writes
  it to the batch. A template, a clone or a tree that nobody inserts costs no native call.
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
  browsers. One event for each box and frame: when a listener scrolls again, the next event comes with the next frame. The engine sends
  the events of wheel, finger, keys and smooth scrolling itself, before the picture and after the callbacks of the frame.
- **`:hover` and `:active`** in `matches`, `closest` and `querySelector` mean the element below the mouse and the one that a button or a
  finger holds down, with their parents and the control of their label. They change before the listeners run, as in browsers. A finger
  has no `:hover`. On a touch screen the DOM starts to follow the finger when a script asks for the first time, so the answer is right from the next press on.
- **Buttons of the mouse**: `click` is for the main one, `auxclick` for all others. `detail` of `mousedown`, `mouseup` and `auxclick` counts the
  presses in a row. A disabled control gets only `pointerdown`, `pointerup`, `contextmenu` and `auxclick`.
- **Composition** (Pinyin, Kana): `isComposing` is true on keys and `input` meanwhile, and Enter has no default action. The engine
  sends the result as typed text after `compositionend`, whose `data` is therefore empty. When script writes the value or the page
  leaves, the DOM sends the `compositionend` that `v-model` waits for.
- **`<select>`** has one text in the engine, the label of the chosen option. The options stay in JavaScript.
- **The list of a `<select>` and the palette of a color field** depend on `Environment.hover`. With a mouse they open below the control, or above it
  when there is more space, with the font and the colors of the control, and the page behind does not get darker. On a touch screen they are a sheet in the middle.
  A list stays inside the window of its document, so a small window gets a list that scrolls. A new size of the window closes it.
- **Keys of a `<select>`** are those of Chrome on Windows and Linux, on every system. Closed: arrows, Home, End, the Page keys and the first letters change the value;
  Space, Enter, F4 and Alt with an arrow open the list. Open: the same keys and the mouse move a mark, Enter, Space, Tab or a click take it, and Escape,
  Alt with an arrow or a click beside the list change nothing. Chrome on macOS opens the list of the system instead.
- **`title`**: where `Environment.hover` is true, the text comes below the mouse when it rests for half a second. A press, a key, the wheel or
  ten seconds hide it. A `title` that changes meanwhile shows the new text the next time. Class for the app: `vg-tooltip`.
- **The context menu of a text field** has Cut, Copy, Paste and Select all. It opens where `Environment.hover` is true, with the right button, the menu
  key or Shift+F10, when no listener prevents `contextmenu`: a page that has its own menu calls `preventDefault()` as in a browser. A press in a
  selection keeps it. The field keeps the focus, and until the menu closes the keys belong to the menu: arrows, Home, End, Enter, Space, Escape. A
  press beside it only closes it. Cut and Paste send `beforeinput` and `input` (`deleteByCut`, `insertFromPaste`) and keep to `maxlength`. The
  text goes through `navigator.clipboard` of `@vue-godot/browser`; without it, and where there is nothing to do, an entry is grey. A
  password cannot be cut or copied. Other words: `document.menuText`. Classes: `vg-menu`, `vg-menu-item`. A touch screen has no such menu.
- **What the page does not see** — the list of a `<select>`, the palette of a color field, a validation message, a `title`, a context menu — is a small
  tree outside the document. The engine gets it as a part of `<html>` in the top layer. Queries and `activeElement` do not show it.
- **The DOM has no Godot code.** What needs the platform comes through `document.platform`: pictures, file, date and
  color pickers. `@vue-godot/dom/godot` has the picture loader and the 3D view.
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
| `src/menu.ts` | The context menu of a text field |
| `src/image.ts`, `src/audio.ts`, `src/view.ts` | `<img>`, `<audio>` and `<godot-view>` |
| `src/observers.ts`, `src/mutations.ts` | `ResizeObserver`, `IntersectionObserver`, `MutationObserver` |
| `src/platform.ts`, `src/godot` | What the platform provides, and its Godot part: loaders for pictures and sounds, `SceneView` |
| `src/events.ts` | Event classes and the dispatch |
| `src/bridge.ts` | The only file that talks to `ElementHost` |
| `src/document.ts`, `src/window.ts`, `src/media.ts` | `document`, `matchMedia`, `getComputedStyle`, environment |
| `src/style.ts`, `src/lists.ts`, `src/selectors.ts`, `src/html.ts` | `style`, `classList` and `dataset`, selectors, HTML text |
| `src/globals.ts`, `src/install.ts` | `installDom` |
| `src/vue.ts` | `createWindowApp`, `useWindow`. The only file that imports Vue |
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
   `matchMedia`, `getComputedStyle`, `scrollTo`, `scrollBy`, `open`, `Image`, `Audio` and the event methods. Classes are the same in all windows, so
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
loads its tables and fonts again. `hasFocus()` does not know which window is in front.

**Tests.** `packages/dom/test/windows.test.mjs`: two documents on two `FakeHost`s, components of both, nodes that move from one to the
other, and no id left behind. `npm run test:windows`: a Godot `Window` with its own `SurfaceHost`, real input events in both windows, and
the boxes of the same component in both. It runs without a display, where Godot draws the second window inside the first one.

## DOM members

**In** means built. "Contract" marks members that were tested with `FakeHost` only, because the engine does not have them yet
or because no test on the engine uses them.

| Area | In | Later | Out |
|---|---|---|---|
| Tree | `append`, `prepend`, `before`, `after`, `replaceWith`, `insertBefore`, `appendChild`, `removeChild`, `replaceChild`, `replaceChildren`, `remove`, `cloneNode`, `contains`, `isConnected`, `getRootNode`, `compareDocumentPosition`, `insertAdjacentElement`, `insertAdjacentHTML`, `children` and siblings, fragments, `<template>` | | Live collections (`childNodes` and `children` are snapshots), shadow DOM, custom elements, `Range`, `TreeWalker` |
| Text | `textContent`, `innerText`, `innerHTML`, `outerHTML` (read) | | Repair of broken HTML, `document.write` |
| Attributes | `get`/`set`/`has`/`remove`/`toggleAttribute`, `…NS`, `id`, `className`, `classList`, `dataset`, `style`, `hidden`, `title` with its text below the mouse, `lang`, `dir`, `tabIndex` | `inert`, `contentEditable` | Code in `on…` attributes, `Attr` nodes |
| Queries | `querySelector(All)`, `matches`, `closest`, `getElementById`, `getElementsBy…`, `elementFromPoint` (contract); all combinators, attributes, `:not`, `:is`, `:where`, `:has`, `:nth-child`, form states, `:hover`, `:active` | `:nth-of-type`, `:has(> x)` | Pseudo elements |
| Measure | `getBoundingClientRect`, `scrollTop`; `getClientRects`, `offset…`, `client…` (contract); `getComputedStyle` | Rects of an inline text range | |
| Scroll | `scrollIntoView`, `scrollTop =`, `scrollTo`, `scrollBy`, `window.scrollTo` | | |
| Events | All event classes of the contract, capture, `once`, `passive`, `signal`, `on…` properties, `CustomEvent`, `click()` | `ClipboardEvent`, `DragEvent` and `DataTransfer`, touch events | `document.createEvent` |
| Pointer | Pointer and mouse events, enter and leave, capture, `auxclick`, `contextmenu` | More than one primary pointer | |
| Focus | `focus`, `blur`, `activeElement`, focus events | `autofocus` outside a dialog | |
| `<dialog>` | `showModal`, `show`, `close`, `requestClose`, `returnValue`, `cancel`, `close`, dialogs in dialogs, a press on the backdrop, Back, `method="dialog"` | Popover attributes | |
| Forms | `<form>`: `submit`, `requestSubmit`, `reset`, `elements`, Enter; `<label for>`; `<button type>`; validation with `validity`, `invalid`, `setCustomValidity`, `validationMessage`, the message on the screen and `:invalid` | `:user-invalid` in the engine, `FormData(form)` | Submit to a server by the page |
| Controls | `value`, `checked`, `indeterminate`, `selectionStart`, `setSelectionRange`, `select()`; checkbox, radio, number, range and color (the engine draws them and moves the thumb), select with its list; the context menu of a text field; file and date through `document.platform` | A date picker of our own | |
| `<img>` | `src`, `srcset`, `sizes`, `loading`, `currentSrc`, `complete`, `naturalWidth`, `decode()`, `load`, `error`, `new Image()` | | `<picture>`, animated pictures |
| `<a>` | `href` and its parts, `target`, `download`, `#fragment`; everything else goes to `document.onNavigate`, `window.open` too | | |
| `<audio>`, `Audio` | `play`, `pause`, `load`, `currentTime`, `duration`, `ended`, `volume`, `muted`, `playbackRate`, `loop`, `autoplay`, `preload`, `<source>`, `canPlayType`, `error`, events | | Built-in controls, `buffered`, Media Source, Web Audio |
| `<video>` | | The same members | Media Source |
| 3D | `<godot-view>` with `control` | | `<canvas>` contexts |
| Observers | `ResizeObserver`, `IntersectionObserver`, `MutationObserver` | | |
| Document | `title`, `URL`, `baseURI`, `location`, `cookie` (memory; `keepCookies(createCookieFile())` keeps those with `Max-Age` or `Expires` for the next start), `visibilityState`, `hidden`, `head`, `body`, `defaultView`, `adoptNode`, `importNode`, `matchMedia`, `innerWidth`, `devicePixelRatio` | `execCommand('copy')` | Frames, `document.open` |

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

The loader gives the renderer about 1 MiB of new textures in a frame, so pictures that are ready together do not stop a scroll.
An element holds its picture only while it is in the document. One that comes back asks the cache again, without a second `load` event.
`new Image()` therefore fills the cache, but does not keep the picture for ever. After an error the same `src` can be set again.
A picture that failed, or has no `src`, shows its `alt` text. Chrome also draws an icon of 16 pixels, the engine does not.

`createImageLoader()` of `@vue-godot/dom/godot` downloads with `fetch`, decodes and shrinks on a worker thread, keeps decoded
pictures in memory (64 MiB that nobody shows) and files on the disk as long as `Cache-Control: max-age` allows. A PNG of 1536 x 2048
takes 85 ms on a MacBook from `src` to `load`, and the longest frame meanwhile is 2.5 ms. `@vue-godot/html` has its own
loader; that one decodes on the main thread and does not know the size on the screen.

### Sounds

`<audio>` never appears on the page. A sound is loaded as a whole, so `readyState` goes from 0 to 4 at once and `duration` is exact.
`play()` rejects as in browsers: `AbortError` after `pause()` or another source, `NotSupportedError` when there is nothing to play. There is
no rule that a sound needs a tap first. An element that played in the page stops when it leaves the page; `new Audio()` plays on.

Only a sound that runs has an `AudioStreamPlayer` in the scene, so a page can forget its `Audio` without a call.
`createAudioLoader(parent)` of `@vue-godot/dom/godot` plays MP3, Ogg Vorbis and WAV, told by the first bytes and not by the name.
Godot has no decoder for AAC and Opus. `playbackRate` changes the pitch too. `loop` starts again with a small gap.

### `v-html`

`innerHTML` leaves out every element that loads or runs something, and every `on…` attribute. There is no code path that turns text
into a script. Links in the HTML go to `document.onNavigate`, where the app decides. This is the whole proposal: no second
sanitizer in the runtime, and no switch for "trusted" HTML.

## Tests

- `npm test`: 70 tests on `FakeHost`. One makes 6,000 random changes, one 60 random orders of a keyed list. The tree in
  the engine must equal the document, every operation must name a known node, and no id may stay behind. `test/pages.test.mjs` changes the page 50 times and
  asks the garbage collector for the old elements; it also has teleported dialogs, removal during an event and composition.
- `npm run test:vue`: the unit tests of `@vue/runtime-dom` 3.5.29. All of them pass on jsdom (219 of 219).

| Tests | This DOM |
|---|---|
| All files but custom elements | 144 of 151 |
| `customElement.spec.ts` | 0 of 68, there are no custom elements |

| The 7 others | Reason |
|---|---|
| 3 tests with `customElements` | Out |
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
  in a selection, and the events of each button. `bench/desktop.ts` runs on the engine alone: the lists of `<select>`, the text of a `title`, the context menu with a clipboard of its
  own, and that the first picture after a jump in a long list has its rows.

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
| `getBoundingClientRect()`, `getClientRects()` and `offsetWidth` of an element with `display: inline` cover its text only: no padding, no border, no box inside. With a box and no text (a link around a picture) all numbers are 0, and `IntersectionObserver` never reports it | The engine reports the lines of the text. What is drawn is right. Give an element that is measured `inline-block`, `inline-flex` or `block`; buttons, fields and items of a flex or grid box are right without it |
| `IntersectionObserver` compares with its root only | A scroll container in between does not clip |
| Chrome sends `focusout` when the focused element is removed | The contract of the engine leaves it out |
| Chrome sends `beforeinput` for Enter in a field with one line | Left out by the engine |
| Chrome sends `scrollend` together with the `scroll` of a script, here it comes one frame later | The engine sends it, with its own frame |
| When the user scrolls, Chrome runs `requestAnimationFrame` after `scroll`, in the same frame. Here it is the next frame | Godot runs the callbacks at the start of a frame |
| `matches(':active')` is true while any button is down, as in Chrome. In CSS `:active` is only for the main button | The engine sets its state itself |
| When the mouse goes to another element, Chrome sends the pointer events of both elements and then the mouse events. Here one element comes after the other | The engine sends one event for each element |
| The side buttons of a mouse send no events | The engine does not pass them on yet |
| After Cut or Paste of the context menu, undo does not go back before it | The engine starts a new history when a script writes the text |
| Paste sends no `paste` event, Cut no `cut` | There is no `ClipboardEvent` |
| `close` of a dialog and `toggle` need `setTimeout` | `@vue-godot/browser` has to be installed before the DOM |

The end-to-end tests of `Transition` in vuejs/core need a real browser and did not run. A unit test covers one leave transition.
