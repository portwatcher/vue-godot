// Hit shapes: what part of a window takes mouse input. Every shape becomes
// one or more polygons in window pixels. Inputs are plain Godot types, so any
// 3D content can describe itself (world-space bounds, a skeleton, meshes).
import {
  AABB,
  BitMap,
  Camera3D,
  Control,
  GeometryInstance3D,
  Image,
  PackedVector2Array,
  Rect2,
  Rect2i,
  Skeleton3D,
  SubViewport,
  SubViewportContainer,
  Transform2D,
  Transform3D,
  Vector2,
  Vector3,
  Viewport,
  Window,
} from 'godot'
import { toList } from '../utils/collections.js'
import { capsulePolygon, circlePoints, convexHull } from './polygon.js'
import type { Polygon, Vec2 } from './polygon.js'

export type HitShape =
  | { kind: 'control'; control: Control; paddingPt?: number }
  | { kind: 'rect'; rect: Rect2; paddingPt?: number }
  | { kind: 'polygon'; points: PackedVector2Array | readonly Vector2[] | readonly Vec2[] }
  | { kind: 'aabb'; camera: Camera3D; aabb: AABB | (() => AABB | null); paddingPt?: number }
  | {
      kind: 'skeleton'
      camera: Camera3D
      skeleton: Skeleton3D
      /** Bone indices or names; default: all bones. */
      bones?: readonly (number | string)[]
      /** Radius around each bone in world units (metres). Default 0.06. */
      radius?: number | ((bone: number) => number)
      paddingPt?: number
    }
  | { kind: 'meshes'; camera: Camera3D; instances: readonly GeometryInstance3D[]; paddingPt?: number }
  | {
      kind: 'alpha'
      /** Default: the window's own viewport. */
      viewport?: Viewport
      /** Alpha threshold 0..1. Default 0.1. */
      threshold?: number
      /** Read-back downscale factor. Default 4. */
      downscale?: number
      /** Maximum read-backs per second (each costs several ms). Default 2. */
      maxHz?: number
    }

export type HitShapeKind = HitShape['kind']

function xform2(t: Transform2D, p: Vec2): Vec2 {
  return { x: t.x.x * p.x + t.y.x * p.y + t.origin.x, y: t.x.y * p.x + t.y.y * p.y + t.origin.y }
}

function xform3(t: Transform3D, v: { x: number; y: number; z: number }): Vector3 {
  const b = t.basis
  return new Vector3(
    b.x.x * v.x + b.y.x * v.y + b.z.x * v.z + t.origin.x,
    b.x.y * v.x + b.y.y * v.y + b.z.y * v.z + t.origin.y,
    b.x.z * v.x + b.y.z * v.y + b.z.z * v.z + t.origin.z,
  )
}

function sameObject(a: Viewport, b: Window): boolean {
  return a === b || Number(a.get_instance_id()) === Number(b.get_instance_id())
}

/**
 * Map a point in `viewport` coordinates to pixels of `window`. Handles the
 * window's own viewport (including content scale) and SubViewports shown by
 * a SubViewportContainer, nested to any depth.
 */
export function viewportPointToWindow(viewport: Viewport, point: Vec2, window: Window): Vec2 {
  let current: Viewport = viewport
  let p = point
  for (let depth = 0; depth < 8; depth++) {
    if (sameObject(current, window)) return xform2(window.get_final_transform(), p)
    if (SubViewport.is_instance(current)) {
      const container = current.get_parent()
      if (container && SubViewportContainer.is_instance(container)) {
        const size = current.size
        const shown = container.size
        const sx = Number(size.x) > 0 ? Number(shown.x) / Number(size.x) : 1
        const sy = Number(size.y) > 0 ? Number(shown.y) / Number(size.y) : 1
        p = xform2(container.get_global_transform(), { x: p.x * sx, y: p.y * sy })
        current = container.get_viewport()
        continue
      }
    }
    return p
  }
  return p
}

export interface ShapeContext {
  window: Window
  /** Pixels per point of the window's screen. */
  pointScale: number
  /** Monotonic time in milliseconds (throttling of alpha read-backs). */
  nowMs: number
}

function toWindow(context: ShapeContext, viewport: Viewport, points: readonly Vec2[]): Polygon {
  return points.map((point) => viewportPointToWindow(viewport, point, context.window))
}

function project(camera: Camera3D, world: Vector3): Vec2 | null {
  if (camera.is_position_behind(world)) return null
  const point = camera.unproject_position(world)
  return { x: point.x, y: point.y }
}

function aabbCorners(aabb: AABB): Array<{ x: number; y: number; z: number }> {
  const p = aabb.position
  const s = aabb.size
  const corners: Array<{ x: number; y: number; z: number }> = []
  for (let i = 0; i < 8; i++) {
    corners.push({ x: p.x + (i & 1 ? s.x : 0), y: p.y + (i & 2 ? s.y : 0), z: p.z + (i & 4 ? s.z : 0) })
  }
  return corners
}

function projectedHull(context: ShapeContext, camera: Camera3D, worldPoints: readonly Vector3[]): Polygon[] {
  const projected = worldPoints.map((point) => project(camera, point)).filter((point): point is Vec2 => point !== null)
  if (projected.length < 3) return []
  return [toWindow(context, camera.get_viewport(), convexHull(projected))]
}

function resolveBones(skeleton: Skeleton3D, bones: readonly (number | string)[] | undefined): number[] {
  const count = Number(skeleton.get_bone_count())
  if (!bones) return Array.from({ length: count }, (_, index) => index)
  return bones
    .map((bone) => (typeof bone === 'number' ? bone : Number(skeleton.find_bone(bone))))
    .filter((index) => index >= 0 && index < count)
}

function skeletonPolygons(context: ShapeContext, shape: Extract<HitShape, { kind: 'skeleton' }>): Polygon[] {
  const { camera, skeleton } = shape
  const skeletonTransform = skeleton.global_transform
  const cameraRight = camera.global_transform.basis.x
  const rightLength = Math.hypot(cameraRight.x, cameraRight.y, cameraRight.z) || 1
  const radiusOf = (bone: number) =>
    typeof shape.radius === 'function' ? shape.radius(bone) : (shape.radius ?? 0.06)
  const bones = resolveBones(skeleton, shape.bones)
  const selected = new Set(bones)
  const screen = new Map<number, { point: Vec2; radius: number } | null>()
  const viewport = camera.get_viewport()
  const screenOf = (bone: number) => {
    if (screen.has(bone)) return screen.get(bone) ?? null
    const world = xform3(skeletonTransform, skeleton.get_bone_global_pose(bone).origin)
    const center = project(camera, world)
    let entry: { point: Vec2; radius: number } | null = null
    if (center) {
      const r = radiusOf(bone)
      const edgeWorld = new Vector3(
        world.x + (cameraRight.x / rightLength) * r,
        world.y + (cameraRight.y / rightLength) * r,
        world.z + (cameraRight.z / rightLength) * r,
      )
      const edge = project(camera, edgeWorld)
      const c = viewportPointToWindow(viewport, center, context.window)
      const e = edge ? viewportPointToWindow(viewport, edge, context.window) : c
      entry = { point: c, radius: Math.max(1, Math.hypot(e.x - c.x, e.y - c.y)) }
    }
    screen.set(bone, entry)
    return entry
  }
  const polygons: Polygon[] = []
  for (const bone of bones) {
    const own = screenOf(bone)
    if (!own) continue
    const parent = Number(skeleton.get_bone_parent(bone))
    const other = parent >= 0 && selected.has(parent) ? screenOf(parent) : null
    polygons.push(
      other
        ? capsulePolygon(other.point, other.radius, own.point, own.radius, 10)
        : convexHull(circlePoints(own.point, own.radius, 10)),
    )
  }
  return polygons
}

interface AlphaCache {
  at: number
  polygons: Polygon[]
}
const alphaCaches = new WeakMap<object, AlphaCache>()

function alphaPolygons(context: ShapeContext, shape: Extract<HitShape, { kind: 'alpha' }>, owner: object): Polygon[] {
  const maxHz = shape.maxHz ?? 2
  const cached = alphaCaches.get(owner)
  if (cached && context.nowMs - cached.at < 1000 / Math.max(0.1, maxHz)) return cached.polygons
  const viewport = shape.viewport ?? context.window
  const image: Image | null = viewport.get_texture()?.get_image() ?? null
  if (!image) return cached?.polygons ?? []
  const downscale = Math.max(1, Math.round(shape.downscale ?? 4))
  const width = Math.max(1, Math.floor(image.get_width() / downscale))
  const height = Math.max(1, Math.floor(image.get_height() / downscale))
  image.resize(width, height, Image.Interpolation.INTERPOLATE_NEAREST)
  const bitmap = new BitMap()
  bitmap.create_from_image_alpha(image, shape.threshold ?? 0.1)
  const polygons = toList<PackedVector2Array>(bitmap.opaque_to_polygons(new Rect2i(0, 0, width, height), 1)).map(
    (polygon) =>
      toWindow(
        context,
        viewport,
        toList<Vector2>(polygon).map((point) => ({ x: point.x * downscale, y: point.y * downscale })),
      ),
  )
  alphaCaches.set(owner, { at: context.nowMs, polygons })
  return polygons
}

function controlPolygon(context: ShapeContext, control: Control): Polygon[] {
  if (!control.is_visible_in_tree()) return []
  const size = control.size
  const transform = control.get_global_transform()
  const corners = [
    { x: 0, y: 0 },
    { x: size.x, y: 0 },
    { x: size.x, y: size.y },
    { x: 0, y: size.y },
  ].map((corner) => xform2(transform, corner))
  return [toWindow(context, control.get_viewport(), corners)]
}

/** Polygons of one shape in window pixels (before padding and union). */
export function shapePolygons(context: ShapeContext, shape: HitShape, owner: object): Polygon[] {
  switch (shape.kind) {
    case 'control':
      return controlPolygon(context, shape.control)
    case 'rect': {
      const { position, size } = shape.rect
      return [
        toWindow(context, context.window, [
          { x: position.x, y: position.y },
          { x: position.x + size.x, y: position.y },
          { x: position.x + size.x, y: position.y + size.y },
          { x: position.x, y: position.y + size.y },
        ]),
      ]
    }
    case 'polygon':
      return [toList<Vec2>(shape.points).map((point) => ({ x: point.x, y: point.y }))]
    case 'aabb': {
      const aabb = typeof shape.aabb === 'function' ? shape.aabb() : shape.aabb
      if (!aabb) return []
      return projectedHull(context, shape.camera, aabbCorners(aabb).map((c) => new Vector3(c.x, c.y, c.z)))
    }
    case 'skeleton':
      return skeletonPolygons(context, shape)
    case 'meshes':
      return shape.instances.flatMap((instance) => {
        if (!instance.is_visible_in_tree()) return []
        const transform = instance.global_transform
        return projectedHull(context, shape.camera, aabbCorners(instance.get_aabb()).map((c) => xform3(transform, c)))
      })
    case 'alpha':
      return alphaPolygons(context, shape, owner)
  }
}

export function shapePaddingPt(shape: HitShape): number {
  return 'paddingPt' in shape && typeof shape.paddingPt === 'number' ? shape.paddingPt : 0
}
