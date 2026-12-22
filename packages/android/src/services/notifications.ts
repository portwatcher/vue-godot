import { createDeviceCapabilityError } from '@vue-godot/device'
import type { NotificationAdapter } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { isServiceOn } from '../settings.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

const DEFAULT_CHANNEL = 'default'

let shown = 0
let defaultChannelReady = false

const adapter: NotificationAdapter = {
  capability: 'notifications',
  pluginName: ANDROID_PLUGIN_NAME,
  getStatus: () => androidStatus('notifications'),
  async notify(title, { id, channel = DEFAULT_CHANNEL, body = '', openUrl = '' } = {}) {
    if (channel === DEFAULT_CHANNEL && !defaultChannelReady) {
      nativeAndroid.setNotificationChannel({ id: DEFAULT_CHANNEL, name: 'Notifications' })
      defaultChannelReady = true
    }
    const name = id ?? `${Date.now()}-${shown++}`
    if (!nativeAndroid.showNotification({ id: name, channel, title, body, openUrl })) {
      throw createDeviceCapabilityError('permission-denied', 'notifications', {
        message: 'The user has turned off the notifications of this app.',
      })
    }
  },
  async cancel(id) {
    nativeAndroid.cancelNotification(id)
  },
  async setChannel(channel) {
    // Works before the user has allowed notifications.
    if (!isServiceOn('notifications')) {
      const { message } = androidStatus('notifications')
      throw createDeviceCapabilityError('export-misconfiguration', 'notifications', { message })
    }
    nativeAndroid.setNotificationChannel(channel)
    if (channel.id === DEFAULT_CHANNEL) defaultChannelReady = true
  },
}

export const androidNotifications: AndroidServicePart = { adapter }
