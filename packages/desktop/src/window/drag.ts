// Move a window by pressing and dragging in it. A press on an interactive
// Control (button, text field, slider, list…) is left to that Control; a
// press anywhere else drags once the mouse moved past a small threshold, and
// a release without movement is reported as a click. The point the user
// pressed stays under the mouse: the distance moved before the drag started
// is applied too.
import {
  BaseButton,
  Control,
  DisplayServer,
  InputEventMouseButton,
  InputEventMouseMotion,
  ItemList,
  LineEdit,
  Range,
  TabBar,
  TextEdit,
  Tree,
  Vector2i,
} from 'godot'
import { connectSignal } from '../utils/signals.js'
import type { DesktopWindow } from './controller.js'
import { listScreens } from './screens.js'
import { screenAt } from './geometry.js'

/** Node meta key: a Control with this meta set to true never starts a drag. */
export const NO_DRAG_META = 'vue_godot_no_drag'

export interface WindowDragOptions {
  /** Movement in points before the drag starts. Default 3. */
  thresholdPt?: number
  /** Called for a press and release without a drag (position in window pixels). */
  onClick?: (position: { x: number; y: number }) => void
  /** Decide per hovered Control; default: not on interactive Controls. */
  canStartAt?: (hovered: Control | null) => boolean
  /** Only start inside this test (window pixels), e.g. a hit region's polygon. */
  contains?: (position: { x: number; y: number }) => boolean
}

export function isInteractiveControl(control: Control | null): boolean {
  if (!control) return false
  try {
    if (control.has_meta(NO_DRAG_META) && control.get_meta(NO_DRAG_META) === true) return true
  } catch {
    // Freed node.
  }
  return (
    BaseButton.is_instance(control) ||
    LineEdit.is_instance(control) ||
    TextEdit.is_instance(control) ||
    Range.is_instance(control) ||
    ItemList.is_instance(control) ||
    Tree.is_instance(control) ||
    TabBar.is_instance(control)
  )
}

const MOUSE_BUTTON_LEFT = 1

export function enableWindowDrag(win: DesktopWindow, options: WindowDragOptions = {}): () => void {
  const node = win.node
  let pressAt: { x: number; y: number } | null = null
  let pressWindowAt: { x: number; y: number } | null = null
  let localPress = { x: 0, y: 0 }
  let dragging = false
  let manual = false
  const canStart = options.canStartAt ?? ((hovered: Control | null) => !isInteractiveControl(hovered))

  const thresholdPx = () => {
    const mouse = DisplayServer.mouse_get_position()
    const screen = screenAt(listScreens(), { x: Number(mouse.x), y: Number(mouse.y) })
    return (options.thresholdPt ?? 3) * screen.scale
  }

  return connectSignal(node.window_input, (event: unknown) => {
    if (InputEventMouseButton.is_instance(event) && Number(event.button_index) === MOUSE_BUTTON_LEFT) {
      if (event.pressed) {
        const local = { x: Number(event.position.x), y: Number(event.position.y) }
        dragging = false
        manual = false
        pressAt = null
        if (options.contains && !options.contains(local)) return
        if (!canStart(node.gui_get_hovered_control())) return
        const mouse = DisplayServer.mouse_get_position()
        pressAt = { x: Number(mouse.x), y: Number(mouse.y) }
        pressWindowAt = { x: Number(node.position.x), y: Number(node.position.y) }
        localPress = local
      } else {
        if (pressAt && !dragging) options.onClick?.(localPress)
        pressAt = null
        dragging = false
        manual = false
      }
      return
    }
    if (!pressAt || !InputEventMouseMotion.is_instance(event)) return
    const raw = DisplayServer.mouse_get_position()
    const mouse = { x: Number(raw.x), y: Number(raw.y) }
    if (!dragging) {
      if (Math.hypot(mouse.x - pressAt.x, mouse.y - pressAt.y) < thresholdPx()) return
      dragging = true
      if (DisplayServer.has_feature(DisplayServer.Feature.FEATURE_WINDOW_DRAG)) {
        // The system moves the window from the mouse position at this point
        // until the button is released. Apply the distance moved so far first:
        // one motion event can carry all of it (a fast flick, or a test that
        // sends few events), and the pressed point stays under the mouse.
        if (pressWindowAt) {
          node.position = new Vector2i(pressWindowAt.x + mouse.x - pressAt.x, pressWindowAt.y + mouse.y - pressAt.y)
        }
        win.startDrag()
        pressAt = null
        return
      }
      manual = true
    }
    if (manual && pressWindowAt) {
      node.position = new Vector2i(pressWindowAt.x + mouse.x - pressAt.x, pressWindowAt.y + mouse.y - pressAt.y)
    }
  })
}
