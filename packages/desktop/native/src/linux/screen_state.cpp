// What the screen shows the user: the session of logind (locked, active, about to sleep), the screensaver service of the
// desktop, and the power of the display on an X server. Few of them send a signal that all desktops share, so a thread
// compares them once per second after the first read.
#include "support.h"

#include "../desktop_platform.h"

#include <X11/Xmd.h>
#include <X11/extensions/dpms.h>
#include <dbus/dbus.h>

#include <chrono>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <thread>

using namespace godot;

namespace vgd_linux {

namespace {

constexpr int ANSWER_MS = 300;

// clang-format off
#define VGD_DBUS(X) X(dbus_threads_init_default) X(dbus_bus_get_private) X(dbus_connection_set_exit_on_disconnect) X(dbus_connection_close) \
	X(dbus_connection_unref) X(dbus_message_new_method_call) X(dbus_message_set_auto_start) X(dbus_message_append_args) X(dbus_message_unref) \
	X(dbus_connection_send_with_reply_and_block) X(dbus_message_iter_init) X(dbus_message_iter_get_arg_type) X(dbus_message_iter_recurse) \
	X(dbus_message_iter_get_basic)
// clang-format on

struct Bus {
#define VGD_DECLARE(name) decltype(&::name) name = nullptr;
	VGD_DBUS(VGD_DECLARE)
#undef VGD_DECLARE
	DBusConnection *system = nullptr;
	DBusConnection *session = nullptr;

	Bus() {
		Library library;
		bool ok = library.open("libdbus-1.so.3");
#define VGD_LOAD(name) ok = ok && library.load(name, #name);
		VGD_DBUS(VGD_LOAD)
#undef VGD_LOAD
		if (ok && dbus_threads_init_default()) {
			system = connect(DBUS_BUS_SYSTEM);
			session = connect(DBUS_BUS_SESSION);
		}
	}

	~Bus() {
		for (DBusConnection *connection : { system, session }) {
			if (connection != nullptr) {
				dbus_connection_close(connection);
				dbus_connection_unref(connection);
			}
		}
	}

	/** Private: Godot has the shared one. */
	DBusConnection *connect(DBusBusType type) const {
		DBusConnection *connection = dbus_bus_get_private(type, nullptr);
		if (connection != nullptr) {
			dbus_connection_set_exit_on_disconnect(connection, FALSE);
		}
		return connection;
	}

	/** Reads one truth value. False when nobody answers. */
	bool ask(DBusConnection *connection, const char *service, const char *path, const char *interface, const char *method, const char *property_of, const char *property, bool &value) const {
		if (connection == nullptr) {
			return false;
		}
		DBusMessage *call = dbus_message_new_method_call(service, path, interface, method);
		if (call == nullptr) {
			return false;
		}
		// Only a service that runs can know something.
		dbus_message_set_auto_start(call, FALSE);
		if (property != nullptr) {
			dbus_message_append_args(call, DBUS_TYPE_STRING, &property_of, DBUS_TYPE_STRING, &property, DBUS_TYPE_INVALID);
		}
		DBusMessage *answer = dbus_connection_send_with_reply_and_block(connection, call, ANSWER_MS, nullptr);
		dbus_message_unref(call);
		if (answer == nullptr) {
			return false;
		}
		DBusMessageIter outer, inner;
		DBusMessageIter *at = &outer;
		bool found = dbus_message_iter_init(answer, &outer);
		if (found && dbus_message_iter_get_arg_type(&outer) == DBUS_TYPE_VARIANT) {
			dbus_message_iter_recurse(&outer, &inner);
			at = &inner;
		}
		found = found && dbus_message_iter_get_arg_type(at) == DBUS_TYPE_BOOLEAN;
		if (found) {
			dbus_bool_t read = FALSE;
			dbus_message_iter_get_basic(at, &read);
			value = read != FALSE;
		}
		dbus_message_unref(answer);
		return found;
	}

	bool login(const char *path, const char *interface, const char *property, bool &value) const {
		return ask(system, "org.freedesktop.login1", path, "org.freedesktop.DBus.Properties", "Get", interface, property, value);
	}
	bool saver(const char *service, const char *path, bool &value) const {
		return ask(session, service, path, service, "GetActive", nullptr, nullptr, value);
	}
};

/** The power of the display, on a connection for this thread only. */
struct Dpms {
	Library x_library, extensions;
	decltype(&::XOpenDisplay) XOpenDisplay = nullptr;
	decltype(&::XCloseDisplay) XCloseDisplay = nullptr;
	decltype(&::DPMSQueryExtension) DPMSQueryExtension = nullptr;
	decltype(&::DPMSCapable) DPMSCapable = nullptr;
	decltype(&::DPMSInfo) DPMSInfo = nullptr;
	Display *display = nullptr;

	explicit Dpms(bool on_x11) {
		if (!on_x11 || !x_library.open("libX11.so.6") || !extensions.open("libXext.so.6") || !x_library.load(XOpenDisplay, "XOpenDisplay") ||
				!x_library.load(XCloseDisplay, "XCloseDisplay") || !extensions.load(DPMSQueryExtension, "DPMSQueryExtension") ||
				!extensions.load(DPMSCapable, "DPMSCapable") || !extensions.load(DPMSInfo, "DPMSInfo")) {
			return;
		}
		display = XOpenDisplay(nullptr);
		int event = 0, error = 0;
		if (display != nullptr && (!DPMSQueryExtension(display, &event, &error) || !DPMSCapable(display))) {
			XCloseDisplay(display);
			display = nullptr;
		}
	}

	~Dpms() {
		if (display != nullptr) {
			XCloseDisplay(display);
		}
	}

	bool read(bool &asleep) const {
		CARD16 level = DPMSModeOn;
		BOOL enabled = 0;
		if (display == nullptr || !DPMSInfo(display, &level, &enabled)) {
			return false;
		}
		asleep = enabled && level != DPMSModeOn;
		return true;
	}
};

struct State {
	bool known = false;
	bool locked = false;
	bool screensaver = false;
	bool displays_asleep = false;
	bool session_active = true;
	bool sleeping = false;

	bool operator==(const State &other) const {
		return locked == other.locked && screensaver == other.screensaver && displays_asleep == other.displays_asleep &&
				session_active == other.session_active && sleeping == other.sleeping;
	}
};

class Watch {
	Bus bus;
	Dpms dpms;
	std::thread thread;
	std::mutex lock;
	std::condition_variable stop;
	bool is_over = false;
	State state;

	State read() const {
		State now;
		static constexpr char SESSION[] = "/org/freedesktop/login1/session/auto";
		const bool has_lock = bus.login(SESSION, "org.freedesktop.login1.Session", "LockedHint", now.locked);
		const bool has_active = bus.login(SESSION, "org.freedesktop.login1.Session", "Active", now.session_active);
		bus.login("/org/freedesktop/login1", "org.freedesktop.login1.Manager", "PreparingForSleep", now.sleeping);
		const bool has_saver = bus.saver("org.gnome.ScreenSaver", "/org/gnome/ScreenSaver", now.screensaver) ||
				bus.saver("org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver", now.screensaver);
		const bool has_power = dpms.read(now.displays_asleep);
		now.known = has_lock || has_active || has_saver || has_power;
		return now;
	}

	void run() {
		std::unique_lock<std::mutex> hold(lock);
		while (!stop.wait_for(hold, std::chrono::seconds(1), [this]() { return is_over; })) {
			hold.unlock();
			const State now = read();
			hold.lock();
			if (!(now == state)) {
				state = now;
				emit_deferred("screen_state_changed", to_dictionary(now));
			}
		}
	}

public:
	explicit Watch(bool on_x11) :
			dpms(on_x11), state(read()) {}

	~Watch() {
		{
			std::lock_guard<std::mutex> hold(lock);
			is_over = true;
		}
		stop.notify_all();
		if (thread.joinable()) {
			thread.join();
		}
	}

	/** Compares from now on. */
	void start() {
		if (!thread.joinable()) {
			state = read();
			thread = std::thread([this]() { run(); });
		}
	}

	State get() {
		std::lock_guard<std::mutex> hold(lock);
		return state;
	}

	static Dictionary to_dictionary(const State &state) {
		Dictionary result = state.known ? success() : failure("unsupported");
		result["locked"] = state.locked;
		result["screensaver"] = state.screensaver;
		result["displays_asleep"] = state.displays_asleep;
		result["session_active"] = state.session_active;
		result["system_sleeping"] = state.sleeping;
		return result;
	}
};

std::unique_ptr<Watch> g_watch;

Watch &watch() {
	if (!g_watch) {
		g_watch = std::make_unique<Watch>(x11() != nullptr);
	}
	return *g_watch;
}

} // namespace

bool has_screen_state() { return watch().get().known; }

void screen_state_shutdown() { g_watch.reset(); }

} // namespace vgd_linux

using namespace vgd_linux;

namespace vgd {

Dictionary get_screen_state() {
	watch().start();
	return Watch::to_dictionary(watch().get());
}

} // namespace vgd
