// Pure 2D polygon helpers for click passthrough. Coordinates are window
// pixels; no Godot import, so the rules are unit-tested without an engine.

export interface Vec2 {
  x: number
  y: number
}

export type Polygon = Vec2[]

export interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export function boundsOf(polygon: readonly Vec2[]): Bounds {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of polygon) {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }
  return { minX, minY, maxX, maxY }
}

export function boundsOverlap(a: Bounds, b: Bounds, margin = 0): boolean {
  return a.minX - margin <= b.maxX && b.minX - margin <= a.maxX && a.minY - margin <= b.maxY && b.minY - margin <= a.maxY
}

export function signedArea(polygon: readonly Vec2[]): number {
  let area = 0
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    area += polygon[j].x * polygon[i].y - polygon[i].x * polygon[j].y
  }
  return area / 2
}

/** Convex hull (Andrew's monotone chain), counter-clockwise in a y-up frame. */
export function convexHull(points: readonly Vec2[]): Polygon {
  const sorted = points
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    .slice()
    .sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x))
  if (sorted.length < 3) return sorted
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lower: Vec2[] = []
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop()
    lower.push(point)
  }
  const upper: Vec2[] = []
  for (let i = sorted.length - 1; i >= 0; i--) {
    const point = sorted[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop()
    upper.push(point)
  }
  upper.pop()
  lower.pop()
  return lower.concat(upper)
}

export function circlePoints(center: Vec2, radius: number, segments = 12): Polygon {
  const points: Polygon = []
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2
    points.push({ x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius })
  }
  return points
}

/**
 * Outline of a "capsule" around a bone from `a` to `b`: a half circle around
 * each end joined by the two sides. Computed directly (no hull, no sort): it
 * runs for every bone on every update.
 */
export function capsulePolygon(a: Vec2, radiusA: number, b: Vec2, radiusB: number, segments = 12): Polygon {
  const dx = b.x - a.x
  const dy = b.y - a.y
  if (dx * dx + dy * dy < 1e-6) return circlePoints(a, Math.max(radiusA, radiusB), segments)
  const angle = Math.atan2(dy, dx)
  const half = Math.max(2, Math.round(segments / 2))
  const points: Polygon = []
  for (let i = 0; i <= half; i++) {
    const t = angle - Math.PI / 2 + (i / half) * Math.PI
    points.push({ x: b.x + Math.cos(t) * radiusB, y: b.y + Math.sin(t) * radiusB })
  }
  for (let i = 0; i <= half; i++) {
    const t = angle + Math.PI / 2 + (i / half) * Math.PI
    points.push({ x: a.x + Math.cos(t) * radiusA, y: a.y + Math.sin(t) * radiusA })
  }
  return points
}

function distanceToSegment(point: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length))
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))
}

/** Drop points that lie within `tolerance` of the line through their neighbours. */
export function simplifyPolygon(polygon: readonly Vec2[], tolerance = 0.5): Polygon {
  let points = polygon.slice()
  for (let pass = 0; pass < 4 && points.length > 3; pass++) {
    const kept: Polygon = []
    for (let i = 0; i < points.length; i++) {
      const previous = kept.length > 0 ? kept[kept.length - 1] : points[points.length - 1]
      const next = points[(i + 1) % points.length]
      const remaining = kept.length + points.length - i
      if (remaining > 3 && distanceToSegment(points[i], previous, next) < tolerance) continue
      kept.push(points[i])
    }
    if (kept.length === points.length) break
    points = kept
  }
  return points
}

/** Even-odd point test: the rule Godot uses on macOS, Windows and X11. */
export function pointInPolygon(point: Vec2, polygon: readonly Vec2[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]
    const b = polygon[j]
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside
    }
  }
  return inside
}

export interface UnionPiece<T> {
  value: T
  bounds: Bounds
}

/**
 * Union of pieces, outer boundaries only. `merge` returns the outer
 * boundaries of the union of two pieces (holes dropped by the caller): one
 * boundary means they overlapped and became one piece. Bounds come from the
 * inputs, so merged native polygons never need reading back while merging.
 */
export function unionPieces<T>(pieces: readonly UnionPiece<T>[], merge: (a: T, b: T) => T[]): UnionPiece<T>[] {
  // Divide and conquer: neighbours (often adjacent bones) merge while small;
  // large outlines meet only O(log n) times.
  if (pieces.length <= 1) return pieces.slice()
  const middle = Math.floor(pieces.length / 2)
  const result = unionPieces(pieces.slice(0, middle), merge)
  for (const input of unionPieces(pieces.slice(middle), merge)) {
    let current = input
    let merged = true
    while (merged) {
      merged = false
      for (let i = 0; i < result.length; i++) {
        if (!boundsOverlap(current.bounds, result[i].bounds)) continue
        const outers = merge(current.value, result[i].value)
        if (outers.length === 1) {
          const a = current.bounds
          const b = result[i].bounds
          current = {
            value: outers[0],
            bounds: { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) },
          }
          result.splice(i, 1)
          merged = true
          break
        }
      }
    }
    result.push(current)
  }
  return result
}

export type MergePolygons = (a: Polygon, b: Polygon) => Polygon[]

/**
 * Union of plain polygons, outer boundaries only (holes of the result are
 * filled, which keeps the passthrough region a little larger, never smaller).
 */
export function unionPolygons(polygons: readonly Polygon[], merge: MergePolygons, isHole: (polygon: Polygon) => boolean): Polygon[] {
  const pieces = polygons.filter((polygon) => polygon.length >= 3).map((polygon) => ({ value: polygon, bounds: boundsOf(polygon) }))
  return unionPieces(pieces, (a, b) => merge(a, b).filter((polygon) => polygon.length >= 3 && !isHole(polygon))).map(
    (piece) => piece.value,
  )
}

/**
 * Join separate polygons into one by zero-width bridges: from the current
 * outline to the nearest vertex of the next piece and back along the same
 * segment. Both bridge edges coincide, so any ray crosses them an even number
 * of times and the even-odd test of every point stays as it was.
 */
export function bridgePolygons(polygons: readonly Polygon[]): Polygon {
  const pieces = polygons.filter((polygon) => polygon.length >= 3)
  if (pieces.length === 0) return []
  let outline = pieces[0].slice()
  for (const piece of pieces.slice(1)) {
    let best = { a: 0, b: 0, distance: Infinity }
    for (let a = 0; a < outline.length; a++) {
      for (let b = 0; b < piece.length; b++) {
        const distance = (outline[a].x - piece[b].x) ** 2 + (outline[a].y - piece[b].y) ** 2
        if (distance < best.distance) best = { a, b, distance }
      }
    }
    const rotated = piece.slice(best.b).concat(piece.slice(0, best.b))
    outline = [
      ...outline.slice(0, best.a + 1),
      ...rotated,
      { ...rotated[0] },
      { ...outline[best.a] },
      ...outline.slice(best.a + 1),
    ]
  }
  return outline
}

/** Numeric hash of polygons quantized to `quantum` pixels (cheap change test before the union). */
export function polygonsHash(polygons: readonly (readonly Vec2[])[], quantum = 1): number {
  const q = Math.max(quantum, 1e-6)
  let hash = 2166136261
  for (const polygon of polygons) {
    hash = Math.imul(hash ^ polygon.length, 16777619)
    for (const point of polygon) {
      hash = Math.imul(hash ^ Math.round(point.x / q), 16777619)
      hash = Math.imul(hash ^ Math.round(point.y / q), 16777619)
    }
  }
  return hash >>> 0
}

/** Compact signature for change detection, quantized to `quantum` pixels. */
export function polygonSignature(polygon: readonly Vec2[], quantum = 1): string {
  const q = Math.max(quantum, 1e-6)
  let signature = `${polygon.length}:`
  for (const point of polygon) signature += `${Math.round(point.x / q)},${Math.round(point.y / q)};`
  return signature
}
