<script setup lang="ts">
import type { Row } from '../state'
import Action from './action.vue'
import Badge from './badge.vue'

defineProps<{ row: Row; chosen: boolean }>()
const emit = defineEmits<{ open: [] }>()
</script>

<template>
  <li class="list-row flex items-center gap-3 border-b border-base-300 px-4 py-3" :class="{ 'opacity-60': chosen }">
    <div class="size-10 shrink-0 rounded-box bg-primary/20"></div>
    <div class="min-w-0 flex-1">
      <p class="truncate text-sm font-semibold">{{ row.title }}</p>
      <p class="truncate text-xs text-base-content/60">{{ row.text }}</p>
    </div>
    <Badge :quiet="row.id % 3 !== 0">{{ row.minutes }} min</Badge>
    <Action @press="emit('open')">Open</Action>
  </li>
</template>
