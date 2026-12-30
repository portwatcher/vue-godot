/** Picture and sound of Chrome in Godot, and a microphone the other way. Nothing here uses a loudspeaker. */
import { GodotMediaStream, GodotMediaStreamTrack, setInterval, clearInterval } from '@vue-godot/browser'
import { GodotMediaStreamPlayer } from '@vue-godot/browser/media-player'
import {
  Callable,
  ClassDB,
  Control,
  Engine,
  OS,
  PackedByteArray,
  RenderingServer,
  SceneTree,
  TextureRect,
  WorkerThreadPool,
} from 'godot'
import { check, equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { BUS, Ear, perFrame, pictures, PLAYING, reader, readMark, round, threads } from './media'
import { chrome, createChosenSuite, delay, isWeb, performance, turn, until, withChrome, type Kind, type Transport } from './session'
import { Eye, watch } from './watch'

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
      // The first picture of the app also starts the decoder and compiles the shader. A Mac of the CI without a graphics
      // processor took 450 to 2700 ms for it, and about 100 ms from then on.
      let cold = 0
      for (const transport of ['udp', 'udp', 'lossy', 'tcp', 'lossy', 'tls', 'lossy', 'udp', 'lossy', 'udp', 'lossy'] as const) {
        // A browser takes only certificates that the system trusts.
        if (isWeb && transport === 'tls') continue
        await withChrome(async (session) => {
          await chrome('sendMedia', ['video', 'audio'])
          await session.accept()
          const player = new GodotMediaStreamPlayer(session.stream!)
          await session.connected()
          const start = performance.now()
          const encoded = until('a picture of Chrome', async () => (await chrome<Record<Kind, { frames: number }>>('sent')).video?.frames > 0)
          await until('the first picture', () => player.frames > 0)
          const time = Math.round(performance.now() - start)
          const line = await session.line('video')
          times.push(`${transport} ${time} (Chrome has one after ${await encoded}, PLI ${String(line?.pliCount)}, NACK ${String(line?.nackCount)})`)
          if (cold === 0) {
            cold = Math.max(time, 1)
            await until('ten pictures', () => player.frames >= 10)
          } else {
            slowest = Math.max(slowest, time)
          }
          player.close()
        }, turn(transport))()
      }
      const text = `${times.join(', ')} ms after the connection`
      check(cold < 5000 && slowest < 1500, text)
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
      // The case before this one ends its decoder in a thread of its own.
      await until('the end of the case before', () => threads().length === 0)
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
      equal(during, PLAYING)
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

all.push([
  'a track that stops ends its picture or its sound',
  withChrome(async (session) => {
    const ear = new Ear()
    await chrome('sendMedia', ['video', 'audio'])
    await session.accept()
    const player = new GodotMediaStreamPlayer(session.stream!, { bus: BUS })
    try {
      await until('picture and sound', () => player.frames > 10 && ear.times().length > 2)
      session.stream!.getVideoTracks()[0].stop()
      const { frames } = player
      await until('the end of the picture', () => player.texture === null)
      await until('the end of the decoder', () => pictures() === 0)
      const beeps = ear.times().length
      await delay(1000)
      check(player.frames <= frames + 1 && ear.times().length >= beeps + 3, `${player.frames - frames} pictures and ${ear.times().length - beeps} beeps later`)
      session.stream!.getAudioTracks()[0].stop()
      await delay(300)
      const last = ear.times().length
      await delay(1000)
      equal(ear.times().length, last)
      equal(session.pc.connectionState, 'connected')
      return `${last} beeps`
    } finally {
      player.close()
      ear.end()
    }
  }),
], [
  'nothing decodes while nobody takes the pictures, and the sound goes on',
  withChrome(async (session) => {
    const ear = new Ear()
    await chrome('sendMedia', ['video', 'audio'])
    await session.accept()
    const { process_frame } = Engine.get_main_loop() as SceneTree
    const sound = new GodotMediaStreamPlayer(session.stream!, { bus: BUS, video: false })
    const video = session.stream!.getVideoTracks()[0].openVideo()!
    let count = 0
    const take = new Callable(() => void (count += Number(video.update())))
    process_frame.connect(take)
    /** The numbers of now, and not of up to 250 ms ago. */
    const numbers = async () => {
      await delay(300)
      const [picture, sound] = [await session.line('video'), await session.line('audio')]
      const { keys } = (await chrome<Record<Kind, { keys: number }>>('sent')).video
      return { decoded: Number(picture?.framesDecoded), asked: Number(picture?.pliCount), concealed: Number(sound?.concealedSamples), keys }
    }
    try {
      await until('some pictures', () => count > 30 && ear.times().length > 4)
      const rounds: string[] = []
      for (const seconds of [0.5, 5, 5, 5, 5, 5]) {
        const before = await numbers()
        const start = performance.now()
        process_frame.disconnect(take)
        await delay(seconds * 1000)
        const left = pictures()
        // The numbers need up to half a second, so the short pause would be a long one with them.
        const during = seconds > 1 ? await numbers() : null
        count = 0
        const back = performance.now()
        process_frame.connect(take)
        const first = await until('a picture', () => count > 0, 5000)
        await until('pictures that go on', () => count > 20, 5000)
        const after = await numbers()
        const beeps = ear.times().filter(({ at }) => at > start && at < back)
        const longest = Math.round(Math.max(...beeps.slice(1).map(({ at }, index) => at - beeps[index].at)))
        const [asked, keys, decoded] = [after.asked - before.asked, after.keys - before.keys, during ? during.decoded - before.decoded : null]
        const text =
          `${round((back - start) / 1000)} s: ${decoded === null ? '' : `${decoded} decoded, `}${left} in memory, ${beeps.length} beeps with at most ${longest} ms between them, ` +
          `${after.concealed - before.concealed} samples concealed; back after ${first} ms, asked ${asked}, key frames ${keys}`
        rounds.push(text)
        if (decoded !== null) {
          // The one on the screen stays, with the few that the graphics processor may still read.
          check(left <= 4 && decoded < 45, text)
          check(beeps.length >= seconds * 4 - 2 && longest < 450, text)
          check(asked >= 1 && keys >= 1 && first < 1000, text)
        } else {
          check(left > 0 && asked === 0 && first < 100, text)
        }
      }
      return rounds.join('; ')
    } finally {
      if (process_frame.is_connected(take)) process_frame.disconnect(take)
      video.close()
      sound.close()
      ear.end()
    }
  }),
], [
  'a microphone goes on in other threads while its connection closes',
  async () => {
    // As the recorder of Android does it: the Callable without JavaScript in between.
    const block = PackedByteArray.fromTypedArray(new Uint8Array(96_000))
    let tasks: number[] = []
    for (let count = 0; count < 200; count++) {
      const connection = ClassDB.instantiate('RtcConnection') as unknown as { get_microphone(mid: string): Callable; close(): void }
      const target = connection.get_microphone('0')
      const speak = target.bind(block, 48_000)
      check(target.is_valid(), 'a target for sound')
      for (let index = 0; index < 8; index++) tasks.push(Number(WorkerThreadPool.add_task(speak)))
      connection.close()
      check(!target.is_valid(), 'nobody listens now')
    }
    for (const task of tasks) WorkerThreadPool.wait_for_task_completion(task)
    return `${tasks.length} blocks`
  },
])

export default createChosenSuite(all)
