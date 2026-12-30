import { shallowRef } from 'vue'

export const ROWS = Array.from({ length: 10 }, (_, index) => ({ name: `Channel ${index + 1}`, value: `${(index * 37) % 100} %` }))
/** What moves: a text and the width of a bar on each screen. */
export const step = shallowRef(0)
