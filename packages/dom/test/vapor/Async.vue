<script setup lang="ts">
import { defineAsyncComponent, ref } from 'vue'
import Pending from './Pending.vue'

const Late = defineAsyncComponent(() => new Promise<typeof import('./Field.vue')>((done) => setTimeout(() => done(import('./Field.vue')), 5)))
const id = ref(1)
</script>

<template>
  <article>
    <Suspense><Pending :id="id"></Pending><template #fallback><p>Loading</p></template></Suspense>
    <Late model-value="late" hint="async"></Late>
    <button data-step="id" @click="id++">Id</button>
  </article>
</template>
