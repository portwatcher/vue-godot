// Windows part of the platform layer: windows, launch at login and the
// service window. The other modules are next to this file; what only macOS
// implements is in ../stub/macos_only_stub.cpp.
#include "support.h"

#include "../desktop_platform.h"

#include <godot_cpp/classes/os.hpp>
#include <godot_cpp/classes/project_settings.hpp>

using namespace godot;

namespace vgd_windows {

static Object *g_singleton = nullptr;
static HWND g_service = nullptr;
static constexpr wchar_t SERVICE_CLASS[] = L"VueGodotDesktop.Service";

// The class belongs to this DLL, not to the program that loaded it.
static HINSTANCE module_instance() {
	HMODULE module = nullptr;
	GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
			reinterpret_cast<LPCWSTR>(&module_instance), &module);
	return module;
}

static LRESULT CALLBACK service_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
	if (hotkey_message(message, wparam) || microphone_message(message, wparam, lparam) ||
			screen_state_message(message, wparam, lparam) || screen_capture_message(message, wparam)) {
		return 0;
	}
	return DefWindowProcW(window, message, wparam, lparam);
}

HWND service_window() {
	if (g_service == nullptr && g_singleton != nullptr) {
		WNDCLASSW wc{};
		wc.lpfnWndProc = service_proc;
		wc.hInstance = module_instance();
		wc.lpszClassName = SERVICE_CLASS;
		RegisterClassW(&wc);
		g_service = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, SERVICE_CLASS, L"", WS_POPUP,
				0, 0, 0, 0, nullptr, nullptr, wc.hInstance, nullptr);
	}
	return g_service;
}

HWND own_window(int64_t handle) {
	HWND window = reinterpret_cast<HWND>(handle);
	DWORD process = 0;
	if (window == nullptr || GetWindowThreadProcessId(window, &process) == 0 || process != GetCurrentProcessId()) {
		return nullptr;
	}
	return window;
}

void emit_deferred(const char *signal, const Variant &first) {
	if (g_singleton != nullptr) {
		g_singleton->call_deferred("emit_signal", signal, first);
	}
}

void emit_deferred(const char *signal, const Variant &first, const Variant &second) {
	if (g_singleton != nullptr) {
		g_singleton->call_deferred("emit_signal", signal, first, second);
	}
}

Dictionary success() {
	Dictionary result;
	result["ok"] = true;
	return result;
}

Dictionary failure(const char *error, int64_t code) {
	Dictionary result;
	result["ok"] = false;
	result["error"] = error;
	result["code"] = code;
	return result;
}

std::wstring to_wide(const String &text) {
	const Char16String utf16 = text.utf16();
	return std::wstring(reinterpret_cast<const wchar_t *>(utf16.get_data()), utf16.length());
}

} // namespace vgd_windows

using namespace vgd_windows;

namespace vgd {

void core_init(const LaunchSettings &) {}

void scene_init(Object *singleton) { g_singleton = singleton; }

void shutdown() {
	hotkey_shutdown();
	click_region_shutdown();
	microphone_shutdown();
	screen_capture_shutdown();
	screen_state_shutdown();
	if (g_service != nullptr) {
		DestroyWindow(g_service);
		g_service = nullptr;
	}
	UnregisterClassW(SERVICE_CLASS, module_instance());
	g_singleton = nullptr;
}

String platform_name() { return "windows"; }

PackedStringArray supported_features() {
	PackedStringArray features;
	for (const char *feature : { "real-hide", "click-region", "pointer-outside-press", "global-hotkey", "launch-at-login",
				 "microphone-permission", "microphone-capture", "microphone-list", "screen-state" }) {
		features.push_back(feature);
	}
	if (bool(screen_capture_status()["supported"])) {
		features.push_back("screen-capture");
		features.push_back("screen-capture-picker");
	}
	return features;
}

// Windows

bool order_out_window(int64_t handle) {
	HWND window = own_window(handle);
	if (window == nullptr) {
		return false;
	}
	// Minimized first: Godot draws nothing for a minimized window, but goes on
	// for one that is only hidden. Hidden, it has no taskbar button.
	ShowWindow(window, SW_MINIMIZE);
	ShowWindow(window, SW_HIDE);
	return IsWindowVisible(window) == FALSE;
}

bool order_front_window(int64_t handle, bool make_key) {
	HWND window = own_window(handle);
	if (window == nullptr) {
		return false;
	}
	// SW_RESTORE also gives a maximized window its state back.
	if (IsIconic(window)) {
		ShowWindow(window, make_key ? SW_RESTORE : SW_SHOWNOACTIVATE);
	} else {
		ShowWindow(window, make_key ? SW_SHOW : SW_SHOWNA);
	}
	if (make_key) {
		SetForegroundWindow(window);
	}
	return IsWindowVisible(window) != FALSE;
}

bool is_window_on_screen(int64_t handle) {
	HWND window = own_window(handle);
	return window != nullptr && IsWindowVisible(window) && !IsIconic(window);
}

bool is_pointer_pressed_outside_app() {
	if (((GetAsyncKeyState(VK_LBUTTON) | GetAsyncKeyState(VK_RBUTTON) | GetAsyncKeyState(VK_MBUTTON)) & 0x8000) == 0) {
		return false;
	}
	POINT point{};
	DWORD process = 0;
	if (!GetCursorPos(&point)) {
		return false;
	}
	GetWindowThreadProcessId(WindowFromPoint(point), &process);
	return process != GetCurrentProcessId();
}

// Launch at login: a value of the user's Run key.

static constexpr wchar_t RUN_KEY[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";

static std::wstring login_name(const String &name) {
	if (!name.is_empty()) {
		return to_wide(name);
	}
	return to_wide(String(ProjectSettings::get_singleton()->get_setting("application/config/name", "")));
}

static std::wstring login_command(const String &executable) {
	std::wstring path = to_wide(executable);
	if (path.empty()) {
		wchar_t own[32768];
		path.assign(own, GetModuleFileNameW(nullptr, own, ARRAYSIZE(own)));
	}
	// A Run value has at most 260 characters, with its quotes.
	if (path.empty() || path.size() > 258 || path.find(L'"') != std::wstring::npos) {
		return {};
	}
	return L"\"" + path + L"\"";
}

Dictionary login_item_status(const String &name, const String &executable) {
	if (!OS::get_singleton()->has_feature("template")) {
		Dictionary result = failure("not-exported");
		result["status"] = "unsupported";
		return result;
	}
	const std::wstring value = login_name(name);
	const std::wstring expected = login_command(executable);
	if (value.empty() || expected.empty()) {
		return failure("invalid-command");
	}
	wchar_t actual[262]{};
	DWORD size = sizeof(actual);
	const LSTATUS code = RegGetValueW(HKEY_CURRENT_USER, RUN_KEY, value.c_str(), RRF_RT_REG_SZ, nullptr, actual, &size);
	if (code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND) {
		Dictionary result = success();
		result["status"] = "not-registered";
		return result;
	}
	if (code != ERROR_SUCCESS || _wcsicmp(actual, expected.c_str()) != 0) {
		// The user's own entry, or another installation: never taken over.
		return failure("foreign-entry", code);
	}
	Dictionary result = success();
	result["status"] = "enabled";
	return result;
}

Dictionary login_item_set(bool enabled, const String &name, const String &executable) {
	const Dictionary before = login_item_status(name, executable);
	if (!bool(before["ok"]) || (String(before["status"]) == "enabled") == enabled) {
		return before;
	}
	const std::wstring value = login_name(name);
	const std::wstring command = login_command(executable);
	const LSTATUS code = enabled
			? RegSetKeyValueW(HKEY_CURRENT_USER, RUN_KEY, value.c_str(), REG_SZ, command.c_str(),
					  static_cast<DWORD>((command.size() + 1) * sizeof(wchar_t)))
			: RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN_KEY, value.c_str());
	return code == ERROR_SUCCESS ? login_item_status(name, executable) : failure("registry", code);
}

} // namespace vgd
