// Composables that tie desktop objects to a component's lifetime.
import { markRaw, onBeforeUnmount, onMounted, shallowRef, toValue, watch } from '@vue/runtime-core'
import type { MaybeRefOrGetter, ShallowRef } from '@vue/runtime-core'
import { createHitRegion } from '../hit-region/region.js'
import type { HitRegion, HitRegionOptions } from '../hit-region/region.js'
import type { HitShape } from '../hit-region/shapes.js'
import { registerGlobalHotkey } from '../platform/hotkey.js'
import type { GlobalHotkey, GlobalHotkeyHandlers } from '../platform/hotkey.js'
import { createPowerPolicy } from '../power.js'
import type { PowerPolicy, PowerPolicyOptions } from '../power.js'
import { createTrayIcon } from '../tray/tray.js'
import type { TrayIcon, TrayIconOptions } from '../tray/tray.js'
import type { DesktopWindow } from '../window/controller.js'
import { useDesktopWindowContext } from './DesktopWindow.js'

/** The DesktopWindow around the calling component (null outside one). */
export function useDesktopWindow(): ShallowRef<DesktopWindow | null> {
  return useDesktopWindowContext()?.window ?? shallowRef(null)
}

/** A hit region on `window` that follows reactive shapes. */
export function useHitRegion(
  window: MaybeRefOrGetter<DesktopWindow | null>,
  shapes: MaybeRefOrGetter<readonly HitShape[]>,
  options: HitRegionOptions = {},
): ShallowRef<HitRegion | null> {
  const region = shallowRef<HitRegion | null>(null)
  watch(
    () => toValue(window),
    (win, _previous, onCleanup) => {
      if (!win) return
      const created = markRaw(createHitRegion(win, options))
      created.setShapes(toValue(shapes))
      created.update()
      region.value = created
      onCleanup(() => {
        created.dispose()
        if (region.value === created) region.value = null
      })
    },
    { immediate: true },
  )
  watch(
    () => toValue(shapes),
    (next) => {
      region.value?.setShapes(next)
      region.value?.update()
    },
  )
  onBeforeUnmount(() => region.value?.dispose())
  return region
}

/** A tray icon that exists while the component is mounted. */
export function useTrayIcon(options: MaybeRefOrGetter<TrayIconOptions>): ShallowRef<TrayIcon | null> {
  const tray = shallowRef<TrayIcon | null>(null)
  onMounted(() => {
    tray.value = markRaw(createTrayIcon(toValue(options)))
  })
  watch(
    () => toValue(options).menu,
    (menu) => {
      if (menu) tray.value?.setMenu(menu)
    },
    { deep: true },
  )
  onBeforeUnmount(() => {
    tray.value?.dispose()
    tray.value = null
  })
  return tray
}

export function usePowerPolicy(options: PowerPolicyOptions): ShallowRef<PowerPolicy | null> {
  const policy = shallowRef<PowerPolicy | null>(null)
  onMounted(() => {
    policy.value = markRaw(createPowerPolicy(options))
  })
  onBeforeUnmount(() => {
    policy.value?.dispose()
    policy.value = null
  })
  return policy
}

/**
 * A global hotkey while `enabled` is true (default) and the component is
 * mounted. A refusal (GlobalHotkeyError with its `reason`, or a
 * DeviceCapabilityError) goes to `options.onError`, else to console.warn.
 */
export function useGlobalHotkey(
  accelerator: MaybeRefOrGetter<string>,
  handlers: GlobalHotkeyHandlers,
  enabled: MaybeRefOrGetter<boolean> = true,
  options: { onError?: (error: unknown) => void } = {},
): ShallowRef<GlobalHotkey | null> {
  const hotkey = shallowRef<GlobalHotkey | null>(null)
  const stop = watch(
    () => [toValue(accelerator), toValue(enabled)] as const,
    ([value, on], _previous, onCleanup) => {
      if (!on) return
      try {
        const created = markRaw(registerGlobalHotkey(value, handlers))
        hotkey.value = created
        onCleanup(() => {
          created.dispose()
          if (hotkey.value === created) hotkey.value = null
        })
      } catch (caught) {
        if (options.onError) options.onError(caught)
        else console.warn('[vue-godot/desktop]', caught instanceof Error ? caught.message : caught)
      }
    },
    { immediate: true },
  )
  onBeforeUnmount(stop)
  return hotkey
}
