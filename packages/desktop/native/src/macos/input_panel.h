// Non-activating NSPanel text input for macOS (Finding 5): becomes key without
// activating NSApp so the frontmost app stays active and macOS never switches
// Spaces on open, submit, or close. Plain AppKit (no Godot types), so
// scripts/check-input-panel.mjs tests it directly without showing any window.
#pragma once

#import <AppKit/AppKit.h>

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace vgd_macos {

struct InputPanelColor {
	double r = 0.0;
	double g = 0.0;
	double b = 0.0;
	double a = 1.0;
};

struct InputPanelConfig {
	// Rect in content points from the top-left of the parent window.
	double x = 0.0;
	double y = 0.0;
	double width = 200.0;
	double height = 34.0;
	double padding_left = 10.0;
	double padding_right = 10.0;
	double padding_top = 4.0;
	double padding_bottom = 4.0;
	double font_size = 14.0;
	bool has_padding_left = false;
	bool has_padding_right = false;
	bool has_padding_top = false;
	bool has_padding_bottom = false;
	bool has_font_size = false;
	int32_t max_length = 0;
	bool secret = false;
	std::string text;
	std::string placeholder;
	InputPanelColor text_color{ 0.15, 0.15, 0.18, 1.0 };
	InputPanelColor placeholder_color{ 0.45, 0.45, 0.50, 0.7 };
	// Test-only: configure the panel without ordering it on screen.
	bool no_order = false;
};

struct FallbackKeyboardSession {
	bool open = false;
	bool was_active = false;
	int32_t return_pid = 0;

	// Capture app activation and return target only on the initial transition so
	// a re-entrant begin_keyboard_input does not overwrite the original return app.
	bool begin(bool app_is_active, int32_t front_pid) {
		if (open) {
			return false;
		}
		open = true;
		was_active = app_is_active;
		return_pid = (!app_is_active && front_pid > 0) ? front_pid : 0;
		return true;
	}

	void reset() {
		open = false;
		was_active = false;
		return_pid = 0;
	}
};

struct InputPanelCallbacks {
	std::function<void(int64_t session, const std::string &text)> on_change;
	std::function<void(int64_t session, const std::string &text)> on_submit;
	std::function<void(int64_t session, const std::string &reason)> on_end;
};

// Safe NSString -> UTF-8 conversion (never passes NULL to std::string).
std::string nsstring_to_utf8(NSString *str);

// Truncate an NSString to at most max_code_points Unicode scalar values
// without ever splitting a UTF-16 surrogate pair (matching Godot LineEdit).
NSString *truncate_code_points(NSString *value, int32_t max_code_points);

// Convert a rect in top-left content points of parent_window into AppKit
// screen coordinates (origin bottom-left).
NSRect panel_screen_rect_for_content(NSRect content_screen_rect, double x, double y, double width, double height);

// Decide whether fallback end_keyboard_input may activate target_pid without
// risking a Space switch: false if this app was already active when input
// started, or if target_pid has no visible normal window on the active Space.
bool should_restore_app_on_space(int32_t target_pid, bool app_was_already_active, const std::vector<int32_t> &active_space_pids);

// PIDs of processes with a visible layer-0 window on the active Space.
std::vector<int32_t> active_space_window_pids();

// True when window is nil, hidden, miniaturized, or NSApp is hidden.
bool is_window_hidden_or_minimized(NSWindow *window);

// Open (or replace) the non-activating input panel over parent_window.
// Returns a positive session id on success, or 0 on failure.
int64_t input_panel_begin(NSWindow *parent_window, const InputPanelConfig &config, InputPanelCallbacks callbacks);

// Reposition or sync text of the active input panel session.
bool input_panel_update(int64_t session, NSWindow *parent_window, const InputPanelConfig &config, bool update_rect, bool update_text);

// Close the active input panel session (0 closes any active session).
bool input_panel_end(int64_t session);

// Close the active input panel if it is attached to parent_window, emitting on_end(reason).
bool input_panel_end_for_parent(NSWindow *parent_window, const char *reason);

// Release the shared panel on extension shutdown.
void input_panel_shutdown();

// Inspection helpers for native unit checks (no windows ordered on screen).
NSPanel *input_panel_instance_for_test();
NSTextField *input_panel_field_for_test();
NSTextField *input_panel_plain_field_for_test();
NSSecureTextField *input_panel_secure_field_for_test();
int64_t input_panel_active_session_for_test();
size_t input_panel_parent_observer_count_for_test();
bool input_panel_activate_editor_for_test();
void input_panel_simulate_change_for_test(const std::string &text);
void input_panel_notify_change_for_test();
void input_panel_enforce_max_length_for_test();
bool input_panel_simulate_command_for_test(SEL selector, NSTextView *editor_override);
void input_panel_simulate_resign_for_test();
void input_panel_simulate_parent_move_for_test(NSWindow *parent_window);
void input_panel_simulate_parent_screen_change_for_test(NSWindow *parent_window);
void input_panel_simulate_parent_miniaturize_for_test(NSWindow *parent_window);
void input_panel_simulate_app_hide_for_test();
void input_panel_simulate_parent_close_for_test(NSWindow *parent_window);
bool input_panel_simulate_key_equivalent_for_test(NSString *chars, NSEventModifierFlags modifiers);

} // namespace vgd_macos
