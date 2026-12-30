// Global hotkeys of an X server, with XGrabKey. The server reports the press and the release, also without the focus.
// Wayland has no such call for an app.
#include "support.h"

#include "../desktop_platform.h"

#include <map>
#include <string>

using namespace godot;

namespace vgd_linux {

namespace {

constexpr int64_t SHIFT = 1, CTRL = 2, ALT = 4, SUPER = 8;
/** Caps Lock and Num Lock are modifiers for the server, so each hotkey is grabbed with all of their states. */
constexpr unsigned LOCKS[] = { 0, LockMask, Mod2Mask, LockMask | Mod2Mask };
constexpr unsigned MODIFIERS = ShiftMask | ControlMask | Mod1Mask | Mod4Mask;

struct Hotkey {
	int code;
	unsigned modifiers;
	bool held = false;
};

std::map<int64_t, Hotkey> g_hotkeys;
int64_t g_next_id = 1;

/** 0 for an unknown name (the names of desktop_platform.h). */
int key_code(X11 &x, const String &name) {
	const bool letter = name.length() == 1 && ((name[0] >= 'A' && name[0] <= 'Z') || (name[0] >= '0' && name[0] <= '9'));
	const int64_t number = name.begins_with("F") ? name.substr(1).to_int() : 0;
	// No types of Godot: this lives longer than Godot does.
	static const std::map<std::string, const char *> names = {
		{ "Space", "space" }, { "Return", "Return" }, { "Escape", "Escape" }, { "Tab", "Tab" },
		{ "Left", "Left" }, { "Right", "Right" }, { "Up", "Up" }, { "Down", "Down" }
	};
	String symbol;
	if (letter) {
		symbol = name.to_lower();
	} else if (number >= 1 && number <= 20) {
		symbol = name;
	} else {
		const auto found = names.find(name.utf8().get_data());
		if (found == names.end()) {
			return 0;
		}
		symbol = found->second;
	}
	return x.XKeysymToKeycode(x.display, x.XStringToKeysym(symbol.utf8().get_data()));
}

void ungrab(X11 &x, const Hotkey &hotkey) {
	for (const unsigned lock : LOCKS) {
		x.XUngrabKey(x.display, hotkey.code, hotkey.modifiers | lock, DefaultRootWindow(x.display));
	}
}

} // namespace

void hotkey_frame() {
	if (g_hotkeys.empty()) {
		return;
	}
	X11 *x = x11();
	while (x->XPending(x->display) > 0) {
		XEvent event{};
		x->XNextEvent(x->display, &event);
		if (event.type != KeyPress && event.type != KeyRelease) {
			continue;
		}
		const bool pressed = event.type == KeyPress;
		for (auto &[id, hotkey] : g_hotkeys) {
			// At the release the modifiers can be up already.
			if (static_cast<int>(event.xkey.keycode) == hotkey.code && hotkey.held != pressed &&
					(!pressed || (event.xkey.state & MODIFIERS) == hotkey.modifiers)) {
				hotkey.held = pressed;
				emit_deferred("global_hotkey", id, pressed);
			}
		}
	}
}

void hotkey_shutdown() {
	X11 *x = g_hotkeys.empty() ? nullptr : x11();
	if (x != nullptr) {
		ErrorTrap trap(*x);
		for (const auto &entry : g_hotkeys) {
			ungrab(*x, entry.second);
		}
	}
	g_hotkeys.clear();
}

} // namespace vgd_linux

using namespace vgd_linux;

namespace vgd {

Dictionary hotkey_check(const String &key, int64_t modifiers) {
	X11 *x = x11();
	if (x == nullptr) {
		return failure("unsupported");
	}
	if (key_code(*x, key) == 0) {
		return failure("unknown-key");
	}
	// The server switches to another console with these, and no program hears of it.
	const bool console = key.begins_with("F") && key.length() > 1 && key.substr(1).to_int() <= 12;
	return console && (modifiers & (CTRL | ALT)) == (CTRL | ALT) ? failure("system-shortcut") : success();
}

Dictionary hotkey_register(const String &key, int64_t modifiers) {
	const Dictionary checked = hotkey_check(key, modifiers);
	if (!bool(checked["ok"])) {
		return checked;
	}
	X11 *x = x11();
	Hotkey hotkey;
	hotkey.code = key_code(*x, key);
	hotkey.modifiers = (modifiers & SHIFT ? ShiftMask : 0) | (modifiers & CTRL ? ControlMask : 0) | (modifiers & ALT ? Mod1Mask : 0) |
			(modifiers & SUPER ? Mod4Mask : 0);
	for (const auto &entry : g_hotkeys) {
		// The server lets one program grab a key twice.
		if (entry.second.code == hotkey.code && entry.second.modifiers == hotkey.modifiers) {
			return failure("in-use");
		}
	}
	ErrorTrap trap(*x);
	// Without this a held key is a row of releases and presses.
	x->XkbSetDetectableAutoRepeat(x->display, True, nullptr);
	for (const unsigned lock : LOCKS) {
		x->XGrabKey(x->display, hotkey.code, hotkey.modifiers | lock, DefaultRootWindow(x->display), False, GrabModeAsync, GrabModeAsync);
	}
	if (const int error = trap.finish()) {
		ungrab(*x, hotkey);
		return failure(error == BadAccess ? "in-use" : "failed", error);
	}
	const int64_t id = g_next_id++;
	g_hotkeys.emplace(id, hotkey);
	Dictionary result = success();
	result["id"] = id;
	return result;
}

bool hotkey_unregister(int64_t id) {
	const auto found = g_hotkeys.find(id);
	X11 *x = x11();
	if (found == g_hotkeys.end() || x == nullptr) {
		return false;
	}
	ErrorTrap trap(*x);
	ungrab(*x, found->second);
	g_hotkeys.erase(found);
	return trap.finish() == 0;
}

int64_t hotkey_count() { return static_cast<int64_t>(g_hotkeys.size()); }

} // namespace vgd
