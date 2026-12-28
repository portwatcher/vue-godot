import { ClassDB, GDScript, Node, ResourceLoader } from 'godot'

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
var on_away: Callable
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
	get_window().focus_exited.connect(func(): on_away.call())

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

# Godot shows a touch, a gesture or a wheel to the control under it and then goes on with it.
func is_covered(at: Vector2, parent: Node) -> bool:
	for child in parent.get_children(true):
		if child is Viewport or ((child is CanvasItem or child is CanvasLayer) and not child.visible):
			continue
		if child is Control:
			var local: Vector2 = child.get_global_transform_with_canvas().affine_inverse() * at
			if Rect2(Vector2.ZERO, child.size).has_point(local):
				# A page of @vue-godot/dom is one control, and can have places without content.
				if (child.mouse_filter == Control.MOUSE_FILTER_STOP
						and (not child.has_method("covers") or child.covers(local))):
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

# With more 2D nodes than this, to ask each of them would cost more than to draw.
const MANY := 200
const MOVING_TEXTURES := ["ViewportTexture", "CameraTexture", "ExternalTexture", "Texture2DRD"]

var target: GeometryInstance3D
var viewport: SubViewport
var notifier: VisibleOnScreenNotifier3D
var always := false:
	set(on):
		always = on
		set_process(on)
var changed := true
var was_moving := false
var drawn := 0

# Godot does not tell each change of a picture. These are asked in each frame:
# where a 2D node or a layer was,
var places := {}
var canvas_place := Transform2D()
# how many seconds the last particles live,
var particles := {}
# and what else can move, with the player, the container, the material or the texture to ask,
# or with true for always.
var moving := {}
# The names of the properties with a texture, for each class.
var texture_names := {}

func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	set_process(always)

func begin(mesh: GeometryInstance3D, content: SubViewport) -> void:
	target = mesh
	viewport = content
	viewport.child_entered_tree.connect(watch)
	viewport.child_exiting_tree.connect(forget)
	for child in viewport.get_children():
		watch_all(child)
	notifier.screen_entered.connect(ask_for_frame)
	RenderingServer.frame_pre_draw.connect(paint)

func end() -> void:
	if is_instance_valid(notifier):
		notifier.screen_entered.disconnect(ask_for_frame)
	RenderingServer.frame_pre_draw.disconnect(paint)
	viewport.child_entered_tree.disconnect(watch)
	viewport.child_exiting_tree.disconnect(forget)
	for child in viewport.get_children():
		forget_all(child)

func mark() -> void:
	changed = true

# After a change that Godot did not tell.
func redraw() -> void:
	changed = true
	look_all(viewport)
	ask_for_frame()

# In its low processor mode Godot draws only after a change, and this counts as one.
func ask_for_frame() -> void:
	RenderingServer.viewport_set_transparent_background(viewport.get_viewport_rid(),
			viewport.transparent_bg)

func _process(_delta: float) -> void:
	if is_seen():
		ask_for_frame()

func watch_all(node: Node) -> void:
	watch(node)
	if node is SubViewport:
		return
	for child in node.get_children(true):
		watch_all(child)

func watch(node: Node) -> void:
	if node == self:
		return
	changed = true
	if node is CanvasItem:
		if not node.draw.is_connected(look):
			node.draw.connect(look.bind(node))
			node.item_rect_changed.connect(mark)
			node.visibility_changed.connect(mark)
			# A page of @vue-godot/dom draws past the signals of Godot.
			if node.has_signal("picture_changed"):
				node.picture_changed.connect(mark)
			look(node)
	elif node is CanvasLayer:
		if not node.visibility_changed.is_connected(mark):
			node.visibility_changed.connect(mark)
			places[node] = place_of(node)
	elif node is AnimationMixer:
		if not node.mixer_applied.is_connected(mark):
			node.mixer_applied.connect(mark)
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

func forget_all(node: Node) -> void:
	forget(node)
	if node is SubViewport:
		return
	for child in node.get_children(true):
		forget_all(child)

func forget(node: Node) -> void:
	changed = true
	places.erase(node)
	particles.erase(node)
	moving.erase(node)
	if node is CanvasItem:
		if node.draw.is_connected(look):
			node.draw.disconnect(look)
			node.item_rect_changed.disconnect(mark)
			node.visibility_changed.disconnect(mark)
			if node.has_signal("picture_changed"):
				node.picture_changed.disconnect(mark)
	elif node is CanvasLayer:
		if node.visibility_changed.is_connected(mark):
			node.visibility_changed.disconnect(mark)
	elif node is AnimationMixer:
		if node.mixer_applied.is_connected(mark):
			node.mixer_applied.disconnect(mark)
	elif node is Window:
		if node.visibility_changed.is_connected(mark):
			node.visibility_changed.disconnect(mark)
			node.visibility_changed.disconnect(keep_inside)
			node.size_changed.disconnect(mark)
	if node.child_entered_tree.is_connected(watch):
		node.child_entered_tree.disconnect(watch)
		node.child_exiting_tree.disconnect(forget)

func look_all(node: Node) -> void:
	for child in node.get_children(true):
		if child is SubViewport:
			continue
		if child is CanvasItem:
			look(child)
		look_all(child)

# Each time that a node draws itself: does its picture go on to change without that?
func look(node: CanvasItem) -> void:
	changed = true
	if node is CPUParticles2D or node is GPUParticles2D:
		if not particles.has(node):
			particles[node] = 0.0
	if node is Node2D and not places.has(node):
		places[node] = place_of(node)
	var why: Variant = moves_by(node)
	if why:
		moving[node] = why
	else:
		moving.erase(node)

func moves_by(node: CanvasItem) -> Variant:
	if has_clock(node.material):
		return node.material
	if node is VideoStreamPlayer or node is SubViewportContainer:
		return node
	if (node is Light2D or node is CanvasModulate or node is MeshInstance2D
			or node is MultiMeshInstance2D or node is TileMapLayer or node is Parallax2D):
		return true
	var type := node.get_class()
	if not texture_names.has(type):
		var names: Array[StringName] = []
		for property in ClassDB.class_get_property_list(type):
			if property.type == TYPE_OBJECT and property.hint_string.begins_with("Texture2D"):
				names.append(property.name)
		texture_names[type] = names
	for property: StringName in texture_names[type]:
		var texture: Variant = node.get(property)
		while texture is AtlasTexture:
			texture = texture.atlas
		if texture is CanvasTexture:
			texture = texture.diffuse_texture
		if texture == null:
			continue
		if texture.is_class("AnimatedTexture"):
			return texture
		if texture.get_class() in MOVING_TEXTURES:
			return true
	return null

func has_clock(material: Material) -> bool:
	if not (material is ShaderMaterial) or material.shader == null:
		return false
	var code: String = material.shader.code
	return code.contains("TIME") or code.contains("#include")

func place_of(node: Node) -> Variant:
	if node is CanvasLayer:
		return node.get_final_transform()
	return [node.transform, node.modulate, node.self_modulate]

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

func is_moving() -> bool:
	var found := has_moved()
	for node in particles:
		if not node.is_visible_in_tree():
			continue
		if node.emitting:
			# A little more, for the last picture without any of them.
			particles[node] = node.lifetime + 0.1
			found = true
		elif particles[node] > 0.0:
			particles[node] -= get_process_delta_time() * node.speed_scale
			found = true
	if found:
		return true
	for node in moving:
		if node.is_visible_in_tree() and goes_on(node, moving[node]):
			return true
	return false

func has_moved() -> bool:
	if places.size() > MANY:
		return true
	var found := false
	if viewport.canvas_transform != canvas_place:
		canvas_place = viewport.canvas_transform
		found = true
	for node in places:
		if node is Node2D and not node.is_visible_in_tree():
			continue
		var place: Variant = place_of(node)
		if place != places[node]:
			places[node] = place
			found = true
	return found

func goes_on(node: CanvasItem, why: Variant) -> bool:
	if why is Material:
		return has_clock(node.material)
	if why is VideoStreamPlayer:
		return why.is_playing() and not why.paused
	if why is SubViewportContainer:
		for child in why.get_children():
			if (child is SubViewport
					and child.render_target_update_mode > SubViewport.UPDATE_ONCE):
				return true
		return false
	if why is Texture2D:
		return not why.pause
	return true

func is_seen() -> bool:
	if (not is_instance_valid(target) or not target.is_inside_tree()
			or not target.is_visible_in_tree()):
		return false
	# One frame late, but it knows the cameras of all the other viewports.
	if notifier.is_on_screen():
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
	var moves := is_moving()
	# Once more after its end, for the last picture.
	if moves or was_moving:
		changed = true
	was_moving = moves
	if not (changed or always) or not is_seen():
		return
	changed = false
	drawn += 1
	viewport.render_target_update_mode = SubViewport.UPDATE_ONCE
`

const compiled = new Map<string, GDScript>()

/**
 * Godot frees no compiled script before it ends. An app that opens again during development has new JavaScript each time,
 * so it takes the script that is still there.
 */
function compiledBefore(source: string, path: string): GDScript | undefined {
  const script = ResourceLoader.get_cached_ref(path) as GDScript | null
  return script?.source_code === source ? script : undefined
}

/** A node with one of the scripts above. */
export function createScriptNode(source: string, name: string): Node {
  const path = `vue-godot://${name}.gd`
  let script = compiled.get(source) ?? compiledBefore(source, path)
  if (script) compiled.set(source, script)
  else {
    if (!ClassDB.class_exists('GDScript')) {
      throw new Error(
        'A 3D screen needs GDScript, and this build of Godot has none. Use an official export template, or build yours with module_gdscript_enabled=yes.',
      )
    }
    script = new GDScript()
    script.source_code = source
    const error = script.reload()
    if (error !== 0) throw new Error(`Godot did not compile the script of a 3D screen (${error}).`)
    script.take_over_path(path)
    compiled.set(source, script)
  }
  const node = new Node()
  node.name = name
  node.set_script(script)
  return node
}
