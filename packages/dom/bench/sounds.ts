// Sounds without a sound, made here, so the tests need no files.

/** 16 bit, mono, 8 kHz. */
export function silentWave(seconds: number): Uint8Array {
  const size = seconds * 16000
  const view = new DataView(new ArrayBuffer(44 + size))
  const text = (at: number, value: string): void => [...value].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, 36 + size, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 8000, true)
  view.setUint32(28, 16000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, size, true)
  return new Uint8Array(view.buffer)
}

/** Empty frames of MPEG 1 layer III: 128 kbit/s, 44.1 kHz, mono. Each has 1,152 samples. */
export function silentMp3(seconds: number): Uint8Array {
  const size = 417
  const count = Math.ceil((seconds * 44100) / 1152)
  const bytes = new Uint8Array(size * count)
  for (let index = 0; index < count; index++) bytes.set([0xff, 0xfb, 0x90, 0xc4], index * size)
  return bytes
}
