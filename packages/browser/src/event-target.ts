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
  removeEventListener(type: 'abort', listener: () => void): void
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
  /** Stop listening to the `signal` option. */
  detach?: () => void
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

    const entry: Registration = { listener, once: settings?.once ?? false }
    list.push(entry)
    const signal = settings?.signal
    if (signal) {
      const onAbort = () => this._removeRegistration(type, entry)
      signal.addEventListener('abort', onAbort)
      entry.detach = () => signal.removeEventListener('abort', onAbort)
    }
    this._listenersChanged()
  }

  removeEventListener(
    type: string,
    listener: GodotEventListener | null,
    _options?: boolean | GodotAddEventListenerOptions,
  ): void {
    const entry = this._listeners
      .get(type)
      ?.find((registration) => registration.listener === listener)
    if (entry) this._removeRegistration(type, entry)
  }

  protected _hasListeners(type: string): boolean {
    return (this._listeners.get(type)?.length ?? 0) > 0
  }

  /** For subclasses: a listener was added or removed. */
  protected _listenersChanged(): void {}

  private _removeRegistration(type: string, entry: Registration): void {
    const list = this._listeners.get(type)
    const index = list ? list.indexOf(entry) : -1
    if (!list || index === -1) return
    list.splice(index, 1)
    entry.detach?.()
    this._listenersChanged()
  }

  dispatchEvent(event: GodotEvent): boolean {
    event.target = this
    event.currentTarget = this
    const list = this._listeners.get(event.type)
    // Iterate a snapshot so mutations during dispatch are safe
    for (const entry of list ? [...list] : []) {
      if (!list?.includes(entry)) continue
      if (entry.once) this._removeRegistration(event.type, entry)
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

/**
 * Sends an event as the browser does: first to the `on…` property of the
 * target, then to its listeners.
 */
export function fireEvent(target: GodotEventTarget, event: GodotEvent): void {
  event.target = target
  event.currentTarget = target
  const handler = Reflect.get(target, `on${event.type}`) as unknown
  if (typeof handler === 'function') {
    try {
      handler.call(target, event)
    } catch (error) {
      reportListenerError(error)
    }
  }
  if (!event._stopImmediate) target.dispatchEvent(event)
}
