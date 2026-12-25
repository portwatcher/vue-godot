import type { HTMLInputElement } from './elements.js'

/** A picture as the engine takes it, in at least the size that was asked for. */
export interface LoadedImage {
  /** A Godot `Texture2D`. */
  texture: object
  /** Size of the source, before it was made smaller. */
  width: number
  height: number
  /** The element does not show the picture any more, so a cache may drop it. */
  release(): void
}

/** One sound, ready to play. */
export interface LoadedAudio {
  /** Seconds. */
  readonly duration: number
  /** Seconds. Only read while the sound plays. */
  readonly position: number
  play(from: number): void
  /** Stops without calling `onEnd`. */
  stop(): void
  /** `volume` is linear, 0 to 1. `rate` also changes the pitch, unless the platform can do better. */
  set(volume: number, rate: number): void
  release(): void
}

/** A `MediaStream` that plays. A stopped one keeps its picture, and goes on with the newest one. */
export interface PlayingStream extends LoadedAudio {
  /** Resolves when there is something to see or to hear. */
  readonly ready: Promise<void>
  /** A Godot `Texture2D`, the same one for all pictures. Null while there is none. */
  readonly texture: object | null
  /** Of the picture, in pixels. */
  readonly width: number
  readonly height: number
  /** How many pictures there were. */
  readonly frames: number
}

export interface Size {
  width: number
  height: number
}

/**
 * What the DOM cannot do alone. Every member is optional: without one, the
 * element stays silent or uses its built-in way.
 */
export interface Platform {
  /**
   * Loads and decodes a picture. `fit` gets the size of the source and gives the size in physical
   * pixels that the page shows, or null for the full size. It rejects when there is no picture.
   */
  loadImage?(url: string, fit: (source: Size) => Size | null): Promise<LoadedImage>
  /** Loads a sound for `Audio` and `<audio>`. `onEnd` runs when it reached its end. It rejects when it cannot be played. */
  loadAudio?(url: string, onEnd: () => void): Promise<LoadedAudio>
  /**
   * Plays the `srcObject` of `<video>` and `<audio>`, stopped at first. `onEnd` runs when the last track has ended. `onFrame`
   * runs for each new picture, and when `texture` comes or goes. Without it only the sound plays. The `duration` is `Infinity`.
   */
  playStream?(stream: object, onEnd: () => void, onFrame?: () => void): PlayingStream
  /** `<input type="file">`. An empty list or null means that the user picked nothing. A picker that fails counts as cancelled. */
  pickFiles?(input: HTMLInputElement): Promise<readonly unknown[] | null>
  /** `date`, `time`, `datetime-local`, `month` and `week`, in the format of `value`. Null keeps the old value. */
  pickDate?(input: HTMLInputElement): Promise<string | null>
  /** Replaces the built-in palette of `<input type="color">`. */
  pickColor?(input: HTMLInputElement): Promise<string | null>
}
