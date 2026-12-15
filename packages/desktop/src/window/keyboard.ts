// Keyboard focus for windows that must not take the focus (a companion
// window beside other apps). In `on-demand` mode the window has
// WINDOW_FLAG_NO_FOCUS; when a text field in it gets the GUI focus (the user
// clicked it) the window becomes key and the app active; when the field is
// dismissed (Return, Escape, click elsewhere in the window) the window gives
// up the key status and, on macOS, the app that was in front before gets the
// focus back. While no field is active the window never becomes key.
import { BaseButton, Control, DisplayServer, InputEventKey, InputEventMouseButton, LineEdit, TextEdit, Window } from 'godot'
import { nativeDesktop } from '../native/bridge.js'
import { scheduler } from '../utils/scheduler.js'
import { connectSignal } from '../utils/signals.js'

export type KeyboardFocusMode = 'normal' | 'never' | 'on-demand'

/** Node meta key: a Control with this meta set to true counts as a text field. */
export const KEYBOARD_INPUT_META = 'vue_godot_keyboard_input'

const KEY_ESCAPE = 4194305
const MOUSE_BUTTON_LEFT = 1

export interface KeyboardFocusController {
  readonly mode: KeyboardFocusMode
  /** True while a text field holds the keyboard. */
  readonly active: boolean
  setMode(mode: KeyboardFocusMode): void
  /** Make the window key for typing now (the text field already has the GUI focus). */
  begin(): boolean
  /** Give up the keyboard; `restoreFocus` hands the focus back to the previous app (macOS). */
  end(options?: { restoreFocus?: boolean }): void
  onChange(handler: (active: boolean, detail: { restoredApp?: string }) => void): () => void
  dispose(): void
}

interface KeyboardHost {
  readonly node: Window
  readonly id: number
  readonly handle: number
}

export function isTextInputControl(control: unknown): control is Control {
  if (!control) return false
  if (LineEdit.is_instance(control) || TextEdit.is_instance(control)) return true
  const node = control as Control
  try {
    return node.has_meta(KEYBOARD_INPUT_META) && node.get_meta(KEYBOARD_INPUT_META) === true
  } catch {
    return false
  }
}

export function createKeyboardFocusController(host: KeyboardHost): KeyboardFocusController {
  let mode: KeyboardFocusMode = 'normal'
  let active = false
  let field: Control | null = null
  const listeners = new Set<(active: boolean, detail: { restoredApp?: string }) => void>()
  let modeCleanups: Array<() => void> = []
  let fieldCleanups: Array<() => void> = []

  const notify = (value: boolean, detail: { restoredApp?: string } = {}) => {
    for (const listener of [...listeners]) listener(value, detail)
  }

  const releaseField = () => {
    for (const cleanup of fieldCleanups.splice(0)) cleanup()
    field = null
  }

  const endIfFocusLeftTextInput = () => {
    if (!active) return
    const owner = host.node.gui_get_focus_owner()
    if (!isTextInputControl(owner)) controller.end({ restoreFocus: true })
  }

  const watchField = (control: Control) => {
    releaseField()
    field = control
    fieldCleanups.push(connectSignal(control.focus_exited, () => scheduler().nextFrame(endIfFocusLeftTextInput)))
    if (LineEdit.is_instance(control)) {
      // Return submits the line: give the keyboard back after the app's handler ran.
      fieldCleanups.push(
        connectSignal(control.text_submitted, () =>
          scheduler().nextFrame(() => {
            if (field === control && control.has_focus()) control.release_focus()
          }),
        ),
      )
    }
  }

  const installOnDemand = () => {
    modeCleanups.push(
      connectSignal(host.node.gui_focus_changed, (control: Control) => {
        if (!isTextInputControl(control)) return
        watchField(control)
        if (!active) controller.begin()
        // Godot 4.3+ LineEdit: focused is not editing; Return would only start editing.
        if (LineEdit.is_instance(control)) {
          scheduler().nextFrame(() => {
            if (field === control && control.has_focus() && !control.is_editing()) control.edit()
          })
        }
      }),
    )
    modeCleanups.push(
      connectSignal(host.node.window_input, (event: unknown) => {
        if (!active) return
        if (InputEventKey.is_instance(event) && event.pressed && !event.echo && Number(event.keycode) === KEY_ESCAPE) {
          host.node.gui_release_focus()
          return
        }
        if (InputEventMouseButton.is_instance(event) && event.pressed && Number(event.button_index) === MOUSE_BUTTON_LEFT) {
          // A press outside the active field dismisses it, unless it lands on another text field.
          scheduler().nextFrame(() => {
            const hovered = host.node.gui_get_hovered_control()
            if (!isTextInputControl(hovered) && !(hovered && BaseButton.is_instance(hovered))) {
              host.node.gui_release_focus()
            }
          })
        }
      }),
    )
    modeCleanups.push(
      nativeDesktop.connect('app_activation_changed', (isActive) => {
        // The user clicked into another app: that app keeps the focus.
        if (isActive !== true && active) {
          controller.end({ restoreFocus: false })
          host.node.gui_release_focus()
        }
      }),
    )
  }

  const controller: KeyboardFocusController = {
    get mode() {
      return mode
    },
    get active() {
      return active
    },
    setMode(next) {
      if (next === mode) return
      if (active) controller.end({ restoreFocus: false })
      for (const cleanup of modeCleanups.splice(0)) cleanup()
      mode = next
      host.node.unfocusable = next !== 'normal'
      if (next === 'on-demand') installOnDemand()
    },
    begin() {
      if (mode !== 'on-demand' || active) return active
      active = true
      host.node.unfocusable = false
      const handle = host.handle
      if (handle && nativeDesktop.hasFeature('keyboard-input')) {
        nativeDesktop.beginKeyboardInput(handle)
      } else {
        DisplayServer.window_move_to_foreground(Math.max(0, host.id))
      }
      notify(true)
      return true
    },
    end(options = {}) {
      if (!active) return
      active = false
      releaseField()
      host.node.unfocusable = mode !== 'normal'
      let restoredApp: string | undefined
      const handle = host.handle
      if (handle && nativeDesktop.hasFeature('keyboard-input')) {
        const result = nativeDesktop.endKeyboardInput(handle, options.restoreFocus !== false)
        if (result.restored) restoredApp = result.app
      }
      notify(false, restoredApp ? { restoredApp } : {})
    },
    onChange(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    dispose() {
      if (active) controller.end({ restoreFocus: false })
      for (const cleanup of modeCleanups.splice(0)) cleanup()
      listeners.clear()
    },
  }
  return controller
}
