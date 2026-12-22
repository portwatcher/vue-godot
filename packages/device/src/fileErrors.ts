/**
 * - `too-large`: a chosen file is larger than `maxBytes`; nothing was kept.
 * - `wrong-type`: a chosen file does not match `accept`.
 * - `unreadable`: a file cannot be opened.
 * - `no-app`: no app on the device can do this.
 * - `failed`: anything else, for example no space left.
 */
export type FileExchangeFailureReason =
  | 'too-large'
  | 'wrong-type'
  | 'unreadable'
  | 'no-app'
  | 'failed'

/** A pick, a save or a share that did not work. */
export class FileExchangeError extends Error {
  readonly reason: FileExchangeFailureReason

  constructor(reason: FileExchangeFailureReason, message: string) {
    super(message)
    this.name = 'FileExchangeError'
    this.reason = reason
    Object.setPrototypeOf(this, FileExchangeError.prototype)
  }
}

export function isFileExchangeError(value: unknown): value is FileExchangeError {
  return value instanceof FileExchangeError
}
