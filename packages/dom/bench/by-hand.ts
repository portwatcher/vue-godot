// A page in the main window and one in a small transparent window, with a tray icon, for checks with a real mouse and real keys.
// Everything that arrives goes into a log, one JSON object in a line. `scripts/by-hand.mjs` builds and starts it.
import './browser'
import { document } from '../src/install'
import { SurfaceHost } from '@vue-godot/css/host'
import { createHitRegion, type DesktopWindow, type DesktopInstallation, createTrayIcon, getMainDesktopWindow, installDesktop, isTraySupported, openDesktopWindow } from '@vue-godot/desktop'
import { pickFiles } from '@vue-godot/device/files'
import { Callable, Color, Control, DisplayServer, Engine, FileAccess, Image as Picture, ImageTexture, OS, Rect2, RenderingServer, Time, Vector2 } from 'godot'
import { createApp, defineComponent, h, onMounted, ref } from 'vue'
import { createFilePicker } from '../src/godot/index'
import { Document, type Element, type HTMLInputElement, type HTMLSelectElement, type WheelEvent } from '../src/index'
import { createWindowApp } from '../src/vue'
import { createHost, type SurfaceJob } from './hosts'

type Say = (event: string, data?: Record<string, unknown>) => void
interface Job extends SurfaceJob {
  /** The folder for the log and the pictures. */
  folder: string
  /** Look at both windows and quit. */
  check: boolean
}
/** In points. It fits on a screen of 1920 x 1080 pixels at 150 %. */
const MAIN = { width: 900, height: 560 }
/** The small window in points, and its card, which is the only part that takes the mouse. */
const SMALL = { width: 360, height: 300 }
const CARD = new Rect2(20, 20, 320, 260)

/** The texts that the user types here are for the check, so they go into the log. */
const textEvents = (say: Say, name: string): Record<string, (event: { target: unknown; data?: string | null }) => void> => ({
  onCompositionstart: () => say('composition starts', { field: name }),
  onCompositionend: ({ data }) => say('composition ends', { field: name, data }),
  onInput: ({ target }) => say('text', { field: name, value: (target as HTMLInputElement).value }),
  onFocus: () => say('field has the focus', { field: name }),
  onBlur: () => say('field lost the focus', { field: name }),
})
const choice = (say: Say, name: string) =>
  h('select', { class: 'select w-full', onChange: ({ target }: Event) => say('choice', { field: name, value: (target as unknown as HTMLSelectElement).value }) }, ['Red', 'Green', 'Blue'].map((text) => h('option', text)))

const mainPage = (say: Say, act: { show: () => void; hide: () => void; pictures: () => void }) => defineComponent(() => {
  const [files, presses, top, info] = [ref('No file yet'), ref(0), ref(0), ref('')]
  const readInfo = (): void => void (info.value = `${innerWidth} x ${innerHeight} at ${Math.round(devicePixelRatio * 100)} %`)
  onMounted(() => (readInfo(), addEventListener('resize', readInfo)))
  const pick = ({ target }: Event): void => {
    const found = [...(target as unknown as HTMLInputElement).files ?? []].map(({ name, size, type }) => ({ name, size, type }))
    files.value = found.map(({ name, size }) => `${name}, ${size} bytes`).join('; ') || 'No file'
    say('files', { files: found })
  }
  const button = (text: string, onClick: () => void) => h('button', { class: 'btn btn-sm', onClick }, text)
  return () => h('main', { class: 'flex h-screen gap-4 bg-base-100 p-4' }, [
    h('section', { class: 'flex w-1/2 flex-col gap-3' }, [
      h('h1', { class: 'text-lg font-bold' }, `Window ${info.value}`),
      h('input', { class: 'input w-full', placeholder: 'One line', ...textEvents(say, 'line') }),
      h('textarea', { class: 'textarea w-full', rows: 3, placeholder: 'Several lines', ...textEvents(say, 'lines') }),
      choice(say, 'main list'),
      h('input', { type: 'file', class: 'file-input w-full', accept: 'image/*', multiple: true, onChange: pick, onCancel: () => ((files.value = 'Cancelled'), say('files cancelled')) }),
      h('p', { class: 'text-sm' }, files.value),
      h('button', { class: 'btn btn-primary', title: 'A tooltip', onClick: () => say('press in the main window', { count: ++presses.value }) }, `Pressed ${presses.value}`),
      h('div', { class: 'flex flex-wrap gap-2' }, [button('Show small window', act.show), button('Hide small window', act.hide), button('Take pictures', act.pictures)]),
      h('a', { class: 'link', href: '#top' }, 'A link'),
    ]),
    h('section', { class: 'flex w-1/2 flex-col gap-2' }, [
      h('p', { class: 'text-sm' }, `Scrolled ${Math.round(top.value)}`),
      h('ul', {
        class: 'grow overflow-y-auto border border-base-300',
        onWheel: (event: unknown) => say('wheel', { deltaY: (event as WheelEvent).deltaY }),
        onScroll: ({ target }: Event) => (top.value = (target as unknown as Element).scrollTop),
        onScrollend: () => say('scroll ends', { top: top.value }),
      }, Array.from({ length: 200 }, (_, index) => h('li', { class: 'border-b border-base-300 px-4 py-3' }, `Row ${index + 1}`))),
    ]),
  ])
})

const smallPage = (say: Say, drag: () => void) => defineComponent(() => {
  const presses = ref(0)
  return () => h('div', { class: 'p-5' }, h('div', { class: 'flex flex-col gap-3 rounded-box bg-base-200 p-4 shadow', style: { height: `${CARD.size.y}px` } }, [
    h('h2', { class: 'cursor-move font-bold select-none', onPointerdown: drag }, 'Small window: drag me here'),
    h('input', { class: 'input w-full', placeholder: 'Type here', ...textEvents(say, 'small') }),
    choice(say, 'small list'),
    h('button', { class: 'btn btn-primary', onClick: () => say('press in the small window', { count: ++presses.value }) }, `Pressed ${presses.value}`),
  ]))
})

export default class ByHand extends Control {
  _ready(): void {
    this.run().catch((error: Error) => {
      console.error(`${error.message}\n${error.stack}`)
      this.get_tree().quit(1)
    })
  }

  private async run(): Promise<void> {
    const job = JSON.parse(FileAccess.get_file_as_string(String(OS.get_cmdline_user_args()[0]))) as Job
    const log = FileAccess.open(`${job.folder}/log.jsonl`, FileAccess.ModeFlags.WRITE)!
    const say: Say = (event, data) => {
      log.store_line(JSON.stringify({ ms: Time.get_ticks_msec(), event, ...data }))
      log.flush()
    }
    const desktop = installDesktop({ secureStorage: false, microphonePermission: false, microphoneCapture: false })
    document.platform = { pickFiles: createFilePicker(pickFiles, { maxBytes: 50_000_000 }) }

    const main = getMainDesktopWindow({ title: 'Check by hand', size: MAIN, position: 'center' })
    // The first window takes no child before it is ready.
    await new Promise((done) => setTimeout(done, 0))
    this.show(main, this, document, job, say)
    const second = new Document()
    const small = openDesktopWindow({ title: 'Small window', size: SMALL, position: 'bottom-right', margin: 40, transparent: true, borderless: true, alwaysOnTop: true, resizable: false, focus: 'on-demand', visible: !job.check || DisplayServer.get_name() !== 'headless' })
    const root = new Control()
    small.node.add_child(root)
    this.show(small, root, second, job, say)
    // The theme gives each page a background.
    second.documentElement.setAttribute('style', 'background: transparent')
    createHitRegion(small).add({ kind: 'rect', rect: CARD })

    const pictures = async (): Promise<void> => {
      await RenderingServer.frame_post_draw.as_promise()
      for (const [name, { node }] of [['main', main], ['small', small]] as const) node.get_texture()?.get_image()?.save_png(`${job.folder}/${name}.png`)
      say('pictures')
    }
    const act = { show: () => small.show(), hide: () => small.hide(), pictures: () => void pictures() }
    const page = createApp(mainPage(say, act))
    // The types of Vue name the elements of a browser.
    page.mount(document.body as unknown as Parameters<typeof page.mount>[0])
    createWindowApp(second, smallPage(say, () => small.startDrag())).mount(second.body)
    small.onVisibilityChange((visible) => say('small window', { visible }))
    if (isTraySupported()) this.addTray(main, small, say)

    this.tellSystem(desktop, say)
    await new Promise((done) => setTimeout(done, job.check ? 500 : 1500))
    if (DisplayServer.get_name() !== 'headless') await pictures()
    if (!job.check) return
    const width = (page: Document, selector: string): number => page.querySelector(selector)!.getBoundingClientRect().width
    const [line, card] = [width(document, 'input'), width(second, 'h2')]
    say('check', { passed: desktop.nativeVersion !== null && line > 100 && card > 100, line, card })
    this.get_tree().quit()
  }

  private show(window: DesktopWindow, parent: Control, page: Document, job: SurfaceJob, say: Say): void {
    const host = createHost(new SurfaceHost(), parent, job)
    const { node } = window
    const environment = () => {
      const pixelRatio = node.content_scale_factor
      return { width: Number(node.size.x) / pixelRatio, height: Number(node.size.y) / pixelRatio, pixelRatio, dark: false, reducedMotion: false, hover: true, safeArea: [0, 0, 0, 0] as const }
    }
    const { title } = node
    const fit = (): void => {
      const { width, height, pixelRatio } = environment()
      host.control.size = new Vector2(width, height)
      say('size', { window: title, width, height, scale: pixelRatio })
    }
    page.attach(host, environment())
    fit()
    node.size_changed.connect(new Callable(() => (page.setEnvironment(environment()), fit())))
    node.focus_entered.connect(new Callable(() => say('window has the keyboard', { window: title })))
    node.focus_exited.connect(new Callable(() => say('window lost the keyboard', { window: title })))
  }

  private addTray(main: DesktopWindow, small: DesktopWindow, say: Say): void {
    const icon = Picture.create_empty(32, 32, false, Picture.Format.FORMAT_RGBA8)!
    icon.fill(new Color(0.1, 0.7, 0.3, 1))
    const item = (label: string, act: () => void) => ({ label, onSelect: () => (say('tray', { label }), act()) })
    createTrayIcon({
      icon: ImageTexture.create_from_image(icon)!,
      tooltip: 'Check by hand',
      onClick: () => say('tray click'),
      menu: [
        item('Show small window', () => small.show()),
        item('Hide small window', () => small.hide()),
        item('Show main window', () => main.show()),
        item('Hide main window', () => main.hide()),
        { type: 'separator' },
        item('Quit', () => this.get_tree().quit()),
      ],
    })
  }

  private tellSystem(desktop: DesktopInstallation, say: Say): void {
    say('start', {
      system: `${OS.get_name()} ${OS.get_version()}`,
      godot: String(Engine.get_version_info().get('string')),
      desktopAddon: desktop.nativeVersion,
      renderer: `${RenderingServer.get_current_rendering_method()} ${RenderingServer.get_current_rendering_driver_name()}`,
      graphics: RenderingServer.get_video_adapter_name(),
      tray: isTraySupported(),
      screens: Array.from({ length: Number(DisplayServer.get_screen_count()) }, (_, index) => {
        const { x, y } = DisplayServer.screen_get_size(index)
        return { width: x, height: y, dpi: Number(DisplayServer.screen_get_dpi(index)), scale: Number(DisplayServer.screen_get_scale(index)) }
      }),
    })
  }
}
