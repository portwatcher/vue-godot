import { onInsetsChange, readInsets } from '@vue-godot/device/insets'
import { computed, onUnmounted, shallowRef } from 'vue'

/** The padding that keeps the interface away from the camera, the corners and the bars of a phone. It is 0 in a window. */
export function useSafeArea() {
  const area = shallowRef(readInsets().safeArea)
  const watching = onInsetsChange(({ safeArea }) => {
    area.value = safeArea
  })
  onUnmounted(() => watching.disconnect())
  return computed(() => ({
    paddingTop: area.value.top,
    paddingRight: area.value.right,
    paddingBottom: area.value.bottom,
    paddingLeft: area.value.left,
  }))
}
