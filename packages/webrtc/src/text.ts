import { GodotTextDecoder, GodotTextEncoder } from '@vue-godot/browser'

const encoder = new GodotTextEncoder()
/** U+FEFF at the start of a text is a part of it, and not the mark of a file. */
export const textDecoder = new GodotTextDecoder('utf-8', { ignoreBOM: true })

export const encodeText = (text: string): Uint8Array => encoder.encode(text)

/** A `USVString`: half of a surrogate pair becomes U+FFFD. The JSON for the native part cannot carry it. */
export const readUnicode = (value: unknown): string =>
  textDecoder.decode(encodeText(String(value)))
