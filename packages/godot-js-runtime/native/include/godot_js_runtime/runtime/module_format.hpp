#ifndef GODOT_JS_RUNTIME_MODULE_FORMAT_HPP
#define GODOT_JS_RUNTIME_MODULE_FORMAT_HPP

#include <string>
#include <string_view>

namespace godot_js_runtime {

// A `.js` file is CommonJS when it starts with this banner (after an optional
// "use strict"). Builds write the first spelling; the second is the spelling
// from before the rename to godot-js-runtime and stays accepted for good, so
// bundles built for GodotJS 0.0.x keep working.
inline constexpr std::string_view COMMONJS_BUNDLE_BANNER =
		"/*! godot-js-runtime:format=commonjs */";
inline constexpr std::string_view LEGACY_COMMONJS_BUNDLE_BANNER =
		"/*! godotjs:format=commonjs */";

enum class JavaScriptModuleFormat {
	ES_MODULE,
	COMMONJS,
};

JavaScriptModuleFormat detect_javascript_module_format(
		const std::string &resource_path,
		const std::string &source);

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_MODULE_FORMAT_HPP
