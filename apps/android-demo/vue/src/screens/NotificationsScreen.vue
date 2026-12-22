<script setup lang="ts">
import { openAppSettings, requestDevicePermission } from '@vue-godot/device/permissions'
import { cancelNativeNotification, setNotificationChannel, showNativeNotification } from '@vue-godot/device/system'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

const props = defineProps<CommandProps>()
const run = useActions(props, {
  permission: async () => report('permission', { state: await requestDevicePermission('notifications') }),
  show: async () => {
    await setNotificationChannel({ id: 'chat', name: 'Chat', description: 'New messages', importance: 'high' })
    await showNativeNotification('Demo message', { id: 'demo', channel: 'chat', body: 'Tap to open', openUrl: 'vgdemo://chat/7#last' })
    report('notified')
  },
  cancel: async () => {
    await cancelNativeNotification('demo')
    report('cancelled')
  },
  settings: () => report('settings', { opened: openAppSettings() }),
})
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <Button @click="run('permission')">Allow notifications</Button>
    <Button @click="run('show')">Show a notification</Button>
    <Button @click="run('cancel')">Remove it</Button>
    <Button @click="run('settings')">Settings of the app</Button>
  </Div>
</template>
