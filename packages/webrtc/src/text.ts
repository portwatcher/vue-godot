import { GodotTextDecoder, GodotTextEncoder } from '@vue-godot/browser'

const encoder = new GodotTextEncoder()
const decoder = new GodotTextDecoder()

export const encodeText = (text: string): Uint8Array => encoder.encode(text)

/** A `USVString`: half of a surrogate pair becomes U+FFFD. The JSON for the native part cannot carry it. */
export const readUnicode = (value: unknown): string =>
  decoder.decode(encodeText(String(value)))
