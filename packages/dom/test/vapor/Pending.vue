<script setup lang="ts">
const { id } = defineProps<{ id: number }>()
const name = await new Promise<string>((done) => setTimeout(() => done('Ada'), 5))
</script>

<template>
  <p>{{ name }} {{ id }}</p>
</template>
