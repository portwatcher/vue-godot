<template>
  <nav>
    <NuxtLink id="home" to="/">Home</NuxtLink>
    <NuxtLink id="next" to="/next?q=1#part" active-class="on"><b>Next</b></NuxtLink>
    <NuxtLink id="object" :to="{ name: 'item-id', params: { id: 7 } }" no-prefetch>Item</NuxtLink>
    <NuxtLink id="replace" to="/item/8" replace no-prefetch>Replace</NuxtLink>
    <NuxtLink id="outside" to="https://example.test/page">Outside</NuxtLink>
    <NuxtLink id="blank" to="/next" target="_blank" no-prefetch>Blank</NuxtLink>
    <NuxtLink id="stopped" to="/next" no-prefetch @click.prevent="count++">Stopped {{ count }}</NuxtLink>
    <NuxtLink v-slot="{ href, navigate, isActive }" to="/item/9" custom no-prefetch>
      <button id="custom" :data-href="href" :data-active="isActive" @click="() => navigate()">Custom</button>
    </NuxtLink>
  </nav>
  <NuxtPage></NuxtPage>
</template>

<script setup>
const count = ref(0)
</script>
