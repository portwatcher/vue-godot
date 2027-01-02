#ifndef GODOT_JS_RUNTIME_RUNTIME_INFO_HPP
#define GODOT_JS_RUNTIME_RUNTIME_INFO_HPP

#include <atomic>
#include <cstdint>

#include <godot_cpp/classes/ref_counted.hpp>
#include <godot_cpp/variant/callable.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>
#include <godot_cpp/variant/string.hpp>

namespace godot_js_runtime {

class GodotJavaScriptRuntimeInfo : public godot::RefCounted {
	GDCLASS(GodotJavaScriptRuntimeInfo, godot::RefCounted)

private:
	inline static std::atomic_bool initialized = false;

protected:
	static void _bind_methods();

public:
	static void set_initialized(bool value);

	godot::String get_product_name() const;
	godot::String get_package_name() const;
	godot::String get_runtime_version() const;
	godot::String get_minimum_godot_version() const;
	int64_t get_live_runtime_count() const;
	int64_t get_live_wrapper_count() const;
	int64_t get_live_callback_root_count() const;
	int64_t get_memory_usage_bytes() const;
	int64_t get_initialization_time_usec() const;
	int64_t get_first_module_evaluation_time_usec() const;
	int64_t get_bytecode_module_count() const;
	// The contents of `<path>.qbc` for a CommonJS bundle that the project
	// loads from `path`; empty after an error, which goes to the log. With a
	// `stand_in` the bytecode belongs to that text instead of the source.
	godot::PackedByteArray compile_bytecode(
			const godot::String &source,
			const godot::String &path,
			const godot::String &stand_in) const;
	// heap_bytes, threshold_bytes, and the number and the longest time of
	// each kind of collection; see "Garbage collection" in the README.
	godot::Dictionary get_garbage_collection_info() const;
	void collect_garbage() const;
	// Called every millisecond or so in the middle of JavaScript that runs
	// for long; see "Work during a long script" in the README.
	void add_busy_listener(const godot::Callable &listener) const;
	void remove_busy_listener(const godot::Callable &listener) const;
	bool is_initialized() const;
};

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_RUNTIME_INFO_HPP
