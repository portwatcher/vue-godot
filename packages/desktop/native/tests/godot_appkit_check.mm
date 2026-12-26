// Checks native/src/macos/godot_appkit.mm on real AppKit with windows that are
// never ordered in (nothing appears on screen). Prints GODOT_APPKIT {json}.
#import <AppKit/AppKit.h>
#include <objc/runtime.h>

#include "../src/macos/godot_appkit.h"

// Stands in for Godot's GodotApplication and its unbundled-start workaround.
static int g_workaround_runs = 0;
static NSMutableArray<NSString *> *calls;
@interface GodotApplication : NSApplication
- (void)forceUnbundledWindowActivationHackStep1;
@end
@implementation GodotApplication
- (void)forceUnbundledWindowActivationHackStep1 {
	g_workaround_runs++;
}
- (void)activateIgnoringOtherApps:(BOOL)ignoring {
	[calls addObject:@"activate"];
}
@end

// Stands in for Godot's window with its file dialogs. Nothing is shown.
@interface GodotWindow : NSWindow
@property(nonatomic, strong) NSMutableArray<NSWindow *> *dialogs;
@end
@implementation GodotWindow
- (NSArray<NSWindow *> *)sheets {
	return [self.dialogs copy];
}
- (NSWindow *)attachedSheet {
	return self.dialogs.firstObject;
}
- (BOOL)canBecomeKeyWindow {
	return YES;
}
- (void)orderOut:(id)sender {
	[calls addObject:@"out"];
}
- (void)makeKeyAndOrderFront:(id)sender {
	[calls addObject:@"key"];
}
- (void)orderFront:(id)sender {
	[calls addObject:@"front"];
}
- (void)orderFrontRegardless {
	[calls addObject:@"front regardless"];
}
@end

/** Godot's DisplayServerMacOS::window_move_to_foreground(). */
static void move_to_foreground(NSWindow *window, bool takes_focus) {
	[NSApp activateIgnoringOtherApps:YES];
	if (takes_focus) {
		[window makeKeyAndOrderFront:nil];
	} else {
		[window orderFront:nil];
	}
}

// A file dialog as AppKit and Godot have it: cancelled, it leaves the window,
// and Godot brings the window to the front one message later.
@interface FakeFileDialog : NSWindow
@property(nonatomic, weak) GodotWindow *owner;
@property(nonatomic) BOOL ownerTakesNoFocus;
@property(nonatomic) BOOL silent; // Godot did not open it, so it shows no window
@end
@implementation FakeFileDialog
- (BOOL)isKindOfClass:(Class)cls {
	return cls == [NSSavePanel class] || [super isKindOfClass:cls];
}
- (void)cancel:(id)sender {
	[calls addObject:@"cancel"];
	GodotWindow *owner = self.owner;
	const bool takes_focus = !self.ownerTakesNoFocus;
	[owner.dialogs removeObject:self];
	if (self.silent) {
		return;
	}
	dispatch_async(dispatch_get_main_queue(), ^{
		[calls addObject:@"answered"];
		move_to_foreground(owner, takes_focus);
	});
}
@end

// Stands in for Godot's GodotWindow.
@interface StandInGodotWindow : NSWindow
@end
@implementation StandInGodotWindow
@end

static NSMutableArray *failures;
static void check(bool ok, NSString *name) {
	if (!ok) [failures addObject:name];
}

static bool g_skip_now = true;
static int g_skipped = 0;
static bool skip_now() { return g_skip_now; }
static void note_skipped() { g_skipped++; }

static StandInGodotWindow *make_window(NSWindowStyleMask mask) {
	return [[StandInGodotWindow alloc] initWithContentRect:NSMakeRect(0, 0, 300, 420) styleMask:mask backing:NSBackingStoreBuffered defer:YES];
}

static GodotWindow *make_godot_window() {
	GodotWindow *window = [[GodotWindow alloc] initWithContentRect:NSMakeRect(0, 0, 300, 420) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
	window.releasedWhenClosed = NO;
	window.dialogs = [NSMutableArray array];
	return window;
}

static FakeFileDialog *add_dialog(GodotWindow *window) {
	FakeFileDialog *dialog = [[FakeFileDialog alloc] initWithContentRect:NSMakeRect(0, 0, 300, 200) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
	dialog.releasedWhenClosed = NO;
	dialog.owner = window;
	[window.dialogs addObject:dialog];
	return dialog;
}

static const NSTimeInterval TURN = 0.01;
static void run_main_loop() {
	[NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:TURN]];
}

/**
 * Runs `step` and what it leaves on the main queue, and compares the calls of AppKit. A busy machine can need
 * long for the expected calls. After them the loop goes on for a call that should not be there: 0.05 s, in
 * turns, because on a busy machine the time alone can be over before the queue ran.
 */
static void check_calls(NSString *name, NSArray<NSString *> *expected, void (^step)(void)) {
	[calls removeAllObjects];
	step();
	NSDate *limit = [NSDate dateWithTimeIntervalSinceNow:5];
	while (calls.count < expected.count && limit.timeIntervalSinceNow > 0) {
		run_main_loop();
	}
	for (int turn = 0; turn < 5; turn++) {
		run_main_loop();
	}
	check([calls isEqualToArray:expected], [NSString stringWithFormat:@"%@: %@", name, [calls componentsJoinedByString:@", "]]);
}

static void check_hide_with_dialog() {
	GodotWindow *window = make_godot_window();
	GodotWindow *other = make_godot_window();
	check_calls(@"hide without a dialog", @[ @"out" ], ^{ vgd_macos::order_out(window); });
	check(!vgd_macos::has_dialog(window), @"no dialog");
	add_dialog(window);
	check(vgd_macos::has_dialog(window), @"has a dialog");
	check_calls(@"hide with a dialog: it is cancelled, the window and the app stay back", @[ @"out", @"cancel", @"answered" ], ^{
		vgd_macos::order_out(window);
		check([calls isEqualToArray:@[ @"out" ]], @"the answer does not run inside the call");
	});
	check_calls(@"only once", @[ @"activate", @"key" ], ^{ move_to_foreground(window, true); });
	add_dialog(window).ownerTakesNoFocus = YES;
	check_calls(@"a window that takes no focus", @[ @"out", @"cancel", @"answered" ], ^{ vgd_macos::order_out(window); });
	add_dialog(window);
	add_dialog(window);
	check_calls(@"two dialogs", @[ @"out", @"cancel", @"cancel", @"answered", @"answered" ], ^{ vgd_macos::order_out(window); });
	add_dialog(window);
	check_calls(@"shown again before the answer: only as the app wants it", @[ @"out", @"front regardless", @"key", @"cancel", @"answered" ], ^{
		vgd_macos::order_out(window);
		vgd_macos::order_front(window, false);
		vgd_macos::order_front(window, true);
	});
	add_dialog(window);
	check_calls(@"another window comes to the front meanwhile, with the app", @[ @"out", @"cancel", @"activate", @"key", @"answered" ], ^{
		vgd_macos::order_out(window);
		dispatch_async(dispatch_get_main_queue(), ^{ move_to_foreground(other, true); });
	});
	add_dialog(window);
	check_calls(@"the app activates itself before the answer", @[ @"out", @"cancel", @"answered", @"activate" ], ^{
		vgd_macos::order_out(window);
		dispatch_async(dispatch_get_main_queue(), ^{ [NSApp activateIgnoringOtherApps:YES]; });
	});
	FakeFileDialog *silent = add_dialog(window);
	silent.silent = YES;
	check_calls(@"an activation without a window is only late", @[ @"out", @"cancel", @"activate", @"key", @"activate" ], ^{
		vgd_macos::order_out(window);
		dispatch_async(dispatch_get_main_queue(), ^{
			move_to_foreground(other, true);
			[NSApp activateIgnoringOtherApps:YES];
		});
	});
	move_to_foreground(window, true); // takes the answer of the silent one
	check_calls(@"afterwards all is as before", @[ @"activate", @"front", @"activate", @"key", @"activate" ], ^{
		move_to_foreground(window, false);
		move_to_foreground(other, true);
		[NSApp activateIgnoringOtherApps:YES];
	});
	NSWindow *plain = make_window(NSWindowStyleMaskBorderless);
	check(class_getMethodImplementation(plain.class, @selector(makeKeyAndOrderFront:)) == class_getMethodImplementation(NSWindow.class, @selector(makeKeyAndOrderFront:)), @"other windows keep AppKit's method");
}

int main() {
	@autoreleasepool {
		failures = [NSMutableArray array];
		calls = [NSMutableArray array];
		[GodotApplication sharedApplication];
		[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];

		// Non-activating windows keep the style mask Godot reads.
		StandInGodotWindow *pet = make_window(NSWindowStyleMaskBorderless);
		pet.opaque = NO;
		pet.backgroundColor = NSColor.clearColor;
		pet.hasShadow = NO;
		const bool supported = vgd_macos::set_prevents_activation(pet, true);
		check(supported, @"_setPreventsActivation: exists");
		check(vgd_macos::prevents_activation(pet), @"flag set");
		check(pet.styleMask == NSWindowStyleMaskBorderless, @"borderless stays styleMask == Borderless (Godot's check)");
		check(!pet.hasShadow && !pet.isOpaque, @"no shadow, not opaque");
		check(pet.backgroundColor.alphaComponent == 0, @"background alpha 0");
		const NSWindowStyleMask godot = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
		StandInGodotWindow *titled = make_window(godot);
		check(vgd_macos::set_prevents_activation(titled, true), @"titled: enable");
		check(titled.styleMask == godot, @"titled: style mask unchanged");
		pet.styleMask = godot;
		pet.styleMask = NSWindowStyleMaskBorderless;
		check(pet.styleMask == NSWindowStyleMaskBorderless, @"borderless again after a style change");
		check(vgd_macos::set_prevents_activation(pet, false), @"disable");
		check(!vgd_macos::prevents_activation(pet), @"flag cleared");
		check(!vgd_macos::prevents_activation(make_window(godot)), @"other windows not flagged");

		// The unbundled-start workaround is skipped only while skip() is true.
		check(vgd_macos::install_unbundled_activation_guard(&skip_now, &note_skipped), @"guard installed");
		check(vgd_macos::install_unbundled_activation_guard(&skip_now, &note_skipped), @"guard install is idempotent");
		g_skip_now = true;
		[(GodotApplication *)NSApp forceUnbundledWindowActivationHackStep1];
		[NSApp performSelector:@selector(forceUnbundledWindowActivationHackStep1)];
		check(g_workaround_runs == 0, @"workaround skipped during launch");
		check(g_skipped == 2, @"skip reported");
		g_skip_now = false;
		[(GodotApplication *)NSApp forceUnbundledWindowActivationHackStep1];
		check(g_workaround_runs == 1, @"workaround runs after launch");
		check(g_skipped == 2, @"no skip reported after launch");

		check_hide_with_dialog();

		bool visible = false;
		for (NSWindow *window in NSApp.windows) {
			visible = visible || window.isVisible;
		}
		check(!visible, @"no window was shown");

		NSDictionary *report = @{
			@"failures" : failures,
			@"prevents_activation_supported" : @(supported),
			@"workaround_runs" : @(g_workaround_runs),
			@"skipped" : @(g_skipped),
		};
		NSData *json = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
		printf("GODOT_APPKIT %s\n", [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String);
		return failures.count == 0 ? 0 : 1;
	}
}
