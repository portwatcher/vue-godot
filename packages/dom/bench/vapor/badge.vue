<script setup lang="ts">
defineProps<{ quiet: boolean }>()
</script>

<template>
  <span class="badge badge-sm" :class="quiet ? 'badge-ghost' : 'badge-primary'"><slot></slot></span>
</template>
