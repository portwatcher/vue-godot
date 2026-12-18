// Platforms without a native implementation yet (Windows, Linux): every call
// reports "unsupported" so that the TypeScript layer can return a typed
// unsupported-platform status. Phase 2 replaces functions one by one.
#include "desktop_platform.h"

using namespace godot;

namespace vgd {

static Dictionary unsupported() {
	Dictionary result;
	result["ok"] = false;
	result["error"] = "unsupported";
	return result;
}

void core_init(const LaunchSettings &) {}
void scene_init(Object *) {}
void shutdown() {}

String platform_name() { return "unsupported"; }
String computer_name() { return String(); }
PackedStringArray supported_features() { return PackedStringArray(); }

bool set_window_all_spaces(int64_t, bool) { return false; }
bool get_window_all_spaces(int64_t) { return false; }
bool order_out_window(int64_t) { return false; }
bool order_front_window(int64_t, bool) { return false; }
bool is_window_on_screen(int64_t) { return false; }
bool set_window_nonactivating(int64_t, bool) { return false; }
bool is_window_on_active_space(int64_t) { return false; }
bool is_window_nonactivating(int64_t) { return false; }
int64_t get_window_number(int64_t) { return 0; }
Dictionary get_window_space_placement(int64_t) {
	Dictionary result;
	result["found"] = false;
	return result;
}
bool prepare_all_spaces_show() { return false; }
bool set_window_recreatable(int64_t, bool) { return false; }
bool set_window_wheel_events(int64_t, bool) { return false; }
Dictionary set_window_size_anchored(int64_t, double, double, double, double, bool) { return unsupported(); }
Dictionary get_window_appearance(int64_t) {
	Dictionary result;
	result["found"] = false;
	return result;
}

bool set_activation_policy(const String &) { return false; }
String get_activation_policy() { return "unsupported"; }
Dictionary activate_app() { return unsupported(); }
bool set_app_nap_suppressed(bool) { return false; }
bool is_app_nap_suppressed() { return false; }
bool is_app_active() { return false; }
bool yield_focus() { return false; }
Dictionary begin_keyboard_input(int64_t) { return unsupported(); }
Dictionary end_keyboard_input(int64_t, bool) { return unsupported(); }
Dictionary begin_input_panel(int64_t, const Dictionary &) { return unsupported(); }
bool update_input_panel(int64_t, int64_t, const Dictionary &) { return false; }
bool end_input_panel(int64_t) { return false; }
Dictionary set_status_indicator_template(const Dictionary &) { return unsupported(); }
Dictionary finish_launch() { return unsupported(); }
Dictionary get_launch_info() { return unsupported(); }

Dictionary login_item_status() { return unsupported(); }
Dictionary login_item_set(bool) { return unsupported(); }

Dictionary hotkey_register(const String &, int64_t) { return unsupported(); }
Dictionary hotkey_check(const String &, int64_t) { return unsupported(); }
bool hotkey_unregister(int64_t) { return false; }
int64_t hotkey_count() { return 0; }

int64_t keychain_get_async(const String &, const String &, bool) { return 0; }
int64_t keychain_set_async(const String &, const String &, const String &, bool) { return 0; }
int64_t keychain_delete_async(const String &, const String &, bool) { return 0; }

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

} // namespace vgd
