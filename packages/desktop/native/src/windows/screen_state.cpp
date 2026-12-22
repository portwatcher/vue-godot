// What the screen shows the user. The display's power and the suspend come as
// messages. Windows sends none for the screensaver and the lock screen to
// every program, so a timer (1 s) compares the state after the first read.
#include "support.h"

#include "../desktop_platform.h"

using namespace godot;

namespace vgd_windows {

namespace {

struct State {
	bool locked = false;
	bool screensaver = false;
	bool displays_asleep = false;
	bool suspended = false;

	bool operator==(const State &other) const {
		return locked == other.locked && screensaver == other.screensaver && displays_asleep == other.displays_asleep &&
				suspended == other.suspended;
	}
	bool away() const { return locked || screensaver || displays_asleep || suspended; }
};

HPOWERNOTIFY g_power = nullptr;
bool g_displays_asleep = false;
bool g_suspended = false;
State g_reported;

// The lock screen, another user's session and the secure desktop (a UAC
// prompt) all replace the input desktop; they cannot be told apart here.
bool input_desktop_away() {
	HDESK input = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
	if (input == nullptr) {
		return true;
	}
	wchar_t name[128]{};
	const bool here = GetUserObjectInformationW(input, UOI_NAME, name, sizeof(name), nullptr) && _wcsicmp(name, L"Default") == 0;
	CloseDesktop(input);
	return !here;
}

State read_state() {
	State state;
	BOOL saver = FALSE;
	SystemParametersInfoW(SPI_GETSCREENSAVERRUNNING, 0, &saver, 0);
	state.screensaver = saver != FALSE;
	state.locked = input_desktop_away();
	state.displays_asleep = g_displays_asleep;
	state.suspended = g_suspended;
	return state;
}

Dictionary to_dictionary(const State &state) {
	Dictionary result = success();
	result["locked"] = state.locked;
	result["screensaver"] = state.screensaver;
	result["displays_asleep"] = state.displays_asleep;
	result["session_active"] = true;
	result["system_sleeping"] = state.suspended;
	return result;
}

void watch() {
	if (g_power != nullptr) {
		return;
	}
	HWND window = service_window();
	// Windows sends the present state at once.
	g_power = RegisterPowerSettingNotification(window, &GUID_SESSION_DISPLAY_STATUS, DEVICE_NOTIFY_WINDOW_HANDLE);
	SetTimer(window, TIMER_SCREEN_STATE, 1000, nullptr);
	g_reported = read_state();
}

void report() {
	const State state = read_state();
	if (!(state == g_reported)) {
		g_reported = state;
		emit_deferred("screen_state_changed", to_dictionary(state));
	}
}

} // namespace

bool screen_state_message(UINT message, WPARAM wparam, LPARAM lparam) {
	if (message == WM_TIMER && wparam == TIMER_SCREEN_STATE) {
		report();
		return true;
	}
	if (message != WM_POWERBROADCAST) {
		return false;
	}
	if (wparam == PBT_POWERSETTINGCHANGE && lparam != 0) {
		const auto *setting = reinterpret_cast<const POWERBROADCAST_SETTING *>(lparam);
		if (setting->PowerSetting == GUID_SESSION_DISPLAY_STATUS && setting->DataLength == sizeof(DWORD)) {
			g_displays_asleep = *reinterpret_cast<const DWORD *>(setting->Data) == 0;
		}
	} else if (wparam == PBT_APMSUSPEND) {
		g_suspended = true;
	} else if (wparam == PBT_APMRESUMEAUTOMATIC || wparam == PBT_APMRESUMESUSPEND) {
		g_suspended = false;
	}
	if (g_power != nullptr) {
		report();
	}
	return false; // DefWindowProc answers the system
}

bool screen_away() {
	watch();
	return read_state().away();
}

void screen_state_shutdown() {
	if (g_power != nullptr) {
		KillTimer(service_window(), TIMER_SCREEN_STATE);
		UnregisterPowerSettingNotification(g_power);
		g_power = nullptr;
	}
}

} // namespace vgd_windows

using namespace vgd_windows;

namespace vgd {

Dictionary get_screen_state() {
	watch();
	return to_dictionary(read_state());
}

} // namespace vgd
