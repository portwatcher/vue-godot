<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import Tab from './tab.vue'

const { address } = defineProps<{ address: string }>()
const state = reactive({
  volume: 50, count: 2, size: 'm', mail: '', hint: true, tab: 'a', items: ['a', 'b', 'c'], stay: true, width: 200, sent: 0, shown: false,
})
const log = reactive<Record<string, string>>({ size: '', media: '', seen: '', drag: '', load: '', dialog: '', invalid: '' })
const outer = ref<HTMLDialogElement | null>(null)
const inner = ref<HTMLDialogElement | null>(null)
const box = ref<HTMLElement | null>(null)
const late = ref<HTMLElement | null>(null)

const wide = window.matchMedia('(min-width: 500px)')
const onMedia = (): void => void (log.media = wide.matches ? 'wide' : 'narrow')
const sizes = new ResizeObserver((entries) => (log.size = `${entries[0].contentRect.width}x${entries[0].contentRect.height}`))
const visible = new IntersectionObserver(([entry]) => (log.seen += entry.isIntersecting ? 'in ' : 'out '), { threshold: 0.5 })
onMounted(() => {
  onMedia()
  wide.addEventListener('change', onMedia)
  sizes.observe(box.value!)
  visible.observe(late.value!)
})
onBeforeUnmount(() => {
  wide.removeEventListener('change', onMedia)
  sizes.disconnect()
  visible.disconnect()
})
function press(event: PointerEvent): void {
  const pad = event.currentTarget as HTMLElement
  pad.setPointerCapture(event.pointerId)
  log.drag = `down ${pad.hasPointerCapture(event.pointerId)}`
}
function release(event: PointerEvent): void {
  log.drag += ` up ${(event.target as HTMLElement).dataset.pad} ${Math.round(event.clientX)}`
}
function loaded(event: Event): void {
  const image = event.target as HTMLImageElement
  log.load = [...log.load.split(' ').filter(Boolean), `${image.currentSrc.split('/').pop()}:${image.naturalWidth}x${image.naturalHeight}`].sort().join(' ')
}
</script>

<template>
  <main class="flex flex-col gap-3 p-4">
    <p class="text-xs">{{ log }}</p>
    <div class="flex flex-wrap gap-2">
      <button class="btn btn-sm" data-step="outer" @click="outer?.showModal()">Dialog</button>
      <button class="btn btn-sm" data-step="hint" @click="state.hint = !state.hint">Hint</button>
      <button class="btn btn-sm" data-step="tab" @click="state.tab = state.tab === 'a' ? 'b' : 'a'">Tab</button>
      <button class="btn btn-sm" data-step="items" @click="state.items = state.items[0] === 'a' ? ['d', 'c', 'a'] : ['a', 'b', 'c']">Items</button>
      <button class="btn btn-sm" data-step="width" @click="state.width += 40">Width</button>
      <button class="btn btn-sm" data-step="scroll" @click="late?.scrollIntoView({ block: 'center' })">Scroll</button>
    </div>
    <Transition enter-active-class="transition-opacity duration-100" leave-active-class="transition-opacity duration-100" enter-from-class="opacity-0" leave-to-class="opacity-0"><p v-if="state.hint" class="alert text-sm">A hint</p></Transition>
    <Transition name="fade" mode="out-in" :duration="{ enter: 20, leave: 30 }"><p :key="state.tab" class="text-sm">Tab {{ state.tab }}</p></Transition>
    <KeepAlive><Tab :key="state.tab" :name="state.tab"></Tab></KeepAlive>
    <TransitionGroup tag="ul" name="list" class="flex flex-col gap-1" :duration="30"><li v-for="item in state.items" :key="item" class="bg-base-200 p-1 text-sm">{{ item }}</li></TransitionGroup>
    <form class="flex flex-col gap-2" @submit.prevent="state.sent++" @invalid.capture="log.invalid += `${($event.target as HTMLInputElement).name} `">
      <input v-model.number="state.volume" type="range" min="0" max="100" step="10" class="h-4 w-full" data-step="range">
      <input v-model.number="state.count" type="number" min="1" max="4" class="input w-full" data-step="number">
      <div class="flex gap-4">
        <label v-for="size in ['s', 'm', 'l']" :key="size" class="flex items-center gap-1" :data-step="size"><input v-model="state.size" type="radio" name="size" :value="size" class="radio"> {{ size }}</label>
      </div>
      <input v-model="state.mail" type="email" name="mail" required class="input w-full" data-step="mail">
      <button class="btn btn-primary" data-step="send">Send {{ state.sent }}</button>
    </form>
    <div class="h-12 touch-none bg-base-300" data-pad="pad" data-step="pad" @pointerdown="press" @pointerup="release" @lostpointercapture="log.drag += ' lost'"></div>
    <div ref="box" class="h-8 bg-primary/20" :style="{ width: `${state.width}px` }"></div>
    <div class="flex items-start gap-2" @load.capture="loaded">
      <img :src="`${address}/natural-60x40.png`" alt="">
      <img :src="`${address}/fixed-300x200.png`" class="size-10 rounded-box object-cover" alt="">
      <img :srcset="`${address}/small-100x50.png 100w, ${address}/large-400x200.png 400w`" sizes="80px" class="h-10 w-20" alt="">
      <img v-if="!state.shown" :src="`${address}/missing.png`" class="size-10" alt="" @error="state.shown = true"><b v-else>none</b>
    </div>
    <div class="h-[3000px]"></div>
    <div ref="late" class="flex h-16 items-start" @load.capture="loaded"><img loading="lazy" :src="`${address}/lazy-80x40.png`" class="h-10 w-20" alt=""></div>
    <Teleport to="body">
      <dialog ref="outer" class="m-auto w-72 rounded-box border p-4" @close="log.dialog += `outer closed `" @click.self="outer?.close('outside')">
        <p class="font-bold">First</p>
        <button class="btn btn-sm" data-step="inner" @click="inner?.showModal()">Second</button>
        <label class="flex gap-2" data-step="stay"><input v-model="state.stay" type="checkbox" class="checkbox"> Stay</label>
      </dialog>
      <dialog ref="inner" class="m-auto w-56 rounded-box border p-4" @cancel="state.stay && $event.preventDefault()" @close="log.dialog += `inner closed `">
        <form method="dialog"><button class="btn btn-sm" data-step="done" value="done">Done</button></form>
      </dialog>
    </Teleport>
  </main>
</template>
