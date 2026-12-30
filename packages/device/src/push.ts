// Messages of a server, through Firebase on Android and APNs on iOS.
import type { DeviceSubscription } from './adapters.js'
import type { PluginBackedDeviceAdapter } from './types.js'
import { registeredAdapter, requireAdapter } from './utils/adapterAccess.js'

/** The address of this installation. The system can change it, so listen to `onPushTokenChange()` too. */
export interface PushToken {
  type: 'fcm' | 'apns'
  value: string
  /** The server of Apple that knows the token. Always `production` for `fcm`. */
  environment: 'production' | 'development'
}

export interface PushMessage {
  id: string
  /** Empty when Android showed the notification while the app did not run. */
  title: string
  body: string
  /** What the server added. Firebase gives only strings. Another app can make such a message: check it like a link. */
  data: Record<string, unknown>
}

export type PushTokenHandler = (token: PushToken) => void
export type PushMessageHandler = (message: PushMessage) => void

export interface PushAdapter extends PluginBackedDeviceAdapter<'push'> {
  readToken: () => Promise<PushToken>
  subscribeToken: (handler: PushTokenHandler) => DeviceSubscription
  subscribeMessage: (handler: PushMessageHandler) => DeviceSubscription
  /** Keeps the messages until the first handler is there. */
  subscribeOpened: (handler: PushMessageHandler) => DeviceSubscription
}

export function isPushAdapter(value: unknown): value is PushAdapter {
  const { capability, readToken, subscribeToken, subscribeMessage, subscribeOpened } = (value ?? {}) as Partial<PushAdapter>
  return capability === 'push' && [readToken, subscribeToken, subscribeMessage, subscribeOpened].every((method) => typeof method === 'function')
}

export function getRegisteredPushAdapter(): PushAdapter | null {
  return registeredAdapter('push', isPushAdapter)
}

/** It asks the user nothing: `requestDevicePermission('notifications')` lets the system show the messages. */
export async function getPushToken(): Promise<PushToken> {
  return (await requireAdapter('push', isPushAdapter)).readToken()
}

/** null where the platform has no push messages. */
export function onPushTokenChange(handler: PushTokenHandler): DeviceSubscription | null {
  return getRegisteredPushAdapter()?.subscribeToken(handler) ?? null
}

/** A message that came while the app runs. The system shows it as well. */
export function onPushMessage(handler: PushMessageHandler): DeviceSubscription | null {
  return getRegisteredPushAdapter()?.subscribeMessage(handler) ?? null
}

/** The user pressed the notification of a message, also one that started the app. */
export function onPushOpened(handler: PushMessageHandler): DeviceSubscription | null {
  return getRegisteredPushAdapter()?.subscribeOpened(handler) ?? null
}
