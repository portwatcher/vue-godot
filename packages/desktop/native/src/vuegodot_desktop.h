#pragma once

#include <godot_cpp/classes/object.hpp>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/variant/packed_vector2_array.hpp>

namespace godot {

// Engine singleton "VueGodotDesktop". The TypeScript package @vue-godot/desktop
// wraps every method with a typed function; apps do not call it directly.
class VueGodotDesktop : public Object {
	GDCLASS(VueGodotDesktop, Object)

protected:
	static void _bind_methods();

public:
	String get_version() const;
	String get_platform() const;
	String get_computer_name() const;
	PackedStringArray get_supported_features() const;

	bool set_window_all_spaces(int64_t handle, bool enabled);
	bool get_window_all_spaces(int64_t handle) const;
	bool order_out_window(int64_t handle);
	bool order_front_window(int64_t handle, bool make_key);
	bool is_window_on_screen(int64_t handle) const;
	bool set_window_nonactivating(int64_t handle, bool enabled);
	bool is_window_on_active_space(int64_t handle) const;
	bool is_window_nonactivating(int64_t handle) const;
	int64_t get_window_number(int64_t handle) const;
	Dictionary get_window_space_placement(int64_t handle) const;
	bool prepare_all_spaces_show();
	bool set_window_recreatable(int64_t handle, bool enabled);
	bool set_window_wheel_events(int64_t handle, bool enabled);
	Dictionary set_window_size_anchored(int64_t handle, double width, double height, double anchor_x, double anchor_y, bool keep_on_screen);
	Dictionary get_window_appearance(int64_t handle) const;
	bool set_window_click_region(int64_t handle, bool enabled, const PackedVector2Array &points);
	bool is_pointer_pressed_outside_app() const;

	bool set_activation_policy(const String &policy);
	String get_activation_policy() const;
	Dictionary activate_app();
	bool set_app_nap_suppressed(bool suppressed);
	bool is_app_nap_suppressed() const;
	bool is_app_active() const;
	bool yield_focus();
	Dictionary begin_keyboard_input(int64_t handle);
	Dictionary end_keyboard_input(int64_t handle, bool restore_previous_app);
	Dictionary begin_input_panel(int64_t handle, const Dictionary &options);
	bool update_input_panel(int64_t session, int64_t handle, const Dictionary &options);
	bool end_input_panel(int64_t session);
	Dictionary set_status_indicator_template(const Dictionary &options);
	Dictionary finish_launch();
	Dictionary get_launch_info() const;

	Dictionary login_item_status(const String &name = String(), const String &executable = String()) const;
	Dictionary login_item_set(bool enabled, const String &name = String(), const String &executable = String());

	Dictionary hotkey_register(const String &key, int64_t modifiers);
	Dictionary hotkey_check(const String &key, int64_t modifiers) const;
	bool hotkey_unregister(int64_t id);
	int64_t hotkey_count() const;

	int64_t keychain_get_async(const String &service, const String &account, bool allow_interaction = true);
	int64_t keychain_set_async(const String &service, const String &account, const String &value, bool allow_interaction = true);
	int64_t keychain_delete_async(const String &service, const String &account, bool allow_interaction = true);

	String microphone_status() const;
	Dictionary microphone_request();

	Dictionary microphone_capture_start(const Dictionary &options);
	bool microphone_capture_stop();
	Dictionary microphone_capture_drain(int64_t session);
	Dictionary microphone_capture_state() const;
	Array microphone_devices() const;
	Dictionary get_screen_state() const;
	Dictionary screen_capture_status() const;
	Dictionary screen_capture_request();
	bool screen_capture_pick(int64_t owner);
	int64_t screen_capture_async(const Dictionary &options);
	void screen_capture_release();
};

} // namespace godot
