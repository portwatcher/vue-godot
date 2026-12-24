import { Callable, Engine } from 'godot'

/** A manifest as its exact JSON text, and the base64 signature over it. */
export interface SignedManifest {
  manifest: string
  signature: string
}

export interface AppVersion {
  /** Grows with every release. 0 without the add-on or its settings. */
  version: number
  name: string
}

export interface UpdaterState {
  /** Names the native part of the installed app. A pack fits only the same one. */
  nativeId: string
  /** The version that was installed as an app. */
  builtIn: AppVersion
  /** The version of the scripts that run now. */
  running: AppVersion
  /** Versions that did not start and are refused now. */
  failed: number[]
  /** How long the checks and the mount took at the start of the app. */
  startMs: number
}

export type UpdateVerdict =
  | 'ok'
  | 'not-newer'
  | 'other-native'
  | 'failed-before'
  | 'bad-signature'
  | 'bad-manifest'

export type UpdateFailure =
  | Exclude<UpdateVerdict, 'ok'>
  /** Another download runs, or this version has not called confirm() yet. */
  | 'busy'
  /** No connection, a wrong answer, or no new byte for 30 seconds. */
  | 'network'
  /** No space, or the file cannot be written. */
  | 'storage'
  /** The file is not the one that the manifest names. */
  | 'bad-file'

export class UpdateError extends Error {
  readonly code: UpdateFailure

  constructor(code: UpdateFailure) {
    super(`The update failed: ${code}`)
    this.name = 'UpdateError'
    this.code = code
  }
}

export function isUpdateError(error: unknown): error is UpdateError {
  return error instanceof UpdateError
}

/** The part of an AbortSignal that download() uses. */
export interface UpdateAbortSignal {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener(type: 'abort', listener: () => void): void
  removeEventListener(type: 'abort', listener: () => void): void
}

export interface DownloadOptions {
  onProgress?: (received: number, total: number) => void
  signal?: UpdateAbortSignal
}

/** The methods of addon/vuegodot_updater/updater.gd. */
interface NativeUpdater {
  state(): string
  accepts(manifest: string, signature: string): string
  download(
    url: string,
    manifest: string,
    signature: string,
    progress: Callable,
    done: Callable,
  ): void
  cancel(): void
  confirm(): void
  restart(): void
}

const SINGLETON = 'VueGodotUpdater'

function native(): NativeUpdater | null {
  return Engine.has_singleton(SINGLETON)
    ? (Engine.get_singleton(SINGLETON) as unknown as NativeUpdater)
    : null
}

function callable(handler: (...args: never[]) => void): Callable {
  return new Callable(Callable.create(handler as (...args: unknown[]) => void))
}

function abortReason(signal: UpdateAbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason
  const error = new Error('The download was cancelled')
  error.name = 'AbortError'
  return error
}

export const updater = {
  state(): UpdaterState {
    const text = native()?.state()
    if (text !== undefined) return JSON.parse(text) as UpdaterState
    const none = { version: 0, name: '' }
    return {
      nativeId: '',
      builtIn: none,
      running: none,
      failed: [],
      startMs: 0,
    }
  },

  /** Without the add-on every pack is `other-native`: only a full app fits. */
  accepts({ manifest, signature }: SignedManifest): UpdateVerdict {
    // It comes from a server.
    if (typeof manifest !== 'string' || typeof signature !== 'string') {
      return 'bad-manifest'
    }
    const verdict = native()?.accepts(manifest, signature) ?? 'other-native'
    return verdict as UpdateVerdict
  },

  /**
   * Downloads the pack, checks it and sets it as the next version. The version
   * that runs stays as it is until restart(). Rejects with an UpdateError, or
   * with the reason of the signal.
   */
  download(
    url: string,
    { manifest, signature }: SignedManifest,
    { onProgress, signal }: DownloadOptions = {},
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const target = native()
      if (!target) {
        reject(new UpdateError('other-native'))
        return
      }
      if (signal?.aborted) {
        reject(abortReason(signal))
        return
      }
      const abort = () => target.cancel()
      signal?.addEventListener('abort', abort)
      target.download(
        url,
        manifest,
        signature,
        callable((received: number, total: number) =>
          onProgress?.(received, total),
        ),
        callable((failure: string) => {
          signal?.removeEventListener('abort', abort)
          if (failure === '') resolve()
          else if (failure === 'cancelled' && signal)
            reject(abortReason(signal))
          else reject(new UpdateError(failure as UpdateFailure))
        }),
      )
    })
  },

  /** Ends the app and starts it again, with the downloaded version. */
  restart(): void {
    native()?.restart()
  },

  /**
   * Call this at every start, when the first screen works. A new version that
   * ends without it is not used again at the next start.
   */
  confirm(): void {
    native()?.confirm()
  },
}
