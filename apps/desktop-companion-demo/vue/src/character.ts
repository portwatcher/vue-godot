// A small animated character built from code: a Skeleton3D with 14 bones
// and a capsule or sphere mesh attached to each bone. It stands in for any
// rigged 3D model (the click passthrough only sees the skeleton, a camera
// and world-space bounds).
import {
  AABB,
  BoneAttachment3D,
  Camera3D,
  CapsuleMesh,
  Color,
  DirectionalLight3D,
  MeshInstance3D,
  Node3D,
  Quaternion,
  Skeleton3D,
  SphereMesh,
  StandardMaterial3D,
  Transform3D,
  Basis,
  Vector3,
} from 'godot'

interface BoneSpec {
  name: string
  parent: string | null
  /** Rest offset from the parent bone, metres. */
  offset: [number, number, number]
  /** Mesh: capsule radius/height along +Y from the bone, or a sphere. */
  mesh: { kind: 'capsule'; radius: number; height: number } | { kind: 'sphere'; radius: number }
  /** Hit radius around the bone, metres. */
  hitRadius: number
}

const BONES: BoneSpec[] = [
  { name: 'hips', parent: null, offset: [0, 0.9, 0], mesh: { kind: 'sphere', radius: 0.14 }, hitRadius: 0.15 },
  { name: 'spine', parent: 'hips', offset: [0, 0.15, 0], mesh: { kind: 'capsule', radius: 0.13, height: 0.36 }, hitRadius: 0.15 },
  { name: 'chest', parent: 'spine', offset: [0, 0.2, 0], mesh: { kind: 'capsule', radius: 0.15, height: 0.32 }, hitRadius: 0.16 },
  { name: 'neck', parent: 'chest', offset: [0, 0.2, 0], mesh: { kind: 'capsule', radius: 0.05, height: 0.12 }, hitRadius: 0.07 },
  { name: 'head', parent: 'neck', offset: [0, 0.12, 0], mesh: { kind: 'sphere', radius: 0.13 }, hitRadius: 0.15 },
  { name: 'upper_arm.l', parent: 'chest', offset: [0.2, 0.12, 0], mesh: { kind: 'capsule', radius: 0.045, height: 0.3 }, hitRadius: 0.06 },
  { name: 'forearm.l', parent: 'upper_arm.l', offset: [0, -0.28, 0], mesh: { kind: 'capsule', radius: 0.04, height: 0.28 }, hitRadius: 0.06 },
  { name: 'upper_arm.r', parent: 'chest', offset: [-0.2, 0.12, 0], mesh: { kind: 'capsule', radius: 0.045, height: 0.3 }, hitRadius: 0.06 },
  { name: 'forearm.r', parent: 'upper_arm.r', offset: [0, -0.28, 0], mesh: { kind: 'capsule', radius: 0.04, height: 0.28 }, hitRadius: 0.06 },
  { name: 'thigh.l', parent: 'hips', offset: [0.09, -0.05, 0], mesh: { kind: 'capsule', radius: 0.065, height: 0.42 }, hitRadius: 0.08 },
  { name: 'shin.l', parent: 'thigh.l', offset: [0, -0.42, 0], mesh: { kind: 'capsule', radius: 0.05, height: 0.42 }, hitRadius: 0.07 },
  { name: 'thigh.r', parent: 'hips', offset: [-0.09, -0.05, 0], mesh: { kind: 'capsule', radius: 0.065, height: 0.42 }, hitRadius: 0.08 },
  { name: 'shin.r', parent: 'thigh.r', offset: [0, -0.42, 0], mesh: { kind: 'capsule', radius: 0.05, height: 0.42 }, hitRadius: 0.07 },
  { name: 'foot.l', parent: 'shin.l', offset: [0, -0.42, 0.04], mesh: { kind: 'sphere', radius: 0.06 }, hitRadius: 0.07 },
]

export interface Character {
  root: Node3D
  camera: Camera3D
  skeleton: Skeleton3D
  /** One mesh per bone, each with its material in `material_override`. */
  meshes: MeshInstance3D[]
  hitRadius(bone: number): number
  /** World-space bounds of the character (all bone positions + radii). */
  worldBounds(): AABB
  animate(seconds: number): void
}

function material(color: Color): StandardMaterial3D {
  const value = new StandardMaterial3D()
  value.albedo_color = color
  value.roughness = 0.6
  return value
}

export function createCharacter(): Character {
  const root = new Node3D()
  root.name = 'Companion'
  const skeleton = new Skeleton3D()
  skeleton.name = 'Skeleton3D'
  root.add_child(skeleton)
  const skin = material(new Color(0.98, 0.82, 0.7, 1))
  const cloth = material(new Color(0.27, 0.45, 0.86, 1))
  const indices = new Map<string, number>()
  const meshes: MeshInstance3D[] = []
  for (const spec of BONES) {
    const index = skeleton.add_bone(spec.name)
    indices.set(spec.name, index)
    if (spec.parent) skeleton.set_bone_parent(index, indices.get(spec.parent) ?? -1)
    const rest = new Transform3D(new Basis(), new Vector3(...spec.offset))
    skeleton.set_bone_rest(index, rest)
    skeleton.set_bone_pose_position(index, rest.origin)
    const attachment = new BoneAttachment3D()
    skeleton.add_child(attachment)
    attachment.bone_name = spec.name
    const mesh = new MeshInstance3D()
    if (spec.mesh.kind === 'sphere') {
      const sphere = new SphereMesh()
      sphere.radius = spec.mesh.radius
      sphere.height = spec.mesh.radius * 2
      mesh.mesh = sphere
    } else {
      const capsule = new CapsuleMesh()
      capsule.radius = spec.mesh.radius
      capsule.height = spec.mesh.height
      mesh.mesh = capsule
      // A capsule is symmetric: limbs hang below their bone, the torso grows above it.
      const down = /arm|thigh|shin/.test(spec.name)
      mesh.position = new Vector3(0, ((down ? -1 : 1) * spec.mesh.height) / 2, 0)
    }
    mesh.material_override = /head|neck|forearm/.test(spec.name) ? skin : cloth
    attachment.add_child(mesh)
    meshes.push(mesh)
  }
  const camera = new Camera3D()
  camera.fov = 30
  camera.transform = new Transform3D(new Basis(), new Vector3(0, 0.95, 5.0))
  camera.current = true
  root.add_child(camera)
  const light = new DirectionalLight3D()
  light.transform = new Transform3D(new Basis(new Vector3(1, 0, 0), -0.6).rotated(new Vector3(0, 1, 0), 0.5), new Vector3())
  root.add_child(light)

  const hitRadii = BONES.map((spec) => spec.hitRadius)
  const waveArm = indices.get('upper_arm.l') ?? 0
  const forearm = indices.get('forearm.l') ?? 0
  const spine = indices.get('spine') ?? 0
  const head = indices.get('head') ?? 0

  return {
    root,
    camera,
    skeleton,
    meshes,
    hitRadius: (bone) => hitRadii[bone] ?? 0.06,
    worldBounds() {
      let min = new Vector3(Infinity, Infinity, Infinity)
      let max = new Vector3(-Infinity, -Infinity, -Infinity)
      const global = skeleton.global_transform
      for (let bone = 0; bone < BONES.length; bone++) {
        const local = skeleton.get_bone_global_pose(bone).origin
        const b = global.basis
        const world = new Vector3(
          b.x.x * local.x + b.y.x * local.y + b.z.x * local.z + global.origin.x,
          b.x.y * local.x + b.y.y * local.y + b.z.y * local.z + global.origin.y,
          b.x.z * local.x + b.y.z * local.y + b.z.z * local.z + global.origin.z,
        )
        const r = hitRadii[bone]
        min = new Vector3(Math.min(min.x, world.x - r), Math.min(min.y, world.y - r), Math.min(min.z, world.z - r))
        max = new Vector3(Math.max(max.x, world.x + r), Math.max(max.y, world.y + r), Math.max(max.z, world.z + r))
      }
      return new AABB(min, new Vector3(max.x - min.x, max.y - min.y, max.z - min.z))
    },
    animate(seconds) {
      // Wave the left arm, sway the body, nod the head.
      skeleton.set_bone_pose_rotation(waveArm, new Quaternion(new Vector3(0, 0, 1), 2.2 + Math.sin(seconds * 3) * 0.5))
      skeleton.set_bone_pose_rotation(forearm, new Quaternion(new Vector3(0, 0, 1), 0.4 + Math.sin(seconds * 3 + 1) * 0.3))
      skeleton.set_bone_pose_rotation(spine, new Quaternion(new Vector3(0, 0, 1), Math.sin(seconds * 1.3) * 0.08))
      skeleton.set_bone_pose_rotation(head, new Quaternion(new Vector3(1, 0, 0), Math.sin(seconds * 0.9) * 0.12))
    },
  }
}

/** A chain of `count` bones for measuring the skeleton hit-shape cost. */
export function createBoneChain(count: number): Skeleton3D {
  const skeleton = new Skeleton3D()
  for (let i = 0; i < count; i++) {
    const index = skeleton.add_bone(`b${i}`)
    if (i > 0) skeleton.set_bone_parent(index, i - 1)
    const offset = i === 0 ? new Vector3(-0.6, 0.2, 0) : new Vector3(0.025, 0.03 * Math.sin(i * 0.7), 0)
    skeleton.set_bone_rest(index, new Transform3D(new Basis(), offset))
    skeleton.set_bone_pose_position(index, offset)
  }
  return skeleton
}
