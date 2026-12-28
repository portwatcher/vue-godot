# Runtime Renderer Support

`@vue-godot/runtime-tscn` is a Vue custom renderer for Godot's scene tree. It
uses Vue's runtime-core package, but its host environment is Godot nodes, not a
browser DOM.

Use this document to decide whether a Vue feature is supported by the renderer
itself, partially supported through Godot-specific behavior, or unsupported
because it assumes browser elements.

It does not describe [`@vue-godot/dom`](./dom.md), the prototype that runs Vue's
own `@vue/runtime-dom` on a DOM subset and a native CSS engine. The two are
separate renderers, and what this document calls unsupported can exist there.

## Supported Vue Features

| Feature                                        | Support                     | Notes                                                                                                                                                                                                                                           |
| ---------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createApp(...).mount(node)` / `app.unmount()` | Supported                   | Mount into a Godot `Node`; unmount removes rendered children and calls `queue_free()` on host nodes.                                                                                                                                            |
| Vue SFCs compiled by Vite                      | Supported                   | Templates compile to runtime-core render functions. The app bundle keeps `godot` external for the standalone runtime.                                                                                                                           |
| Composition API and reactivity                 | Supported                   | `ref`, `computed`, `watch`, component state updates, and lifecycle hooks run through Vue. Godot objects stay raw in reactive state; see [Godot objects in Vue state](#godot-objects-in-vue-state).                                              |
| Components, props, slots, and fragments        | Supported                   | Vue owns the component tree. Rendered host children are inserted into the Godot node tree.                                                                                                                                                      |
| Keyed children and reordering                  | Supported                   | The renderer handles anchor insertion, same-parent moves, and append-to-end moves for keyed updates.                                                                                                                                            |
| Template refs                                  | Supported                   | Refs point to Godot node instances or Vue component instances, not DOM elements. A plain `ref()` works; native methods can be called on `ref.value`.                                                                                            |
| Godot node tags                                | Supported                   | Uppercase tags such as `<HBoxContainer>` and `<Label>` instantiate Godot classes through `ClassDB`, including node classes of other GDExtensions (for example `<AcmeCharacter>`). Unsupported classes warn and fall back to a generic `Node`. |
| Godot props                                    | Supported with Godot limits | Non-event props are written with `node.set(key, value)`. Rejected reads/writes warn with the prop name.                                                                                                                                         |
| Godot signals as Vue events                    | Supported with Godot limits | Vue event props such as `@pressed` / `onPressed` map to Godot snake_case signal names such as `pressed`; failed connects warn with the node, signal, and Vue prop.                                                                              |
| Text children                                  | Partial                     | Plain text creates or updates Godot nodes with a `text` property, usually `Label`. Nodes without `text` warn.                                                                                                                                   |
| `v-model` sugar                                | Partial                     | Works when the rendered Godot node or component exposes matching prop and signal names. Browser input semantics are not synthesized.                                                                                                            |

## Godot Objects In Vue State

Every godot-js-runtime wrapper (Godot objects, singletons, and Variant values such as
`Vector2`, `Array`, `Dictionary`, `Signal`) carries Vue's `markRaw` marker
(`__v_skip`) on its prototype. `ref()`, `reactive()`, `readonly()`, and
template refs therefore hold the Godot object itself, never a reactive Proxy,
and native calls work directly:

```vue
<script setup lang="ts">
import { HBoxContainer, Label } from 'godot'
import { onMounted, reactive, ref } from 'vue'

const box = ref<HBoxContainer | null>(null) // template ref, plain ref()
const state = reactive({ label: null as Label | null })

onMounted(() => {
  box.value?.add_theme_constant_override('separation', 12)
  state.label = new Label()
  state.label.text = 'raw Godot object'
})
</script>
```

A Godot object is not reactive: Vue does not track writes to its properties.
Keep the values that the template shows in Vue state (as in
`apps/template-ref`), and write them to Godot through props or method calls.
`shallowRef()` is no longer required for Godot objects.

## Partial Renderer Semantics

| Area              | Behavior                                                                                                                         | Limit                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prop removal      | The first non-null prop assignment caches the current value via `get()` when possible. Later removal restores that cached value. | Some Godot properties need type-specific reset behavior that the generic renderer cannot infer.                                                                        |
| Static content    | Plain text static content becomes a text node.                                                                                   | HTML-like static markup is inserted as a placeholder node and warns once.                                                                                              |
| Diagnostics       | Unsupported classes, rejected props, failed signals, unsupported text writes, `querySelector`, and `setScopeId` emit warnings.   | Warnings identify likely causes but do not guarantee every invalid Godot property or signal is detectable before Godot rejects it.                                     |
| Lifecycle cleanup | App code should call `app.unmount()` from `_exit_tree()` and before remounting during editor reload.                             | Unit coverage exercises editor-style reloads, scene-exit unmount, nested apps, and failed mount recovery; real editor reload smoke remains part of release validation. |

## Unsupported Browser And DOM Assumptions

Godot does not provide browser-native elements. This renderer intentionally does
not emulate a real DOM. For templates and code that need one, see
[`@vue-godot/dom`](./dom.md#dom-members) (prototype; macOS, Windows, Android and iOS).

| Assumption                                                          | Status                                             | What to use instead                                                                                                                                                                                                           |
| ------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `document`, `HTMLElement`, `Element`, and real DOM nodes            | Unsupported                                        | Use Godot node refs or `@vue-godot/html` components.                                                                                                                                                                          |
| Browser layout, CSSOM, computed styles, and full stylesheet cascade | Unsupported in runtime                             | Use Godot containers and explicit node props. `@vue-godot/html` provides a documented style subset through inline object/string/array inputs plus opt-in theme defaults and explicit CSS-like stylesheet registration.        |
| DOM event propagation, capture/bubble phases, and `Event` objects   | Unsupported in runtime                             | Use Godot signals through Vue event props.                                                                                                                                                                                    |
| `querySelector` / selector-based mounting or teleports              | Unsupported                                        | Mount to an explicit Godot node instance and pass node refs directly.                                                                                                                                                         |
| Scoped CSS host scope IDs                                           | Unsupported                                        | `setScopeId` warns; styling should map to Godot props or HTML package style helpers.                                                                                                                                          |
| `v-html` / parsed HTML strings                                      | Unsupported                                        | Compose Vue components directly. Static HTML-like strings become placeholders.                                                                                                                                                |
| Native browser form controls                                        | Unsupported in runtime                             | Use Godot controls directly or `@vue-godot/html` components such as `<Input></Input>`.                                                                                                                                        |
| CSS transitions and DOM transition hooks                            | DOM transition lifecycle is unsupported in runtime | Use Godot animation systems or explicit reactive prop updates. `@vue-godot/html` supports limited Tween-backed inline style transitions and registered keyframe animations for `opacity`, `transform`, `width`, and `height`. |
| Browser focus, accessibility tree, and ARIA semantics               | ARIA semantics are unsupported in runtime          | Godot focus APIs remain available for keyboard/controller navigation. Godot's `accessibility_*` properties can be set on Godot nodes directly.                                                                                |

## Template Compiler Requirements

Godot is not a browser, so Vue's compiler must not classify tags as native HTML
elements. The Vite config of every Vue app in this repo sets:

```ts
isNativeTag: () => false,
```

For apps using `@vue-godot/html`, HTML-like component names must still resolve as
Vue components instead of custom elements. See generated app templates and the
`@vue-godot/html` README for the exact `isCustomElement` setup.

### Naming Your Own Components

The generated `isCustomElement` treats every tag that starts with a capital
letter as a Godot class (`tag[0] === tag[0].toUpperCase()`), and Vue checks
`isCustomElement` before it looks for a component. So a template tag such as
`<SignInView>` is created with `ClassDB` even when `SignInView` is imported in
`<script setup>` or registered globally; Godot reports
`Cannot get class 'SignInView'` and the renderer falls back to an empty `Node`.

Write the application's own single-file components in kebab-case in templates;
they then resolve through Vue as usual, from `<script setup>` imports and
global registrations alike:

```vue
<script setup lang="ts">
import SignInView from './SignInView.vue'
</script>

<template>
  <VBoxContainer>
    <sign-in-view></sign-in-view>
  </VBoxContainer>
</template>
```

`<component :is="SignInView"></component>` works as well. PascalCase stays
reserved for Godot classes (`<VBoxContainer>`, classes of other GDExtensions)
and, in `@vue-godot/html` apps, for the HTML component names that
`isCustomElement` excludes.
