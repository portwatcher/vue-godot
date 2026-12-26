<script setup lang="ts">
import NodeMeter from './NodeMeter.vue'
import { ROWS } from './state'
</script>

<template>
  <Div :style="{ flexDirection: 'column', width: '100%', height: '100%', padding: 32, gap: 14, backgroundColor: '#1e293b' }">
    <Div :style="{ flexDirection: 'row', gap: 16 }">
      <Button :style="{ fontSize: 20 }">Start</Button>
      <Button :style="{ fontSize: 20 }">Stop</Button>
      <Input placeholder="Name" :style="{ width: 320, fontSize: 20 }"></Input>
    </Div>
    <component :is="NodeMeter"></component>
    <Div v-for="row in ROWS" :key="row.name" :style="{ flexDirection: 'row', width: 1216, padding: 6, backgroundColor: '#334155', borderRadius: 8 }">
      <Span :style="{ width: 600, fontSize: 20, color: '#e2e8f0' }">{{ row.name }}</Span>
      <Span :style="{ fontSize: 20, color: '#94a3b8' }">{{ row.value }}</Span>
    </Div>
  </Div>
</template>
