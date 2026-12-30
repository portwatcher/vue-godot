<script setup lang="ts">
import { computed } from 'vue'
import type { PageState } from '../state'

const { state } = defineProps<{ state: PageState }>()
const HEIGHT = 64
const VIEW = 640
const first = computed(() => Math.max(0, Math.floor(state.top / HEIGHT) - 2))
const visible = computed(() => state.rows.slice(first.value, first.value + Math.ceil(VIEW / HEIGHT) + 4))
</script>

<!-- The virtual list of `../phone.vue`. The bench moves `state.top`, as the `scroll` event does there. -->
<template>
  <div v-if="state.open" class="overflow-y-auto" :style="{ height: `${VIEW}px` }">
    <ul class="relative" :style="{ height: `${state.rows.length * HEIGHT}px` }">
      <li
        v-for="(row, index) in visible"
        :key="row.id"
        class="absolute inset-x-0 flex h-16 items-center gap-3 border-b border-base-300 px-4"
        :style="{ transform: `translateY(${(first + index) * HEIGHT}px)` }"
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
  </div>
</template>
