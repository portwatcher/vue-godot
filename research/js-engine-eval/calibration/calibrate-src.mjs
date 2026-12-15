// The harness's workload shapes inside the real runtime (godot-js-runtime on
// Godot 4.8, QuickJS-ng): Godot classes instead of the harness's native
// model, and the real @vue-godot/desktop outline code on a real Skeleton3D.
// Built into calibrate.mjs by scripts/calibrate.mjs.
import * as godot from 'godot'
import {
  createShapeContext,
  shapeOutline,
} from '../build/desktop/hit-region/shapes.ts'
import {
  polygonsHash,
  boundsOf,
  unionPieces,
  simplifyPolygon,
  bridgePolygons,
  polygonSignature,
} from '../build/desktop/hit-region/polygon.ts'
import { toList } from '../build/desktop/utils/collections.ts'
import { createApp } from '../../../packages/runtime-tscn/dist/index.js'
import { h, nextTick, ref } from '@vue/runtime-core'

const {
  Node,
  Node3D,
  Skeleton3D,
  Camera3D,
  Time,
  Vector3,
  Transform3D,
  Callable,
} = godot
const SAMPLES = 12
const CALLS = 100000
const results = {}

const now = () => Number(Time.get_ticks_usec()) / 1000
function measure(name, unit, operations, run) {
  const scale = unit === 'ns' ? 1e6 : unit === 'us' ? 1e3 : 1
  const samples = []
  for (let sample = 0; sample < SAMPLES; sample++) {
    const started = now()
    run()
    samples.push(((now() - started) * scale) / operations)
  }
  results[name] = { unit, samples }
}
async function measureAsync(name, unit, operations, run) {
  const scale = unit === 'ns' ? 1e6 : unit === 'us' ? 1e3 : 1
  const samples = []
  for (let sample = 0; sample < SAMPLES; sample++) {
    const started = now()
    await run()
    samples.push(((now() - started) * scale) / operations)
  }
  results[name] = { unit, samples }
}

function boundary(root) {
  const node = new Node()
  node.name = 'bench'
  const other = new Node()
  root.add_child(node)
  node.add_child(other)
  let sink = 0
  measure('boundary.call_number_args', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += godot.maxf(index, 1)
  })
  measure('boundary.call_string_arg', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      sink += node.has_meta('missing') ? 1 : 0
  })
  measure('boundary.method_returning_string', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.get_name() ? 1 : 0
  })
  measure('boundary.property_read_string', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.name ? 1 : 0
  })
  measure('boundary.call_object_arg', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      sink += node.is_ancestor_of(other) ? 1 : 0
  })
  measure('boundary.property_get_number', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.process_priority
  })
  measure('boundary.property_set_number', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      node.process_priority = index & 7
  })
  const callable = Callable.create((value) => value + 1)
  measure('boundary.js_calls_native_calls_js', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += callable.call(index)
  })
  measure('boundary.builtin_create_vector3', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      sink += new Vector3(index, 1, 2).x
  })
  const transform = new Transform3D()
  measure('boundary.builtin_chain_transform_origin_x', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += transform.origin.x
  })
  const OBJECTS = 5000
  measure('boundary.object_create_free', 'ns', OBJECTS, () => {
    for (let index = 0; index < OBJECTS; index++) new Node().free()
  })
  node.queue_free()
  return sink
}

function outline(root) {
  const BONES = 50
  const skeleton = new Skeleton3D()
  for (let bone = 0; bone < BONES; bone++) {
    skeleton.add_bone(`b${bone}`)
    if (bone > 0) skeleton.set_bone_parent(bone, bone % 7 === 0 ? 0 : bone - 1)
    skeleton.set_bone_pose_position(
      bone,
      new Vector3((bone % 5) * 0.04, 0.035, 0),
    )
  }
  const camera = new Camera3D()
  root.add_child(skeleton)
  root.add_child(camera)
  camera.position = new Vector3(0, 0.9, 2.5)
  const window = root.get_tree().root
  const shape = { kind: 'skeleton', camera, skeleton }
  const owner = {}
  const UPDATES = 50
  let frame = 0
  let vertices = 0
  let hash = 0
  measure('outline.50_bones_update', 'us', UPDATES, () => {
    for (let update = 0; update < UPDATES; update++) {
      skeleton.set_bone_pose_rotation(
        1,
        new godot.Quaternion(new Vector3(0, 1, 0), (frame++ % 60) * 0.01),
      )
      const context = createShapeContext(window, 2, frame)
      const result = shapeOutline(context, shape, owner, 4)
      hash ^= polygonsHash(result.polygons, 1)
      vertices += result.polygons.length
    }
  })
  results['outline.polygons_per_update'] = {
    unit: 'count',
    samples: [vertices / (UPDATES * SAMPLES)],
  }
}

// The other stages of one hit-region update, as in compute() and update() of
// packages/desktop/src/hit-region/region.ts at 10e0e72 (toPacked, readPacked
// and outersOf are local there and copied here unchanged).
function toPacked(polygon) {
  return new godot.PackedVector2Array(
    polygon.map((point) => new godot.Vector2(point.x, point.y)),
  )
}
function readPacked(value) {
  const buffer = value.to_byte_array().to_array_buffer()
  const floats = new Float32Array(buffer)
  const points = []
  for (let i = 0; i + 1 < floats.length; i += 2)
    points.push({ x: floats[i], y: floats[i + 1] })
  return points
}
function outersOf(value) {
  return toList(value).filter(
    (polygon) =>
      polygon.size() >= 3 && !godot.Geometry2D.is_polygon_clockwise(polygon),
  )
}

function fullUpdate(root) {
  const BONES = 50
  const skeleton = new Skeleton3D()
  for (let bone = 0; bone < BONES; bone++) {
    skeleton.add_bone(`b${bone}`)
    if (bone > 0) skeleton.set_bone_parent(bone, bone % 7 === 0 ? 0 : bone - 1)
    skeleton.set_bone_pose_position(
      bone,
      new Vector3((bone % 5) * 0.04, 0.035, 0),
    )
  }
  const camera = new Camera3D()
  root.add_child(skeleton)
  root.add_child(camera)
  camera.position = new Vector3(0, 0.9, 2.5)
  const window = root.get_tree().root
  const shape = { kind: 'skeleton', camera, skeleton }
  const owner = {}
  const stages = {
    outline: [],
    hash: [],
    packed: [],
    union: [],
    readback: [],
    bridge: [],
    total: [],
  }
  const UPDATES = 20
  let frame = 0
  for (let sample = 0; sample < SAMPLES; sample++) {
    const sums = {
      outline: 0,
      hash: 0,
      packed: 0,
      union: 0,
      readback: 0,
      bridge: 0,
    }
    const started = now()
    for (let update = 0; update < UPDATES; update++) {
      skeleton.set_bone_pose_rotation(
        1,
        new godot.Quaternion(new Vector3(0, 1, 0), (frame++ % 60) * 0.01),
      )
      let mark = now()
      const lap = (stage) => {
        const next = now()
        sums[stage] += next - mark
        mark = next
      }
      const context = createShapeContext(window, 2, frame)
      const outline = shapeOutline(context, shape, owner, 4)
      lap('outline')
      polygonsHash(outline.polygons, 1)
      lap('hash')
      const pieces = outline.polygons
        .filter((polygon) => polygon.length >= 3)
        .map((polygon) => ({
          value: toPacked(polygon),
          bounds: boundsOf(polygon),
        }))
      lap('packed')
      const merged = unionPieces(pieces, (a, b) =>
        outersOf(godot.Geometry2D.merge_polygons(a, b)),
      )
      lap('union')
      const result = merged.map((piece) =>
        simplifyPolygon(readPacked(piece.value), 0.5),
      )
      lap('readback')
      polygonSignature(bridgePolygons(result), 1)
      lap('bridge')
    }
    stages.total.push(((now() - started) * 1000) / UPDATES)
    for (const stage of Object.keys(sums))
      stages[stage].push((sums[stage] * 1000) / UPDATES)
  }
  for (const [stage, samples] of Object.entries(stages))
    results[`region_update.${stage}`] = { unit: 'us', samples }
  skeleton.queue_free()
  camera.queue_free()
}

async function vue(root) {
  const ROWS = 1000
  const tree = {}
  const mountTree = async () => {
    tree.root = new Node()
    root.add_child(tree.root)
    tree.items = ref(Array.from({ length: ROWS }, (_, index) => index))
    tree.version = ref(0)
    tree.app = createApp({
      setup() {
        return () =>
          h(
            'VBoxContainer',
            null,
            tree.items.value.map((item) =>
              h('Label', { key: item }, `row-${item}-v${tree.version.value}`),
            ),
          )
      },
    })
    tree.app.mount(tree.root)
    await nextTick()
  }
  await measureAsync('vue_godot.mount_1000_rows', 'ms', 1, async () => {
    await mountTree()
    tree.app.unmount()
    await nextTick()
    tree.root.free()
  })
  await mountTree()
  await measureAsync(
    'vue_godot.large_tree_update_1000_rows',
    'ms',
    1,
    async () => {
      tree.items.value = [...tree.items.value].reverse()
      tree.version.value += 1
      await nextTick()
    },
  )
  const PATCHES = 20
  await measureAsync(
    'vue_godot.patch_text_1000_rows',
    'ms',
    PATCHES,
    async () => {
      for (let index = 0; index < PATCHES; index++) {
        tree.version.value += 1
        await nextTick()
      }
    },
  )
}

function json() {
  const rows = []
  let payload = ''
  while (payload.length < 200000) {
    for (let index = 0; index < 50; index++) {
      rows.push({
        id: rows.length,
        name: 'character-' + rows.length,
        title: '角色 ' + rows.length,
        price: rows.length * 1.25,
        tags: ['pet', 'voice'],
        stats: { likes: rows.length * 7, last: null },
      })
    }
    payload = JSON.stringify({ rows })
  }
  let sink = 0
  measure('json.parse_200kB', 'ms', 1, () => {
    sink += JSON.parse(payload).rows.length
  })
  const parsed = JSON.parse(payload)
  measure('json.stringify_200kB', 'ms', 1, () => {
    sink += JSON.stringify(parsed).length
  })
  return sink
}

export default class Calibrate extends Node {
  _ready() {
    const info = godot.ClassDB.instantiate('GodotJavaScriptRuntimeInfo')
    results.runtimeInitializationUs = {
      unit: 'us',
      samples: [Number(info.call('get_initialization_time_usec'))],
    }
    const run = async () => {
      boundary(this)
      outline(this)
      fullUpdate(this)
      await vue(this)
      json()
      const version = godot.Engine.get_version_info()
      console.log(
        `[js-engine-eval-calibration] ${JSON.stringify({ godot: `${version.major}.${version.minor}.${version.patch}`, results })}`,
      )
      this.get_tree().quit()
    }
    run().catch((error) => {
      console.log(
        `[js-engine-eval-calibration] FAILED ${error} ${error && error.stack}`,
      )
      this.get_tree().quit()
    })
  }
}
