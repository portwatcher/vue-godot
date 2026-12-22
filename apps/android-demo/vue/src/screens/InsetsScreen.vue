<script setup lang="ts">
import { onInsetsChange, readInsets, setSystemBars } from '@vue-godot/device/insets'
import { DisplayServer } from 'godot'
import { onBeforeUnmount, shallowRef } from 'vue'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

const props = defineProps<CommandProps>()
const insets = shallowRef(readInsets())
let frames: number[] = []
const subscription = onInsetsChange((next) => {
  insets.value = next
  frames.push(Math.round(next.keyboard.height))
  if (next.keyboard.animating) return
  report('insets', { ...next, frames })
  frames = []
})
onBeforeUnmount(() => subscription.disconnect())

const run = useActions(props, {
  read: () => report('insets', { ...readInsets() }),
  keyboard: () => DisplayServer.virtual_keyboard_show(''),
  'keyboard-hide': () => DisplayServer.virtual_keyboard_hide(),
  light: () => report('bars', { style: 'light', set: setSystemBars({ style: 'light' }) }),
  dark: () => report('bars', { style: 'dark', set: setSystemBars({ style: 'dark' }) }),
  'hide-bar': () => report('bars', { navigationBar: false, set: setSystemBars({ style: 'dark', navigationBar: false }) }),
})
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <Label :text="`Status bar ${insets.statusBar.toFixed(1)}, navigation bar ${insets.navigationBar.toFixed(1)}`"></Label>
    <Label :text="`Keyboard ${insets.keyboard.height.toFixed(1)}`"></Label>
    <Input placeholder="Tap to open the keyboard"></Input>
    <Button @click="run('light')">Bars for light content</Button>
    <Button @click="run('dark')">Bars for dark content</Button>
    <Button @click="run('hide-bar')">Hide the navigation bar</Button>
  </Div>
</template>
