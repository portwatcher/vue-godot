<script setup lang="ts">
import { reactive, ref } from 'vue'
import { log } from './log'
import Field from './Field.vue'
import Legacy from './Legacy.vue'

const rows = ref([1, 2, 3])
const state = reactive({ shown: true, tag: 'b', html: '<em>1</em>', name: 'label', count: 0, text: 'model' })
const extra = reactive<Record<string, unknown>>({ id: 'bound', title: 't' })
const listeners = { click: () => log('object listener') }
let next = 4
</script>

<template>
  <section>
    <TransitionGroup tag="ul" name="row" :css="false">
      <li v-for="(row, index) in rows" :key="row" :data-row="row">{{ index }}: {{ row }}<button :data-step="`remove-${row}`" @click.stop="rows.splice(index, 1)">x</button></li>
    </TransitionGroup>
    <button data-step="add" @click="rows.unshift(next++)">Add</button>
    <button data-step="reverse" @click="rows.reverse()">Reverse</button>
    <p v-show="state.shown" data-step="shown" @click="state.shown = false">Shown</p>
    <Transition name="fade" :css="false" @enter="log('enter')" @leave="log('leave')"><p v-if="state.shown">If</p><p v-else>Else</p></Transition>
    <template v-for="(value, key) in extra" :key="key"><dt>{{ key }}</dt><dd v-if="value">{{ value }}</dd></template>
    <component :is="state.tag" v-bind="extra" data-step="tag" @click="state.tag = state.tag === 'b' ? 'u' : 'b'">Tag</component>
    <div v-html="state.html"></div><div v-text="state.html"></div>
    <div data-step="outer" @click.self="log('self')" @click.capture="log('capture')">
      <a href="/list" data-step="link" @click.prevent.once="log('once')">Link</a>
      <span data-step="object" v-on="listeners">Object</span>
      <input data-step="keys" @keydown.enter.prevent="log('enter key')" @keydown.ctrl.a="log('ctrl a')">
    </div>
    <Field v-model="state.text" hint="given"><template #[state.name]>Dynamic</template><b>Default</b></Field>
    <button data-step="name" @click="state.name = 'other'; extra.title = undefined; extra.lang = 'en'">Name</button>
    <Legacy :count="rows.length"><i>{{ rows.length }}</i></Legacy>
    <span v-once>{{ rows.length }}</span>
    <svg viewBox="0 0 1 1"><g v-if="state.shown"><path :d="`M0 ${rows.length}`"></path></g></svg>
  </section>
</template>
