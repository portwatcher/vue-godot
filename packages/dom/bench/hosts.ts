import type { ElementHost, EventAnswer, HostEvent, Rect, TextControlState } from '@vue-godot/css'
import { ChangeBatch } from '@vue-godot/css'
import { ClassDB, type Control, FileAccess, PackedByteArray, type Rect2, Vector2 } from 'godot'

/** No encoding at all: shows what the encoder of `ChangeBatch` costs. */
class SilentBatch extends ChangeBatch {
  override createElement(): void {}
  override createText(): void {}
  override createComment(): void {}
  override insert(): void {}
  override detach(): void {}
  override remove(): void {}
  override setText(): void {}
  override setAttribute(): void {}
  override setRoot(): void {}
  override setState(): void {}
}

/**
 * Prototype of a request to the engine: a string that comes back often (tags,
 * attribute names, class lists) is sent once and then named by a number.
 */
class InternedBatch extends ChangeBatch {
  private readonly table = new Map<string, number>()

  private intern(text: string): number {
    let index = this.table.get(text)
    if (index === undefined) {
      index = this.table.size
      this.table.set(text, index)
      super.createText(index, text)
    }
    return index
  }
  // `insert` has the size of the operation that the engine would get: one code and three numbers.
  override createElement(id: number, tag: string): void {
    super.setState(id, this.intern(tag), true)
  }
  override setAttribute(id: number, name: string, value: string | null): void {
    if (value === null || (name !== 'class' && value.length > 32)) super.setAttribute(id, name, value)
    else super.insert(id, this.intern(name), this.intern(value))
  }
}
const BATCHES = { plain: ChangeBatch, silent: SilentBatch, interned: InternedBatch }
export type BatchKind = keyof typeof BATCHES

/** Encodes every batch and throws it away: the cost of JavaScript alone. */
export class NullHost implements ElementHost {
  readonly batch: ChangeBatch
  readonly focused = 0
  onEvent: ((event: HostEvent) => EventAnswer) | null = null
  operations = 0
  bytes = 0

  constructor(kind: BatchKind = 'plain') {
    this.batch = new BATCHES[kind]()
  }

  flush(): void {
    if (!this.batch.count) return
    this.operations += this.batch.count
    this.send(this.batch.take())
  }
  protected send(data: Uint8Array): void {
    this.bytes += data.length
  }
  loadTable(): void {}
  addFont(): void {}
  setEnvironment(): void {}
  getRect(_id: number): Rect | null {
    return null
  }
  getLineRects(): [] {
    return []
  }
  getMetrics() {
    const box = { x: 0, y: 0, width: 0, height: 0 }
    return { offsetParent: 0, offset: box, client: box, scrollLeft: 0, scrollTop: 0, scrollWidth: 0, scrollHeight: 0 }
  }
  getComputedValue(): string {
    return ''
  }
  hitTest(): number {
    return 0
  }
  scrollTo(): void {}
  scrollIntoView(): void {}
  listen(): void {}
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  focus(): boolean {
    return false
  }
  blur(): void {}
  showTopLayer(): void {}
  hideTopLayer(): void {}
  setTexture(): void {}
  setControl(): void {}
  getTextState(): TextControlState {
    return { value: '', selectionStart: 0, selectionEnd: 0 }
  }
  setTextState(): void {}
  dispose(): void {}
}

/** The methods of `CssSurface` that the engine prototype has. */
export interface Surface extends Control {
  add_font(family: string, data: PackedByteArray): void
  load_table(table: PackedByteArray, userAgent: boolean): boolean
  set_environment(viewport: Vector2, dark: boolean, reducedMotion: boolean, hover: boolean): void
  apply(batch: PackedByteArray): number
  update_layout(): void
  paint(): void
  get_element_rect(id: number): Rect2
}

export interface SurfaceJob {
  viewport: [number, number]
  font: { family: string; file: string }
  ua: string
  table: string
}

export function createSurface(parent: Control, job: SurfaceJob): Surface {
  const surface = ClassDB.instantiate('CssSurface') as unknown as Surface
  const size = new Vector2(...job.viewport)
  surface.size = size
  surface.add_font(job.font.family, FileAccess.get_file_as_bytes(job.font.file))
  parent.add_child(surface)
  surface.load_table(FileAccess.get_file_as_bytes(job.ua), true)
  surface.load_table(FileAccess.get_file_as_bytes(job.table), false)
  surface.set_environment(size, false, false, false)
  return surface
}

export class SurfaceHost extends NullHost {
  constructor(readonly surface: Surface) {
    super()
  }
  protected override send(data: Uint8Array): void {
    super.send(data)
    if (this.surface.apply(PackedByteArray.fromTypedArray(data)) < 0) throw new Error('The engine refused a batch')
  }
  override getRect(id: number): Rect | null {
    this.flush()
    this.surface.update_layout()
    // The prototype of the engine fills in the boxes when it paints.
    this.surface.paint()
    const { position, size } = this.surface.get_element_rect(id)
    return size.x < 0 ? null : { x: position.x, y: position.y, width: size.x, height: size.y }
  }
}
