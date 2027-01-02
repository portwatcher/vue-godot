/**
 * The element interface between the engine and its callers: the Vue renderer
 * and the DOM subset. `docs/css-engine.md` defines the exact behaviour and says
 * which members the prototype already has.
 */
import type { ChangeBatch, NodeId } from './ops.js'

/** CSS pixels. Relative to the viewport unless a member says otherwise. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** The numbers behind `offset*`, `client*` and `scroll*` of a DOM element. */
export interface BoxMetrics {
  /** Nearest positioned ancestor, or the root; 0 when the node has no box. */
  offsetParent: NodeId
  /** Border box relative to the padding box of `offsetParent`, before transforms. */
  offset: Rect
  /** Padding box relative to the own border box. */
  client: Rect
  scrollLeft: number
  scrollTop: number
  scrollWidth: number
  scrollHeight: number
}

export interface Environment {
  /** Size of the surface in CSS pixels. */
  width: number
  height: number
  /** Physical pixels for each CSS pixel. */
  pixelRatio: number
  dark: boolean
  reducedMotion: boolean
  /** The main pointer can hover (mouse), false on touch screens. */
  hover: boolean
  /** `env(safe-area-inset-*)`: top, right, bottom, left. */
  safeArea: readonly [number, number, number, number]
}

/** `overlay`: over the content, while it scrolls and below the mouse. `none`: the user scrolls without them. */
export type Scrollbars = 'overlay' | 'none'
/** What content does when a finger or a throw goes past its end: it stretches as on Android, or springs back as on iOS. */
export type EdgeEffect = 'stretch' | 'bounce' | 'none'

export interface ScrollTarget {
  left?: number
  top?: number
  behavior?: 'instant' | 'smooth'
}

export interface ScrollIntoViewOptions {
  block?: 'start' | 'center' | 'end' | 'nearest'
  inline?: 'start' | 'center' | 'end' | 'nearest'
  behavior?: 'instant' | 'smooth'
}

export interface Modifiers {
  alt: boolean
  ctrl: boolean
  meta: boolean
  shift: boolean
}

export interface PointerHostEvent extends Modifiers {
  type: 'pointerover' | 'pointerout' | 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'click' | 'contextmenu'
  target: NodeId
  /** For `pointerover` the node that the pointer left, for `pointerout` the node it enters. Otherwise 0. */
  related: NodeId
  /** -1 when the keyboard or an assistive tool made a `click`. */
  pointerId: number
  /** Empty when `pointerId` is -1. */
  pointerType: 'mouse' | 'touch' | 'pen' | ''
  /** Viewport position. */
  x: number
  y: number
  /** The button that changed, -1 for none. `buttons` holds the pressed ones. */
  button: number
  buttons: number
  /** Number of quick clicks, for `click`. 0 when no pointer made it. */
  detail: number
}

export interface WheelHostEvent extends Modifiers {
  type: 'wheel'
  target: NodeId
  x: number
  y: number
  deltaX: number
  deltaY: number
}

export interface KeyHostEvent extends Modifiers {
  type: 'keydown' | 'keyup'
  target: NodeId
  /** Values of `KeyboardEvent.key` and `KeyboardEvent.code`. */
  key: string
  code: string
  repeat: boolean
}

export interface FocusHostEvent {
  type: 'focusin' | 'focusout'
  target: NodeId
  /** The element that loses or gets the focus. */
  related: NodeId
}

export interface InputHostEvent {
  type: 'beforeinput' | 'input' | 'change' | 'compositionstart' | 'compositionupdate' | 'compositionend' | 'selectionchange'
  target: NodeId
  /** Inserted or composed text. */
  data: string | null
  /** Values of `InputEvent.inputType`. */
  inputType: string
}

/**
 * The user begins to select text of the page, or copies it. Prevented, nothing is selected or copied. The target of `selectstart` can be
 * a text, that of `copy` is an element. A `selectionchange` of the page is an `InputHostEvent` whose target is the root: at most one in
 * a frame, in the frame after the change.
 */
export interface SelectionHostEvent {
  type: 'selectstart' | 'copy'
  target: NodeId
}

export interface NodeHostEvent {
  /** The engine does not send `load` and `error`: the caller loads the pictures. */
  type: 'scrollend' | 'load' | 'error'
  target: NodeId
}

export interface ScrollHostEvent {
  type: 'scroll'
  target: NodeId
}

export interface TransitionHostEvent {
  type: 'transitionrun' | 'transitionstart' | 'transitionend' | 'transitioncancel' | 'animationstart' | 'animationiteration' | 'animationend' | 'animationcancel'
  target: NodeId
  /** CSS property for transitions, `@keyframes` name for animations. */
  name: string
  elapsed: number
  pseudoElement: '' | '::before' | '::after'
}

/** The user asks to close the topmost entry of the top layer. The caller closes it with `hideTopLayer`. */
export interface DismissHostEvent {
  type: 'dismiss'
  target: NodeId
  /** `back` is the back button or gesture of Android. */
  reason: 'escape' | 'back' | 'outside'
}

/** One observed element that changed its size in this frame. */
export interface ResizeHostEvent {
  type: 'resize'
  target: NodeId
  borderBox: readonly [width: number, height: number]
  /** Content box relative to the padding box. */
  contentBox: Rect
}

/** Came into view or left it, see `ChangeBatch.watch`. */
export type SeenTarget = readonly [
  key: number,
  /** 0 is outside. Inside it is 1 more than the thresholds that are reached. */
  level: number,
  /** The part of the target that is inside of the root. */
  ratio: number,
  x: number, y: number, width: number, height: number,
  /** The root with its margins. All zero without a box. */
  rootX: number, rootY: number, rootWidth: number, rootHeight: number,
]

/** At most one in a frame, for all observers of the document together. */
export interface IntersectionHostEvent {
  type: 'intersection'
  /** The root of the document. */
  target: NodeId
  found: readonly SeenTarget[]
}

export type HostEvent =
  | PointerHostEvent
  | WheelHostEvent
  | KeyHostEvent
  | FocusHostEvent
  | InputHostEvent
  | SelectionHostEvent
  | NodeHostEvent
  | ScrollHostEvent
  | TransitionHostEvent
  | ResizeHostEvent
  | IntersectionHostEvent
  | DismissHostEvent

export type HostEventType = HostEvent['type']

/** A `background-image` from an address begins to show, needs more pixels, or shows nowhere any more. */
export interface BackdropRequest {
  id: number
  /** As in the style, so it can be relative. Null: nothing shows the picture any more, let it go. */
  url: string | null
  /** The box that the picture fills, in physical pixels. 0 for the full size of the picture. */
  width: number
  height: number
}

/** What the caller decided after it dispatched an event through its own tree. */
export interface EventAnswer {
  /** `preventDefault()`: the engine skips its own reaction. */
  prevented: boolean
}

/**
 * `modal`: a dialog opened with `showModal()`, everything else is inert.
 * `auto`: a popover that closes when the user presses outside.
 * `manual`: a popover that only script closes.
 */
export type TopLayerKind = 'modal' | 'auto' | 'manual'

/** What a menu of the page can do to a text control. The names are those of `InputEvent.inputType`. */
export type MenuEdit = 'deleteByCut' | 'insertFromPaste'

export interface TextControlState {
  value: string
  selectionStart: number
  selectionEnd: number
}

/** A place in the document as the DOM counts it: UTF-16 units in a text node, or child nodes in an element. */
export interface TextPlace {
  node: NodeId
  offset: number
}

/** How far a key moves the caret. `lineEdge` is the start or the end of the line, and `end` that of the whole text. */
export type TextStep = 'letter' | 'word' | 'line' | 'lineEdge' | 'end'

/** Text of the page that is selected. The user began at `anchor`, so `focus` can be before it. */
export interface PageSelection {
  anchor: TextPlace
  focus: TextPlace
}

/**
 * One surface: one document tree on one Godot `Control`.
 * All calls run on the JavaScript thread, which is Godot's main thread.
 */
export interface ElementHost {
  /** The surface is freed, for example with its scene. A page that leaves it then tells it nothing. */
  readonly isGone?: boolean

  // ------------------------------------------------------------- resources
  /**
   * Loads a table from `compileCss`. An app has one author table, because the
   * order of the layers is fixed when it is compiled.
   */
  loadTable(table: Uint8Array, origin?: 'author' | 'user-agent'): void
  /**
   * Adds a font file. A variable font covers every weight. `unicodeRange` is the text of the
   * `unicode-range` descriptor, for a family in several files. Give the path of a large file
   * (`res://…`): the engine reads it when the first text needs it.
   */
  addFont(family: string, file: Uint8Array | string, unicodeRange?: string): void
  /**
   * Starts to read the system fonts for Chinese, Japanese or Korean in other
   * threads, for instance `['zh-Hans', 'ja']`. Without it the first text in
   * such a language waits for its file. Call it as early as possible.
   */
  warmFonts(languages: readonly string[]): void
  setEnvironment(environment: Environment): void
  /** `overlay` by default. Devices without a mouse (`Environment.hover`) have none. */
  setScrollbars(kind: Scrollbars): void
  /** `stretch` by default on Android, `bounce` on iOS, and `none` elsewhere. `overscroll-behavior: none` turns it off for a box. */
  setEdgeEffect(kind: EdgeEffect): void

  // ------------------------------------------------------------------ tree
  /** All writes to the tree go in here. */
  readonly batch: ChangeBatch
  /** Applies `batch` now. Without a call, the engine does it before the next frame. */
  flush(): void

  // --------------------------------------------------------------- measure
  /** `getBoundingClientRect()`; `null` when the node has no box. */
  getRect(id: NodeId): Rect | null
  /** `getClientRects()`: one entry for each line of inline content. */
  getLineRects(id: NodeId): Rect[]
  getMetrics(id: NodeId): BoxMetrics
  /** Resolved value as `getComputedStyle(…).getPropertyValue(property)` gives it. */
  getComputedValue(id: NodeId, property: string, pseudoElement?: '::before' | '::after'): string
  /** Topmost node at a viewport position that takes pointer events; 0 for none. */
  hitTest(x: number, y: number): NodeId

  // ---------------------------------------------------------------- scroll
  /** Returns whether the content is at another place now. A smooth scroll begins later. */
  scrollTo(id: NodeId, target: ScrollTarget): boolean
  scrollIntoView(id: NodeId, options?: ScrollIntoViewOptions): void

  // ---------------------------------------------------------------- events
  /** Turns the delivery of one event type for one node on or off. */
  listen(id: NodeId, type: HostEventType, on: boolean): void
  /** The one place where all events arrive. */
  onEvent: ((event: HostEvent) => EventAnswer) | null
  /**
   * Runs `callback` once, in this frame: after the event that a listener handles now and the promises of its listeners, before the
   * timers of the frame and before its picture. It makes no timer and no promise, so it can run in each frame. It also runs when the
   * host is disposed before that. An error is reported, and the callbacks behind it still run.
   */
  queueTask(callback: () => void): void
  /** Sends every pointer event of this pointer to `id` until it goes up. */
  setPointerCapture(id: NodeId, pointerId: number): void
  releasePointerCapture(id: NodeId, pointerId: number): void

  // ----------------------------------------------------------------- focus
  /** Returns false when the node cannot take the focus. */
  focus(id: NodeId, options?: { preventScroll?: boolean; focusVisible?: boolean }): boolean
  blur(): void
  readonly focused: NodeId
  /** Whether the user works with the keys on the page now. A window that takes the keyboard only on demand asks for it. */
  setKeyboardInput(on: boolean): void
  /**
   * The window of the surface lost the keyboard, for example to another app, and did not get it back in the same frame. The focus in
   * the document stays where it is.
   */
  onWindowBlur: (() => void) | null
  /** The window has the keyboard again, or for the first time. Not after a loss that ended in the same frame. */
  onWindowFocus: (() => void) | null
  /** Whether the window has the keyboard, as the calls of `onWindowBlur` and `onWindowFocus` say. True without a window. */
  readonly isWindowFocused: boolean

  // ------------------------------------------------------------- top layer
  /** Paints the element and its `::backdrop` above the whole document, in the order of the calls. */
  showTopLayer(id: NodeId, kind: TopLayerKind): void
  hideTopLayer(id: NodeId): void

  // ------------------------------------------------------------- pictures
  /** Loads the pictures of backgrounds. Answer with `setBackdrop`, also later. */
  onBackdrop: ((request: BackdropRequest) => void) | null
  /** `texture` can be smaller than the picture: `width` and `height` are the natural size. */
  setBackdrop(id: number, texture: object | null, width: number, height: number): void

  // ----------------------------------------------------- replaced elements
  /** Shows a Godot texture in the content box; `object-fit` applies. */
  setTexture(id: NodeId, texture: object | null): void
  /** Places a Godot `Control` over the content box and keeps it there. */
  setControl(id: NodeId, control: object | null): void
  /** Text and selection of `<input>` and `<textarea>`. */
  getTextState(id: NodeId): TextControlState
  setTextState(id: NodeId, state: Partial<TextControlState>): void
  /**
   * Replaces the selection as an edit of the user: `beforeinput`, `input`, `maxlength`, `readonly` and `disabled` count, and it can be
   * undone. For the menu of a page. `text` has no meaning for `deleteByCut`. The caller reads and writes the clipboard, and gives the
   * focus back to the control before the call: `change` comes when the focus leaves it.
   */
  editText(id: NodeId, inputType: MenuEdit, text: string): void

  // ------------------------------------------------------------- selection
  /** The text of the page that is selected. After a click both ends are the same. `null` without one, also while a text control has it. */
  getSelection(): PageSelection | null
  /** Places outside of the document take the selection away, as `null` does. */
  setSelection(selection: PageSelection | null): void
  /** The selected text as it goes to the clipboard, with line breaks between the blocks. */
  getSelectedText(): string
  /** Where a caret at this place stands in the viewport. `null` when the place does not show. */
  getCaretAt(place: TextPlace): Rect | null
  /** The place in the text at a point of the viewport, as in `document.caretPositionFromPoint()`. */
  getPlaceAt(x: number, y: number): TextPlace | null
  /**
   * The place that a key moves the caret to, or `null` at the end of the text. A place in an editable element stays in there.
   * `goal` is the x that a move by lines keeps. Without it that is the x of `from`.
   */
  stepText(from: TextPlace, step: TextStep, forward: boolean, goal?: number): TextPlace | null
  /** `Range.getClientRects()` of the text between two places: one box for each line of each text. */
  getTextRects(start: TextPlace, end: TextPlace): Rect[]

  dispose(): void
}
