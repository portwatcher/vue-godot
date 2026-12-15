#include "godot_js_runtime/modules/class_reflection.hpp"

#include <algorithm>
#include <cctype>
#include <cstddef>
#include <cstdlib>
#include <cstring>
#include <unordered_set>

#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/string.hpp>
#include <godot_cpp/variant/string_name.hpp>
#include <godot_cpp/variant/variant.hpp>

#include "godot_js_runtime/runtime/string_conversion.hpp"

namespace godot_js_runtime {

namespace {

// Values of Godot's MethodFlags, PropertyUsageFlags and PropertyHint.
constexpr std::int64_t METHOD_FLAG_VIRTUAL = 8;
constexpr std::int64_t METHOD_FLAG_VARARG = 16;
constexpr std::int64_t METHOD_FLAG_STATIC = 32;
constexpr std::int64_t METHOD_FLAG_OBJECT_CORE = 64;
constexpr std::int64_t PROPERTY_USAGE_INTERNAL = 8;
constexpr std::int64_t PROPERTY_USAGE_GROUP = 64;
constexpr std::int64_t PROPERTY_USAGE_CATEGORY = 128;
constexpr std::int64_t PROPERTY_USAGE_SUBGROUP = 256;
constexpr std::int64_t PROPERTY_USAGE_CLASS_IS_BITFIELD = 512;
constexpr std::int64_t PROPERTY_USAGE_CLASS_IS_ENUM = 65536;
constexpr std::int64_t PROPERTY_HINT_ARRAY_TYPE = 31;
constexpr std::int64_t PROPERTY_HINT_DICTIONARY_TYPE = 38;

bool call_class_db(
		const char *method,
		const std::vector<godot::Variant> &arguments,
		godot::Variant &result,
		std::string &error) {
	return call_engine_singleton("ClassDB", method, arguments, result, error);
}

std::string dictionary_string(const godot::Dictionary &dictionary, const char *key) {
	const godot::Variant value = dictionary.get(godot::String(key), godot::Variant());
	return value.get_type() == godot::Variant::NIL
			? std::string()
			: standard_string(static_cast<godot::String>(value));
}

std::int64_t dictionary_integer(const godot::Dictionary &dictionary, const char *key) {
	const godot::Variant value = dictionary.get(godot::String(key), godot::Variant());
	return value.get_type() == godot::Variant::INT ? static_cast<std::int64_t>(value) : 0;
}

bool string_list(const godot::Variant &value, std::vector<std::string> &result) {
	result.clear();
	if (value.get_type() != godot::Variant::PACKED_STRING_ARRAY) {
		return false;
	}
	const godot::PackedStringArray names = value;
	result.reserve(static_cast<std::size_t>(names.size()));
	for (std::int64_t index = 0; index < names.size(); ++index) {
		result.push_back(standard_string(names[index]));
	}
	return true;
}

std::vector<ReflectedArgument> reflected_arguments(const godot::Dictionary &method) {
	std::vector<ReflectedArgument> arguments;
	const godot::Array list = method.get(godot::String("args"), godot::Array());
	arguments.reserve(static_cast<std::size_t>(list.size()));
	for (std::int64_t index = 0; index < list.size(); ++index) {
		const godot::Dictionary argument = list[index];
		ReflectedArgument reflected;
		reflected.name = dictionary_string(argument, "name");
		reflected.type = reflected_type_name(argument);
		arguments.push_back(std::move(reflected));
	}
	return arguments;
}

bool reflect_methods(
		const godot::StringName &class_name,
		ReflectedClass &reflected,
		std::string &error) {
	godot::Variant result;
	if (!call_class_db("class_get_method_list", { class_name, true }, result, error)) {
		return false;
	}
	const godot::Array methods = result;
	reflected.methods.reserve(static_cast<std::size_t>(methods.size()));
	for (std::int64_t index = 0; index < methods.size(); ++index) {
		const godot::Dictionary method = methods[index];
		ReflectedMethod entry;
		entry.name = dictionary_string(method, "name");
		if (entry.name.empty()) {
			continue;
		}
		if (!method.has(godot::String("args"))) {
			// Release export template: names only.
			if (entry.name[0] == '_') {
				continue;
			}
			godot::Variant count;
			std::string count_error;
			std::int64_t argument_count = 0;
			if (call_class_db(
						"class_get_method_argument_count",
						{ class_name, godot::StringName(godot_string(entry.name)), true },
						count,
						count_error) &&
					count.get_type() == godot::Variant::INT) {
				argument_count = static_cast<std::int64_t>(count);
			}
			for (std::int64_t argument = 0; argument < argument_count; ++argument) {
				entry.arguments.push_back(
						{ "argument_" + std::to_string(argument), "Variant" });
			}
			entry.is_vararg = true;
			entry.name_only = true;
			reflected.methods.push_back(std::move(entry));
			continue;
		}
		const std::int64_t flags = dictionary_integer(method, "flags");
		// Same filter as Godot's extension_api.json dump: hidden "_" methods
		// and core virtual methods are not part of the scripting API.
		const bool is_virtual = (flags & METHOD_FLAG_VIRTUAL) != 0;
		if ((is_virtual && (flags & METHOD_FLAG_OBJECT_CORE) != 0) ||
				(!is_virtual && entry.name[0] == '_')) {
			continue;
		}
		entry.is_static = (flags & METHOD_FLAG_STATIC) != 0;
		entry.is_vararg = (flags & METHOD_FLAG_VARARG) != 0;
		entry.is_virtual = (flags & METHOD_FLAG_VIRTUAL) != 0;
		entry.arguments = reflected_arguments(method);
		const godot::Array defaults = method.get(godot::String("default_args"), godot::Array());
		const std::size_t default_count = static_cast<std::size_t>(defaults.size());
		entry.required_arguments_count = static_cast<std::uint16_t>(
				entry.arguments.size() > default_count
						? entry.arguments.size() - default_count
						: 0U);
		const godot::Variant hash = method.get(godot::String("hash"), godot::Variant());
		if (hash.get_type() == godot::Variant::INT) {
			entry.has_hash = true;
			entry.hash = static_cast<std::uint32_t>(static_cast<std::int64_t>(hash));
		}
		reflected.methods.push_back(std::move(entry));
	}
	return true;
}

bool reflect_properties(
		const godot::StringName &class_name,
		ReflectedClass &reflected,
		std::string &error) {
	godot::Variant result;
	if (!call_class_db("class_get_property_list", { class_name, true }, result, error)) {
		return false;
	}
	const godot::Array properties = result;
	for (std::int64_t index = 0; index < properties.size(); ++index) {
		const godot::Dictionary property = properties[index];
		const std::int64_t usage = dictionary_integer(property, "usage");
		ReflectedProperty entry;
		entry.name = dictionary_string(property, "name");
		// Same filter as Godot's extension_api.json dump.
		if (entry.name.empty() || entry.name.find('/') != std::string::npos ||
				(usage & (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP |
								 PROPERTY_USAGE_SUBGROUP | PROPERTY_USAGE_INTERNAL)) != 0) {
			continue;
		}
		entry.type = reflected_type_name(property);
		reflected.properties.push_back(std::move(entry));
	}
	return true;
}

bool reflect_signals(
		const godot::StringName &class_name,
		ReflectedClass &reflected,
		std::string &error) {
	godot::Variant result;
	if (!call_class_db("class_get_signal_list", { class_name, true }, result, error)) {
		return false;
	}
	const godot::Array signals = result;
	for (std::int64_t index = 0; index < signals.size(); ++index) {
		const godot::Dictionary signal = signals[index];
		ReflectedSignal entry;
		entry.name = dictionary_string(signal, "name");
		if (!entry.name.empty()) {
			reflected.signals.push_back(std::move(entry));
		}
	}
	return true;
}

bool reflect_constants(
		const godot::StringName &class_name,
		ReflectedClass &reflected,
		std::string &error) {
	godot::Variant result;
	std::vector<std::string> enum_names;
	if (!call_class_db("class_get_enum_list", { class_name, true }, result, error) ||
			!string_list(result, enum_names)) {
		error = error.empty() ? "ClassDB.class_get_enum_list returned no list" : error;
		return false;
	}
	std::unordered_set<std::string> enum_members;
	for (const std::string &enum_name : enum_names) {
		ReflectedEnum entry;
		entry.name = enum_name;
		std::vector<std::string> members;
		if (!call_class_db(
					"class_get_enum_constants",
					{ class_name, godot::StringName(godot_string(enum_name)), true },
					result,
					error) ||
				!string_list(result, members)) {
			error = error.empty() ? "ClassDB.class_get_enum_constants returned no list" : error;
			return false;
		}
		for (const std::string &member : members) {
			godot::Variant value;
			if (!call_class_db(
						"class_get_integer_constant",
						{ class_name, godot::StringName(godot_string(member)) },
						value,
						error)) {
				return false;
			}
			entry.values.push_back({ member, static_cast<std::int64_t>(value) });
			enum_members.insert(member);
		}
		reflected.enums.push_back(std::move(entry));
	}
	std::vector<std::string> constants;
	if (!call_class_db("class_get_integer_constant_list", { class_name, true }, result, error) ||
			!string_list(result, constants)) {
		error = error.empty() ? "ClassDB.class_get_integer_constant_list returned no list" : error;
		return false;
	}
	for (const std::string &constant : constants) {
		if (enum_members.count(constant) > 0) {
			continue;
		}
		godot::Variant value;
		if (!call_class_db(
					"class_get_integer_constant",
					{ class_name, godot::StringName(godot_string(constant)) },
					value,
					error)) {
			return false;
		}
		reflected.constants.push_back({ constant, static_cast<std::int64_t>(value) });
	}
	return true;
}

constexpr char TYPED_ARRAY_PREFIX[] = "typedarray::";
constexpr std::size_t TYPED_ARRAY_PREFIX_LENGTH = sizeof(TYPED_ARRAY_PREFIX) - 1;
constexpr char TYPED_DICTIONARY_PREFIX[] = "typeddictionary::";
constexpr std::size_t MAX_CLASS_DEPTH = 64;

bool has_prefix(const char *value, const char *prefix, std::size_t length) {
	return std::strncmp(value, prefix, length) == 0;
}

std::string trimmed(const std::string &value) {
	const std::size_t first = value.find_first_not_of(" \t");
	if (first == std::string::npos) {
		return std::string();
	}
	const std::size_t last = value.find_last_not_of(" \t");
	return value.substr(first, last - first + 1);
}

// The class and its ancestors, nearest first.
std::vector<std::string> class_ancestry(const std::string &class_name) {
	std::vector<std::string> ancestry;
	std::string current = class_name;
	while (!current.empty() && ancestry.size() < MAX_CLASS_DEPTH) {
		ancestry.push_back(current);
		std::string parent;
		std::string error;
		if (!reflect_parent_class(current, parent, error)) {
			break;
		}
		current = parent;
	}
	return ancestry;
}

// "BaseMaterial3D,ShaderMaterial" -> "Material". Entries starting with "-"
// only hide subclasses from the inspector, so they do not narrow the type.
std::string class_list_value_type(const std::string &list) {
	if (list.find(',') == std::string::npos) {
		return trimmed(list);
	}
	std::vector<std::string> common;
	bool first = true;
	std::size_t start = 0;
	while (start <= list.size()) {
		std::size_t end = list.find(',', start);
		if (end == std::string::npos) {
			end = list.size();
		}
		const std::string entry = trimmed(list.substr(start, end - start));
		start = end + 1;
		if (entry.empty() || entry[0] == '-') {
			continue;
		}
		if (first) {
			common = class_ancestry(entry);
			first = false;
			continue;
		}
		const std::vector<std::string> ancestry = class_ancestry(entry);
		const auto shared = std::find_if(
				common.begin(),
				common.end(),
				[&ancestry](const std::string &name) {
					return std::find(ancestry.begin(), ancestry.end(), name) != ancestry.end();
				});
		common.erase(common.begin(), shared);
	}
	return common.empty() ? std::string("Object") : common.front();
}

// The editor's "type/hint:hint_string" spelling of a typed-array element:
// "24/17:Font" -> "Font", "27/0:" -> "Dictionary".
std::string array_element_value_type(const std::string &element) {
	const std::size_t colon = element.find(':');
	if (element.empty() || colon == std::string::npos ||
			std::isdigit(static_cast<unsigned char>(element[0])) == 0) {
		return class_list_value_type(element);
	}
	const long variant_type = std::strtol(element.c_str(), nullptr, 10);
	if (variant_type == godot::Variant::OBJECT) {
		const std::string classes = element.substr(colon + 1);
		return classes.empty() ? std::string("Object") : class_list_value_type(classes);
	}
	if (variant_type <= godot::Variant::NIL || variant_type >= godot::Variant::VARIANT_MAX) {
		return "Variant";
	}
	return standard_string(godot::Variant::get_type_name(
			static_cast<godot::Variant::Type>(variant_type)));
}

} // namespace

const char *godot_call_error_name(GDExtensionCallErrorType error) {
	switch (error) {
		case GDEXTENSION_CALL_OK:
			return "ok";
		case GDEXTENSION_CALL_ERROR_INVALID_METHOD:
			return "invalid method";
		case GDEXTENSION_CALL_ERROR_INVALID_ARGUMENT:
			return "invalid argument";
		case GDEXTENSION_CALL_ERROR_TOO_MANY_ARGUMENTS:
			return "too many arguments";
		case GDEXTENSION_CALL_ERROR_TOO_FEW_ARGUMENTS:
			return "too few arguments";
		case GDEXTENSION_CALL_ERROR_INSTANCE_IS_NULL:
			return "instance is null";
		case GDEXTENSION_CALL_ERROR_METHOD_NOT_CONST:
			return "method is not const";
	}
	return "unknown call error";
}

godot::Variant object_variant(GDExtensionObjectPtr object) {
	alignas(godot::Variant) std::byte storage[sizeof(godot::Variant)]{};
	GDExtensionVariantFromTypeConstructorFunc constructor =
			godot::internal::gdextension_interface_get_variant_from_type_constructor(
					GDEXTENSION_VARIANT_TYPE_OBJECT);
	constructor(storage, &object);
	godot::Variant result(reinterpret_cast<GDExtensionConstVariantPtr>(storage));
	godot::internal::gdextension_interface_variant_destroy(storage);
	return result;
}

bool call_engine_singleton(
		const char *singleton,
		const char *method,
		const std::vector<godot::Variant> &arguments,
		godot::Variant &result,
		std::string &error) {
	const godot::StringName singleton_name(singleton);
	GDExtensionObjectPtr owner =
			godot::internal::gdextension_interface_global_get_singleton(
					singleton_name._native_ptr());
	if (owner == nullptr) {
		error = std::string("Godot ") + singleton + " singleton is unavailable";
		return false;
	}
	std::vector<const godot::Variant *> pointers;
	pointers.reserve(arguments.size());
	for (const godot::Variant &argument : arguments) {
		pointers.push_back(&argument);
	}
	GDExtensionCallError call_error{};
	godot::Variant target = object_variant(owner);
	target.callp(
			godot::StringName(method),
			pointers.data(),
			static_cast<int>(pointers.size()),
			result,
			call_error);
	if (call_error.error != GDEXTENSION_CALL_OK) {
		error = std::string(singleton) + "." + method + " failed: " +
				godot_call_error_name(call_error.error) +
				" (argument=" + std::to_string(call_error.argument) +
				", expected_variant_type=" + std::to_string(call_error.expected) + ")";
		return false;
	}
	return true;
}

bool reflect_class_list(std::vector<std::string> &classes, std::string &error) {
	godot::Variant result;
	if (!call_class_db("get_class_list", {}, result, error)) {
		return false;
	}
	if (!string_list(result, classes)) {
		error = "ClassDB.get_class_list returned no list";
		return false;
	}
	return true;
}

bool reflect_parent_class(
		const std::string &class_name,
		std::string &parent,
		std::string &error) {
	godot::Variant result;
	if (!call_class_db(
				"get_parent_class",
				{ godot::StringName(godot_string(class_name)) },
				result,
				error)) {
		return false;
	}
	parent = standard_string(static_cast<godot::String>(result));
	return true;
}

bool reflect_singleton_list(std::vector<std::string> &singletons, std::string &error) {
	godot::Variant result;
	if (!call_engine_singleton("Engine", "get_singleton_list", {}, result, error)) {
		return false;
	}
	if (!string_list(result, singletons)) {
		error = "Engine.get_singleton_list returned no list";
		return false;
	}
	return true;
}

bool reflect_class(
		const std::string &class_name,
		ReflectedClass &reflected,
		std::string &error) {
	reflected = ReflectedClass{};
	reflected.name = class_name;
	const godot::StringName name(godot_string(class_name));
	godot::Variant result;
	if (!call_class_db("class_exists", { name }, result, error)) {
		return false;
	}
	if (!static_cast<bool>(result)) {
		error = "ClassDB has no class " + class_name;
		return false;
	}
	if (!reflect_parent_class(class_name, reflected.parent, error)) {
		return false;
	}
	if (!call_class_db("can_instantiate", { name }, result, error)) {
		return false;
	}
	reflected.instantiable = static_cast<bool>(result);
	if (!call_class_db(
				"is_parent_class",
				{ name, godot::StringName("RefCounted") },
				result,
				error)) {
		return false;
	}
	reflected.refcounted = static_cast<bool>(result);
	return reflect_methods(name, reflected, error) &&
			reflect_properties(name, reflected, error) &&
			reflect_signals(name, reflected, error) &&
			reflect_constants(name, reflected, error);
}

bool reflect_property_writable(
		const std::string &class_name,
		const std::string &property_name) {
	godot::Variant setter;
	std::string error;
	if (!call_class_db(
				"class_get_property_setter",
				{ godot::StringName(godot_string(class_name)),
						godot::StringName(godot_string(property_name)) },
				setter,
				error)) {
		return true;
	}
	return !static_cast<godot::String>(setter).is_empty();
}

std::string reflected_type_name(const godot::Dictionary &property_info) {
	const auto type = static_cast<godot::Variant::Type>(
			dictionary_integer(property_info, "type"));
	const std::string class_name = dictionary_string(property_info, "class_name");
	const std::int64_t usage = dictionary_integer(property_info, "usage");
	const std::int64_t hint = dictionary_integer(property_info, "hint");
	switch (type) {
		case godot::Variant::NIL:
			return "Variant";
		case godot::Variant::INT:
			if ((usage & PROPERTY_USAGE_CLASS_IS_BITFIELD) != 0 && !class_name.empty()) {
				return "bitfield::" + class_name;
			}
			if ((usage & PROPERTY_USAGE_CLASS_IS_ENUM) != 0 && !class_name.empty()) {
				return "enum::" + class_name;
			}
			return "int";
		case godot::Variant::OBJECT:
			return class_name.empty() ? "Object" : property_value_type(class_name);
		case godot::Variant::ARRAY: {
			const std::string element = dictionary_string(property_info, "hint_string");
			return hint == PROPERTY_HINT_ARRAY_TYPE && !element.empty()
					? property_value_type(TYPED_ARRAY_PREFIX + element)
					: "Array";
		}
		case godot::Variant::DICTIONARY: {
			const std::string elements = dictionary_string(property_info, "hint_string");
			return hint == PROPERTY_HINT_DICTIONARY_TYPE && !elements.empty()
					? "typeddictionary::" + elements
					: "Dictionary";
		}
		default:
			return standard_string(godot::Variant::get_type_name(type));
	}
}

bool is_property_type_hint(const char *type) {
	if (type == nullptr ||
			has_prefix(type, TYPED_DICTIONARY_PREFIX, sizeof(TYPED_DICTIONARY_PREFIX) - 1)) {
		return false;
	}
	if (has_prefix(type, TYPED_ARRAY_PREFIX, TYPED_ARRAY_PREFIX_LENGTH)) {
		const char *element = type + TYPED_ARRAY_PREFIX_LENGTH;
		return std::isdigit(static_cast<unsigned char>(element[0])) != 0 ||
				std::strchr(element, ',') != nullptr;
	}
	return std::strchr(type, ',') != nullptr;
}

std::string property_value_type(const std::string &type) {
	if (!is_property_type_hint(type.c_str())) {
		return type;
	}
	if (has_prefix(type.c_str(), TYPED_ARRAY_PREFIX, TYPED_ARRAY_PREFIX_LENGTH)) {
		return TYPED_ARRAY_PREFIX +
				array_element_value_type(type.substr(TYPED_ARRAY_PREFIX_LENGTH));
	}
	return class_list_value_type(type);
}

} // namespace godot_js_runtime
