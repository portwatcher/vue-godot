#ifndef GODOT_JS_RUNTIME_BYTECODE_PACKAGE_HPP
#define GODOT_JS_RUNTIME_BYTECODE_PACKAGE_HPP

#include <string>
#include <string_view>

namespace godot_js_runtime {

// `app.js` has its precompiled bytecode in `app.js.qbc`: some text lines that
// say what the bytecode belongs to, an empty line, and the QuickJS-ng data.
inline constexpr std::string_view BYTECODE_SUFFIX = ".qbc";

// The lines for one source file, for this build of the runtime. Bytecode is
// valid only for the exact engine and source that it was made from.
std::string bytecode_header(const std::string &path, const std::string &source);

// Checks a bytecode file against the lines above. Returns false and the reason
// when it belongs to something else; `payload` views into `contents`.
bool open_bytecode_package(
		std::string_view contents,
		const std::string &path,
		const std::string &source,
		std::string_view &payload,
		std::string &reason);

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_BYTECODE_PACKAGE_HPP
