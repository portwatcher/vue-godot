<script setup lang="ts">
import { hapticFeedback, type HapticKind } from '@vue-godot/device/haptics'
import { getNetworkState, onNetworkChange } from '@vue-godot/device/network'
import { readDeviceOrientation, startSensor, type MotionSensor } from '@vue-godot/device/sensors'
import { getColorScheme, getPreferredLocales, onAppStateChange, onColorSchemeChange, setKeepScreenOn } from '@vue-godot/device/system'
import { onBeforeUnmount } from 'vue'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

const props = defineProps<CommandProps>()
const kinds: HapticKind[] = ['tick', 'click', 'heavy', 'confirm', 'reject', 'long-press']
const subscriptions = [
  onNetworkChange((state) => report('network', { ...state })),
  onColorSchemeChange((scheme) => report('scheme', { scheme })),
  onAppStateChange((event) => report('app-state', { ...event })),
]
let gyroscope: MotionSensor | null = null
let rotation: MotionSensor | null = null

function stopSensors() {
  gyroscope?.stop()
  rotation?.stop()
}
onBeforeUnmount(() => {
  stopSensors()
  setKeepScreenOn(false)
  for (const subscription of subscriptions) subscription?.disconnect()
})

const onLine = (event: Event) => report('browser-network', { type: event.type, onLine: navigator.onLine })
addEventListener('online', onLine)
addEventListener('offline', onLine)
onBeforeUnmount(() => {
  removeEventListener('online', onLine)
  removeEventListener('offline', onLine)
})

const run = useActions(props, {
  system: () => report('system', { locales: getPreferredLocales(), scheme: getColorScheme() }),
  network: () => report('network', { ...getNetworkState() }),
  'keep-on': () => setKeepScreenOn(true),
  'keep-off': () => setKeepScreenOn(false),
  haptics: () => report('haptics', { results: kinds.map(hapticFeedback) }),
  sensors: async () => {
    gyroscope = await startSensor('gyroscope')
    rotation = await startSensor('rotation-vector')
    report('sensors', { gyroscope: gyroscope !== null, rotation: rotation !== null })
  },
  'read-sensors': () =>
    report('values', { gyroscope: gyroscope?.read(), rotation: rotation?.read(), orientation: readDeviceOrientation() }),
  'stop-sensors': stopSensors,
})
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <Button @click="run('system')">Languages and color scheme</Button>
    <Button @click="run('network')">Network</Button>
    <Button v-for="kind in kinds" :key="kind" @click="hapticFeedback(kind)">{{ `Haptic: ${kind}` }}</Button>
    <Button @click="run('sensors')">Start the sensors</Button>
    <Button @click="run('read-sensors')">Read the sensors</Button>
  </Div>
</template>
