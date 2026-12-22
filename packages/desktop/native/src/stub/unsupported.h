// The answer of a call that this platform does not implement: the TypeScript
// layer makes a typed unsupported-platform status from it.
#pragma once

#include <godot_cpp/variant/dictionary.hpp>

namespace vgd {

inline godot::Dictionary unsupported() {
	godot::Dictionary result;
	result["ok"] = false;
	result["error"] = "unsupported";
	return result;
}

} // namespace vgd
