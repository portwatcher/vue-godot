import type {
  BoxMetrics,
  ChangeBatch,
  ElementHost,
  EventAnswer,
  HostEvent,
  HostEventType,
  NodeId,
  PointerHostEvent,
  ScrollTarget,
} from '@vue-godot/css'
import { openPageMenu, tellCopy } from './copy.js'
import type { Document } from './document.js'
import { compose, editHost, openEditMenu, startComposition } from './editing.js'
import {
  AnimationEvent,
  CompositionEvent,
  dispatch,
  Event,
  type EventTarget,
  FocusEvent,
  InputEvent,
  KeyboardEvent,
  MouseEvent,
  type MouseEventInit,
  PointerEvent,
  type PointerEventInit,
  TransitionEvent,
  WheelEvent,
} from './events.js'
import type { Menu } from './menu.js'
import { Backdrops } from './backdrops.js'
import { deliverSights, deliverSize, startObservers } from './observers.js'
import { opensBeside, type Overlay } from './overlay.js'
import { Tooltip } from './tooltip.js'
import { type CharacterData, Element, ELEMENT, Node, TEXT } from './tree.js'

/** `CLICK_BIT` in `@vue-godot/css`. A test compares it. */
export const CLICK_BIT = 1 << 15

/** DOM event types that need another event type of the engine. */
const SOURCES = new Map<string, readonly HostEventType[]>(Object.entries({
  pointerenter: ['pointerover', 'pointerout'],
  pointerleave: ['pointerover', 'pointerout'],
  // A finger makes the mouse events at the end of a tap.
  ...Object.fromEntries(['mouseenter', 'mouseleave', 'mouseover', 'mouseout', 'mousedown', 'mousemove', 'mouseup'].map((type) => [
    type, ['pointerover', 'pointerout', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel'],
  ])),
  gotpointercapture: [],
  lostpointercapture: ['pointerup', 'pointercancel'],
  dblclick: ['click'],
  auxclick: ['pointerdown', 'pointerup'],
  focus: ['focusin'],
  blur: ['focusout'],
}))
const HOST_TYPES = new Set<string>([
  'pointerover', 'pointerout', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click', 'contextmenu',
  'wheel', 'keydown', 'keyup', 'focusin', 'focusout', 'beforeinput', 'input', 'change', 'compositionstart',
  'compositionupdate', 'compositionend', 'selectstart', 'selectionchange', 'copy', 'scroll', 'scrollend', 'transitionrun',
  'transitionstart', 'transitionend', 'transitioncancel', 'animationstart', 'animationiteration', 'animationend',
  'animationcancel', 'intersection',
] satisfies HostEventType[])
/** A finger that moves this far does not tap. The value of the engine. */
const TAP_SLOP = 8
/** Presses in this time and distance are a double click. The values of the engine. */
const AGAIN_MS = 500
const AGAIN_PX = 16
/** Wanted without any listener: default actions, `activeElement` and dialogs need them. */
const ALWAYS: readonly HostEventType[] = ['click', 'keydown', 'focusin', 'focusout', 'input', 'change', 'dismiss']
/** The user works in the window. A `pointerdown` comes only when somebody listens to it. */
const USES = new Set<HostEventType>(['pointerdown', 'click', 'keydown'])
/** Wanted for `:hover` and `:active`: always with a mouse, and on a touch screen when a script asks for the first time. */
const STATES: readonly HostEventType[] = ['pointerover', 'pointerout', 'pointerdown', 'pointerup', 'pointercancel']

const MOUSE_TWIN: Partial<Record<HostEventType, string>> = {
  pointerover: 'mouseover',
  pointerout: 'mouseout',
  pointerdown: 'mousedown',
  pointermove: 'mousemove',
  pointerup: 'mouseup',
}

/** The 3D screen that shows the document, see `PageScreen3D`. */
export interface ScreenLink {
  /** `usesKeys` changed. */
  keysChanged(): void
  /** A texture of the page has a new picture. The engine draws nothing for it. */
  pictureChanged(): void
}

/**
 * A press or a key came although the window of this page did not say that it has the keyboard. The user works in it then, until it loses
 * the keyboard or another window of the app is in use: a window that never takes the keyboard, or only for a text field, would keep the
 * events of the focus from its page for ever.
 */
let inUse: Bridge | null = null

/**
 * Connects one document with one engine surface.
 *
 * The engine only knows nodes that are in the document. A tree that Vue builds
 * detached is written in one walk when it is inserted, and `removeChild`
 * destroys the nodes in the engine. So nothing leaks and no finalizer is needed.
 */
export class Bridge {
  host: ElementHost | null = null
  private backdrops: Backdrops | null = null
  readonly captures = new Map<number, Element>()
  /** The element with the focus, or null for the body. */
  active: Element | null = null
  /** Whether the user works with the keys on the page, as the host knows it. */
  usesKeys = false
  /** The last thing that the user did was a key, not a press. */
  private byKeys = false
  /** What Escape and Back close, topmost last: modal dialogs and the sheets of the DOM itself. */
  readonly layers: Element[] = []
  readonly overlays = new Set<Overlay>()
  /** The open context menu. It gets the keys, but not the focus. */
  menu: Menu | null = null
  screen: ScreenLink | null = null

  /** At a free id is the next free one, 0 at the end: a mount and the end of a page need one step for each node. */
  private readonly nodes: (Node | NodeId)[] = [0]
  private free: NodeId = 0
  /**
   * The free ids of this turn, from the last one to the first. The engine can still have an event for them in its queue, which must not
   * reach a new node.
   */
  private freed: NodeId = 0
  private firstFreed: NodeId = 0
  private readonly wanted = new Set<HostEventType>(ALWAYS)
  /** DOM event types that `want()` has seen. Every listener of a page asks. */
  private readonly asked = new Set<string>()
  private readonly deferred = new Set<Element>()
  private readonly unwatched = new Set<Element>()
  /** The text control in which the system composes text, for example Pinyin. */
  private composing: Element | null = null
  /** The element below the mouse, for `:hover`. A finger does not hover. */
  private over: Element | null = null
  /** The element that a button or a finger holds down, for `:active`. */
  private pressed: Element | null = null
  /** Presses of a mouse button in a row, for `detail`. The engine counts only the clicks of the main button. */
  private presses = { button: 0, count: 0, time: 0, x: 0, y: 0 }
  private readonly tooltip = new Tooltip()
  /** Brings back the selection of a text field after a press of the right button in it. */
  private keep: (() => void) | null = null
  /** The element that the mouse events of a finger touched last. */
  private hovered: Element | null = null
  /** Boxes that a script scrolled in this frame: where each one stood when its `scroll` event went out, or null before that. */
  private readonly scrolled = new Map<Element, BoxMetrics | null>()
  /** Boxes whose `scroll` came from the engine in this task. What the listeners scroll now, also after a promise, waits for the next frame. */
  private readonly heard = new Set<Element>()
  /** The finger that can still make a tap. */
  private tap: { x: number; y: number; up: Element | null } | null = null

  /** Takes the last writes for a surface that Godot has freed. Nobody reads them. */
  private lost: ChangeBatch | null = null

  constructor(private readonly document: Document) {}

  // -------------------------------------------------------------- writes
  get batch(): ChangeBatch {
    const batch = this.host?.batch ?? this.lost
    if (!batch) throw new Error('The document has no host')
    return batch
  }

  attach(host: ElementHost): void {
    if (this.host) throw new Error('The document already has a host')
    this.host = host
    host.onEvent = (event) => this.receive(event)
    this.backdrops = new Backdrops(this.document, host)
    host.onWindowBlur = () => this.leaveWindow()
    host.onWindowFocus = () => this.setInUse(inUse === this ? this : null)
    this.hasWindow = this.hasWindowNow
    const root = this.document.documentElement
    this.write(root, 0)
    host.batch.setRoot(root._id)
    host.flush()
    for (const type of this.wanted) host.listen(root._id, type, true)
    this.settle()
  }

  detach(): void {
    const { host } = this
    if (!host) return
    if (host.isGone) {
      this.lost = host.batch
      this.host = null
    }
    for (const overlay of [...this.overlays]) overlay.close()
    this.destroy(this.document.documentElement)
    // What left the document but was kept, as `<KeepAlive>` does.
    for (const node of this.nodes) {
      let top = typeof node === 'object' ? node : null
      while (top?.parentNode?._id) top = top.parentNode
      if (top?._id) this.destroy(top)
    }
    this.host?.flush()
    host.onEvent = null
    this.backdrops?.clear()
    this.backdrops = null
    host.onWindowBlur = null
    host.onWindowFocus = null
    if (inUse === this) inUse = null
    this.host = null
    this.lost = null
    this.captures.clear()
    this.heard.clear()
  }

  /**
   * Writes a node and everything below it, or only moves it when the engine still has it. A mount has thousands of nodes, so this makes no
   * call for a node that has nothing special.
   */
  write(top: Node, parent: NodeId, before: NodeId = 0): void {
    const { batch, nodes } = this
    let node = top
    let into = parent
    while (true) {
      const element = node.nodeType === ELEMENT ? (node as Element) : null
      let next: Node | null = null
      if (node._id) batch.insert(node._id, into, before)
      else if (!element || !element._hidden) {
        // Before the element has an id, so this only changes the attribute.
        if (element && element._styleDirty) element._writeStyle()
        const id = this.free || nodes.length
        if (this.free) this.free = nodes[id] as NodeId
        nodes[id] = node
        node._id = id
        if (element) {
          batch.addElement(id, element.localName, element._attributes, into, before)
          if (element._hasState) element._writeState(this)
          if (element._listeners) this.tellClicks(element)
          if (element._observed) this.watch(element)
          if (!element._leaf) next = element.firstChild
          if (next) into = id
        } else if (node.nodeType === TEXT) batch.addText(id, (node as CharacterData)._data, into, before)
        else {
          batch.createComment(id)
          batch.insert(id, into, before)
        }
      }
      before = 0
      while (!next) {
        if (node === top) return
        next = node.nextSibling
        if (next) continue
        node = node.parentNode!
        into = node === top ? parent : node.parentNode!._id
      }
      node = next
    }
  }

  /** A screen reader has to know what a click can do. A listener that goes later leaves the element as it is. */
  tellClicks(element: Element): void {
    if (element._listeners?.some(({ type }) => type === 'click')) this.batch.setState(element._id, CLICK_BIT, true)
  }

  /** An extra node that only the engine has. Its events go to `owner`. */
  allocateInner(owner: Node): NodeId {
    const { free, nodes } = this
    const id = free || nodes.length
    if (free) this.free = nodes[free] as NodeId
    nodes[id] = owner
    return id
  }
  releaseInner(id: NodeId): void {
    this.nodes[id] = this.freed
    this.freed = id
    if (this.firstFreed) return
    this.firstFreed = id
    void Promise.resolve().then(() => {
      this.nodes[this.firstFreed] = this.free
      this.free = this.freed
      this.freed = this.firstFreed = 0
    })
  }

  /** `parent` takes the place of the node under a pointer, as in the engine. */
  destroy(node: Node, parent: Element | null = null): void {
    this.batch.remove(node._id)
    this.leave(node, parent)
    if (this.hovered && node.contains(this.hovered)) this.hovered = null
    if (this.composing && node.contains(this.composing)) this.composing = null
    this.forget(node)
  }
  /** A page that goes has thousands of nodes, so this makes no call for a node that has nothing to give back. */
  private forget(top: Node): void {
    const { nodes } = this
    let node = top
    while (true) {
      const id = node._id
      let next = node.firstChild
      if (id) {
        if (this.freed) {
          nodes[id] = this.freed
          this.freed = id
        } else this.releaseInner(id)
        node._id = 0
        if (node._released) node._released()
      } else if (next) {
        for (let child: Node | null = next; child; child = child.nextSibling) {
          // Kept below a node that the engine does not know, for example `<option>`: it is no part of the tree that goes.
          if (child._id) this.batch.remove(child._id)
          this.forget(child)
        }
        next = null
      }
      while (!next) {
        if (node === top) return
        next = node.nextSibling
        if (!next) node = node.parentNode!
      }
      node = next
    }
  }
  /** A subtree leaves the document. The engine drops all of this without an event. */
  private leave(node: Node, parent: Element | null): void {
    if (this.over && node.contains(this.over)) this.moveOver(parent)
    if (this.pressed && node.contains(this.pressed)) this.pressed = parent
    if (this.active && node.contains(this.active)) this.setActive(null)
    for (const box of [...this.scrolled.keys()]) if (node.contains(box)) this.scrolled.delete(box)
    for (const layer of [...this.layers]) {
      if (!node.contains(layer)) continue
      this.leaveTopLayer(layer)
      layer._released?.()
    }
  }

  // ------------------------------------------------------------ keyboard
  private setActive(element: Element | null): void {
    this.active = element
    this.checkKeys()
  }
  /** After the focus moved, a press or a click, or a list opened or closed. Who works with the keys keeps them on the way from a field to its button. */
  checkKeys(): void {
    const { active, pressed } = this
    this.setKeys(active !== null && (active._takesKeys(pressed !== null && active.contains(pressed)) || (this.usesKeys && this.byKeys)))
  }
  /** Who only closed a list with a key does not work with the keys. */
  forgetKeys(): void {
    this.byKeys = false
    this.checkKeys()
  }
  private setKeys(on: boolean): void {
    if (on === this.usesKeys) return
    this.usesKeys = on
    this.host?.setKeyboardInput(on)
    this.screen?.keysChanged()
  }

  // -------------------------------------------------------------- window
  /** For `document.hasFocus()`. While it is false no element gets an event of the focus, as in Chrome. */
  hasWindow = true
  private isShown = true
  private get hasWindowNow(): boolean {
    return this.isShown && (inUse === this || (this.host?.isWindowFocused ?? true))
  }
  /** Ends the use of the window before, and says which one the user works in. */
  private setInUse(next: Bridge | null): void {
    const old = inUse
    inUse = next
    if (old !== next) old?.checkWindow()
    this.checkWindow()
  }
  /** Tells the page when that changed. `document.activeElement` stays, and gets the focus back with the window. */
  private checkWindow(): void {
    const has = this.hasWindowNow
    if (has === this.hasWindow) return
    this.hasWindow = has
    const { active } = this
    const view = this.document._window
    if (has) {
      this.send(view, new FocusEvent('focus'))
      // Not to an element that a listener of `window` gave the focus: that one has its events.
      if (active && this.active === active) this.sendFocus(active, true)
      return
    }
    if (active) {
      if (active._commitText()) this.send(active, new Event('change', { bubbles: true }))
      this.sendFocus(active, false)
    }
    this.send(view, new FocusEvent('blur'))
  }
  /** The app is in the background, or back. The engine may not have the time to say that the window lost the keyboard. */
  show(on: boolean): void {
    this.isShown = on
    if (!on) this.leaveWindow()
    else this.checkWindow()
  }
  private leaveWindow(): void {
    if (inUse === this) inUse = null
    this.closeLists()
    this.checkWindow()
  }
  private sendFocus(target: Element, gained: boolean, relatedTarget: Element | null = null): void {
    this.send(target, new FocusEvent(gained ? 'focus' : 'blur', { composed: true, relatedTarget }))
    this.send(target, new FocusEvent(gained ? 'focusin' : 'focusout', { bubbles: true, composed: true, relatedTarget }))
  }

  // ----------------------------------------------------------- top layer
  leaveTopLayer(element: Element): void {
    const at = this.layers.indexOf(element)
    if (at >= 0) this.layers.splice(at, 1)
  }
  /** A subtree leaves the document but stays in the engine, which hides its dialogs. */
  detachNode(node: Node, parent: Element | null): void {
    this.batch.detach(node._id)
    this.leave(node, parent)
    const { composing } = this
    if (composing && node.contains(composing)) void Promise.resolve().then(() => this.endComposition(composing))
  }
  /** Asks the topmost entry to close, as Escape does. False when there is none. */
  back(): boolean {
    const top = this.layers[this.layers.length - 1]
    top?._dismiss('back')
    return top !== undefined
  }
  /**
   * The window lost the keyboard, or the user pressed next to the 3D screen. As in Chrome, a list, a palette, a menu and the text of a `title` close, and the page learns nothing
   * of that. Its dialogs and the message below a control stay.
   */
  closeLists(): void {
    this.tooltip.leave()
    const lists = [...this.overlays].filter(({ kind }) => kind !== 'manual')
    if (!lists.length) return
    // The keys go to another window now. One that borrowed the keyboard for the list has to know that it is done.
    this.byKeys = false
    for (const list of lists) list.close()
    this.checkKeys()
  }
  private inOverlay(element: Element | null): boolean {
    return element !== null && element.getRootNode() !== this.document
  }

  node(id: NodeId): Node | null {
    const node = this.nodes[id]
    return typeof node === 'object' ? node : null
  }
  get size(): number {
    return this.nodes.filter((node) => typeof node === 'object').length
  }

  /** Runs `element._settle()` before the next read or in a microtask. */
  defer(element: Element): void {
    if (this.deferred.size === 0) void Promise.resolve().then(() => this.settle())
    this.deferred.add(element)
  }
  /** Starts the observers of an element after the batch, because it can still be in it, and the root of an observer too. */
  watch(element: Element): void {
    this.unwatched.add(element)
    this.defer(element)
  }
  settle(): void {
    if (!this.deferred.size) return
    const list = [...this.deferred]
    this.deferred.clear()
    for (const element of list) {
      const unwatched = this.unwatched.delete(element)
      // Gone, or in another document by now.
      if (!element._id || element.ownerDocument !== this.document) continue
      element._writeStyle()
      element._settle(this)
      if (unwatched && element._observed && this.host) startObservers(element, this.host)
    }
  }

  /** The host, after all pending writes of this side. */
  read(): ElementHost | null {
    this.settle()
    return this.host
  }

  // -------------------------------------------------------------- scroll
  /** Runs `act`, which can scroll some of `boxes`. */
  scroll(boxes: Element[], act: (host: ElementHost) => void): void {
    const host = this.read()
    if (!host) return
    if (!this.wanted.has('scroll')) return act(host)
    const before = boxes.map((box) => [box, host.getMetrics(box._id)] as const).filter(([, { client, scrollWidth, scrollHeight }]) => scrollWidth > client.width || scrollHeight > client.height)
    act(host)
    for (const [box, old] of before) if (box._id && !samePlace(old, host.getMetrics(box._id))) this.moved(box)
  }
  scrollTo(box: Element, target: ScrollTarget): void {
    if (this.read()?.scrollTo(box._id, target) && this.wanted.has('scroll')) this.moved(box)
  }
  /**
   * Sends the `scroll` event of a box at the end of this turn.
   *
   * The engine sends an event in its next frame, after the callbacks of `requestAnimationFrame`. For a script that is
   * too late: Godot can draw before that, and a list that fills itself when it scrolls would be empty for one picture.
   */
  private moved(box: Element): void {
    // One event for each box and frame, as in browsers. A listener that scrolls again gets the one of the engine, so it cannot run in a circle.
    if (this.scrolled.has(box) || this.heard.has(box)) return
    if (![...this.scrolled.values()].includes(null)) void Promise.resolve().then(() => this.tellScrolls())
    this.scrolled.set(box, null)
  }
  private tellScrolls(): void {
    for (const [box, told] of [...this.scrolled]) {
      const host = this.read()
      if (told || !host || !this.scrolled.has(box)) continue
      this.scrolled.set(box, host.getMetrics(box._id))
      this.sendScroll('scroll', box)
    }
  }
  private hear(box: Element): void {
    const { host } = this
    if (!host) return
    // The document can have another host when the task runs.
    if (!this.heard.size) host.queueTask(() => {
      if (this.host === host) this.heard.clear()
    })
    this.heard.add(box)
  }
  private sendScroll(type: 'scroll' | 'scrollend', target: Element): void {
    // Only the scroll of the page bubbles.
    this.send(target, new Event(type, { bubbles: target === this.document.scrollingElement }))
  }

  // ------------------------------------------------------ hover and press
  /** With a mouse the DOM has a menu of its own for the right button. */
  watchMouse(): void {
    this.watchStates()
    this.want('contextmenu')
  }
  watchStates(): void {
    for (const type of STATES) this.want(type)
  }
  /** The control of a label has the states of the label too. */
  private holds(element: Element, target: Element | null): boolean {
    this.watchStates()
    return target !== null && (element.contains(target) || target.closest('label')?._labels === element)
  }
  isOver(element: Element): boolean {
    return this.holds(element, this.over)
  }
  isPressed(element: Element): boolean {
    return this.holds(element, this.pressed)
  }
  /** What was below the mouse goes away. */
  private moveOver(parent: Element | null): void {
    this.over = parent
    void Promise.resolve().then(() => this.tooltip.follow(this.over))
  }
  private count({ type, button, x, y }: PointerHostEvent): void {
    const { presses: old } = this
    const time = Date.now()
    const again = button === old.button && time - old.time < AGAIN_MS && Math.hypot(x - old.x, y - old.y) < AGAIN_PX
    this.presses = { button, count: type === 'pointerup' ? old.count : again ? old.count + 1 : 1, time, x, y }
  }
  /** Before the listeners run, as in browsers: `mouseleave` finds that the element has no `:hover` any more. */
  private follow(event: PointerHostEvent, target: Element, related: Element | null): void {
    const { type } = event
    const mouse = event.pointerType !== 'touch'
    if (type === 'pointerup' || type === 'pointercancel') this.pressed = null
    else if (type === 'pointerdown') {
      this.pressed = target
      this.tooltip.leave()
    } else if (mouse && type === 'pointermove') this.tooltip.move(event)
    else if (mouse && (type === 'pointerover' || type === 'pointerout')) {
      this.over = type === 'pointerover' ? target : related
      this.tooltip.follow(this.over, event)
    }
  }

  // -------------------------------------------------------------- events
  /** Somebody listens to a DOM event type. The engine is asked once for each type, at the root. */
  want(type: string): void {
    if (this.asked.has(type)) return
    this.asked.add(type)
    const sources = SOURCES.get(type) ?? (HOST_TYPES.has(type) ? [type as HostEventType] : [])
    for (const source of sources) {
      if (this.wanted.has(source)) continue
      this.wanted.add(source)
      const root = this.document.documentElement
      if (this.host && root._id) this.host.listen(root._id, source, true)
    }
  }

  private receive(event: HostEvent): EventAnswer {
    let node = this.node(event.target)
    while (node && !(node instanceof Element)) node = node.parentNode
    if (!(node instanceof Element)) return { prevented: false }
    return { prevented: this.deliver(event, node) }
  }

  private send(target: EventTarget, event: Event): boolean {
    event.isTrusted = true
    return dispatch(target, event)
  }

  private element(id: NodeId): Element | null {
    let node = this.node(id)
    while (node && !(node instanceof Element)) node = node.parentNode
    return node instanceof Element ? node : null
  }

  /** Returns true when the engine has to skip its own reaction. */
  private deliver(event: HostEvent, target: Element): boolean {
    if (!this.hasWindow && USES.has(event.type)) this.setInUse(this)
    switch (event.type) {
      case 'pointerover':
      case 'pointerout':
      case 'pointerdown':
      case 'pointermove':
      case 'pointerup':
      case 'pointercancel':
      case 'click':
      case 'contextmenu':
        return this.pointer(event, target)
      case 'wheel':
        this.tooltip.leave()
        return !this.send(target, new WheelEvent('wheel', {
          bubbles: true, cancelable: true, composed: true, clientX: event.x, clientY: event.y,
          deltaX: event.deltaX, deltaY: event.deltaY, ...modifiers(event),
        }))
      case 'keydown':
      case 'keyup': {
        const { key, code, repeat } = event
        const isComposing = this.composing === target
        this.tooltip.leave()
        if (this.menu && !isComposing) {
          if (event.type === 'keydown') this.menu.key(event)
          return true
        }
        if (event.type === 'keydown') this.byKeys = true
        const pressed = new KeyboardEvent(event.type, {
          bubbles: true, cancelable: true, composed: true, key, code, repeat, isComposing, ...modifiers(event),
        })
        const open = this.send(target, pressed)
        if (!open || event.type === 'keyup' || isComposing || !target._id) return !open
        if (opensBeside(target) && (key === 'ContextMenu' || (key === 'F10' && event.shift))) {
          this.menuByKey(target, modifiers(event))
          return true
        }
        // There is nothing to close, so the user is done with the keys.
        if (key === 'Escape' && !this.layers.length) this.setKeys(false)
        return target._keyDefault(key, pressed)
      }
      case 'focusin':
      case 'focusout': {
        const gained = event.type === 'focusin'
        const relatedTarget = this.element(event.related)
        // For the page, the focus stays on the `<select>` while its list is open.
        if (this.overlays.size && (this.inOverlay(target) || this.inOverlay(relatedTarget))) return false
        if (gained && this.active === target) return false
        // The element that gets the focus comes next.
        if (!gained && relatedTarget) this.active = null
        else this.setActive(gained ? target : null)
        if (this.hasWindow) this.sendFocus(target, gained, relatedTarget)
        return false
      }
      case 'beforeinput':
      case 'input': {
        if (event.type === 'input') target._typed()
        const open = this.send(target, new InputEvent(event.type, {
          bubbles: true, cancelable: event.type === 'beforeinput', composed: true, data: event.data, inputType: event.inputType,
          isComposing: this.composing === target,
        }))
        // The edit goes into the value that a listener wrote.
        if (event.type === 'beforeinput') this.settle()
        return !open
      }
      case 'compositionstart':
      case 'compositionupdate':
      case 'compositionend':
        this.menu?.close()
        this.composing = event.type === 'compositionend' ? null : target
        target._typed()
        // The system types the text that was composed, so what stands there goes.
        if (editHost(target)) {
          if (event.type === 'compositionstart') startComposition()
          else if (event.type === 'compositionend') compose(target, '')
          this.send(target, new CompositionEvent(event.type, { bubbles: true, composed: true, data: event.data ?? '' }))
          if (event.type === 'compositionupdate') compose(target, event.data ?? '')
          return false
        }
        this.send(target, new CompositionEvent(event.type, { bubbles: true, composed: true, data: event.data ?? '' }))
        return false
      case 'change':
        if (target._commit()) this.send(target, new Event('change', { bubbles: true }))
        return false
      case 'selectstart':
        // A text can be the target.
        return !this.send(this.node(event.target) ?? target, new Event('selectstart', { bubbles: true, cancelable: true }))
      case 'copy':
        return tellCopy(target)
      case 'selectionchange': {
        const ofPage = target === this.document.documentElement
        this.send(ofPage ? this.document : target, new Event('selectionchange', { bubbles: !ofPage }))
        return false
      }
      case 'scroll': {
        const told = this.scrolled.get(target)
        this.scrolled.delete(target)
        if (told && this.host && samePlace(told, this.host.getMetrics(target._id))) return false
        this.hear(target)
        this.sendScroll('scroll', target)
        return false
      }
      case 'scrollend':
        this.sendScroll('scrollend', target)
        return false
      case 'load':
      case 'error':
        // `<img>` sends these itself, because it also loads outside the document.
        return false
      case 'transitionrun':
      case 'transitionstart':
      case 'transitionend':
      case 'transitioncancel':
        this.send(target, new TransitionEvent(event.type, {
          bubbles: true, cancelable: event.type === 'transitionend', propertyName: event.name,
          elapsedTime: event.elapsed, pseudoElement: event.pseudoElement,
        }))
        return false
      case 'animationstart':
      case 'animationiteration':
      case 'animationend':
      case 'animationcancel':
        this.send(target, new AnimationEvent(event.type, {
          bubbles: true, animationName: event.name, elapsedTime: event.elapsed, pseudoElement: event.pseudoElement,
        }))
        return false
      case 'resize':
        deliverSize(event, target)
        return false
      case 'intersection':
        deliverSights(event, target)
        return false
      case 'dismiss':
        target._dismiss(event.reason)
        return false
    }
  }

  /** For a composition that the engine drops without a word. `v-model` waits for this event. */
  endComposition(target: Element): void {
    if (this.composing !== target) return
    this.composing = null
    this.send(target, new CompositionEvent('compositionend', { bubbles: true, composed: true }))
  }

  private pointer(event: PointerHostEvent, target: Element): boolean {
    const { type } = event
    const relatedTarget = this.element(event.related)
    const { pressed } = this
    this.follow(event, target, relatedTarget)
    const init: PointerEventInit = {
      bubbles: true,
      cancelable: type !== 'pointercancel',
      composed: true,
      clientX: event.x,
      clientY: event.y,
      button: event.button,
      buttons: event.buttons,
      detail: event.detail,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      isPrimary: true,
      relatedTarget,
      ...modifiers(event),
    }
    const touch = event.pointerType === 'touch'
    const press = type === 'pointerdown' || type === 'pointerup'
    // A disabled control gets no click, and of the mouse only the pointer events, as in Chrome.
    const off = (press || type === 'click') && target.closest('button:disabled,input:disabled,select:disabled,textarea:disabled') !== null
    if (off && (type === 'click' || (touch && type === 'pointerdown'))) return false
    if (type === 'pointerdown' || type === 'pointerup' || type === 'pointercancel') {
      this.byKeys = false
      this.checkKeys()
    }
    if (type === 'click') {
      const click = new PointerEvent('click', init)
      click.isTrusted = true
      this.click(target, click)
      if (event.detail === 2) this.send(target, new MouseEvent('dblclick', init))
      this.checkKeys()
      // The defaults of a click are done here. The engine has one of its own, a color window, which would cover the palette.
      return true
    }
    if (type === 'pointerdown' && event.button === 2) this.keep = target._keepSelection()
    else if (type === 'contextmenu') {
      this.keep?.()
      this.keep = null
    }
    const open = this.send(target, new PointerEvent(type, init))
    if (type === 'contextmenu' && open) this.openMenu(target, event.x, event.y)
    const twin = off ? undefined : MOUSE_TWIN[type]
    // `preventDefault()` on `pointerdown` stops the mouse events, and with them the focus change and the selection of text.
    if (press && !touch) this.count(event)
    const twinOpen = twin && !touch && (open || type !== 'pointerdown') ? this.send(target, new MouseEvent(twin, press ? { ...init, detail: this.presses.count } : init)) : true
    if (type === 'pointerup' && !touch && event.button > 0) {
      // As a click: to the element that holds both the press and the release.
      let common = pressed
      while (common && !common.contains(target)) common = common.parentElement
      if (common) this.send(common, new PointerEvent('auxclick', { ...init, detail: this.presses.count }))
    }
    if (type === 'pointerover') this.crossing('pointerenter', touch ? null : 'mouseenter', target, relatedTarget, init)
    else if (type === 'pointerout') this.crossing('pointerleave', touch ? null : 'mouseleave', target, relatedTarget, init)
    else if (type === 'pointerup' || type === 'pointercancel') this.endCapture(event.pointerId)
    if (touch) return this.touch(event, target, init, open)
    return !open || !twinOpen
  }

  private openMenu(target: Element, x: number, y: number): void {
    const host = editHost(target)
    if (host) openEditMenu(host, x, y)
    // A finger selects no text of the page.
    else if (!target._contextMenu(x, y) && opensBeside(target)) openPageMenu(target, x, y)
  }
  /** As Chrome on Windows and Linux: at the selected text, or at the field with the focus. */
  private menuByKey(target: Element, held: ReturnType<typeof modifiers>): void {
    const selection = this.document.getSelection()
    const { left: x, bottom: y } = (selection.isCollapsed ? null : selection.getRangeAt(0).getClientRects()[0]) ?? target.getBoundingClientRect()
    if (this.send(target, new PointerEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, pointerId: -1, ...held }))) this.openMenu(target, x, y)
  }

  /**
   * A finger makes mouse events only with a tap, all of them after `pointerout`, as in browsers.
   * Returns true when `mousedown` was prevented, so that the engine leaves the focus alone.
   */
  private touch({ type, x, y }: PointerHostEvent, target: Element, init: PointerEventInit, open: boolean): boolean {
    const { tap } = this
    if (type === 'pointerdown') this.tap = open ? { x, y, up: null } : null
    else if (type === 'pointercancel') this.tap = null
    else if (type === 'pointermove') {
      if (tap && Math.hypot(x - tap.x, y - tap.y) >= TAP_SLOP) this.tap = null
    } else if (type === 'pointerup' && tap) tap.up = target
    else if (type === 'pointerout' && tap?.up) {
      this.tap = null
      const { hovered } = this
      const mouse = (name: string, buttons = 0): boolean => this.send(target, new MouseEvent(name, { ...init, relatedTarget: null, button: 0, buttons, detail: 1 }))
      if (hovered !== target) {
        const from = hovered?._id ? hovered : null
        if (from) {
          this.send(from, new MouseEvent('mouseout', { ...init, relatedTarget: target }))
          this.crossing(null, 'mouseleave', from, target, init)
        }
        this.send(target, new MouseEvent('mouseover', { ...init, relatedTarget: from }))
        this.crossing(null, 'mouseenter', target, from, init)
        this.hovered = target
      }
      mouse('mousemove')
      const free = mouse('mousedown', 1)
      mouse('mouseup')
      return !free
    }
    return false
  }

  /** `enter` and `leave` go to every element that the pointer entered or left, and do not bubble. */
  private crossing(pointer: string | null, mouse: string | null, target: Element, related: Element | null, init: MouseEventInit): void {
    const crossed: Element[] = []
    for (let up: Element | null = target; up && !up.contains(related); up = up.parentElement) crossed.push(up)
    if (pointer === 'pointerenter' || mouse === 'mouseenter') crossed.reverse()
    const own = { ...init, bubbles: false, cancelable: false }
    const [byPointer, byMouse] = [pointer, mouse].map((type) => this.hearing(type, target))
    for (const element of crossed) {
      if (pointer && byPointer(element)) this.send(element, new PointerEvent(pointer, own))
      if (mouse && byMouse(element)) this.send(element, new MouseEvent(mouse, own))
    }
  }
  /**
   * Which elements from `target` up somebody hears when they get an event that does not bubble. Most have no listener, and a page is
   * deep: each event would go all the way down and back for nothing.
   */
  private hearing(type: string | null, target: Element): (element: Element) => boolean {
    if (!type || !this.asked.has(type)) return () => false
    const listens = (entry: EventTarget, onlyCapture: boolean): boolean =>
      entry._listeners?.some((listener) => listener.type === type && (listener.capture || !onlyCapture)) ?? false
    const everyone = [this.document, this.document._window, ...target._ancestors()].some((entry) => listens(entry, true))
    return (element) => everyone || listens(element, false)
  }

  /** Dispatches a click and runs the default action of the nearest element that has one. */
  click(target: Element, event: PointerEvent): boolean {
    let actor: Element | null = target
    while (actor && !actor._activates) actor = actor.parentElement
    const undo = actor?._beforeActivate()
    const open = dispatch(target, event)
    if (open) actor?._activate(event)
    else undo?.()
    return open
  }

  // ------------------------------------------------------------- capture
  capture(element: Element, pointerId: number): void {
    if (!element._id) return
    this.captures.set(pointerId, element)
    this.read()?.setPointerCapture(element._id, pointerId)
    this.send(element, new PointerEvent('gotpointercapture', { bubbles: true, composed: true, pointerId }))
  }
  release(element: Element, pointerId: number): void {
    if (this.captures.get(pointerId) !== element) return
    if (element._id) this.read()?.releasePointerCapture(element._id, pointerId)
    this.endCapture(pointerId)
  }
  private endCapture(pointerId: number): void {
    const element = this.captures.get(pointerId)
    if (!element) return
    this.captures.delete(pointerId)
    this.send(element, new PointerEvent('lostpointercapture', { bubbles: true, composed: true, pointerId }))
  }
}

const samePlace = (a: BoxMetrics, b: BoxMetrics): boolean => a.scrollLeft === b.scrollLeft && a.scrollTop === b.scrollTop

function modifiers(event: { alt: boolean; ctrl: boolean; meta: boolean; shift: boolean }): {
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
} {
  return { altKey: event.alt, ctrlKey: event.ctrl, metaKey: event.meta, shiftKey: event.shift }
}
