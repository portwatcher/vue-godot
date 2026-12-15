#ifndef GODOT_JS_RUNTIME_CLASS_REFLECTION_HPP
#define GODOT_JS_RUNTIME_CLASS_REFLECTION_HPP

#include <cstdint>
#include <string>
#include <vector>

#include <gdextension_interface.h>

namespace godot {
class Dictionary;
class Variant;
} // namespace godot

namespace godot_js_runtime {

// Run-time reflection of ClassDB classes. The generated binding tables
// describe the pinned Godot API; this module describes everything else
// that the running engine registers: classes of other GDExtensions and
// engine API newer than the pinned tables.

struct ReflectedArgument {
	std::string name;
	// Same type spelling as extension_api.json and the generated tables:
	// "int", "String", "Node3D", "enum::Node.ProcessMode",
	// "typedarray::Node", "Variant", ... Editor hints are resolved (see
	// property_value_type).
	std::string type;
};

struct ReflectedMethod {
	std::string name;
	std::vector<ReflectedArgument> arguments;
	std::uint16_t required_arguments_count = 0;
	bool is_static = false;
	bool is_vararg = false;
	bool is_virtual = false;
	// Godot 4.4 does not report method hashes through ClassDB; newer
	// engines do. Without a hash the binding calls by name.
	bool has_hash = false;
	std::uint32_t hash = 0;
	// Release export templates report ClassDB methods by name only. Then
	// the argument types are unknown ("Variant", checked by Godot), and so
	// is whether the method is static: the binding defines it both on the
	// prototype and on the constructor.
	bool name_only = false;
};

struct ReflectedProperty {
	std::string name;
	std::string type;
};

struct ReflectedSignal {
	std::string name;
};

struct ReflectedConstant {
	std::string name;
	std::int64_t value = 0;
};

struct ReflectedEnum {
	std::string name;
	std::vector<ReflectedConstant> values;
};

struct ReflectedClass {
	std::string name;
	std::string parent;
	bool instantiable = false;
	bool refcounted = false;
	// Members declared by this class only (no inherited members).
	std::vector<ReflectedMethod> methods;
	std::vector<ReflectedProperty> properties;
	std::vector<ReflectedSignal> signals;
	// Integer constants that do not belong to an enum, like the
	// "constants" section of extension_api.json.
	std::vector<ReflectedConstant> constants;
	std::vector<ReflectedEnum> enums;
};

const char *godot_call_error_name(GDExtensionCallErrorType error);

// Wraps a raw object pointer in a Variant without taking ownership.
godot::Variant object_variant(GDExtensionObjectPtr object);

// Calls a method of an engine singleton (ClassDB, Engine, ...) by name.
bool call_engine_singleton(
		const char *singleton,
		const char *method,
		const std::vector<godot::Variant> &arguments,
		godot::Variant &result,
		std::string &error);

// All classes registered in ClassDB, in ClassDB order.
bool reflect_class_list(std::vector<std::string> &classes, std::string &error);

// Parent class name; empty for Object.
bool reflect_parent_class(
		const std::string &class_name,
		std::string &parent,
		std::string &error);

// Names of the engine singletons (Engine.get_singleton_list()).
bool reflect_singleton_list(std::vector<std::string> &singletons, std::string &error);

// Reads all members that ClassDB registers for this class only.
bool reflect_class(
		const std::string &class_name,
		ReflectedClass &reflected,
		std::string &error);

// True when ClassDB has a setter for the property (asked one property at a
// time: only for properties that the binding defines).
bool reflect_property_writable(
		const std::string &class_name,
		const std::string &property_name);

// Converts a ClassDB PropertyInfo dictionary to the type spelling of
// extension_api.json, with editor hints resolved by property_value_type.
std::string reflected_type_name(const godot::Dictionary &property_info);

// Godot's API dump and ClassDB property lists spell some object types as
// editor hints (PROPERTY_HINT_RESOURCE_TYPE copies the hint string into the
// class name): a class list such as "BaseMaterial3D,ShaderMaterial" or
// "Texture2D,-AnimatedTexture", and a typed-array element such as
// "typedarray::24/17:Font". The list only filters the inspector; the setter
// accepts any object of the listed classes' nearest common ancestor.
// Returns that type ("Material", "Texture2D", "typedarray::Font"), and any
// other type unchanged.
std::string property_value_type(const std::string &type);

// True when property_value_type changes the type (cheap: no ClassDB calls).
bool is_property_type_hint(const char *type);

} // namespace godot_js_runtime

#endif // GODOT_JS_RUNTIME_CLASS_REFLECTION_HPP
