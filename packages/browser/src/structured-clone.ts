// ---------------------------------------------------------------------------
// structuredClone() for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import { GodotBlob } from './blob.js'
import { createDOMException } from './dom-exception.js'

export interface GodotStructuredSerializeOptions {
  transfer?: readonly ArrayBuffer[]
}

const ERROR_CONSTRUCTORS: Record<string, new (message?: string) => Error> = {
  Error,
  EvalError,
  RangeError,
  ReferenceError,
  SyntaxError,
  TypeError,
  URIError,
}

type TransferableBuffer = ArrayBuffer & { transfer?: () => ArrayBuffer }

function cloneFailure(value: unknown): Error {
  let text: string
  try {
    text = typeof value === 'symbol' ? value.toString() : `${value}`
  } catch {
    text = Object.prototype.toString.call(value)
  }
  return createDOMException(`${text} could not be cloned.`, 'DataCloneError')
}

class Cloner {
  private readonly _seen = new Map<object, unknown>()

  constructor(private readonly _transfer: ReadonlySet<ArrayBuffer>) {}

  clone(value: unknown): unknown {
    if (typeof value === 'symbol' || typeof value === 'function') {
      throw cloneFailure(value)
    }
    if (typeof value !== 'object' || value === null) return value
    // Shared and circular references stay shared in the copy.
    if (this._seen.has(value)) return this._seen.get(value)
    return this._cloneObject(value)
  }

  private _remember<T>(value: object, copy: T): T {
    this._seen.set(value, copy)
    return copy
  }

  private _cloneObject(value: object): unknown {
    // Vue proxies and other wrappers keep the built-in tag of their target.
    const tag = Object.prototype.toString.call(value).slice(8, -1)

    if (Array.isArray(value)) {
      const copy = this._remember(value, new Array<unknown>(value.length))
      for (const key of Object.keys(value)) {
        copy[key as unknown as number] = this.clone(
          value[key as unknown as number],
        )
      }
      return copy
    }
    if (value instanceof ArrayBuffer) {
      return this._remember(value, this._cloneBuffer(value))
    }
    if (ArrayBuffer.isView(value)) return this._cloneView(value)
    if (value instanceof Map) {
      const copy = this._remember(value, new Map<unknown, unknown>())
      for (const [key, item] of [...value]) {
        copy.set(this.clone(key), this.clone(item))
      }
      return copy
    }
    if (value instanceof Set) {
      const copy = this._remember(value, new Set<unknown>())
      for (const item of [...value]) copy.add(this.clone(item))
      return copy
    }
    if (value instanceof Error) return this._cloneError(value)
    if (value instanceof Date) {
      return this._remember(value, new Date(value.getTime()))
    }
    if (value instanceof RegExp) {
      return this._remember(value, new RegExp(value.source, value.flags))
    }
    // A Blob is immutable, so the copy can be the same object.
    if (value instanceof GodotBlob) return value
    if (/^(?:Boolean|Number|String|BigInt)$/.test(tag)) {
      return this._remember(value, Object(value.valueOf()))
    }
    if (tag !== 'Object' || typeof value === 'function') {
      throw cloneFailure(value)
    }

    const copy = this._remember(value, {} as Record<string, unknown>)
    for (const key of Object.keys(value)) {
      copy[key] = this.clone((value as Record<string, unknown>)[key])
    }
    return copy
  }

  private _cloneBuffer(buffer: TransferableBuffer): ArrayBuffer {
    if (!this._transfer.has(buffer)) return buffer.slice(0)
    if (typeof buffer.transfer !== 'function') {
      throw createDOMException(
        'This runtime cannot transfer an ArrayBuffer.',
        'DataCloneError',
      )
    }
    return buffer.transfer()
  }

  private _cloneView(view: ArrayBufferView): unknown {
    // Read the geometry first: a transfer detaches the original buffer.
    const { byteOffset, byteLength } = view
    const length = (view as Uint8Array).length as number | undefined
    const buffer = this.clone(view.buffer)
    const Constructor = view.constructor as new (
      buffer: unknown,
      byteOffset: number,
      length: number,
    ) => unknown
    return this._remember(
      view,
      new Constructor(buffer, byteOffset, length ?? byteLength),
    )
  }

  private _cloneError(error: Error): Error {
    const Constructor = Object.prototype.hasOwnProperty.call(
      ERROR_CONSTRUCTORS,
      error.name,
    )
      ? ERROR_CONSTRUCTORS[error.name]
      : Error
    const copy = this._remember(error, new Constructor(error.message))
    const define = (key: 'cause' | 'stack', value: unknown) =>
      Object.defineProperty(copy, key, {
        value,
        writable: true,
        configurable: true,
      })
    define('stack', error.stack)
    if ('cause' in error) {
      define('cause', this.clone((error as { cause: unknown }).cause))
    }
    return copy
  }
}

/**
 * Deep copy with the structured clone algorithm: cycles, `Map`, `Set`, `Date`,
 * `RegExp`, typed arrays, and errors. Functions and symbols throw a
 * `DataCloneError`.
 */
export function structuredClone<T>(
  value: T,
  options?: GodotStructuredSerializeOptions,
): T {
  const transfer = new Set(options?.transfer ?? [])
  const copy = new Cloner(transfer).clone(value) as T
  return copy
}
