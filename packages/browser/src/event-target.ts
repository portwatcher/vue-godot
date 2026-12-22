// ---------------------------------------------------------------------------
// Minimal EventTarget implementation for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------
// Provides a spec-aligned EventTarget that can be subclassed or used
// standalone. Also exposes a lightweight GodotEvent base class.
//
// Used by:
//   • GodotHistory — dispatches PopStateEvent on the global event target
//   • installBrowserAPIs — patches addEventListener / removeEventListener /
//     dispatchEvent onto globalThis so that libraries relying on
//     `window.addEventListener('popstate', …)` work out of the box.
// ---------------------------------------------------------------------------

/**
 * Minimal `Event`-compatible base class.
 *
 * Subclass for richer event types like `PopStateEvent`.
 */
export class GodotEvent {
  readonly type: string
  readonly cancelable: boolean
  defaultPrevented = false
  target: unknown = null
  currentTarget: unknown = null

  /** @internal */
  _stopImmediate = false

  constructor(type: string, init?: { cancelable?: boolean }) {
    this.type = type
    this.cancelable = init?.cancelable ?? false
  }

  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true
  }

  stopPropagation(): void {
    // Events do not propagate between targets here.
  }

  stopImmediatePropagation(): void {
    this._stopImmediate = true
  }
}

/** Browsers report an exception in a listener and go on. */
export function reportListenerError(error: unknown): void {
  console.error(
    'Uncaught exception in an event listener:',
    error instanceof Error ? `${error}\n${error.stack ?? ''}` : error,
  )
}

type ListenerFunction = (event: GodotEvent) => void

export interface GodotEventListenerObject {
  handleEvent(event: GodotEvent): void
}

export type GodotEventListener = ListenerFunction | GodotEventListenerObject

interface AbortSignalLike {
  readonly aborted: boolean
  addEventListener(type: 'abort', listener: () => void): void
}

export interface GodotAddEventListenerOptions {
  capture?: boolean
  once?: boolean
  passive?: boolean
  signal?: AbortSignalLike
}

interface Registration {
  listener: GodotEventListener
  once: boolean
}

/**
 * Minimal `EventTarget`-compatible class.
 *
 * Supports function and `handleEvent` listeners and the `once` and `signal`
 * options. There is no event tree, so `capture` has no effect.
 */
export class GodotEventTarget {
  private _listeners = new Map<string, Registration[]>()

  addEventListener(
    type: string,
    listener: GodotEventListener | null,
    options?: boolean | GodotAddEventListenerOptions,
  ): void {
    if (!listener) return
    const settings = typeof options === 'object' ? options : undefined
    if (settings?.signal?.aborted) return

    let list = this._listeners.get(type)
    if (!list) {
      list = []
      this._listeners.set(type, list)
    }
    // Prevent duplicate registrations (same-type same-listener)
    if (list.some((entry) => entry.listener === listener)) return

    list.push({ listener, once: settings?.once ?? false })
    settings?.signal?.addEventListener('abort', () => {
      this.removeEventListener(type, listener)
    })
  }

  removeEventListener(
    type: string,
    listener: GodotEventListener | null,
    _options?: boolean | GodotAddEventListenerOptions,
  ): void {
    const list = this._listeners.get(type)
    if (!list) return
    const idx = list.findIndex((entry) => entry.listener === listener)
    if (idx !== -1) list.splice(idx, 1)
  }

  dispatchEvent(event: GodotEvent): boolean {
    event.target = this
    event.currentTarget = this
    const list = this._listeners.get(event.type)
    // Iterate a snapshot so mutations during dispatch are safe
    for (const entry of list ? [...list] : []) {
      if (!list?.includes(entry)) continue
      if (entry.once) this.removeEventListener(event.type, entry.listener)
      try {
        if (typeof entry.listener === 'function') {
          entry.listener.call(this, event)
        } else {
          entry.listener.handleEvent(event)
        }
      } catch (error) {
        // One failing listener must not stop the others.
        reportListenerError(error)
      }
      if (event._stopImmediate) break
    }
    event.currentTarget = null
    return !event.defaultPrevented
  }
}
