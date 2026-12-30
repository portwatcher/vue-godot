<script setup lang="ts">
import { step } from '../state'
</script>

<template>
  <b>Step {{ step }}</b>
  <div class="bar" :style="{ width: `${12 * (step % 100)}px` }"></div>
</template>
