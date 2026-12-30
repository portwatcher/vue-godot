<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

/**
 * `all`: every card is in the document. `cells`: the cards near the screen, whose elements are used again. `grid`: the same
 * with two columns, a new `<img>` for each picture and a `ResizeObserver` on each cell. `rows`: cells of two texts and a number.
 */
const { mode, count, picture } = defineProps<{ mode: 'all' | 'cells' | 'grid' | 'rows'; count: number; picture: (index: number) => string }>()
const MARGIN = 4
const GAP = 12
const reused = mode !== 'all'
const columns = mode === 'grid' ? 2 : 1
const height = { all: 132, cells: 132, grid: 232, rows: 64 }[mode]
const rows = Math.ceil(count / columns)
const list = ref<HTMLElement | null>(null)
const top = ref(0)
const view = ref(900)
const width = ref(0)

const cards = computed(() => {
  if (!reused) return Array.from({ length: count }, (_, index) => ({ key: index, index }))
  const cells = Math.min(rows, Math.ceil(view.value / height) + 2 * MARGIN) * columns
  const first = Math.max(0, Math.min(rows - cells / columns, Math.floor(top.value / height) - MARGIN)) * columns
  // The card with the number `n` always sits in the cell `n % cells`, so a scroll changes one row at a time.
  return Array.from({ length: cells }, (_, cell) => ({ key: cell, index: cell + Math.ceil((first - cell) / cells) * cells })).filter(({ index }) => index < count)
})
const side = computed(() => (width.value - GAP * (columns + 1)) / columns)
const place = (index: number): Record<string, string> => {
  if (mode === 'all') return { height: `${height}px` }
  if (mode === 'cells' || mode === 'rows') return { height: `${height}px`, transform: `translateY(${index * height}px)` }
  const x = GAP + (index % columns) * (side.value + GAP)
  return { width: `${side.value}px`, transform: `translate(${x}px, ${GAP + Math.floor(index / columns) * height}px)` }
}
const onScroll = (event: Event): void => {
  top.value = (event.currentTarget as HTMLElement).scrollTop
}

/** How often a cell told its size. */
let sizes = 0
const observer = mode === 'grid' ? new ResizeObserver((entries) => (sizes += entries.length)) : null
onMounted(() => {
  width.value = list.value?.clientWidth ?? 0
  if (observer) for (const cell of list.value?.querySelectorAll('[data-cell]') ?? []) observer.observe(cell)
})
onBeforeUnmount(() => observer?.disconnect())
defineExpose({ list, resize: (to: number) => (view.value = to), sizes: () => sizes })
</script>

<template>
  <div ref="list" data-list class="h-full overflow-y-auto bg-base-200" @scroll.passive="reused && onScroll($event)">
    <div :class="reused && 'relative'" :style="reused ? { height: `${rows * height + GAP}px` } : undefined">
      <div
        v-for="card in cards"
        :key="card.key"
        data-cell
        :class="[(mode === 'all' || mode === 'cells') && 'px-4 pt-3', reused && 'absolute top-0 left-0', (mode === 'cells' || mode === 'rows') && 'right-0']"
        :style="place(card.index)"
      >
        <div v-if="mode === 'grid'" data-card class="flex flex-col gap-2 rounded-box bg-base-100 p-3 shadow-md">
          <img :key="card.index" data-picture class="h-24 w-18 shrink-0 rounded-lg object-cover" loading="lazy" alt="" :src="picture(card.index)">
          <p data-text class="truncate text-base font-semibold">Item number {{ card.index + 1 }}</p>
          <p class="truncate text-sm text-base-content/60">A short description of this item</p>
          <button data-button class="btn btn-sm" :class="card.index % 3 ? 'btn-primary' : 'btn-secondary'">Open</button>
        </div>
        <div v-else-if="mode === 'rows'" data-card class="flex h-full items-center gap-3 border-b border-base-300 bg-base-100 px-4">
          <div data-text class="min-w-0 flex-1">
            <p class="truncate text-base">Item number {{ card.index + 1 }}</p>
            <p class="text-sm text-base-content/60">Day {{ (card.index * 7) % 28 + 1 }}, {{ card.index % 24 }}:{{ 10 + card.index % 50 }}</p>
          </div>
          <span class="font-semibold tabular-nums" :class="card.index % 3 ? 'text-success' : 'text-error'">{{ card.index % 3 ? '+' : '-' }}{{ (card.index * 13) % 400 + 1 }}</span>
        </div>
        <div v-else data-card class="flex h-30 items-center gap-3 rounded-box bg-base-100 p-3 shadow-md">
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
