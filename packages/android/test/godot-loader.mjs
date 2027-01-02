// Node loader hook: resolves 'godot' to a small fake engine.
const GODOT_MOCK_URL = 'mock:godot'

export function resolve(specifier, context, nextResolve) {
  if (specifier === 'godot') return { url: GODOT_MOCK_URL, shortCircuit: true }
  return nextResolve(specifier, context)
}

const source = String.raw`
const state = (globalThis.__godot ??= {})

export class FakeSignal {
  listeners = []
  connect(callable) { this.listeners.push(callable) }
  disconnect(callable) { this.listeners = this.listeners.filter((entry) => entry !== callable) }
  emit(...args) { for (const listener of [...this.listeners]) listener.handler(...args) }
}
export const instance_from_id = () => null
export class Callable {
  constructor(from) { this.handler = from.handler }
  static create(handler) { return { handler } }
}
export class SceneTree {
  quit_on_go_back = true
  process_frame = new FakeSignal()
  /** The timers that run; a test ends them itself. */
  timers = []
  create_timer(seconds) {
    const timer = { seconds, timeout: new FakeSignal() }
    this.timers.push(timer)
    return timer
  }
  root = {
    children: [],
    add_child(child) { this.children.push(child) },
    size: { x: 1080, y: 2400 },
    scale: 1,
    margin: 0,
    size_changed: new FakeSignal(),
    mouse_entered: new FakeSignal(),
    mouse_exited: new FakeSignal(),
    focus_entered: new FakeSignal(),
    focus_exited: new FakeSignal(),
    close_requested: new FakeSignal(),
    go_back_requested: new FakeSignal(),
    dpi_changed: new FakeSignal(),
    titlebar_changed: new FakeSignal(),
    get_final_transform() {
      return { x: { x: this.scale, y: 0 }, y: { x: 0, y: this.scale }, origin: { x: 0, y: this.margin } }
    },
    get_visible_rect() {
      return { size: { x: this.size.x / this.scale, y: (this.size.y - 2 * this.margin) / this.scale } }
    },
  }
}
export function resetGodot() {
  for (const key of Object.keys(state)) delete state[key]
  Object.assign(state, { os: 'Android', singletons: {}, settings: {}, tree: new SceneTree(), keyboard: 0, dpi: 420, keys: new Set(), files: {}, removed: [] })
}
resetGodot()

export const ClassDB = { class_exists: () => true }
export class Engine {
  static has_singleton(name) { return name in state.singletons }
  static get_singleton(name) { return state.singletons[name] }
  static get_main_loop() { return state.tree }
}
export class OS {
  static get_name() { return state.os }
  static get_cache_dir() { return '/cache' }
}
export class ProjectSettings {
  static get_setting(name) { return state.settings[name] ?? null }
  static globalize_path(path) { return path.replace('user://', '/data/files/') }
}
export class DirAccess {
  static make_dir_recursive_absolute() {
    return 0
  }

  static remove_absolute(path) { state.removed.push(path); delete state.files[path] }
}
export class FileAccess {
  static ModeFlags = { READ: 1, WRITE: 2 }
  static open(path) {
    return { store_buffer: (data) => { state.files[path] = data; return true }, close() {} }
  }
}
export class Image {
  static Format = { FORMAT_RGBA8: 5 }
  static create_empty(...args) { return Object.assign(new Image(), { data: args }) }
  set_data(...args) { this.data = args }
  copy_from(image) { this.data = image.data }
}
export class ImageTexture {
  calls = []
  set_image(image) { this.calls.push(['set', ...image.data]) }
  update(image) { this.calls.push(['update', ...image.data]) }
}
/** Everything that a video needs to draw. It keeps what was set. */
class Drawn {
  children = []
  add_child(child) { this.children.push(child) }
  queue_free() { this.freed = true }
}
export class Control { static MouseFilter = { MOUSE_FILTER_IGNORE: 2 } }
export class ColorRect extends Drawn {}
export class Shader {}
export class ShaderMaterial {
  values = {}
  set_shader_parameter(name, value) { this.values[name] = value }
  get_rid() { return this }
}
export class ExternalTexture { get_external_texture_id() { return 77 } }
export class SubViewport extends Drawn {
  static UpdateMode = { UPDATE_DISABLED: 0, UPDATE_ONCE: 1 }
  static ClearMode = { CLEAR_MODE_NEVER: 1 }
  size = { x: 0, y: 0 }
  get_texture() { return { of: this } }
}
export class Vector2 { constructor(x, y) { Object.assign(this, { x, y }) } }
export class Vector2i extends Vector2 {}
export class Vector4 { constructor(...values) { this.values = values } }
export class RenderingServer {
  static TextureType = { TEXTURE_TYPE_2D: 0 }
  static get_current_rendering_driver_name() { return state.driver ?? 'opengl3' }
  static texture_create_from_native_handle(_type, _format, handle) { return { handle } }
  static material_set_param(material, name, value) { material.values[name] = value }
  static free_rid(rid) { rid.freed = true }
}
export const Key = { KEY_BACK: 4194376 }
export class Input {
  static is_key_pressed(key) { return state.keys.has(key) }
}
export class DisplayServer {
  static WindowEvent = { WINDOW_EVENT_GO_BACK_REQUEST: 5 }
  static screen_get_dpi() { return state.dpi }
  static virtual_keyboard_get_height() { return state.keyboard }
  static get_display_safe_area() { return { position: { x: 0, y: 100 }, size: { x: 1080, y: 2250 } } }
  static window_get_size() { return { x: 1080, y: 2400 } }
  static window_get_position() { return { x: 0, y: 0 } }
  static screen_get_size() { return { x: 1080, y: 2400 } }
  static screen_get_position() { return { x: 0, y: 0 } }
  static window_is_focused() { return true }
  static get_name() { return 'Android' }
  static Feature = { FEATURE_VIRTUAL_KEYBOARD: 6 }
  static has_feature(feature) { return feature === 6 }
}
`

export function load(url, context, nextLoad) {
  if (url === GODOT_MOCK_URL) return { format: 'module', shortCircuit: true, source }
  return nextLoad(url, context)
}
