// Two Godot windows, each with a surface and a document of its own, one Vue and one store. Real input goes into each window.
import './browser'
import { document } from '../src/install'
import { SurfaceHost } from '@vue-godot/css/host'
import { ColorRect, Control, FileAccess, ImageTexture, Image as Picture, type InputEvent, InputEventKey, InputEventMouseButton, InputEventMouseMotion, Key, OS, Vector2, Vector2i, type Viewport, Window } from 'godot'
import { createApp, defineComponent, h, nextTick, onMounted, reactive, ref, Teleport, Transition, vModelText, withDirectives } from 'vue'
import { Document, type GodotViewElement, type HTMLDialogElement, type HTMLElement, type HTMLInputElement } from '../src/index'
import { createWindowApp, useWindow } from '../src/vue'
import { createHost, type SurfaceJob } from './hosts'

type Named = 'first' | 'second'
interface Check {
  name: string
  passed: boolean
  found: string
}
const SIZES: Record<Named, [number, number]> = { first: [412, 915], second: [700, 500] }

export default class Windows extends Control {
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

  private async run(): Promise<void> {
    const args = OS.get_cmdline_user_args()
    const job = JSON.parse(FileAccess.get_file_as_string(String(args[0]))) as SurfaceJob & { out: string }
    const checks: Check[] = []
    const equal = (name: string, found: unknown, expected: unknown): void => {
      const [a, b] = [JSON.stringify(found), JSON.stringify(expected)]
      checks.push({ name, passed: a === b, found: a === b ? a : `${a}, expected ${b}` })
    }

    // ------------------------------------------------------------ windows
    const window = new Window()
    window.size = new Vector2i(...SIZES.second)
    // Without a display Godot puts the window into the first one. There it must not cover the page.
    window.position = new Vector2i(2000, 0)
    this.add_child(window)
    const root = new Control()
    window.add_child(root)
    const viewports: Record<Named, Viewport> = { first: this.get_viewport()!, second: window }
    const pages: Record<Named, Document> = { first: document, second: new Document() }
    const hosts = {} as Record<Named, SurfaceHost>
    for (const name of ['first', 'second'] as const) {
      const [width, height] = SIZES[name]
      hosts[name] = createHost(new SurfaceHost(), name === 'first' ? this : root, job)
      hosts[name].control.size = new Vector2(width, height)
      pages[name].attach(hosts[name], { width, height, pixelRatio: 1, dark: name === 'second', reducedMotion: false, hover: true, safeArea: [0, 0, 0, 0] })
    }
    await this.frames(3)
    const empty = [pages.first._bridge.size, pages.second._bridge.size]

    // -------------------------------------------------------------- input
    const send = async (name: Named, ...events: InputEvent[]): Promise<void> => {
      for (const event of events) viewports[name].push_input(event, true)
      await this.frames(3)
    }
    const press = async (name: Named, element: HTMLElement): Promise<void> => {
      const box = element.getBoundingClientRect()
      const position = new Vector2(box.x + box.width / 2, box.y + box.height / 2)
      const move = new InputEventMouseMotion()
      move.position = position
      const buttons = [true, false].map((pressed) => {
        const event = new InputEventMouseButton()
        event.position = position
        event.button_index = 1
        event.button_mask = pressed ? 1 : 0
        event.pressed = pressed
        return event
      })
      await send(name, move, ...buttons)
    }
    const key = (name: Named, code: Key, unicode = 0): Promise<void> => send(name, ...[true, false].map((pressed) => {
      const event = new InputEventKey()
      event.keycode = event.physical_keycode = code
      event.unicode = pressed ? unicode : 0
      event.pressed = pressed
      return event
    }))

    // --------------------------------------------------------- components
    const store = reactive({ text: 'a', count: 0 })
    const log: string[] = []
    const Panel = defineComponent({
      props: { name: { type: String, required: true } },
      setup(props) {
        const view = useWindow()
        const width = ref(view.innerWidth)
        const wide = view.matchMedia('(min-width: 600px)')
        const dialog = ref<HTMLDialogElement | null>(null)
        onMounted(() => view.addEventListener('resize', () => (width.value = view.innerWidth)))
        return () => [
          h('section', { class: 'flex flex-col gap-3 p-4' }, [
            h('h1', { class: 'text-lg font-bold sm:text-2xl' }, `Window ${width.value} ${wide.matches ? 'wide' : 'narrow'}`),
            withDirectives(h('input', { class: 'input w-full', 'onUpdate:modelValue': (value: string) => (store.text = value) }), [[vModelText, store.text]]),
            h('p', store.text),
            h('button', { class: 'btn btn-primary', onClick: () => (log.push(props.name), store.count++) }, `Pressed ${store.count}`),
            h('button', { class: 'btn', onClick: () => dialog.value?.showModal() }, 'Open'),
          ]),
          h(Teleport, { to: 'body' }, h('dialog', { ref: dialog, class: 'modal', onClose: () => log.push(`${props.name} closed`) }, h('div', { class: 'modal-box' }, 'Dialog'))),
        ]
      },
    })
    const mounts = { first: document.createElement('main'), second: pages.second.createElement('main') }
    for (const name of ['first', 'second'] as const) pages[name].body.append(mounts[name])
    const apps = {
      first: createApp(Panel, { name: 'first' }),
      second: createWindowApp(pages.second, Panel, { name: 'second' }),
    }
    // The types of Vue name the elements of a browser.
    apps.first.mount(mounts.first as unknown as Parameters<typeof apps.first.mount>[0])
    apps.second.mount(mounts.second)
    await this.frames(3)
    const find = (name: Named, selector: string): HTMLElement => pages[name].querySelector(selector) as HTMLElement
    const heading = (name: Named): string => find(name, 'h1').textContent!

    equal('each component reads its own window', [heading('first'), heading('second')], ['Window 412 narrow', 'Window 700 wide'])
    equal('the elements have a size in their window', [find('first', 'input').offsetWidth, find('second', 'input').offsetWidth], [380, 668])
    const fontSize = (name: Named): string => pages[name].defaultView.getComputedStyle(find(name, 'h1')).getPropertyValue('font-size')
    equal('media queries of the CSS', [fontSize('first'), fontSize('second')], ['18px', '24px'])
    equal('getComputedStyle of the first window reads the element of the second one', getComputedStyle(find('second', 'h1') as never).fontSize, '24px')
    equal('Teleport to="body" stays in its window', [pages.first, pages.second].map((page) => page.querySelectorAll('body > dialog').length), [1, 1])
    equal('members of globalThis work on the second window', await new Promise((done) => {
      const view = pages.second.defaultView as unknown as typeof globalThis
      view.setTimeout(() => view.requestAnimationFrame(() => done([typeof view.location.href, view.document === (pages.second as unknown)])), 0)
    }), ['string', true])

    pages.second.cookie = 'theme=dark; Max-Age=60'
    document.cookie = 'visit=1'
    equal('a cookie of one window is there in the other', [document.cookie, pages.second.cookie], Array(2).fill('theme=dark; visit=1'))

    // -------------------------------------------------------- real input
    await press('second', find('second', '.btn-primary'))
    equal('a press in the second window', [log.splice(0), find('first', '.btn-primary').textContent, find('second', '.btn-primary').textContent], [['second'], 'Pressed 1', 'Pressed 1'])
    await press('first', find('first', '.btn-primary'))
    equal('a press in the first window', [log.splice(0), store.count], [['first'], 2])
    await press('second', find('second', 'input'))
    equal('each window has its own focus', [pages.second.activeElement.localName, pages.first.activeElement.localName], ['input', 'button'])
    await key('second', Key.KEY_END)
    await key('second', Key.KEY_B, 'b'.codePointAt(0))
    await nextTick()
    equal('typing in the second window', [store.text, (find('first', 'input') as HTMLInputElement).value, find('first', 'p').textContent], ['ab', 'ab', 'ab'])

    for (const name of ['first', 'second'] as const) await press(name, find(name, '.btn:not(.btn-primary)'))
    const open = (): boolean[] => [pages.first, pages.second].map((page) => (page.querySelector('dialog') as HTMLDialogElement).open)
    equal('a dialog in each window', open(), [true, true])
    await key('second', Key.KEY_ESCAPE)
    equal('Escape closes the dialog of its window', [open(), log.splice(0)], [[true, false], ['second closed']])
    equal('Back of the first window', [document.handleBack(), open()], [true, [false, false]])

    // --------------------------------- what other components need there
    const shown = ref(true)
    const steps: string[] = []
    const guarded: string[] = []
    const Extra = defineComponent({
      setup() {
        const element = ref<HTMLElement | null>(null)
        const stop = (event: { stopPropagation(): void }): void => (event.stopPropagation(), void guarded.push('stopped'))
        onMounted(() => element.value!.ownerDocument.defaultView.addEventListener('click', stop, { capture: true }))
        return () => h('div', { ref: element }, [
          h('select', { class: 'select w-full' }, ['a', 'b'].map((value) => h('option', { value }, value))),
          h(Transition, { name: 'fade', onAfterLeave: () => steps.push('left') }, () => (shown.value ? h('p', { class: 'extra' }, 'Text') : undefined)),
        ])
      },
    })
    const place = pages.second.createElement('div')
    pages.second.body.append(place)
    const extra = createWindowApp(pages.second, Extra)
    extra.config.globalProperties.$own = 1
    const instance = extra.mount(place) as unknown as { $own: number }
    await this.frames(3)
    equal('globalProperties before the mount', instance.$own, 1)
    const lists = (): number[] => [pages.first, pages.second].map((page) => page._bridge.overlays.size)
    log.length = 0
    await press('second', find('second', '.btn-primary'))
    await press('first', find('first', '.btn-primary'))
    equal('a guard on the window of an element stops only that window', [guarded.length, log.splice(0)], [1, ['first']])
    ;(find('second', 'select') as HTMLElement & { showPicker(): void }).showPicker()
    await this.frames(3)
    equal('the list of a select opens in its window', [lists(), pages.second.handleBack(), lists()], [[0, 1], true, [0, 0]])
    shown.value = false
    await this.frames(2)
    const leaving = pages.second.querySelector('.extra')?.className ?? 'gone'
    for (let count = 0; count < 200 && !steps.length; count++) await this.frames(1)
    equal('Transition waits for the engine of its window', [leaving, steps, pages.second.querySelector('.extra')], ['extra fade-leave-active fade-leave-to', ['left'], null])
    const seen: [string, number][] = []
    const shared = new IntersectionObserver((entries) => entries.forEach((entry) => seen.push([(entry.target as unknown as HTMLElement).localName, entry.rootBounds!.width])))
    shared.observe(find('first', 'h1') as never)
    shared.observe(place as never)
    await this.frames(4)
    equal('one IntersectionObserver for both windows', seen.sort(), [['div', SIZES.second[0]], ['h1', SIZES.first[0]]])
    shared.disconnect()
    extra.unmount()
    place.remove()

    // ------------------------------------------------------------ resize
    window.size = new Vector2i(500, 500)
    hosts.second.control.size = new Vector2(500, 500)
    pages.second.setEnvironment({ ...pages.second._window.environment, width: 500 })
    await this.frames(3)
    equal('resize reaches only the component of that window', [heading('first'), heading('second'), find('second', 'input').offsetWidth], ['Window 412 narrow', 'Window 500 narrow', 468])

    const [width, height] = SIZES.first
    hosts.second.control.size = new Vector2(width, height)
    pages.second.setEnvironment({ ...pages.second._window.environment, width, height })
    await this.frames(3)
    const boxes = (name: Named): number[][] => pages[name].querySelectorAll('main, main *').map((element) => {
      const box = element.getBoundingClientRect()
      return [box.x, box.y, box.width, box.height]
    })
    equal('the same component has the same boxes in windows of one size', boxes('second'), boxes('first'))

    // ------------------------------------------------- nodes that move
    const box = document.createElement('div')
    box.innerHTML = '<img class="w-20 h-10"><godot-view class="w-20 h-10 block"></godot-view><input class="input" value="kept">'
    const [picture, scene, field] = box.children as unknown as [HTMLElement & { src: string }, GodotViewElement, HTMLInputElement]
    const texture = ImageTexture.create_from_image(Picture.create(4, 2, false, 5)!)!
    pages.first.platform = pages.second.platform = { loadImage: async () => ({ width: 4, height: 2, texture, release() {} }) }
    picture.src = 'https://example.com/a.png'
    const control = new ColorRect()
    scene.control = control
    document.body.append(box)
    await this.frames(3)
    const surfaceOf = (): string => (Object.entries(hosts).find(([, host]) => host.control.is_ancestor_of(control))?.[0] ?? 'none')
    equal('a control in the first window', [surfaceOf(), control.size.x, control.size.y], ['first', 80, 40])
    await press('first', field)
    await key('first', Key.KEY_END)
    await key('first', Key.KEY_C, 'c'.codePointAt(0))
    let resized = 0
    const sizes = new ResizeObserver(() => resized++)
    sizes.observe(scene as never)
    await this.frames(3)
    resized = 0
    pages.second.body.append(box)
    await this.frames(3)
    equal('the control moved with its element', [surfaceOf(), control.size.x, control.size.y, scene.ownerDocument === pages.second], ['second', 80, 40, true])
    equal('so did the text and the picture', [field.value, picture.offsetWidth, (picture as unknown as { naturalWidth: number }).naturalWidth], ['keptc', 80, 4])
    equal('the first window has the focus on nothing', document.activeElement.localName, 'body')
    scene.style.width = '30px'
    await this.frames(3)
    equal('a ResizeObserver goes on', [resized, control.size.x], [1, 30])
    sizes.disconnect()
    scene.control = null
    box.remove()
    await this.frames(2)
    equal('the control is free again', control.get_parent() === null, true)
    control.free()

    // ------------------------------------------------- the window closes
    const pressed = store.count
    apps.second.unmount()
    pages.second.body.replaceChildren()
    await this.frames(2)
    equal('no id is left in the second engine', pages.second._bridge.size, empty[1])
    pages.second.detach()
    hosts.second.dispose()
    window.queue_free()
    await this.frames(3)
    await press('first', find('first', '.btn-primary'))
    equal('the first window goes on', [store.count - pressed, heading('first'), document.cookie], [1, 'Window 412 narrow', 'theme=dark; visit=1'])
    apps.first.unmount()
    document.body.replaceChildren()
    equal('no id is left in the first engine', pages.first._bridge.size, empty[0])

    const file = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)!
    file.store_string(JSON.stringify({ checks }))
    file.close()
    this.get_tree().quit()
  }
}
