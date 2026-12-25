// ---------------------------------------------------------------------------
// MessageEvent for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import type { GodotBlob } from './blob.js'
import { GodotEvent } from './event-target.js'

/** The default type of `data` is the one of a WebSocket message. */
export class GodotMessageEvent<
  Data = string | ArrayBuffer | GodotBlob,
> extends GodotEvent {
  readonly data: Data
  readonly origin: string
  readonly lastEventId: string = ''
  readonly source = null
  /** Always empty: a port cannot be transferred. */
  readonly ports: readonly never[] = []

  constructor(type: string, init: { data: Data; origin?: string }) {
    super(type)
    this.data = init.data
    this.origin = init.origin ?? ''
  }
}
