<script setup lang="ts">
import { computed, inject, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, reactive, type Ref, ref, useTemplateRef } from 'vue'
import { useRoute } from 'vue-router'
import { log } from './log'
import Field from './Field.vue'

const theme = inject<Ref<string>>('theme')!
const route = useRoute()
const form = reactive({ text: 'a', trimmed: '', number: 1 as number | string, lazy: '', on: false, many: ['x'], one: 'p', pick: 'b', picks: ['a'], area: 'l1\nl2', field: 'f' })
const open = ref(false)
const inPlace = ref(false)
const bottom = ref<HTMLElement | null>(null)
const input = useTemplateRef<HTMLInputElement>('input')
const field = useTemplateRef<{ size(): number }>('field')
const options = useTemplateRef<HTMLOptionElement[]>('options')
let last: Element | null = null
const sum = computed(() => JSON.stringify(form))

onMounted(() => log(`mounted ${input.value?.localName} ${field.value?.size()} ${options.value?.length} ${last?.localName} ${route.path}`))
onUnmounted(() => log('unmounted'))
onActivated(() => log('activated'))
onDeactivated(() => log('deactivated'))
async function focus(): Promise<void> {
  open.value = true
  await nextTick()
  input.value?.focus()
  log(`toast in ${bottom.value?.parentElement?.localName}`)
}
</script>

<template>
  <main class="home" :class="[theme, { open }]" :style="{ width: open ? '10px' : '20px', '--gap': '3px' }">
    <h1 class="title">{{ theme }} {{ sum }}</h1>
    <input ref="input" v-model="form.text" data-step="text">
    <input v-model.trim="form.trimmed" data-step="trimmed">
    <input v-model.number="form.number" type="number" data-step="number">
    <input v-model.lazy="form.lazy" data-step="lazy">
    <label><input v-model="form.on" type="checkbox" data-step="on">on</label>
    <label v-for="name in ['x', 'y']" :key="name"><input v-model="form.many" type="checkbox" :value="name" :data-step="`many-${name}`">{{ name }}</label>
    <label v-for="name in ['p', 'q']" :key="name"><input v-model="form.one" type="radio" name="one" :value="name" :data-step="`one-${name}`">{{ name }}</label>
    <select v-model="form.pick" data-step="pick">
      <option v-for="name in ['a', 'b', 'c']" :key="name" ref="options" :value="name">{{ name }}</option>
    </select>
    <select v-model="form.picks" multiple data-step="picks"><option>a</option><option>b</option></select>
    <textarea v-model="form.area" data-step="area"></textarea>
    <Field ref="field" v-model="form.field" class="outer" data-step="field" title="own">
      <template #label="{ size }">Size {{ size }}</template>
    </Field>
    <button data-step="open" @click="focus">Open</button>
    <button data-step="place" @click="inPlace = !inPlace">Place</button>
    <Teleport to="body" :disabled="inPlace"><p v-if="open" ref="bottom" class="toast">Toast {{ form.text }}</p></Teleport>
    <i :ref="(element) => { last = element as Element | null }"></i>
  </main>
</template>

<style scoped>
.title { color: red }
.home :deep(.inner) { color: blue }
</style>
