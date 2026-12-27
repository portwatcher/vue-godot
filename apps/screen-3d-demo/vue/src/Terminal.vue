<script setup lang="ts">
// The screen on the desk: components of @vue-godot/html, which are Godot nodes.
import { ref } from 'vue'
import { LIGHTS, room } from './room'

const name = ref('')
function sign(): void {
  room.add(name.value)
  name.value = ''
}
</script>

<template>
  <Div :style="{ flexDirection: 'column', padding: 28, gap: 16, backgroundColor: '#0b1f17', width: '100%', height: '100%' }">
    <Span :style="{ fontSize: 34, color: '#86efac' }">Terminal</Span>
    <Span :style="{ fontSize: 18, color: '#bbf7d0' }">Vue components as Godot nodes</Span>
    <Div :style="{ flexDirection: 'row', gap: 12 }">
      <Input v-model="name" placeholder="Your name" :style="{ width: 420, height: 48, fontSize: 20 }" @text_submitted="sign"></Input>
      <Button :style="{ height: 48, fontSize: 20 }" @click="sign">Sign the guest book</Button>
    </Div>
    <Div :style="{ flexDirection: 'row', gap: 12 }">
      <Span :style="{ fontSize: 20, color: '#bbf7d0' }">Light</Span>
      <Select v-model="room.light" :style="{ width: 220, height: 44, fontSize: 20 }">
        <Option v-for="(_, light) in LIGHTS" :key="light" :value="light">{{ light }}</Option>
      </Select>
    </Div>
    <ScrollView :style="{ height: 190, width: 744 }" :contentStyle="{ flexDirection: 'column', gap: 6 }">
      <Span v-for="(guest, index) in room.guests" :key="room.guests.length - index" :style="{ fontSize: 22, color: '#dcfce7' }">{{ guest }}</Span>
    </ScrollView>
  </Div>
</template>
