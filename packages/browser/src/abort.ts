// ---------------------------------------------------------------------------
// AbortController / AbortSignal for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import { createDOMException } from './dom-exception.js'
import {
  GodotEvent,
  GodotEventTarget,
  reportListenerError,
} from './event-target.js'
import { setTimeout as setGodotTimeout } from './timing.js'

/** The event that an aborted signal dispatches. */
export interface GodotAbortEvent extends GodotEvent {
  type: 'abort'
}

export type GodotAbortHandler = (event: GodotEvent) => void

/** Orders aborts, for the reason of `any()`. */
let abortCount = 0

/**
 * `AbortSignal` with `abort()`, `timeout()`, and `any()`.
 */
export class GodotAbortSignal extends GodotEventTarget {
  private _aborted = false
  private _reason: unknown = undefined
  private _order = 0
  private _onabort: GodotAbortHandler | null = null
  /** The signals of `any()`. */
  private _sources: readonly GodotAbortSignal[] = []
  private _detachSources: (() => void) | null = null

  get aborted(): boolean {
    return this._aborted || this._abortedSource() !== undefined
  }

  get reason(): unknown {
    return this._aborted ? this._reason : this._abortedSource()?.reason
  }

  get onabort(): GodotAbortHandler | null {
    return this._onabort
  }

  set onabort(handler: GodotAbortHandler | null) {
    this._onabort = handler
    this._listenersChanged()
  }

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
    // Signals of another any() stand for their own sources.
    const sources = [...signals].flatMap((signal) =>
      signal._sources.length > 0 ? signal._sources : [signal],
    )
    const result = new GodotAbortSignal()
    result._sources = sources
    const aborted = result._abortedSource()
    if (aborted) result._abort(aborted.reason)
    return result
  }

  /** The source that aborted first. */
  private _abortedSource(): GodotAbortSignal | undefined {
    let first: GodotAbortSignal | undefined
    for (const source of this._sources) {
      if (source._aborted && (!first || source._order < first._order)) {
        first = source
      }
    }
    return first
  }

  /**
   * Listen to the sources only while somebody listens here, so that a source
   * that lives as long as the app does not collect every signal made from it.
   */
  protected _listenersChanged(): void {
    if (this._sources.length === 0) return
    const isObserved =
      !this._aborted && (this._onabort !== null || this._hasListeners('abort'))
    if (!isObserved) {
      this._detachSources?.()
      this._detachSources = null
    } else if (!this._detachSources) {
      const onAbort = () => this._abort(this._abortedSource()?.reason)
      const { _sources: sources } = this
      sources.forEach((source) => source.addEventListener('abort', onAbort))
      this._detachSources = () =>
        sources.forEach((source) =>
          source.removeEventListener('abort', onAbort),
        )
    }
  }

  /** @internal */
  _abort(reason?: unknown): void {
    if (this._aborted) return
    this._aborted = true
    this._order = ++abortCount
    this._reason =
      reason === undefined
        ? createDOMException('signal is aborted without reason', 'AbortError')
        : reason

    const event = new GodotEvent('abort')
    event.target = this
    try {
      this._onabort?.call(this, event)
    } catch (error) {
      reportListenerError(error)
    }
    this.dispatchEvent(event)
    this._listenersChanged()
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
