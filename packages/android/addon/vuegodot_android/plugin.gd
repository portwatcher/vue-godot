@tool
extends EditorPlugin

const SCHEMES := "vue_godot_android/deep_links/schemes"
const HOSTS := "vue_godot_android/deep_links/hosts"
const ICON := "vue_godot_android/notifications/icon"
## Adds the player library, which has about 1 MB.
const VIDEO := "vue_godot_android/services/video"
const VIDEO_LIBRARIES: Array[String] = ["androidx.media3:media3-exoplayer:1.9.0", "androidx.media3:media3-exoplayer-hls:1.9.0"]
## Each service adds its permission only when the project turns it on.
const SERVICES := {
	"vue_godot_android/services/camera": "android.permission.CAMERA",
	"vue_godot_android/services/microphone": "android.permission.RECORD_AUDIO",
	"vue_godot_android/services/notifications": "android.permission.POST_NOTIFICATIONS",
	"vue_godot_android/services/network_state": "android.permission.ACCESS_NETWORK_STATE",
}

var exporter: AndroidExporter


func _enter_tree() -> void:
	for setting: String in [SCHEMES, HOSTS]:
		_add_setting(setting, PackedStringArray(), {"type": TYPE_PACKED_STRING_ARRAY})
	for setting: String in SERVICES:
		_add_setting(setting, false, {"type": TYPE_BOOL})
	_add_setting(VIDEO, false, {"type": TYPE_BOOL})
	_add_setting(ICON, "", {"type": TYPE_STRING, "hint": PROPERTY_HINT_FILE, "hint_string": "*.png"})
	exporter = AndroidExporter.new()
	add_export_plugin(exporter)


func _add_setting(setting: String, initial: Variant, info: Dictionary) -> void:
	if not ProjectSettings.has_setting(setting):
		ProjectSettings.set_setting(setting, initial)
	ProjectSettings.set_initial_value(setting, initial)
	info["name"] = setting
	ProjectSettings.add_property_info(info)


func _exit_tree() -> void:
	remove_export_plugin(exporter)
	exporter = null


## Puts the AAR into the Gradle build and writes the project's settings into
## the manifest.
class AndroidExporter extends EditorExportPlugin:
	func _get_name() -> String:
		return "VueGodotAndroid"

	func _supports_platform(platform: EditorExportPlatform) -> bool:
		return platform is EditorExportPlatformAndroid

	func _get_android_libraries(_platform: EditorExportPlatform, debug: bool) -> PackedStringArray:
		return PackedStringArray(["vuegodot_android/bin/vuegodot_android-%s.aar" % ("debug" if debug else "release")])

	func _get_android_dependencies(_platform: EditorExportPlatform, _debug: bool) -> PackedStringArray:
		var libraries := PackedStringArray(["androidx.core:core:1.8.0", "androidx.fragment:fragment:1.8.6", "androidx.browser:browser:1.8.0"])
		if ProjectSettings.get_setting(VIDEO, false):
			libraries.append_array(PackedStringArray(VIDEO_LIBRARIES))
		return libraries

	func _get_android_manifest_element_contents(_platform: EditorExportPlatform, _debug: bool) -> String:
		var contents := ""
		for setting: String in SERVICES:
			if ProjectSettings.get_setting(setting, false):
				contents += '<uses-permission android:name="%s" />\n' % SERVICES[setting]
		# Without them a store hides the app from devices without a microphone or a camera.
		if ProjectSettings.get_setting("vue_godot_android/services/microphone", false):
			contents += _optional("android.hardware.microphone")
		if ProjectSettings.get_setting("vue_godot_android/services/camera", false):
			for feature: String in ["camera", "camera.autofocus"]:
				contents += _optional("android.hardware." + feature)
		return contents

	func _optional(feature: String) -> String:
		return '<uses-feature android:name="%s" android:required="false" />\n' % feature

	## The app's picture replaces the add-on's drawable of the same name.
	func _export_begin(_features: PackedStringArray, _debug: bool, _path: String, _flags: int) -> void:
		var folder := "res://android/build/res/drawable"
		var target := folder.path_join("vuegodot_notification.png")
		var icon: String = ProjectSettings.get_setting(ICON, "")
		if icon.is_empty() or not ProjectSettings.get_setting("vue_godot_android/services/notifications", false):
			if FileAccess.file_exists(target):
				DirAccess.remove_absolute(target)
			return
		DirAccess.make_dir_recursive_absolute(folder)
		var error := DirAccess.copy_absolute(icon, target)
		if error != OK:
			_reject(get_export_platform(), ICON, icon, "the file cannot be copied (%s)" % error_string(error))

	func _get_android_manifest_activity_element_contents(platform: EditorExportPlatform, _debug: bool) -> String:
		var filters := ""
		for scheme: String in ProjectSettings.get_setting(SCHEMES, PackedStringArray()):
			if RegEx.create_from_string("^[a-z][a-z0-9+.-]*$").search(scheme) == null or scheme in ["http", "https"]:
				_reject(platform, SCHEMES, scheme, "write a lower-case scheme such as \"myapp\"")
				continue
			filters += _filter(false, 'android:scheme="%s"' % scheme)
		for entry: String in ProjectSettings.get_setting(HOSTS, PackedStringArray()):
			var parts := RegEx.create_from_string("^([a-z0-9-]+(?:\\.[a-z0-9-]+)+)(/[A-Za-z0-9._~/-]*)?$").search(entry)
			if parts == null:
				_reject(platform, HOSTS, entry, "write a host with an optional path prefix, such as \"example.com/app\"")
				continue
			var data := 'android:scheme="https" android:host="%s"' % parts.get_string(1)
			if not parts.get_string(2).is_empty():
				data += ' android:pathPrefix="%s"' % parts.get_string(2)
			filters += _filter(true, data)
		return filters

	func _filter(verify: bool, data: String) -> String:
		return """<intent-filter%s>
	<action android:name="android.intent.action.VIEW" />
	<category android:name="android.intent.category.DEFAULT" />
	<category android:name="android.intent.category.BROWSABLE" />
	<data %s />
</intent-filter>
""" % [' android:autoVerify="true"' if verify else "", data]

	func _reject(platform: EditorExportPlatform, setting: String, value: String, help: String) -> void:
		platform.add_message(EditorExportPlatform.EXPORT_MESSAGE_ERROR, "Vue Godot Android", "%s: \"%s\" is not valid; %s." % [setting, value, help])
