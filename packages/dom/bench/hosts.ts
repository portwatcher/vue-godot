import type { BoxMetrics, ElementHost, EventAnswer, HostEvent, HostEventType, Rect, ScrollIntoViewOptions, ScrollTarget, TextControlState, TopLayerKind } from '@vue-godot/css'
import { ChangeBatch } from '@vue-godot/css'
import { Callable, ClassDB, type Control, FileAccess, PackedByteArray, type PackedFloat32Array, type Rect2, Vector2 } from 'godot'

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
  get focused(): number {
    return 0
  }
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
  getMetrics(_id: number): BoxMetrics {
    const box = { x: 0, y: 0, width: 0, height: 0 }
    return { offsetParent: 0, offset: box, client: box, scrollLeft: 0, scrollTop: 0, scrollWidth: 0, scrollHeight: 0 }
  }
  getComputedValue(): string {
    return ''
  }
  hitTest(_x: number, _y: number): number {
    return 0
  }
  scrollTo(_id: number, _target: ScrollTarget): void {}
  scrollIntoView(_id: number, _options?: ScrollIntoViewOptions): void {}
  listen(_id: number, _type: HostEventType, _on: boolean): void {}
  setPointerCapture(_id: number, _pointerId: number): void {}
  releasePointerCapture(_id: number, _pointerId: number): void {}
  focus(_id: number, _options?: { preventScroll?: boolean; focusVisible?: boolean }): boolean {
    return false
  }
  blur(): void {}
  showTopLayer(_id: number, _kind: TopLayerKind): void {}
  hideTopLayer(_id: number): void {}
  setTexture(): void {}
  setControl(): void {}
  getTextState(_id: number): TextControlState {
    return { value: '', selectionStart: 0, selectionEnd: 0 }
  }
  setTextState(_id: number, _state: Partial<TextControlState>): void {}
  dispose(): void {}
}

/** The methods of `CssSurface` that the bench uses. */
export interface Surface extends Control {
  add_font(family: string, data: PackedByteArray): void
  load_table(table: PackedByteArray, userAgent: boolean): boolean
  set_environment(viewport: Vector2, dark: boolean, reducedMotion: boolean, hover: boolean): void
  apply(batch: PackedByteArray): number
  update_layout(): void
  paint(): void
  get_element_rect(id: number): Rect2
  set_event_listener(listener: Callable): void
  listen(id: number, type: string, on: boolean): void
  set_pointer_capture(id: number, pointer: number, on: boolean): void
  focus_element(id: number, focusVisible: number, preventScroll: boolean): boolean
  blur_element(): void
  get_focused_element(): number
  hit_test(at: Vector2): number
  scroll_element_to(id: number, to: Vector2, behavior: number): void
  scroll_element_into_view(id: number, block: number, inline: number, smooth: boolean): void
  get_metrics(id: number): PackedFloat32Array
  show_top_layer(id: number, kind: number): void
  hide_top_layer(id: number): void
  get_text_state(id: number): { size(): number; get(index: number): unknown }
  set_text_value(id: number, value: string): void
  set_text_selection(id: number, start: number, end: number): void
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

const ALIGN = ['start', 'center', 'end', 'nearest'] as const
const KINDS = ['modal', 'auto', 'manual'] as const

/** `ElementHost` over the native surface. Every call applies the pending batch first. */
export class SurfaceHost extends NullHost {
  constructor(private readonly native: Surface) {
    super()
    native.set_event_listener(new Callable((json: string): boolean => this.onEvent?.(JSON.parse(json) as HostEvent).prevented ?? false))
  }
  get surface(): Surface {
    this.flush()
    return this.native
  }
  protected override send(data: Uint8Array): void {
    super.send(data)
    if (this.native.apply(PackedByteArray.fromTypedArray(data)) < 0) throw new Error('The engine refused a batch')
  }
  override getRect(id: number): Rect | null {
    this.surface.update_layout()
    const { position, size } = this.native.get_element_rect(id)
    return size.x < 0 ? null : { x: position.x, y: position.y, width: size.x, height: size.y }
  }
  override getMetrics(id: number): BoxMetrics {
    const m = this.surface.get_metrics(id)
    const rect = (at: number): Rect => ({ x: m.get(at), y: m.get(at + 1), width: m.get(at + 2), height: m.get(at + 3) })
    return { offsetParent: m.get(0), offset: rect(1), client: rect(5), scrollLeft: m.get(9), scrollTop: m.get(10), scrollWidth: m.get(11), scrollHeight: m.get(12) }
  }
  override hitTest(x: number, y: number): number {
    return this.surface.hit_test(new Vector2(x, y))
  }
  override scrollTo(id: number, { left = NaN, top = NaN, behavior }: ScrollTarget): void {
    this.surface.scroll_element_to(id, new Vector2(left, top), behavior === 'smooth' ? 2 : behavior === 'instant' ? 1 : 0)
  }
  override scrollIntoView(id: number, { block = 'start', inline = 'nearest', behavior }: ScrollIntoViewOptions = {}): void {
    this.surface.scroll_element_into_view(id, ALIGN.indexOf(block), ALIGN.indexOf(inline), behavior === 'smooth')
  }
  override listen(id: number, type: HostEventType, on: boolean): void {
    this.surface.listen(id, type, on)
  }
  override setPointerCapture(id: number, pointerId: number): void {
    this.surface.set_pointer_capture(id, pointerId, true)
  }
  override releasePointerCapture(id: number, pointerId: number): void {
    this.surface.set_pointer_capture(id, pointerId, false)
  }
  override get focused(): number {
    return this.surface.get_focused_element()
  }
  override focus(id: number, { preventScroll = false, focusVisible }: { preventScroll?: boolean; focusVisible?: boolean } = {}): boolean {
    return this.surface.focus_element(id, focusVisible === undefined ? -1 : Number(focusVisible), preventScroll)
  }
  override blur(): void {
    this.surface.blur_element()
  }
  override showTopLayer(id: number, kind: TopLayerKind): void {
    this.surface.show_top_layer(id, KINDS.indexOf(kind))
  }
  override hideTopLayer(id: number): void {
    this.surface.hide_top_layer(id)
  }
  override getTextState(id: number): TextControlState {
    const state = this.surface.get_text_state(id)
    if (!state.size()) return super.getTextState(id)
    return { value: String(state.get(0)), selectionStart: Number(state.get(1)), selectionEnd: Number(state.get(2)) }
  }
  override setTextState(id: number, { value, selectionStart, selectionEnd }: Partial<TextControlState>): void {
    if (value !== undefined) this.surface.set_text_value(id, value)
    if (selectionStart === undefined && selectionEnd === undefined) return
    const now = this.getTextState(id)
    this.surface.set_text_selection(id, selectionStart ?? now.selectionStart, selectionEnd ?? now.selectionEnd)
  }
}
