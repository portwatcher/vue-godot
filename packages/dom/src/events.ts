import { globalPage, type Page, reportError } from './env.js'

export interface EventInit {
  bubbles?: boolean
  cancelable?: boolean
  composed?: boolean
}

export class Event {
  /** Vue makes a proxy of each `[object Object]` in a `ref`. `installDom` gives the classes their own names. */
  get [Symbol.toStringTag](): string {
    return 'Event'
  }
  static readonly NONE = 0
  static readonly CAPTURING_PHASE = 1
  static readonly AT_TARGET = 2
  static readonly BUBBLING_PHASE = 3

  type: string
  bubbles: boolean
  cancelable: boolean
  readonly composed: boolean
  readonly timeStamp = Date.now()
  /** True for events that the engine reported. */
  isTrusted = false
  eventPhase = 0
  defaultPrevented = false
  /** @internal */ _target: EventTarget | null = null
  /** @internal */ _currentTarget: EventTarget | null = null
  /** @internal */ _stopped = false
  /** @internal */ _stoppedNow = false
  /** @internal */ _passive = false
  /** @internal */ _path: EventTarget[] = []

  constructor(type: string, init: EventInit = {}) {
    this.type = String(type)
    this.bubbles = init.bubbles === true
    this.cancelable = init.cancelable === true
    this.composed = init.composed === true
  }
  /** For an event of `document.createEvent()`. */
  initEvent(type: string, bubbles = false, cancelable = false): void {
    this.type = String(type)
    this.bubbles = bubbles
    this.cancelable = cancelable
  }

  // On the prototype, as in browsers: libraries define their own on one event, and Vue Vapor does for a delegated listener.
  get target(): EventTarget | null {
    return this._target
  }
  get currentTarget(): EventTarget | null {
    return this._currentTarget
  }
  get srcElement(): EventTarget | null {
    return this.target
  }
  get cancelBubble(): boolean {
    return this._stopped
  }
  set cancelBubble(value: boolean) {
    if (value) this._stopped = true
  }
  get returnValue(): boolean {
    return !this.defaultPrevented
  }

  preventDefault(): void {
    if (this.cancelable && !this._passive) this.defaultPrevented = true
  }
  stopPropagation(): void {
    this._stopped = true
  }
  stopImmediatePropagation(): void {
    this._stopped = true
    this._stoppedNow = true
  }
  composedPath(): EventTarget[] {
    return this._path.slice()
  }
}

export interface CustomEventInit extends EventInit {
  detail?: unknown
}
export class CustomEvent extends Event {
  readonly detail: unknown
  constructor(type: string, init: CustomEventInit = {}) {
    super(type, init)
    this.detail = init.detail ?? null
  }
}

export interface UIEventInit extends EventInit {
  detail?: number
}
export class UIEvent extends Event {
  readonly detail: number
  constructor(type: string, init: UIEventInit = {}) {
    super(type, init)
    this.detail = init.detail ?? 0
  }
}

export interface ModifierInit extends UIEventInit {
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
}
class ModifierEvent extends UIEvent {
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
  constructor(type: string, init: ModifierInit = {}) {
    super(type, init)
    this.altKey = init.altKey === true
    this.ctrlKey = init.ctrlKey === true
    this.metaKey = init.metaKey === true
    this.shiftKey = init.shiftKey === true
  }
  getModifierState(key: string): boolean {
    switch (key) {
      case 'Alt':
        return this.altKey
      case 'Control':
        return this.ctrlKey
      case 'Meta':
        return this.metaKey
      case 'Shift':
        return this.shiftKey
      default:
        return false
    }
  }
}

export interface MouseEventInit extends ModifierInit {
  clientX?: number
  clientY?: number
  button?: number
  buttons?: number
  relatedTarget?: EventTarget | null
}
export class MouseEvent extends ModifierEvent {
  readonly clientX: number
  readonly clientY: number
  readonly button: number
  readonly buttons: number
  readonly relatedTarget: EventTarget | null
  constructor(type: string, init: MouseEventInit = {}) {
    super(type, init)
    this.clientX = init.clientX ?? 0
    this.clientY = init.clientY ?? 0
    this.button = init.button ?? 0
    this.buttons = init.buttons ?? 0
    this.relatedTarget = init.relatedTarget ?? null
  }
  get x(): number {
    return this.clientX
  }
  get y(): number {
    return this.clientY
  }
  get screenX(): number {
    return this.clientX
  }
  get screenY(): number {
    return this.clientY
  }
  get pageX(): number {
    return this.clientX + (this.page()?.scrollLeft ?? 0)
  }
  get pageY(): number {
    return this.clientY + (this.page()?.scrollTop ?? 0)
  }
  get offsetX(): number {
    return this.clientX - this.targetRect().x
  }
  get offsetY(): number {
    return this.clientY - this.targetRect().y
  }
  /** What scrolls the page of the document in which it happened. The target is a node, a document or a window. */
  private page(): Page['scrollingElement'] | undefined {
    const target = this.target as (Partial<Page> & { ownerDocument?: Page | null; document?: Page }) | null
    return (target?.ownerDocument ?? target?.document ?? target)?.scrollingElement ?? globalPage()?.scrollingElement
  }
  private targetRect(): { x: number; y: number } {
    const target = this.target as { getBoundingClientRect?(): { x: number; y: number } } | null
    return target?.getBoundingClientRect?.() ?? { x: 0, y: 0 }
  }
}

export interface PointerEventInit extends MouseEventInit {
  pointerId?: number
  pointerType?: string
  isPrimary?: boolean
}
export class PointerEvent extends MouseEvent {
  readonly pointerId: number
  readonly pointerType: string
  readonly isPrimary: boolean
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.pointerId = init.pointerId ?? 0
    this.pointerType = init.pointerType ?? ''
    this.isPrimary = init.isPrimary === true
  }
}

export interface WheelEventInit extends MouseEventInit {
  deltaX?: number
  deltaY?: number
}
export class WheelEvent extends MouseEvent {
  readonly deltaX: number
  readonly deltaY: number
  readonly deltaZ = 0
  /** Always pixels. */
  readonly deltaMode = 0
  constructor(type: string, init: WheelEventInit = {}) {
    super(type, init)
    this.deltaX = init.deltaX ?? 0
    this.deltaY = init.deltaY ?? 0
  }
}

export interface KeyboardEventInit extends ModifierInit {
  key?: string
  code?: string
  repeat?: boolean
  isComposing?: boolean
  charCode?: number
  keyCode?: number
}
/** The numbers of the keys that have a name. Old code compares them. */
const KEY_CODES: Partial<Record<string, number>> = {
  Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18, Pause: 19, CapsLock: 20, Escape: 27, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46, Meta: 91, ContextMenu: 93,
  Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192, BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222,
}
function keyCodeOf(key: string, code: string): number {
  const named = KEY_CODES[key] ?? KEY_CODES[code]
  if (named) return named
  const [, f] = /^F(\d{1,2})$/.exec(key) ?? []
  if (f) return 111 + Number(f)
  const [, letter] = /^(?:Key|Digit)(\w)$/.exec(code) ?? []
  const sign = /^[a-z\d ]$/i.test(key) ? key : letter
  return sign ? sign.toUpperCase().charCodeAt(0) : 0
}
export class KeyboardEvent extends ModifierEvent {
  readonly key: string
  readonly code: string
  readonly repeat: boolean
  readonly isComposing: boolean
  readonly charCode: number
  readonly keyCode: number
  constructor(type: string, init: KeyboardEventInit = {}) {
    super(type, init)
    this.key = init.key ?? ''
    this.code = init.code ?? ''
    this.repeat = init.repeat === true
    this.isComposing = init.isComposing === true
    this.charCode = init.charCode ?? 0
    this.keyCode = init.keyCode ?? (this.charCode || (this.isComposing ? 229 : keyCodeOf(this.key, this.code)))
  }
  get which(): number {
    return this.keyCode
  }
}

export interface FocusEventInit extends UIEventInit {
  relatedTarget?: EventTarget | null
}
export class FocusEvent extends UIEvent {
  readonly relatedTarget: EventTarget | null
  constructor(type: string, init: FocusEventInit = {}) {
    super(type, init)
    this.relatedTarget = init.relatedTarget ?? null
  }
}

export interface InputEventInit extends UIEventInit {
  data?: string | null
  inputType?: string
  isComposing?: boolean
}
export class InputEvent extends UIEvent {
  readonly data: string | null
  readonly inputType: string
  readonly isComposing: boolean
  constructor(type: string, init: InputEventInit = {}) {
    super(type, init)
    this.data = init.data ?? null
    this.inputType = init.inputType ?? ''
    this.isComposing = init.isComposing === true
  }
}
export class CompositionEvent extends UIEvent {
  readonly data: string
  constructor(type: string, init: UIEventInit & { data?: string } = {}) {
    super(type, init)
    this.data = init.data ?? ''
  }
}

export interface TransitionEventInit extends EventInit {
  propertyName?: string
  elapsedTime?: number
  pseudoElement?: string
}
export class TransitionEvent extends Event {
  readonly propertyName: string
  readonly elapsedTime: number
  readonly pseudoElement: string
  constructor(type: string, init: TransitionEventInit = {}) {
    super(type, init)
    this.propertyName = init.propertyName ?? ''
    this.elapsedTime = init.elapsedTime ?? 0
    this.pseudoElement = init.pseudoElement ?? ''
  }
}
export interface AnimationEventInit extends EventInit {
  animationName?: string
  elapsedTime?: number
  pseudoElement?: string
}
export class AnimationEvent extends Event {
  readonly animationName: string
  readonly elapsedTime: number
  readonly pseudoElement: string
  constructor(type: string, init: AnimationEventInit = {}) {
    super(type, init)
    this.animationName = init.animationName ?? ''
    this.elapsedTime = init.elapsedTime ?? 0
    this.pseudoElement = init.pseudoElement ?? ''
  }
}
/** The text part of the DOM class, because the clipboard of Godot takes only text. */
export class DataTransfer {
  private readonly entries = new Map<string, string>()
  /** Always empty: the clipboard of the app has text only. */
  readonly files: readonly never[] = []
  readonly items: readonly never[] = []
  dropEffect = 'none'
  effectAllowed = 'uninitialized'

  get types(): string[] {
    return [...this.entries.keys()]
  }
  getData(format: string): string {
    return this.entries.get(typeOf(format)) ?? ''
  }
  setData(format: string, data: string): void {
    this.entries.set(typeOf(format), String(data))
  }
  clearData(format?: string): void {
    if (format === undefined) this.entries.clear()
    else this.entries.delete(typeOf(format))
  }
}
const typeOf = (format: string): string => (/^text$/i.test(format) ? 'text/plain' : format.toLowerCase())

export class ClipboardEvent extends Event {
  readonly clipboardData: DataTransfer | null
  constructor(type: string, init: EventInit & { clipboardData?: DataTransfer | null } = {}) {
    super(type, init)
    this.clipboardData = init.clipboardData ?? null
  }
}
export class SubmitEvent extends Event {
  readonly submitter: EventTarget | null
  constructor(type: string, init: EventInit & { submitter?: EventTarget | null } = {}) {
    super(type, init)
    this.submitter = init.submitter ?? null
  }
}
export class MediaQueryListEvent extends Event {
  readonly media: string
  readonly matches: boolean
  constructor(type: string, init: EventInit & { media?: string; matches?: boolean } = {}) {
    super(type, init)
    this.media = init.media ?? ''
    this.matches = init.matches === true
  }
}

/** `this` is the current target, as in a browser. */
export type EventListener = (this: EventTarget, event: Event) => unknown
export interface EventListenerObject {
  handleEvent(event: Event): unknown
}
export type Listener = EventListener | EventListenerObject
export interface ListenerOptions {
  capture?: boolean
  once?: boolean
  passive?: boolean
  signal?: { aborted: boolean; addEventListener(type: 'abort', listener: () => void): void }
}

interface Registration {
  type: string
  listener: Listener
  capture: boolean
  once: boolean
  passive: boolean
  removed: boolean
}

export class EventTarget {
  get [Symbol.toStringTag](): string {
    return 'EventTarget'
  }
  /** Lives on the prototype until the first listener, so an element without listeners pays nothing. */
  declare _listeners: Registration[] | null

  addEventListener(type: string, listener: Listener | null, options?: boolean | ListenerOptions): void {
    if (!listener) return
    if (options === undefined && !this._listeners) {
      // Vue adds nearly every listener like this: the first one of an element, without options.
      this._listeners = [{ type, listener, capture: false, once: false, passive: false, removed: false }]
      return this._listenerAdded(type)
    }
    const own = typeof options === 'object' && options !== null ? options : null
    const capture = own ? own.capture === true : options === true
    if (own?.signal?.aborted) return
    const list = (this._listeners ??= [])
    for (const entry of list) {
      if (entry.type === type && entry.listener === listener && entry.capture === capture) return
    }
    list.push({ type, listener, capture, once: own?.once === true, passive: own?.passive === true, removed: false })
    own?.signal?.addEventListener('abort', () => this.removeEventListener(type, listener, capture))
    this._listenerAdded(type)
  }

  removeEventListener(type: string, listener: Listener | null, options?: boolean | ListenerOptions): void {
    const list = this._listeners
    if (!list) return
    const capture = typeof options === 'object' && options !== null ? options.capture === true : options === true
    const at = list.findIndex((entry) => entry.type === type && entry.listener === listener && entry.capture === capture)
    if (at < 0) return
    list[at].removed = true
    // A copy, because a running dispatch may walk the old list.
    this._listeners = list.length === 1 ? null : list.filter((_, index) => index !== at)
  }

  dispatchEvent(event: Event): boolean {
    return dispatch(this, event)
  }

  /** @internal Tells the bridge which event types it has to ask the engine for. */
  _listenerAdded(_type: string): void {}
  /** @internal The next target of capture and bubble. */
  _eventParent(_event: Event): EventTarget | null {
    return null
  }
  /** @internal What a listener sees as `this` and `currentTarget`. */
  _eventFace(): EventTarget {
    return this
  }
}
EventTarget.prototype._listeners = null

function invoke(target: EventTarget, event: Event, phase: number): void {
  const list = target._listeners
  if (!list) return
  const face = target._eventFace()
  // Listeners that are added during the dispatch do not run.
  const count = list.length
  for (let index = 0; index < count; index++) {
    const entry = list[index]
    if (entry.removed || entry.type !== event.type) continue
    if (phase !== Event.AT_TARGET && entry.capture !== (phase === Event.CAPTURING_PHASE)) continue
    if (entry.once) target.removeEventListener(entry.type, entry.listener, entry.capture)
    event._currentTarget = face
    event._passive = entry.passive
    try {
      if (typeof entry.listener === 'function') entry.listener.call(face, event)
      else entry.listener.handleEvent(event)
    } catch (error) {
      reportError(error)
    }
    event._passive = false
    if (event._stoppedNow) return
  }
}

/** Capture, target and bubble. Returns false when a listener called `preventDefault()`. */
export function dispatch(target: EventTarget, event: Event): boolean {
  const path: EventTarget[] = [target]
  for (let up = target._eventParent(event); up; up = up._eventParent(event)) path.push(up)
  event._target = target._eventFace()
  event._path = path.map((entry) => entry._eventFace())
  event._stopped = event._stoppedNow = false
  event.eventPhase = Event.CAPTURING_PHASE
  for (let index = path.length - 1; index > 0 && !event._stopped; index--) invoke(path[index], event, Event.CAPTURING_PHASE)
  if (!event._stopped) {
    event.eventPhase = Event.AT_TARGET
    // At the target, capture listeners run first.
    invokeTarget(target, event)
  }
  if (event.bubbles) {
    event.eventPhase = Event.BUBBLING_PHASE
    for (let index = 1; index < path.length && !event._stopped; index++) invoke(path[index], event, Event.BUBBLING_PHASE)
  }
  event.eventPhase = Event.NONE
  event._currentTarget = null
  return !event.defaultPrevented
}

function invokeTarget(target: EventTarget, event: Event): void {
  const list = target._listeners
  if (!list) return
  if (!list.some((entry) => entry.capture)) return invoke(target, event, Event.AT_TARGET)
  invoke(target, event, Event.CAPTURING_PHASE)
  if (!event._stopped) invoke(target, event, Event.BUBBLING_PHASE)
}

/** `onclick` and its relatives as properties that hold a function. Text is never run as code. */
export function defineHandlers(prototype: EventTarget, types: string): void {
  for (const type of types.split(' ')) {
    const slot = Symbol(`on${type}`)
    interface Holder extends EventTarget {
      [slot]?: { current: EventListener | null }
    }
    const accessor: PropertyDescriptor & ThisType<Holder> = {
      configurable: true,
      enumerable: true,
      get() {
        return this[slot]?.current ?? null
      },
      set(value: unknown) {
        const listener = typeof value === 'function' ? (value as EventListener) : null
        const held = this[slot]
        if (held) held.current = listener
        else if (listener) {
          const entry = (this[slot] = { current: listener as EventListener | null })
          this.addEventListener(type, function (event) {
            if (entry.current?.call(this, event) === false) event.preventDefault()
          })
        }
      },
    }
    Object.defineProperty(prototype, `on${type}`, accessor)
  }
}
