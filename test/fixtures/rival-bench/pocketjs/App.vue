<script setup lang="ts">
import { View } from '@pocketjs/framework/vue-vapor/components'
import { onFrame } from '@pocketjs/framework/vue-vapor/lifecycle'
import { shallowRef } from 'vue'
import List from './List.vue'
import { plan, type Theme } from './shared/plan'
import { createRows, type Row } from './shared/rows'

const open = shallowRef(true)
const chosen = shallowRef(-1)
const theme = shallowRef<Theme>('light')
const rows = shallowRef<Row[]>(createRows())

const steps = plan({
  open: (there) => (open.value = there),
  choose: (id) => (chosen.value = id),
  theme: (name) => (theme.value = name),
  change: (next) => (rows.value = next(rows.value)),
})
// PocketJS promises no timer. The script gets one turn for each of the 60 ticks of a second.
let ticks = 0
onFrame(() => {
  if (--ticks > 0) return
  const next = steps.next()
  ticks = next.done ? Infinity : Math.round((next.value * 60) / 1000)
})
</script>

<template>
  <View
    class="w-full h-full flex-col overflow-hidden"
    :class="theme === 'dark' ? 'bg-[#1d232a]' : 'bg-[#ffffff]'"
  >
    <List
      v-if="open"
      :rows="rows"
      :chosen="chosen"
      :dark="theme === 'dark'"
      @choose="chosen = $event"
    ></List>
  </View>
</template>
