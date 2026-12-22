// ---------------------------------------------------------------------------
// File polyfill for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import { GodotBlob, type GodotBlobPart } from './blob.js'

export type GodotFilePart = GodotBlobPart

export interface GodotFilePropertyBag {
  type?: string
  lastModified?: number
}

/**
 * `File` implementation backed by `GodotBlob`.
 */
export class GodotFile extends GodotBlob {
  readonly name: string
  readonly lastModified: number
  readonly webkitRelativePath = ''

  constructor(
    parts: Iterable<GodotFilePart>,
    fileName: string,
    options: GodotFilePropertyBag = {},
  ) {
    super(parts, { type: options.type })
    this.name = String(fileName)
    this.lastModified = options.lastModified ?? Date.now()
  }

  get [Symbol.toStringTag](): string {
    return 'File'
  }
}
