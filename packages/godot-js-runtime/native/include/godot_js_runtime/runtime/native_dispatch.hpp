#ifndef GODOT_JS_RUNTIME_NATIVE_DISPATCH_HPP
#define GODOT_JS_RUNTIME_NATIVE_DISPATCH_HPP

#include <cstdint>

namespace godot {
class StringName;
} // namespace godot

namespace godot_js_runtime {

// Marks one Object::callp() as a call of the native (ClassDB) method.
//
// Godot dispatches Object::callp() to the attached script instance first.
// When JavaScript calls a reflected method by name (engines that do not
// report method hashes), a JavaScript subclass that overrides the method
// would receive the call again: `super.configure()` would recurse into the
// override. While a scope is active, the JavaScript script instance refuses
// the first matching call with "invalid method", so Godot falls through to
// the ClassDB method. The request is consumed by that first check, so calls
// that the native method makes in turn dispatch normally.
class NativeDispatchScope final {
public:
	NativeDispatchScope(std::uint64_t object_id, const godot::StringName &method);
	~NativeDispatchScope();

	NativeDispatchScope(const NativeDispatchScope &) = delete;
	NativeDispatchScope &operator=(const NativeDispatchScope &) = delete;

	// True once for the active request of this thread; clears it.
	static bool consume(std::uint64_t object_id, const godot::StringName &method);

private:
	std::uint64_t previous_object_id;
	const godot::StringName *previous_method;
};

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_NATIVE_DISPATCH_HPP
