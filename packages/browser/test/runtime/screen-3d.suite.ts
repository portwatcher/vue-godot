import { Screen3D, ScreenPointer3D, type Screen3DOptions } from '@vue-godot/browser/screen-3d'
import {
  AcceptDialog,
  ArrayMesh,
  BoxShape3D,
  Button,
  CanvasLayer,
  Color,
  ColorRect,
  Control,
  DisplayServer,
  HSlider,
  Input,
  Key,
  LineEdit,
  Mesh,
  MeshInstance3D,
  Node3D,
  OptionButton,
  PackedFloat32Array,
  PackedInt32Array,
  PackedVector2Array,
  PackedVector3Array,
  Panel,
  Performance,
  QuadMesh,
  ScrollContainer,
  StandardMaterial3D,
  StaticBody3D,
  TextEdit,
  Vector2,
  Vector3,
  CollisionShape3D,
  Array as GodotArray,
  type Rect2i,
  type Vector2i,
} from 'godot'
import '@vue-godot/browser/register'
import { assert, drawFrame, equal, frames, gone, idsOf, inputListener, inputNode, near, Room, root } from './screen-3d-world'
import { createSuite, type RuntimeCase } from './suite-runner'

function place<Item extends Control>(control: Item, x: number, y: number, width: number, height: number): Item {
  control.position = new Vector2(x, y)
  control.size = new Vector2(width, height)
  return control
}

/** 800 × 400: a button at 100, 100 and a text field at 400, 100, both 200 × 60. */
function form(options: Screen3DOptions = {}) {
  const log: string[] = []
  const screen = new Screen3D({
    resolution: [800, 400],
    width: 1,
    onKeyboard: (active) => log.push(active ? 'keys' : 'no keys'),
    onPointerEnter: () => log.push('enter'),
    onPointerLeave: () => log.push('leave'),
    ...options,
  })
  const button = place(new Button(), 100, 100, 200, 60)
  const field = place(new LineEdit(), 400, 100, 200, 60)
  button.pressed.connect(() => void log.push('pressed'))
  screen.viewport.add_child(button)
  screen.viewport.add_child(field)
  return { screen, button, field, log, take: () => log.splice(0).join(' ') }
}

function body(size: Vector3): StaticBody3D {
  const shape = new BoxShape3D()
  shape.size = size
  const collision = new CollisionShape3D()
  collision.shape = shape
  const node = new StaticBody3D()
  node.add_child(collision)
  return node
}

/** A quarter of a tube, seen from inside: `x` follows the arc. */
function curvedMesh(radius: number, height: number, steps: number): ArrayMesh {
  const points: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  for (let step = 0; step <= steps; step++) {
    const angle = (step / steps - 0.5) * (Math.PI / 2)
    const [x, z] = [Math.sin(angle) * radius, radius - Math.cos(angle) * radius]
    points.push(x, height / 2, z, x, -height / 2, z)
    uvs.push(step / steps, 0, step / steps, 1)
    if (step < steps) {
      const at = step * 2
      indices.push(at, at + 2, at + 1, at + 2, at + 3, at + 1)
    }
  }
  const arrays = new GodotArray()
  arrays.resize(Mesh.ArrayType.ARRAY_MAX)
  arrays.set(Mesh.ArrayType.ARRAY_VERTEX, PackedVector3Array.fromTypedArray(new Float32Array(points)))
  arrays.set(Mesh.ArrayType.ARRAY_TEX_UV, PackedVector2Array.fromTypedArray(new Float32Array(uvs)))
  arrays.set(Mesh.ArrayType.ARRAY_INDEX, PackedInt32Array.fromTypedArray(new Int32Array(indices)))
  const mesh = new ArrayMesh()
  mesh.add_surface_from_arrays(Mesh.PrimitiveType.PRIMITIVE_TRIANGLES, arrays)
  return mesh
}

const inRoom =
  (run: (room: Room) => unknown): RuntimeCase[1] =>
  async () => {
    // The root is busy with its children until the first frame.
    await frames(1)
    const room = new Room()
    await frames(1)
    try {
      return await run(room)
    } finally {
      await room.close()
    }
  }

const popupsIn = (screen: Screen3D): number => Number(screen.viewport.get_embedded_subwindows().size())

export default createSuite(() => [
  [
    'a click meets the button under it and does not reach the game',
    inRoom(async (room) => {
      const { screen, take } = form()
      room.add(screen)
      await frames(2)
      room.click(room.spot(screen, 200, 130))
      equal(take(), 'enter pressed', 'on the button')
      equal(room.gameSaw(), 'move', 'the game')
      room.click(room.spot(screen, 200, 300))
      equal(take(), '', 'next to the button')
      equal(room.gameSaw(), 'move', 'the game, next to the button')
    }),
  ],
  [
    'what does not meet a screen stays with the game',
    inRoom(async (room) => {
      const { screen, take } = form()
      room.add(screen, 5)
      await frames(2)
      room.click(new Vector2(300, 300))
      room.type(Key.KEY_W)
      equal(room.gameSaw(), 'move +button1 -button1 +W -W', 'the game')
      equal(take(), '', 'the screen')
    }),
  ],
  [
    'the pointer enters, hovers and leaves',
    inRoom(async (room) => {
      const { screen, button, take } = form()
      room.add(screen)
      await frames(2)
      room.move(room.spot(screen, 200, 130))
      equal(take(), 'enter', 'on the screen')
      assert(screen.isHovered && button.is_hovered(), 'the button is not hovered')
      room.move(room.spot(screen, 300, 300))
      assert(!button.is_hovered(), 'the button is still hovered')
      room.move(new Vector2(2, 2))
      equal(take(), 'leave', 'next to the screen')
      assert(!screen.isHovered, 'the screen is still hovered')
    }),
  ],
  [
    'a body in front of the screen keeps the pointer away',
    inRoom(async (room) => {
      const { screen, take } = form()
      room.add(screen)
      const wall = body(new Vector3(0.4, 0.4, 0.1))
      wall.position = new Vector3(-0.2, 0, 0.5)
      room.node.add_child(wall)
      await frames(4)
      const spot = room.spot(screen, 200, 130)
      room.click(spot)
      equal([take(), room.gameSaw()], ['', 'move +button1 -button1'], 'behind the body')
      room.click(room.spot(screen, 780, 130))
      equal(take(), 'enter', 'next to the body')
      screen.configure({ occlusionMask: 2 })
      room.click(spot)
      equal(take(), 'pressed', 'a body of another layer')
      screen.configure({ occlusionMask: undefined, occlusionIgnore: [wall] })
      room.click(spot)
      equal(take(), 'pressed', 'a body to ignore')
    }),
  ],
  [
    'the own body of a television is not in the way',
    inRoom(async (room) => {
      const { screen, take } = form()
      room.add(screen)
      const inside = body(new Vector3(2, 2, 0.4))
      screen.node.add_child(inside)
      await frames(4)
      room.click(room.spot(screen, 200, 130))
      equal(take(), 'enter pressed', 'a body below the screen')
      screen.node.remove_child(inside)
      inside.queue_free()
      const cover = body(new Vector3(2, 2, 0.06))
      room.node.add_child(cover)
      await frames(4)
      room.click(room.spot(screen, 200, 130))
      equal(take(), 'pressed', 'a body just in front of the screen')
    }),
  ],
  [
    'a drag goes on next to the screen until the release',
    inRoom(async (room) => {
      const { screen, take } = form()
      const slider = place(new HSlider(), 100, 200, 600, 40)
      screen.viewport.add_child(slider)
      room.add(screen, -0.5)
      await frames(2)
      room.move(room.spot(screen, 400, 220))
      room.button(room.spot(screen, 400, 220), true)
      near(slider.value, 50, 'the press', 2)
      take()
      room.gameSaw()
      const right = room.spot(screen, 799, 220)
      const far = new Vector2(right.x + 120, right.y)
      room.move(far)
      equal(slider.value, 100, 'right of the screen')
      room.move(new Vector2(far.x, 2))
      equal(slider.value, 100, 'right of the screen and above it')
      equal([room.gameSaw(), take()], ['', ''], 'during the drag')
      room.button(far, false)
      equal([room.gameSaw(), take()], ['', 'leave'], 'after the release')
      room.move(far)
      equal(room.gameSaw(), 'move', 'after the drag')
      equal(slider.value, 100, 'after the drag')
    }),
  ],
  [
    'the wheel scrolls',
    inRoom(async (room) => {
      const { screen } = form()
      const scroll = place(new ScrollContainer(), 0, 200, 800, 200)
      const list = new ColorRect()
      list.custom_minimum_size = new Vector2(700, 2000)
      scroll.add_child(list)
      screen.viewport.add_child(scroll)
      room.add(screen)
      await frames(3)
      const spot = room.spot(screen, 300, 300)
      for (let step = 0; step < 3; step++) {
        room.button(spot, true, 5)
        room.button(spot, false, 5)
      }
      await frames(1)
      assert(Number(scroll.scroll_vertical) > 0, 'the list did not move')
      equal(room.gameSaw(), '', 'the game')
    }),
  ],
  [
    'the wheel after a choice in a list is for what is under it',
    inRoom(async (room) => {
      const { screen } = form()
      const select = place(new OptionButton(), 0, 200, 200, 40)
      for (const name of ['one', 'two']) select.add_item(name)
      const scroll = place(new ScrollContainer(), 300, 200, 500, 200)
      const list = new ColorRect()
      list.custom_minimum_size = new Vector2(400, 2000)
      scroll.add_child(list)
      screen.viewport.add_child(select)
      screen.viewport.add_child(scroll)
      room.add(screen)
      await frames(3)
      room.click(room.spot(screen, 100, 220))
      await new Promise((resolve) => setTimeout(resolve, 400))
      const popup = select.get_popup()
      equal(popup.visible, true, 'the list')
      room.click(room.spot(screen, popup.position.x + 20, popup.position.y + popup.size.y * 0.75))
      await frames(2)
      equal([select.selected, popup.visible], [1, false], 'the choice')
      room.button(room.spot(screen, 500, 300), true, 5)
      room.button(room.spot(screen, 500, 300), false, 5)
      assert(Number(scroll.scroll_vertical) > 0, 'the first wheel did not scroll')
    }),
  ],
  [
    'the keys are for the screen while the user types in it',
    inRoom(async (room) => {
      const { screen, field, take } = form()
      room.add(screen)
      await frames(2)
      room.type(Key.KEY_W)
      equal(room.gameSaw(), '+W -W', 'before')
      room.click(room.spot(screen, 500, 130))
      equal(take(), 'enter keys', 'the press')
      room.gameSaw()
      room.type(Key.KEY_H)
      room.type(Key.KEY_I)
      equal([field.text, room.gameSaw()], ['hi', ''], 'typing')
      room.type(Key.KEY_F5)
      equal(room.gameSaw(), '+F5 -F5', 'a function key')
      room.key(Key.KEY_ESCAPE, true)
      equal([take(), screen.hasKeyboard], ['no keys', false], 'Escape')
      room.key(Key.KEY_ESCAPE, false)
      equal(room.gameSaw(), '', 'the release of Escape')
      room.type(Key.KEY_W)
      equal([field.text, room.gameSaw()], ['hi', '+W -W'], 'after Escape')
    }),
  ],
  [
    'a press somewhere else gives the keys back',
    inRoom(async (room) => {
      const { screen, field, take } = form()
      room.add(screen)
      const hud = place(new Button(), 0, 0, 40, 40)
      root().add_child(hud)
      await frames(2)
      const start = (): void => {
        room.click(room.spot(screen, 500, 130))
        assert(screen.hasKeyboard, 'the screen did not take the keys')
        take()
      }
      start()
      room.click(new Vector2(room.spot(screen, 0, 0).x - 60, 300))
      equal(take(), 'leave no keys', 'in the room')
      assert(!field.has_focus(), 'the field still has the focus')
      start()
      room.click(room.spot(screen, 200, 300))
      equal(take(), 'no keys', 'next to the field')
      start()
      room.click(room.spot(screen, 200, 130))
      equal(take(), 'no keys pressed', 'on a button')
      start()
      room.click(new Vector2(20, 20))
      await frames(2)
      equal(take(), 'leave no keys', 'on the interface of the game')
      start()
      hud.grab_focus()
      await frames(2)
      equal(take(), 'no keys', 'the game moved the focus')
      start()
      field.queue_free()
      await frames(3)
      equal(take(), 'no keys', 'the field is gone')
      hud.queue_free()
    }),
  ],
  [
    'a key that is down keeps its owner',
    inRoom(async (room) => {
      const { screen, field } = form()
      room.add(screen)
      await frames(2)
      room.key(Key.KEY_W, true)
      room.click(room.spot(screen, 500, 130))
      room.gameSaw()
      room.key(Key.KEY_W, true, { echo: true })
      room.key(Key.KEY_W, false)
      equal([field.text, room.gameSaw()], ['', '+W -W'], 'the player walked before')
      room.key(Key.KEY_A, true)
      screen.releaseKeyboard()
      room.key(Key.KEY_A, false)
      equal([field.text, room.gameSaw()], ['a', ''], 'the user typed before')
    }),
  ],
  [
    'Tab keeps the keys on the way from the field to a button',
    inRoom(async (room) => {
      const { screen, button, field, take } = form()
      room.add(screen)
      await frames(2)
      room.click(room.spot(screen, 500, 130))
      field.focus_next = field.get_path_to(button)
      room.type(Key.KEY_TAB)
      await frames(2)
      assert(button.has_focus(), 'the button has no focus')
      assert(screen.hasKeyboard, 'the keys are gone')
      take()
      room.type(Key.KEY_ENTER)
      equal(take(), 'pressed', 'Enter')
    }),
  ],
  [
    'keyboard "focus": also a button has the keys',
    inRoom(async (room) => {
      const { screen, take } = form({ keyboard: 'focus' })
      room.add(screen)
      await frames(2)
      room.click(room.spot(screen, 200, 130))
      equal(take(), 'enter keys pressed', 'the press')
      room.gameSaw()
      room.type(Key.KEY_SPACE)
      equal([take(), room.gameSaw()], ['pressed', ''], 'the space key')
    }),
  ],
  [
    'the screen has a key before the _input() of the game',
    inRoom(async (room) => {
      const { screen, field } = form()
      room.add(screen)
      // Godot asks the last node first. This one comes later than the screen.
      await frames(2)
      const { saw, node: game } = inputListener()
      room.type(Key.KEY_W)
      equal(saw(), '+W-W', 'before the typing')
      room.click(room.spot(screen, 500, 130))
      room.type(Key.KEY_W)
      room.type(Key.KEY_SPACE)
      equal([saw(), field.text], ['', 'w '], 'while the user types')
      room.type(Key.KEY_ESCAPE)
      equal(saw(), '', 'Escape')
      room.type(Key.KEY_W)
      equal(saw(), '+W-W', 'after Escape')
      game.free()
    }),
  ],
  [
    'a key that comes up unseen is not kept from the game later',
    inRoom(async (room) => {
      const { screen } = form()
      room.add(screen)
      await frames(2)
      const press = async (lose: () => void): Promise<void> => {
        room.click(room.spot(screen, 500, 130))
        room.key(Key.KEY_W, true)
        lose()
        await frames(2)
        room.click(new Vector2(3, 3))
        room.gameSaw()
        room.type(Key.KEY_W)
        equal(room.gameSaw(), '+W -W', 'the game')
      }
      // A Mac does not tell a release while the Command key is down.
      await press(() => {})
      await press(() => root().focus_exited.emit())
      root().focus_entered.emit()
    }),
  ],
  [
    'a list opens in its screen, and a press somewhere else closes it',
    inRoom(async (room) => {
      const { screen } = form()
      const other = form()
      const select = place(new OptionButton(), 100, 200, 200, 40)
      for (const name of ['one', 'two', 'three']) select.add_item(name)
      screen.viewport.add_child(select)
      room.add(screen, -0.55)
      room.add(other.screen, 0.55)
      await frames(2)
      const onSelect = room.spot(screen, 200, 220)
      const popup = select.get_popup()
      const open = async (when: string): Promise<void> => {
        // The window takes the focus back in the next frame, and that closes a list.
        await frames(2)
        room.click(onSelect)
        // Godot ignores the first moments, so that one click does not open and choose.
        await new Promise((resolve) => setTimeout(resolve, 400))
        assert(popup.visible && popupsIn(screen) === 1, `${when}: the list is not open in the screen`)
        assert(screen.hasKeyboard, `${when}: the list has no keys`)
      }
      await open('first')
      equal(Number(root().get_embedded_subwindows().size()), 0, 'windows outside')
      room.click(room.spot(screen, 140, popup.position.y + popup.size.y / 2))
      equal([select.get_item_text(select.selected), popup.visible], ['two', false], 'the choice')
      await frames(2)
      assert(!screen.hasKeyboard, 'the closed list keeps the keys')
      await open('after a choice')
      room.click(room.spot(screen, 700, 30))
      assert(!popup.visible, 'open after a press on the same screen')
      await open('after a press on the same screen')
      room.click(onSelect)
      assert(!popup.visible, 'open after a press on its button')
      await open('after a press on its button')
      room.click(room.spot(other.screen, 200, 300))
      assert(!popup.visible, 'open after a press on another screen')
      await open('after a press on another screen')
      room.click(new Vector2(3, 3))
      assert(!popup.visible, 'open after a press in the room')
      await open('after a press in the room')
      const hud = place(new Button(), 0, 0, 40, 20)
      let presses = 0
      hud.pressed.connect(() => void presses++)
      root().add_child(hud)
      await frames(1)
      room.click(new Vector2(20, 10))
      await frames(1)
      equal([popup.visible, presses], [false, 1], 'after a press on the interface of the game')
      hud.free()
      await open('after a press on the interface of the game')
      root().focus_exited.emit()
      await frames(1)
      equal([popup.visible, screen.hasKeyboard], [false, false], 'after the window lost the keyboard')
      root().focus_entered.emit()
      await open('after the window lost the keyboard')
      room.gameSaw()
      room.type(Key.KEY_ESCAPE)
      await frames(2)
      equal([popup.visible, room.gameSaw(), screen.hasKeyboard], [false, '', false], 'Escape')
      await open('after Escape')
      room.gameSaw()
      room.type(Key.KEY_DOWN)
      room.type(Key.KEY_ENTER)
      await frames(2)
      equal([select.get_item_text(select.selected), popup.visible], ['one', false], 'the arrow keys')
      equal([room.gameSaw(), screen.hasKeyboard], ['', false], 'the keys after the choice')
    }),
  ],
  [
    'the menu of a text field opens in its screen',
    inRoom(async (room) => {
      const { screen, field } = form()
      room.add(screen)
      await frames(2)
      room.click(room.spot(screen, 500, 130), 2)
      const menu = field.get_menu()
      equal([menu.visible, popupsIn(screen)], [true, 1], 'the menu')
      equal(Number(root().get_embedded_subwindows().size()), 0, 'windows outside')
      room.click(room.spot(screen, 100, 30))
      assert(!menu.visible, 'the menu is still open')
    }),
  ],
  [
    'a dialog blocks its screen and not the game',
    inRoom(async (room) => {
      const { screen, take } = form()
      const dialog = new AcceptDialog()
      dialog.dialog_text = 'Hello'
      let answers = 0
      dialog.confirmed.connect(() => void answers++)
      screen.viewport.add_child(dialog)
      room.add(screen)
      await frames(2)
      assert(dialog.exclusive, 'the dialog blocks nothing')
      dialog.visible = true
      await frames(2)
      equal([popupsIn(screen), Number(root().get_embedded_subwindows().size())], [1, 0], 'the window')
      const { position, size } = dialog
      near(position.x + size.x / 2, 400, 'the middle', 2)
      room.click(room.spot(screen, 110, 105))
      equal(take(), 'enter keys', 'a button behind the dialog')
      room.click(new Vector2(3, 3))
      room.type(Key.KEY_W)
      equal(room.gameSaw(), 'move move +button1 -button1 +W -W', 'the game')
      const ok = dialog.get_ok_button()
      const inside = ok.get_global_rect().get_center()
      room.click(room.spot(screen, position.x + inside.x, position.y + inside.y))
      await frames(2)
      equal([answers, dialog.visible], [1, false], 'the button of the dialog')
      take()
      room.click(room.spot(screen, 200, 130))
      equal(take(), 'pressed', 'after the dialog')
    }),
  ],
  [
    'a tooltip appears in its screen',
    inRoom(async (room) => {
      const { screen, button } = form()
      button.tooltip_text = 'What it does'
      room.add(screen)
      await frames(2)
      room.move(room.spot(screen, 200, 130))
      await new Promise((resolve) => setTimeout(resolve, 900))
      equal([popupsIn(screen), Number(root().get_embedded_subwindows().size())], [1, 0], 'the tooltip')
      assert(!screen.hasKeyboard, 'the tooltip has the keys')
      room.move(new Vector2(3, 3))
      await frames(2)
      equal(popupsIn(screen), 0, 'after the pointer has left')
    }),
  ],
  [
    'only the nearest of two screens gets the pointer, and each keeps its own text',
    inRoom(async (room) => {
      const front = form()
      const back = form()
      room.add(back.screen, 0, 0, -0.5)
      room.add(front.screen, 0, 0.4)
      await frames(2)
      const both = room.spot(front.screen, 200, 390)
      room.click(both)
      equal([front.take(), back.take()], ['enter', ''], 'where one covers the other')
      room.click(room.spot(front.screen, 500, 130))
      room.type(Key.KEY_A)
      equal([front.take(), back.take()], ['keys', ''], 'the front one')
      room.click(room.spot(back.screen, 500, 130))
      equal([front.take(), back.take()], ['leave no keys', 'enter keys'], 'the other one')
      room.type(Key.KEY_B)
      equal([front.field.text, back.field.text], ['a', 'b'], 'the texts')
    }),
  ],
  [
    'a curved mesh takes the pointer by its UV',
    inRoom(async (room) => {
      const mesh = curvedMesh(1, 0.8, 24)
      const { screen, take } = form({ mesh })
      const slider = place(new HSlider(), 100, 200, 600, 40)
      screen.viewport.add_child(slider)
      room.add(screen, 0, 0, -0.5)
      await frames(2)
      for (const [x, y] of [[110, 110], [290, 150], [200, 130]]) {
        room.click(room.spot(screen, x, y))
        assert(take().endsWith('pressed'), `no press at ${x}, ${y}`)
      }
      room.click(room.spot(screen, 310, 130))
      equal(take(), '', 'next to the button')
      const start = room.spot(screen, 250, 220)
      room.move(start)
      room.button(start, true)
      const value = slider.value
      room.move(room.spot(screen, 650, 220))
      assert(slider.value > value + 50, `the slider is at ${slider.value}`)
      room.move(new Vector2(room.spot(screen, 799, 220).x + 80, start.y))
      equal(slider.value, 100, 'next to the mesh')
      room.button(start, false)
    }),
  ],
  [
    'the surface of a model shows the picture and gets its own material back',
    inRoom(async (room) => {
      const model = new MeshInstance3D()
      model.mesh = curvedMesh(1, 0.8, 8)
      const before = new StandardMaterial3D()
      model.set_surface_override_material(0, before)
      room.node.add_child(model)
      const { screen, take } = form({ target: model })
      await frames(2)
      assert(screen.node === model || screen.node.get_instance_id() === model.get_instance_id(), 'another node')
      room.click(room.spot(screen, 200, 130))
      equal(take(), 'enter pressed', 'a click')
      const viewport = screen.viewport
      screen.dispose()
      assert(model.get_surface_override_material(0) === before, 'another material')
      await frames(2)
      assert(model.is_inside_tree(), 'the model is gone')
      assert(!isAlive(viewport), 'the viewport is still there')
    }),
  ],
  [
    'a captured mouse points with the middle of the view',
    inRoom(async (room) => {
      const { screen, button, take } = form()
      room.add(screen)
      await frames(2)
      // Without a display there is no mouse to capture.
      Object.defineProperty(Input, 'get_mouse_mode', {
        configurable: true,
        value: () => Input.MouseMode.MOUSE_MODE_CAPTURED,
      })
      try {
        equal(Number(Input.get_mouse_mode()), 2, 'the mode for this test')
        const target = screen.toWorld(200, 130)
        assert(target, 'no such place')
        room.camera.look_at(target)
        await frames(2)
        assert(button.is_hovered(), 'the button in the middle is not hovered')
        const corner = new Vector2(1, 1)
        room.click(corner)
        equal([take(), room.gameSaw()], ['enter pressed', 'move'], 'a press')
        const slider = place(new HSlider(), 100, 200, 600, 40)
        screen.viewport.add_child(slider)
        const look = async (x: number, y: number): Promise<void> => {
          const place = screen.toWorld(x, y)
          assert(place, 'no such place')
          room.camera.look_at(place)
          room.move(corner)
          await frames(2)
        }
        await look(250, 220)
        room.button(corner, true)
        const value = slider.value
        await look(650, 220)
        assert(slider.value > value + 50, `the slider is at ${slider.value}`)
        equal(room.gameSaw(), 'move move', 'the game turns the camera during the drag')
        room.button(corner, false)
        room.camera.look_at(new Vector3(0, 5, 0))
        await frames(2)
        equal(take(), 'leave', 'the camera looks away')
      } finally {
        Reflect.deleteProperty(Input, 'get_mouse_mode')
      }
    }),
  ],
  [
    'the hover follows a camera that moves under a still mouse',
    inRoom(async (room) => {
      const { screen, button } = form()
      room.add(screen)
      await frames(2)
      room.move(room.spot(screen, 500, 300))
      assert(!button.is_hovered(), 'hovered too early')
      const target = screen.toWorld(200, 130)
      const now = screen.toWorld(500, 300)
      assert(target && now, 'no such place')
      room.camera.position = new Vector3(target.x - now.x, target.y - now.y, 2)
      await frames(2)
      assert(button.is_hovered(), 'the button is not hovered')
    }),
  ],
  [
    'two fingers drag on two screens',
    inRoom(async (room) => {
      const screens = [-0.55, 0.55].map((x) => {
        const { screen } = form()
        const moves: string[] = []
        const pad = place(new Control(), 0, 200, 800, 200)
        pad.gui_input.connect((event) => {
          const { index, position } = event as { index?: unknown; position?: Vector2 }
          if (index !== undefined && position) moves.push(`${index}:${Math.round(position.x)}`)
        })
        screen.viewport.add_child(pad)
        room.add(screen, x)
        return { screen, moves }
      })
      const [left, right] = screens
      await frames(2)
      room.touch(0, room.spot(left.screen, 100, 300), true)
      room.touch(1, room.spot(right.screen, 200, 300), true)
      room.dragTouch(0, room.spot(left.screen, 150, 300))
      room.dragTouch(1, room.spot(right.screen, 300, 300))
      room.touch(0, room.spot(left.screen, 150, 300), false)
      room.dragTouch(1, room.spot(right.screen, 400, 300))
      room.touch(1, room.spot(right.screen, 400, 300), false)
      equal(left.moves.join(' '), '0:100 0:150 0:150', 'the left screen')
      equal(right.moves.join(' '), '1:200 1:300 1:400 1:400', 'the right screen')
      equal(room.gameSaw(), '', 'the game')
      room.touch(0, new Vector2(3, 3), true)
      room.touch(0, new Vector2(3, 3), false)
      equal(room.gameSaw(), '+touch0 -touch0', 'a finger in the room')
      const spot = room.spot(left.screen, 100, 300)
      const hud = place(new Button(), spot.x - 10, spot.y - 10, 20, 20)
      root().add_child(hud)
      room.touch(0, spot, true)
      room.touch(0, spot, false)
      hud.queue_free()
      equal(left.moves.length, 3, 'a finger on the interface of the game')
    }),
  ],
  [
    'the keyboard of a phone comes with the text field, and goes with it',
    inRoom(async (room) => {
      if (!DisplayServer.has_feature(DisplayServer.Feature.FEATURE_VIRTUAL_KEYBOARD)) return 'only on a phone'
      const { screen } = form()
      room.add(screen)
      await frames(2)
      const height = (): number => Number(DisplayServer.virtual_keyboard_get_height())
      const waitUntil = async (isThere: boolean): Promise<void> => {
        const end = Date.now() + 5000
        while (height() > 0 !== isThere) {
          // A new emulator shows a hint in front of the app first, until
          // adb shell settings put secure immersive_mode_confirmations confirmed
          assert(Date.now() < end, `the keyboard is ${height()} pixels high`)
          await frames(5)
        }
      }
      const tap = (at: Vector2): void => {
        room.touch(0, at, true)
        room.button(at, true)
        room.touch(0, at, false)
        room.button(at, false)
      }
      tap(room.spot(screen, 500, 130))
      assert(screen.hasKeyboard, 'the screen has no keys')
      await waitUntil(true)
      const shown = height()
      tap(new Vector2(3, 3))
      assert(!screen.hasKeyboard, 'the screen keeps the keys')
      await waitUntil(false)
      return `${shown} pixels high`
    }),
  ],
  [
    'rays of the game are pointers of their own',
    inRoom(async (room) => {
      const { screen, button, take } = form()
      const slider = place(new HSlider(), 100, 200, 600, 40)
      screen.viewport.add_child(slider)
      const other = form()
      room.add(screen, -0.6)
      room.add(other.screen, 0.6)
      await frames(2)
      const from = new Vector3(0.3, 0.5, 1)
      const rays = [new ScreenPointer3D(), new ScreenPointer3D()]
      const aim = (ray: ScreenPointer3D, at: Screen3D, x: number, y: number): boolean => {
        const place = at.toWorld(x, y)
        assert(place, 'no such place')
        return ray.aim(from, new Vector3(place.x - from.x, place.y - from.y, place.z - from.z))
      }
      equal(rays[0].aim(from, new Vector3(0, 1, 0)), false, 'into the air')
      equal([rays[0].press(), rays[0].release(), rays[0].hit], [false, false, null], 'a press into the air')
      assert(aim(rays[0], screen, 200, 130), 'the ray does not meet the screen')
      assert(button.is_hovered(), 'the button is not hovered')
      near(rays[0].hit?.position.x ?? 0, 200, 'the hit')
      equal([rays[0].press(), rays[0].release()], [true, true], 'a press')
      equal(take(), 'enter pressed', 'the button')
      aim(rays[0], screen, 400, 220)
      rays[0].press()
      aim(rays[1], other.screen, 200, 130)
      rays[1].press()
      aim(rays[0], screen, 650, 220)
      rays[1].release()
      assert(slider.value > 85, `the slider is at ${slider.value}`)
      equal(other.take(), 'enter pressed', 'the other ray')
      rays[0].release()
      rays[0].leave()
      equal(take(), 'leave', 'after leave()')
      for (const ray of rays) ray.dispose()
      equal(other.take(), 'leave', 'after dispose()')
    }),
  ],
  [
    'a press on an empty place of a transparent screen is for the game',
    inRoom(async (room) => {
      const { screen, take } = form({ transparent: true })
      room.add(screen)
      const behind = form()
      room.add(behind.screen, 0.3, -0.4, -0.5)
      await frames(2)
      room.click(room.spot(screen, 50, 300))
      equal([take(), room.gameSaw()], ['enter', 'move +button1 -button1'], 'an empty place')
      room.click(room.spot(screen, 200, 130))
      equal([take(), room.gameSaw()], ['pressed', 'move'], 'the button')
      behind.take()
      room.click(room.spot(behind.screen, 200, 130))
      equal(behind.take(), 'enter pressed', 'a button of the screen behind it')
    }),
  ],
  [
    'the interface of the game is in front of the screens',
    inRoom(async (room) => {
      const { screen, button, take } = form()
      room.add(screen)
      await frames(2)
      const spot = room.spot(screen, 200, 130)
      const hud = place(new Button(), spot.x - 20, spot.y - 5, 40, 10)
      let presses = 0
      hud.pressed.connect(() => void presses++)
      root().add_child(hud)
      room.move(room.spot(screen, 120, 110))
      assert(button.is_hovered(), 'the button is not hovered')
      room.click(spot)
      await frames(2)
      equal([presses, take()], [1, 'enter leave'], 'a press on the interface')
      assert(!button.is_hovered(), 'the button is still hovered')
      hud.queue_free()

      // The same for the wheel and for a finger, in front of a part that takes them.
      let events = 0
      const pad = place(new Control(), 0, 200, 800, 200)
      pad.gui_input.connect(() => void events++)
      screen.viewport.add_child(pad)
      const layer = new CanvasLayer()
      const at = room.spot(screen, 400, 300)
      const panel = place(new Panel(), at.x - 20, at.y - 20, 40, 40)
      layer.add_child(panel)
      root().add_child(layer)
      await frames(2)
      const act = (): void => {
        room.button(at, true, 4)
        room.button(at, false, 4)
        room.touch(0, at, true)
        room.touch(0, at, false)
      }
      act()
      equal(events, 0, 'events through the interface')
      layer.visible = false
      await frames(1)
      act()
      assert(events >= 4, `${events} events without the interface`)
      layer.queue_free()
    }),
  ],
  [
    'a screen that is hidden, not interactive or too far gets nothing',
    inRoom(async (room) => {
      const { screen, take } = form()
      room.add(screen)
      await frames(2)
      const spot = room.spot(screen, 200, 130)
      const isPressed = (): boolean => {
        room.click(spot)
        return take().includes('pressed')
      }
      assert(isPressed(), 'no press')
      screen.configure({ interactive: false })
      assert(!isPressed(), 'not interactive')
      screen.configure({ interactive: true, maxDistance: 1 })
      assert(!isPressed(), 'too far')
      screen.configure({ maxDistance: undefined })
      assert(isPressed(), 'near again')
      screen.node.visible = false
      assert(!isPressed(), 'hidden')
      screen.node.visible = true
      screen.node.rotation = new Vector3(0, Math.PI, 0)
      room.click(new Vector2(root().get_visible_rect().size.x / 2, spot.y))
      equal(take(), '', 'from behind')
      screen.configure({ doubleSided: true })
      room.click(room.spot(screen, 200, 130))
      equal(take(), 'enter pressed', 'from behind, with two sides')
    }),
  ],
  [
    'the picture is drawn after a change, and only while a camera sees it',
    inRoom(async (room) => {
      // `screen-3d-changes.ts` does this with a renderer.
      if (DisplayServer.get_name() !== 'headless') return 'only without a display'
      const { screen, button } = form()
      room.add(screen)
      await frames(3)
      const draws = async (change: () => void): Promise<number> => {
        change()
        await frames(2)
        const before = screen.drawCount
        drawFrame()
        drawFrame()
        return screen.drawCount - before
      }
      const color = new ColorRect()
      equal(await draws(() => {}), 1, 'the first time')
      equal(await draws(() => {}), 0, 'nothing changed')
      equal(await draws(() => (button.text = 'new')), 1, 'a text')
      equal(await draws(() => (button.position = new Vector2(120, 100))), 1, 'a place')
      equal(await draws(() => screen.viewport.add_child(color)), 1, 'a new node')
      equal(await draws(() => {}), 0, 'nothing changed after the new node')
      equal(await draws(() => (color.color = new Color(1, 0, 0, 1))), 1, 'a color of the new node')
      equal(await draws(() => color.queue_free()), 1, 'a node that is gone')
      equal(await draws(() => screen.redraw()), 1, 'redraw()')
      const { camera } = room
      camera.rotation = new Vector3(0, Math.PI, 0)
      equal(await draws(() => (button.text = 'unseen')), 0, 'behind the camera')
      equal(await draws(() => (camera.rotation = new Vector3(0, 0, 0))), 1, 'in view again')
      screen.node.visible = false
      equal(await draws(() => (button.text = 'hidden')), 0, 'hidden')
      equal(await draws(() => (screen.node.visible = true)), 1, 'visible again')
      equal(await draws(() => screen.configure({ update: 'always' })), 2, 'always')
      equal(await draws(() => (camera.rotation = new Vector3(0, Math.PI, 0))), 0, 'always, but not in view')
    }),
  ],
  [
    'a screen can leave and come back in the middle of a drag and of typing',
    inRoom(async (room) => {
      const { screen, field, take } = form()
      room.add(screen)
      await frames(2)
      const spot = room.spot(screen, 500, 130)
      room.move(spot)
      room.button(spot, true)
      equal(take(), 'enter keys', 'the press')
      room.node.remove_child(screen.node)
      equal(take(), 'leave no keys', 'without the screen')
      room.button(spot, false)
      room.type(Key.KEY_W)
      equal(room.gameSaw(), 'move -button1 +W -W', 'the game')
      room.node.add_child(screen.node)
      await frames(2)
      room.click(spot)
      room.type(Key.KEY_B)
      equal([take(), field.text], ['enter keys', 'b'], 'back again')
    }),
  ],
  [
    'a screen that is gone leaves nothing behind',
    async () => {
      const count = (): number[] =>
        [Performance.Monitor.OBJECT_NODE_COUNT, Performance.Monitor.OBJECT_ORPHAN_NODE_COUNT].map((monitor) =>
          Number(Performance.get_monitor(monitor)),
        )
      const ends: Record<string, (screen: Screen3D, parent: Node3D) => void> = {
        'dispose()': (screen) => screen.dispose(),
        'dispose() twice': (screen) => {
          screen.dispose()
          screen.dispose()
        },
        'dispose() out of the tree': (screen, parent) => {
          parent.remove_child(screen.node)
          screen.dispose()
          if (!screen.node.is_queued_for_deletion()) parent.add_child(screen.node)
        },
        // As in a change of the scene. The owner of the screen can hear of it later.
        'the scene, then dispose()': (screen, parent) => {
          parent.free()
          screen.dispose()
        },
        'the scene': (_screen, parent) => parent.free(),
      }
      /** A screen from its beginning to its end. Resolves to the numbers of its objects. */
      const live = async (name: string, model: MeshInstance3D | null, when: string) => {
        const room = new Room()
        const parent = new Node3D()
        room.node.add_child(parent)
        const own = new StandardMaterial3D()
        if (model) {
          const quad = new QuadMesh()
          quad.size = new Vector2(1, 0.5)
          model.mesh = quad
          model.set_surface_override_material(0, own)
          parent.add_child(model)
        }
        const { screen, field } = form(model ? { target: model } : {})
        if (!model) {
          // An error in the script would give `null`.
          const shelf = new Node3D()
          shelf.add_child(screen.node)
          // Not in the tree yet. An error in a script fails the whole suite.
          drawFrame()
          shelf.remove_child(screen.node)
          shelf.free()
          parent.add_child(screen.node)
        }
        await frames(2)
        const ids = idsOf({
          input: inputNode(),
          field,
          viewport: screen.viewport,
          painter: screen.viewport.get_child(0, true),
          texture: screen.texture,
          material: screen.node.get_surface_override_material(0),
          ...(model ? {} : { node: screen.node, mesh: screen.node.mesh }),
        })
        // It ends in the middle of a drag and of typing.
        const spot = room.spot(screen, 500, 130)
        room.button(spot, true)
        drawFrame()
        assert(screen.hasKeyboard, `${when}: the screen has no keys`)
        ends[name](screen, parent)
        await frames(2)
        drawFrame()
        room.button(spot, false)
        room.gameSaw()
        room.type(Key.KEY_W)
        equal(room.gameSaw(), '+W -W', `${when}: the keys`)
        if (model && name.startsWith('dispose()')) {
          const material = model.get_surface_override_material(0)
          assert(material.get_instance_id() === own.get_instance_id(), `${when}: the model has another material`)
        }
        await room.close()
        return ids
      }
      await frames(2)
      const before = count()
      for (const name of Object.keys(ends)) {
        for (const isModel of [false, true]) {
          const when = `${name}${isModel ? ', on a model' : ''}`
          await gone(await live(name, isModel ? new MeshInstance3D() : null, when), when)
        }
      }
      equal(count(), before, 'nodes of Godot')
    },
  ],
  [
    'a screen that is gone keeps nothing of the app',
    async () => {
      const live = async () => {
        const room = new Room()
        const mesh = new QuadMesh()
        const held = new StandardMaterial3D()
        const screen = new Screen3D({ mesh, onKeyboard: () => void held.albedo_color })
        room.add(screen)
        await frames(2)
        const ids = idsOf({ mesh, held })
        screen.dispose()
        await frames(2)
        await room.close()
        return ids
      }
      await gone(await live(), 'dispose()')
    },
  ],
  [
    'the caret of a text field has a place in the world',
    inRoom(async (room) => {
      const { screen, field } = form()
      room.add(screen)
      const area = place(new TextEdit(), 100, 200, 300, 150)
      screen.viewport.add_child(area)
      await frames(2)
      room.click(room.spot(screen, 500, 130))
      const empty = screen.focus.caret()
      assert(empty, 'no caret')
      for (const letter of 'HELLO') room.type(letter.charCodeAt(0))
      const full = screen.focus.caret()
      assert(full, 'no caret after typing')
      const font = field.get_theme_font('font')
      const width = font.get_string_size('hello', 0, -1, Number(field.get_theme_font_size('font_size'))).x
      near(full.position.x - empty.position.x, width, 'the way of the caret', 1.5)
      assert(empty.position.x >= 400 && empty.position.y > 100 && empty.position.y < 160, 'not in the field')
      room.click(room.spot(screen, 200, 300))
      room.type(Key.KEY_A)
      room.type(Key.KEY_ENTER)
      await frames(2)
      const second = screen.focus.caret()
      assert(second, 'no caret in the area')
      assert(second.position.x >= 100 && second.position.y > 215 && second.position.y < 300, `the area: ${second.position.y}`)
    }),
  ],
  [
    'the window of the input method follows the caret on the screen',
    inRoom(async (room) => {
      const places: Vector2i[] = []
      const rects: Rect2i[] = []
      // Without a display there is no input method.
      const restore = replaceMethods(DisplayServer, {
        has_feature: (feature: number) => feature === Number(DisplayServer.Feature.FEATURE_IME),
        window_set_ime_position: (place: Vector2i) => places.push(place),
        window_set_ime_rect: (rect: Rect2i) => rects.push(rect),
      })
      try {
        const { screen } = form()
        room.add(screen)
        screen.node.rotation = new Vector3(0, 0.4, 0)
        await frames(2)
        room.click(room.spot(screen, 500, 130))
        const check = (what: string): void => {
          const caret = screen.focus.caret()
          assert(caret, 'no caret')
          drawFrame()
          const below = room.spot(screen, caret.position.x, caret.position.y + caret.size.y)
          const last = places.at(-1)
          const rect = rects.at(-1)
          assert(last && rect, `${what}: no place`)
          near(last.x, below.x, `${what}: x`, 1)
          near(last.y, below.y, `${what}: y`, 1)
          assert(rect.position.y < last.y && rect.size.y > 0, `${what}: the caret is above it`)
        }
        check('after the click')
        const first = places.at(-1)
        for (const letter of 'HELLO') room.type(letter.charCodeAt(0))
        check('after a text')
        assert(first && Number(places.at(-1)?.x) > first.x, 'the text did not move it')
        room.camera.position = new Vector3(0.3, 0.2, 2.5)
        await frames(1)
        check('after the camera moved')
        room.type(Key.KEY_ESCAPE)
        const count = places.length
        drawFrame()
        equal(places.length, count, 'after Escape')
      } finally {
        restore()
      }
    }),
  ],
  [
    'the content has the size of the screen, with more pixels for a higher ratio',
    inRoom(async (room) => {
      const screen = room.add(new Screen3D({ resolution: [800, 400], pixelRatio: 2 }))
      await frames(1)
      const { size } = screen.viewport.get_visible_rect()
      equal([size.x, size.y], [800, 400], 'the space of the content')
      equal([screen.texture.get_width(), screen.texture.get_height()], [1600, 800], 'the picture')
      screen.configure({ resolution: [400, 400], pixelRatio: 1 })
      equal(screen.texture.get_width(), 400, 'a new size')
      const box = screen.node.get_aabb().size
      near(box.y, 1.6, 'the height of the mesh', 0.01)
      const mesh = new QuadMesh()
      mesh.size = new Vector2(3, 2)
      screen.configure({ mesh })
      near(screen.node.get_aabb().size.x, 3, 'a mesh of its own', 0.01)
      screen.configure({ mesh: undefined })
      near(screen.node.get_aabb().size.x, 1.6, 'flat again', 0.01)
    }),
  ],
])

/** Puts other methods in the place of those of a singleton of Godot, until the returned function runs. */
function replaceMethods(object: object, methods: Record<string, unknown>): () => void {
  for (const [name, value] of Object.entries(methods)) {
    Object.defineProperty(object, name, { configurable: true, value })
  }
  return () => {
    for (const name of Object.keys(methods)) Reflect.deleteProperty(object, name)
  }
}

function isAlive(object: GodotObject): boolean {
  try {
    return Boolean(object.get_instance_id()) && object.get_class() !== ''
  } catch {
    return false
  }
}
