import { AudioStreamPlayer3D, AudioStreamWAV, PackedByteArray } from 'godot'

/** A tone in a 3D scene that starts by itself and does not end. Tests read its loudness. */
export function hummingPlayer(): AudioStreamPlayer3D {
  const stream = new AudioStreamWAV()
  stream.data = PackedByteArray.fromTypedArray(Uint8Array.from({ length: 8000 }, (_, at) => (at % 40 < 20 ? 60 : 196)))
  stream.mix_rate = 8000
  stream.loop_mode = AudioStreamWAV.LoopMode.LOOP_FORWARD
  stream.loop_end = 8000
  const player = new AudioStreamPlayer3D()
  player.stream = stream
  player.autoplay = true
  return player
}
