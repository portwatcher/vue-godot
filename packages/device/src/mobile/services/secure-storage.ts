import { SecureStorageError } from '../../index.js'
import type { SecureStorageAdapter, SecureStorageFailureReason, SecureStorageOperation } from '../../index.js'
import { createNativeReplies } from '../native/replies.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

function failureReason(reason: string): SecureStorageFailureReason {
  return reason === 'key-lost' || reason === 'locked' ? reason : 'failed'
}

/** Items that the phone encrypts with a key of its own. */
export function createSecureStorage({ native, status, pluginName }: MobilePlatform, store: string): MobileServicePart {
  const replies = createNativeReplies()

  const request = async (operation: SecureStorageOperation, item: string, value = ''): Promise<string | null> => {
    const data = await replies.request((id) => native.requestSecureStorage(id, operation, store, item, value))
    const reply = native.readSecureStorageReply(data)
    if (reply.ok) return reply.value
    const reason = failureReason(reply.reason)
    throw new SecureStorageError(reason, operation, 0, `Secure storage ${operation} failed (${reason}): ${reply.error}`)
  }

  const adapter: SecureStorageAdapter = {
    capability: 'secure-storage',
    pluginName,
    getStatus: () => status('secure-storage'),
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
