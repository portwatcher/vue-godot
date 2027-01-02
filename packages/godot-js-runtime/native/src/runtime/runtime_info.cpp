#include "godot_js_runtime/runtime/runtime_info.hpp"

#include <cstring>

#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/classes/script.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "godot_js_runtime/modules/godot_binding.hpp"
#include "godot_js_runtime/runtime/godot_environment.hpp"
#include "godot_js_runtime/runtime/runtime_host.hpp"
#include "godot_js_runtime/runtime/string_conversion.hpp"
#include "godot_js_runtime/scripting/javascript_language.hpp"
#include "godot_js_runtime/scripting/javascript_project_runtime.hpp"
#include "godot_js_runtime/version.hpp"

namespace godot_js_runtime {

void GodotJavaScriptRuntimeInfo::_bind_methods() {
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_product_name"),
			&GodotJavaScriptRuntimeInfo::get_product_name);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_package_name"),
			&GodotJavaScriptRuntimeInfo::get_package_name);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_runtime_version"),
			&GodotJavaScriptRuntimeInfo::get_runtime_version);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_minimum_godot_version"),
			&GodotJavaScriptRuntimeInfo::get_minimum_godot_version);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_live_runtime_count"),
			&GodotJavaScriptRuntimeInfo::get_live_runtime_count);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_live_wrapper_count"),
			&GodotJavaScriptRuntimeInfo::get_live_wrapper_count);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_live_callback_root_count"),
			&GodotJavaScriptRuntimeInfo::get_live_callback_root_count);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_memory_usage_bytes"),
			&GodotJavaScriptRuntimeInfo::get_memory_usage_bytes);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_initialization_time_usec"),
			&GodotJavaScriptRuntimeInfo::get_initialization_time_usec);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_first_module_evaluation_time_usec"),
			&GodotJavaScriptRuntimeInfo::get_first_module_evaluation_time_usec);
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_bytecode_module_count"),
			&GodotJavaScriptRuntimeInfo::get_bytecode_module_count);
	godot::ClassDB::bind_method(
			godot::D_METHOD("compile_bytecode", "source", "path", "stand_in"),
			&GodotJavaScriptRuntimeInfo::compile_bytecode,
			DEFVAL(godot::String()));
	godot::ClassDB::bind_method(
			godot::D_METHOD("get_garbage_collection_info"),
			&GodotJavaScriptRuntimeInfo::get_garbage_collection_info);
	godot::ClassDB::bind_method(
			godot::D_METHOD("collect_garbage"),
			&GodotJavaScriptRuntimeInfo::collect_garbage);
	godot::ClassDB::bind_method(
			godot::D_METHOD("add_busy_listener", "listener"),
			&GodotJavaScriptRuntimeInfo::add_busy_listener);
	godot::ClassDB::bind_method(
			godot::D_METHOD("remove_busy_listener", "listener"),
			&GodotJavaScriptRuntimeInfo::remove_busy_listener);
	godot::ClassDB::bind_method(
			godot::D_METHOD("is_initialized"),
			&GodotJavaScriptRuntimeInfo::is_initialized);
}

void GodotJavaScriptRuntimeInfo::set_initialized(bool value) {
	initialized.store(value, std::memory_order_release);
}

godot::String GodotJavaScriptRuntimeInfo::get_product_name() const {
	return PRODUCT_NAME;
}

godot::String GodotJavaScriptRuntimeInfo::get_package_name() const {
	return PACKAGE_NAME;
}

godot::String GodotJavaScriptRuntimeInfo::get_runtime_version() const {
	return VERSION;
}

godot::String GodotJavaScriptRuntimeInfo::get_minimum_godot_version() const {
	return MINIMUM_GODOT_VERSION;
}

int64_t GodotJavaScriptRuntimeInfo::get_live_runtime_count() const {
	return static_cast<int64_t>(RuntimeHost::live_runtime_count());
}

int64_t GodotJavaScriptRuntimeInfo::get_live_wrapper_count() const {
	return static_cast<int64_t>(GodotBinding::live_wrapper_count());
}

int64_t GodotJavaScriptRuntimeInfo::get_live_callback_root_count() const {
	return static_cast<int64_t>(GodotBinding::live_callback_root_count());
}

int64_t GodotJavaScriptRuntimeInfo::get_memory_usage_bytes() const {
	JavaScriptLanguage *language = JavaScriptLanguage::get_singleton();
	JavaScriptProjectRuntime *runtime = language == nullptr
			? nullptr
			: language->project_runtime();
	return runtime == nullptr
			? 0
			: static_cast<int64_t>(runtime->memory_usage_bytes());
}

int64_t GodotJavaScriptRuntimeInfo::get_initialization_time_usec() const {
	JavaScriptLanguage *language = JavaScriptLanguage::get_singleton();
	JavaScriptProjectRuntime *runtime = language == nullptr
			? nullptr
			: language->project_runtime();
	return runtime == nullptr
			? 0
			: static_cast<int64_t>(runtime->initialization_time_microseconds());
}

int64_t GodotJavaScriptRuntimeInfo::get_first_module_evaluation_time_usec() const {
	JavaScriptLanguage *language = JavaScriptLanguage::get_singleton();
	JavaScriptProjectRuntime *runtime = language == nullptr
			? nullptr
			: language->project_runtime();
	return runtime == nullptr
			? 0
			: static_cast<int64_t>(
					runtime->first_module_evaluation_time_microseconds());
}

int64_t GodotJavaScriptRuntimeInfo::get_bytecode_module_count() const {
	JavaScriptLanguage *language = JavaScriptLanguage::get_singleton();
	JavaScriptProjectRuntime *runtime = language == nullptr
			? nullptr
			: language->project_runtime();
	return runtime == nullptr
			? 0
			: static_cast<int64_t>(runtime->bytecode_module_count());
}

godot::PackedByteArray GodotJavaScriptRuntimeInfo::compile_bytecode(
		const godot::String &source,
		const godot::String &path,
		const godot::String &stand_in) const {
	GodotResourceProvider resources;
	GodotConsoleSink console;
	RuntimeOptions options;
	options.memory_limit_bytes = 1024U * 1024U * 1024U;
	options.execution_timeout_milliseconds = 0;
	RuntimeHost host(resources, console, options);
	std::string package;
	const EvaluationResult result = host.compile_bytecode(
			standard_string(source),
			standard_string(path),
			package,
			standard_string(stand_in));
	godot::PackedByteArray bytes;
	if (!result.ok) {
		godot::UtilityFunctions::push_error(
				"Could not compile ",
				path,
				" to bytecode: ",
				godot_string(result.exception.has_value()
								? format_exception(*result.exception)
								: std::string("unknown error")));
		return bytes;
	}
	bytes.resize(static_cast<int64_t>(package.size()));
	std::memcpy(bytes.ptrw(), package.data(), package.size());
	return bytes;
}

godot::Dictionary GodotJavaScriptRuntimeInfo::get_garbage_collection_info() const {
	JavaScriptLanguage *language = JavaScriptLanguage::get_singleton();
	JavaScriptProjectRuntime *runtime =
			language == nullptr ? nullptr : language->project_runtime();
	const GarbageCollectionInfo info =
			runtime == nullptr ? GarbageCollectionInfo{} : runtime->garbage_collection_info();
	godot::Dictionary result;
	result["heap_bytes"] = static_cast<std::int64_t>(info.heap_bytes);
	result["threshold_bytes"] = static_cast<std::int64_t>(info.threshold_bytes);
	result["young_collections"] = static_cast<std::int64_t>(info.young_collections);
	result["longest_young_usec"] = static_cast<std::int64_t>(info.longest_young_microseconds);
	result["idle_collections"] = static_cast<std::int64_t>(info.idle_collections);
	result["longest_idle_usec"] = static_cast<std::int64_t>(info.longest_idle_microseconds);
	result["forced_collections"] = static_cast<std::int64_t>(info.forced_collections);
	return result;
}

void GodotJavaScriptRuntimeInfo::collect_garbage() const {
	JavaScriptLanguage *language = JavaScriptLanguage::get_singleton();
	JavaScriptProjectRuntime *runtime = language == nullptr
			? nullptr
			: language->project_runtime();
	if (runtime != nullptr) {
		runtime->collect_garbage();
	}
}

void GodotJavaScriptRuntimeInfo::add_busy_listener(const godot::Callable &listener) const {
	// A JavaScript function cannot run in the middle of JavaScript.
	ERR_FAIL_COND_MSG(
			!listener.is_valid() || listener.is_custom(),
			"A busy listener must be a method of an engine object: new Callable(object, 'method').");
	JavaScriptLanguage *language = JavaScriptLanguage::get_singleton();
	JavaScriptProjectRuntime *runtime = language == nullptr
			? nullptr
			: language->project_runtime();
	if (runtime != nullptr) {
		runtime->add_busy_listener(listener);
	}
}

void GodotJavaScriptRuntimeInfo::remove_busy_listener(const godot::Callable &listener) const {
	JavaScriptLanguage *language = JavaScriptLanguage::get_singleton();
	JavaScriptProjectRuntime *runtime = language == nullptr
			? nullptr
			: language->project_runtime();
	if (runtime != nullptr) {
		runtime->remove_busy_listener(listener);
	}
}

bool GodotJavaScriptRuntimeInfo::is_initialized() const {
	return initialized.load(std::memory_order_acquire);
}

} // namespace godot_js_runtime
