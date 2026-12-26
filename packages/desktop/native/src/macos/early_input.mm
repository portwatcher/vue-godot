// Input before the frame (see early_input.h).
#import "early_input.h"

#import <AppKit/AppKit.h>

#include <algorithm>
#include <initializer_list>

namespace vgd_macos {

// Godot's observer has the order 0.
static CFRunLoopObserverRef g_before = nullptr; // takes the events
static CFRunLoopObserverRef g_after = nullptr; // Godot's frame is over
// Run loops that are between the two observers: more than 0 while a frame runs, in any mode that has frames. A run loop inside a
// frame calls both of them again. One inside take_events() calls only g_after, as an observer does not run inside itself.
static int g_frames = 0;
static EarlyInputOptions g_options;
static bool g_started = false;

// An event reaches the app a moment after it was counted, so this looks for it in some more frames.
static const int kFramesAfterInput = 10;
static uint32_t g_last_count = 0;
static int g_frames_to_look = 0;

static uint32_t input_of_session() {
	return CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType);
}

// The pause that input can end. Times are seconds of `uptime()`.
static NSRunLoopMode const kPauseMode = @"VueGodotPause";
static const double kShortestPause = 0.0002;
static const double kSameTurnOfWheel = 0.1;
static CFRunLoopTimerRef g_pause_timer = nullptr; // the end of the pause
static CFRunLoopObserverRef g_pause_woken = nullptr;
static id g_event_monitor = nil;
static double g_wait_until = 0; // no input any more after this time
static double g_last_wheel = 0;
static bool g_input_for_frame = false; // since the last frame ended: one that came in it had its frame
static double g_frame_start = 0;
static int64_t g_frames_drawn = 0;
static bool g_drew = false; // the last frame drew something
static double g_tick = 0; // `target_ticks` of OS::add_frame_delay(), or a bit later. 0: not known
static double g_next_frame = 0; // 0: Godot keeps the pause, or a frame runs now

static double uptime() {
	return double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9;
}

static bool has_new_input() {
	const uint32_t count = g_options.input_count();
	if (count == g_last_count && count != 0) { // 0: macOS does not tell
		return false;
	}
	g_last_count = count;
	g_frames_to_look = kFramesAfterInput;
	return true;
}

static bool may_have_input() {
	return has_new_input() || g_frames_to_look > 0;
}

static bool in_default_mode() {
	CFStringRef mode = CFRunLoopCopyCurrentMode(CFRunLoopGetMain());
	const bool result = mode != nullptr && CFEqual(mode, kCFRunLoopDefaultMode);
	if (mode != nullptr) {
		CFRelease(mode);
	}
	return result;
}

static bool may_take_events() {
	if (g_frames > 0) {
		return false;
	}
	if (!g_started && !(g_started = g_options.had_frame())) {
		return false;
	}
	// The mode comes last. It costs more than the rest, and most frames have no input.
	return may_have_input() && in_default_mode();
}

static void take_events() {
	g_frames_to_look = std::max(0, g_frames_to_look - 1);
	bool any = false;
	// An event can end the app, and with it this observer.
	while (g_before != nullptr) {
		NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate distantPast] inMode:NSDefaultRunLoopMode dequeue:YES];
		if (event == nil) {
			break;
		}
		any = true;
		@try {
			[NSApp sendEvent:event];
		} @catch (NSException *exception) {
			[NSApp reportException:exception]; // as -[NSApplication run] does
		}
	}
	if (any) {
		[NSApp updateWindows]; // also from -[NSApplication run]
	}
}

static void event_came(NSEvent *event) {
	const double now = uptime();
	g_wait_until = now + g_options.seconds_after_input;
	switch (event.type) {
		case NSEventTypeScrollWheel:
			if (now - g_last_wheel > kSameTurnOfWheel) {
				g_input_for_frame = true;
			}
			g_last_wheel = now;
			break;
		case NSEventTypeKeyDown:
		case NSEventTypeKeyUp:
		case NSEventTypeFlagsChanged:
		case NSEventTypeLeftMouseDown:
		case NSEventTypeLeftMouseUp:
		case NSEventTypeRightMouseDown:
		case NSEventTypeRightMouseUp:
		case NSEventTypeOtherMouseDown:
		case NSEventTypeOtherMouseUp:
			g_input_for_frame = true;
			break;
		default:
			break;
	}
}

// Right after a frame of Godot, with its sleep: when does the next one start?
static void plan_next_frame() {
	g_next_frame = 0;
	g_input_for_frame = false;
	const double now = uptime();
	const double pause = now < g_wait_until ? g_options.pause() : 0;
	if (pause <= 0) {
		g_tick = 0;
		return;
	}
	// As OS::add_frame_delay() counts: one pause for each frame. It has slept until that time, so the time is not in the future.
	g_tick = g_tick == 0 ? now : std::clamp(g_tick + pause, now - pause, now);
	const int64_t drawn = g_options.frames_drawn();
	const bool draws = drawn != g_frames_drawn;
	const bool animates = draws && g_drew;
	g_drew = draws;
	g_frames_drawn = drawn;
	// After a frame that started early, Godot sleeps until the time that this frame should have had. One pause after that time, a
	// picture that moves would have stood still for up to two pauses. So it goes on one pause after the early frame. A single
	// change does not need this, and the pause that input can end is longer without it.
	g_next_frame = (animates ? std::min(g_tick, g_frame_start) : g_tick) + pause;
}

// Right before a frame of Godot. False when it did not look for events.
static bool wait_for_input() {
	// The event wakes the run loop only once. When it came during the last frame, this can be over.
	bool looks = may_have_input();
	bool looked = false;
	while (true) {
		if (looks) {
			@autoreleasepool {
				take_events();
			}
			looked = true;
		}
		// An event can end the app, and with it this observer. One that opens a menu has frames in it, which plan anew.
		const double left = g_next_frame - uptime();
		if (g_before == nullptr || g_input_for_frame || left <= kShortestPause) {
			return looked;
		}
		CFRunLoopTimerSetNextFireDate(g_pause_timer, CFAbsoluteTimeGetCurrent() + left);
		CFRunLoopRunInMode((__bridge CFRunLoopMode)kPauseMode, 1e10, false); // a run loop with a time limit costs a timer more
		looks = g_next_frame - uptime() > kShortestPause || has_new_input();
		looked = true; // all that came before the end of the pause
	}
}

bool early_input_install(const EarlyInputOptions &options) {
	if (g_before != nullptr) {
		return true;
	}
	if (NSApp == nil || ![NSThread isMainThread]) {
		return false;
	}
	g_frames = 0;
	g_started = false;
	g_options = options;
	if (g_options.input_count == nullptr) {
		g_options.input_count = input_of_session;
	}
	g_wait_until = g_last_wheel = g_tick = g_next_frame = 0;
	g_input_for_frame = false;
	if (g_options.pause != nullptr) {
		g_pause_timer = CFRunLoopTimerCreateWithHandler(kCFAllocatorDefault, 1e12, 1e10, 0, 0, ^(CFRunLoopTimerRef) {});
		CFRunLoopAddTimer(CFRunLoopGetMain(), g_pause_timer, (__bridge CFRunLoopMode)kPauseMode);
		g_pause_woken = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopAfterWaiting, true, 0, ^(CFRunLoopObserverRef, CFRunLoopActivity) {
			CFRunLoopStop(CFRunLoopGetMain());
		});
		CFRunLoopAddObserver(CFRunLoopGetMain(), g_pause_woken, (__bridge CFRunLoopMode)kPauseMode);
		g_event_monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskAny handler:^(NSEvent *event) {
			event_came(event);
			return event;
		}];
	}
	g_before = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting, true, -1, ^(CFRunLoopObserverRef, CFRunLoopActivity) {
		const bool in_a_frame = g_frames > 0;
		const bool looked = g_next_frame > 0 && in_default_mode() && wait_for_input();
		if (!looked && may_take_events()) {
			@autoreleasepool {
				take_events();
			}
		}
		g_frames++;
		if (!in_a_frame) {
			g_next_frame = 0;
			g_frame_start = uptime();
		}
	});
	g_after = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting, true, 1, ^(CFRunLoopObserverRef, CFRunLoopActivity) {
		if (g_frames > 0) {
			g_frames--;
		}
		if (g_frames == 0 && g_event_monitor != nil) {
			plan_next_frame();
		}
	});
	// The modes that Godot's observer has, to count each frame.
	CFRunLoopAddObserver(CFRunLoopGetMain(), g_before, kCFRunLoopCommonModes);
	CFRunLoopAddObserver(CFRunLoopGetMain(), g_after, kCFRunLoopCommonModes);
	return true;
}

bool early_input_installed() {
	return g_before != nullptr;
}

bool early_input_ends_pause() {
	return g_event_monitor != nil;
}

void early_input_uninstall() {
	if (g_before == nullptr) {
		return;
	}
	for (CFRunLoopObserverRef observer : { g_before, g_after }) {
		CFRunLoopObserverInvalidate(observer);
		CFRelease(observer);
	}
	g_before = g_after = nullptr;
	if (g_event_monitor != nil) {
		[NSEvent removeMonitor:g_event_monitor];
		g_event_monitor = nil;
		CFRunLoopObserverInvalidate(g_pause_woken);
		CFRelease(g_pause_woken);
		CFRunLoopTimerInvalidate(g_pause_timer);
		CFRelease(g_pause_timer);
		g_pause_woken = nullptr;
		g_pause_timer = nullptr;
	}
}

} // namespace vgd_macos
