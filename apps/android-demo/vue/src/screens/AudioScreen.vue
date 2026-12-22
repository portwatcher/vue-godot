<script setup lang="ts">
import { getAudioRoute, onAudioRouteChange, requestAudioFocus, type AudioFocus } from '@vue-godot/device/audio-session'
import { startMicrophoneCapture, type MicrophoneCaptureHandle } from '@vue-godot/device/microphone-capture'
import { queryDevicePermission, requestDevicePermission } from '@vue-godot/device/permissions'
import { onBeforeUnmount, ref } from 'vue'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

const props = defineProps<CommandProps>()
const level = ref(0)
let capture: MicrophoneCaptureHandle | null = null
let focus: AudioFocus | null = null

const route = onAudioRouteChange((next) => report('route', { ...next }))

/** Record until `blocks` came, or until something ends it. */
async function record(blocks = Infinity, keepWhileInactive = false) {
  let count = 0
  let frames = 0
  let dropped = 0
  const start = Date.now()
  capture = await startMicrophoneCapture({
    keepWhileInactive,
    onBlock(block) {
      count++
      frames += block.frameCount
      dropped += block.droppedBefore
      level.value = block.level.rms
      if (count !== blocks) return
      capture?.stop()
      report('recorded', { count, frames, dropped, ms: Date.now() - start, samples: block.samples().length })
    },
    onEnd: (end) => report('capture-ended', { ...end, count }),
  })
  const { echoCancellation, noiseSuppression } = capture
  report('recording', { echoCancellation, noiseSuppression })
}

async function takeFocus() {
  focus = await requestAudioFocus({ usage: 'voice-chat' })
  report('focus', { state: focus?.state ?? 'refused' })
  focus?.onChange((state) => report('focus', { state }))
}

function stop() {
  capture?.stop()
  focus?.release()
}
onBeforeUnmount(() => {
  stop()
  route?.disconnect()
})

const run = useActions(props, {
  query: async () => report('permission', { state: await queryDevicePermission('microphone') }),
  permission: async () => report('permission', { state: await requestDevicePermission('microphone') }),
  record: () => record(50),
  'record-on': () => record(),
  'record-keep': () => record(Infinity, true),
  focus: takeFocus,
  route: () => report('route', { ...getAudioRoute() }),
  stop,
})
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <Label :text="`Level ${level.toFixed(3)}`"></Label>
    <Button @click="run('permission')">Ask for the microphone</Button>
    <Button @click="run('record-on')">Record</Button>
    <Button @click="run('focus')">Take the audio focus</Button>
    <Button @click="run('stop')">Stop</Button>
  </Div>
</template>
