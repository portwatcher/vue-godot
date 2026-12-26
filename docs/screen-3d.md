# Screens In The 3D World

A user interface on a mesh: the terminal on a wall, the picture of a television,
the display of a machine. The player clicks, scrolls, drags and types on it as
in a window.

| You write | Use | From |
| --- | --- | --- |
| Vue components as Godot nodes | [`<Screen3D>`](#with-vue-components) | `@vue-godot/html` |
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
  the game.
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

- After a press on a text field the keys are for the screen, and the game does not get them. A press
  somewhere else or Escape gives them back. While a list or a dialog is open, Escape closes that first.
- `@keyboard` (`onKeyboard`) tells it. Use it where the game asks for `Input.is_action_pressed()` in
  each frame: no event can hide a key from that.

  ```ts
  if (!typing.value && Input.is_action_pressed('forward')) walk()
  ```

- `keyboard="focus"` gives the screen the keys as soon as anything in it has the focus, for example
  for a form that is used with Tab. `keyboard="never"` gives it none.
- The window with the candidates of an input method stands next to the caret on the mesh and follows
  the camera.

## Lists, menus and dialogs

Everything that opens stays in the picture of its screen: lists, menus, tooltips and dialogs. A dialog
keeps the rest of its screen away, and not the game.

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
comes back into view, its first frame shows the latest content.

Godot does not tell some changes. Call `redraw()` after them, or set `update="always"` while they go on:

- an animated shader on a control,
- an `AnimationPlayer` or a `Tween` of your own that changes `modulate`.

Changes by the props and the CSS transitions of the Vue components, `VideoStreamPlayer` and
`AnimatedSprite2D` need nothing.

## Not supported

- Buttons and sticks of a gamepad do not reach a screen.
- All pointers on one screen share one mouse: two lasers can drag on two screens, but not on one.
- A 3D world inside of the picture: its viewport draws only 2D. Put it into a `SubViewport` of its own
  in the content.
