const RATE = 16000

/** A WAV data URI: tone bursts with the rhythm of speech, for the echo check. */
export function createToneUri(seconds: number): string {
  const count = RATE * seconds
  const bytes = new Uint8Array(44 + count * 2)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string) => {
    for (let index = 0; index < value.length; index++) bytes[at + index] = value.charCodeAt(index)
  }
  text(0, 'RIFF')
  view.setUint32(4, 36 + count * 2, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, RATE, true)
  view.setUint32(28, RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, count * 2, true)
  for (let index = 0; index < count; index++) {
    const time = index / RATE
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 2 * time))
    const pitch = 160 + 40 * Math.sin(2 * Math.PI * 0.5 * time)
    let value = 0
    for (let harmonic = 1; harmonic <= 8; harmonic++) value += Math.sin(2 * Math.PI * pitch * harmonic * time) / harmonic
    view.setInt16(44 + index * 2, value * syllable * 9000, true)
  }
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `data:audio/wav;base64,${btoa(binary)}`
}
