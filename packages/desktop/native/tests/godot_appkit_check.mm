// Checks native/src/macos/godot_appkit.mm on real AppKit with windows that are
// never ordered in (nothing appears on screen). Prints GODOT_APPKIT {json}.
#import <AppKit/AppKit.h>

#include "../src/macos/godot_appkit.h"

// Stands in for Godot's GodotApplication and its unbundled-start workaround.
static int g_workaround_runs = 0;
@interface GodotApplication : NSApplication
- (void)forceUnbundledWindowActivationHackStep1;
@end
@implementation GodotApplication
- (void)forceUnbundledWindowActivationHackStep1 {
	g_workaround_runs++;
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

int main() {
	@autoreleasepool {
		failures = [NSMutableArray array];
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
