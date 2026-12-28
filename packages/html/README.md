# @vue-godot/html

HTML-like Vue components built on Godot nodes.

This package provides familiar HTML element abstractions (`<Div>`, `<Img>`, `<Button>`, etc.) that render as native Godot nodes under the hood. It runs on top of `@vue-godot/runtime-tscn` — the same renderer used for direct Godot node access.

Projects run in official Godot through the standalone
[godot-js-runtime GDExtension](../godot-js-runtime/README.md). Extract its GitHub release
ZIP so `addons/godot_js_runtime/godot_js_runtime.gdextension` exists before launch or export.

See the repository [compatibility checklist](../../docs/compatibility.md) for current component support status, platform caveats, and known spec differences.

## Motivation

Vue-Godot serves two audiences:

1. **Game developers** who want Vue's reactivity for game UI — they use Godot nodes directly (`<HBoxContainer>`, `<TextureRect>`, `<Sprite2D>`)
2. **Web developers** who want to run Vue apps natively without knowing Godot exists — they use familiar HTML-like components

This package serves audience #2 without interfering with audience #1. Both component styles work in the same app, in the same template, on the same renderer:

```vue
<template>
  <!-- web dev: familiar HTML-like component -->
  <Div :style="{ flexDirection: 'row', gap: 10 }">
    <Img src="./assets/logo.png"></Img>
    <Span>Hello world</Span>
  </Div>

  <!-- game dev: native Godot node, same template -->
  <Sprite2D :texture="playerTexture"></Sprite2D>
</template>
```

## Design Decisions

### Vue components on `runtime-tscn`, not a separate renderer

Each HTML-like element is a Vue component (using `defineComponent` + `h()`) that internally renders Godot nodes. This means:

- No second renderer to maintain — everything runs on `runtime-tscn`
- HTML components and Godot components can be freely mixed
- Game developers see real Godot nodes in the scene tree inspector
- Incremental — components are added one at a time without big-bang migration

### Asset loading: per-component, `src` prop

Components that load assets (images, video, audio) handle the loading internally:

```vue
<Img src="./assets/photo.png"></Img>
```

Under the hood, `<Img>` resolves `./assets/photo.png` → `res://assets/photo.png` and calls `ResourceLoader.load()` to get a `Texture2D`, then passes it to the underlying `TextureRect` node.

Path resolution:

- `./relative/path.png` → `res://relative/path.png`
- `/absolute/path.png` → `res://absolute/path.png`
- `res://already/godot.png` → passthrough
- `user://save/data.png` → passthrough

### Remote images: shared requests and an in-memory cache

Remote `src` values (`http://`, `https://`) of `<Img>` and remote
`backgroundImage` URLs load through one cache for the whole run:

- **One request per URL at a time.** Loads that overlap share the request in
  flight and get the same texture, so a list of cards that shows one portrait
  many times downloads it once.
- **Decoded textures are kept** in memory, least recently used first out,
  within two bounds: `maxEntries` (default 256) and `maxBytes` (default
  64 MiB, summed from `Image.get_data_size()` of each decoded image). A texture
  larger than `maxBytes` is not kept. `maxEntries: 0` keeps nothing; loads in
  flight are still shared.
- **Failed loads are not kept**: an HTTP error, an unknown format, a decode
  error or a thrown fetch error reaches every load that waits on the request,
  and the next load requests the URL again.
- **The key is the URL as given** (query included). For signed URLs whose
  query changes while the image stays the same, give your own key:
  `<Img :src="signedUrl" :cache-key="'portrait:' + id"></Img>` or
  `loadTexture(url, { cacheKey })`.
- **Optional downscaling, cover cropping, and mipmaps**: pass `maxWidth` / `maxHeight` (pixels `>= 1`, never upscales) and `mipmaps: true` on `<Img>` or `loadTexture(url, options)` to downscale large remote images before GPU upload, generate mipmaps, and enable `TEXTURE_FILTER_LINEAR_WITH_MIPMAPS` (`4`) on the `TextureRect`. By default (`decodeFit="contain"` / `fit: 'contain'`), the aspect ratio is preserved inside the bounds. Pass `decodeFit="cover"` (or `fit: 'cover'` with optional `cropPosition`, defaulting to `style.objectPosition` on `<Img>` or `'center center'`) together with both `maxWidth` and `maxHeight` to crop the decoded `Image` to the target aspect ratio before resizing and uploading to the GPU (keeping 2x pixel density on covered axes without storing off-screen pixels in VRAM; match `maxWidth`/`maxHeight` to the rendered box aspect ratio to avoid cropping a second time at draw time). Small remote SVGs with `fit: 'cover'` are re-rasterized at the required cover scale (clamped to `Image.MAX_WIDTH`/`Image.MAX_HEIGHT`) before cropping; VRAM-compressed images (such as `.ktx`) are decompressed before transforms and left untouched if decompression fails. Different transform options under the same URL or `cacheKey` are cached separately, and `clearRemoteTextureCache(key)` clears all variants for that base key.
- **Bounded concurrency**: at most `DEFAULT_MAX_CONCURRENT_REMOTE_LOADS` (`6`) remote fetches run at once (`configureRemoteTextureConcurrency(max)`) to prevent socket and decode bursts when mounting long lists.
- **Eviction and clearing drop only the cache's reference.** A texture that a
  node still shows stays valid and keeps drawing (Godot keeps a `Texture2D`
  alive while something references it). The next load of that key downloads
  and decodes a new texture object, so until the old one is released both are
  in memory. A request in flight for a cleared key still resolves for the
  loads waiting on it, but its texture is not kept.

```ts
import {
  clearRemoteTextureCache,
  configureRemoteTextureCache,
  getRemoteTextureCacheStats,
} from '@vue-godot/html'

configureRemoteTextureCache({ maxEntries: 100, maxBytes: 32 * 1024 * 1024 })
clearRemoteTextureCache('portrait:42') // one key (the URL or the cacheKey)
clearRemoteTextureCache() // everything, for example after sign-out
const { hits, misses, shared, entries, bytes } = getRemoteTextureCacheStats()
```

The cache lives in memory only and does not read HTTP cache headers: a new
run downloads every image again.

### Image crop position and failed loads

`objectFit: 'cover'` crops around the centre, as Godot's `TextureRect` does.
`objectPosition` (CSS `object-position`: keywords such as `top`, `center top`,
`left bottom`, or percentages such as `50% 0%`) keeps another part in view; a
list of portraits keeps the heads with `center top`. `<Img>` then shows that
region of the texture through an `AtlasTexture`; the box is the style's
`width` and `height` in pixels, else the node's laid-out size (Godot's centred
cover until the first layout). `objectPosition` applies to `cover` only.

```vue
<Img
  :src="portraitUrl"
  :style="{
    width: 96,
    height: 96,
    objectFit: 'cover',
    objectPosition: 'center top',
  }"
  @error="onPortraitMissing"
></Img>
```

When a source gives no image (HTTP error, unknown format, decode error, a
missing file, a thrown fetch error), `<Img>` emits `error` with
`{ src, error }` (`error` is the thrown value or `null`) and logs one warning.
The warning names a remote URL by origin and path only: the query and the
fragment (which may hold a signature) are left out, also inside the text of a
thrown error. Data URIs appear by MIME type only.

### CSS: Godot-native container mapping (not a JS layout engine)

Rather than embedding a layout engine like Yoga, we map a CSS flexbox subset to Godot's native container system. This gives us GPU-side layout computed in C++ and a scene tree that game developers can inspect in the Godot editor.

| CSS                                              | Godot Node                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------------- |
| `display: flex; flex-direction: row`             | `HBoxContainer`                                                         |
| `display: flex; flex-direction: column`          | `VBoxContainer`                                                         |
| `flex-wrap: wrap` (row)                          | `HFlowContainer`                                                        |
| `flex-wrap: wrap` (column)                       | `VFlowContainer`                                                        |
| `display: grid`                                  | `GridContainer`                                                         |
| `gap: <n>`                                       | Theme override (`separation` / `h_separation` + `v_separation`)         |
| `justify-content: flex-start/center/flex-end`    | Container `alignment`                                                   |
| `flex: 1` (on child)                             | Size flag `EXPAND_FILL`                                                 |
| `align-items: *`                                 | Default child cross-axis size flag                                      |
| `align-self: center` (on child)                  | Size flag `SHRINK_CENTER`                                               |
| `padding: <n>`                                   | `MarginContainer` wrapper or theme override                             |
| `margin: <n>`                                    | Outer `MarginContainer` wrapper where supported                         |
| `backgroundColor: <color>`                       | `PanelContainer` wrapper with `StyleBoxFlat`                            |
| `backgroundImage: url(...)`                      | `PanelContainer` wrapper with `StyleBoxTexture`                         |
| `borderColor` / `borderWidth` / `borderRadius`   | `StyleBoxFlat` border and corner-radius props                           |
| `transform: translate/scale/rotate(...)`         | Godot `position`, `scale`, and `rotation` props                         |
| `transition: opacity/transform/width/height ...` | Godot `Tween` property tweens on supported style updates                |
| `animationName` plus `animation*` props          | Godot `Tween` keyframe loops registered with `registerStyleKeyframes()` |
| `color: <color>`                                 | `theme_override_colors/font_color` on text controls                     |
| `fontFamily: <family list>`                      | Registered/local Godot fonts with fallback `FontVariation`              |
| `fontWeight: 'bold'`                             | `theme_override_fonts/font` with `FontVariation` embolden               |
| `width` / `height`                               | Pixel minimum size or percent Control anchors                           |
| `display: none`                                  | `visible = false`                                                       |

Style objects (inline, React Native-style) are the primary styling API. For
migration, `style` also accepts CSS declaration strings and arrays of style
objects/strings; later entries in an array override earlier entries.
If Vue normalizes a declaration string or array into an object before it reaches
the component, kebab-case keys such as `border-radius` and supported CSS
shorthands such as `background` are normalized into the same Godot-backed style
subset.

```vue
<Div :style="{ flexDirection: 'row', gap: 10, padding: 20 }">
  <Div :style="{ flex: 1 }">
    <Img src="./logo.png" :style="{ width: 64, height: 64 }"></Img>
  </Div>
  <Div :style="{ flex: 2, alignItems: 'center' }">
    <Span :style="{ fontSize: 18, color: '#333' }">Hello</Span>
  </Div>
</Div>
```

```vue
<Div :style="'flex-direction: row; gap: 10px; padding: 20px'">
  <Span>CSS declaration string</Span>
</Div>

<Div :style="['padding: 8px; background: #112233', { flex: 1 }]">
  <Span>Array style input</Span>
</Div>
```

This is intentionally a subset — not full CSS. We cover the 80% of layouts that real apps need (flex rows, columns, wrapping, grid) using Godot's own layout engine. If the remaining 20% becomes a bottleneck, a JS layout engine (Yoga/Taffy) can be added later without changing the component API.

Color values support hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`), named CSS colors, `rgb()` / `rgba()`, and `hsl()` / `hsla()`.

### Supported style props and warnings

Inline style inputs are intentionally limited to the Godot-backed subset below. CSS declaration strings are parsed from kebab-case into the same `HtmlStyle` keys and support common `margin`, `padding`, `border`, `border-radius`, and `background` shorthands. Unsupported style keys emit a `[vue-godot/html]` warning once per component/property pair so migrations surface ignored CSS instead of failing silently.

| Style prop                                                                                                         | Godot behavior                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `display`                                                                                                          | `none` maps to `visible = false`; `flex` and `grid` affect `<Div>` container selection.                                                                                                                                                             |
| `flexDirection`                                                                                                    | Chooses row/column containers for `<Div>` and content wrappers.                                                                                                                                                                                     |
| `flexWrap`                                                                                                         | Chooses flow containers for wrapping `<Div>` layouts.                                                                                                                                                                                               |
| `justifyContent`                                                                                                   | Maps supported containers to Godot `alignment`.                                                                                                                                                                                                     |
| `alignItems`                                                                                                       | Provides the default child cross-axis size flag in `<Div>`.                                                                                                                                                                                         |
| `alignSelf`                                                                                                        | Maps a child to a Godot size flag when it is inside `<Div>`.                                                                                                                                                                                        |
| `flex`                                                                                                             | Maps positive child values to expand/fill size flags inside `<Div>`.                                                                                                                                                                                |
| `gap`                                                                                                              | Maps to Godot theme separation constants.                                                                                                                                                                                                           |
| `columns`                                                                                                          | Maps to `GridContainer.columns` for grid `<Div>` layouts.                                                                                                                                                                                           |
| `padding`, `paddingTop`, `paddingRight`, `paddingBottom`, `paddingLeft`                                            | Maps to `MarginContainer` theme margin constants.                                                                                                                                                                                                   |
| `margin`, `marginTop`, `marginRight`, `marginBottom`, `marginLeft`                                                 | Maps to an outer `MarginContainer` where supported.                                                                                                                                                                                                 |
| `width`, `height`                                                                                                  | Maps numeric or pixel-string values to minimum/control size; maps percent strings to Godot Control anchor ratios with zero offsets.                                                                                                                 |
| `minWidth`, `minHeight`, `maxWidth`, `maxHeight`                                                                   | Clamps container minimum size where the component uses container sizing.                                                                                                                                                                            |
| `objectFit`                                                                                                        | Maps media texture stretch/expand behavior for `<Img>`, `<CameraView>`, and `<Svg>`.                                                                                                                                                                |
| `objectPosition`                                                                                                   | With `objectFit: 'cover'` on `<Img>`: which part of the image stays in view (`center top` keeps the top of a portrait). Keywords and percentages; lengths are not supported.                                                                        |
| `backgroundColor`                                                                                                  | Maps to a `PanelContainer` `StyleBoxFlat` background where supported.                                                                                                                                                                               |
| `backgroundImage`                                                                                                  | Supports a single `url(...)` image and maps loaded textures to a stretched `StyleBoxTexture` background where supported.                                                                                                                            |
| `borderColor`                                                                                                      | Maps to `StyleBoxFlat.border_color` where the component uses a panel style.                                                                                                                                                                         |
| `borderStyle`                                                                                                      | Supports `'solid'` and `'none'` for `StyleBoxFlat` borders.                                                                                                                                                                                         |
| `borderWidth`, `borderTopWidth`, `borderRightWidth`, `borderBottomWidth`, `borderLeftWidth`                        | Maps to `StyleBoxFlat` border widths.                                                                                                                                                                                                               |
| `borderRadius`, `borderTopLeftRadius`, `borderTopRightRadius`, `borderBottomRightRadius`, `borderBottomLeftRadius` | Maps to `StyleBoxFlat` corner radii.                                                                                                                                                                                                                |
| `color`                                                                                                            | Maps text-capable controls to `theme_override_colors/font_color`.                                                                                                                                                                                   |
| `fontSize`                                                                                                         | Maps text-capable controls to `theme_override_font_sizes/font_size`, multiplied by the process-wide HTML font scale.                                                                                                                                |
| `fontFamily`                                                                                                       | Supports registered family names from `registerFontFamily()` and direct local font paths in CSS fallback-list order.                                                                                                                                |
| `fontWeight`                                                                                                       | Supports `'bold'` via a Godot `FontVariation` embolden override.                                                                                                                                                                                    |
| `textTransform`                                                                                                    | Supports `'uppercase'` on `<Span>` and `<Label>`.                                                                                                                                                                                                   |
| `textAlign`                                                                                                        | Maps `<Span>` and `<Label>` to Godot horizontal alignment.                                                                                                                                                                                          |
| `transform`                                                                                                        | Supports `translate()`, `translateX()`, `translateY()`, `scale()`, `scaleX()`, `scaleY()`, `rotate()`, and `rotateZ()` and maps them to Godot control transform props.                                                                              |
| `transition`                                                                                                       | Supports CSS-like shorthand for `opacity`, `transform`, `width`, `height`, and `all`; durations accept seconds, `s`, or `ms`; timing supports `linear`, `ease`, `ease-in`, `ease-out`, and `ease-in-out`.                                           |
| `transitionProperty`, `transitionDuration`, `transitionDelay`, `transitionTimingFunction`                          | Longhand transition props for the same Godot-backed property subset.                                                                                                                                                                                |
| `animationName`                                                                                                    | Starts a style keyframe animation registered with `registerStyleKeyframes()`; `'none'` stops an active style animation on the next update.                                                                                                          |
| `animationDuration`, `animationDelay`, `animationTimingFunction`, `animationIterationCount`, `animationDirection`  | Configure registered style animations. Durations accept seconds, `s`, or `ms`; timing supports the same basic easing names as transitions; iteration count accepts positive numbers or `'infinite'`; direction supports `'normal'` and `'reverse'`. |
| `overflowWrap`                                                                                                     | Supports `'break-word'` on `<Span>` and `<Label>` via smart word wrapping.                                                                                                                                                                          |
| `overflow`                                                                                                         | Supports `'hidden'` clipping where the backing Godot node exposes it.                                                                                                                                                                               |
| `opacity`                                                                                                          | Maps to a Godot `modulate` alpha color.                                                                                                                                                                                                             |

Background images use the same loader as `<Img>` for local Godot paths, relative paths, data URIs, blob URLs, and remote URLs. CSS gradients, multiple backgrounds, repeat modes, and precise `background-size` / `background-position` behavior are not part of the current subset; the loaded texture is stretched to the panel bounds.

Transforms, transitions, and registered animations intentionally cover only the
basic Godot-backed subset. Transitions run through bound Godot `Tween`s for
changed `opacity`, `transform`, `width`, and `height` style targets. Registered
keyframes use the same target subset and are configured with inline
`animation*` props. Matrix, perspective, skew, transform-origin,
cubic-bezier/steps timing functions, CSS `@keyframes` parsing, animation
shorthand, and multiple simultaneous style animations are not part of the
current style subset. Use `transition: 'none'`, `animationName: 'none'`, or
zero-duration longhands to stop active style tweens on the next update.

```ts
import { registerStyleKeyframes } from '@vue-godot/html'

registerStyleKeyframes('pulse', [
  { offset: 0, style: { opacity: 0.72, transform: 'scale(1)' } },
  { offset: 1, style: { opacity: 1, transform: 'scale(1.04)' } },
])
```

```vue
<Div
  :style="{
    animationName: 'pulse',
    animationDuration: '900ms',
    animationIterationCount: 'infinite',
  }"
>
  <Span>Pulsing panel</Span>
</Div>
```

Font family loading is local and Godot-backed. Register CSS family names with `registerFontFamily(name, source, fallbacks)` or pass direct local font paths such as `./fonts/Inter.ttf` in `fontFamily`; remote font downloads and CSS `@font-face` parsing are not part of the current subset.

```ts
import { registerFontFamily } from '@vue-godot/html'

registerFontFamily('Inter', './fonts/Inter.ttf', [
  './fonts/NotoSansSymbols.ttf',
])
```

```vue
<Span :style="{ fontFamily: 'Inter, sans-serif', fontSize: 18 }">Hello</Span>
```

Native applications can apply the operating system's preferred text scale before
mounting Vue with `setHtmlFontScale()`. The scale is process-wide, is clamped to
`0.5` through `2`, and affects explicit numeric `fontSize` values on subsequent
renders. `getHtmlFontScale()` returns the active value.

```ts
import { setHtmlFontScale } from '@vue-godot/html'

setHtmlFontScale(androidFontScale)
```

Percent `width` and `height` values map to Godot `Control` anchors from the top-left corner, for example `width: '50%'` sets `anchor_left = 0`, `anchor_right = 0.5`, and zero horizontal offsets. Godot `Container` nodes may still override child anchors during layout; use flex and size flags for proportional container layouts.

### CSS-like themes and stylesheets

`htmlPlugin` accepts an opt-in CSS-like style context. Existing
`app.use(htmlPlugin)` behavior remains the default; no preset or stylesheet is
registered unless you pass options.

```ts
import {
  createHtmlStyleContext,
  createHtmlStyleSheet,
  defineHtmlTheme,
  htmlPlugin,
  refreshHtmlStyleContextViewport,
} from '@vue-godot/html'

const appTheme = defineHtmlTheme({
  tokens: {
    color: {
      primary: '#2563eb',
    },
  },
  components: {
    Button: {
      base: {
        minHeight: 44,
        padding: '10px 14px',
        borderRadius: 8,
      },
      states: {
        disabled: {
          opacity: 0.5,
        },
      },
    },
  },
})

const appStyles = createHtmlStyleSheet(`
  :root {
    --card-bg: #ffffff;
    --card-space: 16px;
  }

  .profile-card {
    background-color: var(--card-bg);
    padding: var(--card-space);
    border-radius: 8px;
  }

  Button.primary:hover {
    opacity: 0.9;
  }

  @media (max-width: 520px) {
    .profile-card {
      padding: 12px;
    }
  }
`)

const styleContext = createHtmlStyleContext({
  defaultStyles: 'native-app',
  theme: appTheme,
  stylesheets: [appStyles],
})

app.use(htmlPlugin, { styleContext })
refreshHtmlStyleContextViewport(styleContext)
```

Apps built with Vite can also install the CSS collector and import global CSS
directly:

```ts
// vue/vite.config.ts
import { vueGodotHtmlCss } from '@vue-godot/html/vite'

export default defineConfig({
  plugins: [vueGodotHtmlCss(), vue()],
})
```

```ts
// vue/src/main.ts
import './app.css'
```

The Vite plugin rewrites `.css` imports into stylesheet registration modules
and emits build-time `[vue-godot/html/css]` warnings with source file and line
information. `.module.css` imports return a simple class-name map while still
registering the stylesheet.

During `npm run dev` a saved style sheet changes the open app at once, and all state stays: see
[hot update](../../docs/hot-update.md). A change of a `.module.css` file starts the components that import it again.

The resolver merges styles from weakest to strongest: built-in preset,
structured theme component defaults, registered stylesheet rules, active state
rules, then inline `style`. Explicit component props such as `disabled`, `src`,
and `modelValue` remain outside the CSS layer and keep their component
semantics.

Supported selectors are intentionally small: `:root`, type selectors
(`Button` / `button`), class selectors (`.primary`), type plus class
(`Button.primary`), comma groups, and state pseudo-classes `:hover`,
`:active`, `:pressed`, `:focus`, `:focus-visible`, `:disabled`, `:checked`,
`:read-only`, and `:selected`. Unsupported selectors and at-rules emit
deduplicated `[vue-godot/html/css]` warnings.

Stylesheet declarations use the same documented `HtmlStyle` property subset as
inline styles. CSS variables are global theme tokens only: `:root` custom
properties and structured theme tokens can be used through `var(--token,
fallback)`. Browser CSSOM, computed style reads, per-node custom-property
inheritance, and scoped SFC styles are not implemented. Global `.css` imports
are supported through `@vue-godot/html/vite`.
Supported media queries are limited to `min-width`, `max-width`, `min-height`,
`max-height`, and `orientation`; call `refreshHtmlStyleContextViewport()` from
a Godot resize signal when an app needs responsive class rules to re-resolve
after the window crosses a viewport bucket.

`:hover`, `:focus` and `:focus-visible` work on `<A>`, `<Button>`, `<Form>` and
`<Pressable>`, and `:active` on all of these but `<Form>`. `:focus` of a
`<Form>` is for the form itself, not for a field in it. Unlike in a browser,
`:hover` ends while the mouse is over a control inside that takes the mouse,
such as an `<Input>` in a `<Form>`. A `color` in a rule with a state changes
the text of an `<A>` in that state.

`defaultStyles` can be `'none'`, `'browser'`, or `'native-app'`. The browser
preset provides conservative web-like defaults for migration demos. The
native-app preset provides app-friendly touch target, typography, surface, and
button defaults. Both presets are opt-in.

### CameraView camera feed scope

`<CameraView>` previews a Godot camera feed by creating a `CameraTexture` and rendering it in a `TextureRect`. It selects the first feed by default, or you can choose a feed with `feedIndex` or `feedId`. The `active` prop maps to `camera_is_active`, and `whichFeed` maps to Godot's split-feed image selection. Replaced textures and unmounted views deactivate their feeds so native camera capture shuts down cleanly.

Use `listCameraFeeds()` before rendering selection UI. Use
`captureCameraImage()` when you need a best-effort `Image` snapshot from a
selected `CameraTexture`:

```ts
import { captureCameraImage, listCameraFeeds } from '@vue-godot/html'

const feeds = listCameraFeeds()
const snapshot = captureCameraImage({ feedIndex: 0 })
```

```vue
<CameraView
  :feed-index="0"
  :active="true"
  :style="{ width: 320, height: 180, objectFit: 'cover' }"
></CameraView>
```

Godot reports no feeds until `CameraServer` monitoring is on. A mounted
`<CameraView>` and the camera helpers turn it on, and it stays on; an app that
is done with cameras can set `CameraServer.monitoring_feeds = false` after it
unmounts its views. Monitoring does not ask for the camera permission; an
active feed does. `<CameraView>` picks up a feed that appears after the mount.
On Linux feeds always arrive later, so list them again when
`onCameraFeedsUpdated(listener)` reports an update (it returns a stop function,
and on Linux it reports every second).

On Android and Linux Godot activates a feed only after a format is selected.
Do this before you render an active view, on Linux in an
`onCameraFeedsUpdated` listener:

```ts
import { CameraServer } from 'godot'
import { listCameraFeeds } from '@vue-godot/html'

for (const { index } of listCameraFeeds()) {
  CameraServer.get_feed(index).set_format(0, {})
}
```

Camera permissions, export settings, and native camera plugins remain app
responsibilities. Use `@vue-godot/device/media-devices` when an Android/iOS
plugin needs to back `navigator.mediaDevices.getUserMedia()`. Snapshot helpers
call Godot `Texture2D.get_image()` on a selected `CameraTexture` where the
runtime exposes it. This package does not request permissions, bundle
Android/iOS plugins, save image files, or provide a native still-photo capture
pipeline; it only uses `CameraServer` feeds that Godot already reports.

### Microphone capture UI non-goal

`@vue-godot/html` does not provide a microphone capture component such as `<MicrophoneRecorder>` for the current beta. `<Audio>` is playback-only.

Use `navigator.mediaDevices.getUserMedia({ audio: true })` through a registered `@vue-godot/device` `MediaDevicesAdapter` when an app needs microphone input. Native plugins or app-specific adapters still own permission prompts, capture format, recording/encoding, storage, and platform resource cleanup. See `docs/permissions.md` and `docs/plugins.md` for the adapter and export setup.

### Screen-reader accessibility is unsupported

`@vue-godot/html` does not expose ARIA-style labels, descriptions, roles, live
regions, or an accessibility tree. Tooltip text is not a screen-reader semantic,
so earlier tooltip-backed compatibility props were removed rather than presenting
them as accessibility support.

Godot has native screen-reader metadata on every `Control`
(`accessibility_name`, `accessibility_description`, `accessibility_live`), but
these components do not map `aria-*` or `role` to it. Set the Godot properties
on Godot nodes when an app needs them. Godot focus
navigation below remains available, but it does not make controls discoverable to
TalkBack, VoiceOver, or desktop screen readers by itself.

### Focus Management

Focusable controls (`<A>`, `<Button>`, `<Form>`, `<Input>`, `<Pressable>`, `<Select>`, `<Switch>`, and `<Textarea>`) accept `autoFocus` and `autofocus`. When enabled, the component calls Godot `grab_focus()` on the mounted backing node. Disabled controls skip auto-focus.

An `<A>` takes the focus from a click, Tab and the arrow keys, as a link in a browser does, and `ui_accept` clicks it. The `LinkButton` of Godot takes it only for a screen reader; `:focus_mode="Control.FocusMode.FOCUS_ACCESSIBILITY"` on the `<A>` gives that back.

The same controls also accept Godot focus graph NodePath strings: `focusNext`, `focusPrevious`, `focusNeighborLeft`, `focusNeighborTop`, `focusNeighborRight`, and `focusNeighborBottom`. These map to `focus_next`, `focus_previous`, and directional `focus_neighbor_*` props, so keyboard Tab traversal and controller/D-pad traversal can be made explicit.

`<Overlay>`, `<Modal>`, and `<Dialog>` accept `trapFocus` and `restoreFocus`, both enabled by default. When opened, they remember the current Godot focus owner, grab focus for the overlay/window root, and restore the previous focus owner when closed or unmounted. `<Overlay>` also applies self-looping Godot focus graph props on its backdrop root so Tab and directional focus cannot fall through to controls behind it. This is Godot-native containment, not browser DOM tab-order emulation.

### Touch Targets

Focusable controls (`<A>`, `<Button>`, `<Form>`, `<Input>`, `<Pressable>`, `<Select>`, `<Switch>`, and `<Textarea>`) accept `minTouchTarget`. When provided, it clamps the backing Godot `Control` minimum width and height to at least that many pixels while preserving any larger explicit `style.width` or `style.height`.

This is a layout-visible minimum size, not invisible browser-style hit slop outside the Control rect. Use it for touch and controller-friendly controls, for example `:min-touch-target="48"`.

### Keyboard, Controller, and Back Input

Keyboard and controller input are Godot input-action driven. Vue Godot does not emulate browser `keydown`, `keyup`, tab order, or document-level shortcut bubbling for HTML-like components.

Use explicit focus graph props for predictable traversal:

```vue
<Button
  focus-next="../CancelButton"
  focus-neighbor-right="../CancelButton"
  :min-touch-target="48"
  @click="save"
>
  Save
</Button>
<Button
  focus-previous="../SaveButton"
  focus-neighbor-left="../SaveButton"
  @click="cancel"
>
  Cancel
</Button>
```

Use Godot project input actions for shortcuts. A focused `<Pressable>`, `<Button>` or `<A>` is pressed by `ui_accept`; a focused `<Form>` emits `submit` from `ui_accept` and optional `reset` from `ui_cancel`. A key that is held does it once. In Godot 4.8 `ui_accept` is Enter and Space and `ui_cancel` is Escape; for a gamepad, add its button to `ui_accept` in the input map of the project. For escape/back behavior, route `ui_cancel` to the current screen's `back()` handler, or handle Android/system back at the Godot project layer and call the same navigation function.

```vue
<Form :reset-on-cancel="true" @submit="save" @reset="back">
  <Input v-model="name" auto-focus></Input>
  <Button @click="save">Save</Button>
</Form>
```

For controller fallback behavior, set `autoFocus` on the first interactive control in a screen, provide directional `focusNeighbor*` props when Godot's inferred neighbor is ambiguous, and keep touch/focus targets large enough with `minTouchTarget`.

### Platform Limits

HTML-like components are Godot nodes, not browser DOM elements. The current input surface is intentionally limited to stable Godot-backed behavior:

- Screen-reader labels, descriptions, roles, live regions, and accessibility-tree integration are not mapped to Godot's native `accessibility_*` properties.
- Focus management supports mount-time focus, explicit Godot focus graph props, and Godot-native focus containment/restoration for `<Overlay>`, `<Modal>`, and `<Dialog>`; browser DOM tab-order emulation is not implemented.
- Keyboard, controller, and back behavior use Godot input actions such as `ui_accept` and `ui_cancel`; DOM keyboard events and document-level shortcut bubbling are not emulated.
- `minTouchTarget` changes the Control minimum size; it does not create invisible hit slop outside the Godot Control rect.
- Pointer, keyboard, controller, safe-area, virtual-keyboard, media, and asset behavior follow the Godot platform/export being run.

## Component Mapping

| HTML-like Component      | Godot Node                                                                                 | Key Props                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `<ActivityIndicator>`    | `ProgressBar`                                                                              | `active`, `size`, `fill`, `style`                                                                               |
| `<Dialog>`               | `AcceptDialog`                                                                             | `v-model`, `title`, `message`, `confirmText`, `trapFocus`, `restoreFocus`                                       |
| `<Div>`                  | `HBoxContainer` / `VBoxContainer` / `*FlowContainer` / `GridContainer` plus style wrappers | `style` (layout/background/border/motion)                                                                       |
| `<Form>`                 | `PanelContainer` plus inner `<Div>`                                                        | `disabled`, `submitOnAccept`, `resetOnCancel`, `contentStyle`                                                   |
| `<CameraView>`           | `TextureRect` with `CameraTexture`                                                         | `feedId`, `feedIndex`, `active`, `whichFeed`, `style`                                                           |
| `<Canvas>`               | `Control`                                                                                  | `width`, `height`, `style`, template ref                                                                        |
| `<Img>`                  | `TextureRect`                                                                              | `src`, `cacheKey`, `maxWidth`, `maxHeight`, `decodeFit`, `cropPosition`, `mipmaps`, `style` (`width`, `height`, `objectFit`, `objectPosition`, `display`) |
| `<KeyboardAvoidingView>` | `MarginContainer` / `PanelContainer`                                                       | `behavior`, `keyboardVerticalOffset`, `fallbackKeyboardHeight`, `contentStyle`                                  |
| `<Label>`                | `Label` / inner `<Div>` wrapper                                                            | `text`, `required`, `requiredIndicator`, `contentStyle`                                                         |
| `<Modal>`                | `Window`                                                                                   | `v-model`, `title`, `width`, `height`, `trapFocus`, `restoreFocus`                                              |
| `<Overlay>`              | `PanelContainer` plus inner `<Div>`                                                        | `v-model`, `closeOnClick`, `blockInput`, `trapFocus`, `restoreFocus`, `contentStyle`                            |
| `<Pressable>`            | `PanelContainer`                                                                           | `disabled`, `longPressDelay`, `minTouchTarget`, interaction events                                              |
| `<Progress>`             | `ProgressBar`                                                                              | `value`, `min`, `max`, `indeterminate`, `showPercentage`                                                        |
| `<SafeAreaView>`         | `MarginContainer` / `PanelContainer`                                                       | `edges`, `fallbackInsets`, `contentStyle`                                                                       |
| `<Screen>`               | `Control` / `PanelContainer` plus inner `<Div>`                                            | `visible`, `fullRect`, `contentStyle`                                                                           |
| `<Screen3D>`             | `MeshInstance3D` with a `SubViewport`                                                      | `resolution`, `width`, `mesh`, `target`, `transparent`, `keyboard`, `@keyboard`, template ref                   |
| `<ScreenStack>`          | `<Screen>` plus active named slot                                                          | `v-model`, `routes`, `initialRouteName`, `contentStyle`                                                         |
| `<ScrollView>`           | `ScrollContainer`                                                                          | `horizontal`, `vertical`, `scrollbarMode`, `contentStyle`                                                       |
| `<VirtualList>`          | `ScrollContainer` plus spacer `Control` nodes                                              | `items`, `itemHeight`, `height`, `overscan`, slot props                                                         |
| `<Span>`                 | `Label`                                                                                    | text content, `style`                                                                                           |
| `<Switch>`               | `CheckButton`                                                                              | `v-model`, `label`, `disabled`, `style`                                                                         |
| `<Button>`               | `Button`                                                                                   | `@click`, `disabled`, `style`, shared focus/touch props                                                         |
| `<Input>`                | `LineEdit` / `CheckBox` / `HSlider`                                                        | `type`, `v-model`, `placeholder`, `readonly`, `disabled`, `label`, `name`, `value`, `min`/`max`/`step`, `style` |
| `<Textarea>`             | `TextEdit`                                                                                 | `v-model`, `placeholder`, `disabled`, `readonly`, `rows`, `cols`, `style`                                       |
| `<Select>`               | `OptionButton`                                                                             | `v-model`, `<Option value disabled selected>`, `style`, shared focus/touch props                                |
| `<Video>`                | `VideoStreamPlayer`                                                                        | `src`, `autoplay`, `loop`, `muted`, `volume`, `style`, `@ended`                                                 |
| `<Audio>`                | `AudioStreamPlayer`                                                                        | `src`, `autoplay`, `loop`, `muted`, `volume`, `@ended`                                                          |
| `<Svg>`                  | `TextureRect` (SVG resource)                                                               | `src`, `scale`, `style`                                                                                         |
| `<A>`                    | `LinkButton`                                                                               | `href`, `target` (accepted but ignored), `disabled`, `style`, `@click`                                          |

## Provided APIs

| API                                                                                                                                                                                                                                                                                                                                                       | Description                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTML-like components (`A`, `ActivityIndicator`, `Audio`, `Button`, `CameraView`, `Canvas`, `Dialog`, `Div`, `Form`, `Img`, `Input`, `KeyboardAvoidingView`, `Label`, `Modal`, `Option`, `Overlay`, `Pressable`, `Progress`, `SafeAreaView`, `Screen`, `Screen3D`, `ScreenStack`, `ScrollView`, `Select`, `Span`, `Svg`, `Switch`, `Textarea`, `Video`, `VirtualList`) | Vue components backed by Godot nodes                                                                                                                                          |
| Shared focus props (`autoFocus`, `autofocus`, `focusNext`, `focusPrevious`, `focusNeighbor*`)                                                                                                                                                                                                                                                             | Mount-time focus and explicit Godot focus graph traversal for focusable controls                                                                                              |
| Shared touch target prop (`minTouchTarget`)                                                                                                                                                                                                                                                                                                               | Minimum Godot Control hit size for focusable controls                                                                                                                         |
| `listCameraFeeds`, `onCameraFeedsUpdated`, `resolveCameraFeedId`, `createCameraTexture`, `deactivateCameraTexture`                                                                                                                                                                                                                                                                | Camera feed discovery, `CameraTexture` creation, and explicit feed teardown helpers for Godot `CameraServer`                                                                  |
| `loadTexture`, `fetchRemoteTexture`, `createTextureFromBuffer`, `loadTextureFromBinary`, `computeBoundedDimensions`, `computeCoverCropPlan`, `configureRemoteTextureConcurrency`, `DEFAULT_MAX_CONCURRENT_REMOTE_LOADS` | Texture loading behind `<Img>` and `backgroundImage`: Godot paths, data and blob URIs, remote URLs (through the remote texture cache; `{ cacheKey, maxWidth, maxHeight, fit, cropPosition, mipmaps }`, bounded concurrency) |
| `configureRemoteTextureCache`, `clearRemoteTextureCache`, `getRemoteTextureCacheStats`, `DEFAULT_REMOTE_TEXTURE_CACHE_LIMITS`                                                                                                                                                                                                                             | In-memory cache of decoded remote textures for one run: shared requests in flight, LRU bounds by count and bytes, clearing, counters                                          |
| `htmlPlugin`                                                                                                                                                                                                                                                                                                                                              | Registers all HTML-like components globally in PascalCase and lowercase                                                                                                       |
| `htmlTags`                                                                                                                                                                                                                                                                                                                                                | Lowercase tag-name list for Vue compiler `isCustomElement` configuration                                                                                                      |
| `registerFontFamily`, `unregisterFontFamily`, `parseFontFamilyList`                                                                                                                                                                                                                                                                                       | Registers CSS `fontFamily` names to local Godot font resources and parses CSS fallback lists                                                                                  |
| `setHtmlFontScale`, `getHtmlFontScale`                                                                                                                                                                                                                                                                                                                    | Sets or reads the process-wide multiplier applied to explicit numeric `fontSize` values                                                                                       |
| `parseHtmlStyle`, `normalizeHtmlStyle`                                                                                                                                                                                                                                                                                                                    | Parses CSS declaration strings and normalizes object/string/array style inputs to `HtmlStyle`                                                                                 |
| `defineHtmlTheme`, `createHtmlTheme`                                                                                                                                                                                                                                                                                                                      | Defines structured theme tokens, component defaults, and state styles for `htmlPlugin`                                                                                        |
| `createHtmlStyleSheet`                                                                                                                                                                                                                                                                                                                                    | Parses explicit CSS-like stylesheet text with root tokens, type/class selectors, state pseudo-classes, and limited media queries                                              |
| `registerHtmlStyleSheet`, `clearRegisteredHtmlStyleSheetsForTests`                                                                                                                                                                                                                                                                                        | Registers globally collected stylesheets before `htmlPlugin` creates a style context                                                                                          |
| `createHtmlStyleContext`, `resolveHtmlComponentStyle`, `normalizeHtmlClassList`                                                                                                                                                                                                                                                                           | Shared resolver utilities for tests, advanced integrations, and class/style diagnostics                                                                                       |
| `readHtmlViewportSize`, `refreshHtmlStyleContextViewport`                                                                                                                                                                                                                                                                                                 | Reads Godot window metrics and refreshes responsive stylesheet viewport buckets                                                                                               |
| `clearHtmlCssWarningsForTests`                                                                                                                                                                                                                                                                                                                            | Clears deduplicated CSS warning state for unit tests                                                                                                                          |
| `registerStyleKeyframes`, `unregisterStyleKeyframes`                                                                                                                                                                                                                                                                                                      | Registers Tween-backed style keyframes for `animationName` on `opacity`, `transform`, `width`, and `height`                                                                   |
| `@vue-godot/html/vite`                                                                                                                                                                                                                                                                                                                                    | Vite plugin subpath exposing `vueGodotHtmlCss()` for global CSS collection                                                                                                    |
| `@vue-godot/html/volar-plugin`                                                                                                                                                                                                                                                                                                                            | Volar language-service plugin that makes lowercase HTML-like tags resolve to these components in the IDE                                                                      |

Package types augment `@vue/runtime-core` `GlobalComponents`. PascalCase tags
such as `<Div>` and lowercase tags such as `<div>` share the same component
prop types, including `style: HtmlStyleInput` for object, string, and array
style inputs in the documented Godot-backed subset. `class` and `className`
attrs are consumed by the CSS-like stylesheet resolver for HTML-like
components; direct Godot node tags do not participate in this selector matching
by default.

### Lowercase tag compatibility (migrating existing SPAs)

Vue's compiler treats lowercase tags like `<div>` and `<img>` as native HTML elements, bypassing component resolution entirely. To make existing Vue SPAs work without renaming every tag, three things are needed:

1. **Vite config** — tell Vue's compiler that HTML tags are not native (so they resolve as components):

```ts
// vite.config.ts
import vue from '@vitejs/plugin-vue'
import { htmlTags } from '@vue-godot/html'

export default {
  plugins: [
    vue({
      template: {
        compilerOptions: {
          // Nothing is a native platform element in Godot.
          isNativeTag: () => false,
          // Uppercase tags are Godot nodes unless @vue-godot/html provides them.
          isCustomElement: (tag: string) =>
            tag[0] === tag[0].toUpperCase() &&
            !htmlTags.includes(tag.toLowerCase()),
        },
      },
    }),
  ],
}
```

2. **`htmlPlugin`** — registers every component under both PascalCase and lowercase names, so `<div>` resolves to the same component as `<Div>`.

3. **Volar plugin** — add `@vue-godot/html/volar-plugin` to `vueCompilerOptions.plugins` so the IDE uses the same Godot-aware tag classification:

```json
{
  "vueCompilerOptions": {
    "plugins": ["@vue-godot/html/volar-plugin"]
  }
}
```

With this setup, existing SPAs using `<div>`, `<img>`, `<span>`, etc. work without any renaming, and both lowercase and PascalCase tags get component hover/type information in VS Code.

## Usage

### Migrating an existing Vue SPA (lowercase tags, no renaming)

For broader migration strategy, routing, browser API, and Godot UI guidance,
see the repository [migration guide](../../docs/migration.md). Run
`vue-godot doctor --migration` on candidate Vue apps to triage unsupported CSS,
DOM assumptions, and browser tag replacements.

```ts
// vite.config.ts
import vue from '@vitejs/plugin-vue'
import { htmlTags } from '@vue-godot/html'

export default {
  plugins: [
    vue({
      template: {
        compilerOptions: {
          isNativeTag: () => false,
          isCustomElement: (tag: string) =>
            tag[0] === tag[0].toUpperCase() &&
            !htmlTags.includes(tag.toLowerCase()),
        },
      },
    }),
  ],
}
```

```ts
// main.ts
import { createApp } from '@vue-godot/runtime-tscn'
import { installBrowserAPIs } from '@vue-godot/browser'
import { htmlPlugin } from '@vue-godot/html'
import { Control } from 'godot'
import Root from './App.vue'

installBrowserAPIs()

export default class App extends Control {
  private app: ReturnType<typeof createApp> | null = null

  _ready() {
    this.app?.unmount()
    const app = createApp(Root)
    app.use(htmlPlugin)
    app.mount(this)
    this.app = app
  }

  _exit_tree() {
    this.app?.unmount()
    this.app = null
  }
}
```

```vue
<!-- existing SPA code works as-is -->
<template>
  <div :style="{ flexDirection: 'row', gap: 10 }">
    <span>Hello world</span>
    <button @click="save">Save</button>
  </div>
</template>
```

### Explicit imports (new code)

```vue
<script setup>
import {
  Div,
  Form,
  Img,
  Label,
  Span,
  Button,
  Input,
  Switch,
} from '@vue-godot/html'
import { ref } from '@vue/runtime-core'

const name = ref('')
const password = ref('')
const agreed = ref(false)
const plan = ref('basic')
const volume = ref(50)
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 10 }">
    <Img src="./logo.png"></Img>
    <Span :style="{ fontSize: 24, color: '#333' }">Welcome!</Span>
    <Form @submit="save">
      <Label text="Your name" :required="true">
        <Input v-model="name" placeholder="Your name"></Input>
      </Label>
    </Form>
    <Input type="password" v-model="password" placeholder="Password"></Input>
    <Input type="checkbox" v-model="agreed" label="I agree"></Input>
    <Input
      type="radio"
      v-model="plan"
      name="plan"
      value="basic"
      label="Basic"
    ></Input>
    <Input
      type="radio"
      v-model="plan"
      name="plan"
      value="pro"
      label="Pro"
    ></Input>
    <Switch v-model="agreed" label="Enable sync"></Switch>
    <Input type="range" v-model="volume" :min="0" :max="100"></Input>
    <Button @click="save" :style="{ fontSize: 16 }">Save</Button>
  </Div>
</template>
```

### Text fields and `v-model`

`<Input>` and `<Textarea>` keep the caret, the selection, the undo history and the scroll position while a person types, and letters that come faster than the app updates are not lost.

- The app can change what was typed, for example to capitals. The caret then stays at its column, or at the end if it was there.
- When the app keeps its old value, the field still shows what was typed, as `<input>` does with Vue in a browser. Use `maxLength` for a limit.
- `v-model.trim` and `v-model.number` change only the value of the app. The field shows the typed text until it loses the focus, so `1.` can become `1.5`.
- A text that the app sets during a composition of the keyboard is written after it, or not at all when the composition has changed the text.

### Canvas drawing scope

`<Canvas>` maps to a Godot `Control` with `width` / `height` reflected as `custom_minimum_size` and `clip_contents` enabled. For the current beta, this is the supported drawing path:

- access the underlying `Control` with a Vue template ref;
- implement Godot-native draw behavior on that node or a custom `Control` subclass;
- call `queue_redraw()` when reactive state changes.

`canvas.getContext('2d')` is intentionally deferred. A future Canvas2D adapter should wrap Godot `CanvasItem` draw commands and define clear lifecycle ownership for retained drawing state, but that is not part of the beta surface.

### ScrollView scrolling scope

`<ScrollView>` maps to a Godot `ScrollContainer` and wraps slot content in one inner `<Div>` so the existing layout style subset works inside the viewport:

```vue
<ScrollView
  :style="{ width: 320, height: 160 }"
  :content-style="{ flexDirection: 'column', gap: 8, padding: 8 }"
  scrollbar-mode="auto"
>
  <Div v-for="item in items" :key="item.id">
    <Span>{{ item.label }}</Span>
  </Div>
</ScrollView>
```

The component supports `horizontal`, `vertical`, `scrollbarMode`, `horizontalScrollbar`, `verticalScrollbar`, `scrollHorizontal`, `scrollVertical`, `scrollStep`, `horizontalStep`, `verticalStep`, `followFocus`, `style`, and `contentStyle`. Scrollbar modes are `'auto'`, `'always'`, `'never'`, and `'disabled'`.
The inner content container expands to fill the viewport on both axes while
still growing with its children along enabled scroll axes.

### VirtualList large-list scope

`<VirtualList>` maps to a vertical Godot `ScrollContainer`, renders only the fixed-height visible row window, and fills the rest of the scroll range with top and bottom spacer `Control` nodes:

```vue
<VirtualList
  :items="items"
  key-field="id"
  :item-height="32"
  :height="240"
  :overscan="2"
  @update:scroll-offset="scrollOffset = $event"
>
  <template #default="{ index }">
    <Span>{{ items[index].label }}</Span>
  </template>
</VirtualList>
```

It supports `items` or `itemCount`, `itemHeight`, `height`, `overscan`, `scrollOffset`, `keyField`, `keyExtractor`, `scrollbarMode`, `scrollStep`, `style`, `contentStyle`, and `itemStyle`. The default slot receives `{ item, index, key, range }`. Each row takes exactly `itemHeight`: the padding, border and margin of `itemStyle` are inside that height, and a `gap` in `contentStyle` is ignored (use a margin in `itemStyle`). Choose an `itemHeight` that the content of a row fits in, because Godot never makes a control smaller than its content. The component listens to the internal vertical `ScrollBar`'s `scrolling` signal to update the rendered range and emit `scroll` plus `update:scrollOffset`.

### Progress and loading indicators

`<Progress>` maps to Godot `ProgressBar` for determinate and indeterminate progress:

```vue
<Progress
  :value="uploadPercent"
  :max="100"
  :show-percentage="true"
  :style="{ width: 280, height: 18 }"
></Progress>
```

It supports `value`, `min`, `max`, `step`, `indeterminate`, `showPercentage`, `fill`, and `style`. `fill` accepts `'begin-to-end'`, `'end-to-begin'`, `'top-to-bottom'`, and `'bottom-to-top'`.

`<ActivityIndicator>` is a bar-style busy indicator backed by the same native `ProgressBar` indeterminate mode:

```vue
<ActivityIndicator
  :active="isLoading"
  :style="{ width: 120, height: 18 }"
></ActivityIndicator>
```

It supports `active`, `size`, `fill`, and `style`. When `active` is `false`, the indicator is hidden and the indeterminate animation is disabled.

### Switch and radio input scope

`<Switch>` maps to Godot `CheckButton` and supports `v-model`, `label`, `disabled`, and `style`:

```vue
<Switch v-model="enabled" label="Enable sync"></Switch>
```

`<Input type="radio">` maps to Godot `CheckBox`. When a `name` is provided, inputs with the same name share a Godot `ButtonGroup` so selection is exclusive:

```vue
<Input
  type="radio"
  v-model="plan"
  name="plan"
  value="basic"
  label="Basic"
></Input>
<Input type="radio" v-model="plan" name="plan" value="pro" label="Pro"></Input>
```

Checkbox inputs now also accept `label`, which maps to the underlying Godot button text.

A `disabled` range does not move by mouse, wheel or keys (`HSlider.editable` is off).

### Form and label scope

`<Form>` maps to a focusable Godot `PanelContainer` with an inner `<Div>` content wrapper:

```vue
<Form
  :reset-on-cancel="true"
  :style="{ width: 360, backgroundColor: '#111827' }"
  :content-style="{ gap: 8, padding: 12 }"
  @submit="save"
  @reset="clear"
>
  <Label text="Email" :required="true">
    <Input v-model="email" placeholder="name@example.com"></Input>
  </Label>
  <Button @click="save">Save</Button>
</Form>
```

It supports `disabled`, `submitOnAccept`, `resetOnCancel`, `style`, and `contentStyle`. When focused, `ui_accept` emits `submit` by default. `ui_cancel` emits `reset` only when `resetOnCancel` is enabled. This is a Godot input-action mapping, not a browser DOM submit event: Godot gives a key only to the control with the focus, so Enter in an `<Input>` of the form does not submit it.

`<Label>` maps to Godot `Label` for text-only use, or to an inner `<Div>` wrapper when it also contains controls:

```vue
<Label
  text="Display name"
  :required="true"
  required-indicator=" (required)"
  :content-style="{ gap: 4 }"
>
  <Input v-model="displayName"></Input>
</Label>
```

It supports `text`, `required`, `requiredIndicator`, `style`, and `contentStyle`. Text styling uses the same Godot-backed subset as `<Span>`: `fontSize`, `fontFamily`, `fontWeight`, `color`, `textAlign`, `textTransform`, `overflowWrap`, and `overflow`. The component groups label text with slot content visually; browser `for` / `id` focus binding is not implemented.

### Screen and screen stack scope

`<Screen>` maps to a full-parent Godot `Control` or `PanelContainer` surface with an inner `<Div>` content wrapper:

```vue
<Screen
  :style="{ backgroundColor: '#111827' }"
  :content-style="{ gap: 12, padding: 16 }"
>
  <Span>Home</Span>
  <Button @click="save">Save</Button>
</Screen>
```

It supports `visible`, `fullRect`, `style`, and `contentStyle`. By default, it anchors to the full parent with right/bottom anchors set to `1` and zero offsets. Set `fullRect` to `false` when rendering a screen inline inside another layout.

`<ScreenStack>` wraps `<Screen>` and renders the active route's named slot:

```vue
<ScreenStack
  v-model="activeRoute"
  :routes="[
    { name: 'home', title: 'Home' },
    { name: 'settings', title: 'Settings' },
  ]"
  @navigate="onNavigate"
  @back="onBack"
>
  <template #home="{ route, navigate }">
    <Span>{{ route.title }}</Span>
    <Button @click="navigate('settings')">Settings</Button>
  </template>

  <template #settings="{ route, back }">
    <Span>{{ route.title }}</Span>
    <Button @click="back()">Back</Button>
  </template>
</ScreenStack>
```

Routes are plain objects with `name`, optional `title`, `params`, and `meta`. Slot props include `{ route, routeName, index, routes, canGoBack, navigate, back }`. The component manages a small in-memory back stack and emits `update:modelValue`, `navigate`, and `back`. It is a screen container primitive for native-style app shells; Vue Router integration, deep links, Android back handling, and tab/modal route examples are covered in the repository [routing and navigation guide](../../docs/routing.md).

### Pressable interaction scope

`<Pressable>` maps to a focusable Godot `PanelContainer` and exposes mouse/touch/key/controller activation through Godot `gui_input`, focus, and mouse-enter/exit signals:

```vue
<Pressable
  :long-press-delay="500"
  :min-touch-target="48"
  :style="{ width: 240, backgroundColor: '#1f2937' }"
  @press="save"
  @long-press="openMenu"
  @state-change="pressableState = $event"
>
  <Div :style="{ padding: 10 }">
    <Span>Save</Span>
  </Div>
</Pressable>
```

It supports `disabled`, `longPressDelay`, `minTouchTarget`, `style`, and default slot content. Events are `press`, `click`, `longPress`, `pressIn`, `pressOut`, `hoverIn`, `hoverOut`, `focus`, `blur`, and `stateChange`. The default slot also receives `{ hovered, pressed, focused, disabled }`.

It is pressed by what presses a button in a browser: the main mouse button, a finger, Enter and Space (the action `ui_accept`). Other mouse buttons, the wheel and other keys do nothing. The release makes the `press`; there is none when the mouse leaves first, after a `longPress`, or when the system takes the finger away, as for a gesture of the system.

### SafeAreaView layout scope

`<SafeAreaView>` pads content away from display cutouts and other unsafe edges. Godot reports them in pixels of the window (`DisplayServer.get_display_safe_area()`), and the padding is in the units of `Control` nodes. The component converts them with the transform that the root window really has, so the padding is right for each stretch mode and aspect, with `Window.content_scale_factor`, and with stretch disabled:

```vue
<SafeAreaView
  :edges="['top', 'bottom']"
  :fallback-insets="{ top: 16, bottom: 16 }"
  :style="{ backgroundColor: '#111827', padding: 8 }"
  :content-style="{ flexDirection: 'column', gap: 8 }"
>
  <Span>Safe content</Span>
</SafeAreaView>
```

It supports `edges`, `fallbackInsets`, `style`, and `contentStyle`. `style.padding*` values are added to the platform safe-area insets; `fallbackInsets`, in the units of `Control` nodes, are used when Godot has no safe area, as in a headless run. In a desktop window the insets are 0, except where the window is behind a notch or a panel of the desktop.

Without a platform package the insets are read when the component renders; set `content_scale_factor` before you mount the app. With a platform package that reports insets, such as `@vue-godot/android`, the component follows them while it is mounted. Both ways use [`@vue-godot/device/insets`](../device/README.md#browser-sessions-insets-and-back). The bottom inset then shrinks while the keyboard covers the navigation bar.

### Screens in the 3D world

`<Screen3D>` puts its slot on a mesh in the 3D world. The mouse, touches and keys work on it, and lists and dialogs open in it. Its parent has to be a node of a 3D scene; `position`, `rotation` and other attributes go to its `MeshInstance3D`:

```vue
<Screen3D
  ref="terminal"
  :resolution="[1280, 720]"
  :width="1.6"
  :position="place"
  @keyboard="typing = $event"
>
  <Button @click="start">Start</Button>
</Screen3D>
```

The props are the options of [`Screen3D` in `@vue-godot/browser`](../browser/README.md#screens-in-the-3d-world): `resolution`, `width`, `pixelRatio`, `mesh`, `target`, `surface`, `transparent`, `lit`, `doubleSided`, `update`, `keyboard`, `interactive`, `occlusionMask`, `occlusionMargin`, `occlusionIgnore` and `maxDistance`. The events are `@keyboard` (whether the keys are for the screen now), `@pointerenter` and `@pointerleave`. A template ref has `node`, `viewport`, `releaseKeyboard()`, `redraw()` and `toWorld(x, y)`.

Media queries in it ask for its `resolution`. [The guide](../../docs/screen-3d.md) has the rules for pointers, keys and drawing.

### KeyboardAvoidingView layout scope

`<KeyboardAvoidingView>` adjusts its content when the on-screen keyboard is visible. Godot reports the height of the keyboard in pixels of the window (`DisplayServer.virtual_keyboard_get_height()`); the component converts it to the units of `Control` nodes, as `<SafeAreaView>` does. The default `padding` behavior adds bottom padding, which works inside Godot container layouts:

```vue
<KeyboardAvoidingView
  behavior="padding"
  :keyboard-vertical-offset="24"
  :fallback-keyboard-height="240"
  :style="{ backgroundColor: '#111827', padding: 8 }"
  :content-style="{ flexDirection: 'column', gap: 8 }"
>
  <Input v-model="name" placeholder="Name"></Input>
</KeyboardAvoidingView>
```

Without a platform package the height is read when the component renders. With one, such as `@vue-godot/android`, the component follows the keyboard in every frame of its animation. Install the platform package before the component is created.

It supports `behavior` (`"padding"`, `"position"`, or `"height"`), `enabled`, `keyboardVerticalOffset`, `fallbackKeyboardHeight`, `style`, and `contentStyle`. `padding` adds the keyboard inset to `style.paddingBottom`; `position` shifts the view up with `position:y`; `height` subtracts the keyboard inset from an explicit `style.height` and falls back to padding when no height is set. `keyboardVerticalOffset` and `fallbackKeyboardHeight` are in the units of `Control` nodes. `fallbackKeyboardHeight` is used when Godot gives no height; where there is no on-screen keyboard, as on a desktop, the height is 0.

### Modal, dialog, and overlay scope

`<Overlay>` maps to a full-parent `PanelContainer` backdrop with one inner `<Div>` content wrapper:

```vue
<Overlay
  v-model="showOverlay"
  :close-on-click="true"
  :style="{ backgroundColor: '#0008' }"
  :content-style="{ flexDirection: 'column', gap: 8, padding: 16 }"
>
  <Span>Overlay content</Span>
  <Button @click="showOverlay = false">Close</Button>
</Overlay>
```

It supports `v-model`, `closeOnClick`, `blockInput`, `trapFocus`, `restoreFocus`, `style`, and `contentStyle`, and emits `click` and `backdropClick`. Both come once for each press of the main mouse button or a finger, and `closeOnClick` closes it then. The mouse moving over it, other buttons, the wheel and keys do nothing; to close it with Escape, handle `ui_cancel` in the app. It is a Godot `Control` overlay, not a DOM portal. Focus containment uses the backdrop root as a Godot focus sentinel; provide explicit focus graph props on inner controls when a complex overlay needs custom traversal.

`<Modal>` maps to Godot `Window` and supports `v-model`, `title`, `width`, `height`, `minWidth`, `minHeight`, `exclusive`, `transient`, `popup`, `unresizable`, `trapFocus`, `restoreFocus`, and `style`:

```vue
<Modal v-model="showModal" title="Settings" :width="420" :height="260">
  <Div :style="{ flexDirection: 'column', gap: 8, padding: 12 }">
    <Span>Window-backed modal content</Span>
    <Button @click="showModal = false">Done</Button>
  </Div>
</Modal>
```

`<Dialog>` maps to Godot `AcceptDialog` and supports `v-model`, `title`, `message`, `confirmText`, `closeOnEscape`, `hideOnOk`, `trapFocus`, `restoreFocus`, sizing props, and `style`:

```vue
<Dialog
  v-model="confirmOpen"
  title="Delete item"
  message="This cannot be undone."
  confirm-text="Delete"
  @confirm="deleteItem"
  @cancel="confirmOpen = false"
></Dialog>
```

Dialog and modal close requests emit `update:modelValue` with `false` plus `close`. Dialog confirmation emits `confirm`; cancellation emits `cancel`.

### Global registration via plugin (new code)

```ts
import { createApp } from '@vue-godot/runtime-tscn'
import { installBrowserAPIs } from '@vue-godot/browser'
import { htmlPlugin } from '@vue-godot/html'
import { Control } from 'godot'
import Root from './App.vue'

installBrowserAPIs()

export default class App extends Control {
  private app: ReturnType<typeof createApp> | null = null

  _ready() {
    this.app?.unmount()
    const app = createApp(Root)
    app.use(htmlPlugin)
    app.mount(this)
    this.app = app
  }

  _exit_tree() {
    this.app?.unmount()
    this.app = null
  }
}
```

## Status

This package is in early development. Currently scaffolded:

- [x] `<Div>` — layout container with style → Godot container mapping
- [x] `<Img>` — image display with `src` → texture loading
- [x] `<Progress>` — determinate or indeterminate progress (`ProgressBar`, range props, fill direction)
- [x] `<ActivityIndicator>` — bar-style busy indicator (`ProgressBar` indeterminate mode)
- [x] `<ScrollView>` — scrollable viewport (`ScrollContainer`, axis props, scrollbar modes, scroll offsets)
- [x] `<VirtualList>` — fixed-height large-list virtualization (`ScrollContainer`, spacer controls, scroll offset updates)
- [x] `<Overlay>` — full-parent backdrop/control layer (`PanelContainer`, `v-model`, backdrop events, focus containment)
- [x] `<Modal>` — modal window primitive (`Window`, close requests, sizing props, focus restoration)
- [x] `<Dialog>` — confirmation dialog (`AcceptDialog`, confirm/cancel/close events, focus restoration)
- [x] `<Form>` — focusable form wrapper (`PanelContainer`, submit/reset input actions, content wrapper)
- [x] `<Label>` — text or control label helper (`Label`, required indicator, text style subset)
- [x] `<Screen>` — full-parent screen surface (`Control` / `PanelContainer`, content wrapper)
- [x] `<ScreenStack>` — route-name screen stack container (named slots, `v-model`, back stack helpers)
- [x] `<Pressable>` — focusable interactive wrapper (`PanelContainer`, hover/focus/press/long-press state)
- [x] `<SafeAreaView>` — safe-area layout helper (`@vue-godot/device/insets`, margin padding, fallback insets)
- [x] `<KeyboardAvoidingView>` — virtual keyboard layout helper (`@vue-godot/device/insets`, padding/position/height behavior, fallback height)
- [x] `<CameraView>` — camera preview and snapshot helpers (`CameraServer` feed selection plus `CameraTexture`)
- [x] `<Span>` — text display with `fontSize`, `fontFamily`, `fontWeight`, `color`, `textAlign`, `textTransform`, `overflowWrap`
- [x] `<Switch>` — binary toggle (`CheckButton`, `v-model`, `label`, `disabled`)
- [x] `<Button>` — click handler with `@click`, `disabled`
- [x] `<Input>` — text, password, checkbox, radio, range inputs with `v-model`
- [x] `<Textarea>` — multiline text (`TextEdit`, `v-model`, `placeholder`, `rows`/`cols`)
- [x] `<Select>` / `<Option>` — dropdown (`OptionButton`, `v-model`, `<Option>` children)
- [x] `<Canvas>` — 2D drawing surface (`Control`, `width`/`height`, template ref for draw commands; `getContext('2d')` deferred)
- [x] `<Video>` — video playback (`VideoStreamPlayer`, `src`, `autoplay`, `loop`, `muted`, `volume`, `@ended`)
- [x] `<Audio>` — audio playback (`AudioStreamPlayer`, `src`, `autoplay`, `loop`, `muted`, `volume`, `@ended`)
- [x] Microphone capture UI is a non-goal for the current beta; use adapter-backed `navigator.mediaDevices.getUserMedia({ audio: true })` instead.
- [x] `<Svg>` — SVG display (`TextureRect`, `src`, `scale` for rasterisation quality)
- [x] `<A>` — link/anchor (`LinkButton`, `href`, `@click`)
- [x] Theme override application (gap, padding)
- [x] Theme override application (colors via `backgroundColor` and text `color`, bold text via `FontVariation`)
- [x] Registered/local font family loading with fallback fonts
- [x] Percent width/height mapping to Control anchors
- [x] Mount-time `autoFocus` / `autofocus` on focusable controls
- [x] Explicit focus traversal NodePath props on focusable controls
- [x] Opt-in minimum touch target sizing on focusable controls
- [x] Theme override application (margin wrappers plus `StyleBoxFlat` border and corner radius props)
- [x] Texture-backed background images via `backgroundImage: url(...)`
- [x] CSS declaration-string and array style input normalization
- [x] Basic transform mapping (`translate`, `scale`, `rotate`)
- [x] Tween-backed transitions and registered keyframe animations for opacity, transform, width, and height
- [x] Size flag mapping (flex, align-self)
- [x] Div renderer integration tests (nested fragment/array slot layouts)
- [x] `<style>` block support is a non-goal for the current beta; use inline style objects until a CSS-to-Godot mapping exists.

## Demo Apps

- `apps/html-demo` — integration demo exercising every `@vue-godot/html` component and `@vue-godot/browser` API. Lives in the monorepo root `apps/` directory.
