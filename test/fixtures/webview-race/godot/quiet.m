// Loaded into the exported app with DYLD_INSERT_LIBRARIES: it gets no icon in the Dock and does not come to the front.
// Godot asks for both at its start. It also draws when other windows cover it, as the browsers here do: without a picture the
// page would wait for ever.
// After the script has set RACE_COUNT in the environment, `OS.get_process_id()` gives the instructions that the calling thread has executed, in
// thousands: a script has no other way to them, and unlike the time they do not depend on the load of the computer.
// With RACE_TIMES in the environment, see `times.m`, it also tells when a key went in and when a picture was handed over:
// - `key a` on the input puts a key into the queue of the app, where macOS puts those of the keyboard. This is a thread of
//   its own, so the key arrives at any moment of a frame, and waits there until Godot asks for its events.
// - `swap <start> <end>` is the call that shows a picture.
// - With RACE_CLOCK set, `OS.get_process_id()` gives the clock of these times in microseconds, without the highest bits.
#import "../times.h"
#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <dlfcn.h>
#import <objc/runtime.h>
#import <pthread.h>

extern int thread_selfcounts(int type, void *buffer, size_t size);

static pid_t count_or_pid(void) {
	Dl_info caller;
	const bool time = getenv("RACE_CLOCK");
	// Frameworks ask for the process too, and they need the true answer. Godot does at its start.
	if ((time || getenv("RACE_COUNT")) && dladdr(__builtin_return_address(0), &caller) && strncmp(caller.dli_fname, "/System/", 8) && strncmp(caller.dli_fname, "/usr/", 5)) {
		if (time) {
			return (pid_t)(race_uptime() / 1000 & 0x7fffffff);
		}
		uint64_t count[2] = { 0, 0 }; // instructions, cycles
		thread_selfcounts(1, count, sizeof(count));
		return (pid_t)(count[0] / 1000);
	}
	return getpid();
}
__attribute__((used, section("__DATA,__interpose"))) static struct {
	const void *replacement, *original;
} process = { (const void *)count_or_pid, (const void *)getpid };

static BOOL (*set_policy)(id, SEL, NSApplicationActivationPolicy);

static BOOL stay_quiet(id app, SEL name, NSApplicationActivationPolicy policy) {
	return set_policy(app, name, NSApplicationActivationPolicyAccessory);
}
static void ignore(id app, SEL name, BOOL others) {
}

static NSWindowOcclusionState stay_visible(id window, SEL name) {
	return NSWindowOcclusionStateVisible;
}

static OSStatus stay_accessory(const ProcessSerialNumber *process, ProcessApplicationTransformState type) {
	return noErr;
}
__attribute__((used, section("__DATA,__interpose"))) static struct {
	const void *replacement, *original;
} transform = { (const void *)stay_accessory, (const void *)TransformProcessType };

static void (*flush_buffer)(id, SEL);
static void flush_and_note(id context, SEL name) {
	const uint64_t start = race_uptime();
	flush_buffer(context, name);
	race_note("swap", start, race_uptime());
}

/** AppKit shows a key to the monitors of the app first. An add-on can have one. */
static NSMutableArray<NSEvent * (^)(NSEvent *)> *monitors;
static id (*add_monitor)(id, SEL, NSEventMask, NSEvent * (^)(NSEvent *));
static id keep_monitor(id class, SEL name, NSEventMask mask, NSEvent * (^handler)(NSEvent *)) {
	if (mask & NSEventMaskKeyDown) {
		[monitors addObject:[[handler copy] autorelease]];
	}
	return add_monitor(class, name, mask, handler);
}

/** The last step of a key in the app: AppKit gives it to the window in front, and this one never is. */
static void (*send_event)(id, SEL, NSEvent *);
static void send_to_window(id app, SEL name, NSEvent *event) {
	if (event.type == NSEventTypeKeyDown || event.type == NSEventTypeKeyUp) {
		for (NSEvent * (^monitor)(NSEvent *) in monitors) {
			monitor(event);
		}
	}
	if (event.type == NSEventTypeKeyDown) {
		[event.window.firstResponder keyDown:event];
	} else if (event.type == NSEventTypeKeyUp) {
		[event.window.firstResponder keyUp:event];
	} else {
		send_event(app, name, event);
	}
}

/** macOS counts the input of the keyboard and the mouse, and these keys are to be like it. */
static uint32_t pressed = 1;
static uint32_t count_pressed(CGEventSourceStateID state, CGEventType type) {
	return pressed;
}
__attribute__((used, section("__DATA,__interpose"))) static struct {
	const void *replacement, *original;
} counter = { (const void *)count_pressed, (const void *)CGEventSourceCounterForEventType };

static void press(NSString *text) {
	pressed++;
	NSWindow *window = NSApp.windows.firstObject;
	for (NSNumber *type in @[ @(NSEventTypeKeyDown), @(NSEventTypeKeyUp) ]) {
		// Key code 0 is the A of an American keyboard.
		NSEvent *event = [NSEvent keyEventWithType:type.unsignedIntegerValue location:NSZeroPoint modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil characters:text charactersIgnoringModifiers:text isARepeat:NO keyCode:0];
		if (type.unsignedIntegerValue == NSEventTypeKeyDown) {
			race_note("key", race_uptime(), 0);
		}
		[NSApp postEvent:event atStart:NO];
	}
}

static void *obey(void *nothing) {
	char line[256];
	while (fgets(line, sizeof(line), stdin)) {
		@autoreleasepool {
			if (!strncmp(line, "key ", 4)) {
				press([@(line + 4) stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet]);
			}
		}
	}
	return NULL;
}

static void take_keys(void) {
	pthread_t thread;
	pthread_create(&thread, NULL, obey, NULL);
	monitors = [NSMutableArray new];
	add_monitor = (void *)method_setImplementation(class_getClassMethod(NSEvent.class, @selector(addLocalMonitorForEventsMatchingMask:handler:)), (IMP)keep_monitor);
	send_event = (void *)method_setImplementation(class_getInstanceMethod(NSApplication.class, @selector(sendEvent:)), (IMP)send_to_window);
	flush_buffer = (void *)method_setImplementation(class_getInstanceMethod(objc_getClass("NSOpenGLContext"), @selector(flushBuffer)), (IMP)flush_and_note);
}

__attribute__((constructor)) static void install(void) {
	if (getenv("RACE_TIMES")) {
		take_keys();
	}
	set_policy = (void *)method_setImplementation(class_getInstanceMethod(NSApplication.class, @selector(setActivationPolicy:)), (IMP)stay_quiet);
	method_setImplementation(class_getInstanceMethod(NSApplication.class, @selector(activateIgnoringOtherApps:)), (IMP)ignore);
	method_setImplementation(class_getInstanceMethod(NSWindow.class, @selector(occlusionState)), (IMP)stay_visible);
}
