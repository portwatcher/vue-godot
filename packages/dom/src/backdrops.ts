import type { BackdropRequest, ElementHost } from '@vue-godot/css'
import type { Document } from './document.js'
import { absoluteUrl, reportError } from './env.js'
import type { LoadedImage, Size } from './platform.js'

interface Entry {
  /** The last request. It wants the most pixels, so answers to older ones do not count. */
  request: BackdropRequest
  picture: LoadedImage | null
}

/** Loads the pictures of `background-image` for the engine, which knows when a box shows one. */
export class Backdrops {
  private readonly entries = new Map<number, Entry>()

  constructor(private readonly document: Document, private readonly host: ElementHost) {
    host.onBackdrop = (request) => this.ask(request)
  }

  private ask(request: BackdropRequest): void {
    const { id, url, width, height } = request
    const known = this.entries.get(id)
    if (url === null) {
      this.entries.delete(id)
      this.host.setBackdrop(id, null, 0, 0)
      known?.picture?.release()
      return
    }
    const { loadImage } = this.document.platform
    if (!loadImage) return
    const entry = known ?? { request, picture: null }
    entry.request = request
    this.entries.set(id, entry)
    const fit = (source: Size): Size | null => {
      if (!width || !height) return null
      const scale = Math.max(width / source.width, height / source.height)
      return { width: source.width * scale, height: source.height * scale }
    }
    loadImage(absoluteUrl(url), fit).then((picture) => {
      if (this.entries.get(id) !== entry || entry.request !== request) return picture.release()
      const old = entry.picture
      entry.picture = picture
      this.host.setBackdrop(id, picture.texture, picture.width, picture.height)
      old?.release()
    }, reportError)
  }

  /** The document leaves the host. */
  clear(): void {
    this.host.onBackdrop = null
    for (const { picture } of this.entries.values()) picture?.release()
    this.entries.clear()
  }
}
