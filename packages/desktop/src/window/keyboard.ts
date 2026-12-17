// Keyboard focus for windows that must not take the focus (a companion
// window beside other apps). In `on-demand` mode the window has
// WINDOW_FLAG_NO_FOCUS. On macOS with the add-on (`nonactivating-input-panel`),
// focusing a LineEdit opens a native non-activating NSPanel (`NSWindowStyleMaskNonactivatingPanel`)
// positioned over the field so it receives keyboard and CJK IME input without
// activating the app or switching Spaces. Elsewhere, the window becomes key
// while a text field is edited and gives focus back when dismissed.
import {
  BaseButton,
  Color,
  Control,
  DisplayServer,
  InputEventKey,
  InputEventMouseButton,
  LineEdit,
  TextEdit,
  Window,
} from 'godot'
import { nativeDesktop } from '../native/bridge.js'
import { scheduler } from '../utils/scheduler.js'
import { connectSignal } from '../utils/signals.js'

export type KeyboardFocusMode = 'normal' | 'never' | 'on-demand'

/** Node meta key: a Control with this meta set to true counts as a text field. */
export const KEYBOARD_INPUT_META = 'vue_godot_keyboard_input'

const KEY_ESCAPE = 4194305
const MOUSE_BUTTON_LEFT = 1
const PANEL_HIDDEN_COLORS = [
  'font_color',
  'font_selected_color',
  'font_placeholder_color',
  'caret_color',
] as const

export interface KeyboardFocusController {
  readonly mode: KeyboardFocusMode
  /** True while a text field holds the keyboard. */
  readonly active: boolean
  setMode(mode: KeyboardFocusMode): void
  /** Make the window (or non-activating input panel) key for typing now. */
  begin(): boolean
  /** Give up the keyboard; `restoreFocus` hands the focus back to the previous app (macOS fallback). */
  end(options?: { restoreFocus?: boolean }): void
  onChange(
    handler: (active: boolean, detail: { restoredApp?: string }) => void,
  ): () => void
  dispose(): void
}

interface KeyboardHost {
  readonly node: Window
  readonly id: number
  readonly handle: number
}

interface ThemeColorEntry {
  hadOverride: boolean
  previous: Color | null
}

const colorToDict = function (value: unknown): Record<string, number> | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const c = value as { r?: unknown; g?: unknown; b?: unknown; a?: unknown }
  if (
    typeof c.r !== 'number' ||
    typeof c.g !== 'number' ||
    typeof c.b !== 'number'
  ) {
    return null
  }
  return {
    r: c.r,
    g: c.g,
    b: c.b,
    a: typeof c.a === 'number' ? c.a : 1,
  }
}

const readPanelOptions = function (
  host: KeyboardHost,
  control: LineEdit,
): Record<string, unknown> {
  const scale = Number(host.node.content_scale_factor) || 1
  const rect = control.get_global_rect?.()
  const pos = rect?.position ?? control.get_global_transform?.()?.origin ?? { x: 0, y: 0 }
  const sz = rect?.size ?? control.size ?? { x: 200, y: 34 }
  const options: Record<string, unknown> = {
    x: Number(pos.x) / scale,
    y: Number(pos.y) / scale,
    width: Math.max(1, Number(sz.x) / scale),
    height: Math.max(1, Number(sz.y) / scale),
    text: String(control.text ?? ''),
    placeholder: String(control.placeholder_text ?? ''),
    max_length: Number(control.max_length ?? 0),
  }
  try {
    const fontSize = Number(control.get_theme_font_size?.('font_size'))
    if (Number.isFinite(fontSize) && fontSize > 0) {
      options.font_size = fontSize
    }
  } catch {
    // Use native default font size.
  }
  try {
    const textColor = colorToDict(control.get_theme_color?.('font_color'))
    if (textColor) {
      options.text_color = textColor
    }
    const placeholderColor = colorToDict(
      control.get_theme_color?.('font_placeholder_color'),
    )
    if (placeholderColor) {
      options.placeholder_color = placeholderColor
    }
  } catch {
    // Use native default colors.
  }
  try {
    const style = control.get_theme_stylebox?.('normal') as
      | {
          content_margin_left?: number
          content_margin_right?: number
          content_margin_top?: number
          content_margin_bottom?: number
        }
      | null
      | undefined
    if (style) {
      if (typeof style.content_margin_left === 'number' && style.content_margin_left >= 0) {
        options.padding_left = style.content_margin_left
      }
      if (typeof style.content_margin_right === 'number' && style.content_margin_right >= 0) {
        options.padding_right = style.content_margin_right
      }
      if (typeof style.content_margin_top === 'number' && style.content_margin_top >= 0) {
        options.padding_top = style.content_margin_top
      }
      if (typeof style.content_margin_bottom === 'number' && style.content_margin_bottom >= 0) {
        options.padding_bottom = style.content_margin_bottom
      }
    }
  } catch {
    // Use native default padding.
  }
  return options
}

const hideLineEditGlyphs = function (control: LineEdit): () => void {
  const saved = new Map<string, ThemeColorEntry>()
  const transparent = new Color(0, 0, 0, 0)
  for (const key of PANEL_HIDDEN_COLORS) {
    try {
      const hadOverride = control.has_theme_color_override?.(key) === true
      const previous = hadOverride ? control.get_theme_color?.(key) ?? null : null
      saved.set(key, { hadOverride, previous })
      control.add_theme_color_override?.(key, transparent)
    } catch {
      // Mock or headless control without theme color APIs.
    }
  }
  return () => {
    for (const [key, entry] of saved) {
      try {
        if (entry.hadOverride && entry.previous) {
          control.add_theme_color_override?.(key, entry.previous)
        } else {
          control.remove_theme_color_override?.(key)
        }
      } catch {
        // Control already freed.
      }
    }
  }
}

export function isTextInputControl(control: unknown): control is Control {
  if (!control) {
    return false
  }
  if (LineEdit.is_instance(control) || TextEdit.is_instance(control)) {
    return true
  }
  const node = control as Control
  try {
    return (
      node.has_meta(KEYBOARD_INPUT_META) &&
      node.get_meta(KEYBOARD_INPUT_META) === true
    )
  } catch {
    return false
  }
}

export function createKeyboardFocusController(
  host: KeyboardHost,
): KeyboardFocusController {
  let mode: KeyboardFocusMode = 'normal'
  let active = false
  let field: Control | null = null
  let panelSession = 0
  let panelField: LineEdit | null = null
  let restorePanelGlyphs: (() => void) | null = null
  const listeners = new Set<
    (active: boolean, detail: { restoredApp?: string }) => void
  >()
  let modeCleanups: Array<() => void> = []
  let fieldCleanups: Array<() => void> = []
  let panelCleanups: Array<() => void> = []

  const notify = (value: boolean, detail: { restoredApp?: string } = {}) => {
    for (const listener of [...listeners]) {
      listener(value, detail)
    }
  }

  const releaseField = () => {
    for (const cleanup of fieldCleanups.splice(0)) {
      cleanup()
    }
    field = null
  }

  const cleanupPanelState = (closeNative: boolean) => {
    const session = panelSession
    panelSession = 0
    panelField = null
    for (const cleanup of panelCleanups.splice(0)) {
      cleanup()
    }
    restorePanelGlyphs?.()
    restorePanelGlyphs = null
    if (closeNative && session > 0) {
      nativeDesktop.endInputPanel(session)
    }
  }

  const endIfFocusLeftTextInput = () => {
    if (!active) {
      return
    }
    const owner = host.node.gui_get_focus_owner()
    if (!isTextInputControl(owner)) {
      controller.end({ restoreFocus: true })
    }
  }

  const watchField = (control: Control) => {
    releaseField()
    field = control
    fieldCleanups.push(
      connectSignal(control.focus_exited, () =>
        scheduler().nextFrame(endIfFocusLeftTextInput),
      ),
    )
    if (control.tree_exited) {
      fieldCleanups.push(
        connectSignal(control.tree_exited, () => {
          if (active && field === control) {
            controller.end({ restoreFocus: false })
          }
        }),
      )
    }
    if (LineEdit.is_instance(control)) {
      // Return submits the line (fallback path): give keyboard back after handler runs.
      fieldCleanups.push(
        connectSignal(control.text_submitted, () =>
          scheduler().nextFrame(() => {
            if (field === control && control.has_focus()) {
              control.release_focus()
            }
          }),
        ),
      )
    }
  }

  const beginPanel = (handle: number, target: LineEdit): boolean => {
    const started = nativeDesktop.beginInputPanel(
      handle,
      readPanelOptions(host, target),
    )
    if (!started.ok || started.session <= 0) {
      return false
    }
    panelSession = started.session
    panelField = target
    restorePanelGlyphs = hideLineEditGlyphs(target)
    const session = panelSession
    panelCleanups.push(
      nativeDesktop.connect('input_panel_changed', (sid: unknown, text: unknown) => {
        if (Number(sid) === session && panelField) {
          panelField.text = String(text ?? '')
        }
      }),
    )
    panelCleanups.push(
      nativeDesktop.connect('input_panel_submitted', (sid: unknown, text: unknown) => {
        if (Number(sid) !== session) {
          return
        }
        const submittedTarget = panelField
        const value = String(text ?? '')
        active = false
        cleanupPanelState(false)
        releaseField()
        if (submittedTarget) {
          submittedTarget.text = value
          submittedTarget.text_submitted.emit(value)
          if (submittedTarget.has_focus()) {
            submittedTarget.release_focus()
          }
        }
        notify(false, {})
      }),
    )
    panelCleanups.push(
      nativeDesktop.connect('input_panel_ended', (sid: unknown) => {
        if (Number(sid) !== session) {
          return
        }
        const endedTarget = panelField
        active = false
        cleanupPanelState(false)
        releaseField()
        if (endedTarget && endedTarget.has_focus()) {
          endedTarget.release_focus()
        }
        notify(false, {})
      }),
    )
    if (target.resized) {
      panelCleanups.push(
        connectSignal(target.resized, () => {
          if (panelSession === session && panelField && host.handle) {
            nativeDesktop.updateInputPanel(
              session,
              host.handle,
              readPanelOptions(host, panelField),
            )
          }
        }),
      )
    }
    return true
  }

  const installOnDemand = () => {
    modeCleanups.push(
      connectSignal(host.node.gui_focus_changed, (control: Control) => {
        if (!isTextInputControl(control)) {
          return
        }
        watchField(control)
        if (!active) {
          controller.begin()
        }
        // Godot 4.3+ LineEdit: focused is not editing; Return would only start editing.
        // Skip when the native non-activating NSPanel handles text entry.
        if (LineEdit.is_instance(control) && panelSession === 0) {
          scheduler().nextFrame(() => {
            if (
              panelSession === 0 &&
              field === control &&
              control.has_focus() &&
              !control.is_editing()
            ) {
              control.edit()
            }
          })
        }
      }),
    )
    modeCleanups.push(
      connectSignal(host.node.window_input, (event: unknown) => {
        if (!active) {
          return
        }
        if (
          InputEventKey.is_instance(event) &&
          event.pressed &&
          !event.echo &&
          Number(event.keycode) === KEY_ESCAPE
        ) {
          host.node.gui_release_focus()
          return
        }
        if (
          InputEventMouseButton.is_instance(event) &&
          event.pressed &&
          Number(event.button_index) === MOUSE_BUTTON_LEFT
        ) {
          // A press outside the active field dismisses it, unless it lands on another text field.
          scheduler().nextFrame(() => {
            const hovered = host.node.gui_get_hovered_control()
            if (
              !isTextInputControl(hovered) &&
              !(hovered && BaseButton.is_instance(hovered))
            ) {
              host.node.gui_release_focus()
            }
          })
        }
      }),
    )
    modeCleanups.push(
      nativeDesktop.connect('app_activation_changed', (isActive) => {
        // The user clicked into another app (fallback activation path): that app keeps focus.
        if (isActive !== true && active && panelSession === 0) {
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
      if (next === mode) {
        return
      }
      if (active) {
        controller.end({ restoreFocus: false })
      }
      for (const cleanup of modeCleanups.splice(0)) {
        cleanup()
      }
      mode = next
      host.node.unfocusable = next !== 'normal'
      if (next === 'on-demand') {
        installOnDemand()
      }
    },
    begin() {
      if (mode !== 'on-demand' || active) {
        return active
      }
      active = true
      const handle = host.handle
      if (
        handle &&
        field &&
        LineEdit.is_instance(field) &&
        nativeDesktop.hasFeature('nonactivating-input-panel') &&
        beginPanel(handle, field)
      ) {
        notify(true)
        return true
      }
      host.node.unfocusable = false
      if (handle && nativeDesktop.hasFeature('keyboard-input')) {
        nativeDesktop.beginKeyboardInput(handle)
      } else {
        DisplayServer.window_move_to_foreground(Math.max(0, host.id))
      }
      notify(true)
      return true
    },
    end(options = {}) {
      if (!active) {
        return
      }
      active = false
      const hadPanel = panelSession > 0
      cleanupPanelState(true)
      releaseField()
      host.node.unfocusable = mode !== 'normal'
      let restoredApp: string | undefined
      const handle = host.handle
      if (!hadPanel && handle && nativeDesktop.hasFeature('keyboard-input')) {
        const result = nativeDesktop.endKeyboardInput(
          handle,
          options.restoreFocus !== false,
        )
        if (result.restored) {
          restoredApp = result.app
        }
      }
      notify(false, restoredApp ? { restoredApp } : {})
    },
    onChange(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    dispose() {
      if (active) {
        controller.end({ restoreFocus: false })
      }
      for (const cleanup of modeCleanups.splice(0)) {
        cleanup()
      }
      listeners.clear()
    },
  }
  return controller
}
