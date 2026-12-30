<script setup lang="ts">
import { isUpdateError, updater, type SignedManifest } from '@vue-godot/updater'
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

/** scripts/proof-update.mjs serves it through `adb reverse`. */
const LATEST = 'http://127.0.0.1:8098/latest.json'

const props = defineProps<CommandProps>()
const state = updater.state()
const offer = shallowRef<(SignedManifest & { url: string }) | null>(null)
const message = ref('')
const progress = ref(0)
let controller: AbortController | null = null

const run = useActions(props, {
  check: async () => {
    const response = await fetch(LATEST)
    const { pack } = (await response.json()) as { pack: SignedManifest & { url: string } }
    const verdict = updater.accepts(pack)
    offer.value = verdict === 'ok' ? pack : null
    message.value = verdict === 'ok' ? 'There is a new version' : `No update: ${verdict}`
    report('update-check', { verdict })
  },
  download: async () => {
    if (!offer.value) return
    controller = new AbortController()
    let steps = 0
    message.value = 'Downloading'
    try {
      await updater.download(offer.value.url, offer.value, {
        signal: controller.signal,
        onProgress: (received, total) => {
          progress.value = received / total
          if (steps++ === 0) report('update-started')
        },
      })
      message.value = 'Ready: restart to use it'
      report('update-ready', { steps, progress: progress.value })
    } catch (error) {
      // An AbortError has a code too: a number.
      const reason = isUpdateError(error) ? error.code : (error as Error).name
      message.value = `Not downloaded: ${reason}`
      report('update-failed', { reason })
    } finally {
      controller = null
    }
  },
  cancel: () => controller?.abort(),
  restart: () => updater.restart(),
})
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <Label :text="`Installed ${state.builtIn.name}, running ${state.running.name}`"></Label>
    <Label :text="message"></Label>
    <Progress :value="progress" :max="1"></Progress>
    <Button @click="run('check')">Look for an update</Button>
    <Button @click="run('download')">Download</Button>
    <Button @click="run('cancel')">Cancel</Button>
    <Button @click="run('restart')">Restart</Button>
  </Div>
</template>
