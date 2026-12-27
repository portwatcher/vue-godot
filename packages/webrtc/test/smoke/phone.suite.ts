/**
 * An app for a person with an Android phone: scripts/phone.mjs builds it, and is the other side. It shows what to do, and
 * says what it measures. With `VG_ROOM=fake` the microphone is made of numbers, and the steps are short: that tests this app.
 */
import { clearInterval, GodotMediaDevices, GodotMediaStreamTrack, setInterval } from '@vue-godot/browser'
import { GodotMediaStreamPlayer } from '@vue-godot/browser/media-player'
import { installAndroid } from '@vue-godot/android'
import { requestAudioFocus } from '@vue-godot/device/audio-session'
import { queryDevicePermission, requestDevicePermission } from '@vue-godot/device/permissions'
import {
  AudioEffectCapture,
  AudioServer,
  Color,
  ColorRect,
  Control,
  Engine,
  Label,
  OS,
  PackedByteArray,
  TextServer,
  TextureRect,
  type Callable,
  type SceneTree,
} from 'godot'
import { check } from '../../../browser/test/runtime/shared-cases.mjs'
import { BLOCK, BUS, reader, round } from './media'
import { chrome, createChosenSuite, delay, performance, turn, until, withChrome, type Session } from './session'
import { hearTone } from './tone'
import { watch } from './watch'

const isFake = OS.get_environment('VG_ROOM') === 'fake'
const SECONDS = isFake ? { measure: 6, flash: 3, echo: 8, talk: 3 } : { measure: 12, flash: 30, echo: 8, talk: 10 }

const TEXTS = {
  en: {
    measure: 'Step 1 of 4\nThis measures by itself, and it beeps. Please wait.',
    flash: 'Step 2 of 4\nLook and listen: do the white flash and the beep come together?',
    allow: 'Android asks for the microphone now. Please allow it.',
    echo: 'Step 3 of 4\nThe phone speaks. Please be quiet.',
    talk: 'Step 4 of 4\nThe phone goes on. Count aloud from 1 to 10 now.',
    repeat: 'This is what the other side has heard. Only your voice should be in it, and not the one of the phone.',
  },
  zh: {
    measure: '第 1 步，共 4 步\n自动测量，会有滴滴声。请等一下。',
    flash: '第 2 步，共 4 步\n看屏幕，听声音：白光和“滴”是同时来的吗？',
    allow: '系统要问麦克风权限，请点“允许”。',
    echo: '第 3 步，共 4 步\n手机会自己说话。请保持安静。',
    talk: '第 4 步，共 4 步\n手机还在说话。请现在大声从 1 数到 10。',
    repeat: '现在放的是对方听到的声音。应该只有你的声音，没有手机的声音。',
  },
}
const texts = (OS.get_environment('VG_LANGUAGE') || OS.get_locale_language()) === 'zh' ? TEXTS.zh : TEXTS.en

/** For the script, which shows it to whoever runs it. */
const say = (text: string) => console.log(`[phone] ${text}`)

/** Of Godot, since this was called. */
function frameRate(): () => number {
  const [frames, since] = [Engine.get_frames_drawn(), performance.now()]
  return () => ((Engine.get_frames_drawn() - frames) * 1000) / (performance.now() - since)
}

/** An emulator on a busy computer is too slow for what counts pictures, and that says nothing about the app. A phone is not. */
async function excuse(rate: number, text: string): Promise<string | null> {
  return rate < 25 && (await chrome('isEmulator')) ? `NOT JUDGED, as this emulator draws only ${round(rate)} frames a second: ${text}` : null
}

/** Black, with the picture of a stream and a text on it. */
class Stage {
  private readonly ground = new ColorRect()
  readonly picture = new TextureRect()

  constructor(text: string) {
    const { root } = Engine.get_main_loop() as SceneTree
    this.ground.color = new Color(0, 0, 0)
    root.add_child(this.ground)
    this.picture.expand_mode = TextureRect.ExpandMode.EXPAND_IGNORE_SIZE
    const label = new Label()
    label.text = text
    label.autowrap_mode = TextServer.AutowrapMode.AUTOWRAP_WORD_SMART
    label.horizontal_alignment = 1
    const width = Number(root.get_visible_rect().size.x)
    label.add_theme_font_size_override('font_size', Math.round(width / 18))
    label.add_theme_color_override('font_color', new Color(1, 0.8, 0))
    label.add_theme_color_override('font_outline_color', new Color(0, 0, 0))
    label.add_theme_constant_override('outline_size', Math.round(width / 80))
    for (const node of [this.picture, label]) this.ground.add_child(node)
    for (const node of [this.ground, this.picture, label]) node.set_anchors_and_offsets_preset(Control.LayoutPreset.PRESET_FULL_RECT)
    label.offset_top = width / 6
    label.offset_left = width / 20
    label.offset_right = -width / 20
  }

  end(): void {
    this.ground.queue_free()
  }
}

/** What is on the screen in so many seconds: how often white and black are below the text, and how often there is a text. */
async function look(seconds: number) {
  const { root } = Engine.get_main_loop() as SceneTree
  const seen = { white: 0, black: 0, text: 0 }
  const end = performance.now() + seconds * 1000
  while (performance.now() < end) {
    const image = root.get_texture().get_image()!
    const pixel = reader(image)
    seen[pixel(0.5, 0.95).g > 0.9 ? 'white' : 'black']++
    // The yellow of its letters.
    const points = Array.from({ length: 2000 }, (_, index) => pixel((index % 200) / 200, 0.3 + Math.floor(index / 200) / 20))
    if (points.some(({ r, g, b }) => r > 0.9 && g > 0.7 && b < 0.1)) seen.text++
    await delay(40)
  }
  return seen
}

/** Shows a step while it runs, unless the script does not want it. */
const step = (name: keyof typeof texts, run: (stage: Stage) => Promise<unknown>) => async () => {
  if (!(await chrome('wants', name))) return 'not wanted'
  say(`step ${name}`)
  const stage = new Stage(texts[name])
  try {
    return await run(stage)
  } finally {
    stage.end()
  }
}
/** Over the cable: the phone reaches only a TCP port of the computer. */
const overCable = (run: (session: Session) => Promise<unknown>) => withChrome(run, turn('tcp'))

/** How much later than its sound a picture was chosen, and how long Godot drew it. The first step measures it. */
let numbers: { late: number; drawing: number } | null = null

/** In a room where the loudspeaker is heard after `WAY`, more quietly, and always a little noise. */
class FakeRoom {
  static readonly WAY = 200
  static readonly LOUDNESS = 0.1
  private readonly capture = new AudioEffectCapture()
  private readonly rate = Number(AudioServer.get_mix_rate())
  private heard: number[] = []

  constructor() {
    AudioServer.add_bus()
    const index = AudioServer.bus_count - 1
    AudioServer.set_bus_name(index, BUS)
    this.capture.buffer_length = 1
    AudioServer.add_bus_effect(index, this.capture)
  }

  /** The next 20 ms, 16000 samples a second. */
  private block(isCancelled: boolean): Int16Array {
    const frames = Number(this.capture.get_frames_available())
    if (frames > 0) {
      const samples = new Float32Array(this.capture.get_buffer(frames).to_byte_array().to_array_buffer())
      for (let index = 0; index < frames; index++) this.heard.push(samples[index * 2])
    }
    const size = this.rate / 50
    const part = this.heard.splice(0, size)
    return Int16Array.from({ length: 320 }, (_, index) => {
      const echo = isCancelled ? 0 : (part[Math.floor((index * size) / 320)] ?? 0) * FakeRoom.LOUDNESS
      return (echo + (Math.random() - 0.5) * 0.002) * 32767
    })
  }

  microphone(isCancelled: boolean): GodotMediaStreamTrack {
    let timer: ReturnType<typeof setInterval> | undefined
    return new GodotMediaStreamTrack({
      id: `room-${isCancelled}`,
      kind: 'audio',
      label: 'a room',
      stop: () => clearInterval(timer),
      setEnabled: () => undefined,
      connectAudio: ({ target }) => {
        this.capture.clear_buffer()
        this.heard = Array.from({ length: (this.rate * FakeRoom.WAY) / 1000 }, () => 0)
        const start = performance.now()
        let count = 0
        timer = setInterval(() => {
          for (; count * 20 < performance.now() - start; count++) {
            const block = this.block(isCancelled)
            ;(target as Callable).call(PackedByteArray.fromTypedArray(new Uint8Array(block.buffer)), 16_000)
          }
        }, 10)
        return { disconnect: () => clearInterval(timer) }
      },
    })
  }

  end(): void {
    AudioServer.remove_bus(AudioServer.get_bus_index(BUS))
  }
}

interface Echo {
  lag: number
  likeness: number
  sent: number
  speaking: number
  pause: number
}

/** Before the call, because the app stands still while Android asks. */
async function allowMicrophone(): Promise<void> {
  if (isFake) return
  const installation = installAndroid()
  const stage = new Stage(texts.allow)
  try {
    if ((await queryDevicePermission('microphone')) === 'granted') return
    say('asks for the microphone')
    // So the person can read why.
    await delay(1500)
    const answer = await requestDevicePermission('microphone')
    say(`the microphone is ${answer}`)
    check(answer === 'granted', `the microphone is ${answer}`)
  } finally {
    stage.end()
    installation.uninstall()
  }
}

/** A call in which the other side speaks, first without and then with echo cancellation, and then the user too. */
async function call(session: Session): Promise<string> {
  const room = isFake ? new FakeRoom() : null
  const installation = isFake ? null : installAndroid()
  const focus = isFake ? null : await requestAudioFocus({ usage: 'voice-chat' })
  const open = async (isCancelled: boolean) => {
    if (room) return room.microphone(isCancelled)
    const stream = await new GodotMediaDevices().getUserMedia({ audio: isCancelled ? true : { echoCancellation: false } })
    return stream.getAudioTracks()[0]
  }
  say('step echo')
  let stage = new Stage(texts.echo)
  let player: GodotMediaStreamPlayer | null = null
  let microphone: GodotMediaStreamTrack | null = null
  const show = (text: string) => {
    stage.end()
    stage = new Stage(text)
  }
  try {
    await chrome('play', 'nothing')
    await chrome('sendMedia', ['video', 'audio'])
    await session.accept()
    await session.connected()
    player = new GodotMediaStreamPlayer(session.stream!, room ? { bus: BUS } : {})
    const { sender } = session.pc.addTransceiver('audio', { direction: 'sendonly' })
    const echoes: Echo[] = []
    const settings: string[] = []
    const isEmulator = await chrome<boolean>('isEmulator')
    const tones: string[] = []
    /** The emulator ends when it gets sound while no app records, so the tone is over before the microphone. */
    const listen = async (name: string) => {
      if (!isEmulator) return
      await chrome('tone', true)
      tones.push(`${name}: ${await hearTone(() => chrome('tone', true)).catch(() => 'no tone')}`)
      say(`tone, ${tones.at(-1)}`)
      await chrome('tone', false)
    }
    for (const isCancelled of [false, true]) {
      microphone?.stop()
      microphone = await open(isCancelled)
      if (!room) settings.push(String(microphone.getSettings().echoCancellation))
      await sender.replaceTrack(microphone)
      if (!isCancelled) {
        await session.offer()
        await until('the sound of the microphone in Chrome', () => chrome('heard').then(() => true, () => false))
      }
      await listen(isCancelled ? 'with echo cancellation' : 'without it')
      await chrome('voice', true)
      // What cancels the echo learns the room first.
      await delay(3000)
      const [first] = echoes
      echoes.push(await chrome<Echo>('echo', SECONDS.echo, first && first.likeness > 0.5 ? first.lag : null))
    }
    say('step talk')
    show(texts.talk)
    if (isEmulator) await chrome('tone', true)
    const talk = await chrome<{ loudest: number; quietest: number }>('keep', SECONDS.talk)
    if (isEmulator) await chrome('tone', false)
    await chrome('voice', false)
    microphone!.stop()
    microphone = null
    say('step repeat')
    show(texts.repeat)
    await chrome('repeat')
    await delay(500)
    const [without, cancelled] = echoes
    const line = (name: string, { speaking, pause, likeness, lag }: Echo) =>
      `${name}: ${speaking} dB while the phone speaks and ${pause} dB in its pauses, likeness ${likeness} after ${lag} ms`
    const text = [
      line('without echo cancellation', without),
      line('with it', cancelled),
      `the user: ${talk.loudest} dB, and ${talk.quietest} dB in pauses`,
      ...(room ? [] : [`echo cancellation of the microphones: ${settings.join(', ')}`]),
      ...(isEmulator ? [`the tone reaches Chrome ${tones.join(', ')}`] : []),
    ].join('; ')
    if (isEmulator) check(!tones.some((tone) => tone.endsWith('no tone')) && talk.loudest > -40, text)
    if (room) {
      // Chrome has 0.1 of what it sent, 200 ms and the ways of the network and of Godot later.
      const loss = without.sent - without.speaking
      check(without.likeness > 0.7 && without.lag >= FakeRoom.WAY && without.lag < 900, text)
      check(Math.abs(loss - 20) < 5 && without.speaking - without.pause > 15, text)
      check(cancelled.likeness < 0.3 && Math.abs(cancelled.speaking - cancelled.pause) < 3, text)
    }
    return text
  } finally {
    await chrome('voice', false).catch(() => undefined)
    microphone?.stop()
    player?.close()
    stage.end()
    room?.end()
    focus?.release()
    installation?.uninstall()
    await chrome('play', 'beeps')
  }
}

export default createChosenSuite([
  [
    'picture and sound, by numbers',
    step('measure', async () => {
      const rate = frameRate()
      try {
        return await overCable((session) => watch(session, SECONDS.measure, (late, drawing) => (numbers = { late, drawing })))()
      } catch (error) {
        // With numbers there was a call.
        const text = numbers && (await excuse(rate(), String(error)))
        if (!text) throw error
        return text
      }
    }),
  ],
  [
    'a flash with each beep',
    step('flash', ({ picture }) =>
      overCable(async (session) => {
        await chrome('play', 'flash')
        await chrome('sendMedia', ['video', 'audio'])
        await session.accept()
        const player = new GodotMediaStreamPlayer(session.stream!, { onFrame: () => (picture.texture = player.texture!) })
        try {
          await player.ready
          const rate = frameRate()
          const looking = isFake ? look(SECONDS.flash) : null
          const system = await chrome<{ screen: number; sound: number } | null>('watchSystem', SECONDS.flash)
          if (!system) await delay(SECONDS.flash * 1000)
          if (looking) {
            const { white, black, text } = await looking
            // White is there for 0.12 of each second.
            check(white > 0 && black > 3 * white && text > 0, `${white} looks saw white, ${black} black, and ${text} the text`)
          }
          const isMoving = player.frames > SECONDS.flash * 15
          if (!system || !numbers) {
            check(isMoving, `${player.frames} pictures`)
            return `${player.frames} pictures`
          }
          // The beeps are timed as if they were heard after two blocks of Godot, and a block waits for one until it is there.
          const block = (BLOCK * 1000) / Number(AudioServer.get_mix_rate())
          const late = Math.round(numbers.late + numbers.drawing + system.screen + block - system.sound)
          const text =
            `picture ${Math.abs(late)} ms ${late < 0 ? 'before' : 'after'} its sound, by the numbers of the system: chosen ${numbers.late} ms after the sound of Godot, ` +
            `drawn in ${numbers.drawing} ms, on the screen ${system.screen} ms later, and the sound needs ${system.sound} ms in the system; ${player.frames} pictures`
          const slow = isMoving || player.frames === 0 ? null : await excuse(rate(), text)
          check(isMoving || slow !== null, text)
          return slow ?? text
        } finally {
          player.close()
          await chrome('play', 'beeps')
        }
      })(),
    ),
  ],
  [
    'a call with a loudspeaker and a microphone',
    async () => {
      if (!(await chrome('wants', 'echo'))) return 'not wanted'
      await allowMicrophone()
      return overCable(call)()
    },
  ],
])
