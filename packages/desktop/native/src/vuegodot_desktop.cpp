#include "vuegodot_desktop.h"

#include "desktop_platform.h"

#ifndef VUEGODOT_DESKTOP_VERSION
#define VUEGODOT_DESKTOP_VERSION "0.0.0"
#endif

namespace godot {

void VueGodotDesktop::_bind_methods() {
	ClassDB::bind_method(D_METHOD("get_version"), &VueGodotDesktop::get_version);
	ClassDB::bind_method(D_METHOD("get_platform"), &VueGodotDesktop::get_platform);
	ClassDB::bind_method(D_METHOD("get_computer_name"), &VueGodotDesktop::get_computer_name);
	ClassDB::bind_method(D_METHOD("get_supported_features"), &VueGodotDesktop::get_supported_features);

	ClassDB::bind_method(D_METHOD("set_window_all_spaces", "handle", "enabled"), &VueGodotDesktop::set_window_all_spaces);
	ClassDB::bind_method(D_METHOD("get_window_all_spaces", "handle"), &VueGodotDesktop::get_window_all_spaces);
	ClassDB::bind_method(D_METHOD("order_out_window", "handle"), &VueGodotDesktop::order_out_window);
	ClassDB::bind_method(D_METHOD("order_front_window", "handle", "make_key"), &VueGodotDesktop::order_front_window);
	ClassDB::bind_method(D_METHOD("is_window_on_screen", "handle"), &VueGodotDesktop::is_window_on_screen);
	ClassDB::bind_method(D_METHOD("set_window_nonactivating", "handle", "enabled"), &VueGodotDesktop::set_window_nonactivating);
	ClassDB::bind_method(D_METHOD("is_window_on_active_space", "handle"), &VueGodotDesktop::is_window_on_active_space);
	ClassDB::bind_method(D_METHOD("is_window_nonactivating", "handle"), &VueGodotDesktop::is_window_nonactivating);
	ClassDB::bind_method(D_METHOD("get_window_number", "handle"), &VueGodotDesktop::get_window_number);
	ClassDB::bind_method(D_METHOD("get_window_space_placement", "handle"), &VueGodotDesktop::get_window_space_placement);
	ClassDB::bind_method(D_METHOD("prepare_all_spaces_show"), &VueGodotDesktop::prepare_all_spaces_show);
	ClassDB::bind_method(D_METHOD("set_window_recreatable", "handle", "enabled"), &VueGodotDesktop::set_window_recreatable);
	ClassDB::bind_method(D_METHOD("set_window_wheel_events", "handle", "enabled"), &VueGodotDesktop::set_window_wheel_events);
	ClassDB::bind_method(D_METHOD("set_window_size_anchored", "handle", "width", "height", "anchor_x", "anchor_y", "keep_on_screen"), &VueGodotDesktop::set_window_size_anchored);
	ClassDB::bind_method(D_METHOD("get_window_appearance", "handle"), &VueGodotDesktop::get_window_appearance);

	ClassDB::bind_method(D_METHOD("set_window_click_region", "handle", "enabled", "points"), &VueGodotDesktop::set_window_click_region);
	ClassDB::bind_method(D_METHOD("is_pointer_pressed_outside_app"), &VueGodotDesktop::is_pointer_pressed_outside_app);

	ClassDB::bind_method(D_METHOD("set_activation_policy", "policy"), &VueGodotDesktop::set_activation_policy);
	ClassDB::bind_method(D_METHOD("get_activation_policy"), &VueGodotDesktop::get_activation_policy);
	ClassDB::bind_method(D_METHOD("activate_app"), &VueGodotDesktop::activate_app);
	ClassDB::bind_method(D_METHOD("set_app_nap_suppressed", "suppressed"), &VueGodotDesktop::set_app_nap_suppressed);
	ClassDB::bind_method(D_METHOD("is_app_nap_suppressed"), &VueGodotDesktop::is_app_nap_suppressed);
	ClassDB::bind_method(D_METHOD("is_app_active"), &VueGodotDesktop::is_app_active);
	ClassDB::bind_method(D_METHOD("yield_focus"), &VueGodotDesktop::yield_focus);
	ClassDB::bind_method(D_METHOD("begin_keyboard_input", "handle"), &VueGodotDesktop::begin_keyboard_input);
	ClassDB::bind_method(D_METHOD("end_keyboard_input", "handle", "restore_previous_app"), &VueGodotDesktop::end_keyboard_input);
	ClassDB::bind_method(D_METHOD("begin_input_panel", "handle", "options"), &VueGodotDesktop::begin_input_panel);
	ClassDB::bind_method(D_METHOD("update_input_panel", "session", "handle", "options"), &VueGodotDesktop::update_input_panel);
	ClassDB::bind_method(D_METHOD("end_input_panel", "session"), &VueGodotDesktop::end_input_panel);
	ClassDB::bind_method(D_METHOD("set_status_indicator_template", "options"), &VueGodotDesktop::set_status_indicator_template);
	ClassDB::bind_method(D_METHOD("finish_launch"), &VueGodotDesktop::finish_launch);
	ClassDB::bind_method(D_METHOD("get_launch_info"), &VueGodotDesktop::get_launch_info);

	ClassDB::bind_method(D_METHOD("login_item_status", "name", "executable"), &VueGodotDesktop::login_item_status, DEFVAL(String()), DEFVAL(String()));
	ClassDB::bind_method(D_METHOD("login_item_set", "enabled", "name", "executable"), &VueGodotDesktop::login_item_set, DEFVAL(String()), DEFVAL(String()));

	ClassDB::bind_method(D_METHOD("hotkey_register", "key", "modifiers"), &VueGodotDesktop::hotkey_register);
	ClassDB::bind_method(D_METHOD("hotkey_check", "key", "modifiers"), &VueGodotDesktop::hotkey_check);
	ClassDB::bind_method(D_METHOD("hotkey_unregister", "id"), &VueGodotDesktop::hotkey_unregister);
	ClassDB::bind_method(D_METHOD("hotkey_count"), &VueGodotDesktop::hotkey_count);

	ClassDB::bind_method(D_METHOD("keychain_get_async", "service", "account", "allow_interaction"), &VueGodotDesktop::keychain_get_async, DEFVAL(true));
	ClassDB::bind_method(D_METHOD("keychain_set_async", "service", "account", "value", "allow_interaction"), &VueGodotDesktop::keychain_set_async, DEFVAL(true));
	ClassDB::bind_method(D_METHOD("keychain_delete_async", "service", "account", "allow_interaction"), &VueGodotDesktop::keychain_delete_async, DEFVAL(true));

	ClassDB::bind_method(D_METHOD("microphone_status"), &VueGodotDesktop::microphone_status);
	ClassDB::bind_method(D_METHOD("microphone_request"), &VueGodotDesktop::microphone_request);

	ClassDB::bind_method(D_METHOD("microphone_capture_start", "options"), &VueGodotDesktop::microphone_capture_start);
	ClassDB::bind_method(D_METHOD("microphone_capture_stop"), &VueGodotDesktop::microphone_capture_stop);
	ClassDB::bind_method(D_METHOD("microphone_capture_drain", "session"), &VueGodotDesktop::microphone_capture_drain);
	ClassDB::bind_method(D_METHOD("microphone_capture_state"), &VueGodotDesktop::microphone_capture_state);
	ClassDB::bind_method(D_METHOD("microphone_devices"), &VueGodotDesktop::microphone_devices);
	ClassDB::bind_method(D_METHOD("get_screen_state"), &VueGodotDesktop::get_screen_state);
	ClassDB::bind_method(D_METHOD("screen_capture_status"), &VueGodotDesktop::screen_capture_status);
	ClassDB::bind_method(D_METHOD("screen_capture_request"), &VueGodotDesktop::screen_capture_request);
	ClassDB::bind_method(D_METHOD("screen_capture_pick", "owner"), &VueGodotDesktop::screen_capture_pick);
	ClassDB::bind_method(D_METHOD("screen_capture_async", "options"), &VueGodotDesktop::screen_capture_async);
	ClassDB::bind_method(D_METHOD("screen_capture_release"), &VueGodotDesktop::screen_capture_release);

	ADD_SIGNAL(MethodInfo("global_hotkey", PropertyInfo(Variant::INT, "id"), PropertyInfo(Variant::BOOL, "pressed")));
	ADD_SIGNAL(MethodInfo("microphone_permission_result", PropertyInfo(Variant::STRING, "status")));
	ADD_SIGNAL(MethodInfo("app_activation_changed", PropertyInfo(Variant::BOOL, "active")));
	ADD_SIGNAL(MethodInfo("window_space_placement", PropertyInfo(Variant::INT, "handle"), PropertyInfo(Variant::DICTIONARY, "result")));
	ADD_SIGNAL(MethodInfo("window_wheel", PropertyInfo(Variant::INT, "handle"), PropertyInfo(Variant::DICTIONARY, "info")));
	ADD_SIGNAL(MethodInfo("screen_state_changed", PropertyInfo(Variant::DICTIONARY, "state")));
	ADD_SIGNAL(MethodInfo("launch_finished", PropertyInfo(Variant::BOOL, "finished")));
	ADD_SIGNAL(MethodInfo("microphone_capture_ready", PropertyInfo(Variant::INT, "session")));
	ADD_SIGNAL(MethodInfo("microphone_capture_started", PropertyInfo(Variant::INT, "session"), PropertyInfo(Variant::DICTIONARY, "result")));
	ADD_SIGNAL(MethodInfo("screen_capture_result", PropertyInfo(Variant::INT, "request_id"), PropertyInfo(Variant::DICTIONARY, "result")));
	ADD_SIGNAL(MethodInfo("login_item_status_changed", PropertyInfo(Variant::STRING, "status")));
	ADD_SIGNAL(MethodInfo("keychain_result", PropertyInfo(Variant::INT, "request_id"), PropertyInfo(Variant::DICTIONARY, "result")));
	ADD_SIGNAL(MethodInfo("input_panel_changed", PropertyInfo(Variant::INT, "session"), PropertyInfo(Variant::STRING, "text")));
	ADD_SIGNAL(MethodInfo("input_panel_submitted", PropertyInfo(Variant::INT, "session"), PropertyInfo(Variant::STRING, "text")));
	ADD_SIGNAL(MethodInfo("input_panel_ended", PropertyInfo(Variant::INT, "session"), PropertyInfo(Variant::STRING, "reason")));
	ADD_SIGNAL(MethodInfo("window_minimized_changed", PropertyInfo(Variant::INT, "handle"), PropertyInfo(Variant::BOOL, "minimized")));
}

String VueGodotDesktop::get_version() const { return VUEGODOT_DESKTOP_VERSION; }
String VueGodotDesktop::get_platform() const { return vgd::platform_name(); }
String VueGodotDesktop::get_computer_name() const { return vgd::computer_name(); }
PackedStringArray VueGodotDesktop::get_supported_features() const { return vgd::supported_features(); }

bool VueGodotDesktop::set_window_all_spaces(int64_t handle, bool enabled) { return vgd::set_window_all_spaces(handle, enabled); }
bool VueGodotDesktop::get_window_all_spaces(int64_t handle) const { return vgd::get_window_all_spaces(handle); }
bool VueGodotDesktop::order_out_window(int64_t handle) { return vgd::order_out_window(handle); }
bool VueGodotDesktop::order_front_window(int64_t handle, bool make_key) { return vgd::order_front_window(handle, make_key); }
bool VueGodotDesktop::is_window_on_screen(int64_t handle) const { return vgd::is_window_on_screen(handle); }
bool VueGodotDesktop::set_window_nonactivating(int64_t handle, bool enabled) { return vgd::set_window_nonactivating(handle, enabled); }
bool VueGodotDesktop::is_window_on_active_space(int64_t handle) const { return vgd::is_window_on_active_space(handle); }
bool VueGodotDesktop::is_window_nonactivating(int64_t handle) const { return vgd::is_window_nonactivating(handle); }
int64_t VueGodotDesktop::get_window_number(int64_t handle) const { return vgd::get_window_number(handle); }
Dictionary VueGodotDesktop::get_window_space_placement(int64_t handle) const { return vgd::get_window_space_placement(handle); }
bool VueGodotDesktop::prepare_all_spaces_show() { return vgd::prepare_all_spaces_show(); }
bool VueGodotDesktop::set_window_recreatable(int64_t handle, bool enabled) { return vgd::set_window_recreatable(handle, enabled); }
bool VueGodotDesktop::set_window_wheel_events(int64_t handle, bool enabled) { return vgd::set_window_wheel_events(handle, enabled); }
Dictionary VueGodotDesktop::set_window_size_anchored(int64_t handle, double width, double height, double anchor_x, double anchor_y, bool keep_on_screen) {
	return vgd::set_window_size_anchored(handle, width, height, anchor_x, anchor_y, keep_on_screen);
}
Dictionary VueGodotDesktop::get_window_appearance(int64_t handle) const { return vgd::get_window_appearance(handle); }

bool VueGodotDesktop::set_window_click_region(int64_t handle, bool enabled, const PackedVector2Array &points) { return vgd::set_window_click_region(handle, enabled, points); }
bool VueGodotDesktop::is_pointer_pressed_outside_app() const { return vgd::is_pointer_pressed_outside_app(); }

bool VueGodotDesktop::set_activation_policy(const String &policy) { return vgd::set_activation_policy(policy); }
String VueGodotDesktop::get_activation_policy() const { return vgd::get_activation_policy(); }
Dictionary VueGodotDesktop::activate_app() { return vgd::activate_app(); }
bool VueGodotDesktop::set_app_nap_suppressed(bool suppressed) { return vgd::set_app_nap_suppressed(suppressed); }
bool VueGodotDesktop::is_app_nap_suppressed() const { return vgd::is_app_nap_suppressed(); }
bool VueGodotDesktop::is_app_active() const { return vgd::is_app_active(); }
bool VueGodotDesktop::yield_focus() { return vgd::yield_focus(); }
Dictionary VueGodotDesktop::begin_keyboard_input(int64_t handle) { return vgd::begin_keyboard_input(handle); }
Dictionary VueGodotDesktop::end_keyboard_input(int64_t handle, bool restore_previous_app) { return vgd::end_keyboard_input(handle, restore_previous_app); }
Dictionary VueGodotDesktop::begin_input_panel(int64_t handle, const Dictionary &options) { return vgd::begin_input_panel(handle, options); }
bool VueGodotDesktop::update_input_panel(int64_t session, int64_t handle, const Dictionary &options) { return vgd::update_input_panel(session, handle, options); }
bool VueGodotDesktop::end_input_panel(int64_t session) { return vgd::end_input_panel(session); }
Dictionary VueGodotDesktop::set_status_indicator_template(const Dictionary &options) { return vgd::set_status_indicator_template(options); }
Dictionary VueGodotDesktop::finish_launch() { return vgd::finish_launch(); }
Dictionary VueGodotDesktop::get_launch_info() const { return vgd::get_launch_info(); }

Dictionary VueGodotDesktop::login_item_status(const String &name, const String &executable) const { return vgd::login_item_status(name, executable); }
Dictionary VueGodotDesktop::login_item_set(bool enabled, const String &name, const String &executable) { return vgd::login_item_set(enabled, name, executable); }

Dictionary VueGodotDesktop::hotkey_register(const String &key, int64_t modifiers) { return vgd::hotkey_register(key, modifiers); }
Dictionary VueGodotDesktop::hotkey_check(const String &key, int64_t modifiers) const { return vgd::hotkey_check(key, modifiers); }
bool VueGodotDesktop::hotkey_unregister(int64_t id) { return vgd::hotkey_unregister(id); }
int64_t VueGodotDesktop::hotkey_count() const { return vgd::hotkey_count(); }

int64_t VueGodotDesktop::keychain_get_async(const String &service, const String &account, bool allow_interaction) { return vgd::keychain_get_async(service, account, allow_interaction); }
int64_t VueGodotDesktop::keychain_set_async(const String &service, const String &account, const String &value, bool allow_interaction) { return vgd::keychain_set_async(service, account, value, allow_interaction); }
int64_t VueGodotDesktop::keychain_delete_async(const String &service, const String &account, bool allow_interaction) { return vgd::keychain_delete_async(service, account, allow_interaction); }

String VueGodotDesktop::microphone_status() const { return vgd::microphone_status(); }
Dictionary VueGodotDesktop::microphone_request() { return vgd::microphone_request(); }
Dictionary VueGodotDesktop::microphone_capture_start(const Dictionary &options) { return vgd::microphone_capture_start(options); }
bool VueGodotDesktop::microphone_capture_stop() { return vgd::microphone_capture_stop(); }
Dictionary VueGodotDesktop::microphone_capture_drain(int64_t session) { return vgd::microphone_capture_drain(session); }
Dictionary VueGodotDesktop::microphone_capture_state() const { return vgd::microphone_capture_state(); }
Array VueGodotDesktop::microphone_devices() const { return vgd::microphone_devices(); }
Dictionary VueGodotDesktop::get_screen_state() const { return vgd::get_screen_state(); }
Dictionary VueGodotDesktop::screen_capture_status() const { return vgd::screen_capture_status(); }
Dictionary VueGodotDesktop::screen_capture_request() { return vgd::screen_capture_request(); }
bool VueGodotDesktop::screen_capture_pick(int64_t owner) { return vgd::screen_capture_pick(owner); }
int64_t VueGodotDesktop::screen_capture_async(const Dictionary &options) { return vgd::screen_capture_async(options); }
void VueGodotDesktop::screen_capture_release() { vgd::screen_capture_release(); }

} // namespace godot
