// Plays a tone into the microphone of an emulator that runs with `-grpc <port>`.
// It uses injectAudio of the emulator, so the computer's microphone stays off.
// It also works with `-no-audio`, but an app must record: else the emulator crashes.
import http2 from 'node:http2'

const RATE = 16000

const varint = (value) => {
  const bytes = []
  for (; value > 127; value = Math.floor(value / 128)) bytes.push((value % 128) | 128)
  return Buffer.from([...bytes, value])
}
const field = (number, data) => Buffer.concat([varint(number * 8 + 2), varint(data.length), data])

/** An AudioPacket of emulator_controller.proto: 16-bit mono sound at 16 kHz. */
function packet(sound) {
  const format = Buffer.concat([Buffer.from([1 * 8]), varint(RATE), Buffer.from([3 * 8, 1])])
  const message = Buffer.concat([field(1, format), field(3, sound)])
  const head = Buffer.alloc(5)
  head.writeUInt32BE(message.length, 1)
  return Buffer.concat([head, message])
}

/**
 * 440 Hz at half of the full volume until stop(); stop() rejects when the emulator refused it. `quiet(true)` sends silence, and
 * `quiet(false)` the tone again: a new tone in its place would sometimes stay silent.
 */
export function playTone(port) {
  const session = http2.connect(`http://127.0.0.1:${port}`)
  const stream = session.request({
    ':method': 'POST',
    ':path': '/android.emulation.control.EmulatorController/injectAudio',
    'content-type': 'application/grpc',
    te: 'trailers',
  })
  let error = null
  const failed = (reason) => (error ??= reason)
  session.on('error', failed)
  stream.on('error', failed)
  const status = (headers) => {
    if (Number(headers['grpc-status'] ?? 0) !== 0) failed(new Error(`injectAudio: ${headers['grpc-status']} ${headers['grpc-message'] ?? ''}`))
  }
  stream.on('response', status)
  stream.on('trailers', status)
  stream.resume()

  const samples = RATE / 20
  let sent = 0
  let isQuiet = false
  // 50 ms each time; the emulator keeps at most 300 ms.
  const timer = setInterval(() => {
    if (error || stream.destroyed || stream.writableNeedDrain) return
    const sound = Buffer.alloc(samples * 2)
    for (let index = 0; index < samples && !isQuiet; index++) {
      sound.writeInt16LE(Math.round(16384 * Math.sin((2 * Math.PI * 440 * (sent + index)) / RATE)), index * 2)
    }
    sent += samples
    stream.write(packet(sound))
  }, 50)
  return {
    quiet(value) {
      isQuiet = value
    },
    stop() {
      clearInterval(timer)
      session.destroy()
      if (error) throw error
    },
  }
}
