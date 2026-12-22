/** Little-endian growable byte buffer with an interned string pool. */
export class TableWriter {
  private bytes = new Uint8Array(1 << 16)
  private view = new DataView(this.bytes.buffer)
  private length = 0
  private readonly pool = new Map<string, number>()

  private reserve(extra: number): void {
    if (this.length + extra <= this.bytes.length) return
    let size = this.bytes.length * 2
    while (size < this.length + extra) size *= 2
    const next = new Uint8Array(size)
    next.set(this.bytes.subarray(0, this.length))
    this.bytes = next
    this.view = new DataView(next.buffer)
  }

  u8(value: number): void {
    this.reserve(1)
    this.view.setUint8(this.length, value)
    this.length += 1
  }

  u16(value: number): void {
    this.reserve(2)
    this.view.setUint16(this.length, value, true)
    this.length += 2
  }

  u32(value: number): void {
    this.reserve(4)
    this.view.setUint32(this.length, value, true)
    this.length += 4
  }

  i32(value: number): void {
    this.u32(value >>> 0)
  }

  f32(value: number): void {
    this.reserve(4)
    this.view.setFloat32(this.length, value, true)
    this.length += 4
  }

  raw(data: Uint8Array): void {
    this.reserve(data.length)
    this.bytes.set(data, this.length)
    this.length += data.length
  }

  /** Writes the pool index of a string. */
  str(value: string): void {
    let index = this.pool.get(value)
    if (index === undefined) {
      index = this.pool.size
      this.pool.set(value, index)
    }
    this.u32(index)
  }

  /** `magic, version, string pool, body`. */
  finish(magic: string, version: number): Uint8Array {
    const head = new TableWriter()
    const encoder = new TextEncoder()
    head.raw(encoder.encode(magic))
    head.u32(version)
    head.u32(this.pool.size)
    for (const text of this.pool.keys()) {
      const data = encoder.encode(text)
      head.u32(data.length)
      head.raw(data)
    }
    head.raw(this.bytes.subarray(0, this.length))
    return head.bytes.slice(0, head.length)
  }
}
