extends Node

# Drives the parts of the extension smoke that must run outside JavaScript:
# a script reload restarts the JavaScript runtime after the current call.

const TARGET := "res://pet.mjs"
const VERSION_TWO := "res://pet-v2.source"

func fail(message: String) -> void:
	push_error("godot-js-runtime extension reload contract failed: %s" % message)
	get_tree().quit(1)

func _ready() -> void:
	await get_tree().process_frame
	var probe := $ExtensionProbe
	var pet := $Pet
	if probe.call("checks_passed") != true:
		fail("in-process JavaScript checks")
		return
	var source := FileAccess.get_file_as_string(VERSION_TWO)
	var target := FileAccess.open(TARGET, FileAccess.WRITE)
	if source.is_empty() or target == null:
		fail("could not replace the pet script")
		return
	target.store_string(source)
	target = null
	if pet.get_script().reload(true) != OK:
		fail("soft reload")
		return
	await get_tree().process_frame
	await get_tree().process_frame
	if pet.call("generation") != 2:
		fail("reloaded script method")
		return
	if pet.call("describe_self") != "js2:native:scene-pet":
		fail("super call after reload: %s" % pet.call("describe_self"))
		return
	if probe.call("verify_after_reload") != true:
		fail("JavaScript view after reload")
		return
	print("[godot-js-runtime] EXTENSION_RELOAD PASS")
	get_tree().quit()
