import type { GodotMediaStream } from '@vue-godot/browser'
import { GodotMediaStreamPlayer } from '@vue-godot/browser/media-player'
import { Time } from 'godot'
import type { Platform } from '../platform.js'

export interface StreamPlayerOptions {
  /** The audio bus. Default `Master`. */
  bus?: string
}

/**
 * `platform.playStream` for Godot. The audio players are below the root of the scene tree and not in a window, so the sound
 * goes on when the element moves to another window and the old one closes.
 */
export function createStreamPlayer({ bus }: StreamPlayerOptions = {}): NonNullable<Platform['playStream']> {
  return (stream, onEnd, onFrame) => {
    const player = new GodotMediaStreamPlayer(stream as GodotMediaStream, { bus, video: onFrame !== undefined, onFrame, onEnded: onEnd })
    player.paused = true
    let played = 0
    let since: number | null = null
    const now = (): number => Number(Time.get_ticks_msec()) / 1000
    const position = (): number => (since === null ? played : played + now() - since)
    return {
      ready: player.ready,
      duration: Infinity,
      get position() {
        return position()
      },
      get texture() {
        return player.texture
      },
      get width() {
        return player.width
      },
      get height() {
        return player.height
      },
      get frames() {
        return player.frames
      },
      play: (from) => {
        played = from
        since = now()
        player.paused = false
      },
      stop: () => {
        played = position()
        since = null
        player.paused = true
      },
      set: (volume) => {
        player.volume = volume
      },
      release: () => player.close(),
    }
  }
}
