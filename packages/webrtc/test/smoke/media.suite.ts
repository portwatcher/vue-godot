/** Picture and sound of Chrome in Godot, and a microphone the other way. Nothing here uses a loudspeaker. */
import { GodotMediaStream, GodotMediaStreamTrack, setInterval, clearInterval } from '@vue-godot/browser'
import { GodotMediaStreamPlayer } from '@vue-godot/browser/media-player'
import {
  AudioEffectCapture,
  AudioServer,
  Callable,
  ClassDB,
  Control,
  Engine,
  FileAccess,
  OS,
  PackedByteArray,
  RenderingServer,
  SceneTree,
  SubViewport,
  TextureRect,
  Vector2,
  Vector2i,
  type Color,
  type Image,
} from 'godot'
import { check, equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { createSuite } from '../../../browser/test/runtime/suite-runner'
import { chrome, delay, performance, turn, until, withChrome, type Kind, type Session, type Transport } from './session'

/** In milliseconds. A busy computer delays single pictures, so not all of them have to be inside. */
const LIMIT = 45
const INSIDE = 0.95
const BUS = 'Test'
/** The silent driver of Godot mixes so many samples at once. */
const BLOCK = 4096

/** The value below which this share of the sorted values lies. */
const at = (sorted: number[], share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? NaN)
const round = (value: number) => Math.round(value * 10) / 10

/** What a command prints about this process. The array of `OS.execute()` stays empty in JavaScript. */
function ask(command: (id: number) => string): string {
  const id = OS.get_process_id()
  const file = `${OS.get_temp_dir()}/vuegodot-smoke-${id}`
  OS.execute('/bin/sh', ['-c', `${command(id)} > "${file}"`])
  return FileAccess.get_file_as_string(file)
}

/** The threads of the add-on. The system keeps some of its own for a while. */
const threads = () => [...ask((id) => `sample ${id} 1 -mayDie`).matchAll(/Thread_\w+: (webrtc\S*)/g)].map(([, name]) => name).sort()

/** The decoded pictures that are still in memory. */
const pictures = () => Number(ClassDB.class_call_static('RtcScreen', 'count_pictures'))

/** Who runs in each frame. Without a connection, the add-on and the packages must not. */
const perFrame = () => Number((Engine.get_main_loop() as SceneTree).process_frame.get_connections().size())

/** Notes when the beeps of Chrome are on the bus. */
class Ear {
  /** The place of a beep in samples, and the time in milliseconds on the clock of `performance`. */
  private readonly beeps: { start: number; end: number; at: number }[] = []
  private readonly capture = new AudioEffectCapture()
  private readonly rate = AudioServer.get_mix_rate()
  private readonly timer = setInterval(() => this.listen(), 2)
  private count = 0
  private quiet = this.rate

  constructor() {
    AudioServer.add_bus()
    const index = AudioServer.bus_count - 1
    AudioServer.set_bus_name(index, BUS)
    this.capture.buffer_length = 1
    AudioServer.add_bus_effect(index, this.capture)
  }

  private listen(): void {
    const frames = Number(this.capture.get_frames_available())
    if (frames === 0) return
    const samples = new Float32Array(this.capture.get_buffer(frames).to_byte_array().to_array_buffer())
    // The silent driver mixes 93 ms at once, and a loudspeaker would begin to play them then.
    const mixed = performance.now() - AudioServer.get_time_since_last_mix() * 1000
    const last = Math.floor((frames - 1) / BLOCK) * BLOCK
    for (let index = 0; index < frames; index++) {
      if (Math.abs(samples[index * 2]) < 0.05) this.quiet++
      else {
        const place = this.count + index
        if (this.quiet > this.rate / 20) this.beeps.push({ start: place, end: place, at: mixed + ((index - last) / this.rate) * 1000 })
        else if (this.beeps.length > 0) this.beeps.at(-1)!.end = place
        this.quiet = 0
      }
    }
    this.count += frames
  }

  /** With the quarter of the second in which Chrome made each beep. */
  times(): { at: number; quarter: number }[] {
    const seconds = this.beeps.filter(({ start, end }) => end - start > this.rate * 0.08).map(({ start }) => start)
    return this.beeps.flatMap(({ start, at }) => {
      const second = seconds.findLast((one) => one <= start)
      const quarter = second === undefined ? NaN : Math.round(((start - second) / this.rate) * 4)
      return quarter <= 3 ? [{ at, quarter }] : []
    })
  }

  end(): void {
    clearInterval(this.timer)
    AudioServer.remove_bus(AudioServer.get_bus_index(BUS))
  }
}

const [WIDTH, HEIGHT] = [128, 72]

type Pixel = (x: number, y: number) => Color

/** Reads an image by the share of its width and of its height. */
const reader = (image: Image): Pixel => (x, y) =>
  image.get_pixel(Math.floor(x * Number(image.get_width())), Math.floor(y * Number(image.get_height())))

/** The milliseconds of the second in which Chrome drew this picture, or null for something else. */
function readMark(pixel: Pixel): number | null {
  const bits = Array.from({ length: 11 }, (_, index) => Number(pixel((index + 0.5) / 11, 0.08).g > 0.5))
  return bits.reduce((sum, bit) => sum ^ bit, 0) === 1 ? bits.slice(0, 10).reduce((sum, bit, index) => sum + (bit << index), 0) : null
}

/** Shows a stream, and notes when Godot has drawn each picture, and when Chrome had. */
class Eye {
  /** `sent` is in milliseconds of the second on the clock of the sound. */
  readonly marks: { at: number; sent: number }[] = []
  readonly player: GodotMediaStreamPlayer
  readonly sizes: string[] = []
  readonly times: number[] = []
  bars: number[][] = []
  private isNew = false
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
    if (sent !== null) this.marks.push({ at: now, sent })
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

async function watch(session: Session, seconds: number, run?: (eye: Eye, ear: Ear) => Promise<void>): Promise<string> {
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
    const inside = sorted.filter((ms) => Math.abs(ms) <= LIMIT).length / sorted.length
    const gaps = eye.times.slice(1).map((time, index) => time - eye.times[index])
    const report = [...(await session.pc.getStats()).values()]
    const line = (kind: Kind) => report.find((one) => one.type === 'inbound-rtp' && one.kind === kind)!
    const [video, audio] = [line('video'), line('audio')]
    const sent = await chrome<Record<Kind, Record<string, unknown>>>('sent')
    const text = [
      `connected ${connected} ms, first picture ${first} ms later`,
      `sizes ${eye.sizes.join(' ')}`,
      `Godot ${round(frames / ((performance.now() - since) / 1000))} frames/s`,
      `${round((eye.times.length - 1) / ((eye.times.at(-1)! - eye.times[0]) / 1000))} pictures/s, longest gap ${Math.round(Math.max(...gaps))} ms`,
      `picture after sound in ${apart.length} pictures: median ${at(sorted, 0.5)} ms, 5 to 95 % ${at(sorted, 0.05)} to ${at(sorted, 0.95)}, all ${at(sorted, 0)} to ${at(sorted, 1)}; ${round(inside * 100)} % within ${LIMIT}`,
      `beyond, in seconds after the connection: ${apart.flatMap(({ at, ms }) => (Math.abs(ms) > LIMIT ? [`${round((at - since) / 1000)}:${Math.round(ms)}`] : [])).join(' ')}`,
      `dropped ${String(video.framesDropped)} of ${String(video.framesDecoded)}, PLI ${String(video.pliCount)}, NACK ${String(video.nackCount)}`,
      `sound waits ${Math.round((Number(audio.jitterBufferDelay) / Number(audio.jitterBufferEmittedCount)) * 1000)} ms, concealed ${round((Number(audio.concealedSamples) / Number(audio.totalSamplesReceived)) * 100)} %`,
      `Chrome ${JSON.stringify(sent.video)}`,
      `bars ${JSON.stringify(eye.bars)}`,
      await session.path(),
    ].join('; ')
    check(apart.length >= seconds * 20, `too few pictures with their time: ${text}`)
    check(inside >= INSIDE && Math.abs(at(sorted, 0.5)) <= 20, `sound and picture are apart: ${text}`)
    await run?.(eye, ear)
    return text
  } finally {
    eye.end()
    ear.end()
  }
}

const relayed = (name: string, transport: Transport, seconds: number): [string, () => Promise<unknown>] => [
  name,
  withChrome((session) => watch(session, seconds), turn(transport)),
]

const all: [string, () => Promise<unknown>][] = [
  ['picture and sound directly', withChrome((session) => watch(session, 14))],
  relayed('through TURN over UDP', 'udp', 14),
  relayed('through TURN over TCP', 'tcp', 14),
  relayed('through TURN over TLS', 'tls', 14),
  relayed('through TURN with 5 % loss', 'lossy', 20),
  [
    'the first picture comes at once',
    async () => {
      const times: string[] = []
      let slowest = 0
      for (const transport of ['udp', 'lossy', 'tcp', 'lossy', 'tls', 'lossy', 'udp', 'lossy', 'udp', 'lossy'] as const) {
        await withChrome(async (session) => {
          await chrome('sendMedia', ['video', 'audio'])
          await session.accept()
          const player = new GodotMediaStreamPlayer(session.stream!)
          await session.connected()
          const start = performance.now()
          const encoded = until('a picture of Chrome', async () => (await chrome<Record<Kind, { frames: number }>>('sent')).video?.frames > 0)
          await until('the first picture', () => player.frames > 0)
          const time = Math.round(performance.now() - start)
          const line = [...(await session.pc.getStats()).values()].find((one) => one.type === 'inbound-rtp' && one.kind === 'video')
          times.push(`${transport} ${time} (Chrome has one after ${await encoded}, PLI ${String(line?.pliCount)}, NACK ${String(line?.nackCount)})`)
          slowest = Math.max(slowest, time)
          player.close()
        }, turn(transport))()
      }
      const text = `${times.join(', ')} ms after the connection`
      check(slowest < 1500, text)
      return text
    },
  ],
  [
    'a microphone reaches Chrome',
    withChrome(async (session) => {
      const [rate, tone] = [16_000, 700]
      let [count, blocks, connected, enabled] = [0, 0, 0, true]
      const timers = new Set<ReturnType<typeof setInterval>>()
      const microphone = new GodotMediaStreamTrack({
        id: 'the-microphone',
        kind: 'audio',
        label: 'a tone',
        stop: () => undefined,
        setEnabled: (value) => (enabled = value),
        connectAudio: ({ target }) => {
          connected++
          const start = performance.now()
          let sent = 0
          const timer = setInterval(() => {
            for (; sent * 20 < performance.now() - start; sent++) {
              const block = Int16Array.from({ length: rate / 50 }, () => (enabled ? Math.sin((count++ / rate) * tone * 2 * Math.PI) * 12_000 : 0))
              ;(target as Callable).call(PackedByteArray.fromTypedArray(new Uint8Array(block.buffer)), rate)
              blocks++
            }
          }, 10)
          timers.add(timer)
          return {
            disconnect: () => {
              connected--
              clearInterval(timer)
            },
          }
        },
      })
      const stream = new GodotMediaStream([microphone])
      const sender = session.pc.addTrack(microphone, stream)
      equal(connected, 0)
      await session.offer()
      await session.connected()
      let track: unknown[] | undefined
      await until('the track', () => (track = session.events.find(([type]) => type === 'track')))
      equal([track?.[2], track?.[3]], ['the-microphone', [stream.id]])
      const heard = () => chrome<{ frequency: number; level: number }>('heard')
      const isTone = async () => {
        const { frequency, level } = await heard()
        return level > -60 && Math.abs(frequency - tone) < 15
      }
      const first = await until('the tone', isTone)
      const { level } = await heard()
      microphone.enabled = false
      await until('silence', async () => (await heard()).level < -80)
      microphone.enabled = true
      await until('the tone again', isTone)
      equal(connected, 1)
      await sender.replaceTrack(null)
      equal(connected, 0)
      await until('no sound', async () => (await heard()).level < -80)
      await sender.replaceTrack(microphone)
      await until('the tone after replaceTrack()', isTone)
      session.pc.close()
      equal(connected, 0)
      return `heard after ${first} ms, ${round(level)} dB, ${blocks} blocks`
    }),
  ],
  [
    'nothing is left at the end',
    async () => {
      const counts: number[] = []
      let during: string[] = []
      const [idle, before] = [perFrame(), threads()]
      const unused = new RTCPeerConnection()
      equal([perFrame(), threads()], [idle, before])
      unused.close()
      let busy = 0
      await withChrome(async (session) => {
        await chrome('sendMedia', ['video', 'audio'])
        await session.accept()
        for (let round = 0; round < 5; round++) {
          const player = new GodotMediaStreamPlayer(session.stream!)
          await player.ready
          check(player.frames > 0, 'ready without a picture')
          await until('some pictures', () => player.frames > 10)
          counts.push(pictures())
          busy = perFrame()
          if (round === 0) during = threads()
          player.close()
          equal(player.texture, null)
          await until('the end of the pictures', () => pictures() === 0)
        }
      })()
      equal(during, ['webrtc', 'webrtc-video'])
      await until('the end of the threads', () => threads().length === 0)
      check(counts.every((count) => count > 0), 'pictures')
      equal([before, perFrame()], [[], idle])
      return `in memory: ${counts.join(', ')} pictures, then none; threads: ${during.join(', ')}, then none; callbacks in each frame: ${busy}, then ${idle} as before`
    },
  ],
]

all.splice(-1, 0, [
  'the size changes in the middle',
  withChrome(async (session) => {
    await chrome('sendMedia', ['video'])
    await session.accept()
    const eye = new Eye(session.stream!)
    const { player, marks, sizes } = eye
    try {
      await player.ready
      const { texture } = player
      const times: number[] = []
      for (const [width, height] of [[640, 360], [960, 540], [1280, 720]]) {
        await chrome('resize', width, height)
        times.push(await until(`pictures with ${width} pixels`, () => player.width === width))
        // The texture stays the same object, and an app learns the new size with the picture.
        equal([player.height, player.texture === texture, Number(texture!.get_width()), Number(texture!.get_height())], [height, true, width, height])
        const count = marks.length
        await until('pictures that can be read', () => marks.length > count + 20)
      }
      const longest = Math.round(Math.max(...eye.times.slice(1).map((time, index) => time - eye.times[index])))
      equal(sizes, ['1280x720', '640x360', '960x540', '1280x720'])
      return `${sizes.join(', ')}; a new one shows after ${times.join(', ')} ms, longest gap ${longest} ms`
    } finally {
      eye.end()
    }
  }),
], [
  'Godot draws a new picture, and nothing without one',
  withChrome(async (session) => {
    await chrome('sendMedia', ['video', 'audio'])
    await session.accept()
    const { root } = Engine.get_main_loop() as SceneTree
    const rect = new TextureRect()
    rect.expand_mode = TextureRect.ExpandMode.EXPAND_IGNORE_SIZE
    root.add_child(rect)
    rect.set_anchors_and_offsets_preset(Control.LayoutPreset.PRESET_FULL_RECT)
    // The texture stays the same object, so only its content is new.
    const player = new GodotMediaStreamPlayer(session.stream!, { onFrame: () => (rect.texture ??= player.texture!) })
    const marks: (number | null)[] = []
    let drawn = 0
    const draw = new Callable(() => {
      drawn++
      const image = root.get_viewport()!.get_texture().get_image()
      marks.push(image && readMark(reader(image)))
    })
    try {
      await player.ready
      await delay(500)
      RenderingServer.frame_post_draw.connect(draw)
      OS.low_processor_usage_mode = true
      const [before, start] = [player.frames, performance.now()]
      await delay(3000)
      const [pictures, seconds] = [player.frames - before, (performance.now() - start) / 1000]
      const different = marks.filter((mark, index) => mark !== null && mark !== marks[index - 1]).length
      const moving = drawn
      session.pc.close()
      // Pictures that wait for their sound still come, for about 0.4 s.
      await delay(1000)
      drawn = 0
      await delay(2000)
      const text = `${round(pictures / seconds)} pictures/s, ${round(moving / seconds)} frames/s drawn, ${round(different / seconds)} of them with another picture; ${drawn} frames in 2 s after the end`
      check(pictures > seconds * 20 && different >= pictures * 0.95 && moving <= pictures + 3 && drawn === 0, text)
      return text
    } finally {
      OS.low_processor_usage_mode = false
      RenderingServer.frame_post_draw.disconnect(draw)
      player.close()
      rect.queue_free()
    }
  }),
])

const wanted = new RegExp(OS.get_environment('VG_CASES'))
export default createSuite(() => all.filter(([name]) => wanted.test(name)))
