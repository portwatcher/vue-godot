// A file from an address, straight into a file of the app.
import { DirAccess, FileAccess } from 'godot'
import type { AbortSignalLike } from './adapters.js'
import { toSystemPath } from './files.js'
import type { PluginBackedDeviceAdapter } from './types.js'
import { registeredAdapter } from './utils/adapterAccess.js'

/** `network`: no connection, or it broke. `http`: the server said no. `storage`: the file cannot be written. */
export type DownloadErrorReason = 'network' | 'http' | 'storage'

const REASONS: readonly DownloadErrorReason[] = ['network', 'http', 'storage']

export class DownloadError extends Error {
  constructor(
    readonly reason: DownloadErrorReason,
    message = `The download failed (${reason}).`,
  ) {
    super(message)
    this.name = 'DownloadError'
  }
}

export interface DownloadProgress {
  received: number
  /** 0 when the server does not say it. */
  total: number
}

export interface DownloadRequest {
  url: string
  /** Where the file goes, for example `user://films/one.mp4`. It is there only when it is complete. */
  path: string
  /** For the notification of Android. By default the name of the file. */
  title?: string
  signal?: AbortSignalLike
  onProgress?: (progress: DownloadProgress) => void
}

export interface NativeDownloadRequest {
  url: string
  /** Names the download, also in a later start of the app. */
  key: string
  /** A path of the file system, in a folder that exists. */
  path: string
  title: string
  signal?: AbortSignalLike
  onProgress(progress: DownloadProgress): void
}

export interface DownloadsAdapter extends PluginBackedDeviceAdapter<'downloads'> {
  /** Joins the download that already runs for this key, also one that a former start of the app began. */
  download: (request: NativeDownloadRequest) => Promise<void>
}

export function isDownloadsAdapter(value: unknown): value is DownloadsAdapter {
  const { capability, download } = (value ?? {}) as Partial<DownloadsAdapter>
  return capability === 'downloads' && typeof download === 'function'
}

export function downloadErrorReason(value: string): DownloadErrorReason {
  return REASONS.find((reason) => reason === value) ?? 'network'
}

/**
 * Loads a file without its bytes in the memory. A phone goes on with it while the app is in the
 * background, and also after the system ended the app: call this again with the same `path` then, and it
 * joins that download. Elsewhere `fetch` loads it while the app runs.
 */
export async function downloadFile({ url, path, title, signal, onProgress = () => undefined }: DownloadRequest): Promise<void> {
  const folder = path.slice(0, path.lastIndexOf('/') + 1)
  DirAccess.make_dir_recursive_absolute(folder)
  const adapter = registeredAdapter('downloads', isDownloadsAdapter)
  if (!adapter) return fetchFile(url, path, onProgress, signal)
  return adapter.download({ url, key: path, path: toSystemPath(path), title: title ?? path.slice(folder.length), signal, onProgress })
}

async function fetchFile(url: string, path: string, onProgress: (progress: DownloadProgress) => void, signal?: AbortSignalLike): Promise<void> {
  const draft = `${path}.part`
  const response = await fetch(url, { signal: signal as AbortSignal | undefined }).catch((error: unknown) => {
    throw signal?.aborted ? error : new DownloadError('network', String(error))
  })
  if (!response.ok) throw new DownloadError('http', `The server answered ${response.status}.`)
  const file = FileAccess.open(draft, FileAccess.ModeFlags.WRITE)
  if (!file) throw new DownloadError('storage')
  const total = Number(response.headers.get('content-length')) || 0
  let received = 0
  try {
    const reader = response.body?.getReader()
    for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
      if (!file.store_buffer(part.value)) throw new DownloadError('storage')
      received += part.value.byteLength
      onProgress({ received, total })
    }
  } catch (error) {
    file.close()
    DirAccess.remove_absolute(draft)
    throw signal?.aborted || error instanceof DownloadError ? error : new DownloadError('network', String(error))
  }
  file.close()
  if (DirAccess.rename_absolute(draft, path) !== 0) throw new DownloadError('storage')
}
