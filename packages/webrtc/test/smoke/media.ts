/** What the suites need to see the pictures of Chrome and to hear its beeps. */
import { clearInterval, setInterval } from '@vue-godot/browser'
import { AudioEffectCapture, AudioServer, ClassDB, Engine, FileAccess, OS, type Color, type Image, type SceneTree } from 'godot'
import { isWeb, performance } from './session'

export const BUS = 'Test'
const isAndroid = OS.get_name() === 'Android'
/** The driver of Godot mixes so many samples at once: the silent one, or the one of Android, which has two such buffers. */
export const BLOCK = isAndroid ? 1024 : 4096
/** In milliseconds, from Godot to the system. How long that needs to the ear is not in it. */
const latency = () => (isAndroid ? (2 * BLOCK * 1000) / AudioServer.get_mix_rate() : 0)

export const round = (value: number) => Math.round(value * 10) / 10

/** What a command prints about this process. The array of `OS.execute()` stays empty in JavaScript. */
function ask(command: (id: number) => string): string {
  const id = OS.get_process_id()
  const file = `${OS.get_temp_dir()}/vuegodot-smoke-${id}`
  OS.execute('/bin/sh', ['-c', `${command(id)} > "${file}"`])
  return FileAccess.get_file_as_string(file)
}

/** The threads of the add-on. The system keeps some of its own for a while. Not for Windows, which has no names for this. */
export function threads(): string[] {
  // The threads are the ones of the browser.
  if (isWeb) return []
  const names = OS.get_name() !== 'macOS'
    ? ask((id) => `cat /proc/${id}/task/*/comm`).matchAll(/^(webrtc\S*)$/gm)
    : ask((id) => `sample ${id} 1 -mayDie`).matchAll(/Thread_\w+: (webrtc\S*)/g)
  return [...names].map(([, name]) => name).sort()
}
/** The ones while a video plays. On Android one more takes the pictures from the decoder. */
export const PLAYING = isWeb ? [] : ['webrtc', ...(isAndroid ? ['webrtc-pictures'] : []), 'webrtc-video']

/** The decoded pictures that are still in memory. */
export const pictures = () => Number(ClassDB.class_call_static('RtcScreen', 'count_pictures'))

/** Who runs in each frame. Without a connection, the add-on and the packages must not. */
export const perFrame = () => Number((Engine.get_main_loop() as SceneTree).process_frame.get_connections().size())

/** Notes when the beeps of Chrome are on the bus. */
export class Ear {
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
    const mixed = performance.now() - AudioServer.get_time_since_last_mix() * 1000 + latency()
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

export type Pixel = (x: number, y: number) => Color

/** Reads an image by the share of its width and of its height. */
export const reader = (image: Image): Pixel => (x, y) =>
  image.get_pixel(Math.floor(x * Number(image.get_width())), Math.floor(y * Number(image.get_height())))

/** The milliseconds of the second in which Chrome drew this picture, or null for something else. */
export function readMark(pixel: Pixel): number | null {
  const bits = Array.from({ length: 11 }, (_, index) => Number(pixel((index + 0.5) / 11, 0.08).g > 0.5))
  return bits.reduce((sum, bit) => sum ^ bit, 0) === 1 ? bits.slice(0, 10).reduce((sum, bit, index) => sum + (bit << index), 0) : null
}
