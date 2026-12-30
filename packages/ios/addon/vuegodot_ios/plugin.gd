@tool
extends EditorPlugin

const SCHEMES := "vue_godot_ios/deep_links/schemes"

var exporter: IosExporter


func _enter_tree() -> void:
	if not ProjectSettings.has_setting(SCHEMES):
		ProjectSettings.set_setting(SCHEMES, PackedStringArray())
	ProjectSettings.set_initial_value(SCHEMES, PackedStringArray())
	ProjectSettings.add_property_info({"name": SCHEMES, "type": TYPE_PACKED_STRING_ARRAY})
	exporter = IosExporter.new()
	add_export_plugin(exporter)


func _exit_tree() -> void:
	remove_export_plugin(exporter)
	exporter = null


## Writes the project's settings into the Info.plist. Godot itself takes the
## library from the .gdextension file, and the texts of the camera and the
## microphone from the export preset.
class IosExporter extends EditorExportPlugin:
	func _get_name() -> String:
		return "VueGodotIos"

	func _supports_platform(platform: EditorExportPlatform) -> bool:
		return platform is EditorExportPlatformIOS

	func _export_begin(_features: PackedStringArray, _debug: bool, _path: String, _flags: int) -> void:
		var schemes := ""
		for scheme: String in ProjectSettings.get_setting(SCHEMES, PackedStringArray()):
			if RegEx.create_from_string("^[a-z][a-z0-9+.-]*$").search(scheme) == null or scheme in ["http", "https"]:
				get_export_platform().add_message(EditorExportPlatform.EXPORT_MESSAGE_ERROR, "Vue Godot iOS", "%s: \"%s\" is not valid; write a lower-case scheme such as \"myapp\"." % [SCHEMES, scheme])
				continue
			schemes += "<string>%s</string>" % scheme
		if schemes.is_empty():
			return
		add_apple_embedded_platform_plist_content("""<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeRole</key><string>Viewer</string>
			<key>CFBundleURLName</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
			<key>CFBundleURLSchemes</key><array>%s</array>
		</dict>
	</array>
""" % schemes)
