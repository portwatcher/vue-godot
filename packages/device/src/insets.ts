// System bars, display cutout and keyboard, in the units of Control nodes.
import { DisplayServer, OS } from 'godot'
import { isInsetsAdapter } from './adapterGuards.js'
import type {
  InsetEdges,
  InsetsAdapter,
  NativeWindowInsets,
  SystemBarsOptions,
} from './adapters.js'
import { deviceCapabilities } from './registry.js'
import { hasDisplayServerFeature } from './utils/displayServer.js'
import { getRootWindow, scheduler } from './utils/scheduler.js'
import { connectSignal } from './utils/signals.js'

export type { InsetEdges, SystemBarsOptions } from './adapters.js'

export interface KeyboardInsets {
  /** The part of the window the keyboard covers in this frame, from the bottom. */
  height: number
  visible: boolean
  animating: boolean
  /** The height at the end of the animation. */
  targetHeight: number
}

export interface WindowInsets {
  statusBar: number
  navigationBar: number
  cutout: InsetEdges
  /** System bars and cutout together, without the keyboard. */
  safeArea: InsetEdges
  keyboard: KeyboardInsets
}

export interface InsetsSubscription {
  disconnect(): void
}

/** A keyboard animation that has not arrived after this time counts as ended. */
const ANIMATION_LIMIT_MS = 1000
/** Godot has no signal for a new density of the screen, and the pixels of the window and the insets can stay the same. */
const DENSITY_CHECK_MS = 1000

const NO_EDGES: Readonly<InsetEdges> = { top: 0, right: 0, bottom: 0, left: 0 }

const handlers = new Set<(insets: WindowInsets) => void>()
let stopWatching: (() => void) | null = null
let lastTarget = 0
let animationEnd = 0

export function getRegisteredInsetsAdapter(): InsetsAdapter | null {
  const adapter = deviceCapabilities.getAdapter('insets')
  return isInsetsAdapter(adapter) ? adapter : null
}

/** In pixels of the window: 0 without an on-screen keyboard, null when Godot gives no height. */
function readGodotKeyboardHeight(): number | null {
  try {
    // Godot prints a warning for each question where there is no such keyboard.
    if (!hasDisplayServerFeature(DisplayServer.Feature.FEATURE_VIRTUAL_KEYBOARD)) return 0
    const height: unknown = DisplayServer.virtual_keyboard_get_height()
    return typeof height === 'number' && Number.isFinite(height) ? Math.max(0, height) : null
  } catch {
    return null
  }
}

function keyboardHeight(): number {
  return readGodotKeyboardHeight() ?? 0
}

/** On iOS Godot looks at the name of the device for the DPI, and prints it each time. */
function screenDensity(): number {
  try {
    const density =
      OS.get_name() === 'iOS' ? DisplayServer.screen_get_scale() : DisplayServer.screen_get_dpi()
    return Number(density) || 0
  } catch {
    return 0
  }
}

/** Godot's safe area in pixels of the window, or null when the display server has none. */
function readGodotSafeArea(): InsetEdges | null {
  try {
    const area = DisplayServer.get_display_safe_area()
    if (!(Number(area.size.x) > 0 && Number(area.size.y) > 0)) return null
    const windowPosition = DisplayServer.window_get_position()
    const windowSize = DisplayServer.window_get_size()
    const screenPosition = DisplayServer.screen_get_position()
    const screenSize = DisplayServer.screen_get_size()
    // macOS counts the area from the corner of its own screen, the other systems from the corner of the desktop.
    const fromScreen = OS.get_name() === 'macOS'
    const ends = (axis: 'x' | 'y'): [start: number, end: number] => {
      const windowStart = Number(windowPosition[axis])
      const screenStart = Number(screenPosition[axis])
      const areaStart = Number(area.position[axis]) + (fromScreen ? screenStart : 0)
      // The part of a desktop window that is outside its screen is not an inset.
      const start = Math.max(windowStart, screenStart)
      const end = Math.min(
        windowStart + Number(windowSize[axis]),
        screenStart + Number(screenSize[axis]),
      )
      return [
        Math.max(0, areaStart - start),
        Math.max(0, end - areaStart - Number(area.size[axis])),
      ]
    }
    const [left, right] = ends('x')
    const [top, bottom] = ends('y')
    return { top, right, bottom, left }
  } catch {
    return null
  }
}

function readGodotInsets(): NativeWindowInsets {
  const keyboard = keyboardHeight()
  return {
    statusBar: 0,
    navigationBar: 0,
    cutout: NO_EDGES,
    safeArea: readGodotSafeArea() ?? NO_EDGES,
    keyboardTarget: keyboard,
    keyboardVisible: keyboard > 0,
  }
}

/** Window pixels to Control units: undoes stretch scale and letterboxing. */
function controlUnits(): (edges: InsetEdges) => InsetEdges {
  const root = getRootWindow()
  if (!root) return (edges) => ({ ...edges })
  const transform = root.get_final_transform()
  const size = root.get_visible_rect().size
  const scaleX = transform.x.x || 1
  const scaleY = transform.y.y || 1
  const marginX = transform.origin.x
  const marginY = transform.origin.y
  const farX = Number(root.size.x) - marginX - size.x * scaleX
  const farY = Number(root.size.y) - marginY - size.y * scaleY
  const convert = (pixels: number, margin: number, scale: number) =>
    Math.max(0, pixels - Math.max(0, margin)) / scale
  return (edges) => ({
    top: convert(edges.top, marginY, scaleY),
    right: convert(edges.right, farX, scaleX),
    bottom: convert(edges.bottom, farY, scaleY),
    left: convert(edges.left, marginX, scaleX),
  })
}

/**
 * The insets now. Without a platform package it is Godot's safe area and
 * keyboard height; statusBar, navigationBar and cutout are then 0.
 */
export function readInsets(): WindowInsets {
  const adapter = getRegisteredInsetsAdapter()
  const native = adapter ? adapter.readInsets() : readGodotInsets()
  const current = adapter ? (native.keyboardNow ?? keyboardHeight()) : native.keyboardTarget
  const now = Date.now()
  if (native.keyboardTarget !== lastTarget) {
    lastTarget = native.keyboardTarget
    animationEnd = now + ANIMATION_LIMIT_MS
  }
  const animating = current !== native.keyboardTarget && now < animationEnd
  // Godot changes its height only while the keyboard is visible or moves. The keyboard of another app that is
  // open when this one starts goes without an animation here, and Godot keeps its height for good.
  const height = animating || native.keyboardTarget > 0 ? current : 0
  const convert = controlUnits()
  const only = (edge: Partial<InsetEdges>) =>
    convert({ ...NO_EDGES, ...edge })
  return {
    statusBar: only({ top: native.statusBar }).top,
    navigationBar: only({ bottom: native.navigationBar }).bottom,
    cutout: convert(native.cutout),
    safeArea: convert(native.safeArea),
    keyboard: {
      height: only({ bottom: height }).bottom,
      visible: native.keyboardVisible,
      animating,
      targetHeight: only({ bottom: animating ? native.keyboardTarget : height })
        .bottom,
    },
  }
}

/**
 * Only the safe area of `readInsets()`. Null when there is no platform package and Godot has no safe area either, as
 * in a headless run, so that an app can take its own values.
 */
export function readSafeArea(): InsetEdges | null {
  const adapter = getRegisteredInsetsAdapter()
  const area = adapter ? adapter.readInsets().safeArea : readGodotSafeArea()
  return area && controlUnits()(area)
}

/**
 * Only the height of the keyboard in `readInsets()`: 0 where there is no on-screen keyboard. Null when there is no
 * platform package and Godot gives no height, so that an app can take its own value.
 */
export function readKeyboardHeight(): number | null {
  if (getRegisteredInsetsAdapter()) return readInsets().keyboard.height
  const height = readGodotKeyboardHeight()
  return height === null ? null : controlUnits()({ ...NO_EDGES, bottom: height }).bottom
}

function watch(): () => void {
  let stopFrame: (() => void) | null = null
  let last = ''
  const describe = (insets: WindowInsets) => `${screenDensity()} ${JSON.stringify(insets)}`
  const update = () => {
    stopFrame?.()
    stopFrame = null
    const insets = readInsets()
    const text = describe(insets)
    if (text !== last) {
      last = text
      for (const handler of [...handlers]) handler(insets)
    }
    // Read the keyboard in every frame until it has arrived.
    if (insets.keyboard.animating && handlers.size > 0) {
      stopFrame = scheduler().nextFrame(update)
    }
  }
  last = describe(readInsets())
  let density = screenDensity()
  const stopDensity = scheduler().every(DENSITY_CHECK_MS, () => {
    const now = screenDensity()
    if (now === density) return
    density = now
    update()
  })
  const stopAdapter = getRegisteredInsetsAdapter()?.subscribeInsets(update)
  const root = getRootWindow()
  const stopResize = root ? connectSignal(root.size_changed, update) : undefined
  return () => {
    stopFrame?.()
    stopDensity()
    stopAdapter?.()
    stopResize?.()
  }
}

/**
 * Called when the insets change, and once per frame while the keyboard moves. Also called when the density of the
 * screen changes (within a second), so that an app can read `DisplayServer.screen_get_dpi()` again.
 * Without a platform package it is called only when the window size or the density changes.
 */
export function onInsetsChange(
  handler: (insets: WindowInsets) => void,
): InsetsSubscription {
  // A wrapper, so that one function can subscribe twice.
  const entry = (insets: WindowInsets) => handler(insets)
  handlers.add(entry)
  stopWatching ??= watch()
  return {
    disconnect() {
      if (!handlers.delete(entry) || handlers.size > 0) return
      stopWatching?.()
      stopWatching = null
    },
  }
}

/** Returns false where the platform has no control over its bars. */
export function setSystemBars(options: SystemBarsOptions): boolean {
  const adapter = getRegisteredInsetsAdapter()
  if (!adapter?.setSystemBars) return false
  adapter.setSystemBars(options)
  return true
}
