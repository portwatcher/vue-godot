import { type AudioStream, AudioStreamMP3, AudioStreamOggVorbis, AudioStreamPlayer, AudioStreamWAV, Callable, Node, PackedByteArray, ResourceLoader } from 'godot'
import type { LoadedAudio, Platform } from '../platform.js'
import { download, hasBytes, localPath, readFile } from './files.js'

export interface AudioLoaderOptions {
  /** Maps the address of a sound, for example `/click.mp3` to `res://assets/click.mp3`. */
  resolve?(url: string): string
  /** The audio bus. Default `Master`. */
  bus?: string
}

/** MP3, Ogg Vorbis and WAV, told by the bytes. Godot has no decoder for AAC and Opus. */
function decode(bytes: Uint8Array): AudioStream | null {
  const data = PackedByteArray.fromTypedArray(bytes)
  if (hasBytes(bytes, 0, 0x4f, 0x67, 0x67, 0x53)) return AudioStreamOggVorbis.load_from_buffer(data)
  if (hasBytes(bytes, 0, 0x52, 0x49, 0x46, 0x46) && hasBytes(bytes, 8, 0x57, 0x41, 0x56, 0x45)) return AudioStreamWAV.load_from_buffer(data)
  // An ID3 tag, or the sync bits of a frame of layer III. AAC has layer 0.
  if (hasBytes(bytes, 0, 0x49, 0x44, 0x33) || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)) return AudioStreamMP3.load_from_buffer(data)
  return null
}

/** `platform.loadAudio` for Godot. The players become children of `parent`, which has to be in the scene tree. */
export function createAudioLoader(parent: Node, { resolve = (url) => url, bus = 'Master' }: AudioLoaderOptions = {}): NonNullable<Platform['loadAudio']> {
  return async (url, onEnd) => {
    const path = localPath(resolve(url))
    let stream: AudioStream | null
    if (path.startsWith('res://') && ResourceLoader.exists(path)) stream = ResourceLoader.load(path) as AudioStream | null
    else {
      const bytes = /^(res|user):/.test(path) ? readFile(path) : (await download(path)).bytes
      stream = bytes && decode(bytes)
    }
    const duration = stream?.get_length() ?? 0
    if (!stream || !duration) throw new Error('The sound has no format that Godot can play')
    // Only a sound that runs has a player. A page can forget its `Audio` at any time, and nobody would free the node.
    let player: AudioStreamPlayer | null = null
    let [volume, rate] = [1, 1]
    const apply = (): void => {
      if (!player) return
      player.volume_linear = volume
      player.pitch_scale = rate
    }
    const stop = (): void => {
      const old = player
      player = null
      old?.stop()
      old?.queue_free()
    }
    const start = (): AudioStreamPlayer => {
      const made = new AudioStreamPlayer()
      made.stream = stream
      made.bus = bus
      parent.add_child(made)
      made.connect('finished', new Callable(() => {
        onEnd()
        // A loop has started it again.
        if (player === made && !made.is_playing()) stop()
      }))
      return made
    }
    return {
      duration,
      get position() {
        return player?.get_playback_position() ?? 0
      },
      play: (from) => {
        player ??= start()
        apply()
        player.play(from)
      },
      stop,
      set: (newVolume, newRate) => {
        ;[volume, rate] = [newVolume, newRate]
        apply()
      },
      release: stop,
    } satisfies LoadedAudio
  }
}
