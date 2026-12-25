<script setup lang="ts">
import type { ObjectDirective } from 'vue'

const vTitle: ObjectDirective<HTMLElement, string> = {
  mounted: (element, { value }) => element.setAttribute('title', value),
  updated: (element, { value }) => element.setAttribute('title', value),
}
defineProps<{ count: number }>()
</script>

<!-- `$route` and the directive exist only in a VDOM component. -->
<template>
  <p v-title="`${count}`">{{ $route.path }} <slot></slot></p>
</template>
