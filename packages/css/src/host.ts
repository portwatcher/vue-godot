/**
 * `ElementHost` over the `CssSurface` of the add-on. This file runs only inside
 * Godot, so it has its own entry: `@vue-godot/css/host`.
 */
import { Callable, ClassDB, type Control, PackedByteArray, type PackedFloat32Array, PackedInt32Array, type Rect2, type Texture2D, Vector2, Vector4, type Window, is_instance_valid } from 'godot'
import type {
  BoxMetrics,
  ElementHost,
  Environment,
  BackdropRequest,
  EventAnswer,
  HostEvent,
  HostEventType,
  MenuEdit,
  PageSelection,
  Rect,
  ScrollIntoViewOptions,
  Scrollbars,
  ScrollTarget,
  TextControlState,
  TextPlace,
  TextStep,
  TopLayerKind,
} from './contract.js'
import { ChangeBatch, type NodeId } from './ops.js'

/** The native class. The README has a table of the methods. */
export interface CssSurface extends Control {
  add_font(family: string, data: PackedByteArray, unicodeRange: string): void
  add_font_file(family: string, path: string, unicodeRange: string): void
  warm_fonts(languages: string): void
  load_table(table: PackedByteArray, userAgent: boolean): boolean
  set_environment(viewport: Vector2, dark: boolean, reducedMotion: boolean, hover: boolean): void
  set_scrollbars(shows: boolean): void
  set_screen(pixelRatio: number, safeArea: Vector4): void
  glide?(): void
  apply(numbers: PackedByteArray, texts: string): number
  update_layout(): void
  paint(): void
  get_element_rect(id: number): Rect2
  get_element_rects(ids: PackedInt32Array): PackedFloat32Array
  get_line_rects(id: number): PackedFloat32Array
  get_metrics(id: number): PackedFloat32Array
  hit_test(at: Vector2): number
  set_event_listener(listener: Callable): void
  listen(id: number, type: string, on: boolean): void
  set_pointer_capture(id: number, pointer: number, on: boolean): void
  focus_element(id: number, focusVisible: number, preventScroll: boolean): boolean
  blur_element(): void
  get_focused_element(): number
  scroll_element_to(id: number, to: Vector2, behavior: number): void
  scroll_element_into_view(id: number, block: number, inline: number, smooth: boolean): void
  show_top_layer(id: number, kind: number): void
  hide_top_layer(id: number): void
  go_back(): boolean
  get_text_state(id: number): { size(): number; get(index: number): unknown }
  set_text_value(id: number, value: string): void
  set_text_selection(id: number, start: number, end: number): void
  edit_text(id: number, inputType: string, text: string): void
  get_selection(): PackedInt32Array
  set_selection(anchor: number, anchorOffset: number, focus: number, focusOffset: number): void
  get_caret_at(node: number, offset: number): Rect2
  get_place_at(at: Vector2): PackedInt32Array
  step_text(node: number, offset: number, step: number, forward: boolean, goal: number): PackedInt32Array
  get_selected_text(): string
  get_text_rects(start: number, startOffset: number, end: number, endOffset: number): PackedFloat32Array
  get_computed_value(id: number, property: string, pseudo: number): string
  set_texture(id: number, texture: Texture2D | null): void
  /** Both came with version 0.0.19 of the add-on. */
  set_backdrop_listener?(listener: Callable): void
  set_backdrop?(id: number, texture: Texture2D | null, size: Vector2): void
  set_control(id: number, control: Control | null): void
  get_caret_rect(): Rect2
}

const BEHAVIOR = { auto: 0, instant: 1, smooth: 2 } as const
const ALIGN = { start: 0, center: 1, end: 2, nearest: 3 } as const
const PSEUDO = { '::before': 1, '::after': 2 } as const
/**
 * Meta data and signal of the control: the user works with the keys on the page now. A window of `@vue-godot/desktop` with
 * `focus: 'on-demand'` reads them, under the same names.
 */
const KEYBOARD_INPUT_META = 'vue_godot_keyboard_input'
const KEYBOARD_INPUT_SIGNAL = 'vue_godot_keyboard_input_changed'
/** As `vgcss_step_text` counts them. */
const STEPS: readonly TextStep[] = ['letter', 'word', 'line', 'lineEdge', 'end']
const NOWHERE: TextPlace = { node: 0, offset: 0 }

const LAYER = { modal: 0, auto: 1, manual: 2 } as const

export class SurfaceHost implements ElementHost {
  readonly batch = new ChangeBatch()
  onEvent: ((event: HostEvent) => EventAnswer) | null = null
  onBackdrop: ((request: BackdropRequest) => void) | null = null
  onWindowBlur: (() => void) | null = null
  onWindowFocus: (() => void) | null = null

  /** The Godot control of the document. The caller adds it to the scene tree. */
  readonly control: Control
  private surface: CssSurface | null
  /** Tasks whose event can still have promises, and tasks that run next. */
  private readonly tasks: (() => void)[] = []
  private readonly due: (() => void)[] = []
  // When a listener returns, the runtime puts its promises into the queue of deferred calls. So a task goes to the end of that queue twice.
  private readonly passPromises = new Callable(() => {
    this.due.push(...this.tasks.splice(0))
    this.runTasks.call_deferred()
  })
  // Uses nothing of the surface, which can be gone by now.
  private readonly runTasks = new Callable(() => {
    try {
      while (this.due.length) this.due.shift()?.()
    } finally {
      // The runtime reports the error of a task. Those behind it get a call of their own.
      if (this.due.length) this.runTasks.call_deferred()
    }
  })

  /** The window that shows the surface now. */
  private window: Window | null = null
  private hadWindow = false
  /** Whether that window has the keyboard, and what the page knows of it. */
  private hasKeyboard = true
  private toldKeyboard = true
  private readonly windowFocused = new Callable(() => this.keyboardChanged(true))
  private readonly windowBlurred = new Callable(() => this.keyboardChanged(false))
  private readonly tellKeyboard = new Callable(() => {
    const { hasKeyboard } = this
    if (!this.window || hasKeyboard === this.toldKeyboard) return
    this.toldKeyboard = hasKeyboard
    if (hasKeyboard) this.onWindowFocus?.()
    else this.onWindowBlur?.()
  })

  constructor() {
    if (!ClassDB.class_exists('CssSurface')) {
      throw new Error('The vuegodot_css add-on is not loaded. Copy it to res://addons and enable this platform in its .gdextension file.')
    }
    const surface = ClassDB.instantiate('CssSurface') as unknown as CssSurface
    this.surface = surface
    this.control = surface
    surface.add_user_signal(KEYBOARD_INPUT_SIGNAL)
    surface.tree_entered.connect(new Callable(() => this.followWindow(surface.get_window())))
    surface.tree_exiting.connect(new Callable(() => this.followWindow(null)))
    this.batch.onFirst = () => void Promise.resolve().then(() => this.flush())
    surface.set_event_listener(new Callable((json) => this.receive(JSON.parse(String(json)) as HostEvent)))
    surface.set_backdrop_listener?.(new Callable((json) => this.onBackdrop?.(JSON.parse(String(json)) as BackdropRequest)))
    glideWhileBusy(surface)
  }

  get isWindowFocused(): boolean {
    return this.toldKeyboard
  }
  /** To open a list can bring the app and its window to the front. A window that loses the keyboard on the way and gets it back lost nothing. */
  private keyboardChanged(has: boolean): void {
    this.hasKeyboard = has
    this.tellKeyboard.call_deferred()
  }

  private followWindow(window: Window | null): void {
    const { window: old, windowFocused, windowBlurred } = this
    old?.focus_entered.disconnect(windowFocused)
    old?.focus_exited.disconnect(windowBlurred)
    this.window = window
    if (!window) return
    window.focus_entered.connect(windowFocused)
    window.focus_exited.connect(windowBlurred)
    const has = window.has_focus()
    if (this.hadWindow) return this.keyboardChanged(has)
    // That is how the page starts, and not news for it.
    this.hadWindow = true
    this.hasKeyboard = this.toldKeyboard = has
  }

  private receive(event: HostEvent): boolean {
    try {
      return this.onEvent?.(event).prevented ?? false
    } finally {
      // The engine acts on the event right after this, so it has to know what the listener changed.
      this.flush()
    }
  }

  get isGone(): boolean {
    return !this.surface || !is_instance_valid(this.surface)
  }

  /** The surface with every change applied. */
  private ready(): CssSurface {
    this.flush()
    if (!this.surface) throw new Error('This host is disposed')
    return this.surface
  }

  // ------------------------------------------------------------- resources
  loadTable(table: Uint8Array, origin: 'author' | 'user-agent' = 'author'): void {
    if (!this.ready().load_table(PackedByteArray.fromTypedArray(table), origin === 'user-agent')) {
      throw new Error('The CSS table does not fit this version of the engine. Build the app again.')
    }
  }
  warmFonts(languages: readonly string[]): void {
    this.ready().warm_fonts(languages.join(','))
  }

  addFont(family: string, file: Uint8Array | string, unicodeRange = ''): void {
    const surface = this.ready()
    if (typeof file === 'string') {
      surface.add_font_file(family, file, unicodeRange)
    } else {
      surface.add_font(family, PackedByteArray.fromTypedArray(file), unicodeRange)
    }
  }
  setEnvironment({ width, height, pixelRatio, dark, reducedMotion, hover, safeArea }: Environment): void {
    const surface = this.ready()
    const size = new Vector2(width, height)
    surface.size = size
    surface.set_screen(pixelRatio, new Vector4(...safeArea))
    surface.set_environment(size, dark, reducedMotion, hover)
  }
  setScrollbars(kind: Scrollbars): void {
    this.ready().set_scrollbars(kind !== 'none')
  }

  // ------------------------------------------------------------------ tree
  flush(): void {
    if (!this.surface || this.batch.count === 0) return
    const { numbers, texts } = this.batch.take()
    if (this.surface.apply(PackedByteArray.fromTypedArray(numbers), texts) < 0) throw new Error('The engine refused a change batch')
  }

  // --------------------------------------------------------------- measure
  getRect(id: NodeId): Rect | null {
    const surface = this.ready()
    surface.update_layout()
    const { position, size } = surface.get_element_rect(id)
    return size.x < 0 ? null : { x: position.x, y: position.y, width: size.x, height: size.y }
  }
  getRects(ids: readonly NodeId[]): Float32Array {
    const surface = this.ready()
    surface.update_layout()
    return surface.get_element_rects(PackedInt32Array.fromTypedArray(Int32Array.from(ids))).toTypedArray()
  }
  getLineRects(id: NodeId): Rect[] {
    const surface = this.ready()
    surface.update_layout()
    return rectsOf(surface.get_line_rects(id))
  }
  getMetrics(id: NodeId): BoxMetrics {
    // One call for all numbers: a page reads `scrollTop` in each frame of a scroll.
    const m = this.ready().get_metrics(id).toTypedArray()
    return {
      offsetParent: m[0],
      offset: rectAt(m, 1),
      client: rectAt(m, 5),
      scrollLeft: m[9],
      scrollTop: m[10],
      scrollWidth: m[11],
      scrollHeight: m[12],
    }
  }
  getComputedValue(id: NodeId, property: string, pseudoElement?: '::before' | '::after'): string {
    return this.ready().get_computed_value(id, property, pseudoElement ? PSEUDO[pseudoElement] : 0)
  }
  hitTest(x: number, y: number): NodeId {
    return this.ready().hit_test(new Vector2(x, y))
  }

  // ---------------------------------------------------------------- scroll
  scrollTo(id: NodeId, { left = NaN, top = NaN, behavior }: ScrollTarget): void {
    this.ready().scroll_element_to(id, new Vector2(left, top), BEHAVIOR[behavior ?? 'auto'])
  }
  scrollIntoView(id: NodeId, { block = 'start', inline = 'nearest', behavior }: ScrollIntoViewOptions = {}): void {
    this.ready().scroll_element_into_view(id, ALIGN[block], ALIGN[inline], behavior === 'smooth')
  }

  // ---------------------------------------------------------------- events
  listen(id: NodeId, type: HostEventType, on: boolean): void {
    this.ready().listen(id, type, on)
  }
  queueTask(callback: () => void): void {
    if (this.tasks.push(callback) === 1) this.passPromises.call_deferred()
  }
  setPointerCapture(id: NodeId, pointerId: number): void {
    this.ready().set_pointer_capture(id, pointerId, true)
  }
  releasePointerCapture(id: NodeId, pointerId: number): void {
    this.ready().set_pointer_capture(id, pointerId, false)
  }

  // ----------------------------------------------------------------- focus
  focus(id: NodeId, { preventScroll = false, focusVisible }: { preventScroll?: boolean; focusVisible?: boolean } = {}): boolean {
    return this.ready().focus_element(id, focusVisible === undefined ? -1 : Number(focusVisible), preventScroll)
  }
  blur(): void {
    this.ready().blur_element()
  }
  get focused(): NodeId {
    return this.ready().get_focused_element()
  }
  setKeyboardInput(on: boolean): void {
    // The page can still close its lists while it goes.
    this.surface?.set_meta(KEYBOARD_INPUT_META, on)
    this.surface?.emit_signal(KEYBOARD_INPUT_SIGNAL)
  }

  // ------------------------------------------------------------- top layer
  showTopLayer(id: NodeId, kind: TopLayerKind): void {
    this.ready().show_top_layer(id, LAYER[kind])
  }
  hideTopLayer(id: NodeId): void {
    this.ready().hide_top_layer(id)
  }
  /** The Back button or gesture of Android. False when nothing in the document takes it. */
  goBack(): boolean {
    return this.ready().go_back()
  }

  // ----------------------------------------------------- replaced elements
  setBackdrop(id: number, texture: object | null, width: number, height: number): void {
    this.ready().set_backdrop?.(id, texture as Texture2D | null, new Vector2(width, height))
  }
  setTexture(id: NodeId, texture: object | null): void {
    this.ready().set_texture(id, texture as Texture2D | null)
  }
  setControl(id: NodeId, control: object | null): void {
    this.ready().set_control(id, control as Control | null)
  }
  getTextState(id: NodeId): TextControlState {
    const state = this.ready().get_text_state(id)
    if (state.size() === 0) return { value: '', selectionStart: 0, selectionEnd: 0 }
    return { value: String(state.get(0)), selectionStart: Number(state.get(1)), selectionEnd: Number(state.get(2)) }
  }
  setTextState(id: NodeId, { value, selectionStart, selectionEnd }: Partial<TextControlState>): void {
    const surface = this.ready()
    if (value !== undefined) surface.set_text_value(id, value)
    if (selectionStart === undefined && selectionEnd === undefined) return
    const now = this.getTextState(id)
    surface.set_text_selection(id, selectionStart ?? now.selectionStart, selectionEnd ?? now.selectionEnd)
  }
  editText(id: NodeId, inputType: MenuEdit, text: string): void {
    this.ready().edit_text(id, inputType, text)
  }

  /** The text caret of the field with the focus, in the pixels of the surface. Null without one. */
  getCaretRect(): Rect | null {
    return caretOf(this.ready().get_caret_rect())
  }

  // ------------------------------------------------------------- selection
  getSelection(): PageSelection | null {
    const [anchor, from, focus, to] = this.ready().get_selection().toTypedArray()
    return anchor === undefined ? null : { anchor: { node: anchor, offset: from }, focus: { node: focus, offset: to } }
  }
  setSelection(selection: PageSelection | null): void {
    const { anchor, focus } = selection ?? { anchor: NOWHERE, focus: NOWHERE }
    this.ready().set_selection(anchor.node, anchor.offset, focus.node, focus.offset)
  }
  getSelectedText(): string {
    return this.ready().get_selected_text()
  }
  getCaretAt({ node, offset }: TextPlace): Rect | null {
    return caretOf(this.ready().get_caret_at(node, offset))
  }
  getPlaceAt(x: number, y: number): TextPlace | null {
    return placeOf(this.ready().get_place_at(new Vector2(x, y)))
  }
  stepText({ node, offset }: TextPlace, step: TextStep, forward: boolean, goal = NaN): TextPlace | null {
    return placeOf(this.ready().step_text(node, offset, STEPS.indexOf(step), forward, goal))
  }
  getTextRects(start: TextPlace, end: TextPlace): Rect[] {
    return rectsOf(this.ready().get_text_rects(start.node, start.offset, end.node, end.offset))
  }

  dispose(): void {
    const { surface } = this
    if (!surface) return
    const { isGone } = this
    this.surface = null
    this.onEvent = null
    this.onBackdrop = null
    this.onWindowBlur = null
    this.onWindowFocus = null
    this.batch.onFirst = null
    if (isGone) return
    surface.set_event_listener(new Callable())
    surface.set_backdrop_listener?.(new Callable())
    surface.queue_free()
  }
}

/** A scroll and a slide go on while a script runs. The runtime forgets the surface when that is freed. */
function glideWhileBusy(surface: CssSurface): void {
  if (!ClassDB.class_has_method('CssSurface', 'glide') || !ClassDB.class_has_method('GodotJavaScriptRuntimeInfo', 'add_busy_listener')) return
  const runtime = ClassDB.instantiate('GodotJavaScriptRuntimeInfo') as unknown as { add_busy_listener(listener: Callable): void }
  runtime.add_busy_listener(new Callable(surface, 'glide'))
}

function caretOf({ position, size }: Rect2): Rect | null {
  return size.x < 0 ? null : { x: position.x, y: position.y, width: size.x, height: size.y }
}

function placeOf(numbers: PackedInt32Array): TextPlace | null {
  const [node, offset] = numbers.toTypedArray()
  return node === undefined ? null : { node, offset }
}

function rectsOf(boxes: PackedFloat32Array): Rect[] {
  const numbers = boxes.toTypedArray()
  return Array.from({ length: numbers.length / 4 }, (_, box) => rectAt(numbers, box * 4))
}

function rectAt(numbers: Float32Array, at: number): Rect {
  return { x: numbers[at], y: numbers[at + 1], width: numbers[at + 2], height: numbers[at + 3] }
}
