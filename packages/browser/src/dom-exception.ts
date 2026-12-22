// ---------------------------------------------------------------------------
// DOMException for hosts that do not provide one
// ---------------------------------------------------------------------------

// Names that still have a legacy numeric code.
const LEGACY_CODES: Record<string, number> = {
  IndexSizeError: 1,
  HierarchyRequestError: 3,
  WrongDocumentError: 4,
  InvalidCharacterError: 5,
  NoModificationAllowedError: 7,
  NotFoundError: 8,
  NotSupportedError: 9,
  InUseAttributeError: 10,
  InvalidStateError: 11,
  SyntaxError: 12,
  InvalidModificationError: 13,
  NamespaceError: 14,
  InvalidAccessError: 15,
  TypeMismatchError: 17,
  SecurityError: 18,
  NetworkError: 19,
  AbortError: 20,
  URLMismatchError: 21,
  QuotaExceededError: 22,
  TimeoutError: 23,
  InvalidNodeTypeError: 24,
  DataCloneError: 25,
}

export class GodotDOMException extends Error {
  readonly name: string

  constructor(message = '', name = 'Error') {
    super(message)
    this.name = String(name)
  }

  get [Symbol.toStringTag](): string {
    return 'DOMException'
  }

  get code(): number {
    return LEGACY_CODES[this.name] ?? 0
  }
}

type DOMExceptionConstructor = new (message?: string, name?: string) => Error

/** Create the host's `DOMException` when it has one, else the polyfill. */
export function createDOMException(message: string, name: string): Error {
  const g: Record<string, unknown> = globalThis
  const HostDOMException = g['DOMException']
  return typeof HostDOMException === 'function'
    ? new (HostDOMException as DOMExceptionConstructor)(message, name)
    : new GodotDOMException(message, name)
}
