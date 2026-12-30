// Shared parts of the Linux implementation. The system's libraries are opened at run time, so that the add-on also loads
// on a computer that lacks one of them; then only the features of that library are not there. The add-on's threads never
// call into a script: signals are emitted deferred.
#pragma once

#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/string.hpp>
#include <godot_cpp/variant/variant.hpp>

#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/XKBlib.h>

namespace vgd_linux {

/** A library of the system with the functions that `load` needs. */
class Library {
	void *handle = nullptr;

public:
	bool open(const char *name);
	template <typename Function>
	bool load(Function &function, const char *name) {
		function = reinterpret_cast<Function>(find(name));
		return function != nullptr;
	}
	void *find(const char *name) const;
};

// clang-format off
#define VGD_X11(X) X(XOpenDisplay) X(XCloseDisplay) X(XGetWindowProperty) X(XInternAtom) X(XFree) X(XSetErrorHandler) X(XSync) \
	X(XWithdrawWindow) X(XMapRaised) X(XGetWindowAttributes) X(XTranslateCoordinates) X(XMoveWindow) X(XAllocSizeHints) \
	X(XGetWMNormalHints) X(XSetWMNormalHints) X(XSendEvent) X(XSetInputFocus) X(XQueryPointer) X(XGrabKey) X(XUngrabKey) \
	X(XPending) X(XNextEvent) X(XStringToKeysym) X(XKeysymToKeycode) X(XkbSetDetectableAutoRepeat)
// clang-format on

/** libX11, on a connection of the add-on's own. Only the main thread uses it. */
struct X11 {
#define VGD_DECLARE(name) decltype(&::name) name = nullptr;
	VGD_X11(VGD_DECLARE)
#undef VGD_DECLARE
	Display *display = nullptr;
};

/** Null when Godot does not run on an X server, such as on Wayland or headless. */
X11 *x11();

/** Collects the errors of the own connection; the ones of Godot's go to Godot. */
class ErrorTrap {
	X11 &x;
	XErrorHandler before;

public:
	explicit ErrorTrap(X11 &x11);
	~ErrorTrap();
	/** Waits for the server. 0, or the code of the last error. */
	int finish();
};

/** Emit a signal of the singleton at the next idle time of the main loop. Any thread may call it. */
void emit_deferred(const char *signal, const godot::Variant &first);
void emit_deferred(const char *signal, const godot::Variant &first, const godot::Variant &second);

godot::Dictionary success();
godot::Dictionary failure(const char *error, int64_t code = 0);

bool has_microphone_library();
bool has_screen_state();

// Release everything of a module (the extension shuts down).
void hotkey_shutdown();
void microphone_shutdown();
void screen_state_shutdown();

/** Main thread, once for each frame of Godot. */
void hotkey_frame();

} // namespace vgd_linux
