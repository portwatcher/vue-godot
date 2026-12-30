<script setup lang="ts">
import { step } from './state'
</script>

<template>
  <Div :style="{ flexDirection: 'column', gap: 14 }">
    <Span :style="{ fontSize: 32, color: '#ffffff' }">{{ `Step ${step}` }}</Span>
    <Div :style="{ width: 12 * (step % 100), height: 16, backgroundColor: '#22c55e' }"></Div>
  </Div>
</template>
