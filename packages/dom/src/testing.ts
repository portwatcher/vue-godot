import type {
  BoxMetrics,
  ElementHost,
  Environment,
  EventAnswer,
  FocusHostEvent,
  HostEvent,
  HostEventType,
  MenuEdit,
  NodeId,
  PageSelection,
  PointerHostEvent,
  Rect,
  RootMargin,
  ScrollTarget,
  SeenTarget,
  TextControlState,
  TextPlace,
  TextStep,
  TopLayerKind,
} from '@vue-godot/css'
import { ChangeBatch } from '@vue-godot/css'
import { queueTask } from './env.js'
import { parseDeclarations } from './style.js'

interface FakeNode {
  tag: string
  text: string
  attributes: Map<string, string>
  state: number
  natural?: [width: number, height: number]
  /** Shown in place of a picture that failed. */
  fallback?: string | null
  parent: FakeNode | null
  children: FakeNode[]
  id: NodeId
}

interface Watched {
  id: NodeId
  root: NodeId
  level: number
  margins: readonly RootMargin[]
  thresholds: readonly number[]
}

/** A batch that is also applied to a small tree, so tests can compare it with the document. */
class MirrorBatch extends ChangeBatch {
  readonly nodes = new Map<NodeId, FakeNode>()
  root: NodeId = 0
  readonly watched = new Map<number, Watched>()
  /** Operations that name an unknown node. The engine ignores them, so they hide mistakes. */
  readonly unknown: string[] = []

  /** False after `remove` and `detach` of the node or of one above it. */
  connected(id: NodeId): boolean {
    let node = this.nodes.get(id) ?? null
    while (node && node.id !== this.root) node = node.parent
    return node !== null
  }
  private make(id: NodeId, tag: string, text = ''): void {
    if (this.nodes.has(id)) this.unknown.push(`create ${id} twice`)
    this.nodes.set(id, { tag, text, attributes: new Map(), state: 0, parent: null, children: [], id })
  }
  private find(id: NodeId, what: string): FakeNode | undefined {
    const node = this.nodes.get(id)
    if (!node) this.unknown.push(`${what} ${id}`)
    return node
  }
  private unlink(node: FakeNode): void {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1)
    node.parent = null
  }
  override addElement(id: NodeId, tag: string, attributes: readonly string[], parent: NodeId, before: NodeId): void {
    this.createElement(id, tag)
    for (let at = 0; at < attributes.length; at += 2) this.setAttribute(id, attributes[at], attributes[at + 1])
    if (parent) this.insert(id, parent, before)
  }
  override addText(id: NodeId, text: string, parent: NodeId, before: NodeId): void {
    this.createText(id, text)
    this.insert(id, parent, before)
  }
  override createElement(id: NodeId, tag: string): void {
    super.createElement(id, tag)
    this.make(id, tag)
  }
  override createText(id: NodeId, text: string): void {
    super.createText(id, text)
    this.make(id, '#text', text)
  }
  override createComment(id: NodeId): void {
    super.createComment(id)
    this.make(id, '#comment')
  }
  override insert(child: NodeId, parent: NodeId, before: NodeId = 0): void {
    super.insert(child, parent, before)
    const [node, into] = [this.find(child, 'insert'), this.find(parent, 'insert into')]
    if (!node || !into) return
    this.unlink(node)
    const at = before ? into.children.findIndex((entry) => entry.id === before) : -1
    if (before && at < 0) this.unknown.push(`insert before ${before}`)
    into.children.splice(at < 0 ? into.children.length : at, 0, node)
    node.parent = into
  }
  override detach(id: NodeId): void {
    super.detach(id)
    const node = this.find(id, 'detach')
    if (node) this.unlink(node)
  }
  override remove(id: NodeId): void {
    super.remove(id)
    const node = this.find(id, 'remove')
    if (!node) return
    this.unlink(node)
    const drop = (entry: FakeNode): void => {
      this.nodes.delete(entry.id)
      entry.children.forEach(drop)
    }
    drop(node)
  }
  override setText(id: NodeId, text: string): void {
    super.setText(id, text)
    const node = this.find(id, 'setText')
    if (node) node.text = text
  }
  override setAttribute(id: NodeId, name: string, value: string | null): void {
    super.setAttribute(id, name, value)
    const node = this.find(id, 'setAttribute')
    if (value === null) node?.attributes.delete(name)
    else node?.attributes.set(name, value)
  }
  override setNaturalSize(id: NodeId, width: number, height: number): void {
    super.setNaturalSize(id, width, height)
    const node = this.find(id, 'setNaturalSize')
    if (node) node.natural = [width, height]
  }
  override setFallbackText(id: NodeId, text: string | null): void {
    super.setFallbackText(id, text)
    const node = this.find(id, 'setFallbackText')
    if (node) node.fallback = text || null
  }
  override watch(key: number, id: NodeId, root: NodeId, level: number, margins: readonly RootMargin[], thresholds: readonly number[]): void {
    super.watch(key, id, root, level, margins, thresholds)
    this.find(id, 'watch')
    if (root) this.find(root, 'watch from')
    this.watched.set(key, { id, root, level, margins, thresholds })
  }
  override unwatch(key: number): void {
    super.unwatch(key)
    this.watched.delete(key)
  }
  override setRoot(id: NodeId): void {
    super.setRoot(id)
    this.root = id
  }
  override setState(id: NodeId, bits: number, on: boolean): void {
    super.setState(id, bits, on)
    const node = this.find(id, 'setState')
    if (node) node.state = on ? node.state | bits : node.state & ~bits
  }
}

const POINTER: Omit<PointerHostEvent, 'type' | 'target'> = {
  related: 0, pointerId: 1, pointerType: 'touch', x: 0, y: 0, button: 0, buttons: 0, detail: 0,
  alt: false, ctrl: false, meta: false, shift: false,
}

/**
 * An `ElementHost` without an engine, for unit tests. It keeps the tree, the
 * focus, the text controls and the top layer. It has no layout: a test sets the boxes.
 */
export class FakeHost implements ElementHost {
  readonly batch = new MirrorBatch()
  onEvent: ((event: HostEvent) => EventAnswer) | null = null
  onBackdrop: ElementHost['onBackdrop'] = null
  onWindowBlur: (() => void) | null = null
  onWindowFocus: (() => void) | null = null
  isWindowFocused = true
  focused: NodeId = 0
  /** What `setKeyboardInput` got last. */
  keyboardInput = false
  environment: Environment | null = null
  readonly rects = new Map<NodeId, Rect>()
  readonly metrics = new Map<NodeId, Partial<BoxMetrics>>()
  /** `id property` to value. Without an entry the inline style answers. */
  readonly computed = new Map<string, string>()
  readonly texts = new Map<NodeId, TextControlState>()
  readonly backdrops = new Map<number, { texture: object; width: number; height: number }>()
  readonly textures = new Map<NodeId, object>()
  readonly controls = new Map<NodeId, object>()
  readonly topLayer: { id: NodeId; kind: TopLayerKind }[] = []
  readonly listened = new Set<string>()
  readonly scrolls: { id: NodeId; target: ScrollTarget }[] = []
  readonly captured = new Map<number, NodeId>()
  /** The control that `editText` changed, until its `change`. */
  private edited: NodeId = 0
  selection: PageSelection | null = null
  flushes = 0
  bytes = 0

  loadTable(): void {}
  addFont(): void {}
  warmFonts(): void {}
  setScrollbars(): void {}
  setEdgeEffect(): void {}
  setEnvironment(environment: Environment): void {
    this.environment = environment
  }
  flush(): void {
    if (!this.batch.count) return
    this.flushes++
    const { numbers, texts } = this.batch.take()
    this.bytes += numbers.length + texts.length
    if (this.focused && !this.batch.nodes.has(this.focused)) this.focused = 0
    for (const { id } of [...this.topLayer]) if (!this.batch.connected(id)) this.hideTopLayer(id)
    for (const map of [this.texts, this.textures, this.controls]) for (const id of [...map.keys()]) if (!this.batch.nodes.has(id)) map.delete(id)
  }
  getRect(id: NodeId): Rect | null {
    this.flush()
    return this.rects.get(id) ?? null
  }
  /** What the engine does in each frame for `batch.watch`: tells which targets came into view or left it. */
  look(): void {
    this.flush()
    const { width = 0, height = 0 } = this.environment ?? {}
    const found: SeenTarget[] = []
    for (const [key, sight] of this.batch.watched) {
      const { id, root, margins, thresholds } = sight
      const box = this.batch.connected(id) ? this.rects.get(id) : undefined
      const around = root ? this.rects.get(root) : { x: 0, y: 0, width, height }
      const [top, right, bottom, left] = margins.map(({ value, percent }, side) => (percent ? (value / 100) * ((side % 2 ? around?.width : around?.height) ?? 0) : value))
      const bounds = around
        ? { x: around.x - left, y: around.y - top, width: around.width + left + right, height: around.height + top + bottom }
        : { x: 0, y: 0, width: 0, height: 0 }
      const { x, y, width: w, height: h } = box ?? { x: 0, y: 0, width: 0, height: 0 }
      const across = Math.min(x + w, bounds.x + bounds.width) - Math.max(x, bounds.x)
      const down = Math.min(y + h, bounds.y + bounds.height) - Math.max(y, bounds.y)
      const inside = box !== undefined && around !== undefined && across >= 0 && down >= 0
      const ratio = !inside ? 0 : w * h > 0 ? (across * down) / (w * h) : 1
      const level = inside ? 1 + thresholds.filter((threshold) => ratio >= threshold).length : 0
      if (!this.batch.nodes.has(id)) this.batch.watched.delete(key)
      if (level === sight.level) continue
      sight.level = level
      found.push([key, level, ratio, x, y, w, h, bounds.x, bounds.y, bounds.width, bounds.height])
    }
    if (found.length) this.send({ type: 'intersection', target: this.batch.root, found })
  }
  getLineRects(id: NodeId): Rect[] {
    const rect = this.getRect(id)
    return rect ? [rect] : []
  }
  getMetrics(id: NodeId): BoxMetrics {
    this.flush()
    const empty = { x: 0, y: 0, width: 0, height: 0 }
    return { offsetParent: 0, offset: empty, client: empty, scrollLeft: 0, scrollTop: 0, scrollWidth: 0, scrollHeight: 0, ...this.metrics.get(id) }
  }
  getComputedValue(id: NodeId, property: string): string {
    this.flush()
    const set = this.computed.get(`${id} ${property}`)
    if (set !== undefined) return set
    for (let node = this.batch.nodes.get(id) ?? null; node; node = node.parent) {
      const inline = new Map(parseDeclarations(node.attributes.get('style') ?? '')).get(property)
      if (inline !== undefined) return inline
      if (!property.startsWith('--')) break
    }
    return ''
  }
  hitTest(x: number, y: number): NodeId {
    this.flush()
    let hit = 0
    for (const [id, r] of this.rects) if (x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height) hit = id
    return hit
  }
  scrollTo(id: NodeId, target: ScrollTarget): boolean {
    this.flush()
    this.scrolls.push({ id, target })
    const old = this.getMetrics(id)
    const { left: scrollLeft = 0, top: scrollTop = 0 } = target
    this.metrics.set(id, { ...this.metrics.get(id), scrollLeft, scrollTop })
    return scrollLeft !== old.scrollLeft || scrollTop !== old.scrollTop
  }
  scrollIntoView(): void {}
  listen(id: NodeId, type: HostEventType, on: boolean): void {
    if (on) this.listened.add(`${id} ${type}`)
    else this.listened.delete(`${id} ${type}`)
  }
  queueTask(callback: () => void): void {
    queueTask(callback)
  }
  setPointerCapture(id: NodeId, pointerId: number): void {
    this.captured.set(pointerId, id)
  }
  releasePointerCapture(_id: NodeId, pointerId: number): void {
    this.captured.delete(pointerId)
  }
  focus(id: NodeId): boolean {
    this.flush()
    if (this.focused === id || !this.batch.nodes.has(id)) return this.focused === id
    const related = this.focused
    this.tellChange()
    this.focused = id
    if (related) this.send({ type: 'focusout', target: related, related: id })
    this.send({ type: 'focusin', target: id, related })
    return true
  }
  blur(): void {
    const target = this.focused
    this.tellChange()
    this.focused = 0
    if (target) this.send({ type: 'focusout', target, related: 0 } satisfies FocusHostEvent)
  }
  /** The window gets or loses the keyboard. */
  focusWindow(on: boolean): void {
    if (on === this.isWindowFocused) return
    this.isWindowFocused = on
    if (on) this.onWindowFocus?.()
    else this.onWindowBlur?.()
  }
  setKeyboardInput(on: boolean): void {
    this.keyboardInput = on
  }
  showTopLayer(id: NodeId, kind: TopLayerKind): void {
    this.flush()
    if (!this.topLayer.some((entry) => entry.id === id)) this.topLayer.push({ id, kind })
  }
  hideTopLayer(id: NodeId): void {
    const at = this.topLayer.findIndex((entry) => entry.id === id)
    if (at >= 0) this.topLayer.splice(at, 1)
  }
  setBackdrop(id: number, texture: object | null, width: number, height: number): void {
    if (texture) this.backdrops.set(id, { texture, width, height })
    else this.backdrops.delete(id)
  }
  setTexture(id: NodeId, texture: object | null): void {
    this.put(this.textures, id, texture)
  }
  setControl(id: NodeId, control: object | null): void {
    this.put(this.controls, id, control)
  }
  private put(into: Map<NodeId, object>, id: NodeId, value: object | null): void {
    this.flush()
    if (!this.batch.nodes.has(id)) this.batch.unknown.push(`show in ${id}`)
    if (value) into.set(id, value)
    else into.delete(id)
  }
  getTextState(id: NodeId): TextControlState {
    this.flush()
    return this.texts.get(id) ?? { value: this.batch.nodes.get(id)?.attributes.get('value') ?? '', selectionStart: 0, selectionEnd: 0 }
  }
  setTextState(id: NodeId, state: Partial<TextControlState>): void {
    const old = this.getTextState(id)
    const end = state.value?.length ?? old.selectionEnd
    this.texts.set(id, { ...old, selectionStart: end, selectionEnd: end, ...state })
  }
  editText(id: NodeId, inputType: MenuEdit, text: string): void {
    const attributes = this.batch.nodes.get(id)?.attributes
    const { value, selectionStart: start, selectionEnd: end } = this.getTextState(id)
    const cuts = inputType === 'deleteByCut'
    if (!attributes || attributes.has('disabled') || attributes.has('readonly') || (cuts ? start === end : !text)) return
    const event = { target: id, data: cuts ? null : text, inputType }
    if (this.send({ ...event, type: 'beforeinput' }).prevented) return
    // The listener can have changed the value.
    const now = this.getTextState(id).value
    const [before, after] = [now.slice(0, start), now.slice(end)]
    const fits = cuts ? '' : text.slice(0, Math.max(0, Number(attributes.get('maxlength') ?? Infinity) - before.length - after.length))
    if (!fits && start === end) return
    const at = before.length + fits.length
    this.setTextState(id, { value: before + fits + after, selectionStart: at, selectionEnd: at })
    this.edited = id
    this.send({ ...event, type: 'input', data: fits || null })
  }
  /** What `editText` changed counts when the focus leaves, or with Enter. */
  private tellChange(): void {
    const target = this.edited
    this.edited = 0
    if (target && target === this.focused) this.send({ type: 'change', target, data: null, inputType: '' })
  }
  getSelection(): PageSelection | null {
    return this.selection
  }
  setSelection(selection: PageSelection | null): void {
    this.flush()
    this.selection = selection
  }
  getSelectedText(): string {
    const { selection } = this
    return selection ? this.textsBetween(selection.anchor, selection.focus).map(({ node, from, to }) => node.text.slice(from, to)).join('') : ''
  }
  getCaretAt({ node }: TextPlace): Rect | null {
    return this.rects.get(node) ?? null
  }
  getPlaceAt(): TextPlace | null {
    return null
  }
  /** Knows letters and the ends of all text. The engine knows the rest. */
  stepText({ node: id, offset }: TextPlace, step: TextStep, forward: boolean): TextPlace | null {
    this.flush()
    const texts = this.textsBetween({ node: this.batch.root, offset: 0 }, { node: this.batch.root, offset: Infinity })
    const own = texts.findIndex(({ node }) => node.id === id)
    if (step !== 'letter') {
      const last = texts.at(forward ? -1 : 0)
      return last ? { node: last.node.id, offset: forward ? last.to : 0 } : null
    }
    const next = offset + (forward ? 1 : -1)
    if (own >= 0 && next >= 0 && next <= texts[own].to) return { node: id, offset: next }
    const other = own < 0 ? undefined : texts[own + (forward ? 1 : -1)]
    return other ? { node: other.node.id, offset: forward ? 0 : other.to } : null
  }
  /** The box of each text that a test put into `rects`. */
  getTextRects(start: TextPlace, end: TextPlace): Rect[] {
    this.flush()
    return this.textsBetween(start, end).flatMap(({ node }) => this.rects.get(node.id) ?? [])
  }
  private textsBetween(...places: TextPlace[]): { node: FakeNode; from: number; to: number }[] {
    const found: { node: FakeNode; from: number; to: number }[] = []
    let passed = 0
    const visit = (node: FakeNode): void => {
      const here = places.filter((place) => place.node === node.id).map((place) => place.offset).sort((a, b) => a - b)
      if (node.tag === '#text') {
        const from = passed ? 0 : (here[0] ?? node.text.length)
        const to = passed + here.length < 2 ? node.text.length : (here.at(-1) ?? 0)
        passed += here.length
        if (from < to) found.push({ node, from, to })
        return
      }
      for (let index = 0; index <= node.children.length; index++) {
        passed += here.filter((offset) => offset === index).length
        if (index < node.children.length) visit(node.children[index])
      }
    }
    const root = this.batch.nodes.get(this.batch.root)
    if (root) visit(root)
    return found
  }
  dispose(): void {}

  // --------------------------------------------------------- for the test
  send(event: HostEvent): EventAnswer {
    return this.onEvent?.(event) ?? { prevented: false }
  }
  /** Sends one pointer event, by default from a touch at 0, 0. */
  pointer(type: PointerHostEvent['type'], target: NodeId, init: Partial<PointerHostEvent> = {}): EventAnswer {
    return this.send({ ...POINTER, ...init, type, target })
  }
  tap(target: NodeId, init: Partial<PointerHostEvent> = {}): EventAnswer {
    this.pointer('pointerdown', target, { buttons: 1, ...init })
    this.pointer('pointerup', target, init)
    return this.pointer('click', target, { detail: 1, ...init })
  }
  key(target: NodeId, key: string, init: Partial<Record<'alt' | 'ctrl' | 'meta' | 'shift', boolean>> = {}): EventAnswer {
    const base = { target, key, code: key, repeat: false, alt: false, ctrl: false, meta: false, shift: false, ...init }
    const answer = this.send({ ...base, type: 'keydown' })
    if (key === 'Enter' && !answer.prevented && this.batch.nodes.get(target)?.tag === 'input') this.tellChange()
    this.send({ ...base, type: 'keyup' })
    return answer
  }
  /** The user types `value` into a text control. */
  type(target: NodeId, value: string): void {
    this.setTextState(target, { value })
    this.send({ type: 'input', target, data: value, inputType: 'insertText' })
  }
  /** The tree of the engine as text, without comments. */
  dump(id: NodeId = this.batch.root): string {
    const visit = (node: FakeNode): string => {
      if (node.tag === '#text') return node.text
      if (node.tag === '#comment') return ''
      const attributes = [...node.attributes].map(([name, value]) => ` ${name}="${value}"`).join('')
      return `<${node.tag}${attributes}>${node.children.map(visit).join('')}</${node.tag}>`
    }
    const node = this.batch.nodes.get(id)
    return node ? visit(node) : ''
  }
}
