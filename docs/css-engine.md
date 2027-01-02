# CSS Engine

Status: **prototype**, package `@vue-godot/css` (on npm; the native add-on is the
GitHub release [`vuegodot_css-v0.0.19`](https://github.com/portwatcher/vue-godot/releases/tag/vuegodot_css-v0.0.19)). It gives
Vue Godot apps the CSS that web apps already have: Tailwind, daisyUI, `<style scoped>`,
custom properties, flex, grid, block and inline layout. CSS is compiled at build
time. Cascade, layout and paint are native.

## Architecture

```text
build   Vue SFC styles + Tailwind output (final CSS)
          -> Lightning CSS (flattens nesting) -> css-tree -> rule table (binary)

run     Vue renderer / DOM subset (JavaScript)
          | ChangeBatch: numbers and texts, once for each flush
        CssSurface : Control            GDExtension shell, C++ and godot-cpp
          | C ABI                         shapes with TextServer, draws with RenderingServer
        vuegodot_css_core               Rust, no Godot types, unit tests run without Godot
          selector match -> cascade -> var() -> style sharing
          -> box tree -> Taffy + inline layout -> paint list for each box
```

The path of one element: `createElement` adds an operation to the batch. The flush
sends the buffer in one native call. The core matches the element against an index of
the rules by id, class, tag and attribute. Elements that the style sheet cannot tell apart share the rules that match
(`places.rs`), and elements with the same rules and parent style share the computed style, also for pseudo elements. It then
builds a box, and Taffy lays it out. The box gets one canvas item in Godot. A change of a class, an
attribute or a state such as `:hover` marks only the elements that a rule with it can reach. What is beside or inside
the element counts only when that part of the rule gives another answer for the element than before, so the mouse over a
long list restyles two rows. An element that comes or goes restyles those beside it, for `:first-child` and `~`, but what is in them
only where a rule asks for that.

`visibility` and `pointer-events` of an element go down to everything in it without a look at the rules (`handed.rs`), so an app can
cover a page, move it and show it again for little. A box with nothing visible in it is neither painted nor drawn: its canvas
item is hidden and keeps what it has, and a page that comes back records only what changed meanwhile. Only changed items are recorded again. A clipped box has a second canvas item for its content. Scrolling is a
transform on that item, without JavaScript, cascade or layout.

### Package layout

| Path | Content |
|---|---|
| `packages/css/src/compiler` | CSS to rule table. Build time only |
| `packages/css/src/vite.ts` | Vite plugin: collects the CSS of the app and puts its tables into the script. `tables.ts` loads them, `dev-tables.ts` also changes them on an open page ([hot update](./hot-update.md)) |
| `packages/css/src/ops.ts` | `ChangeBatch`, the write protocol |
| `packages/css/src/contract.ts` | `ElementHost`, the whole element interface as types |
| `packages/css/src/ua.css` | Default styles of the HTML elements |
| `packages/css/native/core` | Rust core and its tests |
| `packages/css/native/src` | `CssSurface`, the Godot shell. `shapes.cpp` draws rounded boxes and shadows |
| `packages/css/addon/vuegodot_css` | The add-on that an app installs |
| `packages/css/src/host.ts` | `SurfaceHost`: the element interface over the native control |
| `packages/css/scripts` | Native build, benchmark, parity, coverage |
| `scripts/utils/native-addon.mjs` | The steps of the native build that the other native add-ons have too |

### Platforms

macOS (arm64 and x86_64), Windows x64, Linux x86_64, the web (with threads), Android (arm64 and x86_64) and iOS (device and simulator). The core has no code for one
system. The shell has parts for Android, for Windows and for the systems of Apple, the choice of a system font. On Windows both link the C++ runtime statically, and the build fails when the library
asks for its DLL. CI draws pages on Windows with the release library, compares the boxes and the pictures with Chrome, loads the debug
library through the shipped `.gdextension`, and sends real input events. It does the same on Linux. For the web it draws pages in a
web export, next to the JavaScript runtime. The Rust standard library is built again for the web, because the one of Rust has no
threads, and only the entry function of the module is visible.

The tools that compare pages with Chrome also work on a Linux computer without a screen: `xvfb-run -a npm run parity …`. The choice
of a system font has no part for Linux.

### Fonts and lines

- A family can have several files, each with its `unicode-range`. The engine splits a text into parts by file.
- Text that no added font covers comes from the system. For Chinese, Japanese and Korean the order is: a system family that
  `font-family` names, the font of the language (`lang` of the nearest ancestor), then the choice of the system, sans-serif first.
- The font of the language has a fixed name on macOS and on Windows: there Microsoft YaHei, Microsoft JhengHei, Yu Gothic and Malgun
  Gothic. When `lang` names none of these languages, kana and hangul decide, then the language of the device, then simplified Chinese.
- On macOS the engine asks Godot only for families that are on this Mac. For one that macOS offers as a download, such as STHeiti or
  Yuanti SC, Godot got no answer within a minute. The engine finds a font that is installed later only after the next start of the app.
- On some Macs, such as new ones with macOS 15 or 26, PingFang is a file with its outlines only in a table of Apple, `hvgl`, which Godot
  cannot read. The engine sees this in the list of tables, without reading the 56 MB. It then takes Hiragino Sans GB for simplified and
  Heiti TC for traditional Chinese, which every Mac has. Hiragino Sans GB has two weights: 500 looks like 400. Heiti TC has no bold one,
  so the engine draws it thicker. When Godot cannot read a font for another reason, the engine tries it once. After such a font it also
  turns off Godot's own search for fonts, which would read the file again.
- iOS 18 and later have PingFang only with such outlines. There the engine writes a TrueType font of them, see the
  [README](../packages/css/README.md#ios).
- On Windows kana and hangul do not decide: the font of the device's language gives every letter that it has. The font of a Chinese
  word then does not depend on what came before it on the page. Asked for one letter without a language, Windows names a Japanese font
  for 源 and a traditional Chinese one for 资, and at a weight of 500 only the first is bold. `npm run chinese` checks this.
- An exported app needs the project setting `internationalization/locale/include_text_server_data`. Without it Godot has no line-breaking
  data, and Chinese, Japanese and Korean break only at spaces. It adds about 3 MB to an APK. `CssSurface` prints a warning when the data
  is missing. The editor always has it.
- `CssSurface` breaks lines itself. Godot gives the places where a line can break; `word-break`, `overflow-wrap`, `text-wrap` and
  the spaces at the end of a line follow CSS. `overflow-wrap: anywhere` makes the minimum width of the box smaller, `break-word`
  does not.
- `word-break: keep-all` with `overflow-wrap: anywhere` breaks a long Chinese or Japanese text at any letter. Chrome then even begins a
  line with `、` or ends one with `「`. Here such a line ends a letter or more earlier, where the rules of the language allow it. This is
  on purpose: `@supports (word-break: auto-phrase)` is false, so pages that Chrome breaks by phrases come here with `keep-all`.
- An inline element with its own `white-space` keeps its content on one line, or wraps inside a block that does not. Between two items a
  line ends at the places where Chrome ends it.
- A closing bracket of Chinese or Japanese at the end of a line takes half its width when the line is too long otherwise, as with the
  default of `text-spacing-trim` in Chrome.
- `line-break` goes to ICU as a part of the language (`ja-u-lb-strict`), so `loose`, `normal` and `strict` give the places of Chrome. With
  `strict` no line starts with a small kana or `ー`; `々` starts none by default.
- A font with an `opsz` axis gets the font size as its optical size, in steps of half a pixel (`font-optical-sizing: auto`).
- `monospace` is the monospaced font of the system.
- `text-overflow: ellipsis` and `line-clamp` cut a line between two letters and add the dots. The box keeps the scroll width of the
  whole text.
- A text line (`underline`, `overline`, `line-through`) belongs to the element that asks for it and goes through the inline
  content inside, in the colour of that element. Its place and thickness come from the font, `text-decoration-thickness` and
  `text-underline-offset`. It has whole pixels of the screen, by the rules of Chrome.
- When the file for a weight is bold already, the engine draws no second bold over it. For a weight without a file of its own it takes
  the bold file, as Chrome does.
- A block in an inline element, such as `<a><div>…</div></a>`, has its lines for itself and fills their width. The inline element stays one
  element around it, with its own background only on its text. The margins of the block do not collapse.
- `height: 100%` of a box in a line, such as an icon in a bar, counts from the block around the line when that has a height.
- An `inline-block` stands on its last line. A block in it that clips or scrolls counts with its bottom edge, as in Chrome.
- The background, border and padding of an inline element belong to its lines: the first line has the left edge and the last one has the
  right edge (`box-decoration-break: slice`). `position: relative` moves its content without a new layout.

### Lists

- `list-style-type` knows `none`, `disc`, `circle`, `square`, the number styles of the counters and a text in quotes; `list-style-position` is `outside` or
  `inside`. The marker has the font and the colour of the item, or those of the rules for `::marker` (`color`, `font`, `line-height`).
- `width` and `height` of an `<svg>` are also its natural size, so a drawing whose style says `inherit` or `auto` keeps it. Without them the
  `viewBox` gives the ratio.
- A text field, a `<textarea>` and a `<select>` fill a grid area and the space between two insets, as in Chrome.
- `summary` has the triangle of Chrome (`disclosure-closed`, `disclosure-open`). A closed `details` shows only its first `summary`
  and hides its own text too. Chrome moves this `summary` to the top, and writes "Details" where there is none. Both are missing here.
- Numbers follow `start` and `reversed` of `ol` and `value` of `li`.
- There are no pictures as markers, no `content` in `::marker`, no `type` attribute and no `counter(list-item)`.

### Counters

- `counter()` and `counters()` in `content` work with `counter-reset`, `counter-increment` and `counter-set`. The styles are the
  decimal, alphabetic and Roman ones; any other style shows digits. The numbers are written before each layout.

### Masks and SVG pictures

- `mask-image` and `background-image` take gradients and SVG documents in `data:` addresses. `background-image` also takes the address
  of a picture: the paint asks the host for it with `onBackdrop`, in the size of the box for `cover` and `contain`, and the host lets it go
  when no box shows it any more. In `mask-image` such an address draws nothing.
- A box with only a background colour and one mask layer is a silhouette: the engine draws the shape in that colour, which costs
  no more than an icon. Any other mask cuts the box and all that is inside with a canvas group of Godot.
- `animate` and `animateTransform` in such a document run about 30 times each second while the box is on the screen.

### Round corners with `overflow`

- The window cuts the page, and stays where it is when `<html>` has a margin or a transform. The background colour of the page
  fills it, as in Chrome.
- A box that clips cuts its content with a rectangle, which costs nothing. The corners need more only when something shows there.
- A box inside that fills the corner takes over its radius: a picture or a header in a card needs no mask.
- Anything else, and everything that scrolls, is cut with a canvas group of Godot. Godot cannot nest these groups. So the
  outermost round clip wins, and a box that has something with a `mask` inside cuts with the rectangle.

### Containers, limits and legends

- Styles below a `container-type` depend on the layout. The engine lays out with the last known size of each container and
  starts again below those that got another one, at most six rounds. The first mount below a container therefore needs two.
- Taffy takes only lengths and percentages as minimum and maximum width. The engine measures a box with `min-content`,
  `max-content` or `fit-content` there first. As a minimum or maximum height these keywords are no limit.
- The first `<legend>` of a `<fieldset>` stands above the padding and is no flex or grid item. As in Chrome its margin
  above does not count, and a negative one below takes no more than its height. It does not lie over the border. A
  legend with `float` or an absolute position is a plain child, as in browsers. Boxes do not float yet.

### Transforms

`transform`, `translate`, `rotate` and `scale` make one matrix, `matrix()` in `core/src/paint.rs`. The canvas item, `getRect`, hit testing
and the rows that a list hides all use it.

- `transform-origin` is the point that stays in its place for all four. It takes one or two keywords, lengths and percentages of the
  border box, and the middle is the default. A third value, the depth, is read and has no effect. Chrome shows it in the
  computed value, and the engine does not. `-webkit-transform-origin` is the same property.
- A percentage follows the size of the box. The computed value is in pixels, as in Chrome.
- Without a transform it changes nothing. It starts no stacking context and holds no `fixed` boxes.

### Absolute and fixed boxes without `top` or `left`

Such a box stands where the content before it ends, for each side that is not set (`spots()` in `core/src/layout.rs`).

- A block stands below the line of that content, at the start of its container: on the right with `direction: rtl`, and
  `text-align` does not count. The menu of a dropdown comes out below its button.
- A box that would be inline-level without its position (`<span>`, `inline-block`, `inline-flex`) stands right after that content
  and at the top of its line. When it is the first on its line, it begins where `text-align` lets the line begin.
- White space alone and other absolute boxes are no content. The box does not break the line that it is in.
- A child of a flex or grid container follows the rules of that container, and the content before it does not count.
- Differences from Chrome: lines begin on the left here also with `direction: rtl`, and `text-align: justify` does not widen
  them, so a box that was inline-level stands where the text before it ends here. And when the text before such a box is wider
  than the line, also only with its last white space, Chrome puts the box at the start of the next line, and the engine at the
  end of this one.

### Rounded boxes and pixels of the screen

`StyleBoxFlat` uploads GPU buffers for each box. So a rounded box, a ring or a shadow is a nine-patch from a shared texture of white
masks, tinted with the colour. `shapes.cpp` makes a mask on the CPU once for each combination of radii, widths and blur, with exact
edges and a Gaussian blur, at the resolution of the screen. Boxes with square corners are plain rectangles.

An outer shadow does not show inside its box. Below an opaque background nobody sees that, so it stays a nine-patch; for every other box
`shapes.cpp` draws the same texture as triangles around the box.

### Text shadows

`text-shadow` is made of faint copies of the text, 8 to 64 for each shadow with a blur. They stand where a normal distribution has its
weight, in a spiral, so a small blur looks as in Chrome and one of 12 pixels looks a little rough. All copies come from the same letters
in the font texture. The lines of `text-decoration` and the text in a control have no shadow.

### Blurred pictures

`filter: blur()` works on `<img>`. `blurs.cpp` blurs the picture once on the CPU, together with the background colour and the border of
its element, into a small texture: the standard deviation is 4 texels. That texture is drawn like any picture, so scrolling and
`opacity` cost nothing more, and it can be inside a round clip. Godot cannot put a canvas group with a blur of the screen inside
another group, which such a clip needs.

- The host gets `draw_blurred` in place of `draw_picture`. Until the texture is ready it draws nothing, also after a change of the
  size or of the blur, so the sharp picture never shows. A picture whose pixels Godot cannot read stays empty.
- One picture is made in each frame at least, and more until 3 ms passed. Godot reads the pixels back from the graphics card for it.
- The same picture with the same look is made once. Looks that nobody shows are kept up to 4 MB.
- It is the content of the texture at that time. A texture that changes later, such as the one of a viewport, stays as it was.
- A blur does not animate: a transition of `filter` ends at once. On any element it starts a stacking context and holds `fixed` boxes,
  but text, controls, drawings and the children of a box stay sharp. The gradient of a background is left out.

`npm run blur` looks at every frame of a page of hidden pictures. `bench-android.mjs blur` does the same on a device.

`set_screen` tells the engine the number of physical pixels for each CSS pixel. As in Chrome on a phone:

- Border and outline widths, ascents and descents are whole physical pixels, also in the layout. At a ratio of 2.625, `1px` is
  2 physical pixels, so 0.762 CSS pixels.
- Boxes, baselines and scroll positions are drawn on whole physical pixels. Rectangles that the engine reports are not rounded.
- Glyphs are rendered at the physical size.

Godot sends the whole glyph texture of a font to the graphics card again after each new glyph that it draws. `fonts.cpp` therefore
makes the glyphs of new text before it draws any, so each texture goes once. Godot only offers this for whole pixel sizes. From a
ratio of 1.5 on, text is shaped at 16 px and scaled, and its glyphs are rounded to a whole pixel size. At a ratio of 1, fractions
of a font size are scaled as before.

### Shaped texts

`text_cache.h` keeps texts that are shaped. The key is all that the shape depends on: the characters, font list, language, size,
letter spacing, OpenType features and the widths of boxes in the lines.

- Elements with the same text share it, and each text remembers its lines for the last four widths. The layout asks for the
  narrowest lines first and then for the real ones, and both `measure` and `place` use the same width.
- A text that no element shows stays until such texts need more than **4 MiB**, then the oldest go first. That is about 100 cells of a
  list with a name, a description of two lines and some labels. A text of more than 512 KiB, about 1,000 characters, does not stay.
  The sizes are estimates: 1,840 bytes for each text and 230 for each character, for the text and for its lines.
- The memory grows only with the texts that were on the screen: a form leaves 0.1 to 0.2 MiB. A long list fills the 4 MiB: Godot
  has 3.0 MiB more in use after 480 items.
- The limit must be larger than one page, because a page that goes takes all of its texts out of use at once. The `mixed` page of
  `bench-webview.mjs` has a little more than 2 MiB. With 2 MiB it takes 161 million instructions to come back with Vapor, with 4 or
  more it takes 131. For a page that fits, and for a list that scrolls on, a larger limit changes nothing.
- `add_font` and another density forget all of them. What shows keeps its text until the engine shapes it again.
- Godot adds glyphs to a text when it looks for the ends of lines, such as the hyphen of a soft hyphen. An element that does not wrap
  must not see them, so a text with letters of other scripts than Latin, Chinese and Japanese keeps a second copy from before.
- A character that no file has adds a system font to its list. The key has the length of the list, because other characters can then
  come from that font too.
- Godot shapes a text once for each font of a list that has none of its letters. `Fonts::split` therefore starts ideographs and kana at the
  first font that has them. All other characters go through the whole list, because a font can make them out of others.

`node packages/css/scripts/reuse.mjs --count` measures this with 12 cells of a list that get 480 new items and then the old ones back.
In million instructions on an Apple M3 Pro, headless:

| Step | Before | With the cache |
|---|---|---|
| A cell gets a new item | 2.57 | 2.04 |
| A cell gets its old item back, 480 items | 2.56 | 1.70 |
| The same with 60 items, which all stay | 2.63 | 1.06 |
| A page of 12 cells goes and comes again | 35.58 | 18.98 |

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

Operations run in the order of the calls. Nothing happens before `flush()`. If nobody calls it, `SurfaceHost`
does it in a microtask, and after each event that a listener handled.

A batch sends tags, attribute names, class lists and short values once, and then only their number. The engine keeps these
strings. So a document has one `ChangeBatch`, and every result of `take()` must arrive, in order.

| Call | Exact behaviour |
|---|---|
| `createElement(id, tag)` | A detached element. The tag is lower case and picks the default style. An unknown tag is an inline element, as in a browser |
| `createText(id, text)` | A detached text node. White space collapses by the rules of CSS |
| `createComment(id)` | A node without a box, for the anchors of Vue. `:empty` and `:nth-child` ignore it |
| `insert(child, parent, before = 0)` | Puts `child` before `before`, or at the end if `before` is 0 or not a child of `parent`. A child that has a parent moves, and keeps its state. `parent` can be detached. An insert into its own subtree does nothing |
| `addElement(id, tag, attributes, parent, before = 0)` | The same as `createElement`, `setAttribute` for each name and value of the list, and `insert`, but cheaper for script. With `parent` 0 it stays detached |
| `addText(id, text, parent, before = 0)` | The same as `createText` and `insert` |
| `detach(id)` | Takes the subtree out and keeps nodes, attributes and states. DOM `removeChild` uses this |
| `remove(id)` | Takes the subtree out and destroys it. The `remove` of the Vue renderer uses this |
| `setText(id, text)` | New content of a text node. Does nothing on an element |
| `setAttribute(id, name, value)` | `null` removes the attribute, an empty string keeps it. Names are lower case |
| `setState(id, bits, on)` | Sets or clears `STATE_BITS`, for states that script decides |
| `setRoot(id)` | The element that fills the surface: `html` |
| `setNaturalSize(id, width, height)` | Intrinsic size of a replaced element, in CSS pixels |
| `setFallbackText(id, text)` | Shows the `alt` of an `img` that failed. `null` or an empty text makes it a picture again |

What `remove()` takes away is gone at once for the renderer: its events, focus, selection, transitions, textures and controls end
in the same call, and the next picture does not show it. Only the memory comes back later, because to free the drawings and texts of a
page takes longer than all the rest. `CssSurface` hides the outermost drawing, and frees the others in parts after the picture is
drawn: 256 of each kind in a frame, or a sixteenth when more wait. More than 16,384 drawings or 1,024 texts do not wait, and a surface
that leaves the tree frees everything at once.

Special attributes:

- `class`: a list of words. Only the words that changed cause work.
- `style`: CSS text. It wins over rules without `!important`. Vue's object syntax must
  be written as text by the caller, and custom properties are allowed.
- `id`: at most one for each element.
- `disabled`, `checked`, `open`, `required`, `readonly`: also set the state of the same name.
- `width` and `height` on replaced elements: size hints with the lowest priority.
- Event listeners and DOM properties (`value`, `innerHTML`, …) are not attributes. They
  belong to the caller.

### Reads (work)

- **Every** call of the interface applies the batch first, not only the reads: also `listen`, `focus`, `showTopLayer`,
  `scrollTo`, `setTextState` and the others. A caller never needs `flush()` before a call.
- Every read first applies the batch and brings style and layout up to date. A read
  after a write is therefore exact, and costs a layout if the write changed one.
- `getRect` is the border box after transforms, as `getBoundingClientRect()`. For an
  inline element or a text it is the union of its lines. It is `null` with
  `display: none`, in a detached tree, and for comments. All values are fractional
  CSS pixels. They are not rounded.
- Positions are relative to the viewport, so they change when the page scrolls.
- `getMetrics` has the numbers for `offsetWidth`, `clientWidth`, `scrollHeight` and
  their relatives. The DOM subset rounds them, the engine does not.
- `getComputedValue` gives the resolved value as text, for example `rgb(…)` and `12px`.
  It also answers the lists of `transition-*` and `animation-*`, which Vue's `<Transition>` reads, and custom properties
  (the spaces can differ from the source). Sizes, margins and padding are the used pixels. A property that the
  engine does not know gives an empty text.

### Transitions and animations (work)

- `transition` runs for the properties of the list in `core/src/motion.rs`: opacity, transforms and `transform-origin`, colours, shadows, sizes, insets,
  margins, padding, borders, outlines, radii, `background-position`, `background-size`, `object-position`, gaps, flex factors, grid tracks of the same number, font size, line height, letter spacing
  and `visibility`. `auto` and other keywords change at once, and other properties do not animate.
- `@keyframes` run with every `animation-*` property except `animation-composition` and `animation-timeline`.
- The events are `transitionrun`, `transitionstart`, `transitionend`, `transitioncancel`, `animationstart`,
  `animationiteration`, `animationend` and `animationcancel`. The property name is the long form, such as `border-top-color`.
- A change back in the middle takes only the time that has passed, as in a browser.
- Opacity, transforms and `transform-origin` change the canvas item only: no layout, and nothing is drawn again. Every other property computes the
  style of the element for each frame, and its layout when the property moves boxes.
- `color-mix(in oklch, …)` uses the hue of a colour that is written in `oklch()` or comes from such a mix, even when it has no chroma, as
  Chrome does. All other greys, and `none`, take the hue of the other side. `currentcolor` counts as one of the other greys.
- Colours mix in Oklab. Chrome mixes older colour forms in sRGB, so the colours in the middle can differ a little.
- An animation of a `transform` with several functions mixes the sum of the functions, not each function.

### Scroll (works)

- An element scrolls when `overflow-x` or `overflow-y` is `auto` or `scroll`. `hidden`
  scrolls only by script. The root scrolls the page.
- Touch, wheel and inertia run in the native frame step. JavaScript is not needed for a frame.
- Of several fingers on one scroll box, the first one moves it, and the others take over when it goes up. All of them get
  `pointercancel` when the scroll begins, so none taps at the end. Chrome follows the middle of the fingers. Fingers on two boxes
  scroll both, and one beside the box still presses.
- With `input_devices/pointing/android/enable_pan_and_scale_gestures`, which is off by default, Godot on Android makes an
  `InputEventPanGesture` of two fingers in place of their drags. The surface takes it as a drag of the first finger, so the way, the throw
  and `touch-action` are those of one finger, and the page gets no `wheel`.
- `touch-action` can allow one direction: with `pan-x pan-down`, a finger that goes down at the top of a list gives `pointermove`, and one
  that goes up scrolls. That is what a pull to refresh needs.
- `scroll-snap-type: x mandatory` (or `y`, `both`) ends a swipe at a child with `scroll-snap-align`, and `scroll-snap-stop: always` lets no
  swipe go past it. The motion starts with the speed of the finger. Unlike Chrome, only the children of the box count, a wheel and a script
  stop anywhere, and there is no `proximity`, `scroll-padding` or `scroll-margin`.
- `scroll` arrives at most once for each frame and only if somebody listens. `scrollend` arrives once. A
  finger holds back only the one of the box that it scrolls, and a box that left the page gets none, as in Chrome.
- `scrollTo` clamps to the valid range, and returns whether the content is at another place now. `sticky` follows natively.
- A step of a scroll changes one transform and one clip rectangle. It lays out and paints nothing.
- Frames start a little early or late, but the display shows them evenly. A throw and a smooth scroll therefore follow an even
  clock, and the first step of a throw is in the frame after the last step of the finger. The speed of a throw comes from the
  last 100 ms of the finger, weighted to its end as on Android.
- A finger ends every throw, wherever it comes down, as in Chrome. On the content that moves, the tap does nothing else. Elsewhere, such
  as on a tab bar, it also clicks. A mouse button, a `click()` of a script and the back button of the system end no throw.
- A script ends a throw with `overflow: hidden`, as in Chrome: the first frame that shows it ends the throw, for each axis by itself, and it
  does not go on when the box can scroll again. So set it, wait for two `requestAnimationFrame`, and take it away. Styles that change and
  come back before a frame do nothing. The smooth scroll of a script goes on in such a box.
- A script that sets the scroll position does not end a throw: it goes on from there with the way that is left, as in Chrome. A
  list can correct its position while it moves. `behavior: 'smooth'` and a new finger end it.
- A notch of a mouse wheel scrolls as far as in Chrome: 40 px on macOS, which adds its acceleration, 64 px on Android, and
  100 px elsewhere. It
  takes 200 ms with the curve of Chrome, or less for a longer way, and goes at most as far as what shows. Chrome on macOS moves by the
  notch at once. A notch that comes before the end goes on with the speed of the content, and the box that moves keeps the wheel until it
  stops. When its `overflow` becomes `hidden` on the way, the notch still ends there, and the next one is for the box around it.
  A script that sets the position moves the rest of the way along, as with a throw. Shift turns the wheel sideways, in `deltaX` and
  `deltaY` too. A touch pad moves the content at once, and so does a wheel with reduced motion. On macOS the content goes exactly
  as far as the fingers, and by the pixels of a mouse that scrolls by pixels.
- A list of 8 or more boxes in a scroll container hides those that are more than 200 px outside of it, so the renderer does not
  look at them. A box whose transform changes without a paint shows from then on until the next paint, and boxes with
  something `sticky` in them always show. So does a list that is in a transformed or `sticky` box of the scroll container, or in
  a transformed `<html>`. For now so does a list in a box that does not start in the top left corner of the scroll container, as
  after a heading or a padding. Rows that are children of the scroll container itself can start anywhere. `getRect` knows nothing
  of this, and hit testing skips the hidden ones as long as nothing waits for a paint.
- Boxes in a hidden row get their drawings after the picture is out, in the same frame, so the first picture of a long page does not
  wait for them. A row that shows before that gets them at once, so nothing on the screen is ever incomplete. The picture stays the
  same: `picture_changed` tells nothing, and in its low processor mode Godot draws at most one more frame. When the page changes
  before they are drawn, the next paint draws everything.
- To be fast in a list: a fixed size for each picture (`width` and `height` in pixels, with `flex-shrink: 0` in a flex box) means no
  layout when it loads.

### Past the end of the content (works)

- A finger or a throw that goes past the end of a box shows it as the system does: on Android the content stretches from that end, with
  the numbers of `EdgeEffect`, and on iOS it moves away from the end and springs back. On the other systems it stops, as in a browser.
  `host.setEdgeEffect('stretch' | 'bounce' | 'none')` chooses another one.
- It works on both axes, so also on a row of pages that snap, and only on the box that holds the finger. A box that has nothing to scroll
  shows nothing.
- Only the picture changes: scroll positions, rectangles and events stay as they are, and nothing is laid out or drawn again. A finger
  that turns around takes the stretch back before it scrolls.
- `overscroll-behavior: none` turns it off for a box, as in browsers; `contain` does not. Neither does it show for somebody who wants
  less motion.
- A wheel, a touch pad and a script stop at the end.

### Motion during a script (works)

Scripts and Godot share the main thread, but a script that takes long does not stop what needs no script. A browser moves that in a thread
of its own. Here the [JavaScript runtime](../packages/godot-js-runtime/README.md#work-during-a-long-script) asks the surface for the next
picture about every 16 ms while the script works (`CssSurface.glide()`). The first one comes when the scripts of a frame already took 15 ms:
a short script that answers a touch does not make the next frame late.

- A finger that scrolls a box, a throw, a smooth scroll, and a transition or animation of a transform or an opacity go on. An endless
  animation alone, such as a spinner, asks for no picture.
- The page shows as the last frame left it. While a change of the script waits for its paint, nothing moves, because half of the change
  must not show. So do long work first and change the document at the end of it, or split it over several frames.
- The events wait for the next frame, and a position that the script read before the content went on counts from where it is now: a list
  that corrects `scrollTop` for a new row does not jump back.
- The finger needs `input_devices/buffering/agile_event_flushing=true` in `project.godot`, as in a project of `vue-godot create`. Without
  it, Godot on Android keeps the touches until the script has ended. On the other platforms the system gives Godot no event in that time,
  and a browser shows no picture, so a page in the browser still stops. So does one on iOS with the Compatibility renderer, whose view shows
  a picture only after the frame.

### Scroll bars for a mouse (work)

- They look and act like the ones that Chrome shows on a Mac by default, on every system: they lie over the content and take no room, so
  they change no layout. `npm run scrollbars` compares both. The bar of an axis shows when the content moves on that axis, by a
  wheel, a key or a script, and goes away half a second later. It stays and gets wide below the mouse.
- A device without a mouse (`hover: false`) has none, and `host.setScrollbars('none')` turns them off. A bar exists only while it
  shows, so a page at rest does no work for them. A step of a scroll only moves the item of the thumb.
- `scrollbar-width` is `auto`, `thin` or `none`. `scrollbar-color` is inherited as it is written: `currentcolor`, also in
  `color-mix()`, is the text colour of the box that shows the bar. Without it the bar is dark or light: the background colour of the box
  decides, and for a box without one its `color-scheme`. Nothing else looks at `color-scheme` yet.
- The page takes these properties from `<html>`, not from `<body>`, as in Chrome.
- `::-webkit-scrollbar` only hides: with `display: none` or a size of 0. As in Chrome it does nothing when `scrollbar-width` or
  `scrollbar-color` has another value than `auto`, also an inherited one. daisyUI sets `scrollbar-color` on
  `:root`, so a box without a bar needs `scrollbar-width: none` itself: this property is not inherited.
- The mouse drags the thumb, and a press on the track turns pages as long as it lasts. With Alt on macOS, or Shift elsewhere, the thumb
  comes to the mouse. The scroller gets `pointerdown` and `pointerup`, but no `pointermove` and no `click`, and `preventDefault()` does not
  stop the scroll. A bar that does not show leaves the mouse to the content.
- A page is 87.5 % of what shows, on macOS at least all but 40 pixels of the screen, which are 20 px at a density of 2. Page Up, Page
  Down and the space bar go as far. When a long press on the track ends, the engine still ends the page, and Chrome stops in the middle.
- A bar is above all boxes in its scroller, also those with a `z-index`, and below the boxes around it that cover the scroller. That of
  the page is above everything. A Godot control of the app (`setControl`) is above the whole page, so it covers a bar.
- Not there: bars that take room, as Chrome has them on Windows, with `scrollbar-gutter`, and the parts and sizes of `::-webkit-scrollbar`.

### Events (work, except `load` and `error`)

- The engine finds the target and sends one `HostEvent`. **The caller** runs capture, target and
  bubble through its own tree, then returns the answer. The engine does not know listeners, only
  which types are wanted.
- `listen(id, type, on)` says that `id` or something below it wants a type. Types nobody
  listens to cost no JavaScript call.
- Hit testing follows paint order, clips, radii, transforms and `pointer-events`.
- `:hover`, `:active`, `:focus`, `:focus-visible` and `:focus-within` are set natively,
  before the event is sent.
- `pointerout` and then `pointerover` arrive when the pointer moves to another node, with the
  other node in `related`. The caller makes `pointerenter`, `pointerleave` and the mouse and touch
  events from them. On touch, `pointerover` comes before `pointerdown` and `pointerout` after `pointerup`.
- A mouse that rests gets both, and `:hover`, when the content below it scrolls, moves or changes, as in Chrome. That costs one hit
  test in a frame that moved or painted something, only while a mouse is over the surface and no button is down.
- `cursor` works for the mouse with every keyword. Godot has 17 shapes, so some look like another one: `cell` like `crosshair`, `zoom-in`
  and `zoom-out` like `pointer`, and `alias`, `copy` and `context-menu` like `default`. The pictures of `url()` are left out, and
  the keyword after them counts.
- `button` and `buttons` are those of the DOM, with the side buttons of a mouse: 3 and 4, and the bits 8 and 16. `click` is for the main
  button; the caller makes `auxclick`. `:active` is for each of them.
- A word is one of Chrome, for a double click and for the keys: `don't`, `3.14` and `a_b` are one, `example.com` is not.
- The right button keeps the selection of a text field below it, as in Chrome, for the menu that `contextmenu` opens. Elsewhere in the
  field it places the caret, as in Chrome when the page prevents `contextmenu`. With the menu of the system, Chrome on macOS selects the
  word there.
- Enter and Space on a focused button or link make a `click` with `pointerId` -1 and `detail` 0.
- Order of a tap: `pointerdown`, `pointerup`, `click`. When the engine starts to scroll, it sends
  `pointercancel` and no `click`. `touch-action` decides who gets the gesture.
- A tap clicks the element that is under the finger when it goes up, as in Chrome, so a page can draw a button again during
  the press. A mouse clicks the element that holds both the press and the release.
- A finger that rests for 500 ms makes a `contextmenu` and no `click`. The engine decides this one frame later, because after a
  slow frame the release can still wait in the queue of Godot.
- `prevented` on `pointerdown` stops the focus change, on `wheel` the scroll, on
  `keydown` the text input and Tab navigation, on `beforeinput` the insertion.
- A listener may change the tree. The changes apply after the event has returned.
- On touch, the focus changes when the finger goes up. `prevented` on `pointerup`, or on the `pointerout` that follows it,
  stops that too. So a caller can send `mousedown` there, as browsers do.
- `resize` (for `ResizeObserver`) arrives after layout and before paint. The first one arrives after `listen`, with the size at that time. If a listener
  changes the size again, there is one more layout in the same frame, never a loop.
- `intersection` (for `IntersectionObserver`) tells which targets of `ChangeBatch.watch` came into view or left it. There is at most one
  in a frame, for all observers of the document together, after everything moved and was laid out. A target that is far away costs
  nothing: the engine looks at it again when the content has gone far enough to reach it, or after a layout or a transition. So a page
  with hundreds of watched pictures scrolls without a script, except in the frames where one of them comes or goes.

### Focus (works)

- Focusable: enabled `button`, `input`, `select`, `textarea`, `a[href]`, `summary` and
  every element with `tabindex`. Tab order follows the tree; positive `tabindex` values are ignored.
- `focus()` sends `focusout` to the old element, then `focusin` to the new one, and
  scrolls it into view unless `preventScroll` is set.
- An open `dialog` takes the focus when the user presses its empty space, or when it has nothing else to focus. It is no Tab stop.
- A destroyed or detached element loses the focus without `focusout`, as in browsers.

### Selected text of the page (works)

A mouse selects text of the page as in Chrome, and Cmd+C or Ctrl+C copies it. `scripts/selection.mjs` compares both.

- A press starts a selection on text and next to it, but not on a link, a button, a control, a picture, a canvas, a Godot control,
  `draggable="true"` or `user-select: none`. A finger selects nothing.
- A double click takes a word, a third click the paragraph, and with the button down the selection then grows by words or paragraphs.
  A paragraph goes on around an inline block and ends behind a `<br>`. Shift and a click move one end: on macOS the closer one, elsewhere the one that moved
  last. The middle button only sets the place.
- At the edge of a scroll container, and outside of it, the drag scrolls: the further away, the faster.
- Cmd+A or Ctrl+A takes the page, or the modal dialog above it. Copy and select all are for a text control as long as it has the focus.
  The focus of a control takes the selection of the page away, and a press on the page ends that focus.
- The right button keeps the selection when it is below the mouse. Elsewhere it goes away; on macOS the word below the mouse is selected.
- `getSelectedText()` comes from the document, not from the lines: it has what an ellipsis hides and what is scrolled away, and leaves
  out `user-select: none`, hidden text, controls, `::before` and markers. Between blocks is a line break, after a `p` an empty line, and
  between the cells of a table a tab, as in Chrome.
- `selectstart` and `copy` come before the act, and `prevented` stops it. The target of `selectstart` is the text below the mouse, or the
  element where there is no text. A press on selected text sends it only when the mouse moves.
- `selectionchange` with the root as its target comes in the frame after a change, once for all changes of a frame.
- The two ends are places in the document. They stay with their text when something else changes: a text that gets another content has its
  end at the start, and an end whose node goes away moves to the place where it was, as in the DOM.
- The colour is that of Chrome, 60 % opaque below the letters. `::selection` is not read yet.
- The clipboard is that of Godot. Without one, copy, cut and paste do nothing, and there is one warning.

It costs nothing while nothing is selected: a paint looks at one flag.

### Editable text of the page (works)

An element with `contenteditable` takes the focus and has a caret, with a mouse, with a finger and with the keys. The engine changes no
document: `@vue-godot/dom` [does the edits](./dom.md#editable-elements), and the engine shows them and knows the places.

- The caret is the selection of the page with both ends at one place. It has the height of the text, `caret-color`, and blinks as in a
  text control. An empty paragraph shows it at its `<br>`. A selection stays visible beside it.
- A press or a tap sets the caret and gives the focus to the outermost editable element. `contenteditable="false"` in it is one piece:
  the caret stands before or behind it.
- `stepText()` gives the place that a key moves to: a letter, a word, a line, the end of a line or of the text. Up and Down keep their
  column over short lines. A letter is what the user sees as one, so an emoji of several code points is one step.
- After a key the caret scrolls into view, in all scroll containers around it.
- The screen keyboard, dictation and input methods get the text around the caret. Text that is being composed comes as `compositionstart`,
  `compositionupdate` and `compositionend`, and the list of an input method opens under the caret.
- Limits: at the place where a line wraps, the caret always stands at the start of the next line, also after End. There are no selection
  handles for touch.

### Top layer (works)

- `showTopLayer(id, kind)` moves the boxes of the element above the document. The node stays where it is in the
  tree, so it still inherits and matches selectors there. Its containing block is the viewport, and no ancestor clips it.
- Entries paint in the order of the calls. A second call for the same element does nothing.
- `::backdrop` covers the viewport directly below its element.
- `modal` sets `:modal`. Everything outside the element is inert: no pointer events, no focus, no Tab stop. Presses
  on the backdrop have the dialog as target. The engine focuses the first element with `autofocus`, else the first
  focusable one, else the dialog.
- `auto` and `manual` set `:popover-open`.
- `dismiss` asks the caller to close the topmost entry: Escape or Back for `modal` and `auto`, and a press outside for
  `auto`. The engine never closes one itself. A press outside also reaches its own target.
- `hideTopLayer` returns the focus to the element that had it before. `remove` and `detach` hide the element too.
- The `open` attribute stays the job of the caller. `display: none` applies in the top layer as well.

### Replaced elements (text controls, textures and controls work)

| Element | Content |
|---|---|
| `img`, `video`, `canvas` | A texture through `setTexture`. The caller loads it and calls `setNaturalSize`; without that call the size of the texture counts. The caller also sends `load` and `error` |
| `input`, `textarea` | A native text control that the engine makes itself: caret, selection, IME and screen keyboard come from Godot, the look comes from CSS. The list of an input method opens under the caret, and text that is being composed shows only in the window with the keyboard |
| `select` | Draws the option with the `selected` attribute, else the first one. Without `option` elements it draws its own text: a caller that keeps the options to itself gives it one text node with the chosen label, and a second one with all the labels, one in each line, for the width. The caller opens the list. The arrow of Chrome shows until the control has `appearance: none`. An option that is too long ends at the content box, with an ellipsis for `text-overflow: ellipsis`. `appearance: base-select` has no effect: Chrome lets a long text run over the arrow there. |
| `progress`, and `input` of the types `range`, `color` and `file` | Drawn from their parts, see below |
| `svg` | Drawn by the engine from its own subtree, see below |
| Every other Godot control, such as a 3D view | `setControl`: the engine keeps it on the content box, with the clip and visibility of the element |

A replaced element has no child boxes. With one given size, the other follows from the ratio of the natural size.

An `img` with a fallback text is an inline box with that text, in its own font and colour. It keeps the sizes that CSS or the
`width` and `height` attributes give, and cuts off what does not fit. The text is no node: events have the `img` as target.
Unlike browsers, the engine draws no icon of a broken picture, so without a given size the box is 16 px narrower than in Chrome.

Rules for `setControl`:

- The caller owns the control. `setControl(id, null)`, `remove` of the element and `dispose()` take it out of the tree and never free it.
- The control gets the input only where its element is on top. It is clipped to the content box, without rounded corners.
- Its drawing follows the scroll position, the transform and the opacity of the element.

Rules for text controls:

- Offsets are UTF-16 units, as in the DOM. The value follows the `value` attribute or the text of the `textarea` until
  the user or `setTextValue` changes it.
- Enter in an `input` sends `change`. Submitting the form, toggling a check box and the click on a `label` are the job of the caller.
- Running composition text is shown, but it is not part of the value. `compositionend` has no data and comes *before*
  the last `input`, because Godot delivers the final characters as typed text. Browsers differ here.
- `text-transform` changes the shown text and the placeholder. The value stays as typed.
- `::-webkit-input-placeholder` is another name of `::placeholder`.
- A `textarea` shows its lines in the padding too, and typing scrolls only until the letters of the caret's line show, as in Chrome.
  A key that moves the caret out of sight brings it to the middle.
- There are no selection handles for touch and no `::selection` colours yet.
- On Android a keyboard sends Backspace once for each UTF-16 unit of the letter that it deletes. The engine deletes the letter
  with the first key and ignores the rest of them for 30 ms.
- On Android Godot sets the type of the keyboard after the text, and a change of the type puts the caret of Android at the
  start. The engine therefore sends the text and the caret twice when a field of another kind gets the focus.
- On Android Godot parts the keyboard from the field after Enter. If the field keeps the focus, the engine joins them again.
- When the screen keyboard opens, the caller gives the engine the smaller viewport. The engine does not move the page itself.

Rules for check boxes, radio buttons and the arrow of a `select`:

- They have the look of Chrome until the page says `appearance: none`. Then only the style of the page and `::before` and `::after`
  draw something. `:checked`, `:disabled` and `:indeterminate` change the look. There is no look for `:hover`.
- `accent-color` also colours the thumb of a `range` and the value of a `progress`. On a light colour the tick is dark.
- A check box without a size is 13 px wide and high, and stretches in a flex box or a grid.
- The arrow takes 4 px before the text and 16 px after it, and the text has the line height of the font.

Rules for the controls with parts:

- The parts take their style from `::-webkit-slider-runnable-track`, `::-webkit-slider-thumb`, `::-webkit-progress-bar`,
  `::-webkit-progress-value`, `::-webkit-color-swatch-wrapper`, `::-webkit-color-swatch` and `::file-selector-button`. They have
  no boxes: the engine puts them where the control needs them, and reads their size, padding, border, corners, colours and shadows.
  A `transform` on a part does nothing.
- `range`: the value follows `min`, `max` and `step`, and `textValue` gives the corrected number. The thumb follows the pointer
  and sends `input`; `change` comes at the end. A finger that moves up or down scrolls the page. The arrow keys, Page Up, Page
  Down, Home and End work. The track has the edge of Chrome until the control has `appearance: none`.
- `color`: a click opens the colour picker of Godot, which sends `input` for each colour and `change` when it closes. The value is
  always `#rrggbb`. `prevented` on the `click` keeps it closed.
- `file`: the engine draws the button and the text. Opening the picker of the system on `click` is the job of the caller. Then
  `setTextValue` with the name shows the file.
- `progress` without `value` matches `:indeterminate`. It has the look of Chrome on a Mac until the page sets a background or a
  border (also `border: 0`, as Tailwind does) or `appearance: none`. After that only the parts draw something.

### Inline SVG

- The caller creates the SVG elements like all others: `createElement(id, 'path')`, `setAttribute(id, 'd', …)`. It never
  makes a texture. SVG tags and attributes keep their case, such as `viewBox` and `linearGradient`.
- The engine writes the subtree with its computed paint as one document. Godot's own SVG reader (ThorVG) makes the picture.
- Elements: `svg`, `g`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `defs`, `symbol`, `use` with a
  local `href`, `linearGradient`, `radialGradient`, `stop`, `clipPath`. There is no SVG text, picture, filter or script.
  A `use` also finds a `symbol` of another drawing, for example of a sprite in a hidden element, also one that comes later.
- `fill`, `stroke`, `stroke-width`, `opacity`, `color` and `display` take the computed style of each shape. An attribute of
  the same name counts only where no rule does. The other paint attributes count as written; CSS cannot change them yet.
  `currentColor` is the computed `color`. `fill` and `stroke` on an ancestor of the `svg` do not reach it.
- The size comes from CSS, then from the `width` and `height` attributes, then from `viewBox`, else 300 x 150.
  `preserveAspectRatio` applies.
- The document is the key of a cache. A drawing with one colour is a white mask in the shared texture of the boxes: the same
  icon is drawn once for the whole surface, and a colour change on hover or with the theme draws no new picture.
- The target of an event is the `svg` element, not a shape in it.

### Screen readers

TalkBack, VoiceOver, Narrator and Orca read the page. There are no extra calls. The engine reads the elements and their attributes, and
gives them to `AccessibilityServer` of Godot:

| Source | Godot |
|---|---|
| Tag, or `role` if it is set | Role of the accessibility element |
| `aria-labelledby`, `aria-label`, `<label>`, `alt`, the text in it, `placeholder` of a field, then `title` | Name |
| `aria-describedby`, `aria-description`, `title` | Description |
| `aria-hidden="true"`, `inert`, `display: none`, `visibility: hidden`, what is behind a modal dialog or an `aria-modal` element | Not told |
| `aria-checked`, `aria-pressed`, `aria-selected`, `aria-current`, `aria-expanded`, `aria-disabled`, `aria-required`, `aria-readonly`, `aria-busy` and the native states | State |
| `aria-valuenow`, `aria-valuemin`, `aria-valuemax`, `aria-valuetext`, the value of a control. A password is dots | Value |
| `aria-live`, `role="status"`, `role="alert"`, `<output>` | Live region |
| `aria-posinset`, `aria-setsize`, `aria-level`, or the place in the list | Place in a list |

- Text next to each other is one item. The text in a button or a link is its name, and is not told again.
- An element without a role that has a click listener and a name is a button for the tool. Text in an element with a click listener can
  be clicked. Chrome does the same with the text. The DOM layer tells the engine about the listeners with `CLICK_BIT` in `setState`.
- An activation arrives as `click` with `pointerId` -1, after the focus. A request for the focus arrives as `focusin`. A slider takes more,
  less and a value, a text field takes a text, and a box that scrolls takes a page up, down, left and right.
- It costs nothing without a tool. While one listens, the engine reads the changed page at most ten times in a second, and Godot gets
  only the elements that changed.
- `CssSurface.get_accessibility_tree()` gives the same list to a test, also without a tool. `godot --accessibility always` starts Godot as
  if a tool listened.

Known gaps: the name of a role such as "heading" is not told, because Godot has no role for it. A tool reads the text of a field as a
whole, not letter by letter. The relations of the cells of a table are not told.

### Changes after the freeze

The interface is frozen since 2026-12-22. A later change needs the agreement of its users and a line here.

- 2026-12-22: `prevented` on a touch `pointerup` or `pointerout` keeps the focus (asked by the DOM layer). `SurfaceHost` has `goBack()`
  and `dispose()` in addition to `ElementHost`.
- 2026-12-22: `ChangeBatch.take()` returns `{ numbers, texts }`, and `count` is only 0 or more, not the number of operations
  (asked by the DOM layer). `ElementHost` is the same.
- 2026-12-22: the DOM layer sends `load` and `error` of pictures itself. The engine does not send them.
- 2026-12-23: `addFont` has an optional third argument, the `unicode-range` of the file. Calls with two arguments work as before.
- 2026-12-23: `range`, `color`, `file` and `progress` are drawn by the engine. `textValue` of a `range` or `color` field gives the
  corrected value. No call has changed.
- 2027-01-02: On Android, a large system font is not copied into memory any more. The array that Godot gets has the pages of the file
  (`file_pages.h`), which the system shares with other apps. The font for Chinese, Japanese and Korean has 32 MB there.
- 2027-01-02: `addFont` also takes the path of a file in place of its bytes. The engine reads the file when the first text needs it.
- 2027-01-02: `ChangeBatch.watch` and `unwatch`, and the event `intersection`: the engine compares targets with their root, so the DOM
  layer no longer asks for their boxes in each frame. `getRects` and the `distance` of the `scroll` event, which were only for that, are
  gone. `scrollTo` returns whether the content moved. A host of your own needs the two operations, and the library has to be built again.
- 2026-12-23: `warmFonts(languages)` reads the system fonts for East Asian text ahead. Nobody has to call it.
- 2026-12-23: `ChangeBatch.setFallbackText`, asked by the DOM layer. `focus()` and Tab put an element that was out of sight in the
  middle of each scroll container, as Chrome does; one that shows in part moves by the shortest way.
- 2026-12-25: `editText(id, inputType, text)`, for the Cut and Paste of a menu that the page draws (asked by the DOM layer).
  `setTextState` ends the undo history. The control needs the focus before the call, or no `change` follows. A host of your own needs the
  method too. The side buttons of a mouse arrive now, and `:active` is also
  for the middle, the right and the side buttons.
- 2026-12-25: `queueTask(callback)` on the host, asked by the DOM layer: work after an event and the promises of its listeners, still in
  the same frame, without a timer. A host of your own needs the method too. It is only TypeScript, so the library stays as it is.
- 2026-12-25: a mouse that rests gets `pointerout` and `pointerover` when the content below it moves, without a `pointermove`. A notch
  of the wheel sends a `scroll` in each frame of its way, not only one. No call has changed.
- 2026-12-26: two fingers on the touch pad of a Mac move the content as far as in Chrome; it went much too far. `deltaX` and `deltaY`
  of `wheel` are smaller by as much. No call has changed.
- 2026-12-26: `setKeyboardInput(on)` on the host, asked by the DOM layer: the user works with the keys on the page, so a window that
  takes the keyboard only on demand has to take it. A host of your own needs the method too. It is only TypeScript, so the library stays
  as it is.
- 2026-12-26: text of the page can be selected. `getSelection`, `setSelection`, `getSelectedText` and `getTextRects` on the host, and the
  events `selectstart` and `copy`. `selectionchange` also comes for the page, with the root as its target. A host of your own needs the
  four methods too. A mouse now selects where it did nothing before: `user-select: none` keeps a part of the page as it was.
- 2026-12-26: scroll bars for a mouse, on by default, and `setScrollbars('overlay' | 'none')` on the host. A host of your own needs the
  method too. They change no layout and no event, but for a press on a bar that shows: its target is the scroller.
- 2026-12-26: a notch of the wheel is 40 px on macOS, in `deltaX` and `deltaY` too. No call has changed.
- 2026-12-29: two fingers on a touch screen scroll as far as one, not twice as far, and with the gestures of Godot on Android no longer
  35 times as far. A notch of the wheel is 64 px on Android, in `deltaX` and `deltaY` too. No call has changed.
- 2026-12-26: `onWindowBlur` on the host, asked by the DOM layer: the window lost the keyboard, and did not get it back in the same
  frame. A host of your own needs the member too, and can leave it `null`. It is only TypeScript, so the library stays as it is.
- 2026-12-29: `onWindowFocus` and `isWindowFocused` on the host, asked by the DOM layer for `document.hasFocus()` and the `focus` and
  `blur` of `window`. A host of your own needs both. One that knows no window says `true`. It is only TypeScript again.
- 2026-12-30: the page is told to screen readers. `CLICK_BIT` in `setState`, which only the DOM layer sends. No call has changed.
- 2026-12-31: `contenteditable` works. `getCaretAt`, `getPlaceAt` and `stepText` on the host. A host of your own needs the three methods
  too, and the library has to be built again. An element with `contenteditable` now takes the focus and the keys, where it did nothing before.
- 2027-01-02: content stretches past its end on Android and springs back on iOS, and `setEdgeEffect('stretch' | 'bounce' | 'none')` on the
  host. A host of your own needs the method too, and the library has to be built again. `overscroll-behavior: none` keeps a box as it was.

### Errors

A table of another format version is refused before anything changes, so build the app again. Build the tables with the
package of the same commit as the native library: the format can stay the same while the compiler learns a new pseudo
element. A library skips the selectors of one that it does not know. Older ones, from 0.0.9 on, take them for
`::marker`. A malformed batch is refused at the broken operation: the operations before it are applied, and an error is
printed. An operation that makes no sense, such as an unknown id, does nothing. That includes a picture or a control for
an element that is gone, a child for a text, and the root or an element outside the document in the top layer.

The core is built with `panic = "abort"`, so no style and no document may make it fail. Results of `calc()` stay finite, and
values that CSS does not allow count as missing. A document can be 256 elements deep: what is deeper has no box. The
layout also stops where it has used 640 KB of stack, because the drawing thread of Android has 1 MB.

The root has nothing above it. When the caller takes it out, removes it or puts it into another element, the document
has no root until the next `setRoot`.

When the surface is hidden or leaves the tree, every pointer ends with `pointercancel`, because Godot sends no release.

When the window loses the keyboard while a mouse button is down, nothing ends, as in Chrome: the page gets the release
and the click, and a drag of text or of a scroll bar goes on. Godot itself forgets such a press, so the surface follows
the mouse in `_input` until the release. When a release never comes, for example because a menu of the system took it,
the next press ends the old one with `pointercancel` and counts.

## Parity with Chrome

```bash
npm run parity --workspace=packages/css
```

The tool lays out the same page in headless Chrome and in Godot and lists every box
that differs by more than 1 px. The fixtures are public pages: a login card, a mix of
layouts, form controls, and a list of 1,004 elements. The page `scrolled` is compared after a scroll:
`data-scroll-top` on a box of a fixture says how far. `--ratio 2.625` compares at the pixel ratio of a phone; Chrome then really runs
at this ratio, because the emulated ratio of the developer tools does not put boxes on physical pixels. Results of 2026-12-22
(Chrome 159, Godot 4.8, macOS), equal at 412x915 and 1000x700, and at the ratios 1 and 2.625:

| Page | Elements within 1 px | Texts within 1 px | Worst text advance error |
|---|---|---|---|
| Login card | 33 of 33 | 18 of 18 | 0.105 % |
| Layout mix | 61 of 61 | 46 of 47 | 0.067 % |
| Controls | 28 of 28 | 9 of 9 | 0.057 % |
| List | 1,004 of 1,004 | 572 of 572 | 0.055 % |
| Pictures | 23 of 23 | 1 of 1 | 0.000 % |
| Line breaking | 25 of 25 | 16 of 16 | 0.022 % |
| Chinese, Japanese and Korean | 21 of 21 | 12 of 13 | 0.937 % |
| SVG icons and select arrows | 14 of 14 | 1 of 1 | 0.114 % |
| Gradients | 12 of 12 | no text | |

In the layout mix, the one text is a line clamp: Chrome also reports the hidden lines. Of a line that ends with an ellipsis Chrome
reports the whole text and the part that shows; the tool compares the part that shows. The one Japanese text is 1.1 px narrower than
in Chrome.

`--picture` also compares screenshots. A pixel differs when its colour has no match within one pixel in the other
picture, so text antialiasing counts little. Each pixel belongs to the last node in document order that covers it, and the table lists the
nodes with the most differences. This finds what box positions cannot show, such as a missing check mark:

| Page | 412x915 | 412x915, ratio 2.625 | 1000x700 | 1000x700, ratio 2.625 |
|---|---|---|---|---|
| Login card | 0.17 % | 0.28 % | 0.09 % | 0.16 % |
| Layout mix | 0.78 % | 0.65 % | 0.31 % | 0.36 % |
| Controls | 0.05 % | 0.18 % | 0.03 % | 0.10 % |
| List | 0.50 % | 1.12 % | 0.14 % | 0.46 % |
| Pictures | 0.01 % | 0.01 % | 0.00 % | 0.00 % |
| Line breaking | 0.24 % | 0.47 % | 0.12 % | 0.22 % |
| Chinese, Japanese and Korean | 0.35 % | 0.47 % | 0.19 % | 0.25 % |
| SVG icons and select arrows | 0.01 % | 0.03 % | 0.01 % | 0.01 % |
| Gradients | 0.00 % | 0.00 % | 0.00 % | 0.00 % |

Pages that were added on 2026-12-25 and 2026-12-26, at 412x915:

| Page | Elements within 1 px | Texts within 1 px | Pixels, ratio 1 | Pixels, ratio 2.625 |
|---|---|---|---|---|
| Inline elements with background, border and padding | 26 of 26 | 33 of 34 | 0.08 % | 0.17 % |
| List markers | 37 of 37 | 21 of 21 | 0.07 % | 0.30 % |
| `text-transform` in controls | 9 of 9 | no text | 0.04 % | 0.02 % |
| Text lines | 63 of 63 | 83 of 83 | 0.23 % | 0.21 % |
| Bold faces | 13 of 13 | 10 of 10 | 0.28 % | 0.06 % |
| `white-space` of inline elements | 96 of 97 | 90 of 90 | 0.06 % | 0.69 % |
| Closing brackets at the end of a line | 58 of 58 | 61 of 61 | 0.23 % | 0.53 % |
| `summary` and `::marker` | 33 of 33 | 17 of 17 | 0.09 % | 0.17 % |
| Text areas | 6 of 6 | no text | 0.02 % | 0.02 % |
| `transform-origin` | 135 of 135 | 1 of 1 | 1.03 % | 0.53 % |

`npm run smoke` sends real Godot input events to the controls page and checks events, focus, text and scroll position. On the
pictures page it checks a hosted control, a transition and an animation. It also checks that texts from the cache look as new ones, in
several scripts, and that another font or density and the limit empty it, and it compares `cursor` of each kind of element with Chrome.
It also moves the mouse, the focus and a tick over rules with `~`, `+` and `:has()`, and compares the widths with Chrome after each
step. One case is left out: `.a:has(:is(.b:hover .c))` applies here as soon as the mouse is over a `.b` around `.a`, but in Chrome 159
only when something else restyles `.a`.

## Speed

`npm run bench --workspace=packages/css`, Apple M3 Pro, release build of the add-on in the
Godot 4.8 editor binary, 412x915 window. First run after start, middle of three starts:

| Step | Login card (33 elements) | List (1,004 elements) |
|---|---|---|
| Compile the CSS (build time) | 7.3 ms | 5.0 ms |
| Load the table | 0.5 ms | 0.4 ms |
| Cascade | 0.2 ms | 1.5 ms |
| Boxes, text shaping, layout | 5.5 ms | 12.3 ms |
| Paint | 1.8 ms | 3.2 ms |
| Mount without load | 7.6 ms | 17.8 ms |
| Mount again (median of 15) | 5.0 ms | 14.7 ms |
| One colour class (median) | 0.01 ms | 0.10 ms |
| One size class (median) | 0.02 ms | 0.14 ms |

The bench loads its fonts again for each mount; in an app the second
mount of the list paints in 1.9 ms.

Memory for each element of the list: 2.6 KB in the core and 6.9 KB in Godot.
A scroll step of the list takes about 0.3 µs on the main thread, and a frame takes the same 0.5 ms (CPU and GPU) while it scrolls
as while it stands still.

### Android emulator

`npm run bench:android --workspace=packages/css`: an exported release APK (arm64, Compatibility renderer) in the Android 16
emulator on the same Mac, screen 1080x2400. First run after start, middle of five starts. **An emulator is not a phone**: it runs on
the CPU cores of the Mac and translates every OpenGL call. This test has not run on a phone.
In `npm run test:phone` of `packages/dom` one with Android 11 needed 6.5 ms for the layout of 1,002 elements (median of 15 mounts;
the first took 23 ms).

| Step | Login card (33 elements) | List (1,004 elements) |
|---|---|---|
| Cascade | 0.6 ms | 2.3 ms |
| Boxes, text shaping, layout | 7.7 ms | 15.6 ms |
| Paint | 6.5 ms | 11.2 ms |
| Mount without load | 14.6 ms (13 to 28) | 29.4 ms (26 to 40) |
| Mount again (median of 15) | 6.9 ms | 17.1 ms |
| One colour class (median) | 0.01 ms | 0.12 ms |
| Theme on the root (median) | 0.37 ms | 3.3 ms |

## Known gaps of the prototype

- **Layout**: `float`. A box that floats is a block below the content before it.
- **Paint**: background pictures by address, slanted corners between borders of different colours (only an empty box has them), double and 3D borders, group opacity, inset
  blur, `backdrop-filter`, `filter` other than `blur()` of a picture, and `clip-path` other than `polygon()`.
  `backdrop-filter` draws nothing on purpose: Godot has to copy the screen for each such element in every frame. On an
  Android emulator one panel took about 0.5 ms and four took 2 to 4 ms of processor time (the graphics chip was not measured).
  Text lines are always solid and do not leave out the tails of letters. A mask inside a mask can be wrong, `mask-composite`
  knows only the plain sum and `intersect` of layers that need no real cut, and an SVG background has no rounded corners.
  `background-clip: text` leaves the background out. Radial and conic gradients are sampled at small triangles, so
  their hard stops are not sharp. The middle hint of a gradient (a length without a colour) counts as the default.
- **Transforms**: the order of the functions of a `transform` does not count, and a second translation replaces the first. That is
  right for one translation, then the rotations, then the scales. `rotate(90deg) translateX(10px)` moves to the right here and
  down in a browser. `skew()`, `matrix()` and functions of the third dimension do nothing. A transform or an opacity without a
  `position` does not lift a box above the plain boxes that come after it. The scroll bar of the page moves with a transformed
  `<html>`, whose own border and gradients are as large as the window.
- **Behaviour**: `scroll-margin` and `scroll-padding` do nothing. Scroll bars take no room on any system, `scrollbar-gutter` does
  nothing, and `::-webkit-scrollbar` can only hide them. Touch selection handles, the list of a `select`.
  `cursor: none` shows an arrow, and a `cursor` of a pseudo element is not used.
- **Selected text**: Shift with the arrow keys does not move an end, selected text cannot be dragged away, `user-select: all` and `contain`
  count as `text`, an empty line has no mark, and pictures and SVG drawings are never marked. Text in an SVG drawing cannot be selected.
  A press on an empty line sets the place at the start of the line behind it, so a copy from there has one line break less than in Chrome.
  When the end of a selection gets hidden and nothing follows in the page, the copied text keeps a line break that Chrome leaves out.
- **Cascade**: `@container` knows sizes only, not `style()` or `scroll-state()`. `@starting-style` and `@font-face` are not
  read, and of the vendor pseudo elements only the parts of controls match. `z-index` sorts in the stacking context, also out
  of a box that clips or scrolls, but `z-index: auto` and `0` sort in the parent.
- **Text**: no bidirectional layout. `line-break: anywhere` counts as `auto`. Without a `line-break` a small kana starts no line in
  text that is not Japanese, and in Chrome it can. `text-wrap: pretty` breaks like normal text, and `balance` works up to six lines.
  `text-spacing-trim` has no other values, and two marks side by side (`」、`) keep their full width; Chrome makes one of them narrow.

`node scripts/coverage.mjs <final.css>` counts what a stylesheet uses and gives the status of each item.
