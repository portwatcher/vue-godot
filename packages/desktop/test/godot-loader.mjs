// Node loader hook: resolves 'godot' to an in-memory fake engine for unit
// tests of @vue-godot/desktop. Tests configure it through globalThis.__godot.
const GODOT_MOCK_URL = 'mock:godot'

export function resolve(specifier, context, nextResolve) {
  if (specifier === 'godot') return { url: GODOT_MOCK_URL, shortCircuit: true }
  return nextResolve(specifier, context)
}

const source = String.raw`
import { createHash, randomBytes } from 'node:crypto'

const state = (globalThis.__godot ??= {})
let nextInstanceId = 1

// godot-js-runtime 0.1.0+ exports GDExtension singletons from the godot module.
export let VueGodotDesktop = undefined
export function setExtensionSingleton(name, value) {
  if (name !== 'VueGodotDesktop') throw new Error('fake godot module: unknown extension ' + name)
  VueGodotDesktop = value
}

export function resetGodot() {
  for (const key of Object.keys(state)) delete state[key]
  VueGodotDesktop = undefined
  Object.assign(state, {
    singletons: {},
    display: {
      name: 'macOS',
      features: new Set([3, 22, 27]),
      screens: [
        { position: [0, 0], size: [3456, 2234], usable: [0, 76, 3456, 2158], scale: 2, dpi: 144 },
      ],
      maxScale: 2,
      primary: 0,
      mouse: { x: 0, y: 0 },
      // The buttons that the system says are down, and those whose events Godot had.
      buttons: 0,
      inputButtons: 0,
      drags: [],
      modes: {},
      indicators: {},
      nextIndicator: 1,
      foreground: [],
      transparency: true,
      // Left, top, right and bottom around the content of a window with a title bar, in pixels.
      decorations: [0, 0, 0, 0],
    },
    project: {},
    features: new Set(['macos', 'editor', 'debug', 'pc']),
    env: {},
    files: {},
    menus: {},
    nextRid: 1,
    tcp: { listening: null, queue: [], stopped: false, port: 54321 },
    ticksUsec: 0,
    engine: { max_fps: 0 },
    os: { low_processor_usage_mode: false },
    rendering: { render_loop_enabled: true },
    tree: null,
  })
}
resetGodot()

export class FakeSignal {
  constructor() { this.callables = [] }
  connect(callable) { this.callables.push(callable) }
  disconnect(callable) { this.callables = this.callables.filter((entry) => entry !== callable) }
  emit(...args) { for (const callable of [...this.callables]) callable.call(...args) }
  get count() { return this.callables.length }
}

export class Callable {
  static create(fn) { return { __fn: fn } }
  constructor(value) { this.fn = value && value.__fn ? value.__fn : value }
  call(...args) { return this.fn(...args) }
}

class GodotObject {
  constructor() { this.__id = nextInstanceId++; this.__meta = {} }
  static is_instance(value) { return value instanceof this }
  get_instance_id() { return this.__id }
  has_meta(name) { return name in this.__meta }
  get_meta(name) { return this.__meta[name] }
  set_meta(name, value) { this.__meta[name] = value }
  add_user_signal(name) { (this.__signals ??= {})[name] = new FakeSignal() }
  has_signal(name) { return name in (this.__signals ?? {}) }
  connect(name, callable) { this.__signals[name].connect(callable) }
  disconnect(name, callable) { this.__signals[name].disconnect(callable) }
  emit_signal(name, ...args) { this.__signals[name].emit(...args) }
}

export class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y } }
export class Vector2i { constructor(x = 0, y = 0) { this.x = x; this.y = y } }
export class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z } }
export class Rect2 { constructor(x = 0, y = 0, w = 0, h = 0) { this.position = new Vector2(x, y); this.size = new Vector2(w, h) } }
export class Rect2i { constructor(x = 0, y = 0, w = 0, h = 0) { this.position = new Vector2i(x, y); this.size = new Vector2i(w, h) } }
export class Transform2D {
  constructor(scale = 1, ox = 0, oy = 0) { this.x = new Vector2(scale, 0); this.y = new Vector2(0, scale); this.origin = new Vector2(ox, oy) }
}
export class Transform3D {
  constructor() { this.basis = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) }; this.origin = new Vector3() }
}
export class AABB { constructor(position = new Vector3(), size = new Vector3()) { this.position = position; this.size = size } }
export class PackedVector2Array {
  constructor(items = []) { this.items = [...items] }
  // godot-js-runtime 0.2.0 batch conversions; state.noBatchPacking stands in for 0.1.0.
  static get fromTypedArray() {
    if (state.noBatchPacking) return undefined
    return (values) => {
      state.batchPacks = (state.batchPacks ?? 0) + 1
      const items = []
      for (let i = 0; i + 1 < values.length; i += 2) items.push(new Vector2(values[i], values[i + 1]))
      return new PackedVector2Array(items)
    }
  }
  get toFloat32Array() {
    if (state.noBatchPacking) return undefined
    return () => {
      state.batchReads = (state.batchReads ?? 0) + 1
      const flat = new Float32Array(this.items.length * 2)
      this.items.forEach((point, index) => { flat[index * 2] = point.x; flat[index * 2 + 1] = point.y })
      return flat
    }
  }
  size() { return this.items.length }
  get(index) { return this.items[index] }
  [Symbol.iterator]() { return this.items[Symbol.iterator]() }
}
export class RID { constructor(id = 0) { this.id = id } }

export class Node extends GodotObject {
  constructor() { super(); this.children = []; this.parent = null; this.process_mode = 0; this.name = '' }
  add_child(child) { child.parent = this; this.children.push(child) }
  remove_child(child) { this.children = this.children.filter((c) => c !== child); child.parent = null }
  get_child_count() { return this.children.length }
  get_child(index) { return this.children[index] ?? null }
  get_parent() { return this.parent }
  queue_free() {}
  // Tests set outOfTree (left the scene tree) or freed.
  is_inside_tree() { return !this.outOfTree && !this.freed }
}
export function is_instance_valid(value) { return value != null && !value.freed }
export class Viewport extends Node {
  constructor() {
    super()
    this.transparent_bg = false
    this.gui_focus_changed = new FakeSignal()
    this.focusOwner = null
    this.hovered = null
    this.finalScale = 1
  }
  get_final_transform() {
    const scale = this.finalScale !== 1 ? this.finalScale : (this.content_scale_factor || 1)
    return new Transform2D(scale)
  }
  gui_get_focus_owner() { return this.focusOwner }
  gui_get_hovered_control() { return this.hovered }
  gui_release_focus() {
    const owner = this.focusOwner
    this.focusOwner = null
    owner?._onFocusExit()
  }
  focus(control) {
    if (control === this.focusOwner) return
    const prev = this.focusOwner
    this.focusOwner = control
    prev?._onFocusExit()
    this.gui_focus_changed.emit(control)
    // Mirror Godot Viewport::_gui_control_grab_focus: NOTIFICATION_FOCUS_ENTER
    // runs unconditionally after gui_focus_changed.
    control?._onFocusEnter()
  }
}
export class SubViewport extends Viewport {}
export class Window extends Viewport {
  constructor() {
    super()
    Object.assign(this, {
      transparent: false, borderless: false, always_on_top: false, unfocusable: false, unresizable: false,
      mouse_passthrough: false, mouse_passthrough_polygon: [], content_scale_factor: 1,
      size: new Vector2i(640, 480), position: new Vector2i(0, 0), visible: true, title: '', windowId: 1,
    })
    this.visibility_changed = new FakeSignal()
    this.close_requested = new FakeSignal()
    this.window_input = new FakeSignal()
    this.focus_entered = new FakeSignal()
    this.focus_exited = new FakeSignal()
    this.size_changed = new FakeSignal()
    this.focusGrabs = 0
    // Whether the window has the keyboard, for has_focus().
    this.focused = true
  }
  get_window_id() { return this.visible ? this.windowId : -1 }
  show() { if (!this.visible) { this.visible = true; this.visibility_changed.emit() } }
  hide() { if (this.visible) { this.visible = false; this.gui_release_focus(); this.visibility_changed.emit() } }
  grab_focus() { this.focusGrabs++ }
  has_focus() { return this.focused }
}
export class Color {
  constructor(r = 0, g = 0, b = 0, a = 1) { this.r = r; this.g = g; this.b = b; this.a = a }
}
export class Control extends Node {
  constructor() {
    super()
    this.size = new Vector2(100, 40)
    this.globalOrigin = new Vector2(0, 0)
    this.visibleInTree = true
    this.focus_entered = new FakeSignal()
    this.focus_exited = new FakeSignal()
    this.tree_exited = new FakeSignal()
    this.resized = new FakeSignal()
    this.item_rect_changed = new FakeSignal()
    this.draw = new FakeSignal()
    this.theme_changed = new FakeSignal()
    this.themeColors = new Map()
    this.themeFontSize = 14
    this.themePadding = { left: 10, right: 10, top: 4, bottom: 4 }
    this.window = null
  }
  get_global_transform() { return new Transform2D(1, this.globalOrigin.x, this.globalOrigin.y) }
  get_global_rect() { return { position: this.globalOrigin, size: this.size } }
  get_viewport() { return this.window }
  get_window() { return this.window }
  is_visible_in_tree() { return this.visibleInTree }
  has_focus() {
    if (this.freed) throw new Error('Attempted to call has_focus on freed instance')
    return this.window?.focusOwner === this
  }
  grab_focus() {
    if (this.freed) throw new Error('Attempted to call grab_focus on freed instance')
    this.window?.focus(this)
  }
  release_focus() {
    if (this.freed) throw new Error('Attempted to call release_focus on freed instance')
    if (this.has_focus()) this.window.gui_release_focus()
  }
  _onFocusEnter() {
    this.focus_entered.emit()
  }
  _onFocusExit() {
    this.focus_exited.emit()
  }
  has_theme_color_override(name) { return this.themeColors.has(name) }
  get_theme_color(name) { return this.themeColors.get(name) ?? new Color(0.2, 0.2, 0.2, 1) }
  add_theme_color_override(name, color) { this.themeColors.set(name, color); this.theme_changed.emit() }
  remove_theme_color_override(name) { this.themeColors.delete(name); this.theme_changed.emit() }
  get_theme_font_size() { return this.themeFontSize }
  get_theme_stylebox() {
    return {
      content_margin_left: this.themePadding.left,
      content_margin_right: this.themePadding.right,
      content_margin_top: this.themePadding.top,
      content_margin_bottom: this.themePadding.bottom,
    }
  }
}
export class BaseButton extends Control {}
export class Range extends Control {}
export class ItemList extends Control {}
export class Tree extends Control {}
export class TabBar extends Control {}
export class TextEdit extends Control {
  constructor() {
    super()
    this.editable = true
  }
}
export class LineEdit extends Control {
  constructor() {
    super()
    this.text = ''
    this.placeholder_text = ''
    this.max_length = 0
    this.editable = true
    this.secret = false
    this.text_changed = new FakeSignal()
    this.text_submitted = new FakeSignal()
    this.editing = false
    this.editCalls = 0
  }
  is_editing() { return this.editing }
  _onFocusEnter() {
    super._onFocusEnter()
    // Mirror Godot LineEdit NOTIFICATION_FOCUS_ENTER -> _edit(): if focus was
    // released synchronously during gui_focus_changed, LineEdit re-grabs focus.
    if (!this.has_focus()) {
      this.grab_focus()
    }
  }
  _onFocusExit() {
    this.editing = false
    super._onFocusExit()
  }
  edit() {
    if (!this.has_focus()) {
      this.grab_focus()
      return
    }
    this.editing = true
    this.editCalls++
  }
}
export class SubViewportContainer extends Control {}
export class Camera3D extends Node {}
export class Skeleton3D extends Node {}
export class GeometryInstance3D extends Node {}
export class Texture2D extends GodotObject {}
export class ImageTexture extends Texture2D { static create_from_image(image) { const t = new ImageTexture(); t.image = image; return t } }
export class Image extends GodotObject {
  static load_from_file(path) { if (!path) return null; const image = new Image(); image.path = path; return image }
  static Interpolation = { INTERPOLATE_NEAREST: 0 }
}
export class BitMap extends GodotObject {}
export class InputEvent extends GodotObject {}
export class InputEventKey extends InputEvent {
  constructor(keycode = 0, pressed = true) { super(); this.keycode = keycode; this.pressed = pressed; this.echo = false }
}
export class InputEventMouseButton extends InputEvent {
  constructor(button_index = 1, pressed = true, x = 0, y = 0, factor = 1) { super(); this.button_index = button_index; this.pressed = pressed; this.position = new Vector2(x, y); this.factor = factor }
}
export class InputEventMouseMotion extends InputEvent {}
export class InputEventPanGesture extends InputEvent {
  constructor(dx = 0, dy = 0, x = 0, y = 0) { super(); this.delta = new Vector2(dx, dy); this.position = new Vector2(x, y) }
}
export class InputEventMagnifyGesture extends InputEvent {
  constructor(factor = 1, x = 0, y = 0) { super(); this.factor = factor; this.position = new Vector2(x, y) }
}

export const ClassDB = { class_exists: () => false }
export class PackedByteArray {}
export const instance_from_id = () => null

export class SceneTree extends GodotObject {
  constructor() { super(); this.root = new Window(); this.root.windowId = 0; this.process_frame = new FakeSignal() }
}

export const ResourceLoader = {
  load(path) { const texture = new Texture2D(); texture.path = path; return texture },
}

export const Engine = {
  has_singleton(name) { return name in state.singletons },
  get_singleton(name) { return state.singletons[name] ?? null },
  get_main_loop() { return state.tree },
  get max_fps() { return state.engine.max_fps },
  set max_fps(value) { state.engine.max_fps = value },
}

export const OS = {
  has_feature(name) { return state.features.has(name) },
  SystemDir: { SYSTEM_DIR_DOCUMENTS: 2, SYSTEM_DIR_DOWNLOADS: 3 },
  get_system_dir(dir) { return dir === 3 ? '/home/Downloads' : '/home/Documents' },
  get_environment(name) { return state.env[name] ?? '' },
  get_executable_path() { return state.env.__executable ?? '/Applications/Demo.app/Contents/MacOS/Demo' },
  get low_processor_usage_mode() { return state.os.low_processor_usage_mode },
  set low_processor_usage_mode(value) { state.os.low_processor_usage_mode = value },
}

export const RenderingServer = {
  get render_loop_enabled() { return state.rendering.render_loop_enabled },
  set render_loop_enabled(value) { state.rendering.render_loop_enabled = value },
}

export const ProjectSettings = {
  has_setting(name) { return name in state.project },
  get_setting(name, fallback) { return name in state.project ? state.project[name] : fallback },
}

export const Time = {
  get_ticks_usec() { return state.ticksUsec },
  get_ticks_msec() { return Math.floor(state.ticksUsec / 1000) },
}

export class FileAccess {
  static ModeFlags = { READ: 1, WRITE: 2 }
  static file_exists(path) { return path in state.files }
  static get_file_as_string(path) { return state.files[path] ?? '' }
  static get_size(path) { return path in state.files ? state.files[path].length : -1 }
  static get_modified_time() { return 1700000000 }
  static open(path) {
    return { store_string(text) { state.files[path] = text }, close() {} }
  }
}
export class DirAccess {
  static make_dir_recursive_absolute() { return 0 }
  static remove_absolute(path) { delete state.files[path]; return 0 }
  static dir_exists_absolute() { return false }
  static copy_absolute(from, to) { if (!(from in state.files)) return 7; state.files[to] = state.files[from]; return 0 }
}

function screen(index) { return state.display.screens[index] }
/** The Window node that has the OS window. */
function windowNode(id) {
  const find = (node) => (node instanceof Window && node.get_window_id() === id ? node : node.children.map(find).find(Boolean))
  return find(state.tree.root)
}
const decorations = (id) => (windowNode(id).borderless ? [0, 0, 0, 0] : state.display.decorations)
export class DisplayServer {
  static Feature = { FEATURE_MOUSE: 3, FEATURE_STATUS_INDICATOR: 22, FEATURE_NATIVE_DIALOG_FILE: 25, FEATURE_WINDOW_DRAG: 27 }
  static FileDialogMode = { FILE_DIALOG_MODE_OPEN_FILE: 0, FILE_DIALOG_MODE_OPEN_FILES: 1, FILE_DIALOG_MODE_SAVE_FILE: 4 }
  static INVALID_WINDOW_ID = -1
  static HandleType = { WINDOW_HANDLE: 1 }
  static WindowMode = { WINDOW_MODE_WINDOWED: 0, WINDOW_MODE_MINIMIZED: 1, WINDOW_MODE_MAXIMIZED: 2 }
  static WindowFlags = { WINDOW_FLAG_POPUP: 5 }
  static WindowEvent = {}
  static get_name() { return state.display.name }
  static has_feature(feature) { return state.display.features.has(feature) }
  static get_screen_count() { return state.display.screens.length }
  static get_primary_screen() { return state.display.primary }
  static screen_get_max_scale() { return state.display.maxScale }
  static screen_get_position(i) { return new Vector2i(...screen(i).position) }
  static screen_get_size(i) { return new Vector2i(...screen(i).size) }
  static screen_get_usable_rect(i) { const u = screen(i).usable; return new Rect2i(u[0], u[1], u[2], u[3]) }
  static screen_get_scale(i) { return screen(i).scale }
  static screen_get_dpi(i) { return screen(i).dpi }
  static window_get_native_handle(type, id) { return state.display.nativeHandles?.[id] ?? (1000 + id) }
  static window_get_position(id = 0) { return windowNode(id).position }
  static window_get_size(id = 0) { return windowNode(id).size }
  static window_get_position_with_decorations(id = 0) {
    const { position } = windowNode(id), [left, top] = decorations(id)
    return new Vector2i(position.x - left, position.y - top)
  }
  static window_get_size_with_decorations(id = 0) {
    const { size } = windowNode(id), [left, top, right, bottom] = decorations(id)
    return new Vector2i(size.x + left + right, size.y + top + bottom)
  }
  static window_start_drag(id) { state.display.drags.push(id) }
  static window_get_mode(id) { return state.display.modes[id] ?? 0 }
  static window_set_mode(mode, id = 0) { state.display.modes[id] = mode }
  static window_move_to_foreground(id = 0) { state.display.foreground.push(id) }
  static window_is_focused(id = 0) { return state.display.focusedWindow === undefined || state.display.focusedWindow === id }
  static window_get_flag(flag, id = 0) { return flag === 5 && Boolean(state.display.popups?.includes(id)) }
  static get_window_list() { return [0, ...(state.display.windowIds ?? [])] }
  static file_dialog_show(...values) { state.display.dialogs = [...(state.display.dialogs ?? []), values]; return state.display.dialogError ?? 0 }
  static mouse_get_button_state() { return state.display.buttons }
  static mouse_get_position() { return new Vector2i(state.display.mouse.x, state.display.mouse.y) }
  static is_window_transparency_available() { return state.display.transparency }
  static create_status_indicator(icon, tooltip, callback) {
    const id = state.display.nextIndicator++
    state.display.indicators[id] = { icon, tooltip, callback, menu: null }
    return id
  }
  static status_indicator_set_menu(id, rid) { state.display.indicators[id].menu = rid }
  static status_indicator_set_icon(id, icon) { state.display.indicators[id].icon = icon }
  static status_indicator_set_tooltip(id, tooltip) { state.display.indicators[id].tooltip = tooltip }
  static status_indicator_get_rect(id) { return state.display.indicators[id]?.rect ?? new Rect2(1800, 0, 44, 44) }
  static delete_status_indicator(id) { delete state.display.indicators[id] }
}

export class NativeMenu {
  static create_menu() { const rid = new RID(state.nextRid++); state.menus[rid.id] = { items: [], freed: false, opened: false }; return rid }
  static menu(rid) { return state.menus[rid.id] }
  static add_item(rid, label, callback, keyCallback, tag, accelerator) {
    const items = NativeMenu.menu(rid).items
    items.push({ kind: 'item', label, callback, tag, accelerator, checked: false, disabled: false })
    return items.length - 1
  }
  static add_check_item(rid, label, callback, keyCallback, tag, accelerator) {
    const items = NativeMenu.menu(rid).items
    items.push({ kind: 'check', label, callback, tag, accelerator, checked: false, disabled: false })
    return items.length - 1
  }
  static add_separator(rid) { NativeMenu.menu(rid).items.push({ kind: 'separator' }); return NativeMenu.menu(rid).items.length - 1 }
  static add_submenu_item(rid, label, submenu, tag) {
    const items = NativeMenu.menu(rid).items
    items.push({ kind: 'submenu', label, submenu, tag, disabled: false })
    return items.length - 1
  }
  static set_item_checked(rid, index, checked) { NativeMenu.menu(rid).items[index].checked = checked }
  static set_item_disabled(rid, index, disabled) { NativeMenu.menu(rid).items[index].disabled = disabled }
  static clear(rid) { NativeMenu.menu(rid).items = [] }
  static free_menu(rid) { NativeMenu.menu(rid).freed = true }
  static is_opened(rid) { return NativeMenu.menu(rid).opened }
  static set_popup_close_callback(rid, callback) { NativeMenu.menu(rid).onClose = callback }
  static set_popup_open_callback(rid, callback) { NativeMenu.menu(rid).onOpen = callback }
}

function boundsOf(points) {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y)
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }
}
function rect(b) { return new PackedVector2Array([new Vector2(b.minX, b.minY), new Vector2(b.maxX, b.minY), new Vector2(b.maxX, b.maxY), new Vector2(b.minX, b.maxY)]) }
// Rectangle geometry is enough to test the orchestration; Godot's Clipper is
// exercised by the stock-Godot smoke.
export const Geometry2D = {
  PolyJoinType: { JOIN_SQUARE: 0, JOIN_ROUND: 1, JOIN_MITER: 2 },
  merge_polygons(a, b) {
    const pa = [...a], pb = [...b]
    const ba = boundsOf(pa), bb = boundsOf(pb)
    const overlap = ba.minX <= bb.maxX && bb.minX <= ba.maxX && ba.minY <= bb.maxY && bb.minY <= ba.maxY
    if (!overlap) return [new PackedVector2Array(pa), new PackedVector2Array(pb)]
    return [rect({ minX: Math.min(ba.minX, bb.minX), minY: Math.min(ba.minY, bb.minY), maxX: Math.max(ba.maxX, bb.maxX), maxY: Math.max(ba.maxY, bb.maxY) })]
  },
  is_polygon_clockwise() { return false },
  offset_polygon(polygon, delta) {
    const b = boundsOf([...polygon])
    return [rect({ minX: b.minX - delta, minY: b.minY - delta, maxX: b.maxX + delta, maxY: b.maxY + delta })]
  },
}

class ByteArray {
  constructor(bytes) { this.bytes = bytes }
  size() { return this.bytes.byteLength }
  to_array_buffer() { return this.bytes.buffer.slice(this.bytes.byteOffset, this.bytes.byteOffset + this.bytes.byteLength) }
}

export class StreamPeerTCP extends GodotObject {
  static Status = { STATUS_NONE: 0, STATUS_CONNECTING: 1, STATUS_CONNECTED: 2, STATUS_ERROR: 3 }
  constructor(request = '') {
    super()
    this.incoming = Buffer.from(request, 'utf-8')
    this.sent = []
    this.connected = true
  }
  poll() { return 0 }
  get_status() { return this.connected ? 2 : 0 }
  get_available_bytes() { return this.incoming.length }
  get_data(count) {
    const chunk = this.incoming.subarray(0, count)
    this.incoming = this.incoming.subarray(count)
    return [0, new ByteArray(new Uint8Array(chunk))]
  }
  put_data(bytes) { this.sent.push(Buffer.from(bytes).toString('utf-8')); return 0 }
  disconnect_from_host() { this.connected = false }
  get response() { return this.sent.join('') }
}

export class TCPServer extends GodotObject {
  listen(port, host) {
    if (state.tcp.failListen) return 2
    state.tcp.listening = { port: port || state.tcp.port, host }
    return 0
  }
  get_local_port() { return state.tcp.listening?.port ?? 0 }
  is_connection_available() { return state.tcp.queue.length > 0 }
  take_connection() { return state.tcp.queue.shift() ?? null }
  stop() { state.tcp.stopped = true; state.tcp.listening = null }
}

export class CryptoKey {}
export class Crypto {
  generate_random_bytes(size) { return new ByteArray(new Uint8Array(randomBytes(size))) }
}
export class HashingContext {
  static HashType = { HASH_MD5: 0, HASH_SHA1: 1, HASH_SHA256: 2 }
  start(type) { this.hash = createHash(type === 1 ? 'sha1' : type === 2 ? 'sha256' : 'md5'); return 0 }
  update(chunk) { const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk); if (!bytes.byteLength) return 1; this.hash.update(bytes); return 0 }
  finish() { return new ByteArray(new Uint8Array(this.hash.digest())) }
}

// Imported by other workspace packages; unused by these tests.
export class AudioEffectCapture extends GodotObject {}
export class AudioStreamMicrophone extends GodotObject {}
export class AudioStreamPlayer extends Node {}
export const AudioServer = { get_input_device_list() { return [] } }
export const Input = { get_mouse_button_mask() { return state.display.inputButtons } }
export class HTTPClient extends GodotObject {}
export class WebSocketPeer extends GodotObject {}
export class StreamPeerTLS extends GodotObject {}
export const TLSOptions = { client() { return {} } }
`

export function load(url, context, nextLoad) {
  if (url === GODOT_MOCK_URL) return { format: 'module', shortCircuit: true, source }
  return nextLoad(url, context)
}
