// ---------------------------------------------------------------------------
// One HTTP request and its response
// ---------------------------------------------------------------------------

import type { GodotAbortSignal } from './abort.js'
import type { GodotHeaders } from './headers.js'
import type { ReadableStream } from './streams.js'

export interface ResponseHead {
  status: number
  headers: GodotHeaders
}

export interface HttpExchange {
  /** Sends the request. Resolves when the head of the response is there. */
  start(
    method: number,
    headers: GodotHeaders,
    body: Uint8Array | ReadableStream<Uint8Array> | null,
  ): Promise<ResponseHead>
  /**
   * The body of the response: its bytes when they are all there, or else a
   * stream. `onRead` runs on the first read of the stream.
   */
  takeBody(onRead: () => void): Uint8Array | ReadableStream<Uint8Array>
  close(): void
}

/**
 * Browsers report every network failure with this message, and retry logic in
 * web libraries depends on it. The specific reason is in `cause`.
 */
export function networkError(reason: string): TypeError {
  const error: TypeError & { cause?: unknown } = new TypeError(
    'Failed to fetch',
  )
  error.cause = new Error(reason)
  return error
}

/**
 * Settle with `work`, or reject as soon as `signal` aborts. The polling loops
 * also check the signal, to close the connection.
 */
export function abortable<T>(
  signal: GodotAbortSignal | undefined,
  work: Promise<T>,
): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort)
    const settle = () => signal.removeEventListener('abort', onAbort)
    work.then(
      (value) => {
        settle()
        resolve(value)
      },
      (error) => {
        settle()
        reject(error)
      },
    )
  })
}
