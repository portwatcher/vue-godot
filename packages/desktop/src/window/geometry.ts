// Pure window geometry: points ↔ pixels, screen choice, corner placement,
// clamping. No Godot import, so every rule is unit-tested without an engine.

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Rect extends Point, Size {}

/** One screen as Godot reports it, in Godot window coordinates (pixels). */
export interface ScreenInfo {
  index: number
  /** Whole screen rectangle, pixels. */
  bounds: Rect
  /** Screen minus menu bar, Dock or task bar, pixels. */
  usable: Rect
  /** Pixels per point for this screen (see `pointScaleFor`). */
  scale: number
  primary: boolean
}

export type DesktopCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

export type DesktopWindowPosition =
  | 'center'
  | DesktopCorner
  | { screen?: number; x: number; y: number }

/** Window frame in points, relative to the usable area of `screen`: the content, without title bar and borders. */
export interface DesktopWindowFrame {
  screen: number
  x: number
  y: number
  width: number
  height: number
}

/** How far the title bar and the borders of a window reach beyond its content, in points. */
export interface DesktopWindowInsets {
  left: number
  top: number
  right: number
  bottom: number
}

export const NO_WINDOW_INSETS: Readonly<DesktopWindowInsets> = { left: 0, top: 0, right: 0, bottom: 0 }

/**
 * How Godot's DisplayServer maps points to its window coordinates.
 * - `global-max-scale` (macOS): every coordinate is points × the largest
 *   screen scale, on every screen.
 * - `per-screen` (Windows, X11, Wayland): physical pixels; each screen has its
 *   own factor (DPI / 96 on Windows and X11, the screen scale on Wayland).
 */
export type CoordinateModel = 'global-max-scale' | 'per-screen'

export function coordinateModelFor(displayServerName: string): CoordinateModel {
  return displayServerName === 'macOS' ? 'global-max-scale' : 'per-screen'
}

export interface ScaleInputs {
  model: CoordinateModel
  displayServerName: string
  maxScale: number
  screenScale: number
  screenDpi: number
}

function positiveOr(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** Pixels per point for one screen. */
export function pointScaleFor(inputs: ScaleInputs): number {
  if (inputs.model === 'global-max-scale') return positiveOr(inputs.maxScale, 1)
  if (inputs.displayServerName === 'Wayland') return positiveOr(inputs.screenScale, 1)
  return Math.max(1, positiveOr(inputs.screenDpi, 96) / 96)
}

function contains(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.y >= rect.y && point.x < rect.x + rect.width && point.y < rect.y + rect.height
}

export function primaryScreen(screens: readonly ScreenInfo[]): ScreenInfo {
  if (screens.length === 0) throw new Error('No screens reported by the display server')
  return screens.find((screen) => screen.primary) ?? screens[0]
}

/** The screen that holds the point, else the nearest one. */
export function screenAt(screens: readonly ScreenInfo[], point: Point): ScreenInfo {
  const hit = screens.find((screen) => contains(screen.bounds, point))
  if (hit) return hit
  let best = primaryScreen(screens)
  let bestDistance = Infinity
  for (const screen of screens) {
    const cx = Math.max(screen.bounds.x, Math.min(point.x, screen.bounds.x + screen.bounds.width))
    const cy = Math.max(screen.bounds.y, Math.min(point.y, screen.bounds.y + screen.bounds.height))
    const distance = (cx - point.x) ** 2 + (cy - point.y) ** 2
    if (distance < bestDistance) {
      best = screen
      bestDistance = distance
    }
  }
  return best
}

export function screenByIndex(screens: readonly ScreenInfo[], index: number | undefined): ScreenInfo {
  return screens.find((screen) => screen.index === index) ?? primaryScreen(screens)
}

/** Usable area of a screen, in points. */
export function usableSizeInPoints(screen: ScreenInfo): Size {
  return { width: screen.usable.width / screen.scale, height: screen.usable.height / screen.scale }
}

/**
 * The insets of a window from its rectangles without and with title bar and borders (pixels).
 *
 * On Windows the second one has a strip beside and below the window where the pointer can take the edge to resize it.
 * The strip is invisible, and a window at the edge of the screen has it outside, so only the title bar counts there.
 */
export function windowInsets(content: Rect, decorated: Rect, scale: number, displayServerName: string): DesktopWindowInsets {
  const points = (pixels: number) => Math.max(0, pixels) / scale
  const top = points(content.y - decorated.y)
  if (displayServerName === 'Windows') return { ...NO_WINDOW_INSETS, top }
  return {
    left: points(content.x - decorated.x),
    top,
    right: points(decorated.x + decorated.width - content.x - content.width),
    bottom: points(decorated.y + decorated.height - content.y - content.height),
  }
}

/** Keep a frame, with the title bar and borders around it, inside its screen's usable area (fully, when it fits). */
export function clampFrame(
  frame: DesktopWindowFrame,
  screen: ScreenInfo,
  insets: DesktopWindowInsets = NO_WINDOW_INSETS,
): DesktopWindowFrame {
  const area = usableSizeInPoints(screen)
  const width = Math.min(frame.width, area.width - insets.left - insets.right)
  const height = Math.min(frame.height, area.height - insets.top - insets.bottom)
  return {
    screen: screen.index,
    width,
    height,
    x: Math.min(Math.max(insets.left, frame.x), area.width - insets.right - width),
    y: Math.min(Math.max(insets.top, frame.y), area.height - insets.bottom - height),
  }
}

/** Resolve a position option to a frame in points. */
export function resolveFrame(
  screens: readonly ScreenInfo[],
  size: Size,
  position: DesktopWindowPosition = 'center',
  margin = 0,
  insets: DesktopWindowInsets = NO_WINDOW_INSETS,
): DesktopWindowFrame {
  if (typeof position === 'object') {
    const screen = screenByIndex(screens, position.screen)
    return clampFrame({ screen: screen.index, x: position.x, y: position.y, ...size }, screen, insets)
  }
  const screen = primaryScreen(screens)
  const area = usableSizeInPoints(screen)
  const left = margin
  const right = area.width - size.width - margin
  const top = margin
  const bottom = area.height - size.height - margin
  const coordinates: Record<'center' | DesktopCorner, Point> = {
    center: { x: (area.width - size.width) / 2, y: (area.height - size.height) / 2 },
    'top-left': { x: left, y: top },
    'top-right': { x: right, y: top },
    'bottom-left': { x: left, y: bottom },
    'bottom-right': { x: right, y: bottom },
  }
  const point = coordinates[position]
  return clampFrame({ screen: screen.index, ...point, ...size }, screen, insets)
}

/** Points frame → Godot window position and size (pixels). */
export function frameToPixels(
  frame: DesktopWindowFrame,
  screens: readonly ScreenInfo[],
): { position: Point; size: Size } {
  const screen = screenByIndex(screens, frame.screen)
  return {
    position: {
      x: Math.round(screen.usable.x + frame.x * screen.scale),
      y: Math.round(screen.usable.y + frame.y * screen.scale),
    },
    size: {
      width: Math.round(frame.width * screen.scale),
      height: Math.round(frame.height * screen.scale),
    },
  }
}

/** Godot window position and size (pixels) → points frame on the screen that holds its centre. */
export function pixelsToFrame(
  position: Point,
  size: Size,
  screens: readonly ScreenInfo[],
): DesktopWindowFrame {
  const screen = screenAt(screens, { x: position.x + size.width / 2, y: position.y + size.height / 2 })
  return {
    screen: screen.index,
    x: (position.x - screen.usable.x) / screen.scale,
    y: (position.y - screen.usable.y) / screen.scale,
    width: size.width / screen.scale,
    height: size.height / screen.scale,
  }
}

/** Identity of a screen for remembered positions: Godot has no stable screen ID. */
export function screenKey(screen: ScreenInfo): string {
  const area = { width: screen.bounds.width / screen.scale, height: screen.bounds.height / screen.scale }
  return `${screen.index}:${Math.round(area.width)}x${Math.round(area.height)}`
}

export interface SavedWindowFrame extends DesktopWindowFrame {
  screenKey: string
}

/**
 * Restore a saved frame: the same screen when its key still matches, else a
 * screen with the same key at another index, else the primary screen; then
 * clamp into the usable area.
 */
export function restoreFrame(
  saved: SavedWindowFrame,
  screens: readonly ScreenInfo[],
  insets: DesktopWindowInsets = NO_WINDOW_INSETS,
): DesktopWindowFrame {
  const sameIndex = screens.find((screen) => screen.index === saved.screen)
  const target =
    (sameIndex && screenKey(sameIndex) === saved.screenKey ? sameIndex : undefined) ??
    screens.find((screen) => screenKey(screen).split(':')[1] === saved.screenKey.split(':')[1]) ??
    sameIndex ??
    primaryScreen(screens)
  return clampFrame({ ...saved, screen: target.index }, target, insets)
}

export function framesEqual(a: DesktopWindowFrame, b: DesktopWindowFrame, tolerance = 0.5): boolean {
  return (
    a.screen === b.screen &&
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  )
}

/** A point of a window that stays in place when it changes size. */
export type WindowAnchor =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'center'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right'
  /** Fractions of the window size from its top-left corner (0..1). */
  | { x: number; y: number }

const ANCHORS: Record<Exclude<WindowAnchor, { x: number; y: number }>, Point> = {
  'top-left': { x: 0, y: 0 },
  top: { x: 0.5, y: 0 },
  'top-right': { x: 1, y: 0 },
  left: { x: 0, y: 0.5 },
  center: { x: 0.5, y: 0.5 },
  right: { x: 1, y: 0.5 },
  'bottom-left': { x: 0, y: 1 },
  bottom: { x: 0.5, y: 1 },
  'bottom-right': { x: 1, y: 1 },
}

/** The anchor as fractions of the window size, each clamped to 0..1. */
export function anchorFraction(anchor: WindowAnchor): Point {
  const point = typeof anchor === 'string' ? ANCHORS[anchor] : anchor
  const clamp = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0)
  return { x: clamp(point.x), y: clamp(point.y) }
}

/** `frame` resized to `size` with the anchor point kept where it is (points). */
export function anchoredFrame(frame: DesktopWindowFrame, size: Size, anchor: WindowAnchor): DesktopWindowFrame {
  const fraction = anchorFraction(anchor)
  return {
    screen: frame.screen,
    x: frame.x + fraction.x * (frame.width - size.width),
    y: frame.y + fraction.y * (frame.height - size.height),
    width: size.width,
    height: size.height,
  }
}
