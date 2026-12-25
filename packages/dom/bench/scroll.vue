<script setup lang="ts">
import { computed, ref } from 'vue'

/** `all`: every card is in the document. `cells`: the cards near the screen, whose elements are used again. */
const { mode, count, picture } = defineProps<{ mode: 'all' | 'cells'; count: number; picture: (index: number) => string }>()
const HEIGHT = 132
const MARGIN = 4
const list = ref<HTMLElement | null>(null)
const top = ref(0)
const view = ref(900)

const cards = computed(() => {
  if (mode === 'all') return Array.from({ length: count }, (_, index) => ({ key: index, index }))
  const cells = Math.ceil(view.value / HEIGHT) + 2 * MARGIN
  const first = Math.max(0, Math.min(count - cells, Math.floor(top.value / HEIGHT) - MARGIN))
  // The card with the number `n` always sits in the cell `n % cells`, so a scroll changes one cell at a time.
  return Array.from({ length: Math.min(cells, count) }, (_, cell) => ({ key: cell, index: cell + Math.ceil((first - cell) / cells) * cells }))
})
const onScroll = (event: Event): void => {
  top.value = (event.currentTarget as HTMLElement).scrollTop
}
defineExpose({ list, resize: (height: number) => (view.value = height) })
</script>

<template>
  <div ref="list" data-list class="h-full overflow-y-auto bg-base-200" @scroll.passive="mode === 'cells' && onScroll($event)">
    <div :class="mode === 'cells' && 'relative'" :style="mode === 'cells' ? { height: `${count * HEIGHT}px` } : undefined">
      <div
        v-for="card in cards"
        :key="card.key"
        class="px-4 pt-3"
        :class="mode === 'cells' && 'absolute inset-x-0 top-0'"
        :style="{ height: `${HEIGHT}px`, transform: mode === 'cells' ? `translateY(${card.index * HEIGHT}px)` : undefined }"
      >
        <div data-card class="flex h-30 items-center gap-3 rounded-box bg-base-100 p-3 shadow-md">
          <img data-picture class="h-24 w-18 shrink-0 rounded-lg object-cover" loading="lazy" alt="" :src="picture(card.index)">
          <div data-text class="min-w-0 flex-1">
            <p class="truncate text-base font-semibold">Item number {{ card.index + 1 }}</p>
            <p class="line-clamp-2 text-sm text-base-content/60">A short description of this item, long enough to fill two lines of the card</p>
          </div>
          <button data-button class="btn btn-primary btn-sm">Open</button>
        </div>
      </div>
    </div>
  </div>
</template>
