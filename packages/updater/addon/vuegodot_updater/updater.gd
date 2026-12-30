extends Node
## Mounts a downloaded pack before the first script of the app loads, and goes
## back to the last good version when a new pack does not start.
##
## Add it as the FIRST autoload of the project:
##   [autoload]
##   VueGodotUpdater="*res://addons/vuegodot_updater/updater.gd"
##
## The mount happens in _init: Godot makes the autoloads, then loads the main
## scene with its scripts, and calls _ready only after that.
##
## A pack is code. Its manifest must have a valid signature of one of the public
## keys in the app, and its file the hash in the manifest. Both are checked after
## the download and again at every start.

const CONFIG := "res://vue_godot_update.json"
## The signature is over this line and the exact bytes of the manifest.
const SIGNED_PREFIX := "vue-godot-update 1\n"
const DIRECTORY := "user://vue_godot_updater"
const STATE := DIRECTORY + "/state.json"
const PART := DIRECTORY + "/download.part"
## The app can be ended for other reasons while a pack is on trial, so one
## failure lets the user try again. After this many the pack is refused.
const MAX_FAILURES := 2
## Seconds without a new byte until a download ends as "network".
const STALL_LIMIT := 30.0
const HASH_CHUNK := 1048576
const DOWNLOAD_CHUNK := 262144

## { app, version, name, nativeId, publicKeys }, empty without a usable file.
var _config := {}
## { version, name } of the scripts that run now.
var _running := { "version": 0, "name": "" }
## good, next and retry are { manifest, signature } or null. trying: next was
## mounted and has not confirmed yet. retry: failed once; its file stays, so that
## the user can try again without a download. failures: version (as text) -> count.
var _state := _empty_state()
var _boot_usec := 0
## Of a trial start only: keeps the main scene until Godot takes it from the cache.
var _main_scene: PackedScene
var _is_broken := false

var _request: HTTPRequest
var _pending := {}
var _received := 0
var _stalled := 0.0


func _init() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	Engine.register_singleton("VueGodotUpdater", self)
	var start := Time.get_ticks_usec()
	_boot()
	_boot_usec = Time.get_ticks_usec() - start


func _ready() -> void:
	# Godot turns _process on right before this. A download can already run.
	set_process(_request != null)
	_main_scene = null
	if _is_broken:
		restart()


func _notification(what: int) -> void:
	# Now every autoload exists, as when Godot loads the main scene, which is its next step.
	if what == NOTIFICATION_PARENTED and _state.trying:
		_try_main_scene()
	if what == NOTIFICATION_PREDELETE and Engine.has_singleton("VueGodotUpdater"):
		Engine.unregister_singleton("VueGodotUpdater")


# ------------------------------------------------------------------ for the app

## JSON text, because it crosses to JavaScript.
func state() -> String:
	var failed: Array[int] = []
	for version: String in _state.failures:
		if _state.failures[version] >= MAX_FAILURES:
			failed.append(int(version))
	return JSON.stringify({
		"nativeId": _config.get("nativeId", ""),
		"builtIn": { "version": _config.get("version", 0), "name": _config.get("name", "") },
		"running": _running,
		"failed": failed,
		"startMs": _boot_usec / 1000.0,
	})


func accepts(manifest_text: String, signature: String) -> String:
	if _config.is_empty():
		return "other-native"
	if not _is_signed(manifest_text, signature):
		return "bad-signature"
	var manifest := _parse_manifest(manifest_text)
	if manifest.is_empty() or manifest.app != _config.app:
		return "bad-manifest"
	if manifest.nativeId != _config.nativeId:
		return "other-native"
	if manifest.version <= maxi(_config.version, _running.version):
		return "not-newer"
	if _failures(manifest.version) >= MAX_FAILURES:
		return "failed-before"
	return "ok"


## Saves the pack and sets it as the next version. `done` gets "" or a reason:
## one of accepts(), "busy", "cancelled", "network", "storage" or "bad-file".
func download(url: String, manifest_text: String, signature: String, progress: Callable, done: Callable) -> void:
	# The file of the running pack would be lost while it can still be confirmed.
	if not _pending.is_empty() or _state.trying:
		done.call("busy")
		return
	var reason := accepts(manifest_text, signature)
	if reason != "ok":
		done.call(reason)
		return
	var signed := { "manifest": manifest_text, "signature": signature }
	var manifest := _parse_manifest(manifest_text)
	if _file_matches(_path(manifest), manifest):
		if not _set_next(signed):
			done.call("storage")
			return
		_clean()
		progress.call(manifest.size, manifest.size)
		done.call("")
		return
	DirAccess.make_dir_recursive_absolute(DIRECTORY)
	var directory := DirAccess.open(DIRECTORY)
	if directory == null or directory.get_space_left() < manifest.size + HASH_CHUNK:
		done.call("storage")
		return
	_pending = { "signed": signed, "manifest": manifest, "progress": progress, "done": done }
	_received = 0
	_stalled = 0.0
	_request = HTTPRequest.new()
	# Not use_threads: the thread reads blocking, and cancel_request() waits for it. With a server that
	# is silent the app would stand still. Without it Godot reads one chunk in each frame.
	_request.download_chunk_size = DOWNLOAD_CHUNK
	_request.accept_gzip = false
	_request.body_size_limit = manifest.size
	_request.download_file = PART
	_request.request_completed.connect(_on_downloaded)
	add_child(_request)
	set_process(true)
	if _request.request(url) != OK:
		_finish("network")


func cancel() -> void:
	if not _pending.is_empty():
		_finish("cancelled")


## The pack that runs works: keep it as the version to go back to.
func confirm() -> void:
	if not _state.trying:
		return
	var before := _state.duplicate(true)
	_state.good = _state.next
	_state.next = null
	_state.trying = false
	_state.failures.erase(str(_running.version))
	if _save():
		_clean()
	else:
		_state = before


func restart() -> void:
	var arguments := PackedStringArray()
	# A phone app has no arguments to keep.
	if not OS.has_feature("mobile"):
		arguments = OS.get_cmdline_args()
		if not OS.get_cmdline_user_args().is_empty():
			arguments.append("--")
			arguments.append_array(OS.get_cmdline_user_args())
	OS.set_restart_on_exit(true, arguments)
	get_tree().quit()


# ------------------------------------------------------------------- the start

func _boot() -> void:
	_config = _read_config()
	if _config.is_empty():
		return
	_running = { "version": _config.version, "name": _config.name }
	if not DirAccess.dir_exists_absolute(DIRECTORY):
		return
	_state = _read_state()
	var before := JSON.stringify(_state)
	if _state.trying:
		# The last start did not confirm.
		_drop_next(true)
	for version: String in _state.failures.keys():
		if int(version) <= _config.version:
			_state.failures.erase(version)
	if _state.next != null and not _is_usable(_state.next):
		_drop_next(false)
	if _state.good != null and not _is_usable(_state.good):
		_state.good = null
	if _state.retry != null and not _is_usable(_state.retry):
		_state.retry = null

	if _state.next != null:
		_state.trying = true
		# Without this note a broken pack would start again and again.
		if _save():
			before = JSON.stringify(_state)
			if _mount(_state.next):
				_clean()
				return
			_drop_next(true)
		else:
			_state.trying = false
	if _state.good != null and not _mount(_state.good):
		_state.good = null
	if JSON.stringify(_state) != before:
		_save()
	_clean()


## Without a main scene Godot does not run the app: on Android it shows "Unable to start engine!" and
## waits. So load the scene of a new pack first. When that fails, an empty scene takes its place, and
## _ready starts the app again, with the last good version.
func _try_main_scene() -> void:
	var path := ResourceUID.ensure_path(ProjectSettings.get_setting_with_override("application/run/main_scene"))
	_main_scene = ResourceLoader.load(path) as PackedScene
	if _main_scene != null and _main_scene.can_instantiate():
		return
	push_error("Version %s does not start: %s does not load" % [_running.version, path])
	var before := _state.duplicate(true)
	_drop_next(true)
	# Only a saved state makes sure that the next start does not try the same pack: no endless restarts.
	if not _save():
		_state = before
		return
	var root := Node.new()
	_main_scene = PackedScene.new()
	_main_scene.pack(root)
	root.free()
	_main_scene.take_over_path(path)
	_is_broken = true


func _drop_next(failed: bool) -> void:
	if failed and _state.next != null:
		var manifest := _parse_manifest(_state.next.manifest)
		if not manifest.is_empty():
			var count := _failures(manifest.version) + 1
			_state.failures[str(manifest.version)] = count
			_state.retry = _state.next if count < MAX_FAILURES else null
	_state.next = null
	_state.trying = false


func _mount(signed: Dictionary) -> bool:
	var manifest := _parse_manifest(signed.manifest)
	if not ProjectSettings.load_resource_pack(_path(manifest), true):
		return false
	_running = { "version": manifest.version, "name": manifest.name }
	return true


## The same checks as accepts(), and the file. A newer app wins over its packs.
func _is_usable(signed: Dictionary) -> bool:
	if not _is_signed(signed.manifest, signed.signature):
		return false
	var manifest := _parse_manifest(signed.manifest)
	return (
		not manifest.is_empty()
		and manifest.app == _config.app
		and manifest.nativeId == _config.nativeId
		and manifest.version > _config.version
		and _file_matches(_path(manifest), manifest)
	)


# ---------------------------------------------------------------- the download

func _process(delta: float) -> void:
	var received := _request.get_downloaded_bytes()
	if received != _received:
		_received = received
		_stalled = 0.0
		_pending.progress.call(mini(received, _pending.manifest.size), _pending.manifest.size)
		return
	# One frame after a pause of the app can be very long.
	_stalled += minf(delta, 1.0)
	if _stalled > STALL_LIMIT:
		_finish("network")


func _on_downloaded(result: int, code: int, _headers: PackedStringArray, _body: PackedByteArray) -> void:
	set_process(false)
	if result in [HTTPRequest.RESULT_DOWNLOAD_FILE_CANT_OPEN, HTTPRequest.RESULT_DOWNLOAD_FILE_WRITE_ERROR]:
		_finish("storage")
		return
	if result == HTTPRequest.RESULT_BODY_SIZE_LIMIT_EXCEEDED:
		_finish("bad-file")
		return
	if result != HTTPRequest.RESULT_SUCCESS or code != 200:
		_finish("network")
		return
	var manifest: Dictionary = _pending.manifest
	# Closes the file, so that every byte is on the disk.
	_drop_request()
	if _size(PART) < manifest.size:
		var directory := DirAccess.open(DIRECTORY)
		_finish("storage" if directory == null or directory.get_space_left() < HASH_CHUNK else "network")
		return
	if not _file_matches(PART, manifest):
		_finish("bad-file")
		return
	if DirAccess.rename_absolute(PART, _path(manifest)) != OK:
		_finish("storage")
		return
	if not _set_next(_pending.signed):
		_finish("storage")
		return
	_pending.progress.call(manifest.size, manifest.size)
	_finish("")


func _set_next(signed: Dictionary) -> bool:
	var before := _state.duplicate(true)
	_state.next = signed
	_state.retry = null
	if _save():
		return true
	_state = before
	return false


func _finish(reason: String) -> void:
	_drop_request()
	var done: Callable = _pending.done
	_pending = {}
	_clean()
	done.call(reason)


func _drop_request() -> void:
	set_process(false)
	if _request == null:
		return
	_request.cancel_request()
	_request.download_file = ""
	_request.queue_free()
	_request = null


# ------------------------------------------------------------------- the checks

func _is_signed(manifest_text: String, signature: String) -> bool:
	var bytes := Marshalls.base64_to_raw(signature) if signature.length() > 0 else PackedByteArray()
	if bytes.is_empty():
		return false
	var hash := (SIGNED_PREFIX + manifest_text).sha256_buffer()
	var crypto := Crypto.new()
	for pem: String in _config.publicKeys:
		var key := CryptoKey.new()
		if key.load_from_string(pem, true) == OK and crypto.verify(HashingContext.HASH_SHA256, hash, bytes, key):
			return true
	return false


func _file_matches(path: String, manifest: Dictionary) -> bool:
	var file := FileAccess.open(path, FileAccess.READ)
	if file == null or file.get_length() != manifest.size:
		return false
	var context := HashingContext.new()
	context.start(HashingContext.HASH_SHA256)
	var left: int = manifest.size
	while left > 0:
		var chunk := file.get_buffer(mini(left, HASH_CHUNK))
		if chunk.is_empty():
			return false
		context.update(chunk)
		left -= chunk.size()
	return context.finish().hex_encode() == manifest.sha256


## Empty when a field is missing or has another type.
func _parse_manifest(text: String) -> Dictionary:
	var data: Variant = _parse_object(text)
	if data == null or data.get("format") != 1.0:
		return {}
	for field: String in ["app", "name", "nativeId", "sha256"]:
		if data.get(field) is not String:
			return {}
	for field: String in ["version", "size"]:
		if not _is_count(data.get(field)):
			return {}
		data[field] = int(data[field])
	# The hash becomes a file name.
	if data.sha256.length() != 64 or not data.sha256.is_valid_hex_number() or data.nativeId.is_empty():
		return {}
	data.sha256 = data.sha256.to_lower()
	return data


func _read_config() -> Dictionary:
	if not FileAccess.file_exists(CONFIG):
		return {}
	var data: Variant = _parse_object(FileAccess.get_file_as_string(CONFIG))
	if data == null or not _is_count(data.get("version")) or data.get("publicKeys") is not Array:
		push_error("Updates are off: %s is not valid" % CONFIG)
		return {}
	for field: String in ["app", "name", "nativeId"]:
		if data.get(field) is not String or data[field].is_empty():
			push_error("Updates are off: %s has no %s" % [CONFIG, field])
			return {}
	data.version = int(data.version)
	data.publicKeys = data.publicKeys.filter(func(key: Variant) -> bool: return key is String)
	return data


func _parse_object(text: String) -> Variant:
	var json := JSON.new()
	return json.data if json.parse(text) == OK and json.data is Dictionary else null


func _is_count(value: Variant) -> bool:
	return value is float and value > 0.0 and value == floorf(value) and value < 9.0e15


# -------------------------------------------------------------------- the files

func _empty_state() -> Dictionary:
	return { "good": null, "next": null, "retry": null, "trying": false, "failures": {} }


func _read_state() -> Dictionary:
	var result := _empty_state()
	var data: Variant = _parse_object(FileAccess.get_file_as_string(STATE)) if FileAccess.file_exists(STATE) else null
	if data == null:
		return result
	for slot: String in ["good", "next", "retry"]:
		var signed: Variant = data.get(slot)
		if signed is Dictionary and signed.get("manifest") is String and signed.get("signature") is String:
			result[slot] = { "manifest": signed.manifest, "signature": signed.signature }
	result.trying = data.get("trying") == true and result.next != null
	if data.get("failures") is Dictionary:
		for version: Variant in data.failures:
			if _is_count(data.failures[version]):
				result.failures[str(version)] = int(data.failures[version])
	return result


## Writes a new file and renames it, so that a stop leaves the old or the new state.
func _save() -> bool:
	var text := JSON.stringify(_state)
	var temporary := STATE + ".new"
	var file := FileAccess.open(temporary, FileAccess.WRITE)
	if file == null:
		return false
	file.store_string(text)
	file.close()
	# A full disk shows only here: the text was in a buffer before.
	return FileAccess.get_file_as_string(temporary) == text and DirAccess.rename_absolute(temporary, STATE) == OK


func _clean() -> void:
	var keep: Array[String] = [STATE.get_file()]
	for slot: String in ["good", "next", "retry"]:
		if _state[slot] != null:
			keep.append(_path(_parse_manifest(_state[slot].manifest)).get_file())
	for file: String in DirAccess.get_files_at(DIRECTORY):
		if file not in keep:
			DirAccess.remove_absolute(DIRECTORY.path_join(file))


func _path(manifest: Dictionary) -> String:
	# Godot opens a ZIP only with this extension.
	return DIRECTORY.path_join("%s.zip" % manifest.sha256)


func _size(path: String) -> int:
	var file := FileAccess.open(path, FileAccess.READ)
	return 0 if file == null else file.get_length()


func _failures(version: int) -> int:
	return _state.failures.get(str(version), 0)
