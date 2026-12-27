import {
  Mesh,
  PackedVector3Array,
  TriangleMesh,
  Vector3,
  type PackedFloat32Array,
  type PackedInt32Array,
  type PackedVector2Array,
} from 'godot'

/** Three numbers, because Godot vectors cross into the engine for each field. */
export type Triple = readonly [number, number, number]

/** A line in the space of the mesh. `direction` is as long as one meter of the world, so `t` counts meters. */
export interface LocalRay {
  origin: Triple
  direction: Triple
}

export interface SurfaceHit {
  /** Along the ray, in meters of the world. */
  t: number
  /** From 0 to 1 on the picture, from the top left. */
  u: number
  v: number
  /** The triangle of the mesh; 0 on a flat screen. */
  triangle: number
  /** Whether the ray came from the side that shows the picture. */
  front: boolean
}

export interface ScreenSurface {
  hit(ray: LocalRay): SurfaceHit | null
  /** Where a ray meets the endless plane of a triangle, for a drag that leaves the screen. */
  extend(ray: LocalRay, triangle: number): SurfaceHit | null
  /** The place in the space of the mesh; `null` where no part of the picture is. */
  locate(u: number, v: number): Triple | null
}

const subtract = (a: Triple, b: Triple): Triple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Triple, b: Triple): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Triple, b: Triple): Triple => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

export function toTriple(vector: Vector3): Triple {
  return [vector.x, vector.y, vector.z]
}

/** The rectangle of a `QuadMesh`: around the origin, seen from +Z. */
export class FlatSurface implements ScreenSurface {
  constructor(
    private readonly width: number,
    private readonly height: number,
  ) {}

  hit(ray: LocalRay): SurfaceHit | null {
    const hit = this.extend(ray)
    return hit && hit.u >= 0 && hit.u <= 1 && hit.v >= 0 && hit.v <= 1 ? hit : null
  }

  extend({ origin, direction }: LocalRay): SurfaceHit | null {
    const t = -origin[2] / direction[2]
    if (!(t > 0) || !Number.isFinite(t)) return null
    return {
      t,
      u: (origin[0] + direction[0] * t) / this.width + 0.5,
      v: 0.5 - (origin[1] + direction[1] * t) / this.height,
      triangle: 0,
      front: direction[2] < 0,
    }
  }

  locate(u: number, v: number): Triple {
    return [(u - 0.5) * this.width, (0.5 - v) * this.height, 0]
  }
}

interface Barycentric {
  a: number
  b: number
  c: number
}

function weights(at: Triple, a: Triple, b: Triple, c: Triple): Barycentric | null {
  const ab = subtract(b, a)
  const ac = subtract(c, a)
  const ap = subtract(at, a)
  const abab = dot(ab, ab)
  const abac = dot(ab, ac)
  const acac = dot(ac, ac)
  const area = abab * acac - abac * abac
  if (area === 0) return null
  const onB = (acac * dot(ap, ab) - abac * dot(ap, ac)) / area
  const onC = (abab * dot(ap, ac) - abac * dot(ap, ab)) / area
  return { a: 1 - onB - onC, b: onB, c: onC }
}

/** The triangles of one surface of a mesh, with the picture where its UV says. */
export class MeshSurface implements ScreenSurface {
  private readonly positions: Float32Array
  private readonly uvs: Float32Array
  private readonly mesh = new TriangleMesh()

  constructor(mesh: Mesh, surface: number) {
    const arrays = mesh.surface_get_arrays(surface)
    const vertices = arrays[Mesh.ArrayType.ARRAY_VERTEX] as PackedVector3Array | null
    const uvs = arrays[Mesh.ArrayType.ARRAY_TEX_UV] as PackedVector2Array | null
    const indices = arrays[Mesh.ArrayType.ARRAY_INDEX] as PackedInt32Array | null
    if (!vertices || vertices.size() === 0) {
      throw new Error(`Surface ${surface} of the mesh of a 3D screen has no triangles.`)
    }
    if (!uvs || uvs.size() === 0) {
      throw new Error(`Surface ${surface} of the mesh of a 3D screen has no UV.`)
    }
    const place = vertices.toFloat32Array()
    const picture = uvs.toFloat32Array()
    const order = indices && indices.size() > 0 ? indices.toTypedArray() : null
    const count = order ? order.length : place.length / 3
    this.positions = new Float32Array(count * 3)
    this.uvs = new Float32Array(count * 2)
    for (let index = 0; index < count; index++) {
      const from = order ? order[index] : index
      this.positions.set(place.subarray(from * 3, from * 3 + 3), index * 3)
      this.uvs.set(picture.subarray(from * 2, from * 2 + 2), index * 2)
    }
    if (!this.mesh.create_from_faces(PackedVector3Array.fromTypedArray(this.positions))) {
      throw new Error(`Surface ${surface} of the mesh of a 3D screen is not made of triangles.`)
    }
  }

  hit(ray: LocalRay): SurfaceHit | null {
    const { origin, direction } = ray
    const found = this.mesh.intersect_ray(
      new Vector3(...origin),
      new Vector3(...direction).normalized(),
    )
    const triangle: unknown = found.get('face_index')
    if (typeof triangle !== 'number') return null
    const hit = this.extend(ray, triangle)
    // Another picture of a texture that repeats is not the screen.
    return hit && hit.u >= 0 && hit.u <= 1 && hit.v >= 0 && hit.v <= 1 ? hit : null
  }

  extend({ origin, direction }: LocalRay, triangle: number): SurfaceHit | null {
    const [a, b, c] = this.corners(triangle)
    const normal = cross(subtract(b, a), subtract(c, a))
    const slope = dot(normal, direction)
    const t = dot(normal, subtract(a, origin)) / slope
    if (!(t > 0) || !Number.isFinite(t)) return null
    const part = weights(
      [
        origin[0] + direction[0] * t,
        origin[1] + direction[1] * t,
        origin[2] + direction[2] * t,
      ],
      a,
      b,
      c,
    )
    if (!part) return null
    const at = triangle * 6
    const { uvs } = this
    return {
      t,
      u: uvs[at] * part.a + uvs[at + 2] * part.b + uvs[at + 4] * part.c,
      v: uvs[at + 1] * part.a + uvs[at + 3] * part.b + uvs[at + 5] * part.c,
      triangle,
      // The front of a triangle in Godot has its corners clockwise.
      front: slope > 0,
    }
  }

  locate(u: number, v: number): Triple | null {
    const { uvs } = this
    const at: Triple = [u, v, 0]
    for (let triangle = 0; triangle * 6 < uvs.length; triangle++) {
      const from = triangle * 6
      const part = weights(
        at,
        [uvs[from], uvs[from + 1], 0],
        [uvs[from + 2], uvs[from + 3], 0],
        [uvs[from + 4], uvs[from + 5], 0],
      )
      if (!part || Math.min(part.a, part.b, part.c) < -1e-6) continue
      const [a, b, c] = this.corners(triangle)
      const mix = (axis: 0 | 1 | 2): number =>
        a[axis] * part.a + b[axis] * part.b + c[axis] * part.c
      return [mix(0), mix(1), mix(2)]
    }
    return null
  }

  private corners(triangle: number): [Triple, Triple, Triple] {
    const { positions } = this
    const corner = (index: number): Triple => {
      const at = triangle * 9 + index * 3
      return [positions[at], positions[at + 1], positions[at + 2]]
    }
    return [corner(0), corner(1), corner(2)]
  }
}
