<script setup lang="ts">
import type { PageState } from './state'

defineProps<{ state: PageState }>()
</script>

<template>
  <ul v-if="state.open" class="list bg-base-100">
    <li
      v-for="row in state.rows"
      :key="row.id"
      class="list-row flex items-center gap-3 border-b border-base-300 px-4 py-3"
      :class="{ 'opacity-60': row.id === state.chosen }"
    >
      <div class="size-10 shrink-0 rounded-box bg-primary/20"></div>
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-semibold">{{ row.title }}</p>
        <p class="truncate text-xs text-base-content/60">{{ row.text }}</p>
      </div>
      <span class="badge badge-sm" :class="row.id % 3 ? 'badge-ghost' : 'badge-primary'">{{ row.minutes }} min</span>
      <button class="btn btn-ghost btn-xs" @click="state.chosen = row.id">Open</button>
    </li>
  </ul>
</template>
