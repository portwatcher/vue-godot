@tool
extends EditorPlugin

const SCHEMES := "vue_godot_android/deep_links/schemes"
const HOSTS := "vue_godot_android/deep_links/hosts"

var exporter: AndroidExporter


func _enter_tree() -> void:
	for setting: String in [SCHEMES, HOSTS]:
		if not ProjectSettings.has_setting(setting):
			ProjectSettings.set_setting(setting, PackedStringArray())
		ProjectSettings.set_initial_value(setting, PackedStringArray())
		ProjectSettings.add_property_info({"name": setting, "type": TYPE_PACKED_STRING_ARRAY})
	exporter = AndroidExporter.new()
	add_export_plugin(exporter)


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
		return PackedStringArray(["androidx.browser:browser:1.8.0"])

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
