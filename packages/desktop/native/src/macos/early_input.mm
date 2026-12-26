// Input before the frame (see early_input.h).
#import "early_input.h"

#import <AppKit/AppKit.h>

#include <initializer_list>

namespace vgd_macos {

// Godot's observer has the order 0.
static CFRunLoopObserverRef g_before = nullptr; // takes the events
static CFRunLoopObserverRef g_after = nullptr; // Godot's frame is over
// Run loops in the default mode that are between the two observers: more than 0 while a frame runs. A run loop inside a frame
// calls both of them again. One inside take_events() calls only g_after, as an observer does not run inside itself.
static int g_frames = 0;

// An event reaches the app a moment after it was counted, so this looks for it in some more frames.
static const int kFramesAfterInput = 10;
static uint32_t (*g_input_count)() = nullptr;
static uint32_t g_last_count = 0;
static int g_frames_to_look = 0;

static uint32_t input_of_session() {
	return CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType);
}

static bool look_for_input() {
	const uint32_t count = g_input_count();
	if (count == 0) {
		return true; // macOS does not tell
	}
	if (count != g_last_count) {
		g_last_count = count;
		g_frames_to_look = kFramesAfterInput;
	}
	return g_frames_to_look > 0 && g_frames_to_look-- > 0;
}

static void take_events() {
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

bool early_input_install(uint32_t (*input_count)()) {
	if (g_before != nullptr) {
		return true;
	}
	if (NSApp == nil || ![NSThread isMainThread]) {
		return false;
	}
	g_frames = 0;
	g_input_count = input_count != nullptr ? input_count : input_of_session;
	g_before = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting, true, -1, ^(CFRunLoopObserverRef, CFRunLoopActivity) {
		if (g_frames == 0 && look_for_input()) {
			@autoreleasepool {
				take_events();
			}
		}
		g_frames++;
	});
	g_after = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting, true, 1, ^(CFRunLoopObserverRef, CFRunLoopActivity) {
		if (g_frames > 0) {
			g_frames--;
		}
	});
	CFRunLoopAddObserver(CFRunLoopGetMain(), g_before, kCFRunLoopDefaultMode);
	CFRunLoopAddObserver(CFRunLoopGetMain(), g_after, kCFRunLoopDefaultMode);
	return true;
}

bool early_input_installed() {
	return g_before != nullptr;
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
}

} // namespace vgd_macos
