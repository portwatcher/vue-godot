#include <gdextension_interface.h>

#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/project_settings.hpp>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/core/defs.hpp>
#include <godot_cpp/godot.hpp>

#include "desktop_platform.h"
#ifdef __linux__
#include "linux/support.h"
#endif
#include "vuegodot_desktop.h"

using namespace godot;

static VueGodotDesktop *desktop_singleton = nullptr;

static Variant project_setting(const String &name, const Variant &fallback) {
	ProjectSettings *settings = ProjectSettings::get_singleton();
	if (settings == nullptr || !settings->has_setting(name)) {
		return fallback;
	}
	return settings->get_setting(name, fallback);
}

static void initialize_vuegodot_desktop(ModuleInitializationLevel p_level) {
	if (p_level == MODULE_INITIALIZATION_LEVEL_CORE) {
		vgd::LaunchSettings settings;
		Engine *engine = Engine::get_singleton();
		settings.editor_hint = engine != nullptr && engine->is_editor_hint();
		settings.launch_in_background = bool(project_setting("vue_godot_desktop/macos/launch_in_background", false));
		settings.accessory_policy = String(project_setting("vue_godot_desktop/macos/activation_policy", "regular")) == "accessory";
		settings.nonactivating_windows = bool(project_setting("vue_godot_desktop/macos/nonactivating_windows", true));
		settings.full_screen_accessory_switch = bool(project_setting("vue_godot_desktop/macos/full_screen_accessory_switch", true));
		settings.input_before_frame = bool(project_setting("vue_godot_desktop/macos/input_before_frame", true));
		settings.input_ends_pause = bool(project_setting("vue_godot_desktop/macos/input_ends_pause", true));
		vgd::core_init(settings);
		return;
	}
	if (p_level != MODULE_INITIALIZATION_LEVEL_SCENE) {
		return;
	}
	GDREGISTER_CLASS(VueGodotDesktop);
	// The editor process documents classes on a worker thread; it gets the
	// class but no singleton, which only matters to a running game.
	if (Engine::get_singleton()->is_editor_hint()) {
		return;
	}
	desktop_singleton = memnew(VueGodotDesktop);
	Engine::get_singleton()->register_singleton("VueGodotDesktop", desktop_singleton);
	vgd::scene_init(desktop_singleton);
}

static void uninitialize_vuegodot_desktop(ModuleInitializationLevel p_level) {
	if (p_level != MODULE_INITIALIZATION_LEVEL_SCENE) {
		return;
	}
	vgd::shutdown();
	if (desktop_singleton != nullptr) {
		Engine::get_singleton()->unregister_singleton("VueGodotDesktop");
		memdelete(desktop_singleton);
		desktop_singleton = nullptr;
	}
}

extern "C" {
GDExtensionBool GDE_EXPORT vuegodot_desktop_library_init(
		GDExtensionInterfaceGetProcAddress p_get_proc_address,
		const GDExtensionClassLibraryPtr p_library,
		GDExtensionInitialization *r_initialization) {
	GDExtensionBinding::InitObject init_obj(p_get_proc_address, p_library, r_initialization);
	init_obj.register_initializer(initialize_vuegodot_desktop);
	init_obj.register_terminator(uninitialize_vuegodot_desktop);
#ifdef __linux__
	// The events of an X server come only to a program that asks for them.
	init_obj.register_frame_callback([]() { vgd_linux::hotkey_frame(); });
#endif
	init_obj.set_minimum_library_initialization_level(MODULE_INITIALIZATION_LEVEL_CORE);
	return init_obj.init();
}
}
