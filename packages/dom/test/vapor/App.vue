<script setup lang="ts">
import { provide, ref } from 'vue'
import { RouterLink, RouterView } from 'vue-router'

const theme = ref('light')
provide('theme', theme)
</script>

<template>
  <nav :data-theme="theme">
    <RouterLink to="/" data-step="home">Home</RouterLink>
    <RouterLink to="/list" data-step="list" active-class="here">List</RouterLink>
    <RouterLink v-slot="{ isActive, navigate }" to="/async" custom>
      <button data-step="async" :class="{ isActive }" @click="navigate">Async</button>
    </RouterLink>
    <button data-step="theme" @click="theme = theme === 'light' ? 'dark' : 'light'">Theme</button>
  </nav>
  <RouterView v-slot="{ Component, route }">
    <Transition name="page" mode="out-in" :css="false">
      <KeepAlive exclude="Pending">
        <component :is="Component" :key="route.path"></component>
      </KeepAlive>
    </Transition>
  </RouterView>
</template>
