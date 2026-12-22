<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Row } from './state'

const { rows } = defineProps<{ rows: Row[] }>()
const HEIGHT = 64
const VIEW = 640
const list = ref<HTMLElement | null>(null)
const top = ref(0)
const text = ref('')
const open = ref(false)
const agreed = ref(false)
const dialog = ref<HTMLDialogElement | null>(null)

const first = computed(() => Math.max(0, Math.floor(top.value / HEIGHT) - 2))
const visible = computed(() => rows.slice(first.value, first.value + Math.ceil(VIEW / HEIGHT) + 4))
const found = computed(() => (text.value ? rows.filter((row) => row.title.includes(text.value)).length : rows.length))

defineExpose({
  list,
  show: () => {
    open.value = true
    dialog.value?.showModal()
  },
  hide: () => dialog.value?.close(),
  text,
})
</script>

<template>
  <main class="flex flex-col gap-2 p-2">
    <label class="flex items-center gap-2 text-sm"><input v-model="text" class="input input-sm w-48" data-field> {{ found }} rows</label>
    <div ref="list" class="overflow-y-auto" :style="{ height: `${VIEW}px` }" @scroll="top = ($event.currentTarget as HTMLElement).scrollTop">
      <ul class="relative" :style="{ height: `${rows.length * HEIGHT}px` }">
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
          <button class="btn btn-ghost btn-xs" @click="text = row.title">Open</button>
        </li>
      </ul>
    </div>
    <dialog ref="dialog" class="m-auto w-80 rounded-box border p-4" @close="open = false">
      <form v-if="open" class="flex flex-col gap-2" method="dialog">
        <h2 class="font-bold">Settings</h2>
        <label v-for="row in rows.slice(0, 12)" :key="row.id" class="flex items-center gap-2 text-sm">
          <input type="checkbox" class="checkbox checkbox-sm" :checked="row.id % 2 === 0"><span class="flex-1">{{ row.title }}</span><span class="badge badge-xs">{{ row.minutes }}</span>
        </label>
        <label class="flex items-center gap-2"><input v-model="agreed" type="checkbox" class="checkbox checkbox-sm"> Agree</label>
        <button class="btn btn-primary btn-sm">Done</button>
      </form>
    </dialog>
  </main>
</template>
