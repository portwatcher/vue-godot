#include "rtc_connection.h"
#include "video_decoder.h"

#include <gdextension_interface.h>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/godot.hpp>

using namespace godot;

#ifdef WEB_ENABLED
/// Whether this browser can have connections. The first call starts web/browser.js.
bool has_browser_connections();
#endif

static void initialize(ModuleInitializationLevel level) {
	if (level == MODULE_INITIALIZATION_LEVEL_SCENE) {
#ifdef WEB_ENABLED
		// Without the classes there is no RTCPeerConnection for the app either.
		if (!has_browser_connections()) {
			return;
		}
#endif
		if (const VgwDecoder *decoder = system_decoder()) {
			vgw_set_decoder(decoder);
		}
		GDREGISTER_INTERNAL_CLASS(RtcFrames);
		GDREGISTER_INTERNAL_CLASS(RtcPlayback);
		GDREGISTER_CLASS(RtcScreen);
		GDREGISTER_CLASS(RtcSpeaker);
		GDREGISTER_CLASS(RtcConnection);
	}
}

static void uninitialize(ModuleInitializationLevel level) {
	if (level == MODULE_INITIALIZATION_LEVEL_SCENE) {
		vgw_shutdown();
	}
}

extern "C" GDExtensionBool GDE_EXPORT vuegodot_webrtc_library_init(GDExtensionInterfaceGetProcAddress get_proc_address,
		GDExtensionClassLibraryPtr library, GDExtensionInitialization *initialization) {
	GDExtensionBinding::InitObject init(get_proc_address, library, initialization);
	init.register_initializer(initialize);
	init.register_terminator(uninitialize);
	init.set_minimum_library_initialization_level(MODULE_INITIALIZATION_LEVEL_SCENE);
	return init.init();
}
