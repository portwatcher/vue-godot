import { readBoolean, readString } from '../../native.js'
import type { PushAdapter, PushMessage, PushToken } from '../../push.js'
import { createSubscribers } from '../native/subscribers.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

/** Opened messages that wait for the first handler. */
const MAX_WAITING = 16

interface Waiting {
  resolve(token: PushToken): void
  reject(error: Error): void
}

function readToken(data: unknown): PushToken {
  return {
    type: readString(data, 'service') === 'apns' ? 'apns' : 'fcm',
    value: readString(data, 'token'),
    environment: readString(data, 'environment') === 'development' ? 'development' : 'production',
  }
}

function readMessage(data: unknown): PushMessage {
  const { id = '', title = '', body = '', data: values = {} } = JSON.parse(readString(data, 'message')) as Partial<PushMessage>
  return { id, title, body, data: values }
}

export function createPush({ native, status, pluginName }: MobilePlatform): MobileServicePart {
  const tokens = createSubscribers<PushToken>()
  const messages = createSubscribers<PushMessage>()
  const opened = createSubscribers<PushMessage>()
  const early: PushMessage[] = []
  let openedHandlers = 0
  let waiting: Waiting[] = []
  let last = ''

  const adapter: PushAdapter = {
    capability: 'push',
    pluginName,
    getStatus: () => status('push'),
    readToken: () =>
      new Promise((resolve, reject) => {
        waiting.push({ resolve, reject })
        if (waiting.length === 1) native.requestPushToken()
      }),
    subscribeToken: (handler) => tokens.add(handler),
    subscribeMessage: (handler) => messages.add(handler),
    subscribeOpened(handler) {
      const subscription = opened.add(handler)
      openedHandlers += 1
      for (const message of early.splice(0)) handler(message)
      let connected = true
      return {
        disconnect() {
          if (connected) openedHandlers -= 1
          connected = false
          subscription.disconnect()
        },
      }
    },
  }
  return {
    adapter,
    events: {
      'push-token'(data) {
        const asked = waiting
        waiting = []
        if (!readBoolean(data, 'ok')) {
          for (const { reject } of asked) reject(new Error(readString(data, 'error', 'The phone got no push token.')))
          return
        }
        const token = readToken(data)
        const changed = last !== '' && last !== token.value
        last = token.value
        for (const { resolve } of asked) resolve(token)
        if (changed || asked.length === 0) tokens.emit(token)
      },
      'push-message': (data) => messages.emit(readMessage(data)),
      'push-opened'(data) {
        const message = readMessage(data)
        if (openedHandlers > 0) return opened.emit(message)
        early.push(message)
        if (early.length > MAX_WAITING) early.shift()
      },
    },
  }
}
