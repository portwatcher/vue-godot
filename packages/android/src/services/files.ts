import { FileExchangeError } from '@vue-godot/device'
import type { FileExchangeFailureReason, FilesAdapter, ShareAdapter } from '@vue-godot/device'
import { toSystemPath } from '@vue-godot/device/files'
import { readBoolean, readString } from '@vue-godot/device/native'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createNativeReplies, createSerialQueue } from '../native/replies.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

const REASONS: readonly FileExchangeFailureReason[] = ['too-large', 'wrong-type', 'unreadable', 'no-app']

/** Pick and save files, and the share sheet: one system screen at a time. */
export function createAndroidFiles(): AndroidServicePart[] {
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
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('files'),
    async pickFiles({ accept = '', multiple = false, maxBytes = 0, source = 'auto' }) {
      const data = await request((id) => nativeAndroid.pickFiles(id, { accept, multiple, maxBytes, source }))
      return nativeAndroid.readPickedFiles(data)
    },
    async saveFile(options) {
      const data = await request((id) => nativeAndroid.saveFile(id, options))
      const location = readString(data, 'location')
      return { saved: readBoolean(data, 'saved'), ...(location ? { location } : {}) }
    },
  }

  const share: ShareAdapter = {
    capability: 'share',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('share'),
    async share({ title = '', text = '', url = '', files: paths = [] }) {
      const content = { title, text: [text, url].filter((part) => part !== '').join('\n'), files: paths.map(toSystemPath) }
      if (content.text === '' && paths.length === 0) throw new TypeError('share() needs a text, an address or files.')
      await request((id) => nativeAndroid.share(id, content))
    },
  }

  return [{ adapter: files, events: { files: replies.handleEvent } }, { adapter: share }]
}
