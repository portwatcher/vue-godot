<script setup lang="ts">
import type { PageState } from '../../../../packages/dom/bench/state'

defineProps<{ state: PageState }>()
</script>

<template>
  <main v-if="state.open" class="space-y-4 p-4 text-base-content">
    <section
      v-for="row in state.rows"
      :key="row.id"
      class="overflow-hidden rounded-box border border-base-300 bg-base-100 shadow-sm"
      :class="{ 'opacity-60': row.id === state.chosen }"
    >
      <header class="flex items-center justify-between gap-2 p-3">
        <div class="size-8 rounded-full bg-accent"></div>
        <h2 class="min-w-0 flex-1 truncate text-base font-semibold">
          {{ row.title }}
        </h2>
        <span class="badge badge-outline">{{ row.minutes }} min</span>
      </header>
      <p class="px-3 text-sm leading-relaxed">
        A paragraph that wraps on a narrow screen, with
        <strong>strong words</strong>, <em>a remark</em> and
        <code class="text-xs">some code {{ row.id }}</code> between plain words,
        so that the lines break in several styles.
      </p>
      <div class="grid grid-cols-3 gap-2 p-3">
        <div class="rounded-box bg-base-200 p-2">
          <div class="text-xs opacity-60">Users</div>
          <div class="text-lg font-bold">{{ row.id * 37 }}</div>
        </div>
        <div class="rounded-box bg-base-200 p-2">
          <div class="text-xs opacity-60">Sessions this month</div>
          <div class="text-lg font-bold">{{ row.minutes }}</div>
        </div>
        <div class="rounded-box bg-base-200 p-2">
          <div class="text-xs opacity-60">Errors</div>
          <div class="text-lg font-bold">0</div>
        </div>
      </div>
      <footer
        class="flex flex-wrap items-center gap-2 border-t border-base-300 p-3"
      >
        <label class="flex items-center gap-2 text-sm"
          ><input
            type="checkbox"
            class="checkbox checkbox-sm"
            :checked="row.id % 2 === 0"
          />
          Follow</label
        >
        <button
          class="btn btn-sm btn-primary ms-auto"
          @click="state.chosen = row.id"
        >
          <svg
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M4 12h14M12 6l6 6-6 6"></path>
          </svg>
          Reply
        </button>
      </footer>
    </section>
  </main>
</template>
