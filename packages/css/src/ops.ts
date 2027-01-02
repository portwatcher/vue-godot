/** Opcodes of the change batch. Keep in step with `native/core/src/ffi.rs`. */
const OP = {
  defineString: 1,
  createText: 2,
  createComment: 3,
  insert: 4,
  remove: 5,
  setText: 6,
  setAttribute: 7,
  removeAttribute: 8,
  setRoot: 9,
  setState: 10,
  naturalSize: 11,
  detach: 12,
  createElement: 13,
  setLongAttribute: 14,
  fallbackText: 15,
  watch: 16,
  unwatch: 17,
} as const

/** A string that is longer than this, and not a class list, is probably used once. */
const SHARED_LENGTH = 32
/** After so many strings the table starts again, so that it cannot grow for ever. */
const TABLE_SIZE = 4096
/** Whether a value goes into the table. A `style` is different each time. */
const isShared = (name: string, value: string): boolean => name === 'class' || (name !== 'style' && value.length <= SHARED_LENGTH)

/** Public id of a node. The renderer allocates them; 0 means "no node". */
export type NodeId = number

/** One batch: the operations as 32-bit numbers, and their texts one after another. */
export interface TakenBatch {
  numbers: Uint8Array
  texts: string
}

const float = new Float32Array(1)
const floatBits = new Uint32Array(float.buffer)
const bitsOf = (value: number): number => {
  float[0] = value
  return floatBits[0]!
}

/** An edge of the root of an observer goes this far out. */
export interface RootMargin {
  value: number
  /** Of the size of the root, else in pixels. */
  percent: boolean
}

/**
 * Collects tree changes. The renderer sends them to the engine once for each
 * flush, so a Vue update costs one native call.
 *
 * Tags, attribute names and values that come back often are sent once and then
 * named by a number. The engine keeps these strings, so all batches for one
 * document must come from one `ChangeBatch`, in the order of the `take()` calls.
 *
 * QuickJS runs a native call much faster than the bytecode for a byte. So each
 * operation is one `push` of numbers, and a text is one `push` of a string,
 * with its length among the numbers.
 */
export class ChangeBatch {
  private numbers: number[] = []
  private texts: string[] = []
  private readonly strings = new Map<string, number>()
  private isEmpty = true
  /** The table has to start again before the next operation. */
  private isFull = false
  /** The number of `class`, which most elements have. -1 while the engine does not know it. */
  private classIndex = -1
  /** Called when the first operation goes into an empty batch. */
  onFirst: (() => void) | null = null

  /** How much is waiting. 0 means that the batch is empty. */
  get count(): number {
    return this.numbers.length
  }

  private first(): void {
    this.isEmpty = false
    this.onFirst?.()
  }

  private restart(): void {
    this.strings.clear()
    this.isFull = false
    this.classIndex = -1
  }

  /** Teaches the engine a shared string and returns its number. */
  private define(text: string): number {
    const index = this.strings.size
    this.strings.set(text, index)
    if (index + 1 >= TABLE_SIZE) this.isFull = true
    this.numbers.push(OP.defineString, index, text.length)
    this.texts.push(text)
    return index
  }

  createElement(id: NodeId, tag: string): void {
    // Numbers from before a restart of the table must not come after it, so only the start of an operation restarts it.
    if (this.isFull) this.restart()
    const index = this.strings.get(tag) ?? this.define(tag)
    this.numbers.push(OP.createElement, id, index)
    if (this.isEmpty) this.first()
  }

  createText(id: NodeId, text: string): void {
    this.numbers.push(OP.createText, id, text.length)
    this.texts.push(text)
    if (this.isEmpty) this.first()
  }

  createComment(id: NodeId): void {
    this.numbers.push(OP.createComment, id)
    if (this.isEmpty) this.first()
  }

  insert(child: NodeId, parent: NodeId, before: NodeId = 0): void {
    this.numbers.push(OP.insert, child, parent, before)
    if (this.isEmpty) this.first()
  }

  /** Takes a subtree out of the document and keeps it for a later `insert`. */
  detach(id: NodeId): void {
    this.numbers.push(OP.detach, id)
    if (this.isEmpty) this.first()
  }

  /** Destroys a subtree. The ids of all its nodes become free. */
  remove(id: NodeId): void {
    this.numbers.push(OP.remove, id)
    if (this.isEmpty) this.first()
  }

  setText(id: NodeId, text: string): void {
    this.numbers.push(OP.setText, id, text.length)
    this.texts.push(text)
    if (this.isEmpty) this.first()
  }

  /** `class`, `style`, `id`, `data-*`, `aria-*` and every other attribute. */
  setAttribute(id: NodeId, name: string, value: string | null): void {
    const { strings } = this
    if (this.isFull) this.restart()
    const index = strings.get(name) ?? this.define(name)
    if (value === null) {
      this.numbers.push(OP.removeAttribute, id, index)
    } else if (isShared(name, value)) {
      const shared = strings.get(value) ?? this.define(value)
      this.numbers.push(OP.setAttribute, id, index, shared)
    } else {
      this.numbers.push(OP.setLongAttribute, id, index, value.length)
      this.texts.push(value)
    }
    if (this.isEmpty) this.first()
  }

  /**
   * `createElement`, `setAttribute` for each name and value in `attributes`, and `insert`. The engine gets the same
   * operations, but the usual element, which has a class or nothing, costs one `push` instead of three.
   * Without a `parent` (0) the element stays detached.
   */
  addElement(id: NodeId, tag: string, attributes: readonly string[], parent: NodeId, before: NodeId = 0): void {
    const { length } = attributes
    const name = attributes[0]
    const value = attributes[1]
    if (length === 2 && (name === 'class' || isShared(name!, value!))) {
      const { strings } = this
      if (this.isFull) this.restart()
      const kind = strings.get(tag) ?? this.define(tag)
      let index = this.classIndex
      if (name !== 'class') index = strings.get(name!) ?? this.define(name!)
      else if (index < 0) index = this.classIndex = strings.get(name) ?? this.define(name)
      const shared = strings.get(value!) ?? this.define(value!)
      this.numbers.push(OP.createElement, id, kind, OP.setAttribute, id, index, shared, OP.insert, id, parent, before)
    } else if (length === 0 && parent) {
      if (this.isFull) this.restart()
      const kind = this.strings.get(tag) ?? this.define(tag)
      this.numbers.push(OP.createElement, id, kind, OP.insert, id, parent, before)
    } else {
      this.createElement(id, tag)
      for (let at = 0; at < length; at += 2) this.setAttribute(id, attributes[at]!, attributes[at + 1]!)
      if (parent) this.insert(id, parent, before)
    }
    if (this.isEmpty) this.first()
  }

  /** `createText` and `insert` in one `push`. */
  addText(id: NodeId, text: string, parent: NodeId, before: NodeId = 0): void {
    this.numbers.push(OP.createText, id, text.length, OP.insert, id, parent, before)
    this.texts.push(text)
    if (this.isEmpty) this.first()
  }

  setRoot(id: NodeId): void {
    this.numbers.push(OP.setRoot, id)
    if (this.isEmpty) this.first()
  }

  /** Sets or clears `STATE_BITS`, for states that only script knows. */
  setState(id: NodeId, bits: number, on: boolean): void {
    this.numbers.push(OP.setState, id, bits, on ? 1 : 0)
    if (this.isEmpty) this.first()
  }

  /** Intrinsic size of a replaced element: a picture, a video or a hosted Godot control. */
  setNaturalSize(id: NodeId, width: number, height: number): void {
    this.numbers.push(OP.naturalSize, id, bitsOf(width), bitsOf(height))
    if (this.isEmpty) this.first()
  }

  /**
   * Shows a text, the `alt`, in place of a picture that failed to load. `null`
   * or an empty text makes the element a picture again.
   */
  setFallbackText(id: NodeId, text: string | null): void {
    const shown = text ?? ''
    this.numbers.push(OP.fallbackText, id, shown.length)
    this.texts.push(shown)
    if (this.isEmpty) this.first()
  }

  /**
   * Asks for an `intersection` event when the element comes into view or leaves it. `key` names this pair of target and observer, and
   * replaces an older one with the same name. Without a `root` (0) it is the viewport. `level` is the last one that the caller knows, and
   * -1 stands for none: then the first event comes in the next frame in any case. When the element is removed, the caller hears that it
   * is out, and the engine forgets the key.
   */
  watch(key: number, id: NodeId, root: NodeId, level: number, margins: readonly RootMargin[], thresholds: readonly number[]): void {
    this.numbers.push(OP.watch, key, id, root, level)
    for (const { value, percent } of margins) this.numbers.push(bitsOf(percent ? 0 : value))
    for (const { value, percent } of margins) this.numbers.push(bitsOf(percent ? value / 100 : 0))
    this.numbers.push(thresholds.length, ...thresholds.map(bitsOf))
    if (this.isEmpty) this.first()
  }
  unwatch(key: number): void {
    this.numbers.push(OP.unwatch, key)
    if (this.isEmpty) this.first()
  }

  /** Returns the batch and starts an empty one. */
  take(): TakenBatch {
    // In QuickJS `new Uint32Array(array)` goes through an iterator, which takes five times as long as `set`.
    const words = new Uint32Array(this.numbers.length)
    words.set(this.numbers)
    const numbers = new Uint8Array(words.buffer)
    const texts = safeText(this.texts.join(''))
    this.numbers = []
    this.texts = []
    this.isEmpty = true
    return { numbers, texts }
  }
}

/** Godot drops NUL, half surrogates and a BOM at the start, which would move every text after them. The length stays the same. */
function safeText(text: string): string {
  let out = text.isWellFormed() ? text : text.toWellFormed()
  if (out.includes('\0')) out = out.replaceAll('\0', '\ufffd')
  return out.startsWith('\ufeff') ? `\u200b${out.slice(1)}` : out
}
