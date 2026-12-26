import { GDScript, Node } from 'godot'

/**
 * JavaScript of a bundle cannot give a node `_input()` or `_process()`, and a
 * frame in which nothing happens must not run JavaScript. These small scripts
 * do both, and the engine compiles them once.
 */

/** Meta data of a dialog that blocks the rest of its screen. */
export const MODAL_META = 'vue_godot_screen_3d_modal'

/** Hands events to JavaScript: the last node of a viewport, so before the ones of the game. */
export const INPUT_SCRIPT = `extends Node

var on_early: Callable
var on_event: Callable
var on_covered: Callable
var on_aim: Callable
var on_focus: Callable
var typing: SubViewport
var focus_seen := 0
var windows_seen := 0
var camera_seen := Transform3D()
# The interface of the game has the event, and can keep it.
var is_pending := false

func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	process_priority = 1 << 30
	set_process_input(false)

func settle() -> void:
	if is_pending:
		is_pending = false
		on_covered.call()

func _input(event: InputEvent) -> void:
	settle()
	is_pending = (event is InputEventMouse or event is InputEventScreenTouch
			or event is InputEventScreenDrag)
	if on_early.call(event):
		is_pending = false
		get_viewport().set_input_as_handled()

func _unhandled_input(event: InputEvent) -> void:
	is_pending = false
	if (event is InputEventMouse or event is InputEventScreenTouch
			or event is InputEventScreenDrag or event is InputEventGesture):
		if on_event.call(event):
			get_viewport().set_input_as_handled()

func _notification(what: int) -> void:
	if what == NOTIFICATION_WM_MOUSE_EXIT and on_covered.is_valid():
		settle()
		on_covered.call()

# Godot shows a touch or a gesture to the control under it and then goes on with it.
func is_covered(at: Vector2, parent: Node) -> bool:
	for child in parent.get_children(true):
		if child is Viewport or ((child is CanvasItem or child is CanvasLayer) and not child.visible):
			continue
		if child is Control:
			var local: Vector2 = child.get_global_transform_with_canvas().affine_inverse() * at
			if Rect2(Vector2.ZERO, child.size).has_point(local):
				if child.mouse_filter == Control.MOUSE_FILTER_STOP:
					return true
			elif child.clip_contents:
				continue
		if is_covered(at, child):
			return true
	return false

func _process(_delta: float) -> void:
	settle()
	if typing != null:
		var holder := typing.gui_get_focus_owner()
		var id := holder.get_instance_id() if holder != null else 0
		var windows := typing.get_embedded_subwindows().size()
		if id != focus_seen or windows != windows_seen:
			focus_seen = id
			windows_seen = windows
			on_focus.call()
	var camera := get_viewport().get_camera_3d()
	if camera == null:
		return
	var now := camera.get_camera_transform()
	if now != camera_seen:
		camera_seen = now
		on_aim.call()
`

/** Draws a screen when its content has changed and a camera sees it. */
export const PAINTER_SCRIPT = `extends Node

var target: GeometryInstance3D
var viewport: SubViewport
var always := false
var changed := true
var drawn := 0
var moving := {}
var notifier: VisibleOnScreenNotifier3D

func begin(mesh: GeometryInstance3D, content: SubViewport) -> void:
	target = mesh
	viewport = content
	viewport.child_entered_tree.connect(watch)
	viewport.child_exiting_tree.connect(forget)
	for child in viewport.get_children():
		watch_all(child)
	RenderingServer.frame_pre_draw.connect(paint)

func end() -> void:
	RenderingServer.frame_pre_draw.disconnect(paint)

func mark() -> void:
	changed = true

func watch_all(node: Node) -> void:
	watch(node)
	if node is SubViewport:
		return
	for child in node.get_children(true):
		watch_all(child)

func watch(node: Node) -> void:
	changed = true
	if (node is Node2D or node is SubViewportContainer or node is VideoStreamPlayer
			or node is TextureRect):
		moving[node] = true
	if node is CanvasItem:
		if not node.draw.is_connected(mark):
			node.draw.connect(mark)
			node.item_rect_changed.connect(mark)
			node.visibility_changed.connect(mark)
	elif node is Window:
		if not node.visibility_changed.is_connected(mark):
			node.visibility_changed.connect(mark)
			node.visibility_changed.connect(keep_inside.bind(node))
			node.size_changed.connect(mark)
			keep_inside(node)
	if node is SubViewport:
		return
	if not node.child_entered_tree.is_connected(watch):
		node.child_entered_tree.connect(watch)
		node.child_exiting_tree.connect(forget)

func forget(node: Node) -> void:
	changed = true
	moving.erase(node)
	if node is CanvasItem:
		if node.draw.is_connected(mark):
			node.draw.disconnect(mark)
			node.item_rect_changed.disconnect(mark)
			node.visibility_changed.disconnect(mark)
	elif node is Window:
		if node.visibility_changed.is_connected(mark):
			node.visibility_changed.disconnect(mark)
			node.visibility_changed.disconnect(keep_inside.bind(node))
			node.size_changed.disconnect(mark)
	if node.child_entered_tree.is_connected(watch):
		node.child_entered_tree.disconnect(watch)
		node.child_exiting_tree.disconnect(forget)

# Godot finds the window around the screen for a dialog that blocks its parent, so it
# would stop the whole game. Such a dialog blocks its screen instead, see ScreenFocus.
func keep_inside(window: Window) -> void:
	if not window.visible:
		return
	if window.exclusive:
		window.exclusive = false
		window.set_meta("${MODAL_META}", true)
	if (window.initial_position == Window.WINDOW_INITIAL_POSITION_ABSOLUTE
			and window.position == Vector2i.ZERO and not window.popup_window):
		window.move_to_center.call_deferred()

# Nodes that change their picture without a signal.
func is_moving() -> bool:
	for node in moving:
		if node is VideoStreamPlayer:
			if node.is_playing() and not node.paused and node.is_visible_in_tree():
				return true
		elif node is TextureRect:
			if ((node.texture is ViewportTexture or node.texture is CameraTexture)
					and node.is_visible_in_tree()):
				return true
		elif node.is_visible_in_tree():
			return true
	return false

func is_seen() -> bool:
	if not is_instance_valid(target) or not target.is_visible_in_tree():
		return false
	# One frame late, but it knows the cameras of all the other viewports.
	if notifier != null and notifier.is_on_screen():
		return true
	var camera := target.get_viewport().get_camera_3d()
	if camera == null or not (camera.cull_mask & target.layers):
		return false
	var box := target.get_aabb()
	var place := target.global_transform
	for plane: Plane in camera.get_frustum():
		var inside := false
		for corner in 8:
			if not plane.is_point_over(place * box.get_endpoint(corner)):
				inside = true
				break
		if not inside:
			return false
	return true

func paint() -> void:
	if not (changed or always or is_moving()) or not is_seen():
		return
	changed = false
	drawn += 1
	viewport.render_target_update_mode = SubViewport.UPDATE_ONCE
`

const compiled = new Map<string, GDScript>()

/** A node with one of the scripts above. */
export function createScriptNode(source: string, name: string): Node {
  let script = compiled.get(source)
  if (!script) {
    script = new GDScript()
    script.source_code = source
    const error = script.reload()
    if (error !== 0) throw new Error(`Godot did not compile the script of a 3D screen (${error}).`)
    compiled.set(source, script)
  }
  const node = new Node()
  node.name = name
  node.set_script(script)
  return node
}
