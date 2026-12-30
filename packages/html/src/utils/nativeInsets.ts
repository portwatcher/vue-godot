import {
  hasInjectionContext,
  inject,
  onBeforeUnmount,
  provide,
  shallowRef,
  type InjectionKey,
} from '@vue/runtime-core'
import {
  getRegisteredInsetsAdapter,
  onInsetsChange,
  readInsets,
  type WindowInsets,
} from '@vue-godot/device/insets'

const ownInsetsKey: InjectionKey<WindowInsets> = Symbol('vue-godot.html.insets')

const NO_INSETS: WindowInsets = {
  statusBar: 0,
  navigationBar: 0,
  cutout: { top: 0, right: 0, bottom: 0, left: 0 },
  safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  keyboard: { height: 0, visible: false, animating: false, targetHeight: 0 },
}

/** For content that is not at the edges of the window, such as a screen in the 3D world. */
export function provideNoInsets(): void {
  provide(ownInsetsKey, NO_INSETS)
}

/**
 * The window insets of a platform package such as `@vue-godot/android`, kept
 * current while the component lives. Null when none was installed before the
 * component was created; the caller then reads Godot's own values.
 */
export function useNativeInsets(): () => WindowInsets | null {
  const own = hasInjectionContext() ? inject(ownInsetsKey, null) : null
  if (own) return () => own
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
