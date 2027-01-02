// ---------------------------------------------------------------------------
// HTTP on a thread of the runtime
// ---------------------------------------------------------------------------
// `GodotJavaScriptHttp` of godot-js-runtime looks up names, connects, encrypts,
// unpacks gzip, and keeps connections open for the next request. Nothing of that
// takes time of a frame: the script only gets the results.
// ---------------------------------------------------------------------------

import { Callable, ClassDB, PackedByteArray } from 'godot'
import { packedStringArrayToStrings } from '@vue-godot/device'
import type { GodotAbortSignal } from './abort.js'
import { GodotHeaders } from './headers.js'
import {
  networkError,
  type HttpExchange,
  type ResponseHead,
} from './http-exchange.js'
import { ReadableStream } from './streams.js'
import type { GodotURL } from './url.js'

/** The native class. The README of godot-js-runtime describes it. */
interface NativeHttp {
  send(
    host: string,
    port: number,
    tls: boolean,
    method: number,
    path: string,
    headers: string[],
    body: PackedByteArray,
  ): number
  get_head(id: number): { get(index: number): unknown }
  read(id: number): PackedByteArray
  drop(id: number): void
  connect(signal: 'changed', listener: Callable): void
}

const CLASS = 'GodotJavaScriptHttp'
const STAGE_DONE = 2
const STAGE_FAILED = 3

/** What the worker said of a request. It knows nothing of who reads it. */
interface Transfer {
  readonly id: number
  head: ResponseHead | null
  isDone: boolean
  error: TypeError | null
  /** The end of the body, once the worker has forgotten the request. */
  rest: Uint8Array | null
  /** Somebody waits for the next news. */
  wake: (() => void) | null
}

const transfers = new Map<number, Transfer>()

/** Closes the connection of a response whose body nobody can read any more. */
const unread = new FinalizationRegistry<number>(drop)

let worker: NativeHttp | null | undefined

/** The object that connects since the start, when the project asks for it. */
const takeEarly = () =>
  ClassDB.class_has_method(CLASS, 'take_early')
    ? ClassDB.class_call_static(CLASS, 'take_early')
    : null

/** `null` on the Web, and with an older runtime. */
export function getHttpWorker(): NativeHttp | null {
  if (worker === undefined) {
    worker = ClassDB.class_exists(CLASS)
      ? ((takeEarly() ?? ClassDB.instantiate(CLASS)) as unknown as NativeHttp)
      : null
    worker?.connect('changed', new Callable((id, stage, error) => onChanged(Number(id), Number(stage), String(error))))
  }
  return worker
}

function drop(id: number): void {
  if (transfers.delete(id)) worker?.drop(id)
}

function readBytes(id: number): Uint8Array {
  return new Uint8Array(worker!.read(id).to_array_buffer())
}

function onChanged(id: number, stage: number, error: string): void {
  const transfer = transfers.get(id)
  if (!transfer) return
  if (stage === STAGE_FAILED) {
    transfer.error = networkError(error)
    transfers.delete(id)
  } else {
    if (!transfer.head) {
      const head = worker!.get_head(id)
      transfer.head = {
        status: Number(head.get(0)),
        headers: GodotHeaders.fromGodotArray(
          packedStringArrayToStrings(
            head.get(1) as Parameters<typeof packedStringArrayToStrings>[0],
          ),
        ),
      }
    }
    if (stage === STAGE_DONE) {
      transfer.isDone = true
      transfer.rest = readBytes(id)
      drop(id)
    }
  }
  const { wake } = transfer
  transfer.wake = null
  wake?.()
}

const news = (transfer: Transfer): Promise<void> =>
  new Promise((resolve) => {
    transfer.wake = resolve
  })

export class WorkerExchange implements HttpExchange {
  private _transfer: Transfer | null = null
  private _onAbort: (() => void) | null = null

  constructor(
    private readonly _worker: NativeHttp,
    private readonly _url: GodotURL,
    private readonly _signal: GodotAbortSignal | undefined,
  ) {}

  async start(
    method: number,
    headers: GodotHeaders,
    body: Uint8Array | null,
  ): Promise<ResponseHead> {
    const { protocol, hostname, port, pathname, search } = this._url
    const isHttps = protocol === 'https:'
    const id = this._worker.send(
      // HTTPClient wants an IPv6 address without its brackets.
      hostname.replace(/^\[|\]$/g, ''),
      port ? parseInt(port, 10) : isHttps ? 443 : 80,
      isHttps,
      method,
      (pathname || '/') + search,
      headers.toGodotArray(),
      body ? PackedByteArray.fromTypedArray(body) : new PackedByteArray(),
    )
    const transfer: Transfer = {
      id,
      head: null,
      isDone: false,
      error: null,
      rest: null,
      wake: null,
    }
    this._transfer = transfer
    transfers.set(id, transfer)
    this._listen(() => this.close())
    await news(transfer)
    if (transfer.error) throw transfer.error
    return transfer.head!
  }

  takeBody(onRead: () => void): Uint8Array | ReadableStream<Uint8Array> {
    const transfer = this._transfer!
    if (transfer.isDone) {
      this.close()
      return transfer.rest!
    }
    const body = new ReadableStream<Uint8Array>(
      {
        start: (controller) =>
          this._listen(() => {
            this.close()
            controller.error(this._signal?.reason)
          }),
        pull: async (controller) => {
          onRead()
          while (!transfer.error) {
            const bytes = transfer.rest ?? readBytes(transfer.id)
            if (bytes.byteLength > 0) controller.enqueue(bytes)
            if (transfer.isDone) {
              this.close()
              controller.close()
            }
            if (transfer.isDone || bytes.byteLength > 0) return
            await news(transfer)
          }
          this.close()
          controller.error(transfer.error)
        },
        cancel: () => {
          onRead()
          this.close()
        },
      },
      { highWaterMark: 0 },
    )
    unread.register(body, transfer.id)
    return body
  }

  close(): void {
    this._listen(null)
    if (this._transfer) drop(this._transfer.id)
  }

  private _listen(onAbort: (() => void) | null): void {
    if (this._onAbort) {
      this._signal?.removeEventListener('abort', this._onAbort)
    }
    this._onAbort = onAbort
    if (onAbort) this._signal?.addEventListener('abort', onAbort)
  }
}
