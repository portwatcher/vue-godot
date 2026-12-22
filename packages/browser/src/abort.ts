// ---------------------------------------------------------------------------
// AbortController / AbortSignal for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import { createDOMException } from './dom-exception.js'
import { GodotEvent, GodotEventTarget } from './event-target.js'
import { setTimeout as setGodotTimeout } from './timing.js'

/** The event that an aborted signal dispatches. */
export interface GodotAbortEvent extends GodotEvent {
  type: 'abort'
}

export type GodotAbortHandler = (event: GodotEvent) => void

/**
 * `AbortSignal` with `abort()`, `timeout()`, and `any()`.
 */
export class GodotAbortSignal extends GodotEventTarget {
  aborted = false
  reason: unknown = undefined
  onabort: GodotAbortHandler | null = null

  /** A signal that is already aborted. */
  static abort(reason?: unknown): GodotAbortSignal {
    const signal = new GodotAbortSignal()
    signal._abort(reason)
    return signal
  }

  /** A signal that aborts with a `TimeoutError` after `milliseconds`. */
  static timeout(milliseconds: number): GodotAbortSignal {
    const delay = Number(milliseconds)
    if (!(delay >= 0) || delay === Infinity) {
      throw new TypeError(
        'AbortSignal.timeout: the delay must be a finite number that is not negative.',
      )
    }
    const signal = new GodotAbortSignal()
    setGodotTimeout(() => {
      signal._abort(createDOMException('signal timed out', 'TimeoutError'))
    }, delay)
    return signal
  }

  /** A signal that aborts with the first of `signals`, with its reason. */
  static any(signals: Iterable<GodotAbortSignal>): GodotAbortSignal {
    const sources = [...signals]
    const result = new GodotAbortSignal()
    const aborted = sources.find((source) => source.aborted)
    if (aborted) {
      result._abort(aborted.reason)
      return result
    }

    const listeners = sources.map((source) => {
      const listener = () => {
        // Release long-lived sources from this short-lived signal.
        listeners.forEach((remove) => remove())
        result._abort(source.reason)
      }
      source.addEventListener('abort', listener)
      return () => source.removeEventListener('abort', listener)
    })
    return result
  }

  /** @internal */
  _abort(reason?: unknown): void {
    if (this.aborted) return
    this.aborted = true
    this.reason =
      reason === undefined
        ? createDOMException('signal is aborted without reason', 'AbortError')
        : reason

    const event = new GodotEvent('abort')
    event.target = this
    try {
      this.onabort?.(event)
    } catch {
      // Same rule as dispatchEvent(): a failing handler stops nothing.
    }
    this.dispatchEvent(event)
  }

  throwIfAborted(): void {
    if (this.aborted) {
      throw this.reason
    }
  }
}

export class GodotAbortController {
  readonly signal = new GodotAbortSignal()

  abort(reason?: unknown): void {
    this.signal._abort(reason)
  }
}
