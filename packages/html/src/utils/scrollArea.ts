import {
  getCurrentInstance,
  inject,
  onBeforeUnmount,
  provide,
  type InjectionKey,
} from '@vue/runtime-core'
import { Control, InputEventMouseButton, ProjectSettings } from 'godot'
import { isTaken, MouseFilter, takePointer } from './controlInput.js'
import type { GodotPropBag } from './controlStyle.js'

type StopPress = () => void

/**
 * How far a finger moves before a list scrolls. Fingers do not keep still in a
 * tap, and without this each small move would be a scroll and no press.
 */
const TOUCH_SLOP = 8
const SLOP_SETTING = 'gui/common/default_scroll_deadzone'

/** A list, for the controls in it. */
class ScrollArea {
  private readonly presses = new Set<StopPress>()

  /** `outer` is the list around this one, which scrolls with the same finger. */
  constructor(private readonly outer: ScrollArea | null) {}

  add(stop: StopPress): void {
    this.presses.add(stop)
    this.outer?.add(stop)
  }
  delete(stop: StopPress): void {
    this.presses.delete(stop)
    this.outer?.delete(stop)
  }
  stopPresses(): void {
    for (const stop of [...this.presses]) stop()
  }
}

const scrollAreaKey: InjectionKey<ScrollArea> = Symbol(
  'vue-godot.html.scroll-area',
)

/** For the component of a `ScrollContainer`, which has to be its root node. */
export function useScrollArea() {
  const instance = getCurrentInstance()
  const area = new ScrollArea(instance ? inject(scrollAreaKey, null) : null)
  if (instance) provide(scrollAreaKey, area)

  return {
    applyTouchProps(nodeProps: GodotPropBag): void {
      // A project that has chosen a distance keeps it.
      if (!(Number(ProjectSettings.get_setting(SLOP_SETTING, 0)) > 0)) {
        nodeProps['scroll_deadzone'] = TOUCH_SLOP
      }
      nodeProps['onGuiInput'] = (event: unknown) => {
        // The list needs the finger, but not the mouse. It ends here, as at a control outside of a list.
        const node: unknown = instance?.vnode.el
        if (
          InputEventMouseButton.is_instance(event) &&
          isTaken(event) &&
          Control.is_instance(node)
        ) {
          node.accept_event()
        }
      }
    },
    /** For the signal `scroll_started`: the finger scrolls, so it does not press. */
    stopPresses: () => area.stopPresses(),
  }
}

/**
 * For a control that takes a press. In a list it gives what it gets to the list too, or a finger that starts on it would not
 * scroll. `stopPress` runs when the list begins to scroll.
 */
export function useScrollAreaPress(stopPress?: StopPress) {
  const area = getCurrentInstance() ? inject(scrollAreaKey, null) : null
  if (area && stopPress) {
    area.add(stopPress)
    onBeforeUnmount(() => area.delete(stopPress))
  }

  return {
    /** What the control does with the mouse and the finger. */
    mouseFilter: area ? MouseFilter.PASS : MouseFilter.STOP,
    /** After the control has read the event: the controls around the list leave it alone. */
    take(event: unknown): void {
      if (area) takePointer(event)
    },
    /** For a button of Godot, which reads its events itself. */
    applyButtonProps(nodeProps: GodotPropBag): void {
      if (!area) return
      nodeProps['mouse_filter'] = MouseFilter.PASS
      nodeProps['onGuiInput'] = takePointer
    },
  }
}
