// What a page needs in a window of a desktop computer, with a real mouse and real keys: lists beside their control.
import './browser'
import { document } from '../src/install'
import { SurfaceHost } from '@vue-godot/css/host'
import { Callable, Control, DisplayServer, Engine, FileAccess, OS, RenderingServer, Vector2, Vector2i } from 'godot'
import { createApp, h, reactive, vModelText, withDirectives } from 'vue'
import type { ClipboardEvent, HTMLDialogElement, HTMLElement, HTMLInputElement, HTMLSelectElement } from '../src/index'
import { createFilePicker } from '../src/godot'
import { runDesktopPage } from './desktop-page'
import { runEditingPage } from './editing-page'
import { createHost, type SurfaceJob } from './hosts'
import { middle, Mouse, NOTCH } from './mouse'

interface Check {
  name: string
  passed: boolean
  found: string
}
const [WIDTH, HEIGHT] = [412, 915]

/** Cut and Paste of the context menu in fields with `v-model` and `v-model.lazy`, and undo after them. */
async function checkMenuEdits(root: HTMLElement, mouse: Mouse, frames: (count: number) => Promise<void>, equal: (name: string, found: unknown, expected: unknown) => void): Promise<void> {
  // Nor does this one touch the clipboard of the computer.
  let board = ''
  Object.assign(globalThis.navigator.clipboard, { readText: async () => board, writeText: async (text: string) => void (board = text) })
  const item = (index: number): HTMLElement => [...document._bridge.overlays].at(-1)!.root.firstElementChild!.children[index] as HTMLElement
  // The engine makes the edit, so the user can take it back. `v-model` hears each step, and `v-model.lazy` when the focus leaves.
  const model = reactive({ now: 'one two', lazy: 'one two' })
  const keys = ['now', 'lazy'] as const
  const app = createApp(() => keys.map((key) => withDirectives(
    h('input', { class: 'input m-4 w-60', maxlength: 12, 'onUpdate:modelValue': (value: string) => (model[key] = value) }),
    [[vModelText, model[key], '', { lazy: key === 'lazy' }] as const],
  )))
  app.mount(root as unknown as Parameters<typeof app.mount>[0])
  await frames(3)
  const fields = root.querySelectorAll('input') as HTMLInputElement[]
  const edits: string[] = []
  const tellEdit = (event: { type: string }): void => void edits.push(`${event.type} ${(event as { inputType?: string }).inputType ?? ''}`.trim())
  for (const type of ['beforeinput', 'input', 'change']) root.addEventListener(type, tellEdit)
  const pick = async (index: number): Promise<void> => {
    await mouse.key('ContextMenu')
    await mouse.click(item(index))
  }
  const undo = (again = false): Promise<void> => mouse.key('z', { command: true, shift: again })
  const both = (type: string): string[] => [`beforeinput ${type}`, `input ${type}`]
  for (const [index, key] of keys.entries()) {
    const edited = fields[index]
    const state = (): unknown[] => [edited.value, edited.selectionStart, edited.selectionEnd, model[key], edits.splice(0)]
    const told = (value: string): string => (key === 'lazy' ? 'one two' : value)
    await mouse.click(edited)
    await pick(3)
    await pick(0)
    equal(`menu, ${key}: Cut`, [board, state()], ['one two', ['', 0, 0, told(''), both('deleteByCut')]])
    await undo()
    equal(`menu, ${key}: undo after Cut`, state(), ['one two', 0, 7, told('one two'), both('historyUndo')])
    await mouse.key('End')
    board = 'abc\ndefgh'
    await pick(2)
    equal(`menu, ${key}: Paste keeps to one line and to \`maxlength\``, state(), ['one twoabcde', 12, 12, told('one twoabcde'), both('insertFromPaste')])
    await undo()
    equal(`menu, ${key}: undo after Paste`, state(), ['one two', 7, 7, told('one two'), both('historyUndo')])
    await undo(true)
    equal(`menu, ${key}: redo after Paste`, state(), ['one twoabcde', 12, 12, told('one twoabcde'), both('historyRedo')])
    await undo()
    edits.length = 0
    edited.addEventListener('beforeinput', (event) => event.preventDefault(), { once: true })
    await pick(2)
    equal(`menu, ${key}: a prevented \`beforeinput\``, state(), ['one two', 7, 7, told('one two'), ['beforeinput insertFromPaste']])
    board = '!'
    await pick(2)
    edits.length = 0
    await mouse.click(fields[1 - index])
    equal(`menu, ${key}: the focus leaves`, state(), ['one two!', 8, 8, 'one two!', ['change']])
  }
  // The clipboard answers when the focus is somewhere else.
  const [first, last] = fields
  let answer = (): void => {}
  Object.assign(globalThis.navigator.clipboard, { readText: () => new Promise<string>((done) => (answer = () => done('?'))) })
  await mouse.click(last)
  await mouse.key('End')
  await pick(2)
  await mouse.click(first)
  edits.length = 0
  answer()
  await frames(3)
  equal('menu: a late clipboard brings the focus back', [document.activeElement === last, last.value, model.lazy, edits.splice(0)], [true, 'one two!?', 'one two!', both('insertFromPaste')])
  await undo()
  equal('menu: undo after a late Paste', [last.value, edits.splice(0)], ['one two!', both('historyUndo')])
  // An edit goes into the value that a listener of `beforeinput` wrote, from the menu as from the keyboard.
  Object.assign(globalThis.navigator.clipboard, { readText: async () => 'b' })
  await mouse.click(first)
  first.addEventListener('beforeinput', () => (first.value = 'a'), { once: true })
  await pick(2)
  const pasted = first.value
  first.addEventListener('beforeinput', () => (first.value = 'c'), { once: true })
  await mouse.key('d')
  equal('menu: a listener writes the value first', [pasted, first.value], ['ab', 'cd'])
  app.unmount()
}

/** Text of the page that is selected: the menu of the right button, the key that copies, and what a page makes of both. */
async function checkCopy(root: HTMLElement, mouse: Mouse, menu: () => HTMLElement | undefined, frames: (count: number) => Promise<void>, equal: (name: string, found: unknown, expected: unknown) => void): Promise<void> {
  let board = ''
  Object.assign(globalThis.navigator.clipboard, { writeText: async (text: string) => void (board = text) })
  root.innerHTML = '<p class="m-4">one <b>two</b></p><p class="m-4">three</p><nav class="m-4 select-none">bar</nav><canvas class="m-4 block h-10 w-40"></canvas>'
  await frames(3)
  const [first, second, bar, picture] = root.children as HTMLElement[]
  const selection = document.getSelection()
  const items = (): string[] => (menu()?.firstElementChild!.children ?? []).map((row) => row.textContent!)
  const told: string[] = []
  const tell = (event: { type: string; target: unknown }): void => void told.push(`${event.type} ${(event.target as HTMLElement).localName}`)
  root.addEventListener('copy', tell)
  const bold = first.querySelector('b') as HTMLElement
  const select = (): void => selection.setBaseAndExtent(second.firstChild, 5, bold.firstChild, 0)

  select()
  // Beside the letters the right button takes the selection away, as in Chrome.
  const letters = document.createRange()
  letters.selectNodeContents(second.firstChild)
  await mouse.click(letters, 'right')
  equal('page menu: only Copy, and the selection stays', [items(), String(selection)], [['Copy'], 'two\n\nthree'])
  await mouse.click(menu()!.firstElementChild!.firstElementChild as HTMLElement)
  equal('page menu: Copy', [board, told.splice(0), menu() === undefined, String(selection)], ['two\n\nthree', ['copy b'], true, 'two\n\nthree'])
  await mouse.click(bar, 'right')
  equal('page menu: none where nothing can be selected', [items(), String(selection)], [[], 'two\n\nthree'])
  await mouse.key('ContextMenu')
  const [box, line] = [menu()?.firstElementChild!.getBoundingClientRect(), selection.getRangeAt(0).getClientRects()[0]]
  equal('page menu: a key opens it below the text', [items(), box && [Math.round(box.x - line.left), Math.round(box.y - line.bottom)]], [['Copy'], [0, 0]])
  await mouse.key('Escape')
  await mouse.click(picture, 'right')
  equal('page menu: none on a picture, which takes the selection away', [items(), selection.isCollapsed], [[], true])

  // Always prevented: otherwise the engine writes to the clipboard of the computer.
  root.addEventListener('copy', (event) => {
    const { clipboardData } = event as ClipboardEvent
    clipboardData!.setData('text/plain', `${String(selection).length} letters`)
    event.preventDefault()
  })
  select()
  await mouse.key('c', { command: true })
  equal('copy by a key: the page writes something else', [board, told.splice(0)], ['10 letters', ['copy b']])
  selection.removeAllRanges()
  await mouse.key('c', { command: true })
  equal('copy by a key: not without a selection', [board, told.splice(0)], ['10 letters', []])
  root.replaceChildren()
}

export default class Desktop extends Control {
  private waiting: { frames: number; done: () => void }[] = []

  _ready(): void {
    this.run().catch((error: Error) => {
      console.error(`${error.message}\n${error.stack}`)
      this.get_tree().quit(1)
    })
  }
  _process(): void {
    const { waiting } = this
    this.waiting = waiting.filter((entry) => --entry.frames > 0)
    for (const { frames, done } of waiting) if (frames <= 0) done()
  }
  private readonly frames = (frames: number): Promise<void> => new Promise((done) => this.waiting.push({ frames, done }))
  /** What the page makes until `end`. */
  private async count(end: Promise<void>): Promise<Record<'timers' | 'frames' | 'promises', number>> {
    const made = { timers: 0, frames: 0, promises: 0 }
    const { setTimeout, requestAnimationFrame, Promise: Native } = globalThis
    globalThis.setTimeout = ((...values: Parameters<typeof setTimeout>) => (made.timers++, setTimeout(...values))) as typeof setTimeout
    globalThis.requestAnimationFrame = (callback) => (made.frames++, requestAnimationFrame(callback))
    globalThis.Promise = class<T> extends Native<T> {
      constructor(run: ConstructorParameters<typeof Native<T>>[0]) {
        super(run)
        made.promises++
      }
    }
    try {
      await end
    } finally {
      Object.assign(globalThis, { setTimeout, requestAnimationFrame, Promise: Native })
    }
    return made
  }

  private async run(): Promise<void> {
    // The checks wait for a number of frames. Without a display nothing else limits them.
    Engine.max_fps = 200
    const job = JSON.parse(FileAccess.get_file_as_string(String(OS.get_cmdline_user_args()[0]))) as SurfaceJob & { out: string; picture: string }
    const checks: Check[] = []
    const equal = (name: string, found: unknown, expected: unknown): void => {
      const [a, b] = [JSON.stringify(found), JSON.stringify(expected)]
      checks.push({ name, passed: a === b, found: a === b ? a : `${a}, expected ${b}` })
    }
    this.get_window()!.size = new Vector2i(WIDTH, HEIGHT)
    const host = createHost(new SurfaceHost(), this, job)
    host.control.size = new Vector2(WIDTH, HEIGHT)
    document.attach(host, { width: WIDTH, height: HEIGHT, pixelRatio: 1, dark: false, reducedMotion: false, hover: true, safeArea: [0, 0, 0, 0] })
    document.documentElement.setAttribute('data-theme', 'light')
    const mouse = new Mouse(this.get_viewport()!, this.frames)
    const page = document.createElement('main')
    document.body.append(page)
    const show = async (html: string): Promise<HTMLElement[]> => {
      page.innerHTML = html
      document.documentElement.scrollTop = 0
      await this.frames(3)
      return page.children as HTMLElement[]
    }
    /** The color of the drawn window. Empty without a display. */
    const color = (x: number, y: number): string => this.get_viewport()!.get_texture()?.get_image()?.get_pixel(x, y).to_html(false) ?? ''
    const save = (name: string): void => void this.get_viewport()!.get_texture()?.get_image()?.save_png(job.picture.replace('.png', `.${name}.png`))
    const draws = DisplayServer.get_name() !== 'headless'
    const overlay = (): HTMLElement | undefined => [...document._bridge.overlays].at(-1)?.root
    const round = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }): number[] => [x, y, width, height].map(Math.round)

    // ----------------------------------------------------- list of a select
    const options = Array.from({ length: 5 }, (_, index) => `<option value="${index}">Option ${index}</option>`).join('')
    const [, select, , far] = (await show(`<p class="p-4">Text above</p><select class="select mx-4 w-48">${options}</select><div class="h-[700px] bg-base-200"></div><select class="select mx-4 w-48">${options}</select><div class="h-[600px]"></div>`)) as HTMLSelectElement[]
    const marked = (): string => document._bridge.node(host.focused)?.textContent ?? ''
    const before = draws ? color(300, 500) : ''
    await mouse.click(select)
    const box = select.getBoundingClientRect()
    const list = overlay()!.getBoundingClientRect()
    equal('list: below its control, as wide', [Math.round(list.x - box.x), Math.round(list.y - box.bottom), list.width >= box.width, overlay()!.querySelectorAll('button').length], [0, 4, true, 5])
    equal('list: with the colors of the control', overlay()!.ownerDocument.defaultView.getComputedStyle(overlay()!).getPropertyValue('background-color'), document.defaultView.getComputedStyle(select).getPropertyValue('background-color'))
    if (draws) {
      await this.frames(2)
      save('list')
      equal('list: the page is not darker', color(300, 500), before)
    }
    await mouse.key('ArrowDown')
    await mouse.key('ArrowDown')
    equal('list: arrows move the mark, not the value', [marked(), select.value, document.documentElement.scrollTop], ['Option 2', '0', 0])
    await mouse.key('Enter')
    equal('list: Enter takes it', [select.value, overlay() === undefined, document.activeElement === select], ['2', true, true])
    await mouse.click(select)
    equal('list: opens at the value', marked(), 'Option 2')
    await mouse.over(overlay()!.querySelectorAll('button')[4] as HTMLElement)
    equal('list: the mouse moves the mark', [marked(), select.value], ['Option 4', '2'])
    await mouse.key('Escape')
    equal('list: Escape changes nothing', [select.value, overlay() === undefined, document.activeElement === select], ['2', true, true])
    const seen: string[] = []
    const listener = (event: { type: string; target: unknown }): void => void seen.push(`${event.type}:${(event.target as HTMLElement).localName}`)
    for (const type of ['mousedown', 'mouseup', 'click', 'blur', 'change'] as const) document.addEventListener(type, listener, true)
    await mouse.click(select)
    seen.length = 0
    await mouse.click([300, 700])
    equal('list: a press beside it only closes it', [seen, overlay() === undefined, document.activeElement === select], [[], true, true])
    await mouse.click(select)
    await mouse.click(select)
    equal('list: a second press at the control closes it', overlay() === undefined, true)
    await mouse.click(select)
    await mouse.click(overlay()!.querySelectorAll('button')[1] as HTMLElement)
    equal('list: a click takes an entry', [select.value, overlay() === undefined], ['1', true])
    await mouse.key('ArrowDown')
    await mouse.key('End')
    equal('closed: arrows and End change the value, the page stays', [select.value, document.documentElement.scrollTop], ['4', 0])
    await mouse.key('ArrowDown', { alt: true })
    equal('closed: Alt and an arrow open the list', overlay() !== undefined, true)
    await mouse.key('ArrowUp', { alt: true })
    equal('open: Alt and an arrow close it', [overlay() === undefined, select.value], [true, '4'])

    far.scrollIntoView({ block: 'end' })
    await this.frames(2)
    await mouse.click(far)
    const [low, above] = [far.getBoundingClientRect(), overlay()!.getBoundingClientRect()]
    equal('list: above its control at the edge of the window', [Math.round(low.y - above.bottom), above.y >= 8], [4, true])
    await mouse.key('Escape')

    const long = (await show(`<select class="select select-ghost m-4 mt-40 w-24">${Array.from({ length: 60 }, (_, index) => `<option${index === 40 ? ' selected' : ''}>Row ${index} with a long name that does not fit</option>`).join('')}</select>`))[0] as HTMLSelectElement
    await mouse.click(long)
    const [x, y, width, height] = round(overlay()!.getBoundingClientRect())
    const row = document._bridge.node(host.focused) as HTMLElement
    const mark = row.getBoundingClientRect()
    equal('list: a long one stays in the window', [x >= 8, x + width <= WIDTH - 8, y > long.getBoundingClientRect().bottom, y + height], [true, true, true, HEIGHT - 8])
    equal('list: and shows the value', [marked().slice(0, 6), mark.y >= y, mark.bottom <= y + height], ['Row 40', true, true])
    if (draws) save('long-list')
    await mouse.key('PageDown')
    const last = marked().slice(0, 6)
    await mouse.key('r')
    equal('list: Page Down, and a letter that starts again at the top', [last, marked().slice(0, 5)], ['Row 59', 'Row 0'])
    await mouse.key('Escape')

    // A window that takes the keyboard only on demand, as of `@vue-godot/desktop`, reads this of the control.
    const keys = (): boolean => host.control.get_meta('vue_godot_keyboard_input', false) === true
    const [press, choice, line] = await show('<button class="btn m-4">Go</button><select class="select m-4 w-40"><option>One</option><option>Two</option></select><input class="input m-4 w-60">')
    let changes = 0
    host.control.connect('vue_godot_keyboard_input_changed', new Callable(() => changes++))
    const after = async (element: HTMLElement): Promise<boolean> => {
      await mouse.click(element)
      return keys()
    }
    equal('keys: a button leaves them to the other app', [await after(press), changes], [false, 0])
    equal('keys: a list takes them', [await after(choice), overlay() !== undefined], [true, true])
    await mouse.key('Escape')
    equal('keys: Escape closes the list first', [overlay() === undefined, keys()], [true, true])
    await mouse.key('Escape')
    equal('keys: then it gives them back', keys(), false)
    await after(choice)
    await mouse.click(overlay()!.querySelectorAll('button')[1] as HTMLElement)
    equal('keys: a click takes an entry and gives them back', [(choice as HTMLSelectElement).value, keys()], ['Two', false])
    equal('keys: a field takes them', await after(line), true)
    await mouse.key('Tab', { shift: true })
    equal('keys: they stay on the way with Tab', [document.activeElement === choice, keys()], [true, true])
    equal('keys: a button after it', await after(press), false)

    const [input] = (await show('<input type="color" value="#ff0000" class="m-4">')) as HTMLInputElement[]
    await mouse.click(input)
    equal('palette: beside its field', round(overlay()!.getBoundingClientRect()).slice(0, 2), [Math.round(input.getBoundingClientRect().x), Math.round(input.getBoundingClientRect().bottom + 4)])
    await mouse.key('Escape')
    for (const type of ['mousedown', 'mouseup', 'click', 'blur', 'change'] as const) document.removeEventListener(type, listener, true)

    // ------------------------------------------ lists inside of a dialog
    // And inside of an entry that a press outside closes. This DOM has no `popover` attribute, so the check asks the engine for one.
    const inside = `<div class="h-[500px]"></div><select class="select w-48">${options}</select><input type="color" value="#ff0000" class="block"><div class="h-[900px]"></div>`
    const frame = 'position:fixed;inset:0;margin:auto;width:300px;height:260px;overflow-y:auto;padding:16px;background:#ffffff'
    for (const kind of ['dialog', 'popover'] as const) {
      const [holder] = await show(kind === 'dialog' ? `<dialog style="${frame}">${inside}</dialog>` : `<div style="${frame}">${inside}</div>`)
      const heard: string[] = []
      if (kind === 'dialog') {
        for (const type of ['cancel', 'close']) holder.addEventListener(type, () => heard.push(type))
        ;(holder as HTMLDialogElement).showModal()
      } else {
        holder._dismiss = (reason) => void heard.push(reason)
        document._bridge.layers.push(holder)
        host.showTopLayer(holder._id, 'auto')
      }
      const hear = (event: { type: string }): void => void heard.push(event.type)
      for (const type of ['mousedown', 'click'] as const) document.addEventListener(type, hear, true)
      const [choice, tint] = [holder.querySelector('select') as HTMLSelectElement, holder.querySelector('input') as HTMLInputElement]
      holder.scrollTop = 400
      await this.frames(3)
      const open = async (control: HTMLElement): Promise<HTMLElement[]> => {
        await mouse.click(control)
        heard.length = 0
        return [...overlay()!.querySelectorAll('button')] as HTMLElement[]
      }
      /** The distance to the left edge of the control, and to its nearer end. */
      const gap = (control: HTMLElement): number[] => {
        const [near, layer] = [control.getBoundingClientRect(), overlay()!.getBoundingClientRect()]
        return [layer.x - near.x, Math.max(layer.y - near.bottom, near.y - layer.bottom)].map(Math.round)
      }
      /** The layer of the control is gone, its holder is not, and the control has the focus. */
      const only = (control: HTMLElement): unknown[] => [overlay() === undefined, document._bridge.layers.length === 1 && document._bridge.layers[0] === holder, document.activeElement === control, heard.splice(0)]
      const ONLY = [true, true, true, []]
      const edges = holder.getBoundingClientRect()
      const shade = draws ? color(Math.round(edges.x + 40), Math.round(edges.bottom + 4)) : ''
      const [within, outside]: [number, number][] = [[edges.x + 150, edges.y + 20], [20, HEIGHT - 20]]

      for (const [control, title, count] of [[choice, 'list', 5], [tint, 'palette', 36]] as const) {
        const rows = await open(control)
        equal(`${kind}: ${title} beside its control, past the edge of the ${kind}`, [gap(control), rows.length, overlay()!.getBoundingClientRect().bottom > edges.bottom], [[0, 4], count, true])
        equal(`${kind}: ${title}, each button is on top`, rows.filter((row) => document._bridge.node(host.hitTest(...middle(row))) !== row).length, 0)
        if (draws) {
          await this.frames(2)
          save(`${kind}-${title}`)
          equal(`${kind}: ${title} is painted over it`, color(Math.round(edges.x + 40), Math.round(edges.bottom + 4)) !== shade, true)
        }
        await mouse.key('Escape')
        equal(`${kind}: ${title}, Escape closes only it`, only(control), ONLY)
        for (const [where, at] of [['in', within], ['outside of', outside]] as const) {
          await open(control)
          await mouse.click(at)
          equal(`${kind}: ${title}, a press ${where} the ${kind} closes only it`, only(control), ONLY)
        }
        await open(control)
        holder.scrollTop += 40
        await this.frames(3)
        equal(`${kind}: ${title} stays beside its control when a script scrolls`, gap(control), [0, 4])
        await mouse.move(...within)
        await mouse.wheel()
        await this.frames(20)
        equal(`${kind}: ${title}, and with the wheel`, [holder.scrollTop, gap(control)], [400 + NOTCH, [0, 4]])
        await mouse.key('Escape')
        await mouse.wheel(false)
        await this.frames(60)
        const scrolled = holder.scrollTop
        await open(control)
        equal(`${kind}: ${title} beside its control after the wheel`, [scrolled < 400 + NOTCH, gap(control)], [true, [0, 4]])
        await mouse.key('Escape')
        heard.length = 0
        holder.scrollTop = 400
        await this.frames(3)
      }
      const taken: string[] = []
      for (const index of [1, 2, 3, 4, 0]) {
        await mouse.click((await open(choice))[index])
        taken.push(choice.value)
      }
      equal(`${kind}: a click takes each entry`, [taken, only(choice)], [['1', '2', '3', '4', '0'], ONLY])
      await mouse.key('ArrowDown', { alt: true })
      await mouse.key('End')
      await mouse.key('Enter')
      equal(`${kind}: keys take an entry`, [choice.value, only(choice)], ['4', ONLY])
      const swatch = (await open(tint))[20]
      await mouse.click(swatch)
      equal(`${kind}: a click takes a color`, [tint.value === swatch.getAttribute('aria-label'), only(tint)], [true, ONLY])
      await open(tint)
      await mouse.click(overlay()!.querySelector('input') as HTMLElement)
      await mouse.key('Home')
      await mouse.key('End', { shift: true })
      for (const letter of '#00ff00') await mouse.key(letter)
      await mouse.key('Enter')
      equal(`${kind}: the field takes a color`, [tint.value, only(tint)], ['#00ff00', ONLY])
      await mouse.key('Escape')
      equal(`${kind}: without a layer above it, Escape is for the ${kind}`, heard.splice(0), kind === 'dialog' ? ['cancel', 'close'] : ['escape'])
      for (const type of ['mousedown', 'click'] as const) document.removeEventListener(type, hear, true)
      if (kind === 'popover') document._bridge.leaveTopLayer(holder)
    }

    // -------------------------------------------------------- context menu
    // A clipboard of the check: it must not touch the one of the computer.
    let board = ''
    Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { readText: async () => board, writeText: async (text: string) => void (board = text) } })
    const [field] = (await show('<input class="input m-4 w-60" value="first second"><textarea class="textarea m-4">long text</textarea>')) as HTMLInputElement[]
    const menu = (): HTMLElement => overlay()!.firstElementChild as HTMLElement
    const items = (): string => (overlay()?.firstElementChild!.children ?? []).map((row) => (row.hasAttribute('aria-disabled') ? `(${row.textContent})` : row.textContent)).join(' ')
    const item = (index: number): HTMLElement => menu().children[index] as HTMLElement
    const range = (): unknown[] => [field.value, field.selectionStart, field.selectionEnd]
    const left = (): [number, number] => {
      const { x, y, height } = field.getBoundingClientRect()
      return [x + 30, y + height / 2]
    }
    const told: string[] = []
    const tell = (event: { type: string }): void => void told.push(`${event.type} ${(event as { inputType?: string }).inputType ?? ''}`.trim())
    for (const type of ['input', 'change', 'blur', 'focus']) field.addEventListener(type, tell)
    await mouse.click(left(), 'right')
    equal('menu: a press in a field without a selection', [items(), document.activeElement === field, range()[1] === range()[2]], ['(Cut) (Copy) Paste Select all', true, true])
    const [menuX, menuY] = round(menu().getBoundingClientRect())
    equal('menu: at the mouse', [menuX, menuY], left().map(Math.round))
    await mouse.click(item(3))
    equal('menu: Select all', [range(), overlay() === undefined, document.activeElement === field], [['first second', 0, 12], true, true])
    await mouse.key('Home')
    for (let count = 0; count < 5; count++) await mouse.key('ArrowRight', { shift: true })
    await mouse.click(left(), 'right')
    equal('menu: a press in the selection keeps it', [items(), range()], ['Cut Copy Paste Select all', ['first second', 0, 5]])
    if (draws) save('menu')
    await mouse.over(item(1))
    await mouse.click(item(1))
    equal('menu: Copy', [board, range()], ['first', ['first second', 0, 5]])
    await mouse.click(left(), 'right')
    await mouse.key('ArrowDown')
    await mouse.key('Enter')
    equal('menu: Cut by the keyboard', [range(), told.splice(0)], [[' second', 0, 0], ['focus', 'input deleteByCut']])
    await mouse.key('End')
    await mouse.key('ContextMenu')
    await mouse.key('p')
    await mouse.click(item(2))
    equal('menu: Paste', [range(), told.splice(0)], [[' secondfirst', 12, 12], ['input insertFromPaste']])
    await mouse.key('x')
    equal('menu: typing goes on', [range(), told.splice(0)], [[' secondfirstx', 13, 13], ['input insertText']])
    await mouse.click(left(), 'right')
    await mouse.click(item(3))
    await mouse.click(left(), 'right')
    await mouse.click(item(2))
    const [other] = page.querySelectorAll('textarea')
    await mouse.click(other)
    equal('menu: `change` after Paste, when the focus leaves', [field.value, told.splice(0)], ['first', ['input insertFromPaste', 'change', 'blur']])
    const [holder] = await show('<div></div>')
    await checkMenuEdits(holder, mouse, this.frames, equal)
    await checkCopy(holder, mouse, overlay, this.frames, equal)
    Object.assign(globalThis.navigator.clipboard, { readText: async () => board })
    page.replaceChildren(field, other)
    await this.frames(3)

    await mouse.click(field)
    await mouse.key('End')
    told.length = 0
    await mouse.click(left(), 'right')
    await mouse.click([300, 700])
    equal('menu: a press elsewhere only closes it', [overlay() === undefined, document.activeElement === field, told.splice(0)], [true, true, []])
    await mouse.click([WIDTH - 5, HEIGHT - 5], 'right')
    equal('menu: none on the page', overlay() === undefined, true)
    field.style.cssText = 'position:fixed;right:4px;bottom:4px;margin:0'
    await this.frames(2)
    await mouse.click(field, 'right')
    const menuBox = menu().getBoundingClientRect()
    equal('menu: stays in the window', [menuBox.right <= WIDTH - 8, menuBox.bottom <= HEIGHT - 8], [true, true])
    await mouse.key('Escape')
    equal('menu: Escape', [overlay() === undefined, document.activeElement === field], [true, true])

    // --------------------------------------------------------------- title
    const tips = (): string[] => [...document._bridge.overlays].map(({ root }) => root.textContent!)
    const rest = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
    const [named, edge] = await show(`<button class="btn m-4" title="Saves the text&#10;and closes the window"><b>Save</b></button><button disabled class="fixed right-2 bottom-2 p-2" title="${'Not now, because something is missing. '.repeat(4)}">Off</button>`)
    await mouse.over(named.firstElementChild as HTMLElement)
    const early = tips()
    await rest(700)
    const [tipX, tipY, , tipHeight] = round(overlay()!.getBoundingClientRect())
    const [atX, atY] = middle(named.firstElementChild as HTMLElement)
    equal('title: comes when the mouse rests, below it, in two lines', [early, tips(), Math.round(tipX - atX), Math.round(tipY - atY), tipHeight], [[], ['Saves the text\nand closes the window'], 0, 22, 44])
    if (draws) save('title')
    await mouse.click(named)
    await rest(700)
    equal('title: a press hides it', tips(), [])
    await mouse.over(edge)
    await rest(700)
    const corner = overlay()!.getBoundingClientRect()
    equal('title: of a disabled button, in the window', [tips().length, corner.right <= WIDTH - 8, corner.bottom < edge.getBoundingClientRect().bottom], [1, true, true])
    if (draws) save('title-corner')
    await mouse.move(300, 300)
    equal('title: gone with the mouse', tips(), [])

    // -------------------------------------------------------------- scroll
    // A long list that only has the rows in view. They must be there in the first picture after a script scrolls.
    const [view] = await show('<div style="height:400px;overflow:auto"><div style="height:100000px;position:relative"></div></div>')
    const fill = (): void => {
      const first = Math.floor(view.scrollTop / 50)
      view.firstElementChild!.innerHTML = Array.from({ length: 9 }, (_, row) => `<p style="position:absolute;top:${(first + row) * 50}px;width:400px;height:50px;background:#00ff00">${first + row}</p>`).join('')
    }
    fill()
    view.addEventListener('scroll', fill)
    const tree = this.get_tree()
    const pictures: unknown[] = []
    for (const top of [60_000, 20_000]) {
      await new Promise<void>((done) => setTimeout(done, 20))
      const now = Engine.get_process_frames()
      view.scrollTop = top
      await (draws ? RenderingServer.frame_post_draw : tree.process_frame).as_promise()
      pictures.push([Number(Engine.get_process_frames() - now) - (draws ? 0 : 1), view.querySelector('p')!.textContent, draws ? color(200, 200) : '00ff00'])
    }
    if (draws) save('jump')
    equal('scroll by a script: the first picture has the rows', pictures, [[0, '1200', '00ff00'], [0, '400', '00ff00']])

    // The scroll of the engine and one of a timer in the same frame: the second one must not wait for the next frame.
    // Each picture after the jump of the timer must have its rows. The start of the next frame shows what it had.
    const jumps: number[] = []
    let [jumped, empty] = [false, 0]
    const pictured = new Callable(() => {
      if (jumped && view.querySelector('p')!.textContent !== String(Math.floor(view.scrollTop / 50))) empty++
    })
    tree.process_frame.connect(pictured)
    for (const top of [70_000, 30_000, 80_000]) {
      view.addEventListener('scroll', () => {
        const now = Engine.get_process_frames()
        setTimeout(() => {
          view.scrollTop = top
          jumped = true
          jumps.push(Number(Engine.get_process_frames() - now))
        }, 0)
      }, { once: true })
      jumped = false
      await mouse.over(view)
      await mouse.wheel()
      await this.frames(3)
    }
    equal('scroll by a timer after the wheel: the first picture has the rows', [jumps, empty, Math.floor(view.scrollTop / 1000)], [[0, 0, 0], 0, 80])

    // What the DOM makes in each frame in which the engine scrolls. The listener of the page makes nothing.
    view.removeEventListener('scroll', fill)
    tree.process_frame.disconnect(pictured)
    let events = 0
    view.addEventListener('scroll', () => events++)
    view.scrollTo({ top: 0, behavior: 'smooth' })
    const made = await this.count(this.frames(40))
    equal('scroll by the engine: timers, frame callbacks and promises', [events > 10, made], [true, { timers: 0, frames: 0, promises: 0 }])

    // A scroll bar: the box gets the press and the release, and nothing in between.
    const onBar: string[] = []
    const types = ['pointerdown', 'mousedown', 'pointermove', 'mousemove', 'pointerup', 'mouseup', 'click']
    const note = (event: Event): void => void onBar.push(`${event.type} ${event.target === view}`)
    for (const type of types) document.addEventListener(type, note)
    const viewed = view.getBoundingClientRect()
    view.scrollTop = 1
    await mouse.move(viewed.right - 7, viewed.top + 12)
    onBar.length = 0
    await mouse.down()
    await mouse.move(viewed.right - 7, viewed.top + 112)
    const dragged = view.scrollTop
    await mouse.up()
    for (const type of types) document.removeEventListener(type, note)
    equal('scroll bar: a drag moves the content, and its events', [Math.round(dragged / 1000), onBar], [27, ['pointerdown true', 'mousedown true', 'pointerup true', 'mouseup true']])

    // `<KeepAlive>` takes a box away in the frame in which a script scrolled it. The engine sends no event for that any more.
    const heard: number[] = []
    view.addEventListener('scroll', () => heard.push(view.scrollTop))
    const scrolled = async (top: number): Promise<number[]> => {
      await this.frames(6)
      heard.length = 0
      view.scrollTop = top
      await Promise.resolve()
      return heard.slice()
    }
    const first = await scrolled(500)
    document.createElement('div').append(view)
    await this.frames(6)
    page.append(view)
    equal('scroll by a script: at once, also when the box was away', [first, await scrolled(900)], [[500], [900]])

    // -------------------------------------------------------- file field
    const store = (name: string, text: string): string => {
      const path = `user://${name}`
      const written = FileAccess.open(path, FileAccess.ModeFlags.WRITE)!
      written.store_string(text)
      written.close()
      return path
    }
    const asked: unknown[] = []
    const chosenFiles = [['a.txt', 'Grüße'], ['empty.txt', '']].map(([name, text]) => ({ name, type: 'text/plain', lastModified: 1000, path: store(`desktop-${name}`, text) }))
    document.platform = {
      pickFiles: createFilePicker(async (options) => {
        asked.push(options)
        return chosenFiles
      }, { maxBytes: 100 }),
    }
    const [chooser] = (await show('<input type="file" accept=".txt" multiple class="m-4">')) as HTMLInputElement[]
    const changed = new Promise<void>((done) => chooser.addEventListener('change', () => done()))
    await mouse.click(chooser)
    await changed
    const picked = chooser.files as File[]
    equal('file field: the picked files', [asked, await Promise.all(picked.map(async (entry) => [entry.name, entry.type, entry.size, entry.lastModified, await entry.text()]))], [
      [{ accept: '.txt', multiple: true, maxBytes: 100 }],
      [['a.txt', 'text/plain', 7, 1000, 'Grüße'], ['empty.txt', 'text/plain', 0, 1000, '']],
    ])
    document.platform = {}

    page.remove()
    const shared = document as unknown as Parameters<typeof runDesktopPage>[0]
    const found = { ...(await runDesktopPage(shared, mouse)), ...(await runEditingPage(shared, mouse)) }

    const file = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)!
    file.store_string(JSON.stringify({ checks, found }))
    file.close()
    this.get_tree().quit()
  }
}
