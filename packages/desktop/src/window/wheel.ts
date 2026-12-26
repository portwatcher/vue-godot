// Wheel, two-finger scrolling and pinch on a desktop window, delivered as
// DesktopWheelEvent (window/wheel-model.ts) and only inside `contains` (for
// example a hit region's polygon). Outside the click region macOS sends the
// event to the window below, as it does with clicks, because the window
// ignores the mouse there.
//
// With the add-on (feature `wheel-phases`, macOS) the events come from the
// add-on with their system phase and momentum phase; otherwise from Godot's
// InputEventMouseButton (wheel), InputEventPanGesture (trackpad) and
// InputEventMagnifyGesture (pinch), with phases inferred from timing.
import { DisplayServer, InputEventMagnifyGesture, InputEventMouseButton, InputEventPanGesture } from 'godot'
import { nativeDesktop, readWheelInfo } from '../native/bridge.js'
import { scheduler } from '../utils/scheduler.js'
import { connectSignal } from '../utils/signals.js'
import type { DesktopWindow } from './controller.js'
import type { Point } from './geometry.js'
import { createWheelGestures } from './wheel-model.js'
import type { DesktopWheelEvent, SystemPhase, WheelModifiers, WheelSample } from './wheel-model.js'

export interface WindowWheelOptions {
  /** Deliver only events whose position passes this test (window pixels). */
  contains?: (position: Point) => boolean
  /** A gesture without system phases ends after this many ms without events. Default 150. */
  endAfterMs?: number
  /** Drop the events after the fingers left the trackpad (needs the add-on). Default false. */
  ignoreMomentum?: boolean
}

/** A gesture with system phases ends by its own event; this only closes a lost one. */
const SYSTEM_GESTURE_TIMEOUT_MS = 1000

const MOUSE_BUTTON_WHEEL_UP = 4
const MOUSE_BUTTON_WHEEL_DOWN = 5
const MOUSE_BUTTON_WHEEL_LEFT = 6
const MOUSE_BUTTON_WHEEL_RIGHT = 7

// Listeners per native window: the add-on reports a window while at least one
// listener wants it (two listeners on one window must not stop each other).
const nativeWheelUsers = new Map<number, number>()

function retainNativeWheel(handle: number): boolean {
  const count = nativeWheelUsers.get(handle) ?? 0
  if (count === 0 && !nativeDesktop.setWindowWheelEvents(handle, true)) return false
  nativeWheelUsers.set(handle, count + 1)
  return true
}

function releaseNativeWheel(handle: number): void {
  const count = nativeWheelUsers.get(handle) ?? 0
  if (count <= 1) {
    nativeWheelUsers.delete(handle)
    if (count === 1) nativeDesktop.setWindowWheelEvents(handle, false)
  } else {
    nativeWheelUsers.set(handle, count - 1)
  }
}

const SYSTEM_PHASES = new Set<SystemPhase>(['none', 'began', 'changed', 'ended', 'cancelled', 'may-begin', 'stationary'])

function systemPhase(value: string): SystemPhase {
  return SYSTEM_PHASES.has(value as SystemPhase) ? (value as SystemPhase) : 'none'
}

interface GodotModifierEvent {
  shift_pressed?: boolean
  ctrl_pressed?: boolean
  alt_pressed?: boolean
  meta_pressed?: boolean
}

function godotModifiers(event: GodotModifierEvent): WheelModifiers {
  return {
    shift: event.shift_pressed === true,
    ctrl: event.ctrl_pressed === true,
    alt: event.alt_pressed === true,
    meta: event.meta_pressed === true,
  }
}

function pointOf(value: { x: unknown; y: unknown }): Point {
  return { x: Number(value.x), y: Number(value.y) }
}

/** Godot's input event as a sample; null for anything else (and wheel releases). */
export function sampleFromGodotEvent(event: unknown): WheelSample | null {
  const common = { phase: 'none' as const, momentumPhase: 'none' as const, inverted: null }
  if (InputEventMouseButton.is_instance(event)) {
    const button = Number(event.button_index)
    if (!event.pressed || button < MOUSE_BUTTON_WHEEL_UP || button > MOUSE_BUTTON_WHEEL_RIGHT) return null
    const factor = Number(event.factor) || 1
    const delta = {
      x: button === MOUSE_BUTTON_WHEEL_LEFT ? factor : button === MOUSE_BUTTON_WHEEL_RIGHT ? -factor : 0,
      y: button === MOUSE_BUTTON_WHEEL_UP ? factor : button === MOUSE_BUTTON_WHEEL_DOWN ? -factor : 0,
    }
    return { source: 'wheel', delta, position: pointOf(event.position), modifiers: godotModifiers(event), ...common }
  }
  if (InputEventPanGesture.is_instance(event)) {
    // Godot's delta is minus the scrolling delta.
    const delta = { x: -Number(event.delta.x), y: -Number(event.delta.y) }
    return { source: 'trackpad', delta, position: pointOf(event.position), modifiers: godotModifiers(event), ...common }
  }
  if (InputEventMagnifyGesture.is_instance(event)) {
    const delta = { x: 0, y: Number(event.factor) - 1 }
    return { source: 'pinch', delta, position: pointOf(event.position), modifiers: godotModifiers(event), ...common }
  }
  return null
}

/** Godot 4.8 delivers every gesture of a trackpad twice, as the same object (`Input::_parse_input_event_impl`). */
function createRepeatFilter(): (event: unknown) => boolean {
  let last: unknown = null
  return (event) => {
    if (!InputEventPanGesture.is_instance(event) && !InputEventMagnifyGesture.is_instance(event)) return false
    const id = event.get_instance_id()
    const repeated = id === last
    last = repeated ? null : id
    return repeated
  }
}

/**
 * The add-on's window_wheel Dictionary as a sample. The add-on reports the
 * position in points; Godot's macOS events use points × its largest screen
 * scale, which Godot fixes at start (1 with HiDPI off), so this side scales.
 */
export function sampleFromNative(value: unknown, scale = Number(DisplayServer.screen_get_max_scale()) || 1): WheelSample {
  const info = readWheelInfo(value)
  const modifiers = { shift: info.shift, ctrl: info.ctrl, alt: info.alt, meta: info.meta }
  const position = { x: info.x * scale, y: info.y * scale }
  if (info.kind === 'magnify') {
    return {
      source: 'pinch',
      delta: { x: 0, y: info.magnification },
      phase: systemPhase(info.phase),
      momentumPhase: 'none',
      position,
      inverted: null,
      modifiers,
    }
  }
  const phased = info.phase !== 'none' || info.momentum !== 'none'
  return {
    // A device with phases is a trackpad or a Magic Mouse; its deltas are points.
    source: phased || info.precise ? 'trackpad' : 'wheel',
    delta: { x: info.dx, y: info.dy },
    phase: systemPhase(info.phase),
    momentumPhase: systemPhase(info.momentum),
    position,
    inverted: info.inverted,
    modifiers,
  }
}

/**
 * Deliver the window's wheel, scrolling and pinch events as DesktopWheelEvent.
 * Returns a function that stops it.
 */
export function onWindowWheel(
  win: DesktopWindow,
  handler: (event: DesktopWheelEvent) => void,
  options: WindowWheelOptions = {},
): () => void {
  const gestures = createWheelGestures({ ignoreMomentum: options.ignoreMomentum })
  const endAfterMs = Math.max(0, options.endAfterMs ?? 150)
  const cleanups: Array<() => void> = []
  let cancelQuiet: () => void = () => undefined
  let nativeHandle = 0
  let stopped = false

  const deliver = (event: DesktopWheelEvent | null) => {
    if (event && !stopped) handler(event)
  }
  const armQuiet = () => {
    cancelQuiet()
    cancelQuiet = () => undefined
    if (!gestures.open) return
    cancelQuiet = scheduler().after(gestures.systemEnd ? SYSTEM_GESTURE_TIMEOUT_MS : endAfterMs, () => {
      deliver(gestures.quiet())
    })
  }
  const take = (sample: WheelSample) => {
    if (options.contains && !options.contains(sample.position)) {
      deliver(gestures.leave())
      armQuiet()
      return
    }
    for (const event of gestures.feed(sample)) deliver(event)
    armQuiet()
  }

  const native = nativeDesktop.hasFeature('wheel-phases')
  const register = (handle: number) => {
    if (!native || stopped || handle === 0 || handle === nativeHandle) return
    if (nativeHandle !== 0) releaseNativeWheel(nativeHandle) // the old native window is gone
    nativeHandle = retainNativeWheel(handle) ? handle : 0
  }
  if (native) {
    register(win.handle)
    cleanups.push(win.onNativeWindow(register))
    cleanups.push(
      nativeDesktop.connect('window_wheel', (handle: number, value: unknown) => {
        if (Number(handle) !== 0 && Number(handle) === nativeHandle && Number(handle) === win.handle) take(sampleFromNative(value))
      }),
    )
  }
  const isRepeated = createRepeatFilter()
  cleanups.push(
    connectSignal(win.node.window_input, (event: unknown) => {
      if (isRepeated(event)) return
      // The add-on reports this window's events itself.
      if (nativeHandle !== 0 && nativeHandle === win.handle) return
      const sample = sampleFromGodotEvent(event)
      if (sample) take(sample)
    }),
  )

  return () => {
    if (stopped) return
    stopped = true
    cancelQuiet()
    for (const cleanup of cleanups.splice(0)) cleanup()
    if (nativeHandle !== 0) releaseNativeWheel(nativeHandle)
    nativeHandle = 0
  }
}
