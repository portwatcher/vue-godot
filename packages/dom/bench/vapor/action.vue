<script setup lang="ts">
const emit = defineEmits<{ press: [] }>()
</script>

<template>
  <button class="btn btn-ghost btn-xs" @click="emit('press')"><slot></slot></button>
</template>
