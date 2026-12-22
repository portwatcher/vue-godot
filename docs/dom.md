# DOM Subset

Status: **prototype**, package `@vue-godot/dom` (private, not published). It lets the compiled templates of a web app
(`createElementVNode('div', …)`) and its small DOM code run on the [CSS engine](css-engine.md).

## Decision: the stock `@vue/runtime-dom`

There were two ways: run Vue's own `@vue/runtime-dom` on a DOM subset, or write a renderer that knows our
classes. The benchmark has both on the same DOM. List with 1,002 elements and 573 texts, JavaScript only, Apple M3 Pro,
Godot 4.8, release build of `godot-js-runtime` 0.2.0 (QuickJS), Vue 3.5 in production mode, median of 25 rounds:

| Step, ms | Vue without a host | DOM without Vue | Own renderer | `@vue/runtime-dom` |
|---|---|---|---|---|
| Mount | 3.49 | 8.28 | 11.97 | 12.31 |
| Mount, for each element | 3.5 µs | 8.3 µs | 12.0 µs | 12.3 µs |
| One class changes | 2.75 | – | 2.95 | 2.90 |
| 50 texts change | 2.75 | – | 2.99 | 2.93 |
| Reverse the keyed list | 2.88 | – | 3.13 | 3.09 |
| Unmount | 0.44 | 0.27 | 0.68 | 0.68 |
| Heap for each element | 867 B | 590 B | 1,371 B | 1,362 B |

The own renderer is at most 3 % faster at the mount and equal in all other steps. So we use `@vue/runtime-dom`: `v-model`,
`v-show`, modifiers, `Transition`, `TransitionGroup`, scoped styles and every library that imports `vue` work without an alias
or a copy. The updates are almost only Vue's own comparison of the 143 rows.

With the engine, the same mount is 12.4 ms JavaScript, 0.5 ms native call, 6.9 ms layout and 5.2 ms paint. The mount
sends 4,157 operations in 102 KB. 5 ms of the 12.3 ms encode this buffer: without any encoding, the mount takes 6.9 ms.
A click through capture and bubble takes 30 µs, a `pointermove` 15 µs.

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
  is needed. As in a browser, scroll position and running transitions are lost. A move keeps the node, and a move into a
  detached parent keeps it too (`detach`): `<KeepAlive>` does that.
- **Several writes to `style` become one operation**, in a microtask or before the next read.
- **A read applies all writes before it.** `getBoundingClientRect()` after a change is exact, and costs a layout.
- **Events**: the engine is asked for a type once, at the root, when the first listener is added. The DOM runs capture, target
  and bubble, then the default action, and returns `prevented`. `mouse…`, `…enter`, `…leave`, `dblclick`, `focus`, `blur`,
  `submit`, `invalid`, `cancel`, `close`, `toggle` and `lostpointercapture` are made here.
- **`<select>`** has one text in the engine, the label of the chosen option. The options stay in JavaScript.
- `window` is `globalThis`. Events that `@vue-godot/browser` sends to `window` (`popstate`, `storage`, `online`) are passed on.

### Files

| Path | Content |
|---|---|
| `src/tree.ts` | `Node`, `Text`, `Comment`, `DocumentFragment`, `Element`, `HTMLElement`, `SVGElement` |
| `src/elements.ts` | Elements with behaviour: form controls, `<dialog>`, `<details>`, `<label>`, `<a>`, `<template>` |
| `src/events.ts` | Event classes and the dispatch |
| `src/bridge.ts` | The only file that talks to `ElementHost` |
| `src/document.ts`, `src/window.ts`, `src/media.ts` | `document`, `matchMedia`, `getComputedStyle`, environment |
| `src/style.ts`, `src/lists.ts`, `src/selectors.ts`, `src/html.ts` | `style`, `classList` and `dataset`, selectors, HTML text |
| `src/globals.ts`, `src/install.ts` | `installDom` |
| `src/testing.ts` | `FakeHost` |
| `bench` | The compared renderers and the slice page |

## DOM members

**In** means built. "Contract" marks members whose native side does not exist yet: they are tested with `FakeHost` only.

| Area | In | Later | Out |
|---|---|---|---|
| Tree | `append`, `prepend`, `before`, `after`, `replaceWith`, `insertBefore`, `appendChild`, `removeChild`, `replaceChild`, `replaceChildren`, `remove`, `cloneNode`, `contains`, `isConnected`, `getRootNode`, `compareDocumentPosition`, `insertAdjacentElement`, `insertAdjacentHTML`, `children` and siblings, fragments, `<template>` | | Live collections (`childNodes` and `children` are snapshots), shadow DOM, custom elements, `Range`, `TreeWalker` |
| Text | `textContent`, `innerText`, `innerHTML`, `outerHTML` (read) | | Repair of broken HTML, `document.write` |
| Attributes | `get`/`set`/`has`/`remove`/`toggleAttribute`, `…NS`, `id`, `className`, `classList`, `dataset`, `style`, `hidden`, `title`, `lang`, `dir`, `tabIndex` | `inert`, `contentEditable` | Code in `on…` attributes, `Attr` nodes |
| Queries | `querySelector(All)`, `matches`, `closest`, `getElementById`, `getElementsBy…`, `elementFromPoint` (contract); all combinators, attributes, `:not`, `:is`, `:where`, `:has`, `:nth-child`, form states | `:nth-of-type`, `:has(> x)` | Pseudo elements |
| Measure | `getBoundingClientRect`, `getClientRects`, `offset…`, `client…`, `scroll…`, `getComputedStyle` (all but the first: contract) | Rects of an inline text range | |
| Scroll | `scrollTo`, `scrollBy`, `scrollIntoView`, `scrollTop =`, `window.scrollTo` (contract) | | |
| Events | All event classes of the contract, capture, `once`, `passive`, `signal`, `on…` properties, `CustomEvent`, `click()` | `ClipboardEvent`, `DragEvent` and `DataTransfer`, touch events | `document.createEvent` |
| Pointer | Pointer and mouse events, enter and leave, capture (contract) | More than one primary pointer | |
| Focus | `focus`, `blur`, `activeElement`, focus events (contract) | `autofocus` outside a dialog | |
| `<dialog>` | `showModal`, `show`, `close`, `requestClose`, `returnValue`, `cancel`, `close`, Back, `method="dialog"` (top layer: contract) | Popover attributes | |
| Forms | `<form>`: `submit`, `requestSubmit`, `reset`, `elements`, Enter; `<label for>`; `<button type>`; validation with `validity`, `invalid`, `setCustomValidity` | Validation message on the screen, `:user-invalid` and `:invalid` in the engine, `FormData(form)` | Submit to a server by the page |
| Controls | `value`, `checked`, `indeterminate`, `selectionStart`, `setSelectionRange`, `select()`; checkbox, radio, select and options | The list of `<select>`, `range`, `color`, date and file pickers | |
| `<img>` | Attributes | Loading, `srcset`, `lazy`, decoded size, cache, `load`, `error` | |
| `<video>`, `<audio>`, `Audio` | | `play`, `pause`, `currentTime`, events | Media Source |
| 3D | | A host element for a Godot scene (`setControl`) | `<canvas>` contexts |
| Observers | `ResizeObserver` (contract), `MutationObserver` | `IntersectionObserver`; a `ResizeObserver` on an element that is inserted later | |
| Document | `title`, `cookie` (memory), `visibilityState`, `hidden`, `head`, `body`, `defaultView`, `matchMedia`, `innerWidth`, `devicePixelRatio` | `execCommand('copy')` | Frames, `document.open` |

### `v-html`

`innerHTML` leaves out every element that loads or runs something, and every `on…` attribute. There is no code path that turns text
into a script. Links in the HTML go to `document.onNavigate`, where the app decides. This is the whole proposal: no second
sanitizer in the runtime, and no switch for "trusted" HTML.

## Tests

- `npm test`: 27 tests on `FakeHost`. One makes 6,000 random changes, one 60 random orders of a keyed list. The tree in
  the engine must equal the document, every operation must name a known node, and no id may stay behind.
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

- `npm run test:slice`: one page with `v-if`, `v-show`, `v-model`, a keyed `<TransitionGroup>`, `Teleport`, refs, a form and
  modifiers goes through the same 10 presses in Chrome and on the engine. After each step the HTML is equal, and all 416 of 416
  boxes are within 1 px. The presses are `click` events that the test sends, because the engine has no input yet.

The end-to-end tests of `Transition` in vuejs/core need a real browser and did not run. A unit test covers one leave transition.
