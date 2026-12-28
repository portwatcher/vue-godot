import { FileExchangeError } from '../../index.js'
import type { FileExchangeFailureReason, FilesAdapter, ShareAdapter } from '../../index.js'
import { toSystemPath } from '../../files.js'
import { createSerialQueue, readBoolean, readString } from '../../native.js'
import { createNativeReplies } from '../native/replies.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

const REASONS: readonly FileExchangeFailureReason[] = ['too-large', 'wrong-type', 'unreadable', 'no-app']

/** Pick and save files, and the share sheet: one system screen at a time. */
export function createFiles({ native, status, pluginName }: MobilePlatform): MobileServicePart[] {
  const replies = createNativeReplies()
  const oneByOne = createSerialQueue()

  const request = (send: (id: number) => void): Promise<unknown> =>
    oneByOne(async () => {
      const data = await replies.request(send)
      if (readBoolean(data, 'ok')) return data
      const reason = REASONS.find((entry) => entry === readString(data, 'reason')) ?? 'failed'
      throw new FileExchangeError(reason, readString(data, 'error') || `The file request failed (${reason}).`)
    })

  const files: FilesAdapter = {
    capability: 'files',
    pluginName,
    getStatus: () => status('files'),
    async pickFiles({ accept = '', multiple = false, maxBytes = 0, source = 'auto' }) {
      const data = await request((id) => native.pickFiles(id, { accept, multiple, maxBytes, source }))
      return native.readPickedFiles(data)
    },
    async saveFile(options) {
      const data = await request((id) => native.saveFile(id, options))
      const location = readString(data, 'location')
      return { saved: readBoolean(data, 'saved'), ...(location ? { location } : {}) }
    },
  }

  const share: ShareAdapter = {
    capability: 'share',
    pluginName,
    getStatus: () => status('share'),
    async share({ title = '', text = '', url = '', files: paths = [] }) {
      const content = { title, text: [text, url].filter((part) => part !== '').join('\n'), files: paths.map(toSystemPath) }
      if (content.text === '' && paths.length === 0) throw new TypeError('share() needs a text, an address or files.')
      await request((id) => native.share(id, content))
    },
  }

  return [{ adapter: files, events: { files: replies.handleEvent } }, { adapter: share }]
}
