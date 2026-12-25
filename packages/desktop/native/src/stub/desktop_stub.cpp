// Linux: no native implementation yet. The calls that only macOS implements
// are in macos_only_stub.cpp, which Windows shares.
#include "../desktop_platform.h"
#include "unsupported.h"

using namespace godot;

namespace vgd {

void core_init(const LaunchSettings &) {}
void scene_init(Object *) {}
void shutdown() {}
String platform_name() { return "unsupported"; }
PackedStringArray supported_features() { return PackedStringArray(); }
bool order_out_window(int64_t) { return false; }
bool order_front_window(int64_t, bool) { return false; }
bool is_window_on_screen(int64_t) { return false; }
Dictionary login_item_status(const String &, const String &) { return unsupported(); }
Dictionary login_item_set(bool, const String &, const String &) { return unsupported(); }
Dictionary hotkey_register(const String &, int64_t) { return unsupported(); }
Dictionary hotkey_check(const String &, int64_t) { return unsupported(); }
bool hotkey_unregister(int64_t) { return false; }
int64_t hotkey_count() { return 0; }
String microphone_status() { return "unknown"; }
Dictionary microphone_request() { return unsupported(); }
Dictionary microphone_capture_start(const Dictionary &) { return unsupported(); }
bool microphone_capture_stop() { return false; }
Dictionary microphone_capture_drain(int64_t) { return unsupported(); }
Dictionary microphone_capture_state() {
	Dictionary result = unsupported();
	result["running"] = false;
	return result;
}
Array microphone_devices() { return Array(); }
Dictionary get_screen_state() {
	Dictionary result = unsupported();
	result["locked"] = false;
	result["screensaver"] = false;
	result["displays_asleep"] = false;
	result["session_active"] = true;
	result["system_sleeping"] = false;
	return result;
}
Dictionary screen_capture_status() {
	Dictionary result = unsupported();
	result["supported"] = false;
	result["granted"] = false;
	result["requested"] = false;
	return result;
}
Dictionary screen_capture_request() { return screen_capture_status(); }
int64_t screen_capture_async(const Dictionary &) { return 0; }
void screen_capture_release() {}

bool screen_capture_pick(int64_t) { return false; }
bool set_window_click_region(int64_t, bool, const PackedVector2Array &) { return false; }
bool is_pointer_pressed_outside_app() { return false; }

} // namespace vgd
