import type { BoxMetrics, ElementHost, EventAnswer, HostEvent, HostEventType, Rect, ScrollIntoViewOptions, ScrollTarget, TextControlState, TopLayerKind } from '@vue-godot/css'
import { ChangeBatch } from '@vue-godot/css'
import type { SurfaceHost } from '@vue-godot/css/host'
import { type Control, FileAccess } from 'godot'

/** Encodes every batch and throws it away: the cost of JavaScript alone. */
export class NullHost implements ElementHost {
  readonly batch = new ChangeBatch()
  get focused(): number {
    return 0
  }
  onEvent: ((event: HostEvent) => EventAnswer) | null = null
  onWindowBlur: (() => void) | null = null
  onWindowFocus: (() => void) | null = null
  readonly isWindowFocused = true
  bytes = 0

  flush(): void {
    if (!this.batch.count) return
    const { numbers, texts } = this.batch.take()
    this.bytes += numbers.length + texts.length
  }
  loadTable(): void {}
  addFont(): void {}
  setEnvironment(): void {}
  getRect(_id: number): Rect | null {
    return null
  }
  getRects(ids: readonly number[]): Float32Array {
    return new Float32Array(ids.length * 4).fill(-1)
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
  queueTask(): void {}
  setPointerCapture(_id: number, _pointerId: number): void {}
  releasePointerCapture(_id: number, _pointerId: number): void {}
  setKeyboardInput(_on: boolean): void {}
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
  editText(): void {}
  dispose(): void {}
}

export interface SurfaceJob {
  viewport: [number, number]
  font: { family: string; file: string }
  ua: string
  table: string
}

const bytes = (file: string): Uint8Array => new Uint8Array(FileAccess.get_file_as_bytes(file).to_array_buffer())

export function createHost<T extends SurfaceHost>(host: T, parent: Control, job: SurfaceJob): T {
  host.addFont(job.font.family, bytes(job.font.file))
  parent.add_child(host.control)
  host.loadTable(bytes(job.ua), 'user-agent')
  host.loadTable(bytes(job.table))
  return host
}
