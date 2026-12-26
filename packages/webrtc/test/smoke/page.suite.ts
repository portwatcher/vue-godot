/** `<video>` and `<audio>` of `@vue-godot/dom` with a stream of Chrome, on the surface of `@vue-godot/css`, also in two windows. */
import './session'
import { document } from '../../../dom/dist/install.js'
import { createStreamPlayer } from '../../../dom/dist/godot/index.js'
import { Document, type HTMLVideoElement } from '../../../dom/dist/index.js'
import { SurfaceHost } from '../../../css/dist/host.js'
import {
  Callable,
  Color,
  ColorRect,
  Control,
  Engine,
  FileAccess,
  OS,
  RenderingServer,
  Vector2,
  Vector2i,
  Window,
  type SceneTree,
  type Viewport,
} from 'godot'
import { check, equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { BUS, Ear, perFrame, pictures, reader, readMark, round } from './media'
import { chrome, createChosenSuite, delay, performance, until, withChrome, type Session } from './session'

const [WIDTH, HEIGHT] = [640, 480]
const { root } = Engine.get_main_loop() as SceneTree
const styles = new Uint8Array(FileAccess.get_file_as_bytes(OS.get_environment('VG_UA')).to_array_buffer())
const EVENTS = ['loadstart', 'resize', 'loadedmetadata', 'play', 'playing', 'pause', 'ended', 'emptied', 'error']

/** A document on a surface in a viewport, and what Godot draws there. */
class Page {
  readonly host = new SurfaceHost()
  /** How often the engine got a texture. */
  textures = 0
  /** The marks that were on the screen, without repeats. */
  marks: number[] = []
  frames = 0
  /** Where to look for the picture. */
  video: HTMLVideoElement | null = null
  private readonly draw = new Callable(() => this.look())

  constructor(
    readonly document: Document,
    private readonly viewport: Viewport,
    parent: Control,
  ) {
    this.host.loadTable(styles, 'user-agent')
    this.host.control.size = new Vector2(WIDTH, HEIGHT)
    parent.add_child(this.host.control)
    const { setTexture } = this.host
    this.host.setTexture = (...values) => {
      this.textures++
      setTexture.apply(this.host, values)
    }
    document.attach(this.host, { width: WIDTH, height: HEIGHT, pixelRatio: 1, dark: false, reducedMotion: false, hover: true, safeArea: [0, 0, 0, 0] })
    document.platform = { playStream: createStreamPlayer({ bus: BUS }) }
    RenderingServer.frame_post_draw.connect(this.draw)
  }

  private look(): void {
    this.frames++
    const mark = this.mark()
    if (mark !== null && mark !== this.marks.at(-1)) this.marks.push(mark)
  }
  /** What Chrome has written into the picture that is on the screen now. */
  mark(): number | null {
    const box = this.video?.getBoundingClientRect()
    const image = box?.width && this.viewport.get_texture()?.get_image()
    if (!box || !image) return null
    const pixel = reader(image)
    const [width, height] = [Number(image.get_width()), Number(image.get_height())]
    return readMark((x, y) => pixel((box.x + x * box.width) / width, (box.y + y * box.height) / height))
  }
  /** Waits for pictures that go on, and returns how long the first one took. */
  async see(video: HTMLVideoElement): Promise<number> {
    this.video = video
    this.marks = []
    const first = await until('a picture in the page', () => this.marks.length > 0)
    await until('more pictures in the page', () => this.marks.length > 20)
    return first
  }
  close(): void {
    RenderingServer.frame_post_draw.disconnect(this.draw)
    this.document.body.replaceChildren()
    this.document.detach()
    this.host.control.queue_free()
    this.host.dispose()
  }
}

/** Another Godot window. It is inside the first one, because the test shows nothing on the screen. */
class OtherWindow {
  readonly page: Page
  private readonly window = new Window()

  constructor() {
    this.window.size = new Vector2i(WIDTH, HEIGHT)
    this.window.position = new Vector2i(WIDTH + 100, 0)
    root.add_child(this.window)
    const control = new Control()
    this.window.add_child(control)
    this.page = new Page(new Document(), this.window, control)
  }
  close(): void {
    this.page.close()
    this.window.queue_free()
  }
}

function firstPage(): { page: Page; close: () => void } {
  const parent = new Control()
  root.add_child(parent)
  const back = new ColorRect()
  back.color = new Color(0.2, 0.2, 0.2)
  back.size = new Vector2(WIDTH, HEIGHT)
  parent.add_child(back)
  const page = new Page(document as Document, root, parent)
  return {
    page,
    close: () => {
      page.close()
      parent.queue_free()
    },
  }
}

/** A `<video>` with the stream of Chrome, as an app makes it. */
async function show(session: Session, page: Page): Promise<{ video: HTMLVideoElement; log: string[] }> {
  const video = page.document.createElement('video') as HTMLVideoElement
  const log: string[] = []
  for (const type of EVENTS) video.addEventListener(type, () => log.push(type))
  video.autoplay = true
  video.setAttribute('style', 'display: block; width: 320px')
  page.document.body.append(video)
  await chrome('sendMedia', ['video', 'audio'])
  await session.accept()
  video.srcObject = session.stream
  return { video, log }
}
const box = (video: HTMLVideoElement) => {
  const { width, height } = video.getBoundingClientRect()
  return [width, height]
}

const all: [string, () => Promise<unknown>][] = [
  [
    'a page shows the stream, also with another size in the middle',
    withChrome(async (session) => {
      const { page, close } = firstPage()
      const ear = new Ear()
      const idle = perFrame()
      try {
        const { video, log } = await show(session, page)
        equal([video.paused, video.videoWidth], [true, 0])
        const first = await page.see(video)
        equal([box(video), video.videoWidth, video.videoHeight, video.paused], [[320, 180], 1280, 720, false])
        equal(log.join(' '), 'loadstart resize loadedmetadata play playing')
        await until('the beeps', () => ear.times().length > 4)

        const start = performance.now()
        page.marks = []
        page.textures = 0
        await delay(3000)
        const rate = page.marks.length / ((performance.now() - start) / 1000)
        equal(page.textures, 0)
        log.length = 0
        await chrome('resize', 640, 480)
        const other = await until('the other size', () => video.videoWidth === 640)
        await page.see(video)
        equal([box(video), log, page.textures], [[320, 240], ['resize'], 1])
        await chrome('resize', 1280, 720)
        await until('the first size', () => video.videoWidth === 1280)
        await page.see(video)
        equal(box(video), [320, 180])

        // A track that is not enabled shows nothing, and the box stays.
        const [track] = session.stream!.getVideoTracks()
        track.enabled = false
        await until('no picture', () => page.mark() === null)
        equal(box(video), [320, 180])
        track.enabled = true
        await page.see(video)

        log.length = 0
        const time = video.currentTime
        check(time > 3 && time < 30, `currentTime ${time}`)
        session.pc.close()
        await until('the end', () => video.ended)
        await delay(100)
        equal([log, video.paused, page.mark() !== null], [['pause', 'ended'], true, true])
        video.remove()
        await until('the end of the pictures', () => pictures() === 0)
        equal(perFrame(), idle)
        check(rate > 20, `${round(rate)} pictures/s in the page`)
        return `first picture ${first} ms after srcObject, ${round(rate)} pictures/s in the page, another size after ${other} ms`
      } finally {
        ear.end()
        close()
        await chrome('resize', 1280, 720)
      }
    }),
  ],
  [
    'the picture and the sound go with the element to another window',
    withChrome(async (session) => {
      const { page: first, close } = firstPage()
      const second = new OtherWindow()
      const ear = new Ear()
      let isOpen = true
      const idle = perFrame()
      try {
        const { video, log } = await show(session, second.page)
        await second.page.see(video)
        await until('the beeps', () => ear.times().length > 4)
        log.length = 0

        // From the second window to the first one, and then the second one closes.
        const moved = performance.now()
        first.document.body.append(video)
        equal(video.ownerDocument === first.document, true)
        second.page.video = null
        const away = await first.see(video)
        equal([box(video), video.paused, log], [[320, 180], false, []])
        second.close()
        isOpen = false
        await first.see(video)
        await delay(1500)

        // Then into a window that is new.
        const third = new OtherWindow()
        try {
          third.page.document.body.append(video)
          first.video = null
          const back = await third.page.see(video)
          await delay(1000)
          equal([box(video), video.paused, log], [[320, 180], false, []])
          equal(first.host.control.is_visible_in_tree(), true)
          const beeps = ear.times().filter(({ at }) => at > moved - 500)
          const longest = Math.round(Math.max(...beeps.slice(1).map(({ at }, index) => at - beeps[index].at)))
          check(longest < 450, `${longest} ms without a beep`)
          equal(third.page.textures, 1)
          // The window closes with the video in it: nobody has stopped the sound.
          third.page.document.detach()
          await until('silence', () => video.paused)
          await until('the end of the pictures', () => pictures() === 0)
          session.pc.close()
          equal(perFrame(), idle)
          return `the picture is there after ${away} and ${back} ms, longest time between two beeps ${longest} ms (250 are normal)`
        } finally {
          third.close()
        }
      } finally {
        ear.end()
        if (isOpen) second.close()
        close()
      }
    }),
  ],
  [
    'a video that is hidden or out of view goes on, so its picture is there at once',
    withChrome(async (session) => {
      const { page, close } = firstPage()
      const ear = new Ear()
      try {
        const { video, log } = await show(session, page)
        await page.see(video)
        await delay(500)
        log.length = 0
        const texts: string[] = []
        for (const [name, property, value] of [
          ['hidden', 'display', 'none'],
          ['out of view', 'margin-top', '4000px'],
        ]) {
          const before = await session.line('video')
          const usual = video.style.getPropertyValue(property)
          video.style.setProperty(property, value)
          await until('no picture', () => page.mark() === null)
          await delay(5000)
          const during = await session.line('video')
          page.marks = []
          video.style.setProperty(property, usual)
          const first = await until('the picture', () => page.marks.length > 0)
          await until('pictures that go on', () => page.marks.length > 20)
          await delay(300)
          const after = await session.line('video')
          const [decoded, asked] = [Number(during?.framesDecoded) - Number(before?.framesDecoded), Number(after?.pliCount) - Number(before?.pliCount)]
          const text = `${name} for 5 s: ${decoded} decoded meanwhile, a picture ${first} ms after the return, asked for ${asked} key frames`
          check(decoded > 100 && asked === 0 && first < 100, text)
          texts.push(text)
        }
        equal([log, video.paused], [[], false])
        return texts.join('; ')
      } finally {
        ear.end()
        close()
      }
    }),
  ],
  [
    'the page draws only for a new picture with low_processor_mode',
    withChrome(async (session) => {
      const { page, close } = firstPage()
      const ear = new Ear()
      try {
        const { video } = await show(session, page)
        await page.see(video)
        await delay(500)
        let count = 0
        const next = () => {
          count++
          video.requestVideoFrameCallback(next)
        }
        video.requestVideoFrameCallback(next)
        OS.low_processor_usage_mode = true
        page.marks = []
        page.frames = 0
        const start = performance.now()
        await delay(3000)
        const seconds = (performance.now() - start) / 1000
        const [drawn, different, arrived] = [page.frames, page.marks.length, count]
        video.pause()
        await delay(300)
        page.frames = 0
        await delay(2000)
        const held = page.frames
        await video.play()
        await page.see(video)
        session.pc.close()
        // Pictures that wait for their sound still come.
        await delay(1000)
        page.frames = 0
        await delay(2000)
        const text = `${round(arrived / seconds)} pictures/s, ${round(drawn / seconds)} frames/s drawn, ${round(different / seconds)} of them with another picture; ${held} frames in 2 s while paused, ${page.frames} in 2 s after the end`
        check(arrived > seconds * 20 && different >= arrived * 0.95 && drawn <= arrived + 3 && held === 0 && page.frames === 0, text)
        return text
      } finally {
        OS.low_processor_usage_mode = false
        ear.end()
        close()
      }
    }),
  ],
]

export default createChosenSuite(all)
