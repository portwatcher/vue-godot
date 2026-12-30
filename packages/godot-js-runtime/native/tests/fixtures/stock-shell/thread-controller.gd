extends Node

# Godot frees nodes, scripts and Callables on any thread. QuickJS belongs to the
# main thread, which takes the values back later. The argument names one part,
# because a failure usually ends the process.
const PROBE := "res://thread-probe.mjs"
const COUNT := 400

var failed := false
var probe: Node
var runtime_info := GodotJavaScriptRuntimeInfo.new()

func require_condition(condition: bool, message: String) -> void:
	if not condition:
		failed = true
		push_error("Thread contract failed: %s" % message)

func load_script() -> Script:
	return ResourceLoader.load(PROBE, "", ResourceLoader.CACHE_MODE_IGNORE)

func javascript_language() -> Object:
	for index in Engine.get_script_language_count():
		var language := Engine.get_script_language(index)
		if language.has_method("validate_source"):
			return language
	return null

func on_threads(count: int, task: Callable, on_main: Callable) -> void:
	var group := WorkerThreadPool.add_group_task(task, count, -1, true)
	while not WorkerThreadPool.is_group_task_completed(group):
		on_main.call()
	WorkerThreadPool.wait_for_group_task_completion(group)

func work() -> void:
	probe.call("work")

func settle() -> void:
	await get_tree().process_frame
	await get_tree().process_frame
	runtime_info.collect_garbage()

func free_nodes() -> void:
	var wrappers := runtime_info.get_live_wrapper_count()
	var script: Script = load(PROBE)
	var nodes: Array[Node] = []
	for index in COUNT:
		var node := Node.new()
		node.set_script(script)
		nodes.push_back(node)
	on_threads(COUNT, func(index: int) -> void: nodes[index].free(), work)
	nodes.clear()
	await settle()
	require_condition(
		runtime_info.get_live_wrapper_count() <= wrappers + 8,
		"nodes freed on other threads release their JavaScript objects")

# Each holder has the last reference, which another thread drops.
func free_scripts() -> void:
	var holders: Array = []
	for index in COUNT:
		holders.push_back([load_script()])
	on_threads(COUNT, func(index: int) -> void: (holders[index] as Array).clear(), work)
	await settle()
	var script: Script = load(PROBE)
	require_condition(script.reload(true) == OK, "a reload after scripts were freed on other threads")

func free_callables() -> void:
	var roots := runtime_info.get_live_callback_root_count()
	var holders := (probe.call("make_callables", COUNT) as Array).map(
		func(callable: Callable) -> Array: return [callable])
	require_condition(
		runtime_info.get_live_callback_root_count() >= roots + COUNT, "live Callables")
	on_threads(COUNT, func(index: int) -> void: (holders[index] as Array).clear(), work)
	await settle()
	require_condition(
		runtime_info.get_live_callback_root_count() == roots,
		"Callables freed on other threads release their functions")

func call_methods() -> void:
	on_threads(1, func(_index: int) -> void: probe.call("touch"), func() -> void: pass)
	require_condition(probe.call("touch") == 1, "a call on another thread does not run JavaScript")

# Godot asks for the last error on every thread that reports something. Without a
# lock only ThreadSanitizer sees this part fail; the others fail by themselves.
func read_errors() -> void:
	var language := javascript_language()
	on_threads(
		COUNT * 50,
		func(_index: int) -> void: Engine.capture_script_backtraces(),
		func() -> void:
			language.call("validate_source", "const broken = ;", "res://broken.mjs", true, true, true, true))

func _ready() -> void:
	probe = Node.new()
	probe.set_script(load(PROBE))
	await settle()
	var part: String = OS.get_cmdline_user_args()[0]
	await call(part)
	probe.free()
	if not failed:
		print("[godot-js-runtime] OTHER_THREADS PASS ", part)
	get_tree().quit(1 if failed else 0)
