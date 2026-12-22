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
  /** `<input type="file">`. An empty list or null means that the user picked nothing. */
  pickFiles?(input: HTMLInputElement): Promise<readonly unknown[] | null>
  /** `date`, `time`, `datetime-local`, `month` and `week`, in the format of `value`. Null keeps the old value. */
  pickDate?(input: HTMLInputElement): Promise<string | null>
  /** Replaces the built-in palette of `<input type="color">`. */
  pickColor?(input: HTMLInputElement): Promise<string | null>
}
