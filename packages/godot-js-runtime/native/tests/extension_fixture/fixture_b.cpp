// Test GDExtension "godot_js_runtime_fixture_b": a second, independent GDExtension
// in the same project, with an engine singleton registered the way desktop
// integration extensions do (Engine.register_singleton), and a Material
// subclass that JavaScript assigns to object-typed engine and fixture_a
// properties.

#include <gdextension_interface.h>

#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/material.hpp>
#include <godot_cpp/classes/object.hpp>
#include <godot_cpp/classes/ref_counted.hpp>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/core/defs.hpp>
#include <godot_cpp/core/memory.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/string.hpp>

namespace godot_js_runtime_fixture {

using namespace godot;

class FixtureTool : public RefCounted {
	GDCLASS(FixtureTool, RefCounted)

protected:
	static void _bind_methods() {
		ClassDB::bind_method(D_METHOD("tool_name"), &FixtureTool::tool_name);
		ClassDB::bind_method(D_METHOD("twice", "value"), &FixtureTool::twice);
	}

public:
	String tool_name() const {
		return "fixture-b";
	}

	int64_t twice(int64_t value) const {
		return value * 2;
	}
};

// Derives from Material itself, like custom material extensions do: it is
// neither a BaseMaterial3D nor a ShaderMaterial, the classes that the
// inspector hint of GeometryInstance3D.material_override lists.
class FixtureMaterial : public Material {
	GDCLASS(FixtureMaterial, Material)

protected:
	static void _bind_methods() {
		ClassDB::bind_method(D_METHOD("material_tag"), &FixtureMaterial::material_tag);
	}

public:
	String material_tag() const {
		return "fixture-b-material";
	}
};

class FixtureService : public Object {
	GDCLASS(FixtureService, Object)

public:
	enum Channel {
		CHANNEL_MAIN = 0,
		CHANNEL_SIDE = 1,
	};

	static constexpr int64_t SERVICE_VERSION = 3;

protected:
	static void _bind_methods() {
		ClassDB::bind_method(D_METHOD("notify", "text"), &FixtureService::notify);
		ClassDB::bind_method(D_METHOD("get_channel_name", "channel"), &FixtureService::get_channel_name);
		ADD_SIGNAL(MethodInfo("notified", PropertyInfo(Variant::STRING, "text")));
		BIND_ENUM_CONSTANT(CHANNEL_MAIN);
		BIND_ENUM_CONSTANT(CHANNEL_SIDE);
		BIND_CONSTANT(SERVICE_VERSION);
	}

public:
	int64_t notify(const String &text) {
		emit_signal("notified", text);
		return text.length();
	}

	String get_channel_name(Channel channel) const {
		return channel == CHANNEL_SIDE ? "side" : "main";
	}
};

} // namespace godot_js_runtime_fixture

VARIANT_ENUM_CAST(godot_js_runtime_fixture::FixtureService::Channel);

namespace {

godot_js_runtime_fixture::FixtureService *service = nullptr;

void initialize_fixture_b(godot::ModuleInitializationLevel level) {
	if (level != godot::MODULE_INITIALIZATION_LEVEL_SCENE) {
		return;
	}
	GDREGISTER_CLASS(godot_js_runtime_fixture::FixtureTool);
	GDREGISTER_CLASS(godot_js_runtime_fixture::FixtureMaterial);
	GDREGISTER_CLASS(godot_js_runtime_fixture::FixtureService);
	service = memnew(godot_js_runtime_fixture::FixtureService);
	godot::Engine::get_singleton()->register_singleton("FixtureService", service);
}

void uninitialize_fixture_b(godot::ModuleInitializationLevel level) {
	if (level != godot::MODULE_INITIALIZATION_LEVEL_SCENE || service == nullptr) {
		return;
	}
	godot::Engine::get_singleton()->unregister_singleton("FixtureService");
	memdelete(service);
	service = nullptr;
}

} // namespace

extern "C" {

GDExtensionBool GDE_EXPORT godot_js_runtime_fixture_b_init(
		GDExtensionInterfaceGetProcAddress get_proc_address,
		const GDExtensionClassLibraryPtr library,
		GDExtensionInitialization *initialization) {
	godot::GDExtensionBinding::InitObject init(get_proc_address, library, initialization);
	init.register_initializer(initialize_fixture_b);
	init.register_terminator(uninitialize_fixture_b);
	init.set_minimum_library_initialization_level(godot::MODULE_INITIALIZATION_LEVEL_SCENE);
	return init.init();
}

} // extern "C"
