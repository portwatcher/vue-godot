// Mouse wheel, two-finger scrolling and pinch as one event with a stable
// meaning. Pure: no Godot import, so every rule is unit-tested without an
// engine (window/wheel.ts feeds it from Godot's events or the add-on).
//
// What arrives on macOS (Godot 4.8, display_server_macos / godot_content_view):
// - a mouse wheel without precise deltas: InputEventMouseButton WHEEL_UP /
//   WHEEL_DOWN / WHEEL_LEFT / WHEEL_RIGHT with `factor` in lines (a wheel with
//   precise deltas but no phase: pixels / 32);
// - a trackpad (or Magic Mouse) scroll, momentum included: InputEventPanGesture
//   with `delta` = minus the scrolling delta in points, no phase and no
//   momentum flag (Godot drops momentum only after a key press);
// - a pinch: InputEventMagnifyGesture with `factor` = 1 + magnification.
// The add-on (feature `wheel-phases`) reports the same NSEvents with their
// phase, momentum phase and natural-scrolling flag.
import type { Point } from './geometry.js'

export type WheelSource = 'wheel' | 'trackpad' | 'pinch'
export type WheelPhase = 'start' | 'change' | 'end'

export interface WheelModifiers {
  shift: boolean
  ctrl: boolean
  alt: boolean
  meta: boolean
}

export interface DesktopWheelEvent {
  /**
   * Normalized amount, positive for scrolling up and for a pinch that opens:
   * 1 step = one line of a mouse wheel (one notch when turned slowly),
   * 32 points of two-finger scrolling, or a pinch by 10 %. With natural
   * scrolling (`inverted`), macOS reverses the scroll direction itself.
   */
  steps: number
  source: WheelSource
  /**
   * `start` and `change` carry steps; `end` closes a gesture (steps 0 when the
   * system reported no end: then it comes after `endAfterMs` without events).
   */
  phase: WheelPhase
  /** Events after the fingers left the trackpad (inertia); always false without the add-on. */
  momentum: boolean
  /** Pointer in window pixels. */
  position: Point
  /** Raw delta: lines (wheel), points (trackpad), magnification in `y` (pinch). */
  delta: Point
  /** Natural scrolling is on (add-on); null when unknown. */
  inverted: boolean | null
  modifiers: WheelModifiers
}

/** System phase of an event, as the add-on reports it ("none" from Godot). */
export type SystemPhase = 'none' | 'began' | 'changed' | 'ended' | 'cancelled' | 'may-begin' | 'stationary'

export interface WheelSample {
  source: WheelSource
  /** Lines (wheel), points (trackpad, positive = scroll up), magnification (pinch). */
  delta: Point
  phase: SystemPhase
  momentumPhase: SystemPhase
  position: Point
  inverted: boolean | null
  modifiers: WheelModifiers
}

/** Points of two-finger scrolling per step (Godot converts 32 px to one line too). */
export const TRACKPAD_POINTS_PER_STEP = 32
/** A pinch by this factor is one step. */
export const PINCH_FACTOR_PER_STEP = 1.1

export function sampleSteps(sample: Pick<WheelSample, 'source' | 'delta'>): number {
  switch (sample.source) {
    case 'wheel':
      return sample.delta.y
    case 'trackpad':
      return sample.delta.y / TRACKPAD_POINTS_PER_STEP
    case 'pinch': {
      const factor = 1 + sample.delta.y
      return factor > 0 ? Math.log(factor) / Math.log(PINCH_FACTOR_PER_STEP) : 0
    }
  }
}

export interface WheelGestureOptions {
  /** Drop the events after the fingers left the trackpad. Default false. */
  ignoreMomentum?: boolean
}

export interface WheelGestures {
  /** One system event in; the events to deliver out (in order). */
  feed(sample: WheelSample): DesktopWheelEvent[]
  /** No event for a while: end a gesture that the system gives no end for. */
  quiet(): DesktopWheelEvent | null
  /** The pointer left the area: end the open gesture. */
  leave(): DesktopWheelEvent | null
  /** A gesture is open (start delivered, no end yet). */
  readonly open: boolean
  /** The open gesture has system phases: its end comes as an event, quiet() is only a safety net. */
  readonly systemEnd: boolean
}

interface OpenGesture {
  source: WheelSource
  momentum: boolean
  /** The system reports this gesture's end (phase or momentum phase). */
  systemEnd: boolean
  last: WheelSample
}

export function createWheelGestures(options: WheelGestureOptions = {}): WheelGestures {
  let open: OpenGesture | null = null

  const event = (sample: WheelSample, phase: WheelPhase, momentum: boolean, steps: number): DesktopWheelEvent => ({
    steps,
    source: sample.source,
    phase,
    momentum,
    position: { ...sample.position },
    delta: { ...sample.delta },
    inverted: sample.inverted,
    modifiers: { ...sample.modifiers },
  })

  const close = (): DesktopWheelEvent | null => {
    if (!open) return null
    const ended = event(open.last, 'end', open.momentum, 0)
    ended.delta = { x: 0, y: 0 }
    open = null
    return ended
  }

  return {
    get open() {
      return open !== null
    },
    get systemEnd() {
      return open?.systemEnd ?? false
    },
    feed(sample) {
      const out: DesktopWheelEvent[] = []
      const momentum = sample.momentumPhase !== 'none'
      const phase = momentum ? sample.momentumPhase : sample.phase
      if (phase === 'may-begin' || phase === 'stationary') return out
      if (momentum && options.ignoreMomentum) return out
      const steps = sampleSteps(sample)
      const systemEnd = phase !== 'none'
      const sameGesture = open !== null && open.source === sample.source && open.momentum === momentum && phase !== 'began'
      if (!sameGesture) {
        const ended = close()
        if (ended) out.push(ended)
      }
      if (phase === 'ended' || phase === 'cancelled') {
        if (open) {
          // The last event of the gesture carries its own (often zero) delta.
          const ended = event(sample, 'end', momentum, steps)
          open = null
          out.push(ended)
        }
        return out
      }
      if (open) {
        open.last = sample
        out.push(event(sample, 'change', momentum, steps))
      } else {
        open = { source: sample.source, momentum, systemEnd, last: sample }
        out.push(event(sample, 'start', momentum, steps))
      }
      return out
    },
    quiet() {
      // A gesture with system phases ends with its own event; a lost end
      // (the pointer left, a window change) is closed here too.
      return close()
    },
    leave() {
      return close()
    },
  }
}
