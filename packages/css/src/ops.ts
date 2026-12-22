/** Opcodes of the change batch. Keep in step with `native/core/src/ffi.rs`. */
const OP = {
  createElement: 1,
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
} as const

/** Public id of a node. The renderer allocates them; 0 means "no node". */
export type NodeId = number

/**
 * Collects tree changes in one buffer. The renderer sends it to the engine
 * once for each flush, so a Vue update costs one native call.
 */
export class ChangeBatch {
  private bytes = new Uint8Array(4096)
  private view = new DataView(this.bytes.buffer)
  private length = 0
  count = 0

  private begin(op: number, id: NodeId, extra: number): void {
    const needed = this.length + 5 + extra
    if (needed > this.bytes.length) {
      const next = new Uint8Array(Math.max(needed, this.bytes.length * 2))
      next.set(this.bytes.subarray(0, this.length))
      this.bytes = next
      this.view = new DataView(next.buffer)
    }
    this.bytes[this.length++] = op
    this.u32(id)
    this.count++
  }

  private u32(value: number): void {
    this.view.setUint32(this.length, value, true)
    this.length += 4
  }

  private f32(value: number): void {
    this.view.setFloat32(this.length, value, true)
    this.length += 4
  }

  private text(value: string): void {
    const start = this.length + 4
    const { written } = encodeUtf8(value, this.bytes, start)
    this.u32(written)
    this.length = start + written
  }

  createElement(id: NodeId, tag: string): void {
    this.begin(OP.createElement, id, 4 + tag.length * 3)
    this.text(tag)
  }

  createText(id: NodeId, text: string): void {
    this.begin(OP.createText, id, 4 + text.length * 3)
    this.text(text)
  }

  createComment(id: NodeId): void {
    this.begin(OP.createComment, id, 0)
  }

  insert(child: NodeId, parent: NodeId, before: NodeId = 0): void {
    this.begin(OP.insert, child, 8)
    this.u32(parent)
    this.u32(before)
  }

  /** Takes a subtree out of the document and keeps it for a later `insert`. */
  detach(id: NodeId): void {
    this.begin(OP.detach, id, 0)
  }

  /** Destroys a subtree. The ids of all its nodes become free. */
  remove(id: NodeId): void {
    this.begin(OP.remove, id, 0)
  }

  setText(id: NodeId, text: string): void {
    this.begin(OP.setText, id, 4 + text.length * 3)
    this.text(text)
  }

  /** `class`, `style`, `id`, `data-*`, `aria-*` and every other attribute. */
  setAttribute(id: NodeId, name: string, value: string | null): void {
    if (value === null) {
      this.begin(OP.removeAttribute, id, 4 + name.length * 3)
      this.text(name)
      return
    }
    this.begin(OP.setAttribute, id, 8 + (name.length + value.length) * 3)
    this.text(name)
    this.text(value)
  }

  setRoot(id: NodeId): void {
    this.begin(OP.setRoot, id, 0)
  }

  /** Sets or clears `STATE_BITS`, for states that only script knows. */
  setState(id: NodeId, bits: number, on: boolean): void {
    this.begin(OP.setState, id, 8)
    this.u32(bits)
    this.u32(on ? 1 : 0)
  }

  /** Intrinsic size of a replaced element: a picture, a video or a hosted Godot control. */
  setNaturalSize(id: NodeId, width: number, height: number): void {
    this.begin(OP.naturalSize, id, 8)
    this.f32(width)
    this.f32(height)
  }

  /** Returns the batch and starts an empty one. */
  take(): Uint8Array {
    const out = this.bytes.slice(0, this.length)
    this.length = 0
    this.count = 0
    return out
  }
}

/** QuickJS has no `TextEncoder.encodeInto`; ASCII, the usual case, needs neither. */
function encodeUtf8(text: string, into: Uint8Array, at: number): { written: number } {
  let position = at
  for (let index = 0; index < text.length; index++) {
    let code = text.charCodeAt(index)
    if (code < 0x80) {
      into[position++] = code
      continue
    }
    if (code >= 0xd800 && code <= 0xdfff) {
      const low = text.charCodeAt(index + 1)
      if (code < 0xdc00 && low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00)
        index++
      } else {
        code = 0xfffd
      }
    }
    if (code < 0x800) {
      into[position++] = 0xc0 | (code >> 6)
    } else {
      if (code < 0x10000) {
        into[position++] = 0xe0 | (code >> 12)
      } else {
        into[position++] = 0xf0 | (code >> 18)
        into[position++] = 0x80 | ((code >> 12) & 63)
      }
      into[position++] = 0x80 | ((code >> 6) & 63)
    }
    into[position++] = 0x80 | (code & 63)
  }
  return { written: position - at }
}
