#include "godot_js_runtime/runtime/runtime_project_settings.hpp"

#include <algorithm>
#include <cstdint>
#include <string>

#include <godot_cpp/classes/project_settings.hpp>
#include <godot_cpp/core/property_info.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

namespace godot_js_runtime {

namespace {

struct IntegerSetting {
	const char *name;
	// The key from before the rename to godot-js-runtime (GodotJS 0.0.x);
	// null for a newer setting.
	const char *legacy_name;
	std::int64_t default_value;
	std::int64_t minimum;
	std::int64_t maximum;
	const char *suffix;
};

constexpr IntegerSetting SETTINGS[] = {
	{ runtime_project_setting::MEMORY_LIMIT_MB, "godotjs/runtime/memory_limit_mb", 128, 16, 4096, " MB" },
	{ runtime_project_setting::MAXIMUM_STACK_SIZE_KB, "godotjs/runtime/maximum_stack_size_kb", 1024, 256, 16384, " KB" },
	{ runtime_project_setting::INTERRUPT_INTERVAL_MILLISECONDS, "godotjs/runtime/interrupt_interval_milliseconds", 1, 0, 1000, " ms" },
	{ runtime_project_setting::EXECUTION_TIMEOUT_MILLISECONDS, "godotjs/runtime/execution_timeout_milliseconds", 5000, 0, 600000, " ms" },
	{ runtime_project_setting::MAXIMUM_PROMISE_JOBS_PER_FRAME, "godotjs/runtime/maximum_promise_jobs_per_frame", 10000, 1, 1000000, "" },
	{ runtime_project_setting::GARBAGE_GROWTH_MB, nullptr, 32, 1, 1024, " MB" },
};

const IntegerSetting &setting_definition(const char *name) {
	const auto found = std::find_if(
			std::begin(SETTINGS),
			std::end(SETTINGS),
			[name](const IntegerSetting &setting) {
				return std::string(setting.name) == name;
			});
	return found == std::end(SETTINGS) ? SETTINGS[0] : *found;
}

std::int64_t read_setting(
		godot::ProjectSettings *settings,
		const IntegerSetting &definition) {
	if (settings == nullptr) {
		return definition.default_value;
	}
	godot::Variant value = settings->get_setting(
			definition.name,
			definition.default_value);
	// A project from before the rename keeps its value under the old key
	// until `vue-godot integrate --migrate-runtime` renames it (0.1.x only).
	if (definition.legacy_name != nullptr &&
			value == godot::Variant(definition.default_value) &&
			settings->has_setting(definition.legacy_name)) {
		value = settings->get_setting(definition.legacy_name);
		godot::UtilityFunctions::push_warning(
				"godot-js-runtime read the old project setting ",
				definition.legacy_name,
				"; rename it to ",
				definition.name,
				" (npx vue-godot integrate --migrate-runtime does it)");
	}
	if (value.get_type() != godot::Variant::INT) {
		godot::UtilityFunctions::push_warning(
				"godot-js-runtime ignored non-integer project setting ",
				definition.name,
				" and used ",
				definition.default_value);
		return definition.default_value;
	}
	const std::int64_t converted = value;
	if (converted < definition.minimum || converted > definition.maximum) {
		godot::UtilityFunctions::push_warning(
				"godot-js-runtime ignored out-of-range project setting ",
				definition.name,
				"=",
				converted,
				" and used ",
				definition.default_value);
		return definition.default_value;
	}
	return converted;
}

} // namespace

void register_runtime_project_settings() {
	godot::ProjectSettings *settings = godot::ProjectSettings::get_singleton();
	if (settings == nullptr) {
		return;
	}
	for (const IntegerSetting &definition : SETTINGS) {
		if (!settings->has_setting(definition.name)) {
			settings->set_setting(definition.name, definition.default_value);
		}
		settings->set_initial_value(definition.name, definition.default_value);
		settings->set_as_basic(definition.name, true);
		godot::Dictionary property;
		property["name"] = definition.name;
		property["type"] = godot::Variant::INT;
		property["hint"] = godot::PROPERTY_HINT_RANGE;
		property["hint_string"] =
				godot::String::num_int64(definition.minimum) + "," +
				godot::String::num_int64(definition.maximum) + ",1" +
				definition.suffix;
		settings->add_property_info(property);
	}

	const char *name = runtime_project_setting::PRECONNECT;
	if (!settings->has_setting(name)) {
		settings->set_setting(name, godot::PackedStringArray());
	}
	settings->set_initial_value(name, godot::PackedStringArray());
	settings->set_as_basic(name, true);
	godot::Dictionary property;
	property["name"] = name;
	property["type"] = godot::Variant::PACKED_STRING_ARRAY;
	settings->add_property_info(property);
}

godot::PackedStringArray preconnect_origins_from_project_settings() {
	godot::ProjectSettings *settings = godot::ProjectSettings::get_singleton();
	return settings == nullptr
			? godot::PackedStringArray()
			: godot::PackedStringArray(settings->get_setting(runtime_project_setting::PRECONNECT, godot::PackedStringArray()));
}

RuntimeOptions runtime_options_from_project_settings() {
	godot::ProjectSettings *settings = godot::ProjectSettings::get_singleton();
	RuntimeOptions options;
	const std::uint64_t memory_limit_mb = static_cast<std::uint64_t>(read_setting(
			settings,
			setting_definition(runtime_project_setting::MEMORY_LIMIT_MB)));
	const std::uint64_t stack_limit_kb = static_cast<std::uint64_t>(read_setting(
			settings,
			setting_definition(runtime_project_setting::MAXIMUM_STACK_SIZE_KB)));
	options.memory_limit_bytes = static_cast<std::size_t>(memory_limit_mb * 1024U * 1024U);
	options.stack_limit_bytes = static_cast<std::size_t>(stack_limit_kb * 1024U);
	options.interrupt_interval_milliseconds = static_cast<std::uint64_t>(read_setting(
			settings,
			setting_definition(runtime_project_setting::INTERRUPT_INTERVAL_MILLISECONDS)));
	options.execution_timeout_milliseconds = static_cast<std::uint64_t>(read_setting(
			settings,
			setting_definition(runtime_project_setting::EXECUTION_TIMEOUT_MILLISECONDS)));
	options.max_jobs_per_pump = static_cast<std::size_t>(read_setting(
			settings,
			setting_definition(runtime_project_setting::MAXIMUM_PROMISE_JOBS_PER_FRAME)));
	options.garbage_growth_bytes = static_cast<std::size_t>(read_setting(
										   settings,
										   setting_definition(runtime_project_setting::GARBAGE_GROWTH_MB))) *
			1024U * 1024U;
	return options;
}

} // namespace godot_js_runtime
