import type { NotificationAdapter } from '../../adapters.js'
import { createDeviceCapabilityError } from '../../errors.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

const DEFAULT_CHANNEL = 'default'

export function createNotifications({ native, setup, status, pluginName }: MobilePlatform): MobileServicePart {
  let shown = 0
  let defaultChannelReady = false

  const adapter: NotificationAdapter = {
    capability: 'notifications',
    pluginName,
    getStatus: () => status('notifications'),
    async notify(title, { id, channel = DEFAULT_CHANNEL, body = '', openUrl = '' } = {}) {
      if (channel === DEFAULT_CHANNEL && !defaultChannelReady) {
        native.setNotificationChannel({ id: DEFAULT_CHANNEL, name: 'Notifications' })
        defaultChannelReady = true
      }
      const name = id ?? `${Date.now()}-${shown++}`
      if (!native.showNotification({ id: name, channel, title, body, openUrl })) {
        throw createDeviceCapabilityError('permission-denied', 'notifications', {
          message: 'The user has turned off the notifications of this app.',
        })
      }
    },
    async cancel(id) {
      native.cancelNotification(id)
    },
    async setChannel(channel) {
      // Works before the user has allowed notifications.
      if (!setup.isServiceOn('notifications')) {
        const { message } = status('notifications')
        throw createDeviceCapabilityError('export-misconfiguration', 'notifications', { message })
      }
      native.setNotificationChannel(channel)
      if (channel.id === DEFAULT_CHANNEL) defaultChannelReady = true
    },
  }
  return { adapter }
}
