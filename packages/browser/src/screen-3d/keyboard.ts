import {
  BaseButton,
  Control,
  HorizontalAlignment,
  LineEdit,
  Node,
  Rect2,
  Side,
  TextEdit,
  Vector2,
  Window,
  type SubViewport,
  type Viewport,
} from 'godot'
import { MODAL_META } from './scripts.js'

/** Content that paints itself and is one Control to Godot, such as a page of `@vue-godot/dom`. */
export interface ScreenContent {
  /** Whether the user works with the keys in it: in a text field, or in an open list. */
  isTyping(): boolean
  /** Whether an element has the focus, such as a button: for the keyboard mode `focus`. */
  hasFocus(): boolean
  /** Whether Escape closes something in it before the keys go back to the game. */
  hasOpenLayer(): boolean
  /** A key closed what a press had opened: only a text field keeps the keys now. */
  layerClosed(): void
  /** The user pressed somewhere else: what closes in a click outside of it closes now. */
  closeLayers(): void
  /** Take the focus away from the element that has it. */
  blur(): void
  /** The text caret, in the pixels of `resolution`. */
  caret(): Rect2 | null
  /** The screen is gone. Its nodes can be freed already, with their scene. */
  ended(): void
}

/**
 * `text`: the keys are for the screen while the user types in it or has a list
 * open. `focus`: also while a button or another control has the focus.
 */
export type ScreenKeyboard = 'text' | 'focus'

interface Focused {
  control: Control
  /** The viewport of the screen or a dialog in it. */
  host: Viewport
  origin: Vector2
}

function openWindows(viewport: SubViewport): Window[] {
  const windows = viewport.get_embedded_subwindows()
  const open: Window[] = []
  for (let index = 0; index < Number(windows.size()); index++) {
    const window = windows.get(index)
    if (window.visible && !window.get_flag(Window.Flags.FLAG_NO_FOCUS)) open.push(window)
  }
  return open
}

const takesFocus = (control: Control): boolean =>
  control.focus_mode !== Control.FocusMode.FOCUS_NONE

function contains({ position, size }: Rect2, at: Vector2, origin?: Vector2): boolean {
  const x = at.x - position.x - (origin?.x ?? 0)
  const y = at.y - position.y - (origin?.y ?? 0)
  return x >= 0 && y >= 0 && x < size.x && y < size.y
}

const isPopup = (window: Window): boolean => window.get_flag(Window.Flags.FLAG_POPUP)
const isModal = (window: Window): boolean => window.has_meta(MODAL_META)

/** The place of a window with its title and its border. */
function frameOf(window: Window): Rect2 {
  const position = new Vector2(window.position)
  const size = new Vector2(window.size)
  const hasFrame = !window.get_flag(Window.Flags.FLAG_BORDERLESS)
  const title = hasFrame ? Number(window.get_theme_constant('title_height')) : 0
  const border = hasFrame ? Number(window.get_theme_constant('resize_margin')) : 0
  return new Rect2(
    new Vector2(position.x - border, position.y - title - border),
    new Vector2(size.x + border * 2, size.y + title + border * 2),
  )
}

function isTextControl(control: Control | null): control is LineEdit | TextEdit {
  return (
    control !== null &&
    (LineEdit.is_instance(control) || TextEdit.is_instance(control)) &&
    control.editable
  )
}

/** Which keys a screen takes, and where its text caret is. */
export class ScreenFocus {
  mode: ScreenKeyboard
  /** The way of Tab from a text field to a button: the keys stay. */
  private byKeys = false

  constructor(
    private readonly viewport: SubViewport,
    private readonly content: ScreenContent | null,
    mode: ScreenKeyboard,
  ) {
    this.mode = mode
  }

  /** The control with the focus, also in a dialog, and where its window begins. */
  private focused(): Focused | null {
    const inside = openWindows(this.viewport).reverse().find((window) => window.has_focus())
    const host = inside ?? this.viewport
    const control = host.gui_get_focus_owner() as Control | null
    if (!control) return null
    return { control, host, origin: inside ? new Vector2(inside.position) : new Vector2(0, 0) }
  }

  /** Whether a list, a menu or a dialog is open. It has the keys, and Escape is for it. */
  hasOpenLayer(): boolean {
    return (
      openWindows(this.viewport).some((window) => isPopup(window) || isModal(window)) ||
      this.content?.hasOpenLayer() === true
    )
  }

  /** Whether an open dialog keeps a press away from this place. */
  isBlocked(at: Vector2): boolean {
    for (const window of openWindows(this.viewport).reverse()) {
      if (contains(frameOf(window), at)) return false
      if (isModal(window)) return true
    }
    return false
  }

  private wants(): boolean {
    if (this.hasOpenLayer() || this.content?.isTyping()) return true
    const control = this.focused()?.control ?? null
    if (isTextControl(control)) return true
    // The one Control of such content keeps the focus of Godot when no element has it.
    return this.mode === 'focus' && (this.content ? this.content.hasFocus() : control !== null)
  }

  /** Whether the keys are for the screen, after a press or a move of the focus. */
  afterPress(): boolean {
    this.byKeys = false
    return this.wants()
  }

  /** The same after a key. `hadLayer` tells whether something was open before it. */
  afterKey(hadLayer: boolean): boolean {
    // A list that a key closed gives the keys back, unless the user came to it with the keys.
    if (this.content) {
      if (!hadLayer) this.byKeys = true
      else if (!this.byKeys && !this.hasOpenLayer()) this.content.layerClosed()
      return this.wants()
    }
    if (this.wants()) return true
    const hasFocus = this.focused() !== null
    if (!hadLayer) this.byKeys = hasFocus
    return this.byKeys && hasFocus
  }

  /** The same after the focus moved without the user. */
  afterMove(): boolean {
    return this.wants() || (!this.content && this.byKeys && this.focused() !== null)
  }

  /** A press next to the text field ends the typing, as in a browser. */
  blurByPress(at: Vector2): void {
    const focused = this.focused()
    if (!focused || !isTextControl(focused.control)) return
    const { control, host, origin } = focused
    if (contains(control.get_global_rect(), at, origin)) return
    const pressed = host.gui_get_hovered_control() as Control | null
    // Such as the button for bold text, which works on the field.
    if (pressed && (BaseButton.is_instance(pressed) || takesFocus(pressed))) return
    host.gui_release_focus()
  }

  /** The popups that a press outside of them closes. */
  openPopups(): Window[] {
    return openWindows(this.viewport).filter(isPopup)
  }

  /** Godot closes a popup by a press in its window, but not in a viewport. After the press, or its button opens it again. */
  closePopups(popups: readonly Window[], pressedAt: Vector2): void {
    const isInside = popups.some(({ position, size }) =>
      contains(new Rect2(new Vector2(position), new Vector2(size)), pressedAt),
    )
    if (isInside) return
    for (const popup of popups) if (popup.visible) popup.hide()
  }

  hasWindow(): boolean {
    return openWindows(this.viewport).length > 0
  }

  /**
   * A list that opens at a press gets the release. The main window loses the
   * focus then, and Godot forgets the press. A viewport has no focus to lose:
   * without this, the next wheel or right click goes to the button of the list.
   */
  forgetPress(): void {
    this.viewport.notification(Number(Node.NOTIFICATION_WM_WINDOW_FOCUS_OUT))
  }

  /** The lists and menus of Godot. Content that paints itself knows of its window and closes its own. */
  closeLists(): void {
    for (const popup of this.openPopups()) popup.hide()
  }
  closeLayers(): void {
    this.closeLists()
    this.content?.closeLayers()
  }

  release(): void {
    this.byKeys = false
    this.closeLayers()
    this.content?.blur()
    this.viewport.gui_release_focus()
  }

  caret(): Rect2 | null {
    const caret = this.content?.caret()
    if (caret) return caret
    const focused = this.focused()
    if (!focused || !isTextControl(focused.control)) return null
    const { control, origin } = focused
    const local = LineEdit.is_instance(control) ? lineCaret(control) : textCaret(control)
    const place = control.get_global_transform()
    const start = place.get_origin()
    const { x: scaleX, y: scaleY } = place.get_scale()
    return new Rect2(
      new Vector2(
        origin.x + start.x + local.x * scaleX,
        origin.y + start.y + local.y * scaleY,
      ),
      new Vector2(1, local.height * scaleY),
    )
  }
}

interface LocalCaret {
  x: number
  y: number
  height: number
}

/** Godot does not tell where the caret of a LineEdit is. This is right but for text from right to left. */
function lineCaret(field: LineEdit): LocalCaret {
  const font = field.get_theme_font('font')
  const fontSize = Number(field.get_theme_font_size('font_size'))
  const box = field.get_theme_stylebox('normal')
  const letters = Array.from(field.secret ? field.secret_character.repeat(field.text.length) : field.text)
  const widthOf = (text: string): number =>
    font.get_string_size(text, HorizontalAlignment.HORIZONTAL_ALIGNMENT_LEFT, -1, fontSize).x
  const left = box.get_margin(Side.SIDE_LEFT)
  const free = field.size.x - left - box.get_margin(Side.SIDE_RIGHT) - widthOf(letters.join(''))
  const { alignment } = field
  const shift =
    alignment === HorizontalAlignment.HORIZONTAL_ALIGNMENT_CENTER
      ? free / 2
      : alignment === HorizontalAlignment.HORIZONTAL_ALIGNMENT_RIGHT
        ? free
        : 0
  const height = font.get_height(fontSize)
  return {
    x: left + Math.max(0, shift) + widthOf(letters.slice(0, Number(field.caret_column)).join('')) + field.get_scroll_offset(),
    y: (field.size.y - height) / 2,
    height,
  }
}

function textCaret(field: TextEdit): LocalCaret {
  const bottom = field.get_caret_draw_pos()
  const height = field.get_line_height()
  return { x: bottom.x, y: bottom.y - height, height }
}
