<script setup lang="ts">
import { nextTick, reactive, ref } from 'vue'

const state = reactive({ rows: [1, 2, 3, 4], next: 5, wide: false, hint: true, shown: true, name: 'Ada', kind: 'b', agree: false })
const dialog = ref<HTMLDialogElement | null>(null)
const log = ref('')

function add(): void {
  state.rows.unshift(state.next++)
}
async function open(): Promise<void> {
  dialog.value?.showModal()
  await nextTick()
  log.value = `dialog in ${dialog.value?.parentElement?.localName}`
}
</script>

<template>
  <main class="mx-auto flex max-w-md flex-col gap-4 p-4">
    <header class="flex items-center justify-between">
      <h1 class="text-xl font-bold">{{ state.name }} has {{ state.rows.length }} rows</h1>
      <span class="badge" :class="{ 'badge-primary': state.agree }" :style="{ marginLeft: state.wide ? '12px' : '4px' }">{{ log || 'ready' }}</span>
    </header>
    <p v-if="state.hint" class="alert text-sm">This paragraph disappears with the second step and moves everything below it.</p>
    <p v-else class="text-xs">Gone.</p>
    <section v-show="state.shown" class="grid grid-cols-2 gap-2"><div class="card bg-base-200 p-3">One</div><div class="card bg-base-200 p-3">Two</div></section>
    <TransitionGroup tag="ul" name="none" :css="false" class="flex flex-col gap-2">
      <li v-for="row in state.rows" :key="row" class="flex justify-between rounded-box bg-base-200 px-3 py-2">
        <span>Row {{ row }}</span><button class="btn btn-xs" @click.stop="state.rows.splice(state.rows.indexOf(row), 1)">Remove</button>
      </li>
    </TransitionGroup>
    <form class="flex flex-col gap-3" @submit.prevent="state.wide = !state.wide">
      <input v-model="state.name" class="input w-full" @change="log = `changed to ${state.name}`" placeholder="Name">
      <select v-model="state.kind" class="select w-full"><option value="a">First kind</option><option value="b">Second kind</option></select>
      <label class="flex items-center gap-2"><input v-model="state.agree" type="checkbox" class="checkbox"> Agree</label>
      <div class="flex gap-2">
        <button type="button" class="btn" data-step="add" @click="add">Add</button>
        <button type="button" class="btn" data-step="reverse" @click="state.rows.reverse()">Reverse</button>
        <button type="button" class="btn" data-step="hint" @click="state.hint = false">Hint</button>
      </div>
      <div class="flex gap-2">
        <button type="button" class="btn" data-step="show" @click="state.shown = !state.shown">Show</button>
        <button type="button" class="btn" data-step="open" @click="open">Open</button>
        <button class="btn btn-primary" data-step="submit">Send</button>
      </div>
    </form>
    <Teleport to="body"><dialog ref="dialog" class="m-auto w-fit rounded-box border p-4" @close="log = `closed with ${dialog?.returnValue}`"><p class="font-bold">{{ state.name }}</p><form method="dialog"><button class="btn btn-sm" value="yes">Close</button></form></dialog></Teleport>
  </main>
</template>
