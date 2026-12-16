// <DesktopWindow>: an OS window from a Vue template, with the desktop API.
//
//   <DesktopWindow v-model:visible="shown" :size="{ width: 300, height: 450 }"
//     position="bottom-right" transparent borderless always-on-top
//     focus="on-demand" all-spaces remember="pet" pause-when-hidden drag
//     :hit-shapes="shapes" @click="toggleChat" @wheel="scale">
//     <Panel v-hit-area></Panel>
//   </DesktopWindow>
//
// With `main` it configures the main window instead of creating one.
import {
  defineComponent,
  getCurrentInstance,
  h,
  inject,
  markRaw,
  onBeforeUnmount,
  onMounted,
  provide,
  shallowRef,
  watch,
} from '@vue/runtime-core'
import type { InjectionKey, PropType, ShallowRef } from '@vue/runtime-core'
import { Window } from 'godot'
import { createHitRegion } from '../hit-region/region.js'
import type { HitRegion } from '../hit-region/region.js'
import type { HitShape } from '../hit-region/shapes.js'
import { connectSignal } from '../utils/signals.js'
import { attachDesktopWindow, getMainDesktopWindow } from '../window/controller.js'
import type { DesktopWindow as DesktopWindowHandle, DesktopWindowOptions } from '../window/controller.js'
import { enableWindowDrag } from '../window/drag.js'
import { onWindowWheel } from '../window/wheel.js'
import type { DesktopWheelEvent } from '../window/wheel-model.js'
import type { DesktopWindowPosition, Size } from '../window/geometry.js'
import type { KeyboardFocusMode } from '../window/keyboard.js'
import { hitAreasOf, onHitAreasChange } from './hitAreas.js'

export interface DesktopWindowContext {
  window: ShallowRef<DesktopWindowHandle | null>
  hitRegion: ShallowRef<HitRegion | null>
}

export const DESKTOP_WINDOW_KEY: InjectionKey<DesktopWindowContext> = Symbol('vue-godot-desktop-window')

/** The DesktopWindow that holds the calling component, if any. */
export function useDesktopWindowContext(): DesktopWindowContext | null {
  return inject(DESKTOP_WINDOW_KEY, null)
}

export const DesktopWindow = defineComponent({
  name: 'DesktopWindow',
  props: {
    /** Configure the main window instead of opening a new one. */
    main: { type: Boolean, default: false },
    visible: { type: Boolean, default: true },
    title: { type: String, default: undefined },
    size: { type: Object as PropType<Size>, default: undefined },
    position: { type: [String, Object] as PropType<DesktopWindowPosition>, default: undefined },
    margin: { type: Number, default: undefined },
    transparent: { type: Boolean, default: undefined },
    borderless: { type: Boolean, default: undefined },
    alwaysOnTop: { type: Boolean, default: undefined },
    resizable: { type: Boolean, default: undefined },
    focus: { type: String as PropType<KeyboardFocusMode>, default: undefined },
    allSpaces: { type: Boolean, default: undefined },
    contentScale: { type: String as PropType<'points' | 'pixels'>, default: undefined },
    remember: { type: String, default: undefined },
    pauseWhenHidden: { type: Boolean, default: false },
    /** Move the window by pressing and dragging anywhere that is not interactive. */
    drag: { type: Boolean, default: false },
    dragThreshold: { type: Number, default: 3 },
    /** Shapes of the interactive area; with none and no v-hit-area the whole window takes input. */
    hitShapes: { type: Array as PropType<readonly HitShape[]>, default: undefined },
    hitRegionHz: { type: Number, default: 15 },
    whenEmpty: { type: String as PropType<'pass-all' | 'block-all'>, default: 'pass-all' },
  },
  emits: {
    'update:visible': (_visible: boolean) => true,
    'close-request': () => true,
    click: (_position: { x: number; y: number }) => true,
    /** Wheel, two-finger scrolling or pinch inside the hit region (whole window without one). */
    wheel: (_event: DesktopWheelEvent) => true,
    'keyboard-change': (_active: boolean) => true,
    ready: (_window: DesktopWindowHandle) => true,
  },
  setup(props, { emit, slots, expose }) {
    const instance = getCurrentInstance()
    const node = shallowRef<Window | null>(null)
    const controller = shallowRef<DesktopWindowHandle | null>(null)
    const hitRegion = shallowRef<HitRegion | null>(null)
    const cleanups: Array<() => void> = []
    provide(DESKTOP_WINDOW_KEY, { window: controller, hitRegion })
    expose({ window: controller, hitRegion })

    const options = (): DesktopWindowOptions => ({
      title: props.title,
      size: props.size,
      position: props.position,
      margin: props.margin,
      transparent: props.transparent,
      borderless: props.borderless,
      alwaysOnTop: props.alwaysOnTop,
      resizable: props.resizable,
      focus: props.focus,
      allSpaces: props.allSpaces,
      contentScale: props.contentScale,
      remember: props.remember,
      pauseWhenHidden: props.pauseWhenHidden,
      visible: props.visible,
    })

    const syncHitRegion = () => {
      const win = controller.value
      if (!win) return
      const shapes = [...(props.hitShapes ?? []), ...hitAreasOf(win.node)]
      if (shapes.length === 0) {
        hitRegion.value?.dispose()
        hitRegion.value = null
        win.node.mouse_passthrough = false
        win.node.mouse_passthrough_polygon = []
        return
      }
      if (!hitRegion.value) {
        hitRegion.value = markRaw(createHitRegion(win, { hz: props.hitRegionHz, whenEmpty: props.whenEmpty }))
      }
      hitRegion.value.setShapes(shapes)
      hitRegion.value.update()
    }

    onMounted(() => {
      const win = props.main ? getMainDesktopWindow(options()) : node.value ? attachDesktopWindow(node.value, options()) : null
      if (!win) return
      controller.value = markRaw(win)
      cleanups.push(connectSignal(win.node.close_requested, () => emit('close-request')))
      cleanups.push(win.onVisibilityChange((visible) => emit('update:visible', visible)))
      cleanups.push(win.keyboard.onChange((active) => emit('keyboard-change', active)))
      cleanups.push(onHitAreasChange(win.node, syncHitRegion))
      if (props.drag) {
        cleanups.push(
          enableWindowDrag(win, {
            thresholdPt: props.dragThreshold,
            onClick: (position) => emit('click', position),
            contains: (position) => !hitRegion.value || hitRegion.value.contains(position),
          }),
        )
      }
      // Only with a @wheel listener: the add-on then reports this window's scroll events.
      if (typeof instance?.vnode.props?.onWheel === 'function' || Array.isArray(instance?.vnode.props?.onWheel)) {
        cleanups.push(
          onWindowWheel(win, (event) => emit('wheel', event), {
            contains: (position) => !hitRegion.value || hitRegion.value.contains(position),
          }),
        )
      }
      syncHitRegion()
      if (props.visible) win.show()
      else if (props.main) win.hide()
      emit('ready', win)
    })

    watch(
      () => props.visible,
      (visible) => {
        const win = controller.value
        if (!win || win.visible === visible) return
        if (visible) win.show()
        else win.hide()
      },
    )
    watch(
      () => [props.transparent, props.borderless, props.alwaysOnTop, props.resizable, props.focus, props.allSpaces] as const,
      () => {
        controller.value?.setFlags({
          transparent: props.transparent,
          borderless: props.borderless,
          alwaysOnTop: props.alwaysOnTop,
          resizable: props.resizable,
          focus: props.focus,
          allSpaces: props.allSpaces,
        })
      },
    )
    watch(
      () => props.size,
      (size) => {
        if (size) controller.value?.setFrame({ width: size.width, height: size.height })
      },
      { deep: true },
    )
    watch(() => props.hitShapes, syncHitRegion)
    watch(
      () => props.title,
      (title) => {
        if (controller.value && title !== undefined) controller.value.node.title = title
      },
    )

    onBeforeUnmount(() => {
      for (const cleanup of cleanups.splice(0)) cleanup()
      hitRegion.value?.dispose()
      hitRegion.value = null
      if (!props.main) controller.value?.dispose()
      controller.value = null
    })

    return () => {
      const content = slots.default?.()
      if (props.main) return content
      // Created hidden: the window appears once its frame and flags are set.
      return h(
        'Window',
        {
          ref: (value: unknown) => {
            node.value = value && Window.is_instance(value) ? markRaw(value) : null
          },
          visible: false,
          wrap_controls: false,
        },
        content,
      )
    }
  },
})
