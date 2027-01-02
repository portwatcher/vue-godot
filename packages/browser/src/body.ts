// ---------------------------------------------------------------------------
// Fetch body handling shared by Request and Response
// ---------------------------------------------------------------------------

import { GodotBlob } from './blob.js'
import { GodotTextDecoder, GodotTextEncoder, toUint8Array } from './encoding.js'
import { GodotFormData } from './form-data.js'
import type { GodotHeaders } from './headers.js'
import { isReadableStream, ReadableStream } from './streams.js'
import { GodotURLSearchParams } from './url-search-params.js'
import { concatBytes } from './utf8.js'

/**
 * A body that came as a string. `text()` and `json()` give it back without a
 * conversion to bytes, which is slow in an interpreter. A clone shares it.
 *
 * @internal
 */
export class TextSource {
  readonly text: string

  constructor(text: string) {
    this.text = text.toWellFormed()
  }

  bytes(): Uint8Array {
    return new GodotTextEncoder().encode(this.text)
  }
}

/**
 * Bytes that nobody else has, so the body takes them without a copy.
 *
 * @internal
 */
export class ByteSource {
  constructor(readonly bytes: Uint8Array) {}
}

export type GodotBodyInit =
  | string
  | ArrayBuffer
  | ArrayBufferView
  | GodotBlob
  | GodotFormData
  | GodotURLSearchParams
  | ReadableStream<Uint8Array>
  | TextSource
  | ByteSource

/** A body that can be read more than once, because it is not a stream. */
type BodySource = Uint8Array | GodotBlob | GodotFormData | TextSource

interface ExtractedBody {
  source: BodySource | null
  stream: ReadableStream<Uint8Array> | null
  type: string | null
}

const EMPTY_BODY: ExtractedBody = { source: null, stream: null, type: null }

/** The specification's "extract a body": copy the data, find its type. */
function extractBody(body: GodotBodyInit | null | undefined): ExtractedBody {
  if (body === null || body === undefined) return EMPTY_BODY
  if (body instanceof TextSource) {
    return { source: body, stream: null, type: null }
  }
  if (body instanceof ByteSource) {
    return { source: body.bytes, stream: null, type: null }
  }
  if (body instanceof GodotBlob) {
    return { source: body, stream: null, type: body.type || null }
  }
  if (body instanceof GodotFormData) {
    const source = body.clone()
    return { source, stream: null, type: source._getMultipartContentType() }
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return { source: toUint8Array(body).slice(), stream: null, type: null }
  }
  if (isReadableStream(body)) {
    if (body.locked) {
      throw new TypeError('The body stream is locked or already read.')
    }
    return { source: null, stream: body, type: null }
  }
  return {
    source: new TextSource(String(body)),
    stream: null,
    type:
      body instanceof GodotURLSearchParams
        ? 'application/x-www-form-urlencoded;charset=UTF-8'
        : 'text/plain;charset=UTF-8',
  }
}

/** The Fetch standard accepts only `Uint8Array` chunks. */
export function checkBodyChunk(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk
  throw new TypeError('A body stream must contain Uint8Array chunks.')
}

async function readStream(
  stream: ReadableStream<Uint8Array>,
): Promise<ArrayBuffer> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) return concatBytes(chunks)
    chunks.push(checkBodyChunk(value))
  }
}

export async function bodyInitToArrayBuffer(
  body: GodotBodyInit,
): Promise<ArrayBuffer> {
  const { source, stream } = extractBody(body)
  if (stream) return readStream(stream)
  return source ? sourceToArrayBuffer(source) : new ArrayBuffer(0)
}

function sourceToArrayBuffer(source: BodySource): Promise<ArrayBuffer> {
  if (source instanceof GodotFormData) return source._toMultipartArrayBuffer()
  if (source instanceof GodotBlob) return source.arrayBuffer()
  const bytes = source instanceof TextSource ? source.bytes() : source.slice()
  return Promise.resolve(bytes.buffer as ArrayBuffer)
}

/**
 * The fetch `Body` mixin. `body` is created only when something reads it, so
 * `.json()` on a buffered body does not go through a stream.
 */
export abstract class GodotBody {
  readonly headers: GodotHeaders

  private _source: BodySource | null
  private _stream: ReadableStream<Uint8Array> | null
  private _used = false
  private _teed = false

  constructor(headers: GodotHeaders, body: GodotBodyInit | null | undefined) {
    this.headers = headers
    const { source, stream, type } = extractBody(body)
    this._source = source
    this._stream = stream
    if (type !== null && !headers.has('content-type')) {
      headers.set('content-type', type)
    }
  }

  /** The body as a stream, or `null` when there is no body. */
  get body(): ReadableStream<Uint8Array> | null {
    // The source stays: a request with a known body has a length, and it can
    // follow a redirect, also after somebody looked at `body`.
    if (this._stream === null && this._source !== null) {
      this._stream = this._createSourceStream(this._source)
    }
    return this._stream
  }

  get bodyUsed(): boolean {
    return this._used
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    this._assertUnused()
    const { _source: source, _stream: stream } = this
    if (source === null && stream === null) return new ArrayBuffer(0)
    this._used = true
    if (stream) return readStream(stream)
    return source ? sourceToArrayBuffer(source) : new ArrayBuffer(0)
  }

  async bytes(): Promise<Uint8Array> {
    return new Uint8Array(await this.arrayBuffer())
  }

  async text(): Promise<string> {
    if (this._source instanceof TextSource && this._stream === null) {
      this._assertUnused()
      this._used = true
      return this._source.text.replace(/^\uFEFF/, '')
    }
    return new GodotTextDecoder().decode(await this.arrayBuffer())
  }

  async json(): Promise<unknown> {
    return JSON.parse(await this.text())
  }

  async blob(): Promise<GodotBlob> {
    const type = this.headers.get('content-type') ?? ''
    return GodotBlob._fromBuffer(await this.arrayBuffer(), type)
  }

  /** @internal A consumer of the original stream started to read. */
  _markUsed(): void {
    // After a clone, the original stream feeds both branches, so a read from
    // it no longer says which one was used.
    if (!this._teed) this._used = true
  }

  /** @internal True when the body can be read only once. */
  _isStreamBody(): boolean {
    return this._source === null && this._stream !== null
  }

  /** Split the body for a clone. A buffered body is shared, not copied. */
  protected _teeBody(): GodotBodyInit | null {
    this._assertUnused()
    if (this._source !== null) return this._source
    if (this._stream === null) return null
    const [own, copy] = this._stream.tee()
    this._stream = own
    this._teed = true
    return copy
  }

  /** Take the body for another request. A stream moves, so it is used here. */
  protected _takeBody(): GodotBodyInit | null {
    this._assertUnused()
    if (this._source !== null) return this._source
    if (this._stream !== null) this._used = true
    return this._stream
  }

  private _assertUnused(): void {
    if (this._used || this._stream?.locked) {
      throw new TypeError('Body has already been consumed.')
    }
  }

  private _createSourceStream(source: BodySource): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>(
      {
        // With no read-ahead, the first pull means that somebody reads.
        pull: async (controller) => {
          this._markUsed()
          const bytes = new Uint8Array(await sourceToArrayBuffer(source))
          if (bytes.byteLength > 0) controller.enqueue(bytes)
          controller.close()
        },
        cancel: () => this._markUsed(),
      },
      { highWaterMark: 0 },
    )
  }
}
