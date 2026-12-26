<script setup lang="ts">
import { ROWS } from '../state'
import PageMeter from './PageMeter.vue'
</script>

<template>
  <header>
    <button>Start</button>
    <button>Stop</button>
    <input placeholder="Name" />
  </header>
  <PageMeter></PageMeter>
  <p v-for="row in ROWS" :key="row.name">
    <span>{{ row.name }}</span><i>{{ row.value }}</i>
  </p>
</template>
