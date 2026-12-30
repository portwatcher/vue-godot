// Loaded into Godot with DYLD_INSERT_LIBRARIES by scripts/check-early-input-godot.mjs: events for its windows that arrive right
// before a frame, after the run loop has looked at its sources. The script puts them into EARLY_INPUT_EVENTS, separated by `;`.
// `key <window> <letter>` is a key as AppKit gives it to a view. All others are events that do something when AppKit hands
// them out, as a click on a button of the title bar does. `uncounted` before an event: macOS did not count it, so it takes the
// usual way. `pause` before a key: it arrives 3 ms later, from another thread, in the pause before the next frame.
// EARLY_INPUT_RUN_LOOP=<seconds> runs the run loop at once, as native code that waits for something does.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>

static NSMutableArray<NSArray<NSString *> *> *actions;

static NSWindow *window_named(NSString *title) {
	for (NSWindow *window in NSApp.windows) {
		if ([window.title hasPrefix:title]) return window; // the editor adds "(DEBUG)"
	}
	return nil;
}

static void act(NSArray<NSString *> *words) {
	NSString *verb = words[0];
	NSWindow *window = words.count > 1 ? window_named(words[1]) : nil;
	NSView<NSTextInputClient> *view = (NSView<NSTextInputClient> *)window.firstResponder;
	NSString *text = words.count > 2 ? words[2] : @"";
	if ([verb isEqualToString:@"close"]) {
		[window performClose:nil];
	} else if ([verb isEqualToString:@"compose"]) {
		[view setMarkedText:text selectedRange:NSMakeRange(text.length, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
	} else if ([verb isEqualToString:@"commit"]) {
		[view insertText:text replacementRange:NSMakeRange(NSNotFound, 0)];
	} else if ([verb isEqualToString:@"resize"]) {
		NSRect frame = window.frame;
		frame.size.width += text.doubleValue;
		[window setFrame:frame display:YES];
	} else if ([verb isEqualToString:@"drag"] || [verb isEqualToString:@"dialog"]) {
		// The loop of a drag at the edge of a window, of an open menu or of a dialog: a mode of its own, for a while.
		NSRunLoopMode mode = [verb isEqualToString:@"drag"] ? NSEventTrackingRunLoopMode : NSModalPanelRunLoopMode;
		setenv("EARLY_INPUT_OPEN", verb.UTF8String, 1);
		for (int step = 0; step < 12; step++) {
			[NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.02] inMode:mode dequeue:YES];
			if (window != nil) act(@[ @"resize", words[1], @"4" ]);
		}
		unsetenv("EARLY_INPUT_OPEN");
	} else if ([verb isEqualToString:@"quit"]) {
		[NSApp terminate:nil];
	}
}

// AppKit gives each event to the monitors of the app first. Keys do not come to AppKit here.
static NSMutableArray<NSEvent * (^)(NSEvent *)> *monitors;
static id (*add_monitor)(id, SEL, NSEventMask, NSEvent * (^)(NSEvent *));
static id keep_monitor(id class, SEL name, NSEventMask mask, NSEvent * (^handler)(NSEvent *)) {
	if (mask & NSEventMaskKeyDown) [monitors addObject:handler];
	return add_monitor(class, name, mask, handler);
}

static void (*send_event)(id, SEL, NSEvent *);
static void hand_out(id app, SEL name, NSEvent *event) {
	if (event.type == NSEventTypeKeyDown || event.type == NSEventTypeKeyUp) {
		for (NSEvent * (^monitor)(NSEvent *) in monitors) monitor(event);
	}
	if (event.type == NSEventTypeApplicationDefined && event.subtype == 9) {
		act(actions[event.data1]);
	} else if (event.type == NSEventTypeKeyDown) { // AppKit gives keys to the window in front, and this app never has it
		[event.window.firstResponder keyDown:event];
	} else if (event.type == NSEventTypeKeyUp) {
		[event.window.firstResponder keyUp:event];
	} else {
		send_event(app, name, event);
	}
}

// macOS counts the input of the keyboard and the mouse, and these events are to be like it.
static uint32_t posted = 1;
static uint32_t count_posted(CGEventSourceStateID state, CGEventType type) {
	return posted;
}
__attribute__((used, section("__DATA,__interpose"))) static struct {
	const void *replacement, *original;
} counter = { (const void *)count_posted, (const void *)CGEventSourceCounterForEventType };

static int set_variable(const char *name, const char *value, int overwrite) {
	if (strcmp(name, "EARLY_INPUT_RUN_LOOP") == 0) return CFRunLoopRunInMode(kCFRunLoopDefaultMode, atof(value), false) == 0;
	return setenv(name, value, overwrite);
}
__attribute__((used, section("__DATA,__interpose"))) static struct {
	const void *replacement, *original;
} variables = { (const void *)set_variable, (const void *)setenv };

static void post(NSArray<NSString *> *words) {
	const bool in_pause = [words[0] isEqualToString:@"pause"];
	const bool uncounted = [words[0] isEqualToString:@"uncounted"];
	if (in_pause || uncounted) words = [words subarrayWithRange:NSMakeRange(1, words.count - 1)];
	if (!uncounted) posted++;
	if (![words[0] isEqualToString:@"key"]) {
		[actions addObject:words];
		[NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:9 data1:actions.count - 1 data2:0] atStart:NO];
		return;
	}
	for (NSNumber *type in @[ @(NSEventTypeKeyDown), @(NSEventTypeKeyUp) ]) {
		// Key code 0 is the A of an American keyboard. The letter tells the keys apart.
		NSEvent *event = [NSEvent keyEventWithType:type.unsignedIntegerValue location:NSZeroPoint modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window_named(words[1]).windowNumber context:nil characters:words[2] charactersIgnoringModifiers:words[2] isARepeat:NO keyCode:0];
		if (in_pause) {
			dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_MSEC), dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{ [NSApp postEvent:event atStart:NO]; });
		} else {
			[NSApp postEvent:event atStart:NO];
		}
	}
}

__attribute__((constructor)) static void install(void) {
	actions = [NSMutableArray array];
	monitors = [NSMutableArray array];
	add_monitor = (void *)method_setImplementation(class_getClassMethod(NSEvent.class, @selector(addLocalMonitorForEventsMatchingMask:handler:)), (IMP)keep_monitor);
	send_event = (void *)method_setImplementation(class_getInstanceMethod(NSApplication.class, @selector(sendEvent:)), (IMP)hand_out);
	CFRunLoopObserverRef gap = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting, true, -2, ^(CFRunLoopObserverRef observer, CFRunLoopActivity activity) {
		const char *wanted = getenv("EARLY_INPUT_EVENTS");
		if (wanted == NULL || *wanted == 0 || NSApp == nil) return;
		NSArray *all = [@(wanted) componentsSeparatedByString:@";"];
		unsetenv("EARLY_INPUT_EVENTS");
		for (NSString *one in all) post([one componentsSeparatedByString:@" "]);
	});
	CFRunLoopAddObserver(CFRunLoopGetMain(), gap, kCFRunLoopDefaultMode);
}
