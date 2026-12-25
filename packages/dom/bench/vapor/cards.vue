<script setup lang="ts">
import type { PageState } from '../state'
import Card from './card.vue'

defineProps<{ state: PageState }>()
</script>

<!-- The tree of `../page.vue`, made of components: 3 for each row, with props, a slot and an event. -->
<template>
  <ul v-if="state.open" class="list bg-base-100">
    <Card v-for="row in state.rows" :key="row.id" :row="row" :chosen="row.id === state.chosen" @open="state.chosen = row.id"></Card>
  </ul>
</template>
