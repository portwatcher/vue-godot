/** The pixels that a finger moves before a press becomes a drag. */
const SLOP = 8

export interface Drag {
  /** The way since the press in pixels. */
  readonly x: number
  readonly y: number
  /** Pixels each millisecond, over the last moves. */
  readonly speedX: number
  readonly speedY: number
}

export interface DragOptions {
  /** Asked once, when the finger has left the place of the press. `false` leaves the gesture to others. */
  start(drag: Drag, event: PointerEvent): boolean
  move(drag: Drag): void
  /** `cancelled` when the system took the finger away. */
  end(drag: Drag, cancelled: boolean): void
}

/** Follows one finger or the main button of a mouse. Returns what stops it. */
export function followDrag(element: HTMLElement, options: DragOptions): () => void {
  let pointer = -1
  let state: 'idle' | 'pressed' | 'dragging' = 'idle'
  let samples: { x: number; y: number; time: number }[] = []

  const drag = (event: PointerEvent): Drag => {
    const now = performance.now()
    if (event.type === 'pointermove') samples.push({ x: event.clientX, y: event.clientY, time: now })
    const first = samples[0]
    const last = samples[samples.length - 1]
    const from = samples.find((sample) => last.time - sample.time <= 100) ?? last
    const time = Math.max(now - last.time > 80 ? Infinity : last.time - from.time, 1)
    return { x: last.x - first.x, y: last.y - first.y, speedX: (last.x - from.x) / time, speedY: (last.y - from.y) / time }
  }
  const down = (event: PointerEvent): void => {
    if (state !== 'idle' || event.button > 0) return
    pointer = event.pointerId
    state = 'pressed'
    samples = [{ x: event.clientX, y: event.clientY, time: performance.now() }]
  }
  const move = (event: PointerEvent): void => {
    if (state === 'idle' || event.pointerId !== pointer) return
    const now = drag(event)
    if (state === 'pressed') {
      if (Math.hypot(now.x, now.y) < SLOP) return
      if (!options.start(now, event)) {
        state = 'idle'
        return
      }
      state = 'dragging'
      element.setPointerCapture?.(pointer)
    }
    options.move(now)
  }
  const up = (event: PointerEvent): void => {
    if (state === 'idle' || event.pointerId !== pointer) return
    const dragging = state === 'dragging'
    state = 'idle'
    if (dragging) options.end(drag(event), event.type === 'pointercancel')
  }
  const listeners = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: up }
  for (const [type, listener] of Object.entries(listeners)) element.addEventListener(type, listener as EventListener)
  return () => {
    for (const [type, listener] of Object.entries(listeners)) element.removeEventListener(type, listener as EventListener)
  }
}
