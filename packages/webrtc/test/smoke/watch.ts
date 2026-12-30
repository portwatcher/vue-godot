/** Watches the pictures of Chrome, and says how they come and how far they are from the sound. */
import { type GodotMediaStream } from '@vue-godot/browser'
import { GodotMediaStreamPlayer } from '@vue-godot/browser/media-player'
import { Callable, Engine, RenderingServer, SceneTree, SubViewport, TextureRect, Vector2, Vector2i } from 'godot'
import { check } from '../../../browser/test/runtime/shared-cases.mjs'
import { BUS, Ear, reader, readMark, round } from './media'
import { chrome, delay, isWeb, performance, until, type Kind, type Session } from './session'

/** In milliseconds. A busy computer delays single pictures, so not all of them have to be inside. */
const LIMIT = isWeb ? 80 : 45
/** Of the median. A browser does not say how far its own picture is from its sound. */
const MIDDLE = isWeb ? 40 : 20
const INSIDE = 0.95

/** The value below which this share of the sorted values lies. */
const at = (sorted: number[], share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? NaN)

const [WIDTH, HEIGHT] = [128, 72]
/** At the bottom of the pictures of Chrome. */
const BARS = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]]

/** Shows a stream, and notes when Godot has drawn each picture, and when Chrome had. */
export class Eye {
  /**
   * `at` is when the add-on chose the picture, and `sent` is in milliseconds of the second on the clock of the sound. The
   * end of the drawing says nothing about the screen: with OpenGL on Android it comes before Godot gives the picture to the
   * system, and with Vulkan after that, and after a wait for older frames.
   */
  readonly marks: { at: number; sent: number; drawn: number }[] = []
  readonly player: GodotMediaStreamPlayer
  readonly sizes: string[] = []
  readonly times: number[] = []
  bars: number[][] = []
  private isNew = false
  private chosen = 0
  private readonly view = new SubViewport()
  private readonly rect = new TextureRect()
  private readonly drawn = new Callable(() => this.look())

  constructor(stream: GodotMediaStream) {
    this.view.size = new Vector2i(WIDTH, HEIGHT)
    this.view.render_target_update_mode = SubViewport.UpdateMode.UPDATE_ALWAYS
    this.rect.expand_mode = TextureRect.ExpandMode.EXPAND_IGNORE_SIZE
    this.rect.size = new Vector2(WIDTH, HEIGHT)
    this.view.add_child(this.rect)
    ;(Engine.get_main_loop() as SceneTree).root.add_child(this.view)
    RenderingServer.frame_post_draw.connect(this.drawn)
    this.player = new GodotMediaStreamPlayer(stream, {
      bus: BUS,
      onFrame: () => {
        this.rect.texture = this.player.texture!
        this.isNew = true
        this.chosen = performance.now()
      },
    })
  }

  private look(): void {
    if (!this.isNew) return
    this.isNew = false
    const now = performance.now()
    this.times.push(now)
    const { width, height } = this.player
    const size = `${width}x${height}`
    if (this.sizes.at(-1) !== size) this.sizes.push(size)
    const image = this.view.get_texture().get_image()
    if (!image) return
    const pixel = reader(image)
    const sent = readMark(pixel)
    if (sent !== null) this.marks.push({ at: this.chosen, sent, drawn: now })
    if (this.bars.length === 0) this.bars = [0.125, 0.375, 0.625, 0.875].map((x) => {
      const { r8, g8, b8 } = pixel(x, 0.93)
      return [r8, g8, b8].map(Number)
    })
  }

  end(): void {
    this.player.close()
    RenderingServer.frame_post_draw.disconnect(this.drawn)
    this.view.queue_free()
  }
}

/** `note` gets two medians in milliseconds: how much later than its sound a picture was chosen, and how long Godot drew it. */
export async function watch(session: Session, seconds: number, note?: (late: number, drawing: number) => void): Promise<string> {
  const ear = new Ear()
  await chrome('sendMedia', ['video', 'audio'])
  await session.accept()
  const eye = new Eye(session.stream!)
  try {
    const connected = await session.connected()
    const since = performance.now()
    const framesBefore = Engine.get_frames_drawn()
    await until('the first picture', () => eye.player.frames > 0)
    const first = Math.round(performance.now() - since)
    await delay(seconds * 1000)
    // Chrome drew the picture between two beeps. The silent driver is slow, so their distance is not the same here.
    const beeps = ear.times()
    const apart = eye.marks.flatMap(({ at, sent }) => {
      const offsets = beeps.slice(1).flatMap((next, index) => {
        const beep = beeps[index]
        const isPair = beep.quarter === Math.floor(sent / 250) && next.quarter === (beep.quarter + 1) % 4 && next.at - beep.at < 400
        return isPair ? [at - beep.at - ((sent % 250) / 250) * (next.at - beep.at)] : []
      })
      const nearest = offsets.reduce((best, one) => (Math.abs(one) < Math.abs(best) ? one : best), Infinity)
      return Math.abs(nearest) < 500 ? [{ at, ms: nearest }] : []
    })
    const frames = Engine.get_frames_drawn() - framesBefore
    const sorted = apart.map(({ ms }) => ms).sort((a, b) => a - b)
    // A picture waits for the next frame of Godot, so it is later by up to that much when Godot draws less than 60 in a
    // second, and by half of it in the middle.
    const late = Math.max(0, (performance.now() - since) / frames - 1000 / 60)
    const draws = eye.marks.map(({ at, drawn }) => drawn - at).sort((a, b) => a - b)
    const isInside = (ms: number) => ms >= -LIMIT && ms <= LIMIT + late
    const inside = sorted.filter(isInside).length / sorted.length
    const gaps = eye.times.slice(1).map((time, index) => time - eye.times[index])
    const [video, audio] = [(await session.line('video'))!, (await session.line('audio'))!]
    const sent = await chrome<Record<Kind, Record<string, unknown>>>('sent')
    note?.(at(sorted, 0.5), at(draws, 0.5))
    const text = [
      `connected ${connected} ms, first picture ${first} ms later`,
      `sizes ${eye.sizes.join(' ')}`,
      `Godot ${round(frames / ((performance.now() - since) / 1000))} frames/s`,
      `${round((eye.times.length - 1) / ((eye.times.at(-1)! - eye.times[0]) / 1000))} pictures/s, longest gap ${Math.round(Math.max(...gaps))} ms`,
      `picture after sound in ${apart.length} pictures: median ${at(sorted, 0.5)} ms, 5 to 95 % ${at(sorted, 0.05)} to ${at(sorted, 0.95)}, all ${at(sorted, 0)} to ${at(sorted, 1)}; ${round(inside * 100)} % within -${LIMIT} to ${Math.round(LIMIT + late)}`,
      `drawn ${at(draws, 0.5)} ms after the choice`,
      `beyond, in seconds after the connection: ${apart.flatMap(({ at, ms }) => (!isInside(ms) ? [`${round((at - since) / 1000)}:${Math.round(ms)}`] : [])).join(' ')}`,
      `dropped ${String(video.framesDropped)} of ${String(video.framesDecoded)}, PLI ${String(video.pliCount)}, NACK ${String(video.nackCount)}`,
      `sound waits ${Math.round((Number(audio.jitterBufferDelay) / Number(audio.jitterBufferEmittedCount)) * 1000)} ms, concealed ${round((Number(audio.concealedSamples) / Number(audio.totalSamplesReceived)) * 100)} %`,
      `Chrome ${JSON.stringify(sent.video)}`,
      `bars ${JSON.stringify(eye.bars)}`,
      await session.path(),
    ].join('; ')
    check(apart.length >= seconds * 20, `too few pictures with their time: ${text}`)
    check(inside >= INSIDE && at(sorted, 0.5) >= -MIDDLE && at(sorted, 0.5) <= MIDDLE + late / 2, `sound and picture are apart: ${text}`)
    check(eye.bars.length === BARS.length && eye.bars.flat().every((value, index) => Math.abs(value - BARS.flat()[index]) <= 12), `wrong colors: ${text}`)
    return text
  } finally {
    eye.end()
    ear.end()
  }
}
