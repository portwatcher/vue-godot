// Platform layer of the vuegodot_desktop GDExtension.
// macos/desktop_macos.mm implements it on macOS and windows/*.cpp the part that
// Windows needs; stub/*.cpp reports "unsupported" for the rest.
#pragma once

#include <godot_cpp/classes/object.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/packed_vector2_array.hpp>
#include <godot_cpp/variant/string.hpp>

namespace vgd {

struct LaunchSettings {
	bool editor_hint = false;
	bool launch_in_background = false;
	// Plain types only: this struct has static storage, and a godot::String
	// must not be built before the GDExtension interface exists.
	bool accessory_policy = false; // vue_godot_desktop/macos/activation_policy == "accessory"
	bool nonactivating_windows = true; // vue_godot_desktop/macos/nonactivating_windows
	bool full_screen_accessory_switch = true; // vue_godot_desktop/macos/full_screen_accessory_switch
	bool input_before_frame = true; // vue_godot_desktop/macos/input_before_frame
	bool input_ends_pause = true; // vue_godot_desktop/macos/input_ends_pause
};

// Called at MODULE_INITIALIZATION_LEVEL_CORE, before the main window exists.
void core_init(const LaunchSettings &settings);
// Called at MODULE_INITIALIZATION_LEVEL_SCENE after the singleton exists.
void scene_init(godot::Object *singleton);
void shutdown();

godot::String platform_name();
// User-visible computer name (macOS: System Settings › General › About › Name); empty when unknown.
godot::String computer_name();
godot::PackedStringArray supported_features();

// Windows are addressed by DisplayServer.window_get_native_handle(WINDOW_HANDLE, id).
bool set_window_all_spaces(int64_t handle, bool enabled);
bool get_window_all_spaces(int64_t handle);
bool order_out_window(int64_t handle);
bool order_front_window(int64_t handle, bool make_key);
bool is_window_on_screen(int64_t handle);
// Clicks on a non-activating window do not activate the app.
bool set_window_nonactivating(int64_t handle, bool enabled);
// NSWindow.isOnActiveSpace (false for a hidden window).
bool is_window_on_active_space(int64_t handle);
bool is_window_nonactivating(int64_t handle);
// NSWindow.windowNumber, the window list's kCGWindowNumber (0 without a window).
int64_t get_window_number(int64_t handle);
// How the add-on placed an all-Spaces window on the active Space: found,
// status ("idle", "pending", "placed", "recreate", "failed"), attempts,
// accessory_switch, all_spaces, on_active_space, switch_active.
godot::Dictionary get_window_space_placement(int64_t handle);
// Before Godot makes a new all-Spaces window: switch to the accessory policy
// for its placement while the app has the regular policy and is not active.
// True while that switch is on.
bool prepare_all_spaces_show();
// The app can make this native window anew (DesktopWindow other than the main
// window): a placement may ask for that ("recreate").
bool set_window_recreatable(int64_t handle, bool enabled);
// Scroll and magnify events of this window: the singleton emits
// window_wheel(handle, info) with the deltas, the phase and the momentum
// phase that Godot's input events do not carry. Godot still gets the event.
bool set_window_wheel_events(int64_t handle, bool enabled);
// One frame change: content size in points, the point at (anchor_x,
// anchor_y) of the window (fractions of its size from the top-left) stays
// where it is; keep_on_screen moves the result into the screen's usable area.
// ok, x, y, width, height (points, screen coordinates from the top-left of
// the primary screen).
godot::Dictionary set_window_size_anchored(int64_t handle, double width, double height, double anchor_x, double anchor_y, bool keep_on_screen);
// isOpaque, backgroundColor alpha, hasShadow, alphaValue and the content
// layer's opaque flag: what makes a window see-through, read without a capture.
godot::Dictionary get_window_appearance(int64_t handle);

// Windows: the mouse area of a window without a cut in its picture (Godot's
// SetWindowRgn cuts both). points: a polygon in client pixels; none: every
// click goes to the window below. enabled false: the whole window takes input.
bool set_window_click_region(int64_t handle, bool enabled, const godot::PackedVector2Array &points);
// Windows: a mouse button is down over another program now. Godot sees such a
// press only while one of its windows has the focus.
bool is_pointer_pressed_outside_app();

// "regular" | "accessory" | "prohibited" | "unsupported"
bool set_activation_policy(const godot::String &policy);
godot::String get_activation_policy();
godot::Dictionary activate_app();
// While held, macOS does not App-Nap the app (visible desktop windows keep their frame rate).
bool set_app_nap_suppressed(bool suppressed);
bool is_app_nap_suppressed();
bool is_app_active();
bool yield_focus();
godot::Dictionary begin_keyboard_input(int64_t handle);
godot::Dictionary end_keyboard_input(int64_t handle, bool restore_previous_app);
// Non-activating NSPanel single-line text input positioned over a Godot
// control (macOS, feature "nonactivating-input-panel"): becomes key without
// activating NSApp so the frontmost app stays active and Spaces never switch.
// Signals: input_panel_changed(session, text), input_panel_submitted(session, text),
// input_panel_ended(session, reason).
godot::Dictionary begin_input_panel(int64_t handle, const godot::Dictionary &options);
bool update_input_panel(int64_t session, int64_t handle, const godot::Dictionary &options);
bool end_input_panel(int64_t session);
// macOS status-bar template image (feature "tray-template-icon"): marks the
// NSStatusItem button's NSImage as a template image and adjusts its point size
// for 2x Retina bitmaps. Options: template (bool), tooltip (String),
// x/y/width/height (Godot status_indicator_get_rect pixels), scale (double).
godot::Dictionary set_status_indicator_template(const godot::Dictionary &options);
godot::Dictionary finish_launch();
godot::Dictionary get_launch_info();

// Windows: name is the entry's name (empty: the project name), executable the
// program it starts (empty: this one). macOS always means the app bundle.
godot::Dictionary login_item_status(const godot::String &name, const godot::String &executable);
godot::Dictionary login_item_set(bool enabled, const godot::String &name, const godot::String &executable);

// key: "A".."Z", "0".."9", "F1".."F20", "Space", "Return", "Escape", "Tab",
// "Left", "Right", "Up", "Down". modifiers: 1 shift, 2 ctrl, 4 alt, 8 cmd.
godot::Dictionary hotkey_register(const godot::String &key, int64_t modifiers);
// Whether hotkey_register could work, without registering: ok, or error
// "unknown-key" | "system-shortcut" (an enabled macOS shortcut uses it) | "unsupported".
godot::Dictionary hotkey_check(const godot::String &key, int64_t modifiers);
bool hotkey_unregister(int64_t id);
int64_t hotkey_count();

// Keychain (generic passwords): each call returns a request id at once (0 when
// unavailable) and runs off the main thread; the singleton emits
// keychain_result(request_id, result) on the main thread when it is done.
// allow_interaction false: a request that would need a Keychain prompt fails
// with interaction_required instead of showing it.
int64_t keychain_get_async(const godot::String &service, const godot::String &account, bool allow_interaction);
int64_t keychain_set_async(const godot::String &service, const godot::String &account, const godot::String &value, bool allow_interaction);
int64_t keychain_delete_async(const godot::String &service, const godot::String &account, bool allow_interaction);

// "granted" | "denied" | "prompt" | "unknown"
godot::String microphone_status();
godot::Dictionary microphone_request();

// Microphone capture between an explicit start and stop (the app keeps
// Godot's audio/driver/enable_input off, so no prompt comes at start). Start
// refuses without the permission ("not-granted") and never opens the device
// then. Start and stop return at once: the device opens and closes on the
// add-on's own queue, and microphone_capture_started(session, result) gives
// the start's answer (ok with the device, or the error; "stopped" when a stop
// or a newer start came first, and the device is closed then). Options:
// block_ms (20), max_queue_ms (1000), voice_processing (false). When
// something is ready the singleton emits
// microphone_capture_ready(session) once; microphone_capture_drain(session)
// returns items in order: blocks (frames as a PackedVector2Array with the
// mono sample in x and y, sample_rate, frame_count, rms, peak,
// dropped_before) and events (device-changed, device-lost, error).
godot::Dictionary microphone_capture_start(const godot::Dictionary &options);
bool microphone_capture_stop();
godot::Dictionary microphone_capture_drain(int64_t session);
godot::Dictionary microphone_capture_state();
// The input devices, the system's default first: id (the same after a restart)
// and name. Opens none of them and asks for no permission.
godot::Array microphone_devices();

// What the screen shows the user now, without polling: ok, locked,
// screensaver, displays_asleep, session_active (this user's session is on
// the console), system_sleeping. The singleton emits
// screen_state_changed(state) when one of them changes.
godot::Dictionary get_screen_state();

// Screen capture (macOS 14+, ScreenCaptureKit). Status without a prompt:
// ok, supported, granted, requested (this run asked).
godot::Dictionary screen_capture_status();
// The system prompt (macOS shows it once per app), then the status.
godot::Dictionary screen_capture_request();
// Windows: the system's picker, where the user selects a window or a display.
// The selection is the permission; it lasts until screen_capture_release().
// The status has selecting while the picker is open.
bool screen_capture_pick(int64_t owner);
// One picture of a display (Windows: of the selection), taken and processed off the main thread: the
// request id at once (0: not possible here); the singleton emits
// screen_capture_result(request_id, result) on the main thread. Options:
// window (native handle) or screen (Godot index), max_width, max_height,
// format ("jpeg" | "png" | "none"), quality, columns, rows, previous (the
// luma grid of an earlier picture), skip_below, include_own_windows.
int64_t screen_capture_async(const godot::Dictionary &options);
// Drop the cached shareable content (the next picture fetches it again).
void screen_capture_release();

} // namespace vgd
