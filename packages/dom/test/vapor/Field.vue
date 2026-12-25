<script setup lang="ts">
import { log } from './log'

const model = defineModel<string>({ required: true })
defineOptions({ inheritAttrs: true })
const { hint = 'none' } = defineProps<{ hint?: string }>()
defineSlots<{ label(props: { size: number }): unknown; default(): unknown }>()
defineExpose({ size: () => model.value.length })
</script>

<template>
  <div class="field" @click="log(`field ${model}`)">
    <slot name="label" :size="model.length">Label</slot>
    <input v-model="model" class="inner" :placeholder="hint" data-step="inner">
    <slot>Nothing here</slot>
  </div>
</template>

<style scoped>
.inner { color: green }
</style>
