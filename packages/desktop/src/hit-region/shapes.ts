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
import { isNodeInTree } from '../utils/nodes.js'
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

export interface Vec3 {
  x: number
  y: number
  z: number
}

/** Plain numbers of a Transform3D, read once per update. */
export interface Affine3 {
  xx: number; xy: number; xz: number
  yx: number; yy: number; yz: number
  zx: number; zy: number; zz: number
  ox: number; oy: number; oz: number
}

function affineOf(t: Transform3D): Affine3 {
  const b = t.basis
  return {
    xx: b.x.x, xy: b.x.y, xz: b.x.z,
    yx: b.y.x, yy: b.y.y, yz: b.y.z,
    zx: b.z.x, zy: b.z.y, zz: b.z.z,
    ox: t.origin.x, oy: t.origin.y, oz: t.origin.z,
  }
}

function apply3(a: Affine3, v: Vec3): Vec3 {
  return {
    x: a.xx * v.x + a.yx * v.y + a.zx * v.z + a.ox,
    y: a.xy * v.x + a.yy * v.y + a.zy * v.z + a.oy,
    z: a.xz * v.x + a.yz * v.y + a.zz * v.z + a.oz,
  }
}

function xform3(t: Transform3D, v: Vec3): Vector3 {
  const p = apply3(affineOf(t), v)
  return new Vector3(p.x, p.y, p.z)
}

export interface PerspectiveCamera {
  /** Camera transform (Camera3D.get_camera_transform()). */
  transform: Affine3
  fovDegrees: number
  /** Camera3D.keep_aspect: true for KEEP_WIDTH. */
  keepWidth: boolean
  near: number
  /** Visible size of the camera's viewport (the space unproject_position returns). */
  width: number
  height: number
}

/**
 * Perspective projection in plain JavaScript, the same as
 * Camera3D.unproject_position for a perspective camera: one native call per
 * update instead of several per bone.
 */
export function createPerspectiveProjector(camera: PerspectiveCamera) {
  const t = camera.transform
  // Orthonormal camera axes (the basis may carry scale).
  const lx = Math.hypot(t.xx, t.xy, t.xz) || 1
  const ly = Math.hypot(t.yx, t.yy, t.yz) || 1
  const lz = Math.hypot(t.zx, t.zy, t.zz) || 1
  const half = Math.tan((camera.fovDegrees * Math.PI) / 360)
  const focal = (camera.keepWidth ? camera.width : camera.height) / 2 / half
  return {
    /** Viewport position and pixels per world unit at that depth; null behind the near plane. */
    project(world: Vec3): { x: number; y: number; scale: number } | null {
      const dx = world.x - t.ox
      const dy = world.y - t.oy
      const dz = world.z - t.oz
      const cx = (dx * t.xx + dy * t.xy + dz * t.xz) / lx
      const cy = (dx * t.yx + dy * t.yy + dz * t.yz) / ly
      const depth = -(dx * t.zx + dy * t.zy + dz * t.zz) / lz
      if (depth <= camera.near) return null
      const scale = focal / depth
      return { x: camera.width / 2 + cx * scale, y: camera.height / 2 - cy * scale, scale }
    },
  }
}

const PROJECTION_PERSPECTIVE = 0
const KEEP_WIDTH = 0

function projectorFor(camera: Camera3D) {
  if (Number(camera.projection) !== PROJECTION_PERSPECTIVE) return null
  const size = camera.get_viewport().get_visible_rect().size
  return createPerspectiveProjector({
    transform: affineOf(camera.get_camera_transform()),
    fovDegrees: Number(camera.fov),
    keepWidth: Number(camera.keep_aspect) === KEEP_WIDTH,
    near: Number(camera.near),
    width: Number(size.x),
    height: Number(size.y),
  })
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
  /** Per-update cache of viewport → window mappings (see `createShapeContext`). */
  mappers?: Map<number, (point: Vec2) => Vec2>
}

export function createShapeContext(window: Window, pointScale: number, nowMs: number): ShapeContext {
  return { window, pointScale, nowMs, mappers: new Map() }
}

/**
 * Mapping of a viewport to window pixels as an affine function of plain
 * numbers, built once per update: it runs for every point of every shape.
 */
function mapperFor(context: ShapeContext, viewport: Viewport): (point: Vec2) => Vec2 {
  const key = Number(viewport.get_instance_id())
  const cached = context.mappers?.get(key)
  if (cached) return cached
  const origin = viewportPointToWindow(viewport, { x: 0, y: 0 }, context.window)
  const ex = viewportPointToWindow(viewport, { x: 1, y: 0 }, context.window)
  const ey = viewportPointToWindow(viewport, { x: 0, y: 1 }, context.window)
  const ax = ex.x - origin.x
  const ay = ex.y - origin.y
  const bx = ey.x - origin.x
  const by = ey.y - origin.y
  const mapper = (point: Vec2): Vec2 => ({ x: ax * point.x + bx * point.y + origin.x, y: ay * point.x + by * point.y + origin.y })
  context.mappers?.set(key, mapper)
  return mapper
}

function toWindow(context: ShapeContext, viewport: Viewport, points: readonly Vec2[]): Polygon {
  const map = mapperFor(context, viewport)
  return points.map(map)
}

const boneParents = new WeakMap<object, number[]>()

function parentsOf(skeleton: Skeleton3D): number[] {
  const count = Number(skeleton.get_bone_count())
  const cached = boneParents.get(skeleton)
  if (cached && cached.length === count) return cached
  const parents = Array.from({ length: count }, (_, bone) => Number(skeleton.get_bone_parent(bone)))
  boneParents.set(skeleton, parents)
  return parents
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

function skeletonPolygons(context: ShapeContext, shape: Extract<HitShape, { kind: 'skeleton' }>, paddingPx: number): Polygon[] {
  const { camera, skeleton } = shape
  const skeletonTransform = affineOf(skeleton.global_transform)
  const radiusOf = (bone: number) =>
    typeof shape.radius === 'function' ? shape.radius(bone) : (shape.radius ?? 0.06)
  const bones = resolveBones(skeleton, shape.bones)
  const selected = new Set(bones)
  const screen = new Map<number, { point: Vec2; radius: number } | null>()
  const map = mapperFor(context, camera.get_viewport())
  // Window pixels per viewport unit (the mapping may scale).
  const origin = map({ x: 0, y: 0 })
  const unit = map({ x: 1, y: 0 })
  const viewportToWindowScale = Math.hypot(unit.x - origin.x, unit.y - origin.y)
  const parents = parentsOf(skeleton)
  const projector = projectorFor(camera)
  const cameraRight = projector ? null : camera.global_transform.basis.x
  const rightLength = cameraRight ? Math.hypot(cameraRight.x, cameraRight.y, cameraRight.z) || 1 : 1
  const screenOf = (bone: number) => {
    if (screen.has(bone)) return screen.get(bone) ?? null
    const local = skeleton.get_bone_global_pose(bone).origin
    const world = apply3(skeletonTransform, { x: local.x, y: local.y, z: local.z })
    let entry: { point: Vec2; radius: number } | null = null
    if (projector) {
      const projected = projector.project(world)
      if (projected) {
        const radius = radiusOf(bone) * projected.scale * viewportToWindowScale
        entry = { point: map(projected), radius: Math.max(1, radius) + paddingPx }
      }
    } else {
      // Orthographic or frustum cameras: ask the engine.
      const worldVector = new Vector3(world.x, world.y, world.z)
      const center = project(camera, worldVector)
      if (center && cameraRight) {
        const r = radiusOf(bone)
        const edge = project(
          camera,
          new Vector3(
            world.x + (cameraRight.x / rightLength) * r,
            world.y + (cameraRight.y / rightLength) * r,
            world.z + (cameraRight.z / rightLength) * r,
          ),
        )
        const c = map(center)
        const e = edge ? map(edge) : c
        // Padding widens the bone directly: no polygon offset per bone.
        entry = { point: c, radius: Math.max(1, Math.hypot(e.x - c.x, e.y - c.y)) + paddingPx }
      }
    }
    screen.set(bone, entry)
    return entry
  }
  const polygons: Polygon[] = []
  for (const bone of bones) {
    const own = screenOf(bone)
    if (!own) continue
    const parent = parents[bone] ?? -1
    const other = parent >= 0 && selected.has(parent) ? screenOf(parent) : null
    polygons.push(
      other
        ? capsulePolygon(other.point, other.radius, own.point, own.radius, 8)
        : circlePoints(own.point, own.radius, 8),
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

export interface ShapeOutline {
  polygons: Polygon[]
  /** True when the padding is already part of the polygons. */
  padded: boolean
}

/**
 * The nodes a shape reads are all usable. A freed node, or one outside the
 * scene tree (a model that is being replaced leaves the tree before the next
 * Vue update removes its shape), gives an empty shape for that update.
 */
function sourcesInTree(shape: HitShape): boolean {
  switch (shape.kind) {
    case 'control':
      return isNodeInTree(shape.control)
    case 'aabb':
    case 'meshes':
      return isNodeInTree(shape.camera)
    case 'skeleton':
      return isNodeInTree(shape.camera) && isNodeInTree(shape.skeleton)
    case 'alpha':
      return !shape.viewport || isNodeInTree(shape.viewport)
    case 'rect':
    case 'polygon':
      return true
  }
}

/** Polygons of one shape in window pixels (before union). */
export function shapeOutline(context: ShapeContext, shape: HitShape, owner: object, paddingPx: number): ShapeOutline {
  if (!sourcesInTree(shape)) return { polygons: [], padded: true }
  if (shape.kind === 'skeleton') return { polygons: skeletonPolygons(context, shape, paddingPx), padded: true }
  return { polygons: shapePolygons(context, shape, owner), padded: paddingPx <= 0 }
}

/** Polygons of one shape in window pixels, without padding. */
export function shapePolygons(context: ShapeContext, shape: HitShape, owner: object): Polygon[] {
  if (!sourcesInTree(shape)) return []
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
      return skeletonPolygons(context, shape, 0)
    case 'meshes':
      return shape.instances.flatMap((instance) => {
        if (!isNodeInTree(instance) || !instance.is_visible_in_tree()) return []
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
