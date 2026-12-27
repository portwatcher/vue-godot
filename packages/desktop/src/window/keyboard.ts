// Keyboard focus for windows that must not take the focus (a companion
// window beside other apps). In `on-demand` mode the window has
// WINDOW_FLAG_NO_FOCUS. On macOS with the add-on (`nonactivating-input-panel`),
// focusing an editable LineEdit opens a native non-activating NSPanel
// (`NSWindowStyleMaskNonactivatingPanel`, public AppKit API) positioned over
// the field so it receives keyboard and CJK IME input without activating the
// app or switching Spaces. Elsewhere (and for TextEdit / custom controls), the
// window becomes key while editing and gives focus back when dismissed.
import {
  BaseButton,
  Callable,
  Color,
  Control,
  DisplayServer,
  Input,
  InputEventKey,
  InputEventMouseButton,
  is_instance_valid,
  LineEdit,
  TextEdit,
  Window,
} from 'godot'
import { viewportPointToWindow } from '../hit-region/shapes.js'
import { nativeDesktop } from '../native/bridge.js'
import { scheduler } from '../utils/scheduler.js'
import { connectSignal } from '../utils/signals.js'

export type KeyboardFocusMode = 'normal' | 'never' | 'on-demand'

/** Node meta key: a Control with this meta set to true counts as a text field. */
export const KEYBOARD_INPUT_META = 'vue_godot_keyboard_input'
/**
 * Signal of a Control that changes the meta while it has the focus. The page of
 * `@vue-godot/dom` has both: its elements move the focus inside one Control.
 * `packages/css/src/host.ts` has the same two names. Neither package needs the
 * other, so change them together.
 */
export const KEYBOARD_INPUT_SIGNAL = 'vue_godot_keyboard_input_changed'

const KEY_ESCAPE = 4194305
const MOUSE_BUTTON_LEFT = 1
/** The system knows that a mouse button is up before its event is here. After this many frames no event comes any more. */
const LOST_RELEASE_FRAMES = 5
const PANEL_HIDDEN_COLORS = [
  'font_color',
  'font_selected_color',
  'font_placeholder_color',
  'caret_color',
] as const

export interface KeyboardFocusController {
  readonly mode: KeyboardFocusMode
  /** True while a text field holds the keyboard (via panel or window focus). */
  readonly active: boolean
  /** True only when the Godot window itself must stay focusable (fallback path, not NSPanel). */
  readonly holdsWindowFocus: boolean
  setMode(mode: KeyboardFocusMode): void
  /** Make the window (or non-activating input panel) key for typing now. */
  begin(): boolean
  /**
   * Give up the keyboard; `restoreFocus` hands the focus back to the previous app (macOS fallback), but
   * not when the user has gone on to another window meanwhile.
   */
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
  readonly visible?: boolean
  onNativeWindow?: (handler: (handle: number) => void) => () => void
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

/**
 * Geometry and font/padding options in AppKit content points (never includes
 * `text`, so resize/move updates cannot overwrite in-flight typing or IME).
 */
const readPanelRectOptions = function (
  host: KeyboardHost,
  control: LineEdit,
): Record<string, unknown> {
  const viewport = control.get_viewport?.() ?? host.node
  const rect = control.get_global_rect?.()
  const origin = rect?.position ?? control.get_global_transform?.()?.origin ?? { x: 0, y: 0 }
  const rectSize = rect?.size ?? control.size ?? { x: 200, y: 34 }
  const rawX = Number(origin.x)
  const rawY = Number(origin.y)
  const rawW = Math.max(1, Number(rectSize.x))
  const rawH = Math.max(1, Number(rectSize.y))

  const topLeftPx = viewportPointToWindow(viewport, { x: rawX, y: rawY }, host.node)
  const bottomRightPx = viewportPointToWindow(
    viewport,
    { x: rawX + rawW, y: rawY + rawH },
    host.node,
  )
  const pointScale = Number(DisplayServer.screen_get_max_scale()) || 1
  const pxW = Math.max(1, bottomRightPx.x - topLeftPx.x)
  const pxH = Math.max(1, bottomRightPx.y - topLeftPx.y)
  const transformScale = rawH > 0 ? pxH / rawH : Number(host.node.content_scale_factor) || 1
  const metricScale = transformScale / pointScale

  const options: Record<string, unknown> = {
    x: topLeftPx.x / pointScale,
    y: topLeftPx.y / pointScale,
    width: Math.max(1, pxW / pointScale),
    height: Math.max(1, pxH / pointScale),
  }
  try {
    const fontSize = Number(control.get_theme_font_size?.('font_size'))
    if (Number.isFinite(fontSize) && fontSize > 0) {
      options.font_size = fontSize * metricScale
    }
  } catch {
    // Use native default font size.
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
        options.padding_left = style.content_margin_left * metricScale
      }
      if (typeof style.content_margin_right === 'number' && style.content_margin_right >= 0) {
        options.padding_right = style.content_margin_right * metricScale
      }
      if (typeof style.content_margin_top === 'number' && style.content_margin_top >= 0) {
        options.padding_top = style.content_margin_top * metricScale
      }
      if (typeof style.content_margin_bottom === 'number' && style.content_margin_bottom >= 0) {
        options.padding_bottom = style.content_margin_bottom * metricScale
      }
    }
  } catch {
    // Use native default padding.
  }
  return options
}

const readPanelOptions = function (
  host: KeyboardHost,
  control: LineEdit,
): Record<string, unknown> {
  const options: Record<string, unknown> = {
    ...readPanelRectOptions(host, control),
    text: String(control.text ?? ''),
    placeholder: String(control.placeholder_text ?? ''),
    max_length: Number(control.max_length ?? 0),
    secret: control.secret === true,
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
  return options
}

const hideLineEditGlyphs = function (control: LineEdit): {
  keepHidden: () => void
  restore: () => void
} {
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
  let applying = false
  const keepHidden = function (): void {
    if (applying || !is_instance_valid(control)) {
      return
    }
    applying = true
    try {
      for (const key of PANEL_HIDDEN_COLORS) {
        try {
          const hadOverride = control.has_theme_color_override?.(key) === true
          const current = control.get_theme_color?.(key)
          if (!hadOverride) {
            // An override was removed while the panel was open: keep glyphs hidden
            // without pinning the inherited theme color on restore.
            saved.set(key, { hadOverride: false, previous: null })
            control.add_theme_color_override?.(key, transparent)
          } else if (current && Number(current.a) > 0) {
            saved.set(key, { hadOverride: true, previous: current })
            control.add_theme_color_override?.(key, transparent)
          }
        } catch {
          // Ignore missing theme methods.
        }
      }
    } finally {
      applying = false
    }
  }
  const restore = function (): void {
    if (!is_instance_valid(control)) {
      return
    }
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
  return { keepHidden, restore }
}

const syncLineEditText = function (target: LineEdit, value: string): void {
  if (!is_instance_valid(target)) {
    return
  }
  if (String(target.text ?? '') !== value) {
    target.text = value
    target.text_changed?.emit(value)
  }
}

export function isTextInputControl(control: unknown): control is Control {
  if (!control) {
    return false
  }
  if (LineEdit.is_instance(control)) {
    return control.editable !== false
  }
  if (TextEdit.is_instance(control)) {
    return control.editable !== false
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

/** A page with elements of its own, see `KEYBOARD_INPUT_SIGNAL`. */
const isPageControl = function (control: Control | null): control is Control {
  return control?.has_signal(KEYBOARD_INPUT_SIGNAL) === true
}

type KeyboardSessionKind = 'none' | 'panel' | 'fallback'

export function createKeyboardFocusController(
  host: KeyboardHost,
): KeyboardFocusController {
  let mode: KeyboardFocusMode = 'normal'
  let disposed = false
  let sessionKind: KeyboardSessionKind = 'none'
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
  let watchedPage: Control | null = null
  let stopWatchingPage: () => void = () => undefined
  let stopWaiting: () => void = () => undefined
  const pendingFocusReleases = new Set<() => void>()

  const notify = (value: boolean, detail: { restoredApp?: string } = {}) => {
    for (const listener of [...listeners]) {
      listener(value, detail)
    }
  }

  const isHostVisible = (): boolean => {
    if (host.visible === false || host.node.visible === false) {
      return false
    }
    try {
      const winId = host.id
      if (
        winId >= 0 &&
        DisplayServer.WindowMode &&
        DisplayServer.window_get_mode(winId) ===
          DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
      ) {
        return false
      }
    } catch {
      // Ignore missing DisplayServer mode in headless/mock environments.
    }
    return true
  }

  const canUsePanel = (control: Control | null): control is LineEdit =>
    Boolean(
      host.handle &&
      control &&
      LineEdit.is_instance(control) &&
      control.editable !== false &&
      nativeDesktop.hasFeature('nonactivating-input-panel'),
    )

  const startFallback = (): boolean => {
    if (!isHostVisible()) {
      return false
    }
    // Clear WINDOW_FLAG_NO_FOCUS BEFORE makeKeyAndOrderFront / window_move_to_foreground
    // so AppKit's canBecomeKeyWindow is YES when the window is made key.
    host.node.unfocusable = false
    const handle = host.handle
    if (handle && nativeDesktop.hasFeature('keyboard-input')) {
      const started = nativeDesktop.beginKeyboardInput(handle)
      if (!started.ok) {
        host.node.unfocusable = mode !== 'normal'
        return false
      }
    } else {
      DisplayServer.window_move_to_foreground(Math.max(0, host.id))
    }
    sessionKind = 'fallback'
    return true
  }

  const endFallback = (restoreFocus: boolean): string | undefined => {
    host.node.unfocusable = mode !== 'normal'
    const handle = host.handle
    if (handle && nativeDesktop.hasFeature('keyboard-input')) {
      const result = nativeDesktop.endKeyboardInput(handle, restoreFocus)
      if (result.restored) {
        return result.app
      }
    }
    return undefined
  }

  const clearPendingFocusReleases = (): void => {
    for (const cancel of [...pendingFocusReleases]) {
      cancel()
    }
    pendingFocusReleases.clear()
  }

  const releaseControlFocus = (control: Control | null): void => {
    if (
      disposed ||
      mode !== 'on-demand' ||
      !control ||
      !is_instance_valid(control) ||
      !control.has_focus()
    ) {
      return
    }
    // Defer release_focus() to process_frame so Godot finishes
    // Viewport::_gui_control_grab_focus (NOTIFICATION_FOCUS_ENTER) and
    // _gui_call_input before focus leaves the field; calling release_focus()
    // synchronously inside gui_focus_changed causes LineEdit to re-grab focus
    // (re-opening the panel or recursing) and delivers focus_entered after
    // focus_exited on TextEdit.
    let done = false
    let cancel: () => void = () => undefined
    const run = () => {
      done = true
      pendingFocusReleases.delete(cancel)
      if (
        !disposed &&
        mode === 'on-demand' &&
        field !== control &&
        is_instance_valid(control) &&
        control.has_focus()
      ) {
        control.release_focus()
      }
    }
    cancel = scheduler().nextFrame(run)
    if (!done) {
      pendingFocusReleases.add(cancel)
    }
  }

  const abortHidden = (control: Control | null): void => {
    sessionKind = 'none'
    cleanupPanelState(false)
    releaseField()
    host.node.unfocusable = mode !== 'normal'
    releaseControlFocus(control)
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

  /**
   * Gives the keyboard back if no text field has the focus now. While a mouse button is down it asks again in the next
   * frame: Godot takes the mouse away from a window that loses the keyboard, so a press would be no click and a drag
   * would end. The release can get lost, for example when the system moves the window with this press.
   */
  const endIfFocusLeftTextInput = (framesUp = 0): void => {
    stopWaiting()
    if (
      sessionKind === 'none' ||
      isTextInputControl(host.node.gui_get_focus_owner())
    ) {
      return
    }
    if (
      sessionKind === 'fallback' &&
      Number(Input.get_mouse_button_mask()) !== 0 &&
      framesUp < LOST_RELEASE_FRAMES
    ) {
      const isUp =
        DisplayServer.has_feature(DisplayServer.Feature.FEATURE_MOUSE) &&
        Number(DisplayServer.mouse_get_button_state()) === 0
      stopWaiting = scheduler().nextFrame(() =>
        endIfFocusLeftTextInput(isUp ? framesUp + 1 : 0),
      )
      return
    }
    controller.end({ restoreFocus: true })
  }

  const watchField = (control: Control) => {
    releaseField()
    field = control
    fieldCleanups.push(
      connectSignal(control.focus_exited, () =>
        scheduler().nextFrame(() => endIfFocusLeftTextInput()),
      ),
    )
    if (control.tree_exited) {
      fieldCleanups.push(
        connectSignal(control.tree_exited, () => {
          if (sessionKind !== 'none' && field === control) {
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
            if (
              sessionKind === 'fallback' &&
              field === control &&
              is_instance_valid(control) &&
              control.has_focus()
            ) {
              control.release_focus()
            }
          }),
        ),
      )
    }
  }

  const startPanel = (target: LineEdit): 'ok' | 'hidden' | 'failed' => {
    if (!isHostVisible()) {
      return 'hidden'
    }
    const handle = host.handle
    if (!handle) {
      return 'failed'
    }
    const started = nativeDesktop.beginInputPanel(
      handle,
      readPanelOptions(host, target),
    )
    if (!started.ok || started.session <= 0) {
      return started.error === 'parent-hidden' ? 'hidden' : 'failed'
    }
    sessionKind = 'panel'
    panelSession = started.session
    panelField = target
    const glyphs = hideLineEditGlyphs(target)
    restorePanelGlyphs = glyphs.restore
    const session = panelSession
    const openedHandle = handle

    // Re-hide immediately on theme_changed (before NOTIFICATION_DRAW) to avoid
    // a 1-frame double-glyph flash when <Input :style> patches font_color.
    if (target.theme_changed) {
      panelCleanups.push(
        connectSignal(target.theme_changed, () => {
          if (panelSession === session) {
            glyphs.keepHidden()
          }
        }),
      )
    }
    panelCleanups.push(scheduler().nextFrame(() => {
      if (panelSession === session) {
        glyphs.keepHidden()
      }
    }))
    if (target.draw) {
      panelCleanups.push(
        connectSignal(target.draw, () => {
          if (panelSession === session) {
            glyphs.keepHidden()
          }
        }),
      )
    }
    panelCleanups.push(
      nativeDesktop.connect('input_panel_changed', (sid: unknown, text: unknown) => {
        if (Number(sid) === session && panelField) {
          syncLineEditText(panelField, String(text ?? ''))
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
        sessionKind = 'none'
        cleanupPanelState(false)
        releaseField()
        host.node.unfocusable = mode !== 'normal'
        if (submittedTarget && is_instance_valid(submittedTarget)) {
          syncLineEditText(submittedTarget, value)
        }
        notify(false, {})
        if (submittedTarget && is_instance_valid(submittedTarget)) {
          submittedTarget.text_submitted.emit(value)
          if (is_instance_valid(submittedTarget) && submittedTarget.has_focus()) {
            submittedTarget.release_focus()
          }
        }
      }),
    )
    panelCleanups.push(
      nativeDesktop.connect('input_panel_ended', (sid: unknown) => {
        if (Number(sid) !== session) {
          return
        }
        const endedTarget = panelField
        sessionKind = 'none'
        cleanupPanelState(false)
        releaseField()
        host.node.unfocusable = mode !== 'normal'
        if (endedTarget && is_instance_valid(endedTarget) && endedTarget.has_focus()) {
          endedTarget.release_focus()
        }
        notify(false, {})
      }),
    )
    const updateGeometry = () => {
      if (
        panelSession === session &&
        panelField &&
        is_instance_valid(panelField) &&
        host.handle
      ) {
        nativeDesktop.updateInputPanel(
          session,
          host.handle,
          readPanelRectOptions(host, panelField),
        )
      }
    }
    if (target.resized) {
      panelCleanups.push(connectSignal(target.resized, updateGeometry))
    }
    if (target.item_rect_changed) {
      panelCleanups.push(connectSignal(target.item_rect_changed, updateGeometry))
    }
    if (host.onNativeWindow) {
      panelCleanups.push(
        host.onNativeWindow((nextHandle) => {
          if (panelSession === session && nextHandle !== openedHandle) {
            controller.end({ restoreFocus: false })
          }
        }),
      )
    }
    return 'ok'
  }

  /** Follows a page: the keyboard comes and goes while the focus of Godot stays on its Control. */
  const watchPage = (control: Control | null) => {
    if (watchedPage === control) {
      return
    }
    stopWatchingPage()
    if (!isPageControl(control)) {
      return
    }
    watchedPage = control
    let cancel: () => void = () => undefined
    const changed = new Callable(() => {
      cancel()
      // The page is in the middle of an event, and its focus can still move on.
      cancel = scheduler().nextFrame(() => {
        if (!is_instance_valid(control) || !control.has_focus()) {
          return
        }
        if (isTextInputControl(control)) {
          takeKeyboard(control)
        } else if (field === control) {
          endIfFocusLeftTextInput()
        }
      })
    })
    control.connect(KEYBOARD_INPUT_SIGNAL, changed)
    stopWatchingPage = () => {
      stopWatchingPage = () => undefined
      watchedPage = null
      cancel()
      if (is_instance_valid(control)) {
        control.disconnect(KEYBOARD_INPUT_SIGNAL, changed)
      }
    }
  }

  const takeKeyboard = (control: Control) => {
    if (!isHostVisible()) {
      if (sessionKind !== 'none') {
        controller.end({ restoreFocus: false })
      }
      releaseControlFocus(control)
      return
    }
    if (sessionKind !== 'none' && field !== control) {
      const wantPanel = canUsePanel(control)
      const sameKind =
        (sessionKind === 'panel' && wantPanel) ||
        (sessionKind === 'fallback' && !wantPanel)
      if (!sameKind) {
        // No in-place move between panel and fallback kinds: end the active
        // session by its normal end path, release focus from the new field,
        // and start nothing; the next click begins a fresh session.
        controller.end({ restoreFocus: true })
        releaseControlFocus(control)
        return
      }
      if (sessionKind === 'panel' && canUsePanel(control)) {
        // Same kind: Panel -> Panel (LineEdit A -> LineEdit B).
        watchField(control)
        cleanupPanelState(true)
        sessionKind = 'none'
        const started = startPanel(control)
        if (started === 'ok') {
          return
        }
        abortHidden(control)
        notify(false, {})
        return
      }
      // Same kind: Fallback -> Fallback (TextEdit A -> TextEdit B).
      watchField(control)
    } else {
      watchField(control)
      if (sessionKind === 'none') {
        controller.begin()
      }
    }
    // Godot 4.3+ LineEdit: focused is not editing; Return would only start editing.
    // Skip when the native non-activating NSPanel handles text entry.
    if (LineEdit.is_instance(control) && sessionKind === 'fallback') {
      scheduler().nextFrame(() => {
        if (
          sessionKind === 'fallback' &&
          field === control &&
          is_instance_valid(control) &&
          control.has_focus() &&
          !control.is_editing()
        ) {
          control.edit()
        }
      })
    }
  }

  const installOnDemand = () => {
    modeCleanups.push(() => stopWatchingPage())
    watchPage(host.node.gui_get_focus_owner())
    modeCleanups.push(
      connectSignal(host.node.gui_focus_changed, (control: Control) => {
        watchPage(control)
        if (isTextInputControl(control)) {
          takeKeyboard(control)
        }
      }),
    )
    modeCleanups.push(
      connectSignal(host.node.window_input, (event: unknown) => {
        if (sessionKind === 'none') {
          return
        }
        if (
          InputEventKey.is_instance(event) &&
          event.pressed &&
          !event.echo &&
          Number(event.keycode) === KEY_ESCAPE
        ) {
          // A page closes its list or its dialog first, and says when it is done with the keys.
          if (isPageControl(field)) {
            return
          }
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
        if (isActive !== true && sessionKind === 'fallback') {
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
      return sessionKind !== 'none'
    },
    get holdsWindowFocus() {
      return sessionKind === 'fallback'
    },
    setMode(next) {
      if (disposed || next === mode) {
        return
      }
      if (sessionKind !== 'none') {
        controller.end({ restoreFocus: false })
      }
      clearPendingFocusReleases()
      for (const cleanup of modeCleanups.splice(0)) {
        cleanup()
      }
      if (disposed) {
        return
      }
      mode = next
      host.node.unfocusable = next !== 'normal'
      if (next === 'on-demand') {
        installOnDemand()
      }
    },
    begin() {
      if (disposed || mode !== 'on-demand' || sessionKind !== 'none') {
        return !disposed && sessionKind !== 'none'
      }
      const target = field
      if (!isHostVisible()) {
        abortHidden(target)
        return false
      }
      if (canUsePanel(target)) {
        const started = startPanel(target)
        if (started === 'ok') {
          notify(true)
          return true
        }
        if (started === 'hidden') {
          abortHidden(target)
          return false
        }
      }
      if (startFallback()) {
        notify(true)
        return true
      }
      abortHidden(target)
      return false
    },
    end(options = {}) {
      if (sessionKind === 'none') {
        return
      }
      const prevKind = sessionKind
      // A page closes its list when its window loses the keyboard. The window that has it now keeps it.
      const restore = options.restoreFocus !== false && host.node.has_focus()
      sessionKind = 'none'
      stopWaiting()
      cleanupPanelState(true)
      releaseField()
      host.node.unfocusable = mode !== 'normal'
      const restoredApp =
        prevKind === 'fallback'
          ? endFallback(restore)
          : undefined
      notify(false, restoredApp ? { restoredApp } : {})
    },
    onChange(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    dispose() {
      disposed = true
      if (sessionKind !== 'none') {
        controller.end({ restoreFocus: false })
      }
      clearPendingFocusReleases()
      for (const cleanup of modeCleanups.splice(0)) {
        cleanup()
      }
      listeners.clear()
    },
  }
  return controller
}
