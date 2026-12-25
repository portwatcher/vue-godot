/** The native part inside Godot: the class `RtcConnection` of the add-on. */
import {
  Callable,
  ClassDB,
  Engine,
  FileAccess,
  OS,
  PackedByteArray,
  ProjectSettings,
  SceneTree,
  type AudioStream,
  type RefCounted,
  type Texture2D,
  type Vector2i,
} from 'godot'
import type { DeviceAudioOutput } from '@vue-godot/device'
import type {
  Frames,
  Host,
  NativeConnection,
  NativeEvent,
  NativeMessage,
  NativeScreen,
  NativeSpeaker,
} from './native.js'
import { textDecoder } from './text.js'

const CLASS_NAME = 'RtcConnection'
const CERTIFICATES_SETTING = 'network/tls/certificate_bundle_override'

interface GodotArray {
  size(): number
  get(index: number): unknown
}

/** The native class. The README has a table of the methods. */
interface RtcConnection extends RefCounted {
  command(json: string): boolean
  send(key: number, binary: boolean, data: PackedByteArray): void
  take_events(): GodotArray
  show(mid: string, screen: RtcScreen): void
  play(mid: string, speaker: RtcSpeaker): void
  get_microphone(mid: string): Callable
  close(): void
}

interface RtcScreen extends RefCounted {
  get_texture(): Texture2D
  get_size(): Vector2i
  update(show: boolean): boolean
  follow(speaker: RtcSpeaker | null): void
  set_delay(milliseconds: number): void
  close(): void
}

interface RtcSpeaker extends AudioStream {
  set_delay(milliseconds: number): void
  close(): void
}

// SAFETY: the classes come from the add-on, so the typings of Godot do not know them.
const instantiate = <T>(name: string): T => ClassDB.instantiate(name) as unknown as T

class Screen implements NativeScreen {
  readonly native = instantiate<RtcScreen>('RtcScreen')
  readonly texture = this.native.get_texture()
  width = 0
  height = 0

  update(show = true): boolean {
    if (!this.native.update(show)) return false
    const size = this.native.get_size()
    this.width = Number(size.x)
    this.height = Number(size.y)
    return true
  }

  follow(sound: DeviceAudioOutput | null): void {
    this.native.follow(sound instanceof Speaker ? sound.native : null)
  }

  setDelay(delay: number): void {
    this.native.set_delay(delay)
  }

  close(): void {
    this.native.close()
    this.width = this.height = 0
  }
}

class Speaker implements NativeSpeaker {
  readonly native = instantiate<RtcSpeaker>('RtcSpeaker')

  readonly stream = this.native

  setDelay(delay: number): void {
    this.native.set_delay(delay)
  }

  close(): void {
    this.native.close()
  }
}

/** The add-on is in the project and works on this platform. */
export function hasNativePart(): boolean {
  return ClassDB.class_exists(CLASS_NAME)
}

function open(): NativeConnection {
  const native = instantiate<RtcConnection>(CLASS_NAME)
  return {
    command(command) {
      if (!native.command(JSON.stringify(command))) {
        throw new Error(`The native part refused the command ${command.op}.`)
      }
    },
    send(key, binary, data) {
      native.send(key, binary, PackedByteArray.fromTypedArray(data))
    },
    take() {
      const events = native.take_events()
      const result: (NativeEvent | NativeMessage)[] = []
      for (let index = 0; index < events.size(); index++) {
        const event = events.get(index)
        if (typeof event === 'string') {
          result.push(JSON.parse(event) as NativeEvent)
          continue
        }
        // A message: the key of the channel, whether it is binary, and the data.
        const binary = events.get(++index)
        const data = events.get(++index)
        const bytes = () => new Uint8Array((data as PackedByteArray).to_array_buffer())
        result.push({
          key: Number(event),
          // A String of Godot ends at a NUL and drops U+FEFF at its start, so such texts come as bytes.
          data: typeof data === 'string' ? data : binary ? bytes() : textDecoder.decode(bytes()),
        })
      }
      return result
    },
    show(mid, screen) {
      if (screen instanceof Screen) native.show(mid, screen.native)
    },
    play(mid, speaker) {
      if (speaker instanceof Speaker) native.play(mid, speaker.native)
    },
    // Without JavaScript in between.
    speak: (mid) => native.get_microphone(mid),
    close: () => native.close(),
  }
}

/** The system's authorities and the ones of the project setting, which Godot's own TLS uses too. */
function certificates(): string {
  const file = String(ProjectSettings.get_setting(CERTIFICATES_SETTING, '') ?? '')
  const own = file ? FileAccess.get_file_as_string(file) : ''
  return `${OS.get_system_ca_certificates()}\n${own}`
}

function everyFrame(callback: () => void): Frames {
  const tree: unknown = Engine.get_main_loop()
  if (!(tree instanceof SceneTree)) {
    throw new Error('RTCPeerConnection needs a SceneTree as the main loop.')
  }
  const callable = new Callable(callback)
  tree.process_frame.connect(callable)
  return {
    again: () => callable.call_deferred(),
    stop: () => tree.process_frame.disconnect(callable),
  }
}

export const godotHost: Host = {
  open,
  openScreen: () => new Screen(),
  openSpeaker: () => new Speaker(),
  everyFrame,
  certificates,
}
