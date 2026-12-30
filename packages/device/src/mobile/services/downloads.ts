import { DownloadError, downloadErrorReason } from '../../downloads.js'
import type { DownloadsAdapter, NativeDownloadRequest } from '../../downloads.js'
import { readBoolean, readNumber, readString } from '../../native.js'
import { abortReason } from '../native/abort.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

interface RunningDownload {
  onProgress: NativeDownloadRequest['onProgress']
  settle(data: unknown): void
}

/** Files that the system loads, also while the app does not run. */
export function createDownloads({ native, status, pluginName }: MobilePlatform): MobileServicePart {
  const running = new Map<number, RunningDownload>()
  let nextId = 1

  const adapter: DownloadsAdapter = {
    capability: 'downloads',
    pluginName,
    getStatus: () => status('downloads'),
    download({ url, key, path, title, signal, onProgress }) {
      if (signal?.aborted) return Promise.reject(abortReason(signal))
      const id = nextId++
      return new Promise((resolve, reject) => {
        const finish = (): void => {
          running.delete(id)
          signal?.removeEventListener('abort', onAbort)
        }
        const onAbort = (): void => {
          finish()
          native.cancelDownload(id)
          reject(signal && abortReason(signal))
        }
        signal?.addEventListener('abort', onAbort)
        running.set(id, {
          onProgress,
          settle(data) {
            finish()
            if (readBoolean(data, 'ok')) resolve()
            else reject(new DownloadError(downloadErrorReason(readString(data, 'reason')), readString(data, 'error') || undefined))
          },
        })
        native.startDownload(id, { url, key, path, title })
      })
    },
  }
  return {
    adapter,
    events: {
      download: (data) => running.get(readNumber(data, 'id'))?.settle(data),
      'download-progress': (data) => {
        for (const { id, received, total } of native.readDownloads(data)) running.get(id)?.onProgress({ received, total })
      },
    },
  }
}
