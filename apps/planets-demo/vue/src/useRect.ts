import type { Control, Rect2 } from 'godot'
import { onMounted, onUnmounted, shallowRef } from 'vue'
import { onFrame } from './frames'

/** The place of a control on the screen, also after a change of the window or of the layout. */
export function useRect() {
  const element = shallowRef<Control | null>(null)
  const rect = shallowRef<Rect2 | null>(null)
  let stop: (() => void) | null = null
  onMounted(() => {
    stop = onFrame(() => {
      const now = element.value?.get_global_rect()
      if (now && !rect.value?.is_equal_approx(now)) rect.value = now
    })
  })
  onUnmounted(() => stop?.())
  return { element, rect }
}
