<script setup lang="ts">
import { leaveApp, onBack } from '@vue-godot/device/back'
import { onBeforeUnmount, ref } from 'vue'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

const props = defineProps<CommandProps>()
const dialog = ref(false)
const progress = ref(0)
let steps = 0

const subscription = onBack(
  () => {
    if (!dialog.value) return false
    dialog.value = false
    report('back', { from: 'dialog', steps })
    steps = 0
    return true
  },
  {
    onProgress: (event) => {
      progress.value = event.progress
      steps++
    },
    onCancel: () => {
      report('back-cancelled', { steps })
      progress.value = 0
      steps = 0
    },
  },
)
onBeforeUnmount(() => subscription.disconnect())

const run = useActions(props, {
  dialog: () => {
    dialog.value = true
    report('dialog')
  },
  leave: () => leaveApp(),
})
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <Label :text="dialog ? 'A dialog is open: back closes it' : 'Back returns to the list'"></Label>
    <Progress :value="progress" :max="1"></Progress>
    <Button @click="run('dialog')">Open a dialog</Button>
    <Button @click="run('leave')">Leave the app</Button>
  </Div>
</template>
