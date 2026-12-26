// macOS implementation of the vuegodot_desktop platform layer.
// Windows are addressed by the NSWindow pointer that
// DisplayServer.window_get_native_handle(WINDOW_HANDLE, id) returns; every
// handle is checked against [NSApp windows] before use.
#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <Security/Security.h>
#import <SystemConfiguration/SystemConfiguration.h>
#import <ServiceManagement/ServiceManagement.h>

#include <objc/message.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <memory>
#include <string>
#include <cstdlib>
#include <map>
#include <mutex>

#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/os.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "desktop_platform.h"
#include "audio_blocks.h"
#include "capture_image.h"
#include "early_input.h"
#include "mic_stream.h"
#include "godot_appkit.h"
#include "input_panel.h"
#include "space_placement.h"
#include "tray_icon.h"

using namespace godot;

namespace {

NSString *to_ns(const String &value) {
	CharString utf8 = value.utf8();
	NSString *result = [NSString stringWithUTF8String:utf8.get_data()];
	return result != nil ? result : @"";
}

String to_godot(NSString *value) {
	if (value == nil) {
		return String();
	}
	return String::utf8([value UTF8String]);
}

Dictionary failure(const String &error) {
	Dictionary result;
	result["ok"] = false;
	result["error"] = error;
	return result;
}

Dictionary success() {
	Dictionary result;
	result["ok"] = true;
	return result;
}

const NSWindowCollectionBehavior kAllSpacesBehavior =
		NSWindowCollectionBehaviorCanJoinAllSpaces |
		NSWindowCollectionBehaviorFullScreenAuxiliary |
		NSWindowCollectionBehaviorStationary |
		NSWindowCollectionBehaviorIgnoresCycle;

Object *g_singleton = nullptr;
// Guards g_singleton for emits from background queues (Keychain results);
// the main thread sets and clears it under this lock.
std::mutex g_singleton_mutex;
vgd::LaunchSettings g_settings;
bool g_active = false; // false in the editor process and before core_init

// Window and activation calls also need the application object, which a
// headless run does not create.
bool app_ready() {
	return g_active && NSApp != nil;
}

NSRunningApplication *g_launch_previous_app = nil;
NSRunningApplication *g_last_other_app = nil;
NSRunningApplication *g_keyboard_return_app = nil;
vgd_macos::FallbackKeyboardSession g_keyboard_session;
NSMutableArray *g_observers = nil;
NSMapTable<NSWindow *, NSNumber *> *g_all_spaces_original = nil;
NSMutableDictionary<NSNumber *, NSArray *> *g_window_observers = nil;
// Removes the screen capture's observer and cache (defined with it below).
void capture_shutdown();

// Windows whose scroll and magnify events the add-on reports (weak).
NSHashTable<NSWindow *> *g_wheel_windows = nil;
id g_wheel_monitor = nil;

id<NSObject> g_app_nap_activity = nil;

bool g_launch_phase = false;
bool g_launch_finished = false;
bool g_launch_became_active = false;
bool g_launch_yielded = false;
bool g_launch_prohibited = false;
bool g_unbundled_guard_installed = false;
bool g_unbundled_activation_skipped = false;

String app_id(NSRunningApplication *app) {
	if (app == nil) {
		return String();
	}
	NSString *bundle_id = app.bundleIdentifier;
	return to_godot(bundle_id != nil ? bundle_id : app.localizedName);
}

bool is_self(NSRunningApplication *app) {
	return app != nil && app.processIdentifier == getpid();
}

NSWindow *window_from_handle(int64_t handle) {
	if (handle == 0 || NSApp == nil) {
		return nil;
	}
	for (NSWindow *window in [NSApp windows]) {
		if ((int64_t)(intptr_t)(__bridge void *)window == handle) {
			return window;
		}
	}
	return nil;
}

NSApplicationActivationPolicy configured_policy() {
	return g_settings.accessory_policy
			? NSApplicationActivationPolicyAccessory
			: NSApplicationActivationPolicyRegular;
}

void emit_deferred(const StringName &signal, const Variant &arg) {
	if (g_singleton != nullptr) {
		g_singleton->call_deferred("emit_signal", signal, arg);
	}
}

void emit_deferred2(const StringName &signal, const Variant &arg1, const Variant &arg2) {
	if (g_singleton != nullptr) {
		g_singleton->call_deferred("emit_signal", signal, arg1, arg2);
	}
}

// From any thread: call_deferred queues the emit on Godot's main message
// queue (thread-safe), which the main loop flushes every iteration, with or
// without a display server.
void emit_deferred_from_any_thread(const char *signal, const Variant &arg) {
	std::lock_guard<std::mutex> lock(g_singleton_mutex);
	if (g_singleton != nullptr) {
		g_singleton->call_deferred("emit_signal", StringName(signal), arg);
	}
}

// From any thread: `build` makes the value only while the singleton exists.
void emit_built_from_any_thread(const char *signal, Variant (^build)(void)) {
	std::lock_guard<std::mutex> lock(g_singleton_mutex);
	if (g_singleton != nullptr) {
		g_singleton->call_deferred("emit_signal", StringName(signal), build());
	}
}

// From a worker queue: `build` makes the Godot values only while the
// singleton exists, under the lock that shutdown() takes to clear it. A
// worker that finishes after shutdown builds nothing.
void emit_result_from_any_thread(const char *signal, int64_t request, Dictionary (^build)(void)) {
	std::lock_guard<std::mutex> lock(g_singleton_mutex);
	if (g_singleton != nullptr) {
		Dictionary result = build();
		g_singleton->call_deferred("emit_signal", StringName(signal), request, result);
	}
}

// A worker's plain result (NSString, NSNumber, BOOL values) as a Dictionary.
// Under the singleton lock only (emit_result_from_any_thread).
Dictionary dictionary_of(NSDictionary *values) {
	Dictionary result;
	for (NSString *key in values) {
		id value = values[key];
		if ([value isKindOfClass:[NSString class]]) {
			result[String::utf8([key UTF8String])] = String::utf8([(NSString *)value UTF8String]);
		} else if ([value isKindOfClass:[NSNumber class]]) {
			NSNumber *number = value;
			if (CFGetTypeID((__bridge CFTypeRef)number) == CFBooleanGetTypeID()) {
				result[String::utf8([key UTF8String])] = (bool)number.boolValue;
			} else {
				result[String::utf8([key UTF8String])] = (int64_t)number.longLongValue;
			}
		}
	}
	return result;
}

// Hands the activation back to `app`. Only an active app may yield.
bool give_activation_to(NSRunningApplication *app) {
	if (app == nil || app.terminated || is_self(app)) {
		return false;
	}
	if (@available(macOS 14.0, *)) {
		[NSApp yieldActivationToApplication:app];
		return [app activateFromApplication:[NSRunningApplication currentApplication] options:0];
	}
	return [app activateWithOptions:0];
}

bool is_exported_bundle() {
	NSBundle *bundle = [NSBundle mainBundle];
	NSString *identifier = bundle.bundleIdentifier;
	if (![bundle.bundlePath hasSuffix:@".app"] || identifier == nil) {
		return false;
	}
	if ([identifier hasPrefix:@"org.godotengine."]) {
		return false;
	}
	OS *os = OS::get_singleton();
	return os != nullptr && os->has_feature("template");
}

// Login item status. -[SMAppService status] is a synchronous XPC request to
// the service management daemon, which checks the app's code on every call:
// for an exported app of 75 MB one call took 100-300 ms (2-6 ms for a tiny
// bundle). Asking it on every read stalled the main thread (a demo that
// polled the status every 200 ms ran at 1 fps), so the add-on caches it and
// fetches it on a background queue: at start, when the app becomes active,
// after login_item_set, and at most every 5 s when it is read.
constexpr long long kLoginStatusUnknown = -1;
constexpr uint64_t kLoginStatusMaxAgeMs = 5000;
std::atomic<long long> g_login_status{ kLoginStatusUnknown };
std::atomic<uint64_t> g_login_fetched_ms{ 0 };
std::atomic<bool> g_login_refreshing{ false };

uint64_t monotonic_ms() {
	return (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(
			std::chrono::steady_clock::now().time_since_epoch())
			.count();
}

dispatch_queue_t login_queue() {
	static dispatch_queue_t queue = nullptr;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		queue = dispatch_queue_create("org.vuegodot.desktop.login-item", DISPATCH_QUEUE_SERIAL);
	});
	return queue;
}

String login_status_name(long long status) {
	if (@available(macOS 13.0, *)) {
		switch ((SMAppServiceStatus)status) {
			case SMAppServiceStatusEnabled:
				return "enabled";
			case SMAppServiceStatusRequiresApproval:
				return "requires-approval";
			case SMAppServiceStatusNotFound:
				return "not-found";
			default:
				return "not-registered";
		}
	}
	return "unsupported";
}

// On login_queue only. Emits login_item_status_changed (on the main queue)
// when a known status changes.
void login_status_fetch() {
	if (@available(macOS 13.0, *)) {
		long long previous = g_login_status.load();
		long long current = (long long)[SMAppService mainAppService].status;
		g_login_status.store(current);
		g_login_fetched_ms.store(monotonic_ms());
		if (previous != kLoginStatusUnknown && previous != current) {
			String name = login_status_name(current);
			dispatch_async(dispatch_get_main_queue(), ^{
				emit_deferred("login_item_status_changed", name);
			});
		}
	}
}

// Main thread. Starts a background fetch unless one is running.
void login_status_refresh_async() {
	if (@available(macOS 13.0, *)) {
		if (!g_active || !is_exported_bundle()) {
			return;
		}
		bool idle = false;
		if (!g_login_refreshing.compare_exchange_strong(idle, true)) {
			return;
		}
		dispatch_async(login_queue(), ^{
			login_status_fetch();
			g_login_refreshing.store(false);
		});
	}
}

// What the screen shows the user (get_screen_state). Main thread; read once
// at the start, then kept by notifications, never polled.
struct ScreenState {
	bool known = false;
	bool locked = false;
	bool screensaver = false;
	bool displays_asleep = false;
	bool session_active = true;
	bool system_sleeping = false;
};
ScreenState g_screen_state;

ScreenState read_screen_state() {
	ScreenState state;
	state.known = true;
	CFDictionaryRef session = CGSessionCopyCurrentDictionary();
	if (session != nullptr) {
		// CGSSessionScreenIsLocked is not in the headers, but it is what the
		// lock screen sets; kCGSessionOnConsoleKey is public.
		CFBooleanRef locked = (CFBooleanRef)CFDictionaryGetValue(session, CFSTR("CGSSessionScreenIsLocked"));
		CFBooleanRef console = (CFBooleanRef)CFDictionaryGetValue(session, kCGSessionOnConsoleKey);
		state.locked = locked != nullptr && CFBooleanGetValue(locked);
		state.session_active = console == nullptr || CFBooleanGetValue(console);
		CFRelease(session);
	}
	state.displays_asleep = CGDisplayIsAsleep(CGMainDisplayID());
	state.screensaver = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.ScreenSaver.Engine"].count > 0;
	return state;
}

Dictionary screen_state_dictionary(const ScreenState &state) {
	Dictionary result;
	result["ok"] = true;
	result["locked"] = state.locked;
	result["screensaver"] = state.screensaver;
	result["displays_asleep"] = state.displays_asleep;
	result["session_active"] = state.session_active;
	result["system_sleeping"] = state.system_sleeping;
	return result;
}

bool screen_shows_desktop(const ScreenState &state) {
	return !state.locked && !state.screensaver && !state.displays_asleep && state.session_active && !state.system_sleeping;
}

// Kept by the observers where they run; read afresh otherwise (headless).
ScreenState current_screen_state() {
	return (g_observers != nil && g_screen_state.known) ? g_screen_state : read_screen_state();
}

void update_screen_state(void (^change)(ScreenState &state)) {
	if (!g_screen_state.known) {
		g_screen_state = read_screen_state();
	}
	ScreenState next = g_screen_state;
	change(next);
	const bool changed = next.locked != g_screen_state.locked || next.screensaver != g_screen_state.screensaver ||
			next.displays_asleep != g_screen_state.displays_asleep || next.session_active != g_screen_state.session_active ||
			next.system_sleeping != g_screen_state.system_sleeping;
	g_screen_state = next;
	if (changed) {
		emit_deferred("screen_state_changed", screen_state_dictionary(next));
	}
}

void observe(NSNotificationCenter *center, NSNotificationName name, void (^change)(ScreenState &state)) {
	[g_observers addObject:[center addObserverForName:name
											   object:nil
												queue:[NSOperationQueue mainQueue]
										   usingBlock:^(NSNotification *note) {
											   update_screen_state(change);
										   }]];
}

void install_screen_state_observers() {
	NSNotificationCenter *workspace = [[NSWorkspace sharedWorkspace] notificationCenter];
	NSNotificationCenter *distributed = [NSDistributedNotificationCenter defaultCenter];
	observe(distributed, @"com.apple.screenIsLocked", ^(ScreenState &state) {
		state.locked = true;
	});
	observe(distributed, @"com.apple.screenIsUnlocked", ^(ScreenState &state) {
		state.locked = false;
	});
	observe(distributed, @"com.apple.screensaver.didstart", ^(ScreenState &state) {
		state.screensaver = true;
	});
	observe(distributed, @"com.apple.screensaver.didstop", ^(ScreenState &state) {
		state.screensaver = false;
	});
	observe(workspace, NSWorkspaceScreensDidSleepNotification, ^(ScreenState &state) {
		state.displays_asleep = true;
	});
	observe(workspace, NSWorkspaceScreensDidWakeNotification, ^(ScreenState &state) {
		state.displays_asleep = false;
	});
	observe(workspace, NSWorkspaceSessionDidResignActiveNotification, ^(ScreenState &state) {
		state.session_active = false;
	});
	observe(workspace, NSWorkspaceSessionDidBecomeActiveNotification, ^(ScreenState &state) {
		state.session_active = true;
	});
	observe(workspace, NSWorkspaceWillSleepNotification, ^(ScreenState &state) {
		state.system_sleeping = true;
	});
	observe(workspace, NSWorkspaceDidWakeNotification, ^(ScreenState &state) {
		state.system_sleeping = false;
	});
}

void install_app_observers() {
	if (g_observers != nil) {
		return;
	}
	g_observers = [NSMutableArray array];
	install_screen_state_observers();
	NSNotificationCenter *workspace_center = [[NSWorkspace sharedWorkspace] notificationCenter];
	[g_observers addObject:[workspace_center addObserverForName:NSWorkspaceActiveSpaceDidChangeNotification
														 object:nil
														  queue:[NSOperationQueue mainQueue]
													 usingBlock:^(NSNotification *note) {
														 // Shown all-Spaces windows that did not come along
														 // are placed again (space_placement.h).
														 vgd_macos::space_placement_request();
													 }]];
	[g_observers addObject:[workspace_center addObserverForName:NSWorkspaceDidActivateApplicationNotification
														 object:nil
														  queue:[NSOperationQueue mainQueue]
													 usingBlock:^(NSNotification *note) {
														 NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
														 if (app != nil && !is_self(app)) {
															 g_last_other_app = app;
														 }
													 }]];
	NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
	[g_observers addObject:[center addObserverForName:NSApplicationDidBecomeActiveNotification
											   object:nil
												queue:[NSOperationQueue mainQueue]
										   usingBlock:^(NSNotification *note) {
											   if (g_launch_phase) {
												   g_launch_became_active = true;
												   if (give_activation_to(g_launch_previous_app != nil ? g_launch_previous_app : g_last_other_app)) {
													   g_launch_yielded = true;
												   }
											   }
											   // Active with the accessory policy of a placement (the user
											   // clicked a window, keyboard input): back to regular now.
											   vgd_macos::space_placement_app_activated();
											   emit_deferred("app_activation_changed", true);
											   // The user may have changed it in System Settings meanwhile.
											   login_status_refresh_async();
										   }]];
	[g_observers addObject:[center addObserverForName:NSApplicationDidResignActiveNotification
											   object:nil
												queue:[NSOperationQueue mainQueue]
										   usingBlock:^(NSNotification *note) {
											   g_keyboard_session.reset();
											   g_keyboard_return_app = nil;
											   emit_deferred("app_activation_changed", false);
										   }]];
	[g_observers addObject:[center addObserverForName:NSWindowDidMiniaturizeNotification
											   object:nil
												queue:[NSOperationQueue mainQueue]
										   usingBlock:^(NSNotification *note) {
											   NSWindow *win = (NSWindow *)note.object;
											   if ([win isKindOfClass:[NSWindow class]]) {
												   emit_deferred2("window_minimized_changed", (int64_t)(intptr_t)(__bridge void *)win, true);
											   }
										   }]];
	[g_observers addObject:[center addObserverForName:NSWindowDidDeminiaturizeNotification
											   object:nil
												queue:[NSOperationQueue mainQueue]
										   usingBlock:^(NSNotification *note) {
											   NSWindow *win = (NSWindow *)note.object;
											   if ([win isKindOfClass:[NSWindow class]]) {
												   emit_deferred2("window_minimized_changed", (int64_t)(intptr_t)(__bridge void *)win, false);
											   }
										   }]];
}

void remove_window_observers(NSNumber *key) {
	NSArray *tokens = g_window_observers[key];
	for (id token in tokens) {
		[[NSNotificationCenter defaultCenter] removeObserver:token];
	}
	[g_window_observers removeObjectForKey:key];
}

// A window joins the active Space (including a full-screen app's Space) when
// it is ordered in after its behaviour, its non-activating style or the app's
// policy changed. Godot orders a sub-window that takes no focus relative to
// the main window, which puts it on the main window's (desktop) Space.
// A window with a dialog stays where it is: ordered out, it would lose it.
void bring_to_active_space(NSWindow *window) {
	if (window != nil && window.isVisible && !vgd_macos::has_dialog(window)) {
		NSWindowCollectionBehavior behavior = window.collectionBehavior;
		[window orderOut:nil];
		window.collectionBehavior = NSWindowCollectionBehaviorDefault;
		window.collectionBehavior = behavior;
		[window orderFrontRegardless];
	}
}

void bring_all_spaces_windows_to_active_space() {
	for (NSWindow *window in g_all_spaces_original.keyEnumerator) {
		bring_to_active_space(window);
	}
}

// Set by DesktopWindow on the native windows it can make anew (all but the
// main window): only those get step 3 of the placement.
char kRecreatableKey;

Dictionary placement_dictionary(NSDictionary *state) {
	Dictionary result;
	result["status"] = to_godot(state[@"status"] ?: @"idle");
	result["attempts"] = (int64_t)[state[@"attempts"] integerValue];
	result["accessory_switch"] = (bool)[state[@"accessory_switch"] boolValue];
	return result;
}

// All-Spaces windows that are not on the active Space are placed again with
// retries, a short switch to the accessory policy and, last, a new native
// window (space_placement.h). Main thread.
void install_space_placement() {
	vgd_macos::SpacePlacementHooks hooks;
	hooks.windows = ^NSArray * {
		NSMutableArray *shown = [NSMutableArray array];
		for (NSWindow *window in g_all_spaces_original.keyEnumerator) {
			if (window.isVisible && !vgd_macos::has_dialog(window)) {
				[shown addObject:window];
			}
		}
		return shown;
	};
	hooks.on_active_space = ^BOOL(id window) {
		return ((NSWindow *)window).isOnActiveSpace;
	};
	hooks.bring = ^(id window) {
		bring_to_active_space((NSWindow *)window);
	};
	// Only while the app is not active: an active app (the user is in its
	// main window) never switches, so it cannot lose the activation here.
	hooks.may_switch_to_accessory = ^BOOL {
		return g_settings.full_screen_accessory_switch && !g_settings.accessory_policy &&
				!(g_launch_phase && !g_launch_finished) &&
				NSApp.activationPolicy == NSApplicationActivationPolicyRegular && !NSApp.isActive;
	};
	hooks.accessory_now = ^BOOL {
		return NSApp.activationPolicy != NSApplicationActivationPolicyRegular;
	};
	hooks.can_recreate = ^BOOL(id window) {
		return objc_getAssociatedObject(window, &kRecreatableKey) != nil;
	};
	hooks.set_accessory = ^(BOOL accessory) {
		if (accessory) {
			[NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
		} else if (!g_settings.accessory_policy && NSApp.activationPolicy == NSApplicationActivationPolicyAccessory) {
			[NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
		}
	};
	hooks.after = ^(double seconds, void (^block)(void)) {
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)), dispatch_get_main_queue(), block);
	};
	hooks.now = ^double {
		return [NSProcessInfo processInfo].systemUptime;
	};
	hooks.report = ^(id window, NSString *status, NSDictionary *state) {
		emit_deferred2("window_space_placement", (int64_t)(intptr_t)(__bridge void *)window, placement_dictionary(state));
	};
	vgd_macos::space_placement_install(hooks);
}

void reapply_all_spaces(NSWindow *window) {
	if (window != nil && [g_all_spaces_original objectForKey:window] != nil &&
			window.collectionBehavior != kAllSpacesBehavior) {
		window.collectionBehavior = kAllSpacesBehavior;
	}
}

// ---- Global hotkeys (Carbon: press and release events, no extra permission) ----

struct HotkeyEntry {
	EventHotKeyRef ref = nullptr;
};
std::map<int64_t, HotkeyEntry> g_hotkeys;
int64_t g_next_hotkey_id = 1;
EventHandlerRef g_hotkey_handler = nullptr;
const OSType kHotkeySignature = 'VGDk';

OSStatus hotkey_event_handler(EventHandlerCallRef, EventRef event, void *) {
	EventHotKeyID hotkey_id;
	if (GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID, nullptr,
				sizeof(hotkey_id), nullptr, &hotkey_id) != noErr ||
			hotkey_id.signature != kHotkeySignature) {
		return eventNotHandledErr;
	}
	bool pressed = GetEventKind(event) == kEventHotKeyPressed;
	emit_deferred2("global_hotkey", (int64_t)hotkey_id.id, pressed);
	return noErr;
}

bool key_code_for(const String &key, UInt32 &code) {
	static const std::map<std::string, UInt32> codes = {
		{ "A", kVK_ANSI_A }, { "B", kVK_ANSI_B }, { "C", kVK_ANSI_C }, { "D", kVK_ANSI_D }, { "E", kVK_ANSI_E },
		{ "F", kVK_ANSI_F }, { "G", kVK_ANSI_G }, { "H", kVK_ANSI_H }, { "I", kVK_ANSI_I }, { "J", kVK_ANSI_J },
		{ "K", kVK_ANSI_K }, { "L", kVK_ANSI_L }, { "M", kVK_ANSI_M }, { "N", kVK_ANSI_N }, { "O", kVK_ANSI_O },
		{ "P", kVK_ANSI_P }, { "Q", kVK_ANSI_Q }, { "R", kVK_ANSI_R }, { "S", kVK_ANSI_S }, { "T", kVK_ANSI_T },
		{ "U", kVK_ANSI_U }, { "V", kVK_ANSI_V }, { "W", kVK_ANSI_W }, { "X", kVK_ANSI_X }, { "Y", kVK_ANSI_Y },
		{ "Z", kVK_ANSI_Z }, { "0", kVK_ANSI_0 }, { "1", kVK_ANSI_1 }, { "2", kVK_ANSI_2 }, { "3", kVK_ANSI_3 },
		{ "4", kVK_ANSI_4 }, { "5", kVK_ANSI_5 }, { "6", kVK_ANSI_6 }, { "7", kVK_ANSI_7 }, { "8", kVK_ANSI_8 },
		{ "9", kVK_ANSI_9 }, { "F1", kVK_F1 }, { "F2", kVK_F2 }, { "F3", kVK_F3 }, { "F4", kVK_F4 },
		{ "F5", kVK_F5 }, { "F6", kVK_F6 }, { "F7", kVK_F7 }, { "F8", kVK_F8 }, { "F9", kVK_F9 },
		{ "F10", kVK_F10 }, { "F11", kVK_F11 }, { "F12", kVK_F12 }, { "F13", kVK_F13 }, { "F14", kVK_F14 },
		{ "F15", kVK_F15 }, { "F16", kVK_F16 }, { "F17", kVK_F17 }, { "F18", kVK_F18 }, { "F19", kVK_F19 },
		{ "F20", kVK_F20 }, { "SPACE", kVK_Space }, { "RETURN", kVK_Return }, { "ENTER", kVK_Return },
		{ "ESCAPE", kVK_Escape }, { "TAB", kVK_Tab }, { "LEFT", kVK_LeftArrow }, { "RIGHT", kVK_RightArrow },
		{ "UP", kVK_UpArrow }, { "DOWN", kVK_DownArrow },
	};
	CharString name = key.to_upper().utf8();
	auto found = codes.find(std::string(name.get_data()));
	if (found == codes.end()) {
		return false;
	}
	code = found->second;
	return true;
}

// Seconds from one frame to the next that OS::add_frame_delay() keeps now. Godot also pauses while no window can draw. Then it is
// longer than this in some apps without the low processor mode, and Godot sleeps for the rest.
double pause_of_godot() {
	const godot::OS *os = godot::OS::get_singleton();
	int64_t microseconds = 0;
	if (os->is_in_low_processor_usage_mode()) {
		microseconds = os->get_low_processor_usage_mode_sleep_usec();
	}
	const int64_t max_fps = godot::Engine::get_singleton()->get_max_fps();
	if (max_fps > 0) {
		microseconds = std::max(microseconds, int64_t(1000000) / max_fps);
	}
	return double(microseconds) / 1e6;
}

// Godot makes a film, or counts its frames and not the time. It does not pause then.
bool has_fixed_frame_rate() {
	NSArray<NSString *> *arguments = NSProcessInfo.processInfo.arguments;
	return [arguments containsObject:@"--fixed-fps"] || [arguments containsObject:@"--write-movie"];
}

} // namespace

namespace vgd {

void core_init(const LaunchSettings &settings) {
	g_settings = settings;
	if (settings.editor_hint) {
		return;
	}
	g_active = true;
	g_all_spaces_original = [NSMapTable weakToStrongObjectsMapTable];
	g_window_observers = [NSMutableDictionary dictionary];
	if (NSApp == nil) {
		return; // headless: Keychain, microphone and login-item calls still work
	}
	install_space_placement();
	NSRunningApplication *front = [[NSWorkspace sharedWorkspace] frontmostApplication];
	if (front != nil && !is_self(front)) {
		g_launch_previous_app = front;
		g_last_other_app = front;
	}
	install_app_observers();
	if (settings.input_before_frame) {
		vgd_macos::EarlyInputOptions options;
		options.had_frame = [] { return godot::Engine::get_singleton()->get_process_frames() > 0; };
		if (settings.input_ends_pause && !has_fixed_frame_rate()) {
			options.pause = pause_of_godot;
			options.frames_drawn = [] { return int64_t(godot::Engine::get_singleton()->get_frames_drawn()); };
		}
		vgd_macos::early_input_install(options);
	}
	if (settings.launch_in_background) {
		// A prohibited app cannot be activated: Godot's activation when it
		// shows the main window is refused. finish_launch() restores the
		// configured policy without activating the app.
		g_launch_phase = true;
		g_launch_prohibited = [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
		// Started without Launch Services (a terminal, or a process that runs
		// the executable itself), Godot makes the process a foreground app and
		// activates it, past the prohibited policy. Skipped during the launch:
		// finish_launch() sets the configured policy instead.
		g_unbundled_guard_installed = vgd_macos::install_unbundled_activation_guard(
				[]() { return g_launch_phase; },
				[]() { g_unbundled_activation_skipped = true; });
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
			if (g_active) { // not after shutdown(): nothing of Godot is made then
				vgd::finish_launch();
			}
		});
	} else if (settings.accessory_policy) {
		[NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
	}
}

void scene_init(Object *singleton) {
	{
		std::lock_guard<std::mutex> lock(g_singleton_mutex);
		g_singleton = singleton;
	}
	login_status_refresh_async(); // warm the cache before the app asks
}

void microphone_capture_shutdown(); // below, with the capture

void shutdown() {
	vgd::set_app_nap_suppressed(false);
	for (auto &entry : g_hotkeys) {
		if (entry.second.ref != nullptr) {
			UnregisterEventHotKey(entry.second.ref);
		}
	}
	g_hotkeys.clear();
	if (g_hotkey_handler != nullptr) {
		RemoveEventHandler(g_hotkey_handler);
		g_hotkey_handler = nullptr;
	}
	for (NSNumber *key in [g_window_observers allKeys]) {
		remove_window_observers(key);
	}
	for (id token in g_observers) {
		[[NSNotificationCenter defaultCenter] removeObserver:token];
		[[[NSWorkspace sharedWorkspace] notificationCenter] removeObserver:token];
		[[NSDistributedNotificationCenter defaultCenter] removeObserver:token];
	}
	g_observers = nil;
	vgd_macos::space_placement_uninstall();
	vgd_macos::early_input_uninstall();
	if (g_wheel_monitor != nil) {
		[NSEvent removeMonitor:g_wheel_monitor];
		g_wheel_monitor = nil;
	}
	g_wheel_windows = nil;
	capture_shutdown();
	microphone_capture_shutdown();
	vgd_macos::input_panel_shutdown();
	g_keyboard_session.reset();
	g_keyboard_return_app = nil;
	// Timers still pending on the main queue (the launch's 5 s limit) do
	// nothing from now on.
	g_active = false;
	std::lock_guard<std::mutex> lock(g_singleton_mutex);
	g_singleton = nullptr; // Keychain requests still running emit nothing
}

String platform_name() { return "macos"; }

String computer_name() {
	CFStringRef name = SCDynamicStoreCopyComputerName(nullptr, nullptr);
	if (name == nullptr) {
		return String();
	}
	return to_godot((__bridge_transfer NSString *)name);
}

PackedStringArray supported_features() {
	PackedStringArray features;
	if (!g_active) {
		return features;
	}
	if (NSApp != nil) {
		features.push_back("all-spaces");
		features.push_back("accessory-mode");
		features.push_back("real-hide");
		features.push_back("activate-app");
		features.push_back("launch-in-background");
		features.push_back("keyboard-input");
		features.push_back("nonactivating-input-panel");
		features.push_back("global-hotkey");
	}
	features.push_back("secure-storage");
	features.push_back("app-nap");
	if (NSApp != nil && g_settings.nonactivating_windows &&
			[NSWindow instancesRespondToSelector:sel_registerName("_setPreventsActivation:")]) {
		features.push_back("nonactivating-window");
	}
	features.push_back("microphone-permission");
	features.push_back("keychain-interaction-control");
	if (NSApp != nil) {
		features.push_back("wheel-phases");
		features.push_back("anchored-resize");
		features.push_back("window-minimize-events");
		features.push_back("tray-template-icon");
	}
	if (vgd_macos::early_input_installed()) {
		features.push_back("input-before-frame");
	}
	if (vgd_macos::early_input_ends_pause()) {
		features.push_back("input-ends-pause");
	}
	if (NSApp != nil) {
		features.push_back("screen-state");
	}
	features.push_back("microphone-capture");
	features.push_back("microphone-list");
	if (@available(macOS 14.0, *)) {
		features.push_back("screen-capture");
	}
	if (@available(macOS 13.0, *)) {
		features.push_back("launch-at-login");
	}
	return features;
}

bool set_window_all_spaces(int64_t handle, bool enabled) {
	NSWindow *window = window_from_handle(handle);
	if (window == nil || !app_ready()) {
		return false;
	}
	NSNumber *key = @(window.windowNumber);
	if (enabled) {
		if ([g_all_spaces_original objectForKey:window] == nil) {
			[g_all_spaces_original setObject:@(window.collectionBehavior) forKey:window];
		}
		window.collectionBehavior = kAllSpacesBehavior;
		bring_to_active_space(window);
		// A window Godot made while the app has the regular policy stays on a
		// desktop Space; the placement retries (space_placement.h).
		vgd_macos::space_placement_request();
		if (g_window_observers[key] == nil) {
			NSMutableArray *tokens = [NSMutableArray array];
			__weak NSWindow *weak_window = window;
			for (NSNotificationName name in @[ NSWindowDidChangeScreenNotification, NSWindowDidExitFullScreenNotification,
						 NSWindowDidEnterFullScreenNotification, NSWindowDidChangeOcclusionStateNotification,
						 NSWindowDidBecomeKeyNotification ]) {
				[tokens addObject:[[NSNotificationCenter defaultCenter] addObserverForName:name
																					object:window
																					 queue:[NSOperationQueue mainQueue]
																				usingBlock:^(NSNotification *note) {
																					reapply_all_spaces(weak_window);
																				}]];
			}
			g_window_observers[key] = tokens;
		}
		return true;
	}
	NSNumber *original = [g_all_spaces_original objectForKey:window];
	if (original != nil) {
		window.collectionBehavior = (NSWindowCollectionBehavior)original.unsignedIntegerValue;
		[g_all_spaces_original removeObjectForKey:window];
	}
	remove_window_observers(key);
	return true;
}

bool get_window_all_spaces(int64_t handle) {
	NSWindow *window = window_from_handle(handle);
	return window != nil && (window.collectionBehavior & kAllSpacesBehavior) == kAllSpacesBehavior;
}

bool order_out_window(int64_t handle) {
	NSWindow *window = window_from_handle(handle);
	if (window == nil) {
		return false;
	}
	// Close any active input panel attached to this parent before hiding it.
	vgd_macos::input_panel_end_for_parent(window, "parent-hidden");
	vgd_macos::order_out(window);
	return true;
}

bool order_front_window(int64_t handle, bool make_key) {
	NSWindow *window = window_from_handle(handle);
	if (window == nil) {
		return false;
	}
	vgd_macos::order_front(window, make_key);
	return true;
}

bool is_window_on_screen(int64_t handle) {
	NSWindow *window = window_from_handle(handle);
	return window != nil && window.isVisible && (window.occlusionState & NSWindowOcclusionStateVisible) != 0;
}

bool set_window_nonactivating(int64_t handle, bool enabled) {
	NSWindow *window = window_from_handle(handle);
	if (window == nil || !g_settings.nonactivating_windows) {
		return false;
	}
	// What NSPanel's non-activating style does internally: a click on the
	// window no longer activates the app. Undocumented AppKit; guarded, and
	// off with vue_godot_desktop/macos/nonactivating_windows=false. The style
	// mask stays as Godot set it (see godot_appkit.h).
	const bool was = vgd_macos::prevents_activation(window);
	if (!vgd_macos::set_prevents_activation(window, enabled)) {
		return false;
	}
	// macOS places a window when it is ordered in.
	if (was != enabled && [g_all_spaces_original objectForKey:window] != nil) {
		bring_to_active_space(window);
	}
	return true;
}

bool is_window_on_active_space(int64_t handle) {
	NSWindow *window = window_from_handle(handle);
	return window != nil && window.isVisible && window.isOnActiveSpace;
}

bool is_window_nonactivating(int64_t handle) {
	return vgd_macos::prevents_activation(window_from_handle(handle));
}

int64_t get_window_number(int64_t handle) {
	NSWindow *window = window_from_handle(handle);
	return window != nil ? (int64_t)window.windowNumber : 0;
}

} // namespace vgd

namespace {

String event_phase_name(NSEventPhase phase) {
	if (phase & NSEventPhaseBegan) {
		return "began";
	}
	if (phase & NSEventPhaseChanged) {
		return "changed";
	}
	if (phase & NSEventPhaseEnded) {
		return "ended";
	}
	if (phase & NSEventPhaseCancelled) {
		return "cancelled";
	}
	if (phase & NSEventPhaseMayBegin) {
		return "may-begin";
	}
	if (phase & NSEventPhaseStationary) {
		return "stationary";
	}
	return "none";
}

// Points from the top-left of the content. Godot's events use points x its
// screen_get_max_scale(), which Godot fixes at start (1 with HiDPI off): the
// TypeScript side multiplies by Godot's own value.
Vector2 window_point_from_top_left(NSWindow *window, NSPoint location) {
	const NSRect content = [window contentRectForFrameRect:window.frame];
	return Vector2(location.x, content.size.height - location.y);
}

// Local monitor, on the main thread while Godot pumps events. It sees the
// events macOS delivers to the app's windows, also while the app is not
// active; a window that ignores mouse events (outside the click region) gets
// none. The event goes on to Godot unchanged.
NSEvent *report_wheel_event(NSEvent *event) {
	NSWindow *window = event.window;
	if (window == nil || ![g_wheel_windows containsObject:window]) {
		return event;
	}
	Dictionary info;
	if (event.type == NSEventTypeScrollWheel) {
		const bool precise = event.hasPreciseScrollingDeltas;
		info["kind"] = "scroll";
		info["precise"] = precise;
		// Lines for a wheel without precise deltas, points otherwise.
		info["dx"] = (double)(precise ? event.scrollingDeltaX : event.deltaX);
		info["dy"] = (double)(precise ? event.scrollingDeltaY : event.deltaY);
		info["phase"] = event_phase_name(event.phase);
		info["momentum"] = event_phase_name(event.momentumPhase);
		info["inverted"] = (bool)event.isDirectionInvertedFromDevice;
	} else if (event.type == NSEventTypeMagnify) {
		info["kind"] = "magnify";
		info["magnification"] = (double)event.magnification;
		info["phase"] = event_phase_name(event.phase);
		info["momentum"] = "none";
	} else {
		return event;
	}
	const NSEventModifierFlags flags = event.modifierFlags;
	info["shift"] = (bool)(flags & NSEventModifierFlagShift);
	info["ctrl"] = (bool)(flags & NSEventModifierFlagControl);
	info["alt"] = (bool)(flags & NSEventModifierFlagOption);
	info["meta"] = (bool)(flags & NSEventModifierFlagCommand);
	const Vector2 position = window_point_from_top_left(window, event.locationInWindow);
	info["x"] = position.x;
	info["y"] = position.y;
	info["timestamp"] = (double)event.timestamp;
	emit_deferred2("window_wheel", (int64_t)(intptr_t)(__bridge void *)window, info);
	return event;
}

void update_wheel_monitor() {
	const bool wanted = g_wheel_windows != nil && g_wheel_windows.allObjects.count > 0;
	if (wanted && g_wheel_monitor == nil) {
		g_wheel_monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel | NSEventMaskMagnify
																handler:^NSEvent *(NSEvent *event) {
																	return report_wheel_event(event);
																}];
	} else if (!wanted && g_wheel_monitor != nil) {
		[NSEvent removeMonitor:g_wheel_monitor];
		g_wheel_monitor = nil;
	}
}

} // namespace

namespace vgd {

bool set_window_wheel_events(int64_t handle, bool enabled) {
	NSWindow *window = window_from_handle(handle);
	if (window == nil || !app_ready()) {
		return false;
	}
	if (g_wheel_windows == nil) {
		g_wheel_windows = [NSHashTable weakObjectsHashTable];
	}
	if (enabled) {
		[g_wheel_windows addObject:window];
	} else {
		[g_wheel_windows removeObject:window];
	}
	update_wheel_monitor();
	return true;
}

Dictionary set_window_size_anchored(int64_t handle, double width, double height, double anchor_x, double anchor_y, bool keep_on_screen) {
	NSWindow *window = window_from_handle(handle);
	if (window == nil || !app_ready()) {
		return failure("invalid-window");
	}
	if (!(width >= 1 && height >= 1)) {
		return failure("invalid-size");
	}
	anchor_x = anchor_x < 0 ? 0 : (anchor_x > 1 ? 1 : anchor_x);
	anchor_y = anchor_y < 0 ? 0 : (anchor_y > 1 ? 1 : anchor_y);
	// Cocoa: points, origin at the bottom-left of the primary screen.
	const NSRect content = [window contentRectForFrameRect:window.frame];
	const double fixed_x = content.origin.x + anchor_x * content.size.width;
	const double fixed_y = content.origin.y + (1 - anchor_y) * content.size.height;
	NSRect next = NSMakeRect(fixed_x - anchor_x * width, fixed_y - (1 - anchor_y) * height, width, height);
	if (keep_on_screen) {
		NSScreen *screen = window.screen ?: [NSScreen mainScreen];
		const NSRect usable = screen.visibleFrame;
		if (next.size.width <= usable.size.width) {
			next.origin.x = MIN(MAX(next.origin.x, NSMinX(usable)), NSMaxX(usable) - next.size.width);
		}
		if (next.size.height <= usable.size.height) {
			next.origin.y = MIN(MAX(next.origin.y, NSMinY(usable)), NSMaxY(usable) - next.size.height);
		} else {
			next.origin.y = NSMaxY(usable) - next.size.height; // the top stays reachable
		}
	}
	// One setFrame: size and position change together. Godot's window
	// delegate updates the window's size and position synchronously.
	[window setFrame:[window frameRectForContentRect:next] display:YES animate:NO];
	const NSRect placed = [window contentRectForFrameRect:window.frame];
	const NSRect primary = [NSScreen screens].firstObject.frame;
	Dictionary result = success();
	result["x"] = (double)placed.origin.x;
	result["y"] = (double)(NSMaxY(primary) - NSMaxY(placed));
	result["width"] = (double)placed.size.width;
	result["height"] = (double)placed.size.height;
	return result;
}

bool set_window_recreatable(int64_t handle, bool enabled) {
	NSWindow *window = window_from_handle(handle);
	if (window == nil) {
		return false;
	}
	objc_setAssociatedObject(window, &kRecreatableKey, enabled ? @YES : nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	return true;
}

bool prepare_all_spaces_show() {
	if (!app_ready()) {
		return false;
	}
	// macOS decides whether a window may join another app's full-screen Space
	// when the window is first ordered in: Godot makes the next one under the
	// accessory policy (space_placement.h).
	return vgd_macos::space_placement_begin_switch();
}

Dictionary get_window_space_placement(int64_t handle) {
	NSWindow *window = window_from_handle(handle);
	NSDictionary *state = window != nil ? vgd_macos::space_placement_state(window) : nil;
	Dictionary result = state != nil ? placement_dictionary(state) : Dictionary();
	result["found"] = state != nil;
	if (state == nil) {
		return result;
	}
	result["all_spaces"] = [g_all_spaces_original objectForKey:window] != nil;
	result["on_active_space"] = window.isVisible && window.isOnActiveSpace;
	result["switch_active"] = vgd_macos::space_placement_switch_active();
	return result;
}

Dictionary get_window_appearance(int64_t handle) {
	Dictionary result;
	NSWindow *window = window_from_handle(handle);
	result["found"] = window != nil;
	if (window == nil) {
		return result;
	}
	result["opaque"] = (bool)window.isOpaque;
	NSColor *background = window.backgroundColor;
	NSColor *srgb = [background colorUsingColorSpace:[NSColorSpace sRGBColorSpace]];
	result["background_alpha"] = (double)(srgb != nil ? srgb.alphaComponent : background.alphaComponent);
	result["has_shadow"] = (bool)window.hasShadow;
	result["alpha_value"] = (double)window.alphaValue;
	CALayer *layer = window.contentView.layer;
	result["layer_opaque"] = layer != nil ? Variant((bool)layer.isOpaque) : Variant();
	return result;
}

bool set_activation_policy(const String &policy) {
	if (!app_ready()) {
		return false;
	}
	NSApplicationActivationPolicy value;
	if (policy == "regular") {
		value = NSApplicationActivationPolicyRegular;
	} else if (policy == "accessory") {
		value = NSApplicationActivationPolicyAccessory;
	} else if (policy == "prohibited") {
		value = NSApplicationActivationPolicyProhibited;
	} else {
		return false;
	}
	if (policy != "prohibited") {
		g_settings.accessory_policy = policy == "accessory";
	}
	if (g_launch_phase && !g_launch_finished && policy != "prohibited") {
		return true; // applied by finish_launch()
	}
	if (vgd_macos::space_placement_switch_active()) {
		if (value == NSApplicationActivationPolicyRegular) {
			return true; // the placement switches back to regular when it ends
		}
		vgd_macos::space_placement_drop_switch(); // the app's own policy from now on
	}
	if (NSApp.activationPolicy == value) {
		return true; // macOS answers NO for a switch to the current policy
	}
	BOOL changed = [NSApp setActivationPolicy:value];
	if (changed) {
		// After the switch the windows are still on the Space they were on.
		vgd_macos::space_placement_request();
	}
	return changed;
}

String get_activation_policy() {
	if (!app_ready()) {
		return "unsupported";
	}
	if (g_launch_phase && !g_launch_finished) {
		// Prohibited only until finish_launch() applies the configured policy.
		return g_settings.accessory_policy ? "accessory" : "regular";
	}
	if (vgd_macos::space_placement_switch_active()) {
		return "regular"; // accessory only for the time of a window placement
	}
	switch (NSApp.activationPolicy) {
		case NSApplicationActivationPolicyRegular:
			return "regular";
		case NSApplicationActivationPolicyAccessory:
			return "accessory";
		case NSApplicationActivationPolicyProhibited:
			return "prohibited";
	}
	return "unsupported";
}

Dictionary activate_app() {
	if (!app_ready()) {
		return failure("unsupported");
	}
	Dictionary result = success();
	result["was_active"] = (bool)NSApp.isActive;
	// An active regular app shows its Dock icon. The activation below is
	// asynchronous and macOS may refuse it: the placement switches no more.
	vgd_macos::space_placement_app_activated();
	if (NSApp.activationPolicy == NSApplicationActivationPolicyProhibited) {
		[NSApp setActivationPolicy:configured_policy()];
		vgd_macos::space_placement_request();
	}
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
	[NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
	if (@available(macOS 14.0, *)) {
		[NSApp activate];
	}
	// macOS 14+ may refuse a self-activation from the background. An exported
	// app can then ask Launch Services to open itself, as a Dock click does.
	bool exported = is_exported_bundle();
	result["launch_services_fallback"] = exported;
	if (exported) {
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(150 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
			if (!NSApp.isActive) {
				NSWorkspaceOpenConfiguration *configuration = [NSWorkspaceOpenConfiguration configuration];
				configuration.activates = YES;
				configuration.createsNewApplicationInstance = NO;
				[[NSWorkspace sharedWorkspace] openApplicationAtURL:[NSBundle mainBundle].bundleURL
													  configuration:configuration
												  completionHandler:nil];
			}
		});
	}
	return result;
}

bool set_app_nap_suppressed(bool suppressed) {
	if (!g_active) {
		return false;
	}
	if (suppressed && g_app_nap_activity == nil) {
		g_app_nap_activity = [[NSProcessInfo processInfo]
				beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep
								  reason:@"Desktop windows stay visible and animated"];
	} else if (!suppressed && g_app_nap_activity != nil) {
		[[NSProcessInfo processInfo] endActivity:g_app_nap_activity];
		g_app_nap_activity = nil;
	}
	return true;
}

bool is_app_nap_suppressed() {
	return g_app_nap_activity != nil;
}

bool is_app_active() {
	return app_ready() && NSApp.isActive;
}

bool yield_focus() {
	if (!app_ready() || !NSApp.isActive) {
		return false;
	}
	return give_activation_to(g_last_other_app);
}

Dictionary begin_keyboard_input(int64_t handle) {
	if (!app_ready()) {
		return failure("unsupported");
	}
	NSWindow *window = window_from_handle(handle);
	if (window == nil) {
		return failure("invalid-window");
	}
	if (vgd_macos::is_window_hidden_or_minimized(window)) {
		return failure("window-hidden");
	}
	// Capture return app only on the initial transition so a re-entrant call
	// does not overwrite the original frontmost app with self.
	NSRunningApplication *front = [[NSWorkspace sharedWorkspace] frontmostApplication];
	const int32_t front_pid = (front != nil && !is_self(front)) ? (int32_t)front.processIdentifier : 0;
	if (g_keyboard_session.begin((bool)NSApp.isActive, front_pid)) {
		g_keyboard_return_app = g_keyboard_session.return_pid > 0 ? front : nil;
	}
	if (NSApp.activationPolicy == NSApplicationActivationPolicyProhibited) {
		[NSApp setActivationPolicy:configured_policy()];
	}
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
	[NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
	[window makeKeyAndOrderFront:nil];
	Dictionary result = success();
	result["can_become_key"] = (bool)window.canBecomeKeyWindow;
	result["return_app"] = app_id(g_keyboard_return_app);
	return result;
}

Dictionary end_keyboard_input(int64_t handle, bool restore_previous_app) {
	if (!app_ready()) {
		return failure("unsupported");
	}
	NSRunningApplication *target = g_keyboard_return_app;
	const bool was_active = g_keyboard_session.was_active;
	g_keyboard_session.reset();
	g_keyboard_return_app = nil;
	Dictionary result = success();
	bool restored = false;
	// Only hand the focus back when this app was inactive before input started,
	// still holds activation, and the target app owns a visible window on the
	// active Space (activating an app on another Space switches Spaces).
	if (restore_previous_app && NSApp.isActive && target != nil &&
			vgd_macos::should_restore_app_on_space(
					(int32_t)target.processIdentifier,
					was_active,
					vgd_macos::active_space_window_pids())) {
		restored = give_activation_to(target);
	}
	result["restored"] = restored;
	result["app"] = app_id(target);
	return result;
}

static vgd_macos::InputPanelColor read_panel_color(const Dictionary &options, const char *key, vgd_macos::InputPanelColor fallback) {
	String name(key);
	if (!options.has(name)) {
		return fallback;
	}
	Variant value = options[name];
	if (value.get_type() == Variant::DICTIONARY) {
		Dictionary map = value;
		return {
			map.has("r") ? (double)map["r"] : fallback.r,
			map.has("g") ? (double)map["g"] : fallback.g,
			map.has("b") ? (double)map["b"] : fallback.b,
			map.has("a") ? (double)map["a"] : fallback.a,
		};
	}
	return fallback;
}

static vgd_macos::InputPanelConfig read_input_panel_config(const Dictionary &options) {
	vgd_macos::InputPanelConfig cfg;
	if (options.has("x")) cfg.x = (double)options["x"];
	if (options.has("y")) cfg.y = (double)options["y"];
	if (options.has("width")) cfg.width = (double)options["width"];
	if (options.has("height")) cfg.height = (double)options["height"];
	if (options.has("padding_left")) {
		cfg.padding_left = (double)options["padding_left"];
		cfg.has_padding_left = true;
	}
	if (options.has("padding_right")) {
		cfg.padding_right = (double)options["padding_right"];
		cfg.has_padding_right = true;
	}
	if (options.has("padding_top")) {
		cfg.padding_top = (double)options["padding_top"];
		cfg.has_padding_top = true;
	}
	if (options.has("padding_bottom")) {
		cfg.padding_bottom = (double)options["padding_bottom"];
		cfg.has_padding_bottom = true;
	}
	if (options.has("font_size")) {
		cfg.font_size = (double)options["font_size"];
		cfg.has_font_size = true;
	}
	if (options.has("max_length")) cfg.max_length = (int32_t)(int64_t)options["max_length"];
	if (options.has("secret")) cfg.secret = (bool)options["secret"];
	if (options.has("text")) {
		CharString utf8 = String(options["text"]).utf8();
		cfg.text = utf8.get_data() ? std::string(utf8.get_data()) : std::string();
	}
	if (options.has("placeholder")) {
		CharString utf8 = String(options["placeholder"]).utf8();
		cfg.placeholder = utf8.get_data() ? std::string(utf8.get_data()) : std::string();
	}
	cfg.text_color = read_panel_color(options, "text_color", cfg.text_color);
	cfg.placeholder_color = read_panel_color(options, "placeholder_color", cfg.placeholder_color);
	return cfg;
}

Dictionary begin_input_panel(int64_t handle, const Dictionary &options) {
	if (!app_ready()) {
		return failure("unsupported");
	}
	NSWindow *window = window_from_handle(handle);
	if (window == nil) {
		return failure("invalid-window");
	}
	vgd_macos::InputPanelConfig cfg = read_input_panel_config(options);
	if (!cfg.no_order && vgd_macos::is_window_hidden_or_minimized(window)) {
		return failure("parent-hidden");
	}
	vgd_macos::InputPanelCallbacks cbs;
	cbs.on_change = [](int64_t session, const std::string &text) {
		emit_deferred2("input_panel_changed", session, String::utf8(text.c_str()));
	};
	cbs.on_submit = [](int64_t session, const std::string &text) {
		emit_deferred2("input_panel_submitted", session, String::utf8(text.c_str()));
	};
	cbs.on_end = [](int64_t session, const std::string &reason) {
		emit_deferred2("input_panel_ended", session, String::utf8(reason.c_str()));
	};
	const int64_t session = vgd_macos::input_panel_begin(window, cfg, std::move(cbs));
	if (session <= 0) {
		return failure("panel-failed");
	}
	Dictionary result = success();
	result["session"] = session;
	return result;
}

bool update_input_panel(int64_t session, int64_t handle, const Dictionary &options) {
	if (!app_ready()) {
		return false;
	}
	NSWindow *window = window_from_handle(handle);
	const bool has_rect = options.has("x") || options.has("y") || options.has("width") || options.has("height");
	const bool has_text = options.has("text");
	vgd_macos::InputPanelConfig cfg = read_input_panel_config(options);
	return vgd_macos::input_panel_update(session, window, cfg, has_rect, has_text);
}

bool end_input_panel(int64_t session) {
	if (!app_ready()) {
		return false;
	}
	return vgd_macos::input_panel_end(session);
}

Dictionary set_status_indicator_template(const Dictionary &options) {
	if (!app_ready()) {
		return failure("unsupported");
	}
	const bool is_template = options.has("template") ? bool(options["template"]) : true;
	const double scale_hint = options.has("scale") ? double(options["scale"]) : 0.0;

	vgd_macos::StatusButtonQuery query;
	if (options.has("tooltip")) {
		String tip = options["tooltip"];
		CharString utf8 = tip.utf8();
		query.has_tooltip = true;
		query.tooltip = std::string(utf8.get_data());
	}
	if (options.has("x") && options.has("y") && options.has("width") && options.has("height")) {
		const double rx = double(options["x"]);
		const double ry = double(options["y"]);
		const double rw = double(options["width"]);
		const double rh = double(options["height"]);
		if (rw > 0.0 && rh > 0.0) {
			double max_scale = 1.0;
			double min_x = 0.0;
			double max_y = 0.0;
			bool first = true;
			for (NSScreen *screen in [NSScreen screens]) {
				max_scale = std::max(max_scale, (double)screen.backingScaleFactor);
				const NSRect f = screen.frame;
				if (first) {
					min_x = f.origin.x;
					max_y = f.origin.y + f.size.height;
					first = false;
				} else {
					min_x = std::min(min_x, (double)f.origin.x);
					max_y = std::max(max_y, (double)(f.origin.y + f.size.height));
				}
			}
			// Prefer Godot's DisplayServer.screen_get_max_scale() (1.0 when allow_hidpi is false).
			const double display_scale = (options.has("display_scale") && double(options["display_scale"]) > 0.0)
					? double(options["display_scale"])
					: max_scale;
			query.has_cocoa_rect = true;
			query.cocoa_rect = vgd_macos::godot_rect_to_cocoa_rect(
					rx, ry, rw, rh, min_x, max_y, display_scale);
		}
	}

	vgd_macos::StatusButtonLookupStatus lookup_status = vgd_macos::StatusButtonLookupStatus::NotFound;
	NSButton *button = vgd_macos::find_status_bar_button([NSApp windows], query, &lookup_status);
	if (button == nil) {
		return failure(lookup_status == vgd_macos::StatusButtonLookupStatus::Ambiguous ? "ambiguous" : "not-found");
	}
	const double bar_thickness = [[NSStatusBar systemStatusBar] thickness];
	vgd_macos::TrayIconPointSize applied;
	if (!vgd_macos::apply_status_button_template(button, is_template, bar_thickness, scale_hint, &applied)) {
		return failure("no-image");
	}
	Dictionary result = success();
	result["template"] = is_template;
	result["width_pt"] = applied.width;
	result["height_pt"] = applied.height;
	return result;
}

Dictionary finish_launch() {
	Dictionary result = get_launch_info();
	if (!app_ready() || g_launch_finished) {
		return result;
	}
	g_launch_finished = true;
	if (g_launch_phase) {
		[NSApp setActivationPolicy:configured_policy()];
		bring_all_spaces_windows_to_active_space();
		vgd_macos::space_placement_request(); // the new policy reaches the window server late
		if (NSApp.isActive) {
			g_launch_yielded = give_activation_to(g_launch_previous_app) || g_launch_yielded;
		}
		// Keep watching shortly: a late activation is still handed back.
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
			g_launch_phase = false;
		});
		// The prohibited policy of the launch is gone: from now on macOS
		// delivers mouse and wheel events to the app's windows.
		emit_deferred("launch_finished", true);
	}
	return get_launch_info();
}

Dictionary get_launch_info() {
	Dictionary info;
	info["ok"] = app_ready();
	info["launch_in_background"] = g_settings.launch_in_background;
	info["finished"] = g_launch_finished;
	info["prohibited_at_launch"] = g_launch_prohibited;
	info["became_active_at_launch"] = g_launch_became_active;
	info["yielded_at_launch"] = g_launch_yielded;
	info["unbundled_activation_guarded"] = g_unbundled_guard_installed;
	info["unbundled_activation_skipped"] = g_unbundled_activation_skipped;
	info["previous_app"] = app_id(g_launch_previous_app);
	info["activation_policy"] = get_activation_policy();
	info["exported"] = g_active && is_exported_bundle();
	return info;
}

// Windows only: Godot's own passthrough polygon does not cut the picture here,
// and Godot gets the state of the buttons for the whole system.
bool set_window_click_region(int64_t, bool, const PackedVector2Array &) { return false; }
bool is_pointer_pressed_outside_app() { return false; }

Dictionary login_item_status(const String &name, const String &executable) {
	if (!g_active) {
		return failure("unsupported");
	}
	if (@available(macOS 13.0, *)) {
		if (!is_exported_bundle()) {
			Dictionary result = failure("not-exported");
			result["status"] = "unsupported";
			return result;
		}
		if (g_login_status.load() == kLoginStatusUnknown) {
			// First read: wait for the start-up fetch, or fetch now.
			dispatch_sync(login_queue(), ^{
				if (g_login_status.load() == kLoginStatusUnknown) {
					login_status_fetch();
				}
			});
		} else if (monotonic_ms() - g_login_fetched_ms.load() > kLoginStatusMaxAgeMs) {
			login_status_refresh_async();
		}
		Dictionary result = success();
		result["status"] = login_status_name(g_login_status.load());
		return result;
	}
	return failure("unsupported");
}

Dictionary login_item_set(bool enabled, const String &name, const String &executable) {
	if (!g_active) {
		return failure("unsupported");
	}
	if (@available(macOS 13.0, *)) {
		if (!is_exported_bundle()) {
			return failure("not-exported");
		}
		NSError *error = nil;
		SMAppService *service = [SMAppService mainAppService];
		BOOL ok = enabled ? [service registerAndReturnError:&error] : [service unregisterAndReturnError:&error];
		// The status after a change (also after a refused one) replaces the cache at once.
		dispatch_sync(login_queue(), ^{
			login_status_fetch();
		});
		if (!ok) {
			Dictionary result = failure(to_godot(error.localizedDescription));
			result["code"] = (int64_t)error.code;
			return result;
		}
		return login_item_status(name, executable);
	}
	return failure("unsupported");
}

} // namespace vgd

namespace {

UInt32 carbon_modifiers_for(int64_t modifiers) {
	UInt32 carbon_modifiers = 0;
	if (modifiers & 1) {
		carbon_modifiers |= shiftKey;
	}
	if (modifiers & 2) {
		carbon_modifiers |= controlKey;
	}
	if (modifiers & 4) {
		carbon_modifiers |= optionKey;
	}
	if (modifiers & 8) {
		carbon_modifiers |= cmdKey;
	}
	return carbon_modifiers;
}

// An enabled macOS keyboard shortcut (System Settings > Keyboard > Keyboard
// Shortcuts, and the defaults behind it) with the same key and modifiers.
// The system takes such a key before any app, yet RegisterEventHotKey still
// answers noErr: on macOS 26 Control+Space ("Select the previous input
// source", on by default with two or more input sources) registered with
// noErr, also with kEventHotKeyExclusive, and never fired.
// The input-source shortcuts (symbolic hot keys 60 "Select the previous
// input source" and 61 "Select next source in Input menu"), as the user set
// them or their defaults (Control+Space, Control+Option+Space).
bool is_input_source_shortcut(UInt32 code, UInt32 carbon_modifiers) {
	UInt64 flags = 0;
	if (carbon_modifiers & cmdKey) {
		flags |= NSEventModifierFlagCommand;
	}
	if (carbon_modifiers & shiftKey) {
		flags |= NSEventModifierFlagShift;
	}
	if (carbon_modifiers & optionKey) {
		flags |= NSEventModifierFlagOption;
	}
	if (carbon_modifiers & controlKey) {
		flags |= NSEventModifierFlagControl;
	}
	const UInt64 mask = NSEventModifierFlagCommand | NSEventModifierFlagShift | NSEventModifierFlagOption | NSEventModifierFlagControl;
	NSDictionary *all = CFBridgingRelease(CFPreferencesCopyAppValue(CFSTR("AppleSymbolicHotKeys"), CFSTR("com.apple.symbolichotkeys")));
	NSDictionary *defaults = @{ @"60" : @[ @32, @49, @(NSEventModifierFlagControl) ], @"61" : @[ @32, @49, @(NSEventModifierFlagControl | NSEventModifierFlagOption) ] };
	for (NSString *identifier in @[ @"60", @"61" ]) {
		NSArray *parameters = defaults[identifier];
		NSDictionary *entry = [all isKindOfClass:[NSDictionary class]] ? all[identifier] : nil;
		NSArray *set = [entry isKindOfClass:[NSDictionary class]] ? entry[@"value"][@"parameters"] : nil;
		if ([set isKindOfClass:[NSArray class]] && set.count >= 3) {
			parameters = set;
		}
		if ([parameters[1] unsignedIntValue] == code && ([parameters[2] unsignedLongLongValue] & mask) == (flags & mask)) {
			return true;
		}
	}
	return false;
}

// Keyboard input sources the user can switch to. With one, the input-source
// shortcuts have nothing to do, and macOS greys them out in System Settings.
CFIndex selectable_keyboard_input_sources() {
	NSDictionary *filter = @{
		(__bridge NSString *)kTISPropertyInputSourceIsSelectCapable : @YES,
		(__bridge NSString *)kTISPropertyInputSourceCategory : (__bridge NSString *)kTISCategoryKeyboardInputSource,
	};
	CFArrayRef sources = TISCreateInputSourceList((__bridge CFDictionaryRef)filter, false);
	if (sources == nullptr) {
		return 0;
	}
	const CFIndex count = CFArrayGetCount(sources);
	CFRelease(sources);
	return count;
}

bool system_shortcut_uses(UInt32 code, UInt32 carbon_modifiers) {
	CFArrayRef shortcuts = nullptr;
	if (CopySymbolicHotKeys(&shortcuts) != noErr || shortcuts == nullptr) {
		return false;
	}
	const UInt32 mask = cmdKey | shiftKey | optionKey | controlKey;
	bool found = false;
	for (CFIndex i = 0; i < CFArrayGetCount(shortcuts) && !found; i++) {
		CFDictionaryRef shortcut = (CFDictionaryRef)CFArrayGetValueAtIndex(shortcuts, i);
		CFNumberRef key_number = (CFNumberRef)CFDictionaryGetValue(shortcut, kHISymbolicHotKeyCode);
		CFNumberRef modifier_number = (CFNumberRef)CFDictionaryGetValue(shortcut, kHISymbolicHotKeyModifiers);
		CFBooleanRef enabled = (CFBooleanRef)CFDictionaryGetValue(shortcut, kHISymbolicHotKeyEnabled);
		SInt64 shortcut_code = -1;
		SInt64 shortcut_modifiers = 0;
		if (key_number == nullptr || !CFNumberGetValue(key_number, kCFNumberSInt64Type, &shortcut_code)) {
			continue;
		}
		if (modifier_number != nullptr) {
			CFNumberGetValue(modifier_number, kCFNumberSInt64Type, &shortcut_modifiers);
		}
		found = enabled != nullptr && CFBooleanGetValue(enabled) && shortcut_code == (SInt64)code &&
				((UInt32)shortcut_modifiers & mask) == (carbon_modifiers & mask);
	}
	CFRelease(shortcuts);
	// Not verified on a Mac with one input source: whether macOS then still
	// takes the key. Its settings grey the shortcut out, so it is let through.
	if (found && is_input_source_shortcut(code, carbon_modifiers) && selectable_keyboard_input_sources() <= 1) {
		return false;
	}
	return found;
}

// The key and modifiers as Carbon wants them, or the reason they cannot work.
// The check needs no application object (a headless run can ask).
Dictionary hotkey_prepare(const String &key, int64_t modifiers, UInt32 &code, UInt32 &carbon_modifiers, bool for_register) {
	if (for_register ? !app_ready() : !g_active) {
		return failure("unsupported");
	}
	if (!key_code_for(key, code)) {
		return failure("unknown-key");
	}
	carbon_modifiers = carbon_modifiers_for(modifiers);
	if (system_shortcut_uses(code, carbon_modifiers)) {
		return failure("system-shortcut");
	}
	return success();
}

} // namespace

namespace vgd {

Dictionary hotkey_check(const String &key, int64_t modifiers) {
	UInt32 code = 0;
	UInt32 carbon_modifiers = 0;
	return hotkey_prepare(key, modifiers, code, carbon_modifiers, false);
}

Dictionary hotkey_register(const String &key, int64_t modifiers) {
	UInt32 code = 0;
	UInt32 carbon_modifiers = 0;
	Dictionary prepared = hotkey_prepare(key, modifiers, code, carbon_modifiers, true);
	if (!bool(prepared["ok"])) {
		return prepared;
	}
	if (g_hotkey_handler == nullptr) {
		EventTypeSpec types[2] = { { kEventClassKeyboard, kEventHotKeyPressed }, { kEventClassKeyboard, kEventHotKeyReleased } };
		if (InstallApplicationEventHandler(&hotkey_event_handler, 2, types, nullptr, &g_hotkey_handler) != noErr) {
			return failure("handler-failed");
		}
	}
	int64_t id = g_next_hotkey_id++;
	EventHotKeyID hotkey_id = { kHotkeySignature, (UInt32)id };
	EventHotKeyRef ref = nullptr;
	OSStatus status = RegisterEventHotKey(code, carbon_modifiers, hotkey_id, GetApplicationEventTarget(), 0, &ref);
	if (status != noErr) {
		Dictionary result = failure(status == eventHotKeyExistsErr ? "in-use" : "register-failed");
		result["code"] = (int64_t)status;
		return result;
	}
	g_hotkeys[id].ref = ref;
	Dictionary result = success();
	result["id"] = id;
	return result;
}

bool hotkey_unregister(int64_t id) {
	auto found = g_hotkeys.find(id);
	if (found == g_hotkeys.end()) {
		return false;
	}
	UnregisterEventHotKey(found->second.ref);
	g_hotkeys.erase(found);
	return true;
}

int64_t hotkey_count() {
	return (int64_t)g_hotkeys.size();
}

namespace {

// Keychain requests run one at a time, in the order they are made, on their
// own serial queue. A SecItem call can wait for the user for as long as macOS
// shows its "allow access" prompt (each new ad hoc signature asks once per
// item); that wait must hold neither the main thread nor the JavaScript job
// that asked. The result arrives as keychain_result(request_id, result).
dispatch_queue_t keychain_queue() {
	static dispatch_queue_t queue = nullptr;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		queue = dispatch_queue_create("org.vuegodot.desktop.keychain", DISPATCH_QUEUE_SERIAL);
	});
	return queue;
}

std::atomic<int64_t> g_keychain_next_request{ 1 };

// Tests only: VUEGODOT_DESKTOP_TEST_KEYCHAIN_DELAY_MS holds every request on
// the Keychain queue for that long, standing in for an open prompt.
int64_t keychain_test_delay_ms() {
	static int64_t delay = -1;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		const char *text = getenv("VUEGODOT_DESKTOP_TEST_KEYCHAIN_DELAY_MS");
		long long value = text != nullptr ? atoll(text) : 0;
		delay = value > 0 ? (int64_t)value : 0;
	});
	return delay;
}

NSMutableDictionary *keychain_query(NSString *service, NSString *account) {
	NSMutableDictionary *query = [NSMutableDictionary dictionary];
	query[(__bridge id)kSecClass] = (__bridge id)kSecClassGenericPassword;
	query[(__bridge id)kSecAttrService] = service;
	query[(__bridge id)kSecAttrAccount] = account;
	return query;
}

// The OSStatus goes back as `code`; the TypeScript layer maps it to a reason
// (denied, cancelled, interaction-not-allowed, failed).
NSDictionary *keychain_failure(OSStatus status) {
	NSString *message = CFBridgingRelease(SecCopyErrorMessageString(status, nullptr));
	return @{ @"ok" : @NO, @"error" : message ?: @"keychain error", @"code" : @(status) };
}

// On keychain_queue only.
NSDictionary *keychain_read(NSString *service, NSString *account) {
	NSMutableDictionary *query = keychain_query(service, account);
	query[(__bridge id)kSecReturnData] = @YES;
	query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
	CFTypeRef data = nullptr;
	OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &data);
	if (status == errSecItemNotFound) {
		return @{ @"ok" : @YES, @"found" : @NO };
	}
	if (status != errSecSuccess) {
		return keychain_failure(status);
	}
	NSData *bytes = CFBridgingRelease(data);
	NSString *value = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
	return @{ @"ok" : @YES, @"found" : @YES, @"value" : value ?: @"" };
}

// On keychain_queue only.
NSDictionary *keychain_write(NSString *service, NSString *account, NSData *bytes) {
	NSMutableDictionary *query = keychain_query(service, account);
	OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)query,
			(__bridge CFDictionaryRef) @{ (__bridge id)kSecValueData : bytes });
	if (status == errSecItemNotFound) {
		query[(__bridge id)kSecValueData] = bytes;
		status = SecItemAdd((__bridge CFDictionaryRef)query, nullptr);
	}
	return status == errSecSuccess ? @{ @"ok" : @YES } : keychain_failure(status);
}

// On keychain_queue only.
NSDictionary *keychain_remove(NSString *service, NSString *account) {
	OSStatus status = SecItemDelete((__bridge CFDictionaryRef)keychain_query(service, account));
	if (status == errSecItemNotFound || status == errSecSuccess) {
		return @{ @"ok" : @YES, @"deleted" : @(status == errSecSuccess) };
	}
	return keychain_failure(status);
}

// Tests only: VUEGODOT_DESKTOP_TEST_KEYCHAIN_INTERACTION=<service> answers
// every attempt without interaction on that service with
// errSecInteractionNotAllowed (as for an item whose access list does not name
// this app), without running it, so the "interaction required" path runs
// headless (scripts/smoke-native.mjs).
bool keychain_test_interaction(NSString *service) {
	static NSString *test_service = nil;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		const char *text = getenv("VUEGODOT_DESKTOP_TEST_KEYCHAIN_INTERACTION");
		test_service = text != nullptr && text[0] != 0 ? [NSString stringWithUTF8String:text] : nil;
	});
	return test_service != nil && [test_service isEqualToString:service];
}

// On keychain_queue only: the SecItem calls of `work` with securityd's
// prompts allowed or not (SecKeychainSetUserInteractionAllowed, process-wide;
// the queue runs one request at a time).
NSDictionary *keychain_attempt(NSString *service, NSDictionary *(^work)(void), bool allow_ui) {
	if (allow_ui) {
		return work();
	}
	if (keychain_test_interaction(service)) {
		return keychain_failure(errSecInteractionNotAllowed);
	}
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
	Boolean previous = true;
	SecKeychainGetUserInteractionAllowed(&previous);
	SecKeychainSetUserInteractionAllowed(false);
	NSDictionary *values = work();
	SecKeychainSetUserInteractionAllowed(previous);
#pragma clang diagnostic pop
	return values;
}

// Main thread: returns the request id at once (0 when Keychain access is not
// available in this process); `work` runs on keychain_queue. The request runs
// first without interaction: most need no prompt. When macOS answers that it
// would have to ask the user (errSecInteractionNotAllowed), the request runs
// again with the prompt allowed only if `allow_interaction`; otherwise the
// result says `interaction_required` and no prompt shows, so the app can ask
// again after a user action.
int64_t keychain_submit(const char *operation, NSString *service, bool allow_interaction, NSDictionary *(^work)(void)) {
	if (!g_active) {
		return 0;
	}
	const int64_t request = g_keychain_next_request.fetch_add(1);
	dispatch_async(keychain_queue(), ^{
		@autoreleasepool {
			const int64_t delay = keychain_test_delay_ms();
			if (delay > 0) {
				usleep((useconds_t)(delay * 1000));
			}
			NSDictionary *first = keychain_attempt(service, work, false);
			const bool needs_interaction = [first[@"code"] intValue] == errSecInteractionNotAllowed;
			NSMutableDictionary *values = [(needs_interaction && allow_interaction ? keychain_attempt(service, work, true) : first) mutableCopy];
			values[@"interaction_required"] = @(needs_interaction && !allow_interaction);
			values[@"operation"] = @(operation);
			emit_result_from_any_thread("keychain_result", request, ^Dictionary {
				return dictionary_of(values);
			});
		}
	});
	return request;
}

} // namespace

int64_t keychain_get_async(const String &service, const String &account, bool allow_interaction) {
	NSString *service_ns = to_ns(service);
	NSString *account_ns = to_ns(account);
	return keychain_submit("read", service_ns, allow_interaction, ^NSDictionary * {
		return keychain_read(service_ns, account_ns);
	});
}

int64_t keychain_set_async(const String &service, const String &account, const String &value, bool allow_interaction) {
	NSString *service_ns = to_ns(service);
	NSString *account_ns = to_ns(account);
	NSData *bytes = [to_ns(value) dataUsingEncoding:NSUTF8StringEncoding];
	return keychain_submit("write", service_ns, allow_interaction, ^NSDictionary * {
		return keychain_write(service_ns, account_ns, bytes);
	});
}

int64_t keychain_delete_async(const String &service, const String &account, bool allow_interaction) {
	NSString *service_ns = to_ns(service);
	NSString *account_ns = to_ns(account);
	return keychain_submit("delete", service_ns, allow_interaction, ^NSDictionary * {
		return keychain_remove(service_ns, account_ns);
	});
}

static String microphone_state(AVAuthorizationStatus status) {
	switch (status) {
		case AVAuthorizationStatusAuthorized:
			return "granted";
		case AVAuthorizationStatusDenied:
		case AVAuthorizationStatusRestricted:
			return "denied";
		case AVAuthorizationStatusNotDetermined:
			return "prompt";
	}
	return "unknown";
}

String microphone_status() {
	if (!g_active) {
		return "unknown";
	}
	return microphone_state([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]);
}

Dictionary microphone_request() {
	if (!g_active) {
		return failure("unsupported");
	}
	// Without the usage string macOS terminates the process on request.
	if ([[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"] == nil) {
		return failure("missing-usage-description");
	}
	String current = microphone_status();
	if (current != "prompt") {
		Dictionary result = success();
		result["status"] = current;
		result["pending"] = false;
		emit_deferred("microphone_permission_result", current);
		return result;
	}
	[AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio
							 completionHandler:^(BOOL granted) {
								 // An arbitrary queue: queued for the main loop from here (the
								 // main dispatch queue does not run in a headless run), and
								 // nothing is built after shutdown.
								 emit_built_from_any_thread("microphone_permission_result", ^Variant {
									 return granted ? String("granted") : String("denied");
								 });
							 }];
	Dictionary result = success();
	result["status"] = current;
	result["pending"] = true;
	return result;
}

} // namespace vgd

// ---- Screen capture (ScreenCaptureKit, macOS 14+) ----

namespace {

dispatch_queue_t capture_queue() {
	static dispatch_queue_t queue = nullptr;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		queue = dispatch_queue_create("org.vuegodot.desktop.capture", DISPATCH_QUEUE_SERIAL);
	});
	return queue;
}

std::atomic<int64_t> g_capture_next_request{ 1 };
std::atomic<bool> g_capture_requested{ false };
// A release or a display change makes the cached content stale.
std::atomic<uint64_t> g_capture_generation{ 0 };
// SCShareableContent, used and replaced on capture_queue only.
id g_capture_content = nil;
uint64_t g_capture_content_generation = 0;
id g_capture_screen_observer = nil;

struct CaptureParams {
	CGDirectDisplayID display = 0;
	int max_width = 640;
	int max_height = 360;
	int format = 0; // 0 jpeg, 1 png, 2 none: no Godot value leaves the main thread
	double quality = 0.7;
	int columns = 16;
	int rows = 9;
	std::vector<uint8_t> previous;
	double skip_below = -1;
	bool include_own_windows = false;
	// The app had a window on screen when the picture was asked for.
	bool own_window_visible = false;
};

double capture_ms_since(uint64_t start_ns) {
	return (double)(clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start_ns) / 1e6;
}

CGDirectDisplayID display_of(NSScreen *screen) {
	NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
	return number != nil ? (CGDirectDisplayID)number.unsignedIntValue : 0;
}

// Main thread: the display of a window, else of a Godot screen index (Godot
// lists NSScreen.screens in order), else the main display.
CGDirectDisplayID resolve_display(const Dictionary &options) {
	const int64_t handle = int64_t(options.get("window", 0));
	if (handle != 0 && NSApp != nil) {
		NSWindow *window = window_from_handle(handle);
		if (window != nil && window.screen != nil) {
			return display_of(window.screen);
		}
	}
	const int64_t index = int64_t(options.get("screen", -1));
	NSArray<NSScreen *> *screens = [NSScreen screens];
	if (index >= 0 && index < (int64_t)screens.count) {
		return display_of(screens[(NSUInteger)index]);
	}
	return CGMainDisplayID();
}

std::vector<uint8_t> bytes_of(const Variant &value) {
	std::vector<uint8_t> bytes;
	if (value.get_type() == Variant::PACKED_BYTE_ARRAY) {
		PackedByteArray packed = value;
		bytes.assign(packed.ptr(), packed.ptr() + packed.size());
	} else if (value.get_type() == Variant::ARRAY) {
		Array array = value;
		for (int64_t i = 0; i < array.size(); i++) {
			const int64_t item = int64_t(array[i]);
			bytes.push_back((uint8_t)(item < 0 ? 0 : (item > 255 ? 255 : item)));
		}
	}
	return bytes;
}

PackedByteArray packed_of(const void *bytes, size_t length) {
	PackedByteArray packed;
	packed.resize((int64_t)length);
	if (length > 0) {
		memcpy(packed.ptrw(), bytes, length);
	}
	return packed;
}

const char *capture_format_name(int format) {
	return format == 1 ? "png" : (format == 2 ? "none" : "jpeg");
}

// From the capture queue (or a ScreenCaptureKit callback).
void emit_capture_failure(int64_t request, const char *error, int64_t code) {
	emit_result_from_any_thread("screen_capture_result", request, ^Dictionary {
		Dictionary result = failure(error);
		result["code"] = code;
		return result;
	});
}

// On capture_queue: brightness grid, change, encoding; then the result.
void finish_capture(int64_t request, const CaptureParams &params, CGImageRef image, uint64_t started_ns, double capture_ms) {
	const uint64_t process_start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
	const std::vector<uint8_t> grid = vgd_macos::luma_grid(image, params.columns, params.rows);
	const double change = vgd_macos::luma_change(grid, params.previous);
	const bool skipped = params.skip_below >= 0 && change >= 0 && change < params.skip_below;
	NSData *encoded = nil;
	if (!skipped && params.format != 2) {
		encoded = vgd_macos::encode_image(image, params.format != 1, params.quality);
	}
	const int64_t width = (int64_t)CGImageGetWidth(image);
	const int64_t height = (int64_t)CGImageGetHeight(image);
	const double process_ms = capture_ms_since(process_start);
	const double total_ms = capture_ms_since(started_ns);
	const int format = skipped ? 2 : params.format;
	const int columns = params.columns;
	const int rows = params.rows;
	const int64_t display = (int64_t)params.display;
	emit_result_from_any_thread("screen_capture_result", request, ^Dictionary {
		Dictionary result = success();
		result["width"] = width;
		result["height"] = height;
		result["format"] = capture_format_name(format);
		result["data"] = encoded != nil ? packed_of(encoded.bytes, encoded.length) : PackedByteArray();
		result["luma"] = packed_of(grid.data(), grid.size());
		result["columns"] = columns;
		result["rows"] = rows;
		result["change"] = change;
		result["skipped"] = skipped;
		result["display"] = display;
		result["capture_ms"] = capture_ms;
		result["process_ms"] = process_ms;
		result["total_ms"] = total_ms;
		return result;
	});
}

void capture_with_content(int64_t request, CaptureParams params, id content_object, bool fresh, uint64_t started_ns) API_AVAILABLE(macos(14.0));

// On capture_queue: fetch the shareable content (cached until a release or
// a display change), then capture.
void capture_on_queue(int64_t request, CaptureParams params, uint64_t started_ns) API_AVAILABLE(macos(14.0)) {
	const uint64_t generation = g_capture_generation.load();
	if (g_capture_content != nil && g_capture_content_generation == generation) {
		capture_with_content(request, params, g_capture_content, false, started_ns);
		return;
	}
	// All windows, not only those on screen: the app is listed whenever it has
	// a window, also one on another Space or about to be shown.
	[SCShareableContent getShareableContentExcludingDesktopWindows:NO
											   onScreenWindowsOnly:NO
												 completionHandler:^(SCShareableContent *content, NSError *error) {
													 dispatch_async(capture_queue(), ^{
														 if (content == nil) {
															 const bool declined = error != nil && [error.domain isEqualToString:SCStreamErrorDomain] &&
																	 error.code == SCStreamErrorUserDeclined;
															 emit_capture_failure(request, declined ? "not-granted" : "capture-failed", error != nil ? (int64_t)error.code : 0);
															 return;
														 }
														 if (g_capture_generation.load() == generation) {
															 g_capture_content = content;
															 g_capture_content_generation = generation;
														 }
														 capture_with_content(request, params, content, true, started_ns);
													 });
												 }];
}

void capture_with_content(int64_t request, CaptureParams params, id content_object, bool fresh, uint64_t started_ns) {
	SCShareableContent *content = content_object;
	SCDisplay *display = nil;
	for (SCDisplay *candidate in content.displays) {
		if (candidate.displayID == params.display) {
			display = candidate;
		}
	}
	if (display == nil) {
		if (!fresh) {
			g_capture_content = nil; // a display came or went: fetch again once
			capture_on_queue(request, params, started_ns);
		} else {
			emit_capture_failure(request, "no-display", 0);
		}
		return;
	}
	NSMutableArray<SCRunningApplication *> *excluded = [NSMutableArray array];
	if (!params.include_own_windows) {
		const pid_t self = getpid();
		for (SCRunningApplication *application in content.applications) {
			if (application.processID == self) {
				[excluded addObject:application];
			}
		}
	}
	// Content fetched while the app had no window does not list it: fetch
	// again before a picture that could show the app's own windows, and never
	// take one when the app has a window that cannot be left out.
	if (!params.include_own_windows && excluded.count == 0) {
		if (!fresh) {
			g_capture_content = nil;
			capture_on_queue(request, params, started_ns);
			return;
		}
		if (params.own_window_visible) {
			emit_capture_failure(request, "capture-failed", 0);
			return;
		}
	}
	// By application: also the windows the app makes after this content was
	// fetched (Godot makes a new native window at every show).
	SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingApplications:excluded exceptingWindows:@[]];
	SCStreamConfiguration *configuration = [[SCStreamConfiguration alloc] init];
	const vgd_macos::CaptureSize size = vgd_macos::capture_fit(display.width, display.height, params.max_width, params.max_height);
	configuration.width = (size_t)size.width; // the window server scales; no full-size picture
	configuration.height = (size_t)size.height;
	configuration.showsCursor = NO;
	configuration.capturesAudio = NO;
	configuration.pixelFormat = kCVPixelFormatType_32BGRA;
	configuration.colorSpaceName = kCGColorSpaceSRGB;
	const uint64_t capture_start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
	[SCScreenshotManager captureImageWithFilter:filter
								  configuration:configuration
							  completionHandler:^(CGImageRef image, NSError *error) {
								  const double capture_ms = capture_ms_since(capture_start);
								  if (image != nullptr) {
									  CGImageRetain(image);
								  }
								  dispatch_async(capture_queue(), ^{
									  if (image == nullptr) {
										  const bool declined = error != nil && [error.domain isEqualToString:SCStreamErrorDomain] &&
												  error.code == SCStreamErrorUserDeclined;
										  emit_capture_failure(request, declined ? "not-granted" : "capture-failed", error != nil ? (int64_t)error.code : 0);
										  return;
									  }
									  finish_capture(request, params, image, started_ns, capture_ms);
									  CGImageRelease(image);
								  });
							  }];
}

void capture_shutdown() {
	if (g_capture_screen_observer != nil) {
		[[NSNotificationCenter defaultCenter] removeObserver:g_capture_screen_observer];
		g_capture_screen_observer = nil;
	}
	g_capture_generation++;
	dispatch_async(capture_queue(), ^{
		g_capture_content = nil;
	});
}

void watch_screen_changes() {
	if (g_capture_screen_observer != nil || NSApp == nil) {
		return;
	}
	g_capture_screen_observer = [[NSNotificationCenter defaultCenter] addObserverForName:NSApplicationDidChangeScreenParametersNotification
																				 object:nil
																				  queue:[NSOperationQueue mainQueue]
																			 usingBlock:^(NSNotification *note) {
																				 g_capture_generation++;
																			 }];
}

} // namespace

namespace vgd {

Dictionary screen_capture_status() {
	Dictionary result = success();
	bool supported = false;
	if (@available(macOS 14.0, *)) {
		supported = g_active;
	}
	result["supported"] = supported;
	// CGPreflightScreenCaptureAccess shows no prompt.
	result["granted"] = supported && CGPreflightScreenCaptureAccess();
	result["requested"] = g_capture_requested.load();
	return result;
}

Dictionary screen_capture_request() {
	Dictionary status = screen_capture_status();
	if (!bool(status["supported"]) || bool(status["granted"])) {
		return status;
	}
	g_capture_requested = true;
	// macOS shows the prompt only the first time; the call returns at once
	// and the prompt stays.
	const bool granted = CGRequestScreenCaptureAccess();
	status["granted"] = granted;
	status["requested"] = true;
	return status;
}

int64_t screen_capture_async(const Dictionary &options) {
	if (!g_active) {
		return 0;
	}
	if (@available(macOS 14.0, *)) {
		watch_screen_changes();
		const int64_t request = g_capture_next_request.fetch_add(1);
		const uint64_t started_ns = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
		CaptureParams params;
		params.display = resolve_display(options);
		params.max_width = (int)int64_t(options.get("max_width", 640));
		params.max_height = (int)int64_t(options.get("max_height", 360));
		const String format = String(options.get("format", "jpeg"));
		params.format = format == "png" ? 1 : (format == "none" ? 2 : 0);
		params.quality = double(options.get("quality", 0.7));
		params.columns = (int)std::max<int64_t>(1, std::min<int64_t>(64, int64_t(options.get("columns", 16))));
		params.rows = (int)std::max<int64_t>(1, std::min<int64_t>(64, int64_t(options.get("rows", 9))));
		params.previous = bytes_of(options.get("previous", Variant()));
		params.skip_below = double(options.get("skip_below", -1.0));
		// A grid from another display cannot tell whether this one changed.
		const int64_t previous_display = int64_t(options.get("previous_display", 0));
		if (previous_display != 0 && previous_display != (int64_t)params.display) {
			params.previous.clear();
		}
		params.include_own_windows = bool(options.get("include_own_windows", false));
		for (NSWindow *window in (NSApp != nil ? [NSApp windows] : @[])) {
			params.own_window_visible = params.own_window_visible || window.isVisible;
		}
		// Locked, screensaver, displays asleep, another user's session: the
		// picture would show no desktop (and must not be taken).
		if (!screen_shows_desktop(current_screen_state())) {
			dispatch_async(capture_queue(), ^{
				emit_capture_failure(request, "screen-unavailable", 0);
			});
			return request;
		}
		// Without the permission ScreenCaptureKit would show the system
		// prompt itself: that is requestScreenCapturePermission()'s job.
		if (!CGPreflightScreenCaptureAccess()) {
			dispatch_async(capture_queue(), ^{
				emit_capture_failure(request, "not-granted", 0);
			});
			return request;
		}
		dispatch_async(capture_queue(), ^{
			capture_on_queue(request, params, started_ns);
		});
		return request;
	}
	return 0;
}

// Windows only: macOS grants the whole screen (screen_capture_request).
bool screen_capture_pick(int64_t) { return false; }

void screen_capture_release() {
	g_capture_generation++;
	dispatch_async(capture_queue(), ^{
		g_capture_content = nil;
	});
}

} // namespace vgd

namespace vgd {

Dictionary get_screen_state() {
	if (!g_active) {
		Dictionary result = failure("unsupported");
		return result;
	}
	if (g_observers != nil && !g_screen_state.known) {
		g_screen_state = read_screen_state();
	}
	return screen_state_dictionary(current_screen_state());
}

} // namespace vgd

// ---- Microphone capture (AVAudioEngine), between an explicit start and stop ----
//
// Threads. Every engine operation (open, close, restart after a device
// change) runs on mic_queue(), a private serial queue; it works the same in
// a headless run, where nothing drains the main dispatch queue. The tap
// thread only feeds its engine's MicStream (mic_stream.h): no allocation, no
// Godot call, only the stream's own short lock. When it queued a block and
// the session's wake-up is not pending, one microphone_capture_ready(session)
// signal is queued for the main loop, and the app reads everything that is
// ready with microphone_capture_drain(session). So Godot's message queue
// holds at most one entry of the capture however long the main loop does not
// run (a tray menu is open), and each stream keeps at most max_queue_ms of
// blocks: the oldest are dropped and counted.
//
// The tap takes the input bus's own format (no conversion is asked of
// AVAudioEngine, so no format can be refused): the stream mixes any channel
// count and converts 16- and 32-bit integer samples itself; any other format
// ends the capture with unsupported-format.

namespace {

dispatch_queue_t mic_queue() {
	static dispatch_queue_t queue = nullptr;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		queue = dispatch_queue_create("org.vuegodot.desktop.microphone", DISPATCH_QUEUE_SERIAL);
	});
	return queue;
}

struct MicOpen {
	bool ok = false;
	std::string error;
	int64_t code = 0;
	std::string exception;
};

// One session's wake-up: pending from a queued block until the app drains.
// Each session has its own, so a late wake-up of an ended session can never
// hold back the next one's.
struct MicWake {
	explicit MicWake(int64_t id) : session(id) {}
	const int64_t session;
	std::atomic<bool> pending{ false };
};

// Any thread:
std::atomic<int64_t> g_mic_session{ 0 }; // the running session, 0: none
std::mutex g_mic_chain_mutex;
// Under g_mic_chain_mutex: what the app drains, for g_mic_chain_session.
std::shared_ptr<vgd_macos::MicChain> g_mic_chain;
std::shared_ptr<MicWake> g_mic_chain_wake;
int64_t g_mic_chain_session = 0;

// What microphone_capture_state() reports without waiting for mic_queue:
// written on mic_queue after each open and close.
struct MicSnapshot {
	int64_t session = 0; // the session whose source is open, 0: none
	std::string device;
	double sample_rate = 0;
	int channels = 0;
	int block_frames = 0;
	bool voice_processing = false;
	bool listening = false; // the default-device listener
	bool app_nap = false; // the App Nap activity
};
std::mutex g_mic_snapshot_mutex;
MicSnapshot g_mic_snapshot; // under g_mic_snapshot_mutex

// Main thread only:
int64_t g_mic_next_session = 1;

// Tests only: generated sources that run now (see mic_open_fake).
std::atomic<int> g_mic_fake_running{ 0 };

// On mic_queue only:
int64_t g_mic_open_session = 0; // the session whose source is open
int g_mic_fake_open_delay_ms = 0; // tests only: an open that takes this long
AVAudioEngine *g_mic_engine = nil;
id g_mic_fake = nil; // the test source (VUEGODOT_DESKTOP_TEST_MICROPHONE_FAKE)
std::shared_ptr<vgd_macos::MicStream> g_mic_stream;
std::shared_ptr<MicWake> g_mic_wake;
id g_mic_config_observer = nil;
AudioObjectPropertyListenerBlock g_mic_default_listener = nil;
uint64_t g_mic_restart_generation = 0;
double g_mic_block_ms = 20;
int g_mic_queue_blocks = 50;
bool g_mic_voice_processing = false;
id<NSObject> g_mic_activity = nil;
std::string g_mic_device_name;
double g_mic_sample_rate = 0;
int g_mic_channels = 0;
std::string g_mic_fake_mode; // empty: the real device
int g_mic_fake_device = 0;

std::shared_ptr<vgd_macos::MicChain> mic_chain() {
	std::lock_guard<std::mutex> lock(g_mic_chain_mutex);
	return g_mic_chain;
}

// The chain and wake-up of `session`, if the app still reads that session.
std::shared_ptr<vgd_macos::MicChain> mic_chain_for(int64_t session, std::shared_ptr<MicWake> *wake = nullptr) {
	std::lock_guard<std::mutex> lock(g_mic_chain_mutex);
	if (session == 0 || session != g_mic_chain_session) {
		return nullptr;
	}
	if (wake != nullptr) {
		*wake = g_mic_chain_wake;
	}
	return g_mic_chain;
}

// Tests only: VUEGODOT_DESKTOP_TEST_MICROPHONE_STATUS replaces the permission
// state that the start checks (the smoke checks the refusal without a device).
String microphone_status_for_capture() {
	const char *test = getenv("VUEGODOT_DESKTOP_TEST_MICROPHONE_STATUS");
	return (test != nullptr && test[0] != '\0') ? String(test) : vgd::microphone_status();
}

// Tests only: VUEGODOT_DESKTOP_TEST_MICROPHONE_FAKE=1 lets the start option
// test_fake replace the device by a generated source on its own thread,
// through the same stream, queue and restart code; no device is opened
// (scripts/smoke-native.mjs; mic_open_fake lists the modes).
bool microphone_fake_allowed() {
	const char *text = getenv("VUEGODOT_DESKTOP_TEST_MICROPHONE_FAKE");
	return text != nullptr && text[0] == '1';
}

// mic_queue: the signal only for the session the app reads now; the value
// is made under the singleton lock (nothing after shutdown).
void mic_wake_fn(void *context) {
	const int64_t session = (int64_t)(intptr_t)context;
	{
		std::lock_guard<std::mutex> lock(g_mic_chain_mutex);
		if (session != g_mic_chain_session) {
			return; // an ended session's late wake-up
		}
	}
	emit_built_from_any_thread("microphone_capture_ready", ^Variant {
		return session;
	});
}

// Any thread (the tap thread too): one wake-up until the app drains.
void mic_wake(MicWake *wake) {
	if (wake != nullptr && !wake->pending.exchange(true)) {
		dispatch_async_f(mic_queue(), (void *)(intptr_t)wake->session, mic_wake_fn);
	}
}

void mic_end(int64_t session, const char *event, const std::string &error, int64_t code);

// mic_queue: a stream could not read its buffers. Only the current stream
// ends the session: a late report of a device that was already replaced
// changes nothing.
void mic_bad_format_fn(void *context) {
	const uint64_t stream = (uint64_t)(uintptr_t)context;
	if (g_mic_stream && g_mic_stream->id() == stream && g_mic_open_session != 0) {
		mic_end(g_mic_open_session, "error", "unsupported-format", 0);
	}
}

// The tap thread: samples into the stream; a format it cannot read ends the
// capture once (never silently).
void mic_feed(vgd_macos::MicStream *stream, MicWake *wake, vgd_macos::MicSamples kind, const void *const *channels,
		int channel_count, int frames, bool interleaved) {
	if (kind == vgd_macos::MicSamples::other || channels == nullptr) {
		if (stream->mark_bad_format()) {
			dispatch_async_f(mic_queue(), (void *)(uintptr_t)stream->id(), mic_bad_format_fn);
		}
		return;
	}
	if (stream->push(kind, channels, channel_count, frames, interleaved)) {
		mic_wake(wake);
	}
}

// The tap thread: an AVAudioPCMBuffer in its own format.
void mic_feed_buffer(vgd_macos::MicStream *stream, MicWake *wake, AVAudioPCMBuffer *buffer) {
	AVAudioFormat *format = buffer.format;
	const int channels = (int)format.channelCount;
	const int frames = (int)buffer.frameLength;
	switch (format.commonFormat) {
		case AVAudioPCMFormatFloat32:
			mic_feed(stream, wake, vgd_macos::MicSamples::float32, (const void *const *)buffer.floatChannelData, channels, frames,
					format.isInterleaved);
			return;
		case AVAudioPCMFormatInt16:
			mic_feed(stream, wake, vgd_macos::MicSamples::int16, (const void *const *)buffer.int16ChannelData, channels, frames,
					format.isInterleaved);
			return;
		case AVAudioPCMFormatInt32:
			mic_feed(stream, wake, vgd_macos::MicSamples::int32, (const void *const *)buffer.int32ChannelData, channels, frames,
					format.isInterleaved);
			return;
		default:
			mic_feed(stream, wake, vgd_macos::MicSamples::other, nullptr, channels, frames, false);
	}
}

// `fallback` when the object does not have the property.
template <typename Value>
Value core_audio_value(AudioObjectID object, AudioObjectPropertySelector selector, Value fallback) {
	const AudioObjectPropertyAddress address = { selector, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
	Value value = fallback;
	UInt32 size = sizeof(value);
	return AudioObjectGetPropertyData(object, &address, 0, nullptr, &size, &value) == noErr ? value : fallback;
}

NSString *core_audio_device_name(AudioDeviceID device) {
	CFStringRef name = core_audio_value<CFStringRef>(device, kAudioObjectPropertyName, nullptr);
	return name == nullptr ? @"" : (__bridge_transfer NSString *)name;
}

AudioDeviceID default_input_device() {
	return core_audio_value<AudioDeviceID>(kAudioObjectSystemObject, kAudioHardwarePropertyDefaultInputDevice, kAudioObjectUnknown);
}

// Whether a user would call it a microphone. AVAudioEngine has a private aggregate device for itself while it records.
bool is_microphone(AudioDeviceID device) {
	const AudioObjectPropertyAddress streams = { kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput,
		kAudioObjectPropertyElementMain };
	UInt32 size = 0;
	if (AudioObjectGetPropertyDataSize(device, &streams, 0, nullptr, &size) != noErr || size == 0 ||
			core_audio_value<UInt32>(device, kAudioDevicePropertyIsHidden, 0) != 0) {
		return false;
	}
	CFDictionaryRef parts = core_audio_value<CFDictionaryRef>(device, kAudioAggregateDevicePropertyComposition, nullptr);
	NSDictionary *aggregate = (__bridge_transfer NSDictionary *)parts;
	return ![aggregate[@kAudioAggregateDeviceIsPrivateKey] boolValue];
}

void mic_schedule_restart(int64_t session);

// mic_queue: a configuration change of `source`; a notification of an engine
// that is no longer the current one (an older session, or the device before a
// restart) changes nothing.
void mic_source_changed(id source, int64_t session) {
	if (session == 0 || session != g_mic_session.load() || source == nil ||
			(source != g_mic_engine && source != g_mic_fake)) {
		return;
	}
	mic_schedule_restart(session);
}

} // namespace

// The test source: buffers of 10 ms of a 440 Hz sine (amplitude 0.25) on its
// own serial queue, into the stream as a tap would.
@interface VGDMicFakeSource : NSObject
- (instancetype)initWithRate:(double)rate
					channels:(int)channels
						kind:(vgd_macos::MicSamples)kind
				 interleaved:(BOOL)interleaved
					  stream:(std::shared_ptr<vgd_macos::MicStream>)stream
						wake:(std::shared_ptr<MicWake>)wake;
// At real-time pace, or `burst_ms` of audio at once and then nothing.
- (void)startWithBurstMs:(int)burst_ms;
// `late_bad_buffer`: one buffer it cannot read on its way out (the stream is
// still open: a tap callback of a device that is being replaced).
- (void)stopWithLateBadBuffer:(BOOL)late_bad_buffer lateWake:(BOOL)late_wake;
@end

@implementation VGDMicFakeSource {
	std::shared_ptr<vgd_macos::MicStream> _stream;
	std::shared_ptr<MicWake> _wake;
	double _rate;
	int _channels;
	vgd_macos::MicSamples _kind;
	BOOL _interleaved;
	dispatch_queue_t _queue;
	dispatch_source_t _timer;
	std::vector<std::vector<float>> _planes;
	std::vector<float> _packed;
	std::vector<int16_t> _packed16;
	std::vector<const void *> _pointers;
	const void *_packedPointer;
	int _frames;
	int64_t _phase;
	BOOL _counted;
}

- (instancetype)initWithRate:(double)rate
					channels:(int)channels
						kind:(vgd_macos::MicSamples)kind
				 interleaved:(BOOL)interleaved
					  stream:(std::shared_ptr<vgd_macos::MicStream>)stream
						wake:(std::shared_ptr<MicWake>)wake {
	if ((self = [super init])) {
		_stream = stream;
		_wake = wake;
		_rate = rate;
		_channels = channels;
		_kind = kind;
		_interleaved = interleaved;
		_frames = (int)(rate / 100);
		_planes.assign((size_t)channels, std::vector<float>((size_t)_frames, 0.0f));
		for (auto &plane : _planes) {
			_pointers.push_back(plane.data());
		}
		_packed.assign((size_t)channels * (size_t)_frames, 0.0f);
		_packed16.assign((size_t)channels * (size_t)_frames, 0);
		_packedPointer = kind == vgd_macos::MicSamples::int16 ? (const void *)_packed16.data() : (const void *)_packed.data();
		_phase = 0;
		_queue = dispatch_queue_create("org.vuegodot.desktop.microphone.fake", DISPATCH_QUEUE_SERIAL);
	}
	return self;
}

- (void)startWithBurstMs:(int)burst_ms {
	g_mic_fake_running++;
	_counted = YES;
	__unsafe_unretained VGDMicFakeSource *source = self; // stop waits for the queue before the source goes
	if (burst_ms > 0) {
		dispatch_async(_queue, ^{
			for (int i = 0; i < burst_ms / 10; i++) {
				[source produce];
			}
		});
		return;
	}
	_timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _queue);
	dispatch_source_set_timer(_timer, dispatch_time(DISPATCH_TIME_NOW, 0), 10 * NSEC_PER_MSEC, NSEC_PER_MSEC);
	dispatch_source_set_event_handler(_timer, ^{
		[source produce];
	});
	dispatch_resume(_timer);
}

- (void)produce {
	for (int f = 0; f < _frames; f++) {
		const float sample = 0.25f * (float)std::sin(2 * M_PI * 440.0 * (double)(_phase + f) / _rate);
		for (int c = 0; c < _channels; c++) {
			_planes[(size_t)c][(size_t)f] = sample;
			_packed[(size_t)f * _channels + c] = sample;
			_packed16[(size_t)f * _channels + c] = (int16_t)std::lround(sample * 32767.0f);
		}
	}
	_phase += _frames;
	const void *const *channels = _interleaved ? &_packedPointer : _pointers.data();
	mic_feed(_stream.get(), _wake.get(), _kind, _kind == vgd_macos::MicSamples::other ? nullptr : channels, _channels, _frames,
			_interleaved);
}

- (void)stopWithLateBadBuffer:(BOOL)late_bad_buffer lateWake:(BOOL)late_wake {
	if (_timer != nil) {
		dispatch_source_cancel(_timer);
		_timer = nil;
	}
	// Wait for a running tick or burst: after this the source feeds nothing.
	dispatch_sync(_queue, ^{
	});
	if (_counted) {
		_counted = NO;
		g_mic_fake_running--;
	}
	if (late_bad_buffer) {
		mic_feed(_stream.get(), _wake.get(), vgd_macos::MicSamples::other, nullptr, _channels, _frames, false);
	}
	if (late_wake) {
		// A wake-up of this session that comes after the next one started.
		std::shared_ptr<MicWake> wake = _wake;
		wake->pending = false;
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
			mic_wake(wake.get());
		});
	}
}
@end

namespace {

struct FakeDevice {
	double rate;
	int channels;
	vgd_macos::MicSamples kind;
	bool interleaved;
};

// mic_queue: the test source's next "device". Modes:
// - steady: 48 kHz float stereo (one buffer per channel), at real-time pace;
// - burst: the same, 600 ms of audio at once, then nothing;
// - change: 48 kHz float, 4 channels; a change after 300 ms to 16 kHz 16-bit
//   interleaved stereo; a change after 300 ms more, and no device is left;
// - restale: like change but one change only, and 700 ms after the start a
//   late change notification of the first device (same session) must
//   change nothing;
// - lateformat: like change but one change only, and the first device
//   delivers a buffer it cannot read while it is being replaced: the new
//   device must go on;
// - badformat: every buffer cannot be read (unsupported-format);
// - stale: steady; 450 ms after the start a change notification of this
//   source, which by then belongs to an ended session;
// - latewake: steady; its stop sends one more wake-up 100 ms later.
// The start option test_open_delay_ms makes every open take that long.
MicOpen mic_open_fake(int64_t session) {
	MicOpen result;
	if (g_mic_fake_open_delay_ms > 0) {
		usleep((useconds_t)g_mic_fake_open_delay_ms * 1000); // an engine that is slow to open
	}
	static const FakeDevice change_devices[] = {
		{ 48000, 4, vgd_macos::MicSamples::float32, false },
		{ 16000, 2, vgd_macos::MicSamples::int16, true },
	};
	static const FakeDevice steady_device = { 48000, 2, vgd_macos::MicSamples::float32, false };
	static const FakeDevice bad_device = { 48000, 2, vgd_macos::MicSamples::other, false };
	const bool change = g_mic_fake_mode == "change" || g_mic_fake_mode == "restale" || g_mic_fake_mode == "lateformat";
	const int count = change ? 2 : 1;
	if (g_mic_fake_device >= count) {
		result.error = "no-device";
		return result;
	}
	const FakeDevice device = change ? change_devices[g_mic_fake_device]
									 : (g_mic_fake_mode == "badformat" ? bad_device : steady_device);
	const int index = g_mic_fake_device;
	g_mic_fake_device += 1;
	auto stream = std::make_shared<vgd_macos::MicStream>(device.rate, g_mic_block_ms, g_mic_queue_blocks, device.channels);
	VGDMicFakeSource *source = [[VGDMicFakeSource alloc] initWithRate:device.rate
															 channels:device.channels
																 kind:device.kind
														  interleaved:device.interleaved
															   stream:stream
																 wake:g_mic_wake];
	g_mic_fake = source;
	g_mic_stream = stream;
	g_mic_sample_rate = device.rate;
	g_mic_channels = device.channels;
	g_mic_device_name = "Test input " + std::to_string(g_mic_fake_device);
	[source startWithBurstMs:g_mic_fake_mode == "burst" ? 600 : 0];
	auto notify_after = ^(int ms) {
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)ms * NSEC_PER_MSEC), mic_queue(), ^{
			mic_source_changed(source, session);
		});
	};
	if (g_mic_fake_mode == "change") {
		notify_after(300);
	} else if (change && index == 0) {
		// restale, lateformat: one change only, so that a wrong restart
		// shows (no later restart of the second device hides it).
		notify_after(300);
		if (g_mic_fake_mode == "restale") {
			notify_after(700); // by then this source was replaced
		}
	} else if (g_mic_fake_mode == "stale") {
		notify_after(450);
	}
	result.ok = true;
	return result;
}

// mic_queue: an engine on the default input device, feeding a new stream.
MicOpen mic_open_source(int64_t session) {
	if (!g_mic_fake_mode.empty()) {
		return mic_open_fake(session);
	}
	MicOpen result;
	const AudioDeviceID device = default_input_device();
	if (device == kAudioObjectUnknown) {
		result.error = "no-device"; // before voice processing, which would fail first
		return result;
	}
	AVAudioEngine *engine = [[AVAudioEngine alloc] init];
	bool tapped = false;
	// installTapOnBus:, prepare and the voice-processing switch raise an
	// NSException (not an NSError) when the device goes away or its format
	// changes meanwhile: a failed start, never an abort.
	@try {
		AVAudioInputNode *input = engine.inputNode;
		AVAudioFormat *hardware = [input inputFormatForBus:0];
		if (hardware == nil || hardware.sampleRate <= 0 || hardware.channelCount == 0) {
			result.error = "no-device";
			return result;
		}
		if (g_mic_voice_processing) {
			NSError *error = nil;
			if (![input setVoiceProcessingEnabled:YES error:&error]) {
				result.error = "start-failed";
				result.code = error != nil ? (int64_t)error.code : 0;
				return result;
			}
		}
		// The bus's own format: AVAudioEngine converts nothing, so it can
		// refuse nothing (any channel count, also above 2); the stream reads
		// float and integer samples itself.
		AVAudioFormat *bus = [input outputFormatForBus:0];
		if (bus == nil || bus.sampleRate <= 0 || bus.channelCount == 0) {
			result.error = "no-device";
			return result;
		}
		auto stream = std::make_shared<vgd_macos::MicStream>(bus.sampleRate, g_mic_block_ms, g_mic_queue_blocks, (int)bus.channelCount);
		std::shared_ptr<MicWake> wake = g_mic_wake;
		[input installTapOnBus:0
					bufferSize:(AVAudioFrameCount)stream->block_frames()
						format:bus
						 block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
							 mic_feed_buffer(stream.get(), wake.get(), buffer);
						 }];
		tapped = true;
		[engine prepare];
		NSError *error = nil;
		if (![engine startAndReturnError:&error]) {
			[input removeTapOnBus:0];
			result.error = "start-failed";
			result.code = error != nil ? (int64_t)error.code : 0;
			return result;
		}
		g_mic_engine = engine;
		g_mic_stream = stream;
		g_mic_sample_rate = bus.sampleRate;
		g_mic_channels = (int)bus.channelCount;
		g_mic_device_name = core_audio_device_name(device).UTF8String ?: "";
		g_mic_config_observer = [[NSNotificationCenter defaultCenter]
				addObserverForName:AVAudioEngineConfigurationChangeNotification
							object:engine
							 queue:nil
						usingBlock:^(NSNotification *note) {
							id source = note.object;
							dispatch_async(mic_queue(), ^{
								mic_source_changed(source, session);
							});
						}];
		result.ok = true;
	} @catch (NSException *exception) {
		// Each step on its own: one that throws does not skip the next.
		if (tapped) {
			@try {
				[engine.inputNode removeTapOnBus:0];
			} @catch (NSException *) {
			}
		}
		@try {
			[engine stop];
		} @catch (NSException *) {
		}
		result.ok = false;
		result.error = "start-failed";
		result.exception = exception.name.UTF8String ?: "NSException";
	}
	return result;
}

// mic_queue: the engine stops (the device is released: the microphone
// indicator goes off) and its stream takes no more blocks. `late_bad_buffer`
// and `late_wake`: the test source's ways out (see mic_open_fake).
void mic_close_source() {
	g_mic_open_session = 0;
	if (g_mic_config_observer != nil) {
		[[NSNotificationCenter defaultCenter] removeObserver:g_mic_config_observer];
		g_mic_config_observer = nil;
	}
	if (g_mic_engine != nil) {
		AVAudioEngine *engine = g_mic_engine;
		g_mic_engine = nil;
		// Each step on its own: a tap that cannot be removed (the device went
		// away) must not keep the engine running.
		@try {
			[engine.inputNode removeTapOnBus:0];
		} @catch (NSException *) {
		}
		@try {
			[engine stop];
		} @catch (NSException *) {
		}
	}
	if (g_mic_fake != nil) {
		[(VGDMicFakeSource *)g_mic_fake stopWithLateBadBuffer:g_mic_fake_mode == "lateformat"
													 lateWake:g_mic_fake_mode == "latewake"];
		g_mic_fake = nil;
	}
	if (g_mic_stream) {
		g_mic_stream->close();
		g_mic_stream = nullptr;
	}
}

void mic_listen_default_device(bool listen, int64_t session) {
	AudioObjectPropertyAddress address = { kAudioHardwarePropertyDefaultInputDevice, kAudioObjectPropertyScopeGlobal,
		kAudioObjectPropertyElementMain };
	if (listen && g_mic_default_listener == nil) {
		g_mic_default_listener = ^(UInt32 count, const AudioObjectPropertyAddress *addresses) {
			if (session == g_mic_session.load()) {
				mic_schedule_restart(session); // on mic_queue
			}
		};
		AudioObjectAddPropertyListenerBlock(kAudioObjectSystemObject, &address, mic_queue(), g_mic_default_listener);
	} else if (!listen && g_mic_default_listener != nil) {
		AudioObjectRemovePropertyListenerBlock(kAudioObjectSystemObject, &address, mic_queue(), g_mic_default_listener);
		g_mic_default_listener = nil;
	}
}

void mic_end_activity() {
	if (g_mic_activity != nil) {
		[[NSProcessInfo processInfo] endActivity:g_mic_activity];
		g_mic_activity = nil;
	}
}

vgd_macos::MicEvent mic_device_event(const char *event) {
	vgd_macos::MicEvent info;
	info.event = event;
	info.device = g_mic_device_name;
	info.sample_rate = g_mic_sample_rate;
	info.channels = g_mic_channels;
	info.block_frames = g_mic_stream ? g_mic_stream->block_frames() : 0;
	return info;
}

// mic_queue: what microphone_capture_state() reports from now on.
void mic_publish_snapshot() {
	MicSnapshot next;
	if (g_mic_open_session != 0 && (g_mic_engine != nil || g_mic_fake != nil)) {
		next.session = g_mic_open_session;
		next.device = g_mic_device_name;
		next.sample_rate = g_mic_sample_rate;
		next.channels = g_mic_channels;
		next.block_frames = g_mic_stream ? g_mic_stream->block_frames() : 0;
		next.voice_processing = g_mic_voice_processing;
	}
	next.listening = g_mic_default_listener != nil;
	next.app_nap = g_mic_activity != nil;
	std::lock_guard<std::mutex> lock(g_mic_snapshot_mutex);
	g_mic_snapshot = next;
}

// mic_queue: everything of the capture is released.
void mic_release_all() {
	g_mic_restart_generation++; // a scheduled restart opens nothing
	mic_listen_default_device(false, 0);
	mic_close_source();
	mic_end_activity();
	mic_publish_snapshot();
}

// mic_queue: the session ends by itself (device lost, a failed restart, a
// format the capture cannot read): everything is released, the listeners
// too, and the reader gets the end event after the last blocks. A session
// the app started meanwhile is not touched.
void mic_end(int64_t session, const char *event, const std::string &error, int64_t code) {
	int64_t expected = session;
	g_mic_session.compare_exchange_strong(expected, 0);
	mic_release_all();
	vgd_macos::MicEvent info;
	info.event = event;
	info.error = error;
	info.code = code;
	std::shared_ptr<MicWake> wake;
	if (auto chain = mic_chain_for(session, &wake)) {
		chain->add_event(info);
		mic_wake(wake.get());
	}
}

// mic_queue: the default input device or the engine's configuration changed.
// Coalesced; the capture goes on with the new default device, or ends.
void mic_schedule_restart(int64_t session) {
	const uint64_t generation = ++g_mic_restart_generation;
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(150 * NSEC_PER_MSEC)), mic_queue(), ^{
		if (generation != g_mic_restart_generation || session != g_mic_session.load()) {
			return;
		}
		mic_close_source();
		const MicOpen opened = mic_open_source(session);
		if (!opened.ok) {
			mic_end(session, opened.error == "no-device" ? "device-lost" : "error", opened.error, opened.code);
			return;
		}
		g_mic_open_session = session;
		mic_publish_snapshot();
		std::shared_ptr<MicWake> wake;
		if (auto chain = mic_chain_for(session, &wake)) {
			// The old stream's blocks, then this event, then the new stream's.
			chain->add_event(mic_device_event("device-changed"));
			chain->add_stream(g_mic_stream);
			mic_wake(wake.get());
		}
	});
}

Dictionary mic_event_dictionary(const vgd_macos::MicEvent &event) {
	Dictionary result;
	result["kind"] = "event";
	result["event"] = String(event.event.c_str());
	result["device"] = String::utf8(event.device.c_str());
	result["sample_rate"] = event.sample_rate;
	result["channels"] = (int64_t)event.channels;
	result["block_frames"] = (int64_t)event.block_frames;
	result["ok"] = event.event == "device-changed";
	result["error"] = String(event.error.c_str());
	result["code"] = event.code;
	return result;
}

Dictionary mic_block_dictionary(const vgd_macos::MicBlock &block) {
	PackedVector2Array packed;
	packed.resize((int64_t)block.samples.size());
	Vector2 *write = packed.ptrw();
	for (size_t i = 0; i < block.samples.size(); i++) {
		write[i] = Vector2(block.samples[i], block.samples[i]);
	}
	Dictionary result;
	result["kind"] = "block";
	result["frames"] = packed;
	result["sample_rate"] = block.sample_rate;
	result["frame_count"] = (int64_t)block.samples.size();
	result["rms"] = (double)block.rms;
	result["peak"] = (double)block.peak;
	result["dropped_before"] = (int64_t)block.dropped_before;
	return result;
}

struct MicStartParams {
	double block_ms = 20;
	int capacity = 50;
	bool voice_processing = false;
	std::string fake;
	int fake_open_delay_ms = 0;
};

// mic_queue: the start's answer, microphone_capture_started(session, result).
void mic_emit_started(int64_t session, const MicOpen &opened, bool stopped) {
	const bool ok = opened.ok && !stopped;
	const std::string error = stopped ? std::string("stopped") : opened.error;
	const int64_t code = opened.code;
	const std::string exception = opened.exception;
	const std::string device = g_mic_device_name;
	const double sample_rate = g_mic_sample_rate;
	const int channels = g_mic_channels;
	const int block_frames = g_mic_stream ? g_mic_stream->block_frames() : 0;
	emit_result_from_any_thread("microphone_capture_started", session, ^Dictionary {
		Dictionary result = ok ? success() : failure(String(error.c_str()));
		if (ok) {
			result["device"] = String::utf8(device.c_str());
			result["sample_rate"] = sample_rate;
			result["channels"] = (int64_t)channels;
			result["block_frames"] = (int64_t)block_frames;
		} else {
			result["code"] = code;
			if (!exception.empty()) {
				result["exception"] = String(exception.c_str());
			}
		}
		return result;
	});
}

// mic_queue: open the device for `session`, unless the app stopped or
// replaced the session before or while it opened (then it is closed again).
void mic_start_on_queue(int64_t session, const MicStartParams &params, const std::shared_ptr<MicWake> &wake) {
	if (session != g_mic_session.load()) {
		mic_emit_started(session, MicOpen(), true); // stopped or replaced before it ran
		return;
	}
	g_mic_block_ms = params.block_ms;
	g_mic_queue_blocks = params.capacity;
	g_mic_voice_processing = params.voice_processing;
	g_mic_fake_mode = params.fake;
	g_mic_fake_device = 0;
	g_mic_fake_open_delay_ms = params.fake_open_delay_ms;
	g_mic_wake = wake;
	const MicOpen opened = mic_open_source(session);
	if (!opened.ok) {
		int64_t expected = session;
		g_mic_session.compare_exchange_strong(expected, 0);
		{
			std::lock_guard<std::mutex> lock(g_mic_chain_mutex);
			if (g_mic_chain_session == session) {
				g_mic_chain = nullptr;
				g_mic_chain_wake = nullptr;
				g_mic_chain_session = 0;
			}
		}
		mic_publish_snapshot();
		mic_emit_started(session, opened, false);
		return;
	}
	auto chain = mic_chain_for(session);
	if (session != g_mic_session.load() || !chain) {
		// Stopped while the device opened: closed again at once.
		mic_close_source();
		mic_publish_snapshot();
		mic_emit_started(session, opened, true);
		return;
	}
	g_mic_open_session = session;
	chain->add_stream(g_mic_stream);
	mic_listen_default_device(true, session);
	// Blocks keep their pace in the background: no App Nap while the
	// capture runs (the system may still sleep when idle).
	g_mic_activity = [[NSProcessInfo processInfo] beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep
																	reason:@"Microphone capture"];
	mic_publish_snapshot();
	mic_emit_started(session, opened, false);
}

} // namespace

namespace vgd {

Dictionary microphone_capture_start(const Dictionary &options) {
	if (!g_active) {
		return failure("unsupported");
	}
	// Never opens the device without the permission: the request (and its
	// prompt) is requestMicrophonePermission()'s job, after a user action.
	const String status = microphone_status_for_capture();
	if (status != "granted") {
		Dictionary result = failure("not-granted");
		result["status"] = status;
		return result;
	}
	if (g_mic_session.load() != 0) {
		microphone_capture_stop(); // one capture at a time: the running or starting one is closed first
	}
	MicStartParams params;
	const double requested_ms = double(options.get("block_ms", 20.0));
	params.block_ms = requested_ms < 5 ? 5 : (requested_ms > 200 ? 200 : requested_ms);
	const double requested_queue = double(options.get("max_queue_ms", 1000.0));
	const double queue_ms = requested_queue < 2 * params.block_ms ? 2 * params.block_ms : (requested_queue > 10000 ? 10000 : requested_queue);
	params.capacity = (int)std::ceil(queue_ms / params.block_ms);
	params.voice_processing = bool(options.get("voice_processing", false));
	if (microphone_fake_allowed()) {
		params.fake = std::string(String(options.get("test_fake", "")).utf8().get_data());
		params.fake_open_delay_ms = (int)int64_t(options.get("test_open_delay_ms", 0));
	}
	const int64_t session = g_mic_next_session++;
	auto wake = std::make_shared<MicWake>(session);
	{
		std::lock_guard<std::mutex> lock(g_mic_chain_mutex);
		g_mic_chain = std::make_shared<vgd_macos::MicChain>();
		g_mic_chain_wake = wake;
		g_mic_chain_session = session;
	}
	g_mic_session = session;
	// The engine opens on mic_queue; the main thread does not wait for it.
	dispatch_async(mic_queue(), ^{
		mic_start_on_queue(session, params, wake);
	});
	Dictionary result = success();
	result["session"] = session;
	result["pending"] = true;
	result["queue_blocks"] = (int64_t)params.capacity;
	return result;
}

bool microphone_capture_stop() {
	const int64_t previous = g_mic_session.exchange(0);
	{
		std::lock_guard<std::mutex> lock(g_mic_chain_mutex);
		if (g_mic_chain) {
			g_mic_chain->clear(); // what was not read is dropped
		}
		g_mic_chain = nullptr;
		g_mic_chain_wake = nullptr;
		g_mic_chain_session = 0;
	}
	if (g_active) {
		// After any open that is still running (mic_queue is serial): a stop
		// during a start ends with the device closed.
		dispatch_async(mic_queue(), ^{
			mic_release_all();
		});
	}
	return previous != 0;
}

void microphone_capture_shutdown() {
	microphone_capture_stop();
	if (g_active) {
		dispatch_sync(mic_queue(), ^{
		}); // at exit: the device is closed before the add-on goes
	}
}

Dictionary microphone_capture_drain(int64_t session) {
	std::shared_ptr<vgd_macos::MicChain> chain;
	std::shared_ptr<MicWake> wake;
	{
		std::lock_guard<std::mutex> lock(g_mic_chain_mutex);
		if (session != 0 && session == g_mic_chain_session) {
			chain = g_mic_chain;
			wake = g_mic_chain_wake;
		}
	}
	if (wake) {
		wake->pending = false; // a block queued from now on wakes the app again
	}
	Dictionary result = success();
	Array items;
	if (chain) {
		vgd_macos::MicChain::Item item;
		while (chain->next(item)) {
			items.push_back(item.is_event ? mic_event_dictionary(item.event) : mic_block_dictionary(item.block));
		}
	}
	result["items"] = items;
	result["dropped"] = chain ? (int64_t)chain->dropped() : (int64_t)0;
	result["session"] = session;
	result["running"] = session != 0 && g_mic_session.load() == session;
	return result;
}

Array microphone_devices() {
	Array result;
	const AudioObjectPropertyAddress address = { kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal,
		kAudioObjectPropertyElementMain };
	UInt32 size = 0;
	if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &address, 0, nullptr, &size) != noErr) {
		return result;
	}
	std::vector<AudioDeviceID> devices(size / sizeof(AudioDeviceID));
	if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, nullptr, &size, devices.data()) != noErr) {
		return result;
	}
	devices.resize(size / sizeof(AudioDeviceID));
	const AudioDeviceID standard = default_input_device();
	for (const AudioDeviceID device : devices) {
		CFStringRef uid = is_microphone(device) ? core_audio_value<CFStringRef>(device, kAudioDevicePropertyDeviceUID, nullptr) : nullptr;
		if (uid == nullptr) {
			continue;
		}
		Dictionary entry;
		// The UID can have a serial number or a Bluetooth address in it.
		entry["id"] = to_godot((__bridge_transfer NSString *)uid).sha256_text();
		entry["name"] = to_godot(core_audio_device_name(device));
		if (device == standard) {
			result.push_front(entry);
		} else {
			result.push_back(entry);
		}
	}
	return result;
}

Dictionary microphone_capture_state() {
	MicSnapshot snapshot;
	{
		std::lock_guard<std::mutex> lock(g_mic_snapshot_mutex);
		snapshot = g_mic_snapshot;
	}
	const int64_t session = g_mic_session.load();
	// The device's values only while it is open for the session the app
	// wants: a stopped capture reports none.
	const bool open = session != 0 && snapshot.session == session;
	auto chain = mic_chain();
	Dictionary result;
	result["ok"] = g_active;
	result["running"] = session != 0;
	result["starting"] = session != 0 && !open;
	result["session"] = session;
	result["device"] = open ? String::utf8(snapshot.device.c_str()) : String();
	result["sample_rate"] = open ? snapshot.sample_rate : 0.0;
	result["channels"] = open ? (int64_t)snapshot.channels : (int64_t)0;
	result["block_frames"] = open ? (int64_t)snapshot.block_frames : (int64_t)0;
	result["voice_processing"] = open && snapshot.voice_processing;
	result["listening_default_device"] = snapshot.listening;
	result["app_nap_suppressed"] = snapshot.app_nap;
	result["dropped"] = chain ? (int64_t)chain->dropped() : (int64_t)0;
	if (microphone_fake_allowed()) {
		result["test_sources_running"] = (int64_t)g_mic_fake_running.load();
	}
	return result;
}

} // namespace vgd
