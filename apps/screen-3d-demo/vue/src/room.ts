import { reactive } from 'vue'

export const LIGHTS = { warm: '#ffd6a5', cold: '#a5c8ff', red: '#ff5a5a', off: '#000000' }
export type Light = keyof typeof LIGHTS

/** Both screens show and change this, and so does the room. */
export const room = reactive({
  light: 'warm' as Light,
  guests: Array.from({ length: 24 }, (_, index) => `Guest ${index + 1}`),
  add(name: string): void {
    if (name.trim()) this.guests.unshift(name.trim())
  },
})
