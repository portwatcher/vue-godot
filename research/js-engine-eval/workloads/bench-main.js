// The workloads. Runs unchanged in every engine host.
//   host.args = [vueBundlePath, vueNativeBundlePath, outlineBundlePath, samples, only]
// Every result is one line: @@{"name","unit","samples":[...]}
const firstLineMs = host.now()
const [
  vueBundlePath,
  vueNativeBundlePath,
  outlineBundlePath,
  samplesArgument,
  onlyArgument,
] = host.args
const SAMPLES = Number(samplesArgument || 15)
// Optional comma-separated list of groups: boundary,outline,vue,vue_native,json
const ONLY = onlyArgument ? new Set(onlyArgument.split(',')) : null
const enabled = (group) => !ONLY || ONLY.has(group)
const CALLS = 200000

function emit(name, unit, samples) {
  host.print('@@' + JSON.stringify({ name, unit, samples }))
}

// `run` does `operations` operations; a sample is the cost of one of them.
function measureRaw(name, unit, operations, run) {
  const scale = unit === 'ns' ? 1e6 : unit === 'us' ? 1e3 : 1
  const samples = []
  for (let sample = 0; sample < SAMPLES; sample++) {
    const started = host.now()
    run()
    samples.push(((host.now() - started) * scale) / operations)
  }
  emit(name, unit, samples)
}

async function measureAsyncRaw(name, unit, operations, run) {
  return measureAsyncImpl(name, unit, operations, run)
}
const measure = measureRaw

async function measureAsyncImpl(name, unit, operations, run) {
  const scale = unit === 'ns' ? 1e6 : unit === 'us' ? 1e3 : 1
  const samples = []
  for (let sample = 0; sample < SAMPLES; sample++) {
    const prepared = run.prepare ? await run.prepare() : undefined
    const started = host.now()
    await run(prepared)
    samples.push(((host.now() - started) * scale) / operations)
    if (run.cleanup) await run.cleanup(prepared)
  }
  emit(name, unit, samples)
}

function assert(condition, message) {
  if (!condition) throw new Error('assertion failed: ' + message)
}

// --- start-up -------------------------------------------------------------
emit('startup.first_line', 'ms', [firstLineMs - host.t0])
const footprintReady = host.footprint()
let started = host.now()
host.evalFile(outlineBundlePath)
emit('startup.outline_bundle_eval', 'ms', [host.now() - started])
started = host.now()
host.evalFile(vueBundlePath)
emit('startup.vue_bundle_eval', 'ms', [host.now() - started])
const vueModules = globalThis.__vue
started = host.now()
host.evalFile(vueNativeBundlePath)
emit('startup.vue_native_bundle_eval', 'ms', [host.now() - started])
const vueNativeModules = globalThis.__vue
const footprintBundles = host.footprint()

// --- native boundary (shapes of bench:extension-classes) -------------------
function boundary() {
  const node = host.makeNode(1)
  const other = host.makeNode(2)
  let sink = 0
  measure('boundary.call_number_args', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += host.add(index, 1)
  })
  const text = 'hello, world'
  measure('boundary.call_string_arg', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += host.strLen(text)
  })
  measure('boundary.call_string_arg_and_return', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++)
      sink += host.strEcho(text).length
  })
  measure('boundary.method_returning_string', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.getName() ? 1 : 0
  })
  measure('boundary.property_read_string', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.name ? 1 : 0
  })
  measure('boundary.call_object_arg', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.addChild(other)
  })
  measure('boundary.property_get_number', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) sink += node.x
  })
  measure('boundary.property_set_number', 'ns', CALLS, () => {
    for (let index = 0; index < CALLS; index++) node.x = index
  })
  const callback = (value) => value + 1
  measure('boundary.native_calls_js', 'ns', CALLS, () => {
    sink += host.callN(callback, CALLS)
  })
  const OBJECTS = 20000
  measure('boundary.wrapped_object_create', 'ns', OBJECTS, () => {
    for (let index = 0; index < OBJECTS; index++) sink += host.makeNode(index).x
  })
  assert(sink > 0, 'boundary sink')
}

// --- outline projection of @vue-godot/desktop, 50 bones --------------------
function outline() {
  const { createShapeContext, shapeOutline, polygonsHash } =
    globalThis.__outline
  const BONES = 50
  const proto = globalThis.__n.protoNode
  // The skeleton is the native node: one native call per bone pose, then
  // native accessors for .origin and .x/.y/.z, as with Skeleton3D.
  proto.get_bone_global_pose = globalThis.__n.nodeGetPose
  Object.defineProperty(proto, 'global_transform', {
    get: globalThis.__n.nodeTransform,
  })
  proto.get_bone_count = () => BONES
  proto.get_bone_parent = (bone) =>
    bone === 0 ? -1 : bone % 7 === 0 ? 0 : bone - 1
  const skeleton = host.makeNode(0)
  const win = {
    get_instance_id: () => 1,
    get_visible_rect: () => ({ size: { x: 800, y: 600 } }),
    get_final_transform: () => ({
      x: { x: 1, y: 0 },
      y: { x: 0, y: 1 },
      origin: { x: 0, y: 0 },
    }),
  }
  const camera = {
    projection: 0,
    fov: 60,
    keep_aspect: 1,
    near: 0.05,
    get_viewport: () => win,
    get_camera_transform: () => ({
      basis: {
        x: { x: 1, y: 0, z: 0 },
        y: { x: 0, y: 1, z: 0 },
        z: { x: 0, y: 0, z: 1 },
      },
      origin: { x: 0, y: 0, z: 2.5 },
    }),
  }
  const shape = { kind: 'skeleton', camera, skeleton }
  const owner = {}
  const UPDATES = 200
  let frame = 0
  let vertices = 0
  let hashes = 0
  measure('outline.50_bones_update', 'us', UPDATES, () => {
    for (let update = 0; update < UPDATES; update++) {
      skeleton.x = frame++
      const context = createShapeContext(win, 2, frame)
      const result = shapeOutline(context, shape, owner, 4)
      hashes ^= polygonsHash(result.polygons, 1)
      vertices += result.polygons.length
    }
  })
  assert(vertices === BONES * UPDATES * SAMPLES, 'outline polygons ' + vertices)
}

// --- Vue 3 on the runtime-tscn renderer (shapes of bench:performance) ------
// `prefix` is vue (repository JavaScript mock) or vue_native (tree in native
// code, see godot-native-stub.mjs).
async function vue(prefix) {
  const { createApp, h, nextTick, ref, Node, resolveVirtualListRange } =
    globalThis.__vue
  const measureAsync = (name, ...rest) =>
    measureAsyncRaw(prefix + name.slice(3), ...rest)
  const measure = (name, ...rest) => measureRaw(prefix + name.slice(3), ...rest)

  const firstRender = async () => {
    const root = new Node('first-render-root')
    const app = createApp({
      render() {
        return h('PanelContainer', null, [
          h('Label', { text: 'Ready' }),
          h('Label', { text: 'Interactive' }),
        ])
      },
    })
    app.mount(root)
    await nextTick()
    assert(root.children[0].children.length === 2, 'first render')
    app.unmount()
    await nextTick()
  }
  await measureAsync('vue.first_render', 'us', 1, firstRender)

  const ROWS = 1000
  const tree = {}
  const mountTree = async () => {
    tree.root = new Node('large-tree-root')
    tree.items = ref(Array.from({ length: ROWS }, (_, index) => index))
    tree.version = ref(0)
    tree.app = createApp({
      setup() {
        return () =>
          h(
            'VBoxContainer',
            null,
            tree.items.value.map((item) =>
              h(
                'Label',
                { key: item, item },
                `row-${item}-v${tree.version.value}`,
              ),
            ),
          )
      },
    })
    tree.app.mount(tree.root)
    await nextTick()
  }
  const mount = async () => {
    await mountTree()
    tree.app.unmount()
    await nextTick()
  }
  await measureAsync('vue.mount_1000_rows', 'ms', 1, mount)

  await mountTree()
  const update = async () => {
    tree.items.value = [...tree.items.value].reverse()
    tree.version.value += 1
    await nextTick()
  }
  await measureAsync('vue.large_tree_update_1000_rows', 'ms', 1, update)
  assert(tree.root.children[0].children.length === ROWS, 'large tree')

  // One reactive text change in the mounted 1000-row tree: the common
  // per-frame patch in a UI.
  const PATCHES = 50
  const patch = async () => {
    for (let index = 0; index < PATCHES; index++) {
      tree.version.value += 1
      await nextTick()
    }
  }
  await measureAsync('vue.patch_text_1000_rows', 'ms', PATCHES, patch)

  const CYCLES = 200
  const cycles = async () => {
    const root = new Node('repeated-mount-root')
    for (let index = 0; index < CYCLES; index++) {
      const app = createApp({
        render() {
          return h('VBoxContainer', null, [
            h('Label', { text: `cycle-${index}` }),
            h('Label', { text: `value-${index}` }),
          ])
        },
      })
      app.mount(root)
      await nextTick()
      app.unmount()
      await nextTick()
    }
  }
  await measureAsync('vue.mount_unmount_cycle', 'us', CYCLES, cycles)

  const SCROLLS = 20000
  let rendered = 0
  measure('vue.virtual_list_range', 'ns', SCROLLS, () => {
    for (let index = 0; index < SCROLLS; index++) {
      rendered += resolveVirtualListRange({
        itemCount: 100000,
        itemHeight: 44,
        viewportHeight: 720,
        scrollOffset: index * 31,
        overscan: 6,
      }).renderedCount
    }
  })
  assert(rendered > 0, 'virtual list')
  return tree
}

// --- JSON, 200 kB ----------------------------------------------------------
function json() {
  const rows = []
  let seed = 12345
  const random = () =>
    (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  let payload = ''
  while (payload.length < 200000) {
    for (let index = 0; index < 50; index++) {
      rows.push({
        id: rows.length,
        name: 'character-' + rows.length,
        title: '角色 ' + rows.length + ' — "quoted" text\nwith a line break',
        price: Math.round(random() * 100000) / 100,
        online: random() > 0.5,
        tags: ['pet', 'voice', 'model-' + (rows.length % 7)],
        stats: {
          likes: Math.floor(random() * 1e6),
          ratio: random(),
          last: null,
        },
      })
    }
    payload = JSON.stringify({ rows, total: rows.length })
  }
  emit('json.payload_bytes', 'chars', [payload.length])
  let sink = 0
  measure('json.parse_200kB', 'ms', 5, () => {
    for (let index = 0; index < 5; index++)
      sink += JSON.parse(payload).rows.length
  })
  const parsed = JSON.parse(payload)
  measure('json.stringify_200kB', 'ms', 5, () => {
    for (let index = 0; index < 5; index++)
      sink += JSON.stringify(parsed).length
  })
  assert(sink > 0, 'json sink')
}

globalThis.__main = (async () => {
  if (enabled('boundary')) boundary()
  if (enabled('outline')) outline()
  let tree = null
  if (enabled('vue')) {
    globalThis.__vue = vueModules
    tree = await vue('vue')
  }
  if (enabled('vue_native')) {
    globalThis.__vue = vueNativeModules
    tree = await vue('vue_native')
  }
  if (enabled('json')) json()
  // Steady memory: both bundles loaded, a 1000-row tree mounted, after GC.
  host.gc()
  host.gc()
  // Process footprint (phys_footprint) above the figure before the engine
  // was created.
  const base = host.footprintBase
  emit('memory.footprint_runtime_ready', 'MB', [
    (footprintReady - base) / 1048576,
  ])
  emit('memory.footprint_bundles_loaded', 'MB', [
    (footprintBundles - base) / 1048576,
  ])
  emit('memory.footprint_steady', 'MB', [(host.footprint() - base) / 1048576])
  emit('memory.engine_heap_steady', 'MB', [host.heap() / 1048576])
  // Optional: wait for allocators to return free pages (6th argument "settle").
  if (host.args[5] === 'settle') {
    globalThis.__n.tSleep(3000)
    host.gc()
    globalThis.__n.tSleep(1000)
    emit('memory.footprint_settled', 'MB', [
      (host.footprint() - base) / 1048576,
    ])
  }
  emit('memory.live_native_objects', 'count', [host.live()])
  globalThis.__keep = tree
  host.print(
    '@@' + JSON.stringify({ name: 'done', unit: host.engine, samples: [] }),
  )
})()
globalThis.__main.catch((error) => {
  host.print('FAILED ' + error + '\n' + (error && error.stack))
})
