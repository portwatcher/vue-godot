// Linux part of the platform layer: the X11 connection and windows. The other modules are next to this file. What only
// macOS implements is in ../stub/macos_only_stub.cpp. Launch at login and the device name are in the TypeScript package.
// Before Xlib, which defines names like CursorShape.
#include <godot_cpp/classes/display_server.hpp>

#include "support.h"

#include "../desktop_platform.h"
#include "../stub/unsupported.h"

#include <X11/Xatom.h>

#include <dlfcn.h>
#include <unistd.h>

#include <map>

using namespace godot;

namespace vgd_linux {

static Object *g_singleton = nullptr;

bool Library::open(const char *name) {
	if (handle == nullptr) {
		handle = dlopen(name, RTLD_NOW | RTLD_LOCAL);
	}
	return handle != nullptr;
}

void *Library::find(const char *name) const { return dlsym(handle, name); }

static X11 g_x11;

X11 *x11() {
	static bool tried = false;
	if (!tried) {
		DisplayServer *server = DisplayServer::get_singleton();
		// It is not there yet while the engine starts.
		if (server == nullptr) {
			return nullptr;
		}
		tried = true;
		Library library;
		bool ok = server->get_name() == "X11" && library.open("libX11.so.6");
#define VGD_LOAD(name) ok = ok && library.load(g_x11.name, #name);
		VGD_X11(VGD_LOAD)
#undef VGD_LOAD
		if (ok) {
			g_x11.display = g_x11.XOpenDisplay(nullptr);
		}
	}
	return g_x11.display != nullptr ? &g_x11 : nullptr;
}

static int g_error = 0;
static XErrorHandler g_godot_handler = nullptr;

static int on_error(Display *display, XErrorEvent *event) {
	if (display != g_x11.display) {
		return g_godot_handler != nullptr ? g_godot_handler(display, event) : 0;
	}
	g_error = event->error_code;
	return 0;
}

ErrorTrap::ErrorTrap(X11 &x11) :
		x(x11), before(x11.XSetErrorHandler(on_error)) {
	g_godot_handler = before;
	g_error = 0;
}

ErrorTrap::~ErrorTrap() {
	// What was sent has to fail in here, or Xlib ends the app.
	finish();
	x.XSetErrorHandler(before);
}

int ErrorTrap::finish() {
	x.XSync(x.display, False);
	return g_error;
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

// ------------------------------------------------------------------ windows

static bool is_own(X11 &x, Window window) {
	const Atom property = x.XInternAtom(x.display, "_NET_WM_PID", True);
	Atom type = None;
	int format = 0;
	unsigned long count = 0, rest = 0;
	unsigned char *data = nullptr;
	if (window == None || property == None ||
			x.XGetWindowProperty(x.display, window, property, 0, 1, False, XA_CARDINAL, &type, &format, &count, &rest, &data) != Success) {
		return false;
	}
	const bool own = data != nullptr && format == 32 && count == 1 && *reinterpret_cast<unsigned long *>(data) == static_cast<unsigned long>(getpid());
	if (data != nullptr) {
		x.XFree(data);
	}
	return own;
}

struct Place {
	int x = 0, y = 0;
};
/** Where a hidden window was: a window manager may place one that comes back somewhere else. */
static std::map<Window, Place> g_hidden;

static bool is_viewable(X11 &x, Window window) {
	XWindowAttributes attributes{};
	return x.XGetWindowAttributes(x.display, window, &attributes) != 0 && attributes.map_state == IsViewable;
}

} // namespace vgd_linux

using namespace vgd_linux;

namespace vgd {

void core_init(const LaunchSettings &) {}

void scene_init(Object *singleton) { g_singleton = singleton; }

void shutdown() {
	hotkey_shutdown();
	microphone_shutdown();
	screen_state_shutdown();
	if (g_x11.display != nullptr) {
		g_x11.XCloseDisplay(g_x11.display);
		g_x11.display = nullptr;
	}
	g_singleton = nullptr;
}

String platform_name() { return "linux"; }

PackedStringArray supported_features() {
	PackedStringArray features;
	if (x11() != nullptr) {
		for (const char *feature : { "real-hide", "pointer-outside-press", "global-hotkey" }) {
			features.push_back(feature);
		}
	}
	if (has_microphone_library()) {
		for (const char *feature : { "microphone-permission", "microphone-capture", "microphone-list" }) {
			features.push_back(feature);
		}
	}
	if (has_screen_state()) {
		features.push_back("screen-state");
	}
	return features;
}

bool order_out_window(int64_t handle) {
	X11 *x = x11();
	const Window window = static_cast<Window>(handle);
	if (x == nullptr) {
		return false;
	}
	ErrorTrap trap(*x);
	if (!is_own(*x, window)) {
		return false;
	}
	XWindowAttributes attributes{};
	Place place;
	Window child = None;
	if (is_viewable(*x, window) && x->XGetWindowAttributes(x->display, window, &attributes) != 0 &&
			x->XTranslateCoordinates(x->display, window, attributes.root, 0, 0, &place.x, &place.y, &child)) {
		g_hidden[window] = place;
	}
	x->XWithdrawWindow(x->display, window, DefaultScreen(x->display));
	return trap.finish() == 0;
}

bool order_front_window(int64_t handle, bool make_key) {
	X11 *x = x11();
	const Window window = static_cast<Window>(handle);
	if (x == nullptr) {
		return false;
	}
	ErrorTrap trap(*x);
	if (!is_own(*x, window)) {
		return false;
	}
	const auto hidden = g_hidden.find(window);
	if (hidden != g_hidden.end()) {
		XSizeHints *hints = x->XAllocSizeHints();
		long supplied = 0;
		x->XGetWMNormalHints(x->display, window, hints, &supplied);
		hints->flags |= USPosition | PWinGravity;
		// The position of the content, not of the title bar.
		hints->win_gravity = StaticGravity;
		hints->x = hidden->second.x;
		hints->y = hidden->second.y;
		x->XSetWMNormalHints(x->display, window, hints);
		x->XFree(hints);
		x->XMoveWindow(x->display, window, hidden->second.x, hidden->second.y);
		g_hidden.erase(hidden);
	}
	x->XMapRaised(x->display, window);
	if (make_key) {
		XEvent event{};
		event.xclient.type = ClientMessage;
		event.xclient.window = window;
		event.xclient.message_type = x->XInternAtom(x->display, "_NET_ACTIVE_WINDOW", False);
		event.xclient.format = 32;
		event.xclient.data.l[0] = 1; // from an application
		event.xclient.data.l[1] = CurrentTime;
		x->XSendEvent(x->display, DefaultRootWindow(x->display), False, SubstructureRedirectMask | SubstructureNotifyMask, &event);
	}
	return trap.finish() == 0;
}

bool is_window_on_screen(int64_t handle) {
	X11 *x = x11();
	if (x == nullptr) {
		return false;
	}
	ErrorTrap trap(*x);
	const Window window = static_cast<Window>(handle);
	return is_own(*x, window) && is_viewable(*x, window);
}

bool is_pointer_pressed_outside_app() {
	X11 *x = x11();
	if (x == nullptr) {
		return false;
	}
	ErrorTrap trap(*x);
	Window window = DefaultRootWindow(x->display);
	// From the root down to the window below the pointer: a window manager puts its frame in between.
	while (window != None) {
		Window root = None, child = None;
		int root_x = 0, root_y = 0, own_x = 0, own_y = 0;
		unsigned int buttons = 0;
		if (!x->XQueryPointer(x->display, window, &root, &child, &root_x, &root_y, &own_x, &own_y, &buttons) ||
				(buttons & (Button1Mask | Button2Mask | Button3Mask)) == 0 || is_own(*x, child)) {
			return false;
		}
		window = child;
	}
	return true;
}

// Godot's own passthrough polygon does not cut the picture on X11 and Wayland.
bool set_window_click_region(int64_t, bool, const PackedVector2Array &) { return false; }

// Launch at login is an XDG autostart entry, which the TypeScript package writes.
Dictionary login_item_status(const String &, const String &) { return unsupported(); }
Dictionary login_item_set(bool, const String &, const String &) { return unsupported(); }

// Screen capture: a picture of an X server has the app's own windows in it, and Wayland gives none without a portal.
Dictionary screen_capture_status() {
	Dictionary result = unsupported();
	result["supported"] = false;
	result["granted"] = false;
	result["requested"] = false;
	return result;
}
Dictionary screen_capture_request() { return screen_capture_status(); }
bool screen_capture_pick(int64_t) { return false; }
int64_t screen_capture_async(const Dictionary &) { return 0; }
void screen_capture_release() {}

} // namespace vgd
