// Shared parts of the Windows implementation. Everything runs on Godot's main
// thread: the messages of the service window come through Godot's own message
// loop, and signals are emitted deferred, so no Windows callback enters a
// script. A headless run has no message loop and so gets no messages.
#pragma once

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/string.hpp>
#include <godot_cpp/variant/variant.hpp>

#include <string>

namespace vgd_windows {

/** Timers of the service window. */
enum ServiceTimer : UINT_PTR {
	TIMER_HOTKEY = 1,
	TIMER_MICROPHONE,
	TIMER_SCREEN_STATE,
	TIMER_CAPTURE,
};

/**
 * The hidden window that receives this add-on's messages; made at the first
 * use. Not a message-only window: those get no power notifications.
 */
HWND service_window();

/** The window of a native handle, if it is a window of this process. */
HWND own_window(int64_t handle);

/** Emit a signal of the singleton at the next idle time of the main loop. */
void emit_deferred(const char *signal, const godot::Variant &first);
void emit_deferred(const char *signal, const godot::Variant &first, const godot::Variant &second);

godot::Dictionary success();
godot::Dictionary failure(const char *error, int64_t code = 0);

std::wstring to_wide(const godot::String &text);

// Message handlers of the modules; true when the message was theirs.
bool hotkey_message(UINT message, WPARAM wparam);
bool microphone_message(UINT message, WPARAM wparam, LPARAM lparam);
bool screen_state_message(UINT message, WPARAM wparam, LPARAM lparam);
bool screen_capture_message(UINT message, WPARAM wparam);

// Release everything of a module (the extension shuts down).
void hotkey_shutdown();
void click_region_shutdown();
void microphone_shutdown();
void screen_state_shutdown();
void screen_capture_shutdown();

/** The desktop is not visible to the user: locked, screensaver, display off or suspended. */
bool screen_away();

} // namespace vgd_windows
