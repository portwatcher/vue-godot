// The calls that only macOS implements (Spaces, activation policy, input
// panel, Keychain, ...), for Windows and Linux.
#include "../desktop_platform.h"
#include "unsupported.h"

using namespace godot;

namespace vgd {

String computer_name() { return String(); }
bool set_window_all_spaces(int64_t, bool) { return false; }
bool get_window_all_spaces(int64_t) { return false; }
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
int64_t keychain_get_async(const String &, const String &, bool) { return 0; }
int64_t keychain_set_async(const String &, const String &, const String &, bool) { return 0; }
int64_t keychain_delete_async(const String &, const String &, bool) { return 0; }

} // namespace vgd
