// Cost of the native boundary in the real runtime (scripts/bench-binding.mjs):
// call shapes of every kind, and the native stages of a 50-bone hit-region
// update of @vue-godot/desktop on recorded outline polygons, with one
// `new Vector2` per point and with the batch conversions.
import * as godot from 'godot'
import outlinePolygons from './outline-polygons.mjs'

const {
  Callable,
  Geometry2D,
  Node,
  PackedVector2Array,
  Time,
  Transform3D,
  Vector2,
  Vector3,
} = godot

const RESULT_MARKER = '[godot-js-runtime-binding-bench]'
const SAMPLES = 12
const CALLS = 100000
const results = {}

const now = () => Number(Time.get_ticks_usec()) / 1000

function measure(name, unit, operations, run) {
  const scale = unit === 'ns' ? 1e6 : 1e3
  const samples = []
  for (let sample = 0; sample < SAMPLES; sample++) {
    const started = now()
    run()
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
  const transform = new Transform3D()
  const callable = Callable.create((value) => value + 1)
  let sink = 0
  measure('call.number_arguments', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += godot.maxf(index, 1)
  })
  measure('call.string_argument', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      sink += node.has_meta('missing') ? 1 : 0
  })
  measure('call.returns_string_name', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.get_name() ? 1 : 0
  })
  measure('call.object_argument', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      sink += node.is_ancestor_of(other) ? 1 : 0
  })
  // An object argument with a Variant argument that takes the general
  // conversion. The value does not change, so the setter returns early.
  measure('call.object_and_variant_arguments', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      sink += godot.ClassDB.class_set_property(other, 'process_priority', 1)
  })
  measure('call.no_arguments', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.get_child_count()
  })
  measure('property.read_string_name', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.name ? 1 : 0
  })
  measure('property.read_number', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.process_priority
  })
  measure('property.write_number', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      node.process_priority = index & 7
  })
  measure('callable.call_into_javascript', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += callable.call(index)
  })
  measure('builtin.new_vector3', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      sink += new Vector3(index, 1, 2).x
  })
  measure('builtin.member_chain', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += transform.origin.x
  })
  const OBJECTS = 5000
  measure('object.new_and_free', 'ns', OBJECTS, () => {
    for (let index = 0; index < OBJECTS; index++) new Node().free()
  })
  node.free()
  return sink
}

// The native stages of a hit-region update, as region.ts and polygon.ts of
// @vue-godot/desktop does them (PR #35 at a7f03d1: toPacked, outersOf,
// boundsOf, boundsOverlap, unionPieces and toList copied without types;
// readPacked without its per-point fallback), and the same stages with
// PackedVector2Array.fromTypedArray / toFloat32Array.
function boundsOf(polygon) {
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

function boundsOverlap(a, b, margin = 0) {
  return (
    a.minX - margin <= b.maxX &&
    b.minX - margin <= a.maxX &&
    a.minY - margin <= b.maxY &&
    b.minY - margin <= a.maxY
  )
}

function unionPieces(pieces, merge) {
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
            bounds: {
              minX: Math.min(a.minX, b.minX),
              minY: Math.min(a.minY, b.minY),
              maxX: Math.max(a.maxX, b.maxX),
              maxY: Math.max(a.maxY, b.maxY),
            },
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

function toList(value) {
  if (Array.isArray(value)) return value
  if (typeof value !== 'object' || value === null) return []
  const record = value
  const size = record['size']
  if (typeof size !== 'function') return []
  const count = Math.max(0, Math.trunc(Number(size.call(value))))
  const getter = record['get']
  const items = []
  for (let index = 0; index < count; index++) {
    items.push(
      typeof getter === 'function' ? getter.call(value, index) : record[index],
    )
  }
  return items
}

function outersOf(value) {
  return toList(value).filter(
    (polygon) =>
      polygon.size() >= 3 && !Geometry2D.is_polygon_clockwise(polygon),
  )
}

function toPacked(polygon) {
  return new PackedVector2Array(
    polygon.map((point) => new Vector2(point.x, point.y)),
  )
}

function readPacked(value) {
  const floats = new Float32Array(value.to_byte_array().to_array_buffer())
  const points = []
  for (let i = 0; i + 1 < floats.length; i += 2)
    points.push({ x: floats[i], y: floats[i + 1] })
  return points
}

function toPackedBatch(polygon) {
  const flat = new Float32Array(polygon.length * 2)
  for (let i = 0; i < polygon.length; i++) {
    flat[2 * i] = polygon[i].x
    flat[2 * i + 1] = polygon[i].y
  }
  return PackedVector2Array.fromTypedArray(flat)
}

function readPackedBatch(value) {
  const floats = value.toFloat32Array()
  const points = []
  for (let i = 0; i + 1 < floats.length; i += 2)
    points.push({ x: floats[i], y: floats[i + 1] })
  return points
}

function regionStages(prefix, polygons, pack, read) {
  const UPDATES = 20
  const stages = { pack: [], union: [], read_back: [], total: [] }
  let checksum = 0
  for (let sample = 0; sample < SAMPLES; sample++) {
    const sums = { pack: 0, union: 0, read_back: 0 }
    const started = now()
    for (let update = 0; update < UPDATES; update++) {
      let mark = now()
      const lap = (stage) => {
        const next = now()
        sums[stage] += next - mark
        mark = next
      }
      const pieces = polygons
        .filter((polygon) => polygon.length >= 3)
        .map((polygon) => ({ value: pack(polygon), bounds: boundsOf(polygon) }))
      lap('pack')
      const merged = unionPieces(pieces, (a, b) =>
        outersOf(Geometry2D.merge_polygons(a, b)),
      )
      lap('union')
      const outlines = merged.map((piece) => read(piece.value))
      lap('read_back')
      if (sample === 0 && update === 0) {
        for (const outline of outlines)
          for (const point of outline)
            checksum =
              (checksum * 31 + Math.round(point.x * 8 + point.y * 1024)) %
              1000000007
      }
    }
    stages.total.push(((now() - started) * 1000) / UPDATES)
    for (const stage of Object.keys(sums))
      stages[stage].push((sums[stage] * 1000) / UPDATES)
  }
  for (const [stage, samples] of Object.entries(stages))
    results[`${prefix}.${stage}`] = { unit: 'us', samples }
  return checksum
}

function region() {
  const polygons = outlinePolygons.map((flat) => {
    const points = []
    for (let i = 0; i + 1 < flat.length; i += 2)
      points.push({ x: flat[i], y: flat[i + 1] })
    return points
  })
  const checksum = regionStages(
    'region_vector2',
    polygons,
    toPacked,
    readPacked,
  )
  results['region_vector2.checksum'] = { unit: 'value', samples: [checksum] }
  if (typeof PackedVector2Array.fromTypedArray === 'function') {
    const batchChecksum = regionStages(
      'region_batch',
      polygons,
      toPackedBatch,
      readPackedBatch,
    )
    results['region_batch.checksum'] = {
      unit: 'value',
      samples: [batchChecksum],
    }
  }
}

export default class BindingBench extends Node {
  _ready() {
    try {
      boundary(this)
      region()
      const version = godot.Engine.get_version_info()
      console.log(
        `${RESULT_MARKER} ${JSON.stringify({ godot: `${version.major}.${version.minor}.${version.patch}`, results })}`,
      )
    } catch (error) {
      console.log(`${RESULT_MARKER} FAILED ${error} ${error && error.stack}`)
    }
    this.get_tree().quit()
  }
}
