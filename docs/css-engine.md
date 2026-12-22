# CSS Engine

Status: **prototype**, package `@vue-godot/css` (private, not published). It gives
Vue Godot apps the CSS that web apps already have: Tailwind, daisyUI, `<style scoped>`,
custom properties, flex, grid, block and inline layout. CSS is compiled at build
time. Cascade, layout and paint are native.

## Architecture

```text
build   Vue SFC styles + Tailwind output (final CSS)
          -> Lightning CSS (flattens nesting) -> css-tree -> rule table (binary)

run     Vue renderer / DOM subset (JavaScript)
          | ChangeBatch: one buffer for each flush
        CssSurface : Control            GDExtension shell, C++ and godot-cpp
          | C ABI                         shapes with TextServer, draws with RenderingServer
        vuegodot_css_core               Rust, no Godot types, unit tests run without Godot
          selector match -> cascade -> var() -> style sharing
          -> box tree -> Taffy + inline layout -> paint list for each box
```

The path of one element: `createElement` adds an operation to the batch. The flush
sends the buffer in one native call. The core matches the element against an index of
the rules by id, class, tag and attribute, and shares the computed style with equal siblings. It then
builds a box, and Taffy lays it out. The box gets one canvas item in Godot. A class change marks only the
elements that a rule with this class can reach, and only changed items are recorded
again. A clipped box has a second canvas item for its content. Scrolling will be a
transform on that item, without JavaScript, cascade or layout.

### Package layout

| Path | Content |
|---|---|
| `packages/css/src/compiler` | CSS to rule table. Build time only |
| `packages/css/src/ops.ts` | `ChangeBatch`, the write protocol |
| `packages/css/src/contract.ts` | `ElementHost`, the whole element interface as types |
| `packages/css/src/ua.css` | Default styles of the HTML elements |
| `packages/css/native/core` | Rust core and its tests |
| `packages/css/native/src` | `CssSurface`, the Godot shell |
| `packages/css/addon/vuegodot_css` | The add-on that an app installs |
| `packages/css/scripts` | Native build, benchmark, parity, coverage |

## Choice of the layout library: Taffy

| | Taffy 0.17.0 | Yoga 3.2.1 (last release) |
|---|---|---|
| Released | 2026-12-16 | 2024-12-13 |
| Licence, language | MIT, Rust | MIT, C++ |
| Flex | yes | yes |
| Grid | yes: areas, named lines, `repeat()`, `minmax()` | not released, only on the main branch |
| Block layout, margin collapse | yes | no |
| `calc()` | yes, through handles | no unit for it |
| `position: fixed`, `sticky` | both known, containing blocks resolved | neither |
| `min-content`, `max-content`, `fit-content` | yes | not released |
| Style storage | borrows our own style type | own node objects |
| Inline layout | no | no |

Tailwind pages need grid, block and `calc()` everywhere, so Yoga would leave us to write
these three. Neither library has inline layout: the engine has its own, on top of
Godot's TextServer. The costs of Taffy are a Rust toolchain in the native build and a
young API (0.x), so the version is pinned.

## The element interface

`packages/css/src/contract.ts` holds the types. This section holds the rules. They
apply to every caller: the Vue renderer and the DOM subset.

Prototype status: **works** means built and tested, **planned** means that only the contract exists.

### Identity

- A node is a positive integer (`NodeId`). The caller allocates it. 0 means "no node".
- Ids should stay dense: the engine keeps an array as long as the largest id.
- After `remove`, the ids of the whole subtree are free and may be used again.
- An operation on an unknown id does nothing.

### Writes: `ChangeBatch` (works)

Operations run in the order of the calls. Nothing happens before `flush()`, or the
next frame if nobody calls it.

| Call | Exact behaviour |
|---|---|
| `createElement(id, tag)` | A detached element. The tag is lower case and picks the default style. An unknown tag is an inline element, as in a browser |
| `createText(id, text)` | A detached text node. White space collapses by the rules of CSS |
| `createComment(id)` | A node without a box, for the anchors of Vue. `:empty` and `:nth-child` ignore it |
| `insert(child, parent, before = 0)` | Puts `child` before `before`, or at the end if `before` is 0 or not a child of `parent`. A child that has a parent moves, and keeps its state. `parent` can be detached. An insert into its own subtree does nothing |
| `detach(id)` | Takes the subtree out and keeps nodes, attributes and states. DOM `removeChild` uses this |
| `remove(id)` | Takes the subtree out and destroys it. The `remove` of the Vue renderer uses this |
| `setText(id, text)` | New content of a text node. Does nothing on an element |
| `setAttribute(id, name, value)` | `null` removes the attribute, an empty string keeps it. Names are lower case |
| `setState(id, bits, on)` | Sets or clears `STATE_BITS`, for states that script decides |
| `setRoot(id)` | The element that fills the surface: `html` |
| `setNaturalSize(id, width, height)` | Intrinsic size of a replaced element, in CSS pixels |

Special attributes:

- `class`: a list of words. Only the words that changed cause work.
- `style`: CSS text. It wins over rules without `!important`. Vue's object syntax must
  be written as text by the caller, and custom properties are allowed.
- `id`: at most one for each element.
- `disabled`, `checked`, `open`, `required`, `readonly`: also set the state of the same name.
- `width` and `height` on replaced elements: size hints with the lowest priority.
- Event listeners and DOM properties (`value`, `innerHTML`, …) are not attributes. They
  belong to the caller.

### Reads (`getRect` works, the rest is planned)

- Every read first applies the batch and brings style and layout up to date. A read
  after a write is therefore exact, and costs a layout if the write changed one.
- `getRect` is the border box after transforms, as `getBoundingClientRect()`. For an
  inline element or a text it is the union of its lines. It is `null` with
  `display: none`, in a detached tree, and for comments. All values are fractional
  CSS pixels. They are not rounded.
- The prototype returns positions in the document, because it does not scroll yet.
- `getMetrics` has the numbers for `offsetWidth`, `clientWidth`, `scrollHeight` and
  their relatives. The DOM subset rounds them, the engine does not.
- `getComputedValue` gives the resolved value as text, for example `rgb(…)` and `12px`.
  It also answers `transition-duration` and `animation-duration`, which Vue's
  `<Transition>` reads.

### Scroll (planned)

- An element scrolls when `overflow-x` or `overflow-y` is `auto` or `scroll`. `hidden`
  scrolls only by script. The root scrolls the page.
- Touch, wheel and inertia run in the native frame step. JavaScript is not needed for a frame.
- `scroll` arrives at most once for each frame and only if somebody listens. `scrollend` arrives once.
- `scrollTo` clamps to the valid range. `sticky` follows natively.

### Events (planned)

- The engine finds the target and sends one `HostEvent`. **The caller** runs capture, target and
  bubble through its own tree, then returns the answer. The engine does not know listeners, only
  which types are wanted.
- `listen(id, type, on)` says that `id` or something below it wants a type. Types nobody
  listens to cost no JavaScript call.
- Hit testing follows paint order, clips, radii, transforms and `pointer-events`.
- `:hover`, `:active`, `:focus`, `:focus-visible` and `:focus-within` are set natively,
  before the event is sent.
- Order of a tap: `pointerdown`, `pointerup`, `click`. When the engine starts to scroll, it sends
  `pointercancel` and no `click`. `touch-action` decides who gets the gesture.
- `prevented` on `pointerdown` stops the focus change, on `wheel` the scroll, on
  `keydown` the text input and Tab navigation, on `beforeinput` the insertion.
- A listener may change the tree. The changes apply after the event has returned.
- `resize` (for `ResizeObserver`) arrives after layout and before paint. If a listener
  changes the size again, there is one more layout in the same frame, never a loop.

### Focus (planned)

- Focusable: enabled `button`, `input`, `select`, `textarea`, `a[href]`, `summary` and
  every element with `tabindex`. Tab order follows the tree; positive `tabindex` values are ignored.
- `focus()` sends `focusout` to the old element, then `focusin` to the new one, and
  scrolls it into view unless `preventScroll` is set.
- A destroyed or detached element loses the focus without `focusout`, as in browsers.
- `setModalRoot(id)` is the base for `<dialog>`: focus and pointers stay inside it.

### Replaced elements (size works, the rest is planned)

| Element | Content |
|---|---|
| `img`, `video`, `canvas` | A texture through `setTexture`. The caller loads it and calls `setNaturalSize`. Then the engine sends `load` |
| `input`, `textarea` | A native text control that the engine makes itself: caret, selection, IME and screen keyboard come from Godot, the look comes from CSS |
| `svg` | The caller rasterises or tessellates it into a texture. `currentColor` is known at paint time |
| Every other Godot control, such as a 3D view | `setControl`: the engine keeps it on the content box, with the clip and visibility of the element |

A replaced element has no child boxes.

### Errors

A table of another format version is refused before anything changes, so build the app again. A malformed batch is refused
at the broken operation: the operations before it are applied, and an error is printed. An
operation that makes no sense, such as an unknown id, does nothing.

## Parity with Chrome

```bash
npm run parity --workspace=packages/css
```

The tool lays out the same page in headless Chrome and in Godot and lists every box
that differs by more than 1 px. The fixtures are public pages: a login card, a mix of
layouts, and a list of 1,004 elements. Results of 2026-12-22 (Chrome 159, Godot 4.8,
macOS), equal at 412x915 and 1000x700:

| Page | Elements within 1 px | Texts within 1 px | Worst text advance error |
|---|---|---|---|
| Login card | 33 of 33 | 18 of 18 | 0.105 % |
| Layout mix | 61 of 61 | 46 of 47 | 0.067 % |
| List | 1,004 of 1,004 | 572 of 572 | 0.055 % |

The one text is a line clamp: Chrome also reports the hidden lines. The tool compares boxes, not pixels.

## Speed

`npm run bench --workspace=packages/css`, Apple M3 Pro, release build of the add-on in the
Godot 4.8 editor binary, 412x915 window. First run after start:

| Step | Login card (33 elements) | List (1,004 elements) |
|---|---|---|
| Compile the CSS (build time) | 6.7 ms | 5.0 ms |
| Load the table | 0.4 ms | 0.3 ms |
| Cascade | 0.1 ms | 1.3 ms |
| Boxes, text shaping, layout | 4.5 ms | 8.1 ms |
| Paint | 4.4 ms | 9.4 ms |
| Mount without load | 9.1 ms | 19.2 ms |
| One colour class (median) | 0.01 ms | 0.07 ms |
| One size class (median) | 0.02 ms | 0.10 ms |

Memory for each element of the list: 2.6 KB in the core and 4.6 KB in Godot. There are no numbers from a phone yet.

## Known gaps of the prototype

- **Paint**: gradients and background images, ellipsis, underline, placeholder, dashed
  borders, a different colour for each border side, rounded clips, group opacity, inset
  blur, `filter`, `backdrop-filter`, `clip-path`, masks, backgrounds of inline
  elements, SVG and pictures. Shadows use a linear fade.
- **Behaviour**: transitions and animations, scroll, `sticky`, hit testing, events, focus.
- **Cascade**: `@container` conditions are ignored, `@starting-style` and `@font-face` are not
  read, and vendor pseudo elements do not match. `z-index` sorts inside the parent only.
- **Text**: no bidirectional layout, `:lang()` never matches.

`node scripts/coverage.mjs <final.css>` counts what a stylesheet uses and gives the status of each item.
