import { SecureStorageError } from '@vue-godot/device'
import type { SecureStorageAdapter, SecureStorageFailureReason, SecureStorageOperation } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { androidStatus } from '../status.js'

export interface AndroidSecureStorage {
  adapter: SecureStorageAdapter
  handleEvent(data: unknown): void
}

function failureReason(reason: string): SecureStorageFailureReason {
  return reason === 'key-lost' || reason === 'locked' ? reason : 'failed'
}

/** Items in files that an Android Keystore key encrypts. */
export function createAndroidSecureStorage(store: string): AndroidSecureStorage {
  let nextId = 1
  const pending = new Map<number, (data: unknown) => void>()

  const request = (operation: SecureStorageOperation, item: string, value = ''): Promise<string | null> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, (data) => {
        const reply = nativeAndroid.readSecureStorageReply(data)
        if (reply.ok) {
          resolve(reply.value)
          return
        }
        const reason = failureReason(reply.reason)
        reject(new SecureStorageError(reason, operation, 0, `Secure storage ${operation} failed (${reason}): ${reply.error}`))
      })
      nativeAndroid.requestSecureStorage(id, operation, store, item, value)
    })

  return {
    adapter: {
      capability: 'secure-storage',
      pluginName: ANDROID_PLUGIN_NAME,
      getStatus: () => androidStatus('secure-storage'),
      getItem: (key) => request('read', key),
      async setItem(key, value) {
        await request('write', key, value)
      },
      async removeItem(key) {
        await request('delete', key)
      },
    },
    handleEvent(data) {
      const { id } = nativeAndroid.readSecureStorageReply(data)
      const settle = pending.get(id)
      pending.delete(id)
      settle?.(data)
    },
  }
}
