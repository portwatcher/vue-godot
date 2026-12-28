#include "vuegodot_ios.h"

#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/godot.hpp>

using namespace godot;

static VueGodotIos *singleton = nullptr;

static void initialize_vuegodot_ios(ModuleInitializationLevel level) {
	if (level == MODULE_INITIALIZATION_LEVEL_CORE) {
		VueGodotIos::listen_for_links();
	}
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE) {
		return;
	}
	GDREGISTER_CLASS(VueGodotIos);
	singleton = memnew(VueGodotIos);
	Engine::get_singleton()->register_singleton("VueGodotIos", singleton);
}

static void uninitialize_vuegodot_ios(ModuleInitializationLevel level) {
	if (level != MODULE_INITIALIZATION_LEVEL_SCENE || !singleton) {
		return;
	}
	Engine::get_singleton()->unregister_singleton("VueGodotIos");
	memdelete(singleton);
	singleton = nullptr;
}

extern "C" GDExtensionBool GDE_EXPORT vuegodot_ios_library_init(
		GDExtensionInterfaceGetProcAddress get_proc_address,
		GDExtensionClassLibraryPtr library,
		GDExtensionInitialization *initialization) {
	GDExtensionBinding::InitObject init(get_proc_address, library, initialization);
	init.register_initializer(initialize_vuegodot_ios);
	init.register_terminator(uninitialize_vuegodot_ios);
	init.set_minimum_library_initialization_level(MODULE_INITIALIZATION_LEVEL_CORE);
	return init.init();
}
