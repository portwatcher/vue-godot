import { onBeforeUnmount, shallowRef } from '@vue/runtime-core'
import {
  getRegisteredInsetsAdapter,
  onInsetsChange,
  readInsets,
  type WindowInsets,
} from '@vue-godot/device/insets'

/**
 * The window insets of a platform package such as `@vue-godot/android`, kept
 * current while the component lives. Null when none was installed before the
 * component was created; the caller then reads Godot's own values.
 */
export function useNativeInsets(): () => WindowInsets | null {
  if (!getRegisteredInsetsAdapter()) return () => null

  const insets = shallowRef(readInsets())
  const subscription = onInsetsChange((next) => {
    insets.value = next
  })
  onBeforeUnmount(() => subscription.disconnect())
  return () => insets.value
}

/**
 * Safe area for padding. A keyboard covers the bottom bar, so its height does
 * not add to the bottom inset.
 */
export function uncoveredSafeArea(insets: WindowInsets): WindowInsets['safeArea'] {
  return {
    ...insets.safeArea,
    bottom: Math.max(0, insets.safeArea.bottom - insets.keyboard.height),
  }
}
