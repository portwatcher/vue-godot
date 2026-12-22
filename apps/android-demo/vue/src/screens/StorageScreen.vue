<script setup lang="ts">
import { getSecureItem, removeSecureItem, setSecureItem } from '@vue-godot/device/secure-storage'
import { ref } from 'vue'
import { type CommandProps, useActions } from '../command'
import { report } from '../report'

const props = defineProps<CommandProps>()
const value = ref('demo-value')
const run = useActions(props, {
  write: async () => {
    await setSecureItem('demo', value.value)
    report('stored')
  },
  read: async () => report('read', { value: await getSecureItem('demo') }),
  remove: async () => {
    await removeSecureItem('demo')
    report('removed')
  },
  time: async () => {
    const started = Date.now()
    for (let index = 0; index < 20; index++) await setSecureItem('time', String(index))
    const written = Date.now()
    for (let index = 0; index < 20; index++) await getSecureItem('time')
    await removeSecureItem('time')
    report('time', { writeMs: (written - started) / 20, readMs: (Date.now() - written) / 20 })
  },
})
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 12 }">
    <Input v-model="value" placeholder="Value"></Input>
    <Button @click="run('write')">Store</Button>
    <Button @click="run('read')">Read</Button>
    <Button @click="run('remove')">Remove</Button>
  </Div>
</template>
