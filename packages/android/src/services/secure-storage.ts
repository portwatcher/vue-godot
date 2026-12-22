import { SecureStorageError } from '@vue-godot/device'
import type { SecureStorageAdapter, SecureStorageFailureReason, SecureStorageOperation } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createNativeReplies } from '../native/replies.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

function failureReason(reason: string): SecureStorageFailureReason {
  return reason === 'key-lost' || reason === 'locked' ? reason : 'failed'
}

/** Items in files that an Android Keystore key encrypts. */
export function createAndroidSecureStorage(store: string): AndroidServicePart {
  const replies = createNativeReplies()

  const request = async (operation: SecureStorageOperation, item: string, value = ''): Promise<string | null> => {
    const data = await replies.request((id) => nativeAndroid.requestSecureStorage(id, operation, store, item, value))
    const reply = nativeAndroid.readSecureStorageReply(data)
    if (reply.ok) return reply.value
    const reason = failureReason(reply.reason)
    throw new SecureStorageError(reason, operation, 0, `Secure storage ${operation} failed (${reason}): ${reply.error}`)
  }

  const adapter: SecureStorageAdapter = {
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
  }
  return { adapter, events: { 'secure-storage': replies.handleEvent } }
}
