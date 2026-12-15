#include "godot_js_runtime/runtime/native_dispatch.hpp"

#include <godot_cpp/variant/string_name.hpp>

namespace godot_js_runtime {

namespace {

thread_local std::uint64_t pending_object_id = 0;
thread_local const godot::StringName *pending_method = nullptr;

} // namespace

NativeDispatchScope::NativeDispatchScope(
		std::uint64_t object_id,
		const godot::StringName &method) :
		previous_object_id(pending_object_id),
		previous_method(pending_method) {
	pending_object_id = object_id;
	pending_method = &method;
}

NativeDispatchScope::~NativeDispatchScope() {
	pending_object_id = previous_object_id;
	pending_method = previous_method;
}

bool NativeDispatchScope::consume(
		std::uint64_t object_id,
		const godot::StringName &method) {
	if (pending_method == nullptr || pending_object_id != object_id ||
			*pending_method != method) {
		return false;
	}
	pending_object_id = 0;
	pending_method = nullptr;
	return true;
}

} // namespace godot_js_runtime
