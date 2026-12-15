// A window's interactive area: the union of hit shapes, applied as the one
// mouse-passthrough polygon Godot allows per window. Recomputed on a timer,
// pushed to the OS only when it changed.
import { Geometry2D, PackedVector2Array, Time, Vector2 } from 'godot'
import { toList } from '../utils/collections.js'
import { scheduler } from '../utils/scheduler.js'
import type { DesktopWindow } from '../window/controller.js'
import { screenByIndex } from '../window/geometry.js'
import { listScreens } from '../window/screens.js'
import {
  bridgePolygons,
  pointInPolygon,
  polygonSignature,
  simplifyPolygon,
  unionPolygons,
} from './polygon.js'
import type { Polygon, Vec2 } from './polygon.js'
import { shapePaddingPt, shapePolygons } from './shapes.js'
import type { HitShape, ShapeContext } from './shapes.js'

export interface HitRegionOptions {
  /** Recomputations per second while the window is visible. Default 15. */
  hz?: number
  /** Changes smaller than this (pixels) are not pushed. Default 1. */
  tolerancePx?: number
  /**
   * With no shape on screen: `pass-all` lets every click through
   * (WINDOW_FLAG_MOUSE_PASSTHROUGH), `block-all` takes them all. Default `pass-all`.
   */
  whenEmpty?: 'pass-all' | 'block-all'
}

export interface HitRegionStats {
  /** Polygons pushed to the OS. */
  updates: number
  /** Recomputations that found no change. */
  skipped: number
  lastCostUs: number
  maxCostUs: number
  /** Sum over all recomputations (average = totalCostUs / (updates + skipped)). */
  totalCostUs: number
  vertices: number
  pieces: number
}

export interface HitRegion {
  add(shape: HitShape): () => void
  /** Replace every shape (Vue bindings use this). */
  setShapes(shapes: readonly HitShape[]): void
  /** Recompute on the next tick even when nothing seems to have moved. */
  invalidate(): void
  /** Recompute and apply now; returns true when the OS polygon changed. */
  update(): boolean
  /** Even-odd test against the applied polygon (window pixels). */
  contains(point: Vec2): boolean
  readonly polygon: readonly Vec2[]
  readonly stats: Readonly<HitRegionStats>
  dispose(): void
}

function toPolygons(value: unknown): Polygon[] {
  return toList<PackedVector2Array>(value).map((polygon) =>
    toList<Vector2>(polygon).map((point) => ({ x: point.x, y: point.y })),
  )
}

function toPacked(polygon: readonly Vec2[]): Vector2[] {
  return polygon.map((point) => new Vector2(point.x, point.y))
}

function merge(a: Polygon, b: Polygon): Polygon[] {
  return toPolygons(Geometry2D.merge_polygons(toPacked(a), toPacked(b)))
}

function isHole(polygon: Polygon): boolean {
  return Geometry2D.is_polygon_clockwise(toPacked(polygon))
}

function pad(polygon: Polygon, deltaPx: number): Polygon[] {
  if (deltaPx <= 0) return [polygon]
  return toPolygons(Geometry2D.offset_polygon(toPacked(polygon), deltaPx, Geometry2D.PolyJoinType.JOIN_ROUND)).filter(
    (piece) => !isHole(piece),
  )
}

export function createHitRegion(win: DesktopWindow, options: HitRegionOptions = {}): HitRegion {
  const shapes = new Map<object, HitShape>()
  const stats: HitRegionStats = { updates: 0, skipped: 0, lastCostUs: 0, maxCostUs: 0, totalCostUs: 0, vertices: 0, pieces: 0 }
  let applied: Polygon = []
  let signature = ''
  let disposed = false
  let force = true

  const applyToWindow = (polygon: Polygon) => {
    const node = win.node
    if (polygon.length === 0) {
      node.mouse_passthrough_polygon = []
      node.mouse_passthrough = (options.whenEmpty ?? 'pass-all') === 'pass-all'
      return
    }
    node.mouse_passthrough = false
    node.mouse_passthrough_polygon = toPacked(polygon)
  }

  const compute = (): Polygon[] => {
    const scale = screenByIndex(listScreens(), win.getFrame().screen).scale
    const context: ShapeContext = { window: win.node, pointScale: scale, nowMs: Number(Time.get_ticks_msec()) }
    const pieces: Polygon[] = []
    for (const [owner, shape] of shapes) {
      const padding = shapePaddingPt(shape) * scale
      for (const polygon of shapePolygons(context, shape, owner)) {
        pieces.push(...pad(polygon, padding))
      }
    }
    return unionPolygons(pieces, merge, isHole).map((polygon) => simplifyPolygon(polygon, 0.5))
  }

  const region: HitRegion = {
    add(shape) {
      const owner = {}
      shapes.set(owner, shape)
      force = true
      return () => {
        shapes.delete(owner)
        force = true
      }
    },
    setShapes(next) {
      shapes.clear()
      for (const shape of next) shapes.set({}, shape)
      force = true
    },
    invalidate() {
      force = true
    },
    update() {
      if (disposed) return false
      const started = Number(Time.get_ticks_usec())
      const pieces = compute()
      const polygon = bridgePolygons(pieces)
      const nextSignature = polygonSignature(polygon, options.tolerancePx ?? 1)
      const cost = Number(Time.get_ticks_usec()) - started
      stats.lastCostUs = cost
      stats.maxCostUs = Math.max(stats.maxCostUs, cost)
      stats.totalCostUs += cost
      if (!force && nextSignature === signature) {
        stats.skipped++
        return false
      }
      force = false
      signature = nextSignature
      applied = polygon
      stats.updates++
      stats.vertices = polygon.length
      stats.pieces = pieces.length
      applyToWindow(polygon)
      return true
    },
    contains(point) {
      return applied.length > 0 && pointInPolygon(point, applied)
    },
    get polygon() {
      return applied
    },
    get stats() {
      return stats
    },
    dispose() {
      if (disposed) return
      disposed = true
      stopTimer()
      stopVisibility()
      shapes.clear()
      win.node.mouse_passthrough = false
      win.node.mouse_passthrough_polygon = []
    },
  }

  const stopTimer = scheduler().every(1000 / Math.max(1, options.hz ?? 15), () => {
    if (win.visible) region.update()
  })
  const stopVisibility = win.onVisibilityChange((visible) => {
    if (visible) {
      force = true
      region.update()
    }
  })
  return region
}
