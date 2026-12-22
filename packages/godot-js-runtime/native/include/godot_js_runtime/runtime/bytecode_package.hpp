#ifndef GODOT_JS_RUNTIME_BYTECODE_PACKAGE_HPP
#define GODOT_JS_RUNTIME_BYTECODE_PACKAGE_HPP

#include <string>
#include <string_view>

namespace godot_js_runtime {

// `app.js` has its precompiled bytecode in `app.js.qbc`: some text lines that
// say what the bytecode belongs to, an empty line, and the QuickJS-ng data.
inline constexpr std::string_view BYTECODE_SUFFIX = ".qbc";

// The bytecode file for one source file, for this build of the runtime.
// Bytecode is valid only for the exact engine and source that it was made from.
std::string pack_bytecode(
		const std::string &path,
		const std::string &source,
		std::string_view payload);

// Returns false and the reason when a bytecode file belongs to something else
// or is damaged; `payload` views into `contents`. The engine does not validate
// bytecode, and its own checksum misses some damage, so nothing may reach it
// without this check.
bool open_bytecode_package(
		std::string_view contents,
		const std::string &path,
		const std::string &source,
		std::string_view &payload,
		std::string &reason);

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_BYTECODE_PACKAGE_HPP
