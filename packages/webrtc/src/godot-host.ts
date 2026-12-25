/** The native part inside Godot: the class `RtcConnection` of the add-on. */
import { GodotTextDecoder } from '@vue-godot/browser'
import {
  Callable,
  ClassDB,
  Engine,
  FileAccess,
  OS,
  PackedByteArray,
  ProjectSettings,
  SceneTree,
  type RefCounted,
} from 'godot'
import type {
  Frames,
  Host,
  NativeConnection,
  NativeEvent,
  NativeMessage,
} from './native.js'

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
  close(): void
}

/** The add-on is in the project and works on this platform. */
export function hasNativePart(): boolean {
  return ClassDB.class_exists(CLASS_NAME)
}

function open(): NativeConnection {
  // SAFETY: the class comes from the add-on, so the typings of Godot do not know it.
  const native = ClassDB.instantiate(CLASS_NAME) as unknown as RtcConnection
  const decoder = new GodotTextDecoder()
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
          // A String of Godot ends at a NUL, so text with one comes as bytes.
          data: typeof data === 'string' ? data : binary ? bytes() : decoder.decode(bytes()),
        })
      }
      return result
    },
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

export const godotHost: Host = { open, everyFrame, certificates }
