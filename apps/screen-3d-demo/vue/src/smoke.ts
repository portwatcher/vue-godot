// A player who uses both screens, with the events that a real mouse and keyboard make: `npm run smoke`.
// PICTURES=<directory> keeps what the camera sees, when Godot draws.
import type { PageScreen3D } from '@vue-godot/dom/godot'
import { type Camera3D, Button, Control, DisplayServer, Key, LineEdit, type Node, OptionButton, OS, ScrollContainer, type SubViewport, Vector2, type Vector3 } from 'godot'
import { assert, equal, frames, Player, tree } from '../../../../packages/browser/test/runtime/screen-3d-world'
import { picture, save } from '../../../../packages/browser/test/runtime/screen-3d-camera'
import { below } from './nodes'
import { aiming, typing } from './player'
import { room } from './room'

interface TerminalScreen {
  viewport: SubViewport
  toWorld(x: number, y: number): Vector3 | null
}
/** What `App.vue` exposes. */
export interface View {
  camera: Camera3D
  terminal: TerminalScreen
  television(): PageScreen3D | null
}

type Kind<Item> = abstract new (...args: never[]) => Item
function find<Item extends Node>(node: Node, kind: Kind<Item>, wanted: (item: Item) => boolean = () => true): Item {
  for (const item of below(node)) if (item instanceof kind && wanted(item)) return item
  throw new Error(`no ${kind.name}`)
}

class Visitor extends Player {
  constructor(private readonly view: View) {
    super(view.camera)
  }
  private get page(): PageScreen3D {
    const page = this.view.television()
    assert(page, 'no television')
    return page
  }
  /** The middle of a control of the terminal. */
  over(control: Control): Vector2 {
    const { position, size } = control.get_global_rect()
    return this.spot(this.view.terminal, Number(position.x) + Number(size.x) / 2, Number(position.y) + Number(size.y) / 2)
  }
  /** The middle of an element of the television. */
  on(selector: string): Vector2 {
    const element = this.page.document.querySelector(selector)
    assert(element, `no ${selector}`)
    const { x, y, width, height } = element.getBoundingClientRect()
    return this.spot(this.page, x + width / 2, y + height / 2)
  }
  async press(at: Vector2): Promise<void> {
    this.click(at)
    await frames(3)
  }
  async write(text: string): Promise<void> {
    for (const letter of text) this.type(letter.toUpperCase().charCodeAt(0))
    await frames(3)
  }
  async scroll(at: Vector2): Promise<void> {
    this.move(at)
    for (let step = 0; step < 4; step++) {
      this.button(at, true, 5)
      this.button(at, false, 5)
      await frames(1)
    }
    // The page scrolls smoothly.
    await frames(30)
  }
}

async function useTerminal(visitor: Visitor, { terminal }: View): Promise<void> {
  const field = find(terminal.viewport, LineEdit)
  await visitor.press(visitor.over(field))
  equal(typing.value, true, 'terminal: the field has the keys')
  await visitor.write('ada')
  await visitor.press(visitor.over(find(terminal.viewport, Button, (button) => button.text.includes('Sign'))))
  equal([room.guests[0], typing.value], ['ada', false], 'terminal: the guest book')

  const list = find(terminal.viewport, ScrollContainer)
  await visitor.scroll(visitor.over(list))
  assert(list.scroll_vertical > 0, 'terminal: the list did not scroll')

  const select = find(terminal.viewport, OptionButton)
  await visitor.press(visitor.over(select))
  const popup = select.get_popup()
  equal([popup.visible, popup.get_viewport()?.get_instance_id() !== tree().root.get_instance_id()], [true, true], 'terminal: the open list')
  await keep('terminal-list')
  // The second of its four lines.
  const line = Number(popup.size.y) / Number(select.item_count)
  await visitor.press(visitor.spot(terminal, Number(popup.position.x) + 40, Number(popup.position.y) + line * 1.5))
  equal([room.light, popup.visible], ['cold', false], 'terminal: the light')
}

async function useTelevision(visitor: Visitor, page: PageScreen3D): Promise<void> {
  await visitor.press(visitor.on('.name'))
  equal(typing.value, true, 'television: the field has the keys')
  await visitor.write('grace')
  await visitor.press(visitor.on('.sign'))
  equal([room.guests[0], page.document.querySelector('li')?.textContent, typing.value], ['grace', 'grace', false], 'television: the guest book')

  await visitor.scroll(visitor.on('ul'))
  assert((page.document.querySelector('ul')?.scrollTop ?? 0) > 0, 'television: the list did not scroll')

  await visitor.press(visitor.on('select'))
  equal(page.document.canHandleBack, true, 'television: the open list')
  await keep('television-list')
  visitor.type(Key.KEY_DOWN)
  visitor.type(Key.KEY_ENTER)
  await frames(3)
  equal([room.light, page.document.canHandleBack], ['red', false], 'television: the light')

  await visitor.press(visitor.on('.about'))
  equal(page.document.querySelector('dialog')?.hasAttribute('open'), true, 'television: the dialog')
  await frames(20)
  await keep('television-dialog')
  await visitor.press(visitor.on('dialog button'))
  equal(page.document.querySelector('dialog')?.hasAttribute('open'), false, 'television: the dialog closes')
}

const draws = DisplayServer.get_name() !== 'headless'
async function keep(name: string): Promise<void> {
  if (draws && OS.get_environment('PICTURES')) save(await picture(3), name)
}

export async function runSmoke(view: View): Promise<void> {
  let failure: unknown = null
  try {
    await frames(5)
    const visitor = new Visitor(view)
    await keep('room')
    await useTerminal(visitor, view)
    const page = view.television()
    if (page) await useTelevision(visitor, page)
    // Not by the key: that would take the mouse of whoever sits at the computer.
    aiming.value = true
    await keep('first-person')
    console.log(`[vue-godot-smoke] television: ${page ? 'passed' : 'not there, the add-on of @vue-godot/css is missing'}`)
    console.log('[vue-godot-smoke] screen-3d-demo passed')
  } catch (error) {
    failure = error
    console.error('[vue-godot-smoke] FAILED', error instanceof Error ? `${error.message}\n${error.stack}` : error)
  }
  tree().quit(failure ? 1 : 0)
}
