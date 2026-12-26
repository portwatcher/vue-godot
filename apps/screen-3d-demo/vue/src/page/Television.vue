<script setup lang="ts">
// The screen on the wall: a web page, painted by the engine of @vue-godot/css.
import { ref } from 'vue'
import { LIGHTS, room } from '../room'

const name = ref('')
const about = ref<HTMLDialogElement | null>(null)
function sign(): void {
  room.add(name.value)
  name.value = ''
}
</script>

<template>
  <main>
    <header>
      <h1>Television</h1>
      <p>A web page with HTML and CSS</p>
      <button class="about" title="What is this?" @click="about?.showModal()">About</button>
    </header>
    <form @submit.prevent="sign">
      <input v-model="name" class="name" placeholder="Your name" />
      <button class="sign">Sign the guest book</button>
      <label>
        Light
        <select v-model="room.light">
          <option v-for="(_, light) in LIGHTS" :key="light" :value="light">{{ light }}</option>
        </select>
      </label>
    </form>
    <ul>
      <li v-for="(guest, index) in room.guests" :key="room.guests.length - index">{{ guest }}</li>
    </ul>
    <dialog ref="about">
      <h2>One room, two ways</h2>
      <p>The terminal on the desk is made of Godot nodes. This page is not: one control paints all of it.</p>
      <button @click="about?.close()">Close</button>
    </dialog>
  </main>
</template>
