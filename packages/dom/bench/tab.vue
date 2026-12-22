<script setup lang="ts">
import { onActivated, onDeactivated, ref } from 'vue'

defineProps<{ name: string }>()
const count = ref(0)
const log = ref('')
onActivated(() => (log.value += 'on '))
onDeactivated(() => (log.value += 'off '))
</script>

<template>
  <div class="flex items-center gap-2"><input class="input input-sm w-32" :data-step="`field-${name}`"><button class="btn btn-sm" :data-step="`count-${name}`" @click="count++">{{ name }} {{ count }} {{ log }}</button></div>
</template>
