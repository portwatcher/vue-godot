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
  boundsOf,
  bridgePolygons,
  pointInPolygon,
  polygonSignature,
  polygonsHash,
  simplifyPolygon,
  unionPieces,
} from './polygon.js'
import type { Bounds, Polygon, UnionPiece, Vec2 } from './polygon.js'
import { createShapeContext, shapeOutline, shapePaddingPt } from './shapes.js'
import type { HitShape } from './shapes.js'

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
  /** Last recomputation by stage, microseconds (outline, hash, native copy, union, read-back). */
  stagesUs: { outline: number; hash: number; packed: number; union: number; readback: number }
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

// godot-js-runtime 0.2.0+ converts packed arrays from and to typed arrays in
// one copy (fromTypedArray / toFloat32Array). Older runtimes lack them: the
// region then takes the paths below them, with the same result.
type PackedReadBack = {
  toFloat32Array?: () => Float32Array
  to_byte_array?: () => { to_array_buffer?: () => ArrayBuffer }
}

function flatComponents(value: unknown): Float32Array | null {
  const packed = value as PackedReadBack | null
  if (typeof packed?.toFloat32Array === 'function') return packed.toFloat32Array()
  // One copy through a byte buffer instead of one engine call per point.
  const buffer = typeof packed?.to_byte_array === 'function' ? packed.to_byte_array().to_array_buffer?.() : undefined
  return buffer && buffer.byteLength % 8 === 0 ? new Float32Array(buffer) : null
}

function readPacked(value: unknown): Polygon {
  const floats = flatComponents(value)
  if (floats) {
    const points: Polygon = []
    for (let i = 0; i + 1 < floats.length; i += 2) points.push({ x: floats[i], y: floats[i + 1] })
    return points
  }
  return toList<Vector2>(value).map((point) => ({ x: Number(point.x), y: Number(point.y) }))
}

function toPacked(polygon: readonly Vec2[]): PackedVector2Array {
  if (typeof PackedVector2Array.fromTypedArray === 'function') {
    const flat = new Float32Array(polygon.length * 2)
    for (let i = 0; i < polygon.length; i++) {
      flat[i * 2] = polygon[i].x
      flat[i * 2 + 1] = polygon[i].y
    }
    return PackedVector2Array.fromTypedArray(flat)
  }
  return new PackedVector2Array(polygon.map((point) => new Vector2(point.x, point.y)))
}

/** Outer boundaries of a Geometry2D result, still as native arrays. */
function outersOf(value: unknown): PackedVector2Array[] {
  return toList<PackedVector2Array>(value).filter((polygon) => polygon.size() >= 3 && !Geometry2D.is_polygon_clockwise(polygon))
}

function expand(bounds: Bounds, by: number): Bounds {
  return { minX: bounds.minX - by, minY: bounds.minY - by, maxX: bounds.maxX + by, maxY: bounds.maxY + by }
}

export function createHitRegion(win: DesktopWindow, options: HitRegionOptions = {}): HitRegion {
  const shapes = new Map<object, HitShape>()
  const stats: HitRegionStats = {
    updates: 0,
    skipped: 0,
    lastCostUs: 0,
    maxCostUs: 0,
    totalCostUs: 0,
    vertices: 0,
    pieces: 0,
    stagesUs: { outline: 0, hash: 0, packed: 0, union: 0, readback: 0 },
  }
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

  // Shapes → polygons in JS once; union on native PackedVector2Arrays (no
  // read-back between merges); one read-back of the final pieces.
  let inputHash = -1
  /** null: the shapes did not move since the last union. */
  const compute = (): Polygon[] | null => {
    const scale = screenByIndex(listScreens(), win.getFrame().screen).scale
    const context = createShapeContext(win.node, scale, Number(Time.get_ticks_msec()))
    const now = () => Number(Time.get_ticks_usec())
    let mark = now()
    const lap = (stage: keyof HitRegionStats['stagesUs']) => {
      const next = now()
      stats.stagesUs[stage] = next - mark
      mark = next
    }
    const outlines: Array<{ polygons: Polygon[]; padded: boolean; paddingPx: number }> = []
    for (const [owner, shape] of shapes) {
      const paddingPx = shapePaddingPt(shape) * scale
      outlines.push({ ...shapeOutline(context, shape, owner, paddingPx), paddingPx })
    }
    lap('outline')
    const hash = polygonsHash(
      outlines.flatMap((outline) => outline.polygons),
      options.tolerancePx ?? 1,
    )
    lap('hash')
    if (!force && hash === inputHash) return null
    inputHash = hash
    const pieces: UnionPiece<PackedVector2Array>[] = []
    for (const { polygons, padded, paddingPx } of outlines) {
      for (const polygon of polygons) {
        if (polygon.length < 3) continue
        const bounds = boundsOf(polygon)
        const packed = toPacked(polygon)
        if (padded) {
          pieces.push({ value: packed, bounds })
        } else {
          for (const grown of outersOf(Geometry2D.offset_polygon(packed, paddingPx, Geometry2D.PolyJoinType.JOIN_ROUND))) {
            pieces.push({ value: grown, bounds: expand(bounds, paddingPx) })
          }
        }
      }
    }
    lap('packed')
    const merged = unionPieces(pieces, (a, b) => outersOf(Geometry2D.merge_polygons(a, b)))
    lap('union')
    const result = merged.map((piece) => simplifyPolygon(readPacked(piece.value), 0.5))
    lap('readback')
    return result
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
      if (!pieces) {
        const cost = Number(Time.get_ticks_usec()) - started
        stats.lastCostUs = cost
        stats.totalCostUs += cost
        stats.skipped++
        return false
      }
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
