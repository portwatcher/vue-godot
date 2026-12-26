/**
 * A call as an app on Android: picture and sound of Chrome, and the microphone of `@vue-godot/android`. The emulator hears
 * a tone of 440 Hz in place of a real microphone.
 */
import { clearInterval, GodotMediaDevices, setInterval, type GodotMediaStreamTrack } from '@vue-godot/browser'
import { GodotMediaStreamPlayer } from '@vue-godot/browser/media-player'
import { installAndroid } from '@vue-godot/android'
import { requestAudioFocus } from '@vue-godot/device/audio-session'
import type { GodotRTCRtpSender } from '@vue-godot/webrtc'
import { check, equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { BUS, Ear, pictures } from './media'
import { chrome, createChosenSuite, delay, performance, until, withChrome, type Session } from './session'

const heard = () => chrome<{ frequency: number; level: number }>('heard')
const isTone = async () => {
  const { frequency, level } = await heard()
  return level > -60 && Math.abs(frequency - 440) < 15
}
const isSilent = async () => (await heard()).level < -90

class Call {
  readonly ear = new Ear()
  readonly player: GodotMediaStreamPlayer
  microphone!: GodotMediaStreamTrack
  /** When the microphone ended. */
  endedAt: number | null = null
  /** The last time that the script did not run for more than two seconds: when it ran again, and when a picture came then. */
  returned: { at: number; frames: number; picture: number | null } | null = null
  private last = performance.now()
  private readonly timer = setInterval(() => this.tick(), 5)

  private constructor(readonly session: Session) {
    this.player = new GodotMediaStreamPlayer(session.stream!, { bus: BUS })
  }

  private tick(): void {
    const now = performance.now()
    if (now - this.last > 2000) this.returned = { at: now, frames: this.player.frames, picture: null }
    this.last = now
    if (this.returned && this.player.frames > this.returned.frames) this.returned.picture ??= now
  }

  static async begin(session: Session): Promise<Call> {
    await chrome('sendMedia', ['video', 'audio'])
    await session.accept()
    await session.connected()
    const call = new Call(session)
    try {
      await call.speak(session.pc.addTransceiver('audio', { direction: 'sendonly' }).sender)
      await session.offer()
      await until('picture and sound', () => call.player.frames > 30 && call.ear.times().length > 4, 30_000)
      await call.hears()
      return call
    } catch (error) {
      call.end()
      throw error
    }
  }

  /** Opens the microphone, also again after its end. */
  async speak(sender: GodotRTCRtpSender): Promise<void> {
    const stream = await new GodotMediaDevices().getUserMedia({ audio: true })
    this.microphone = stream.getAudioTracks()[0]
    this.endedAt = null
    this.microphone.addEventListener('ended', () => (this.endedAt = performance.now()))
    // Only now: the emulator ends when it gets sound while no app records.
    await chrome('playTone', true)
    await sender.replaceTrack(this.microphone)
  }

  /**
   * Waits until Chrome hears the tone, and says how long that took. The emulator sometimes takes a tone and gives silence
   * to the app, so there is a second one, for the same microphone.
   */
  async hears(): Promise<string> {
    const first = await until('the tone', isTone, 4_000).catch(() => null)
    if (first !== null) return `${first} ms`
    await chrome('playTone', true)
    return `${await until('the second tone', isTone, 4_000)} ms after a second start of the tone, and not`
  }

  /** Of the microphone, that have left. */
  async packets(): Promise<number> {
    return Number([...(await this.session.pc.getStats()).values()].find(({ type }) => type === 'outbound-rtp')?.packetsSent ?? 0)
  }

  async numbers() {
    // The ones of now, and not of up to 250 ms ago.
    await delay(300)
    const [video, audio] = [await this.session.line('video'), await this.session.line('audio')]
    return { decoded: Number(video?.framesDecoded), asked: Number(video?.pliCount), concealed: Number(audio?.concealedSamples), packets: await this.packets() }
  }

  end(): void {
    clearInterval(this.timer)
    this.player.close()
    this.ear.end()
    this.microphone?.stop()
  }
}

const withCall = (run: (call: Call) => Promise<unknown>) =>
  withChrome(async (session) => {
    const installation = installAndroid()
    let call: Call | null = null
    try {
      call = await Call.begin(session)
      return await run(call)
    } finally {
      await chrome('playTone', false)
      call?.end()
      installation.uninstall()
    }
  })

/** What the other side and the app see when the app was away for so many seconds, and that the call goes on after that. */
async function checkReturn(call: Call, seconds: number, away: () => Promise<unknown>): Promise<string> {
  const { player, session, ear } = call
  const sender = session.pc.getSenders().find(({ track }) => track === call.microphone)!
  await chrome('playTone', false)
  const before = await call.numbers()
  await away()
  await until('a new picture', () => call.returned?.picture, 10_000)
  const { at: back, picture, frames } = call.returned!
  await until('pictures that go on', () => player.frames > frames + 30, 10_000)
  await until('a beep', () => ear.times().some(({ at }) => at > back), 10_000)
  const beep = ear.times().find(({ at }) => at > back)!.at
  await until('the end of the microphone', () => call.endedAt !== null, 10_000)
  const after = await call.numbers()
  const packets = after.packets - before.packets
  equal([call.microphone.readyState, session.pc.connectionState], ['ended', 'connected'])
  await call.speak(sender)
  const tone = await call.hears()
  const text =
    `back: a new picture after ${Math.round(picture! - back)} ms, a beep after ${Math.round(beep - back)} ms; asked for ${after.asked - before.asked} key frames; ${packets} packets of the microphone in ${seconds} s; ` +
    `Chrome hears the tone ${tone} after getUserMedia() and replaceTrack(); ${pictures()} pictures in memory`
  // It sends 50 in a second.
  check(packets < seconds * 25, text)
  return text
}

export default createChosenSuite([
  [
    'a call with the microphone of the device',
    withCall(async (call) => {
      const { sampleRate, echoCancellation } = call.microphone.getSettings()
      const { level } = await heard()
      call.microphone.enabled = false
      await until('silence', isSilent)
      call.microphone.enabled = true
      await until('the tone again', isTone)
      return `${String(sampleRate)} Hz, echo cancellation ${String(echoCancellation)}, ${Math.round(level)} dB in Chrome, ${call.player.width} x ${call.player.height}`
    }),
  ],
  [
    'the call stops in the background, and goes on after the return',
    withCall(async (call) => {
      const before = await call.numbers()
      let memory: number[] = []
      let [sent, decoded] = [0, 0]
      const text = await checkReturn(call, 15, async () => {
        const frames = async () => (await chrome<Record<'video', { frames: number }>>('sent')).video.frames
        const start = await frames()
        memory = await chrome<number[]>('leaveScreen', 15)
        sent = (await frames()) - start
        decoded = (await call.numbers()).decoded - before.decoded
        check(sent > 300 && decoded < sent / 2, `${decoded} pictures decoded of ${sent}`)
      })
      const most = Math.max(...memory) - memory[0]
      check(most < 40, `the memory grew by ${most} MB`)
      return `15 s away, Chrome sent ${sent} pictures and ${decoded} were decoded, memory ${memory.join(' ')} MB; ${text}`
    }),
  ],
  [
    'the user takes a phone call in front of the app',
    withCall(async (call) => {
      const { player, session } = call
      const sender = session.pc.getSenders().find(({ track }) => track === call.microphone)!
      const focus = await requestAudioFocus({ usage: 'voice-chat' })
      await chrome('playTone', false)
      const start = performance.now()
      const states: string[] = []
      focus?.onChange((state) => states.push(`${state} after ${Math.round(performance.now() - start)} ms`))
      try {
        const [before, shown] = [await call.numbers(), player.frames]
        const inFront = await chrome<boolean[]>('phoneCall')
        const after = await call.numbers()
        const text =
          `in front while it rings, while they talk, and after it: ${inFront.join(', ')}; audio focus: ${states.join(', ')}; the script stopped: ${String(call.returned !== null)}; ` +
          `the microphone ended after ${call.endedAt && Math.round(call.endedAt - start)} ms, ${after.packets - before.packets} packets of it; ${player.frames - shown} new pictures, ` +
          `asked for ${after.asked - before.asked} key frames`
        equal(states.map((state) => state.split(' ')[0]), ['paused', 'gained'])
        // Also with the app in front Android gives the microphone to the phone.
        equal([call.microphone.readyState, session.pc.connectionState], ['ended', 'connected'])
        if (inFront.every(Boolean)) check(player.frames - shown > 100 && call.returned === null, `the picture stopped: ${text}`)
        await call.speak(sender)
        return `${text}; Chrome hears the tone ${await call.hears()} after that`
      } finally {
        focus?.release()
      }
    }),
  ],
])
