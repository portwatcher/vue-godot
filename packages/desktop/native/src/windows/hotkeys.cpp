// Global hotkeys with RegisterHotKey. Windows reports only the press; while a
// hotkey is held a timer looks for the release, also without the focus.
#include "support.h"

#include "../desktop_platform.h"

#include <map>

using namespace godot;

namespace vgd_windows {

namespace {

constexpr int64_t SHIFT = 1, CTRL = 2, ALT = 4, WIN = 8;
constexpr UINT RELEASE_INTERVAL_MS = 20;

struct Hotkey {
	UINT key;
	int64_t modifiers;
	bool held;
};

std::map<int, Hotkey> g_hotkeys;
int g_next_id = 1;

bool is_down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

bool is_held(const Hotkey &hotkey) {
	return is_down(static_cast<int>(hotkey.key)) && (!(hotkey.modifiers & SHIFT) || is_down(VK_SHIFT)) &&
			(!(hotkey.modifiers & CTRL) || is_down(VK_CONTROL)) && (!(hotkey.modifiers & ALT) || is_down(VK_MENU)) &&
			(!(hotkey.modifiers & WIN) || is_down(VK_LWIN) || is_down(VK_RWIN));
}

/** 0 for an unknown name (the names of desktop_platform.h). */
UINT key_code(const String &name) {
	if (name.length() == 1) {
		const char32_t c = name[0];
		return (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ? static_cast<UINT>(c) : 0;
	}
	if (name.begins_with("F")) {
		const int64_t number = name.substr(1).to_int();
		return number >= 1 && number <= 20 ? static_cast<UINT>(VK_F1 + number - 1) : 0;
	}
	static const std::map<std::string, UINT> names = {
		{ "Space", VK_SPACE }, { "Return", VK_RETURN }, { "Escape", VK_ESCAPE }, { "Tab", VK_TAB },
		{ "Left", VK_LEFT }, { "Right", VK_RIGHT }, { "Up", VK_UP }, { "Down", VK_DOWN }
	};
	const auto found = names.find(name.utf8().get_data());
	return found == names.end() ? 0 : found->second;
}

} // namespace

bool hotkey_message(UINT message, WPARAM wparam) {
	if (message == WM_HOTKEY) {
		const auto found = g_hotkeys.find(static_cast<int>(wparam));
		if (found != g_hotkeys.end() && !found->second.held &&
				SetTimer(service_window(), TIMER_HOTKEY, RELEASE_INTERVAL_MS, nullptr) != 0) {
			found->second.held = true;
			emit_deferred("global_hotkey", found->first, true);
		}
		return true;
	}
	if (message == WM_TIMER && wparam == TIMER_HOTKEY) {
		bool any = false;
		for (auto &entry : g_hotkeys) {
			if (entry.second.held && !is_held(entry.second)) {
				entry.second.held = false;
				emit_deferred("global_hotkey", entry.first, false);
			}
			any = any || entry.second.held;
		}
		if (!any) {
			KillTimer(service_window(), TIMER_HOTKEY);
		}
		return true;
	}
	return false;
}

void hotkey_shutdown() {
	for (const auto &entry : g_hotkeys) {
		UnregisterHotKey(service_window(), entry.first);
	}
	g_hotkeys.clear();
}

} // namespace vgd_windows

using namespace vgd_windows;

namespace vgd {

Dictionary hotkey_check(const String &key, int64_t) { return key_code(key) == 0 ? failure("unknown-key") : success(); }

Dictionary hotkey_register(const String &key, int64_t modifiers) {
	const UINT code = key_code(key);
	if (code == 0) {
		return failure("unknown-key");
	}
	const UINT flags = MOD_NOREPEAT | (modifiers & SHIFT ? MOD_SHIFT : 0) | (modifiers & CTRL ? MOD_CONTROL : 0) |
			(modifiers & ALT ? MOD_ALT : 0) | (modifiers & WIN ? MOD_WIN : 0);
	const int id = g_next_id++;
	if (!RegisterHotKey(service_window(), id, flags, code)) {
		const DWORD error = GetLastError();
		return failure(error == ERROR_HOTKEY_ALREADY_REGISTERED ? "in-use" : "failed", error);
	}
	g_hotkeys[id] = { code, modifiers, false };
	Dictionary result = success();
	result["id"] = id;
	return result;
}

bool hotkey_unregister(int64_t id) {
	if (g_hotkeys.erase(static_cast<int>(id)) == 0) {
		return false;
	}
	return UnregisterHotKey(service_window(), static_cast<int>(id)) != FALSE;
}

int64_t hotkey_count() { return static_cast<int64_t>(g_hotkeys.size()); }

} // namespace vgd
