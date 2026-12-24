extends Node
## The second autoload of smoke.mjs: prints what the add-on and Godot do before the app runs.

## Sees each load of a resource that is not in the cache.
class Watcher extends ResourceFormatLoader:
	func _get_recognized_extensions() -> PackedStringArray:
		return ["tscn"]

	func _recognize_path(path: String, _type: StringName) -> bool:
		if path == "res://main.tscn": print("LOAD")
		return false


var _watcher := Watcher.new()


func _init() -> void:
	ResourceLoader.add_resource_format_loader(_watcher, true)
	# The disk is "full" from now on: the note of the trial is written already.
	if OS.has_environment("SMOKE_LOCK"):
		OS.execute("chmod", ["500", ProjectSettings.globalize_path("user://vue_godot_updater")])


func _notification(what: int) -> void:
	if what == NOTIFICATION_PARENTED and ResourceLoader.has_cached("res://main.tscn"): print("EARLY")


func _ready() -> void:
	# smoke.mjs starts the app again itself: the new process would have a window.
	if OS.is_restart_on_exit_set():
		print("RESTART")
		OS.set_restart_on_exit(false)
