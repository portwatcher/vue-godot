// Loaded together with `webview-race/godot/quiet.m` into the apps of NSH and PocketJS with DYLD_INSERT_LIBRARIES.
// It leaves the focus where it is, and it writes down when the page said something and what the threads had used by then.
//
// The page writes lines with `@race` to its console. NSH sends them to a log file and PocketJS to its error output, so the
// one place where both can be read at once is the call that writes them.
//   RIVAL_OUT      the file that gets one line of JSON for each mark, and all turns of the main thread at the end
//   RIVAL_PICTURE  the start of the name of the pictures. Only for a run whose numbers nobody uses
#import <AppKit/AppKit.h>
#import <mach/mach.h>
#import <objc/runtime.h>
#import <pthread.h>
#import <stdatomic.h>

static int out = -1;
static thread_act_t main_thread;

/** Milliseconds, the same clock as `Date.now()`. */
static double now(void) {
	return clock_gettime_nsec_np(CLOCK_REALTIME) / 1e6;
}

/** Milliseconds in which the thread really ran. Waiting for the screen or for another thread does not count. */
static double used(thread_act_t thread) {
	thread_extended_info_data_t info;
	mach_msg_type_number_t count = THREAD_EXTENDED_INFO_COUNT;
	if (thread_info(thread, THREAD_EXTENDED_INFO, (thread_info_t)&info, &count) != KERN_SUCCESS) {
		return 0;
	}
	return (info.pth_user_time + info.pth_system_time) / 1e6;
}

// ---- The turns of the main thread: from the end of a wait to the start of the next one ----

typedef struct {
	double start, end, cpu;
} Turn;
enum { TURNS = 1 << 16 };
static Turn turns[TURNS];
static atomic_int turn_count;

static void watch_turns(void) {
	static double start, before;
	start = now();
	before = used(main_thread);
	CFRunLoopRef loop = CFRunLoopGetMain();
	// The first and the last observer of all, so that the work of Core Animation is inside.
	CFRunLoopAddObserver(loop, CFRunLoopObserverCreateWithHandler(NULL, kCFRunLoopAfterWaiting, true, LONG_MIN, ^(CFRunLoopObserverRef observer, CFRunLoopActivity activity) {
		start = now();
		before = used(main_thread);
	}), kCFRunLoopCommonModes);
	CFRunLoopAddObserver(loop, CFRunLoopObserverCreateWithHandler(NULL, kCFRunLoopBeforeWaiting, true, LONG_MAX, ^(CFRunLoopObserverRef observer, CFRunLoopActivity activity) {
		const int index = atomic_load(&turn_count);
		if (index < TURNS) {
			turns[index] = (Turn){ start, now(), used(main_thread) - before };
			atomic_store(&turn_count, index + 1);
		}
	}), kCFRunLoopCommonModes);
}

static void write_turns(void) {
	NSMutableString *text = [NSMutableString stringWithString:@"{\"turns\":["];
	const int count = atomic_load(&turn_count);
	for (int i = 0; i < count; i++) {
		[text appendFormat:@"%s[%.3f,%.3f,%.4f]", i ? "," : "", turns[i].start, turns[i].end, turns[i].cpu];
	}
	[text appendString:@"]}\n"];
	NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
	write(out, data.bytes, data.length);
}

// ---- What is there ----

static void count_views(NSView *view, int *views) {
	++*views;
	for (NSView *child in view.subviews) {
		count_views(child, views);
	}
}
static void count_layers(CALayer *layer, int *layers) {
	++*layers;
	for (CALayer *child in layer.sublayers) {
		count_layers(child, layers);
	}
}
/** Proves that all rows of NSH exist. PocketJS has one view for everything. */
static void write_counts(void) {
	int views = 0, layers = 0;
	for (NSWindow *window in NSApp.windows) {
		count_views(window.contentView, &views);
		if (window.contentView.layer) {
			count_layers(window.contentView.layer, &layers);
		}
	}
	dprintf(out, "{\"views\":%d,\"layers\":%d}\n", views, layers);
}

/** The app draws its own view. A picture of the screen would ask the user for a permission. */
static void write_picture(NSString *name) {
	const char *start = getenv("RIVAL_PICTURE");
	NSView *view = nil;
	for (NSWindow *window in NSApp.windows) {
		if (window.visible && window.contentView.bounds.size.width >= 400) {
			view = window.contentView;
		}
	}
	if (!start || !view) {
		return;
	}
	NSBitmapImageRep *picture = [view bitmapImageRepForCachingDisplayInRect:view.bounds];
	[view cacheDisplayInRect:view.bounds toBitmapImageRep:picture];
	[[picture representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:[NSString stringWithFormat:@"%s-%@.png", start, name] atomically:YES];
}

// ---- Marks ----

/** A picture of the page after each step. A step has 50 ms, and one row changes its class 250 ms after the mark. */
static void picture_after(const char *text, dispatch_queue_t queue) {
	static const struct {
		const char *mark, *name;
		int after;
	} pictures[] = {
		{ "step cold theme", "theme", 40 },
		{ "step cold texts", "texts", 40 },
		{ "step cold reverse", "reverse", 40 },
		{ "step cold unmount", "unmount", 40 },
		{ "use class:start", "class", 285 },
	};
	for (size_t i = 0; i < sizeof(pictures) / sizeof(*pictures); i++) {
		if (!strcmp(text, pictures[i].mark)) {
			NSString *name = @(pictures[i].name);
			dispatch_after(dispatch_time(DISPATCH_TIME_NOW, pictures[i].after * NSEC_PER_MSEC), queue, ^{
				write_picture(name);
			});
		}
	}
}

/** How many views are there when the 50 ms of a step are over. Nobody uses the times of such a run. */
static void count_after(const char *text, dispatch_queue_t queue) {
	const char *step = !strcmp(text, "step hot class") ? "mount" : !strcmp(text, "between") ? "unmount" : NULL;
	if (step) {
		dispatch_async(queue, ^{
			int views = 0;
			for (NSWindow *window in NSApp.windows) {
				count_views(window.contentView, &views);
			}
			dprintf(out, "{\"after\":\"%s\",\"there\":%d}\n", step, views);
		});
	}
}

static void mark(const char *from, size_t size) {
	char text[200];
	size_t length = 0;
	for (; length < size && length < sizeof(text) - 1 && from[length] >= ' '; length++) {
		text[length] = from[length] == '"' || from[length] == '\\' ? ' ' : from[length];
	}
	text[length] = 0;
	const thread_act_t self = pthread_mach_thread_np(pthread_self());
	const double main_used = used(main_thread);
	// -1: the script runs on the main thread.
	const double script_used = self == main_thread ? -1 : used(self);
	dprintf(out, "{\"mark\":\"%s\",\"at\":%.3f,\"main\":%.4f,\"script\":%.4f}\n", text, now(), main_used, script_used);
	const dispatch_queue_t queue = dispatch_get_main_queue();
	if (!strcmp(text, "use mounted")) {
		// After the script outside has read the counters, and before the next step.
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 120 * NSEC_PER_MSEC), queue, ^{
			write_counts();
			write_picture(@"mount");
		});
	} else if (!strcmp(text, "over")) {
		write_turns();
	} else if (getenv("RIVAL_PICTURE")) {
		picture_after(text, queue);
		count_after(text, queue);
	}
}

static ssize_t write_and_look(int file, const void *data, size_t size) {
	static const char word[] = "@race ";
	const char *found = out < 0 ? NULL : memmem(data, size, word, sizeof(word) - 1);
	if (found) {
		found += sizeof(word) - 1;
		mark(found, (const char *)data + size - found);
	}
	return write(file, data, size);
}
__attribute__((used, section("__DATA,__interpose"))) static struct {
	const void *replacement, *original;
} writing = { (const void *)write_and_look, (const void *)write };

// ---- Quiet ----

static void ignore(id app, SEL name) {
}

/** One pixel stays on the screen: macOS stops drawing a window that nobody can see. The other engines of the race do the same. */
static void show_in_corner(NSWindow *window, SEL name, id sender) {
	const NSRect screen = NSScreen.mainScreen.frame;
	[window setFrameOrigin:NSMakePoint(NSMaxX(screen) - 1, NSMinY(screen) + 1 - window.frame.size.height)];
	[window orderFrontRegardless];
}
static NSRect stay_there(id window, SEL name, NSRect frame, id screen) {
	return frame;
}

__attribute__((constructor)) static void install(void) {
	const char *file = getenv("RIVAL_OUT");
	if (file) {
		out = open(file, O_WRONLY | O_CREAT | O_APPEND, 0644);
	}
	main_thread = pthread_mach_thread_np(pthread_self());
	// quiet.m has the older call with `IgnoringOtherApps`, which Godot uses.
	method_setImplementation(class_getInstanceMethod(NSApplication.class, @selector(activate)), (IMP)ignore);
	method_setImplementation(class_getInstanceMethod(NSWindow.class, @selector(makeKeyAndOrderFront:)), (IMP)show_in_corner);
	method_setImplementation(class_getInstanceMethod(NSWindow.class, @selector(constrainFrameRect:toScreen:)), (IMP)stay_there);
	watch_turns();
}
