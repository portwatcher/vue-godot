# Screens In The 3D World

A user interface on a mesh: the terminal on a wall, the picture of a television,
the display of a machine. The player clicks, scrolls, drags and types on it as
in a window.

| You write | Use | From |
| --- | --- | --- |
| Vue components as Godot nodes | [`<Screen3D>`](#with-vue-components) | `@vue-godot/html` |
| A web page with HTML and CSS | [`new PageScreen3D()`](#with-a-web-page) | `@vue-godot/dom/godot` |
| Godot controls, or a scene of your own | [`new Screen3D()`](#with-godot-controls) | `@vue-godot/browser/screen-3d` |

## With Vue components

```vue
<script setup lang="ts">
import { Vector3 } from 'godot'
import { ref } from 'vue'

const typing = ref(false)
const place = new Vector3(0, 1.5, -2)
</script>

<template>
  <Screen3D
    :resolution="[1280, 720]"
    :width="1.6"
    :position="place"
    @keyboard="typing = $event"
  >
    <Button @click="start">Start</Button>
    <Input v-model="name"></Input>
  </Screen3D>
</template>
```

It is a `MeshInstance3D`, so its parent has to be a node of a 3D scene. Attributes that are not
props, such as `position`, `rotation` or `layers`, go to that node. For the surface of a model that
is there already, give the model as `target`:

```vue
<Screen3D :target="television" :surface="1" :resolution="[1920, 1080]">…</Screen3D>
```

Media queries ask for the `resolution` of the screen. `<SafeAreaView>` and `<KeyboardAvoidingView>`
add nothing in it: no notch and no keyboard of the phone covers a part of it.

## With a web page

`@vue-godot/dom` with the engine of `@vue-godot/css`: the page is written as for a browser, and one
control paints all of it.

```ts
import { PageScreen3D } from '@vue-godot/dom/godot'
import { createWindowApp } from '@vue-godot/dom/vue'
import loadStyles from './television.css?table' // with `vueGodotCss()` of @vue-godot/css/vite

const television = new PageScreen3D({
  resolution: [1280, 720],
  width: 1.6,
  prepare(host) {
    host.addFont('Inter', fontBytes)
    loadStyles(host)
  },
})
const app = createWindowApp(television.document, Television) // like `createApp`
app.mount(television.document.body)
room.add_child(television.node)
// …
app.unmount()
television.dispose()
```

Each screen has a document of its own, as [several windows](./dom.md#several-windows) do: `vw`, `vh`,
media queries and `useWindow().innerWidth` mean this screen, and the global names mean the first
window. `<Teleport :to="television.document.body">` in a component of that window works too. All options
of `Screen3D` are there, and `dark`, `reducedMotion` and `hover` for the media queries of the page.

The page takes the keys while a text field has the focus, and with a list or a dialog open. It
needs version 0.0.14 or later of the `vuegodot_css` add-on.

## With Godot controls

```ts
import { Screen3D } from '@vue-godot/browser/screen-3d'

const screen = new Screen3D({ resolution: [1280, 720], width: 1.6 })
screen.viewport.add_child(myInterface)
room.add_child(screen.node)
// …
screen.dispose()
```

## Pointers

- The mouse, touches, the wheel, the right button and drags work, also with several fingers. A drag
  that starts on a screen stays with it until the button goes up, also next to the screen.
- An event first belongs to the interface of the game in front of the world, then to the nearest
  screen in its way, then to the game (`_unhandled_input()`). A plain move goes to the screen and to
  the game. Nothing goes through a control with `MOUSE_FILTER_STOP` to a screen behind it, also not
  the wheel, which Godot sends on to the game.
- With a captured mouse (`Input.MOUSE_MODE_CAPTURED`) the middle of the view points, as in a
  first-person game.
- For everything else, such as the controller of a headset, there is `ScreenPointer3D`:

  ```ts
  import { ScreenPointer3D } from '@vue-godot/browser/screen-3d'

  const laser = new ScreenPointer3D()
  // In each frame:
  laser.aim(origin, direction)
  // With the trigger; false when it does not meet a screen:
  if (!laser.press()) shoot()
  laser.release()
  laser.wheel(1)
  ```

- A body of the physics in front of a screen keeps the pointer away. **A mesh without a collision
  shape does not.** Bodies above and below the screen in the tree never count, nor do those in
  `occlusionIgnore` or less than `occlusionMargin` in front of it.

## Keys

- After a press on a text field the keys are for the screen, and the game does not get them, also not
  in `_input()`. A press somewhere else or Escape gives them back. While a list or a dialog is open,
  Escape closes that first.
- Two cannot be kept from the game: function keys that the content does not use, and an `_input()` of a
  node that comes after all screens in the tree as an internal node
  (`INTERNAL_MODE_BACK` of the same window).
- `@keyboard` (`onKeyboard`) tells it. Use it where the game asks for `Input.is_action_pressed()` in
  each frame: no event can hide a key from that.

  ```ts
  if (!typing.value && Input.is_action_pressed('forward')) walk()
  ```

- `keyboard="focus"` gives the screen the keys as soon as anything in it has the focus, for example
  for a form that is used with Tab.
- The window with the candidates of an input method stands next to the caret on the mesh and follows
  the camera.
- On a phone the keyboard opens with a press on a text field and closes with a press beside it. Enter
  closes it for an `<Input>`, because the `LineEdit` of Godot does that. **On a web page Enter leaves it
  open**, in a window too, as in a browser: call `blur()` on the field, for example when its form gets
  `submit`.

Fingers, the keyboard and a Pinyin input method were checked by hand on a phone with Android 11, with Vue
components and with a web page. An iPhone was not tried, and the engine for web pages has no library for iOS.

## Lists, menus and dialogs

Everything that opens stays in the picture of its screen: lists, menus, tooltips and dialogs. A dialog
keeps the rest of its screen away, and not the game.

A list or a menu closes by Escape, and by a press anywhere else: on its own screen, on another one, on
the interface of the game or in the world. It also closes when the window loses the keyboard.

## The picture

- The colors are those of a window: no light, shadow or fog changes them. With `lit` the lights of
  the room do. The tone mapping of an `Environment` applies to a screen as to everything else.
- A small or far screen is averaged over the pixels that it covers, so thin lines do not flicker.
  For sharp text near the camera, raise `pixelRatio`.
- `transparent` shows the room through the empty places, and a press there is not for the screen.
- Your own `mesh` shows the picture by its UV, for example on a curved screen. Meshes with a skeleton
  are not supported: the pointer would meet the pose of the file.

## When it is drawn

A picture is drawn only after a change of its content, and only while a camera sees the screen. When it
comes back into view, its first frame shows the latest content. With the low processor mode of Godot
(`application/run/low_processor_mode`) a still screen does not even make Godot draw a frame.

These changes need nothing from you:

| In the content | It is drawn |
| --- | --- |
| Controls: text, place, size, theme, a new or a hidden node | once for each change |
| Props and CSS transitions of the Vue components, also `modulate` and `opacity` | in each frame of the change |
| An `AnimationPlayer` or an `AnimationTree` in the content, whatever it changes | while it plays |
| `VideoStreamPlayer`, `AnimatedTexture`, 2D particles | while they run |
| A shader of a node whose code has `TIME` or an `#include` | in each frame |
| A `SubViewportContainer` whose viewport draws in each frame, a `ViewportTexture`, a `CameraTexture` | in each frame |
| 2D nodes, a `CanvasLayer`, a `Camera2D`: place, turn, size and color | in each frame of the change |
| `TileMapLayer`, `Light2D`, `CanvasModulate`, `Parallax2D`, 2D meshes, more than 200 2D nodes | in each frame |

A web page needs nothing either: its engine tells about each change, also in an animation of the CSS and
with each picture of a `<video>`. The nodes of a `<godot-view>` count as in the table.

What is hidden counts for nothing. Godot does not tell the rest. Call `redraw()` after such a change, or
set `update="always"` while it goes on:

- `modulate`, `self_modulate`, `z_index` or `material` of a control that a script or a `Tween` of your own changes,
- a new parameter of a shader, also a global one,
- a moving texture in a theme, a style box or your own `_draw()`,
- a viewport in the content that draws only once, such as another 3D screen.

In the low processor mode Godot does not go on with an `AnimatedTexture` by itself, in a window or on a
screen.

What is not drawn still runs: `requestAnimationFrame()`, timers and CSS animations of a screen that no
camera sees go on. Stop long animations yourself when the player is far away.

## At the end

`dispose()` frees all that the screen made, and a model gets its material back. `<Screen3D>` does it when
it is unmounted, also in a hot update. A screen that is freed with its scene needs no `dispose()`.

The same goes for `PageScreen3D`. Its document leaves the engine then, but an app that is still mounted goes
on without a picture, with its timers. Unmount it when the scene ends, for example in `_exit_tree()`.

## What it costs

The time of a whole frame in milliseconds, with screens of 1280 × 720 pixels next to each other. *Moving*
means that Vue changes a text and the width of a bar on every screen in every frame; the rest of the page, 10
rows with two texts, two buttons and a field, stays. The number in front is the median frame of the middle run,
those in brackets are the median frames of the fastest and the slowest of 5 runs.

| Screens | | Forward+ | Mobile | Compatibility |
| --- | --- | --- | --- | --- |
| 0 | | 0.33 (0.30–0.36) | 0.18 (0.17–0.18) | 0.34 (0.34–0.38) |
| 1 still | `<Screen3D>` | 0.38 (0.34–0.39) | 0.18 (0.18–0.20) | 0.38 (0.38–0.40) |
| | `PageScreen3D` | 0.38 (0.34–0.39) | 0.18 (0.15–0.20) | 0.38 (0.38–0.40) |
| 4 still | `<Screen3D>` | 0.42 (0.41–0.43) | 0.25 (0.24–0.26) | 0.49 (0.48–0.50) |
| | `PageScreen3D` | 0.42 (0.41–0.42) | 0.24 (0.23–0.25) | 0.49 (0.48–0.50) |
| 9 still | `<Screen3D>` | 0.60 (0.60–0.60) | 0.39 (0.38–0.41) | 0.66 (0.65–0.67) |
| | `PageScreen3D` | 0.60 (0.60–0.60) | 0.39 (0.38–0.42) | 0.65 (0.65–0.67) |
| 1 moving | `<Screen3D>` | 0.58 (0.58–0.61) | 0.49 (0.47–0.50) | 0.81 (0.80–0.91) |
| | `PageScreen3D` | 0.46 (0.44–0.48) | 0.31 (0.29–0.32) | 0.47 (0.43–0.48) |
| 4 moving | `<Screen3D>` | 1.69 (1.66–1.86) | 1.70 (1.67–1.90) | 2.54 (2.45–3.04) |
| | `PageScreen3D` | 0.78 (0.77–0.78) | 0.59 (0.59–0.68) | 0.98 (0.96–0.99) |
| 9 moving | `<Screen3D>` | 3.66 (3.64–4.45) | 3.98 (3.61–4.04) | 5.44 (5.34–6.09) |
| | `PageScreen3D` | 1.31 (1.28–1.36) | 1.08 (1.03–1.21) | 2.08 (1.88–2.68) |
| 9 moving, out of view | `<Screen3D>` | 3.72 (3.30–3.81) | 3.42 (3.31–3.73) | 3.70 (3.54–4.02) |
| | `PageScreen3D` | 0.50 (0.49–0.56) | 0.48 (0.48–0.50) | 0.65 (0.64–0.71) |

The slowest single frame took 13.4 ms with 9 moving `<Screen3D>` and 4.1 ms with 9 moving `PageScreen3D`.
Measured on 2026-12-27 on an Apple M3 Pro with Godot 4.8, 300 frames for each case and run, the order of the
cases mixed, no window and no limit of the frame rate. Another program worked on the computer now and then. A
phone was not measured. `npm run bench --workspace=screen-3d-demo` repeats it.

- A still screen costs only its place in the picture of the room.
- With nodes most of the time is Vue and its components: 0.35 ms for each screen here. It stays when nobody
  looks. So put what changes often into a small component of its own: in the component with all of the rows, the
  same change took Vue 4.6 ms for each screen.

## Not supported

- A build of Godot without GDScript. Two small scripts of a screen come from GDScript, which is in all
  official export templates. With `module_gdscript_enabled=no` a screen throws an error that says so.
- Buttons and sticks of a gamepad do not reach a screen.
- All pointers on one screen share one mouse: two lasers can drag on two screens, but not on one.
- A 3D world inside of the picture: its viewport draws only 2D. Put it into a `SubViewport` of its own
  in the content.
