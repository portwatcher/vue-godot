extends Node
## The app of smoke.mjs. Runs the commands after `--` and prints one JSON line for each.

func _ready() -> void:
	var updater: Node = get_node("/root/VueGodotUpdater")
	var code: Script = load("res://dist/code.gd")
	report("start", {
		"state": JSON.parse_string(updater.state()),
		"text": FileAccess.get_file_as_string("res://dist/version.txt"),
		"code": code.get_script_constant_map().get("VERSION") if code != null else null,
		"beforeMain": updater.is_inside_tree(),
		"user": OS.get_user_data_dir(),
	})
	for line in OS.get_cmdline_user_args():
		var command: Dictionary = JSON.parse_string(line)
		match command.run:
			"accepts":
				report("accepts", updater.accepts(command.manifest, command.signature))
			"confirm":
				updater.confirm()
				report("confirm", JSON.parse_string(updater.state()))
			"download":
				var progress: Array = []
				var result: Array = []
				updater.download(command.url, command.manifest, command.signature,
					func(received: int, total: int) -> void:
						progress.append([received, total])
						if command.get("say", false): print("PROGRESS"),
					func(reason: String) -> void: result.append(reason))
				if command.get("cancel", false):
					while progress.is_empty(): await get_tree().process_frame
					updater.cancel()
				while result.is_empty():
					await get_tree().process_frame
				report("download", { "result": result, "progress": progress, "state": JSON.parse_string(updater.state()) })
	get_tree().quit()


func report(name: String, value: Variant) -> void:
	print("SMOKE ", JSON.stringify([name, value]))
