<script setup lang="ts">
import { getAudioRoute, onAudioRouteChange, requestAudioFocus, type AudioFocus } from '@vue-godot/device/audio-session'
import { startMicrophoneCapture, type MicrophoneCaptureHandle } from '@vue-godot/device/microphone-capture'
import { queryDevicePermission, requestDevicePermission } from '@vue-godot/device/permissions'
import type { GodotMediaStream } from '@vue-godot/browser'
import { Callable, StreamPeerBuffer } from 'godot'
import { onBeforeUnmount, ref } from 'vue'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

const props = defineProps<CommandProps>()
const level = ref(0)
let capture: MicrophoneCaptureHandle | null = null
let focus: AudioFocus | null = null
let stream: GodotMediaStream | null = null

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

/** The way of the web; a Godot object collects the sound, JavaScript sees only the level. */
async function openStream(collectMs = 1000) {
  try {
    stream = (await navigator.mediaDevices.getUserMedia({ audio: true })) as unknown as GodotMediaStream
  } catch (error) {
    const { name, message } = error as Error
    return report('stream-refused', { error: name, message })
  }
  const [track] = stream.getAudioTracks()
  const collected = new StreamPeerBuffer()
  let levels = 0
  let blocks = 0
  let loudest = { rms: 0, peak: 0 }
  track.addEventListener('ended', () => report('stream-ended', { active: stream?.active }))
  report('stream', { ...track.getSettings(), label: track.label })
  const sound = track.connectAudio({
    // put_data() takes only the bytes, so the sample rate is cut off.
    target: (collected.get('put_data') as Callable).unbind(1),
    onBlock: () => void blocks++,
    onLevel(next) {
      levels++
      if (next.rms > loudest.rms) loudest = next
      level.value = next.rms
    },
  })
  setTimeout(() => {
    sound.disconnect()
    const bytes = Number(collected.get_size())
    const samples = new Int16Array(collected.data_array.to_array_buffer())
    const objectPeak = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0) / 32768
    report('stream-sound', { bytes, blocks, levels, ...loudest, objectPeak })
  }, collectMs)
}

async function takeFocus() {
  focus = await requestAudioFocus({ usage: 'voice-chat' })
  report('focus', { state: focus?.state ?? 'refused' })
  focus?.onChange((state) => report('focus', { state }))
}

function stop() {
  capture?.stop()
  stream?.getTracks().forEach((track) => track.stop())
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
  stream: () => openStream(),
  'stream-long': () => openStream(5000),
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
    <Button @click="run('stream')">Open a MediaStream</Button>
    <Button @click="run('focus')">Take the audio focus</Button>
    <Button @click="run('stop')">Stop</Button>
  </Div>
</template>
